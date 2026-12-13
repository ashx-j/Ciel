// @effect-diagnostics nodeBuiltinImport:off - plugins load through Node's CommonJS loader, which
// the FileSystem service does not wrap, and a crash is saved while the process exits, which needs
// synchronous writes.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";

import {
  AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type PluginFailure,
  PluginId,
  PluginManifest,
  PluginInstallSource,
  type PluginState,
  type PluginUploadFile,
  type PluginStatus,
  type ThreadId,
} from "@t3tools/contracts";
import type { PluginDefinition } from "@ciel/plugin-sdk/server";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Mime from "effect/http/Mime";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { parseSkillFrontmatter } from "../provider/Drivers/ClaudeSkills.ts";
import * as ProviderDriverRegistration from "../provider/ProviderDriverRegistration.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { STATUS_UPSTREAM_REFRESH_ENV } from "../vcs/GitVcsDriverCore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import {
  makePluginActivation,
  markStarted,
  makePluginApi,
  type PluginActivation,
  type PluginApiServices,
  type PluginPublication,
} from "./PluginApi.ts";
import {
  errorText,
  isJson,
  PluginCodeError,
  pluginCodeScope,
  runPluginCode,
} from "./api/facade.ts";
import { makeRuntimeRequestHooks } from "./api/runtimeRequests.ts";
import { makePluginFailureGuard } from "./pluginFailureGuard.ts";
import { SVG_CONTENT_SECURITY_POLICY } from "../http.ts";
import {
  discoverPlugins,
  type DiscoveredPlugin,
  MAX_PLUGIN_DIRECTORIES,
  readPluginManifestFile,
} from "./pluginDiscovery.ts";
import {
  checkPluginFolder,
  type PluginCheckFinding,
  type PluginCheckReport,
} from "./pluginCheck.ts";
import { commitFromLsRemote, lsRemotePatterns } from "./pluginUpdates.ts";
import * as PluginHooks from "./PluginHooks.ts";
import * as PluginHttpRoutes from "./PluginHttpRoutes.ts";
import * as PluginMcpTools from "./PluginMcpTools.ts";
import * as PluginSettingsStore from "./PluginSettingsStore.ts";
import * as PluginStorage from "./PluginStorage.ts";

// Clients send web failures and agents read them, so they are bounded like plugin errors.
const MAX_WEB_FAILURE_CHARS = 1_000;
/**
 * In a staging folder: the folder the replaced version came from. While it is there, the swap
 * may still roll back, so startup recovery does.
 */
const STAGING_TARGET_FILE = "target";
/** In a staging folder: the replaced version's plugins.json record, which a rollback puts back. */
const STAGING_REPLACED_FILE = "replaced.json";
// Plugin code that never settles must not keep a plugin loading, or Disable and Reload waiting,
// forever. The cleanup deadline covers all of a plugin's cleanups together.
const ACTIVATE_DEADLINE = Duration.seconds(30);
const UPDATE_CHECK_INTERVAL = Duration.hours(24);
const CLEANUP_DEADLINE = Duration.seconds(5);
// A method that never answers would hold its caller and the call open for good.
const INVOKE_DEADLINE = Duration.seconds(30);
// A plugin's failures outside a call reach clients at most this often, the latest one last, so a
// timer failing every few milliseconds with new text does not resend the list each time.
const FAILURE_PUBLISH_INTERVAL = Duration.seconds(5);
const PUBLICATION_BUFFER = 64;

export class PluginNotFoundError extends Schema.TaggedError<PluginNotFoundError>()(
  "PluginNotFoundError",
  { pluginId: PluginId },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} is not installed.`;
  }
}

export class PluginNotActiveError extends Schema.TaggedError<PluginNotActiveError>()(
  "PluginNotActiveError",
  { pluginId: PluginId, status: Schema.String },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} is ${this.status}.`;
  }
}

export class PluginNoServerError extends Schema.TaggedError<PluginNoServerError>()(
  "PluginNoServerError",
  { pluginId: PluginId },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} has no server half, so it has no methods or channels.`;
  }
}

export class PluginMethodNotFoundError extends Schema.TaggedError<PluginMethodNotFoundError>()(
  "PluginMethodNotFoundError",
  { pluginId: PluginId, method: Schema.String, methods: Schema.Array(Schema.String) },
) {
  // The methods it has, since nothing else lists them to an agent.
  override get message(): string {
    return `Plugin ${this.pluginId} has no method ${this.method}. Its methods: ${this.methods.join(", ") || "none"}.`;
  }
}

export class PluginAccessDeniedError extends Schema.TaggedError<PluginAccessDeniedError>()(
  "PluginAccessDeniedError",
  { pluginId: PluginId, method: Schema.String, requiredScope: AuthEnvironmentScope },
) {
  override get message(): string {
    return `Calling ${this.method} on plugin ${this.pluginId} needs the ${this.requiredScope} scope.`;
  }
}
export const isPluginAccessDeniedError = Schema.is(PluginAccessDeniedError);

// `reason` is the plugin's own error text, bounded. Plugins are trusted code, and their UI needs
// to show why its own call failed.
export class PluginHandlerError extends Schema.TaggedError<PluginHandlerError>()(
  "PluginHandlerError",
  { pluginId: PluginId, method: Schema.String, reason: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} failed in ${this.method}: ${this.reason}`;
  }
}

export class PluginConfigError extends Schema.TaggedError<PluginConfigError>()(
  "PluginConfigError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not update ${this.path}. If it was edited by hand, fix or delete it.`;
  }
}

// `reason` is shown to the user as is, so it says what to fix.
export class PluginInstallError extends Schema.TaggedError<PluginInstallError>()(
  "PluginInstallError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

export type PluginStates = {
  readonly plugins: ReadonlyArray<PluginState>;
  readonly agentTools: boolean;
};

export class PluginHost extends Context.Service<
  PluginHost,
  {
    /** The plugin list clients got last. */
    readonly list: Effect.Effect<ReadonlyArray<PluginState>>;
    /**
     * What clients see: the plugin list and whether agents get the `ciel_plugins_*` tools. It
     * changes after a change is in effect, and never to a list equal to the last one.
     */
    readonly states: SubscriptionRef.SubscriptionRef<PluginStates>;
    /** Turns the `ciel_plugins_*` tools on or off for agents, overriding the default. */
    readonly setAgentTools: (enabled: boolean) => Effect.Effect<boolean, PluginConfigError>;
    /** Persists the flag, then waits for activation or deactivation to finish. */
    readonly setEnabled: (
      pluginId: PluginId,
      enabled: boolean,
    ) => Effect.Effect<PluginState, PluginNotFoundError | PluginConfigError>;
    /** Rescans the plugin folders and restarts this plugin with fresh code. */
    readonly reload: (
      pluginId: PluginId,
    ) => Effect.Effect<PluginState, PluginNotFoundError | PluginConfigError>;
    /**
     * Rescans the plugin folders without restarting anything. Plugins whose folders appeared are
     * listed, turned off unless plugins.json turns them on; ones whose folders are gone stop.
     */
    readonly rescan: Effect.Effect<
      { readonly plugins: ReadonlyArray<PluginState> },
      PluginConfigError
    >;
    readonly getSettings: (
      pluginId: PluginId,
    ) => Effect.Effect<
      Schema.JsonObject,
      PluginNotFoundError | PluginNotActiveError | PluginSettingsError
    >;
    readonly updateSettings: (
      pluginId: PluginId,
      patch: Schema.JsonObject,
    ) => Effect.Effect<
      Schema.JsonObject,
      PluginNotFoundError | PluginNotActiveError | PluginSettingsError
    >;
    /** Forgets the secret references plugin settings read, as the Settings refresh does for its own. */
    readonly invalidateSettingsSecrets: Effect.Effect<void>;
    /** The settings as `getSettings` reads them, now and after each change. */
    readonly settingsChanges: (
      pluginId: PluginId,
    ) => Stream.Stream<
      Schema.JsonObject,
      PluginNotFoundError | PluginNotActiveError | PluginSettingsError
    >;
    /**
     * Copies or clones a plugin into the plugins folder, enables it and starts it. It is staged
     * first and swapped in with a rename, so a failed install leaves the previous version. A
     * `link` folder is added to `devPaths` instead, so its edits apply on reload.
     */
    readonly install: (
      source: PluginInstallSource,
    ) => Effect.Effect<PluginState, PluginInstallError | PluginNotFoundError | PluginConfigError>;
    /**
     * Installs a plugin folder a client sent as files, like `install`. It records no source, so
     * the same folder sent again replaces it, but it cannot replace one installed from a source.
     */
    readonly installFiles: (
      files: ReadonlyArray<PluginUploadFile>,
    ) => Effect.Effect<PluginState, PluginInstallError | PluginNotFoundError | PluginConfigError>;
    /** Installs a plugin again from the source it was installed from. */
    readonly update: (
      pluginId: PluginId,
    ) => Effect.Effect<PluginState, PluginInstallError | PluginNotFoundError | PluginConfigError>;
    /**
     * Asks the git repository of each plugin installed from one for a newer commit, records what
     * it finds and returns the list. The host also checks once a day.
     */
    readonly checkUpdates: Effect.Effect<ReadonlyArray<PluginState>, PluginConfigError>;
    /**
     * Lists what would stop a plugin loading or break it when T3 updates, from its folder on
     * disk; an installed plugin's last failure comes first. Runs none of its code.
     */
    readonly check: (
      target: { readonly pluginId: PluginId } | { readonly path: string },
    ) => Effect.Effect<PluginCheckReport, PluginNotFoundError>;
    /**
     * Keeps the latest web failure a client reported for the plugin's current start, in memory.
     * A report about an earlier start is ignored.
     */
    readonly reportWebFailure: (input: {
      readonly pluginId: PluginId;
      readonly revision: number;
      readonly message: string;
    }) => Effect.Effect<void, PluginNotFoundError>;
    /**
     * Stops a plugin and deletes its folder, or for a linked folder only forgets it;
     * `removeData` also deletes its settings. `linkedFolder` names one linked copy, which is only
     * forgotten when another copy with its id is in use; that copy keeps the data, so
     * `removeData` is refused for it.
     */
    readonly uninstall: (
      pluginId: PluginId,
      removeData: boolean,
      linkedFolder?: string,
    ) => Effect.Effect<void, PluginInstallError | PluginNotFoundError | PluginConfigError>;
    /** `scopes` are the caller's; methods the plugin registered as writes need the operate scope. */
    readonly invoke: (input: {
      readonly pluginId: PluginId;
      readonly method: string;
      readonly input: Schema.Json | undefined;
      readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    }) => Effect.Effect<
      Schema.Json,
      | PluginNotFoundError
      | PluginNotActiveError
      | PluginNoServerError
      | PluginMethodNotFoundError
      | PluginAccessDeniedError
      | PluginHandlerError
    >;
    /** Values the plugin publishes on `channel` until it deactivates. */
    readonly subscribe: (input: {
      readonly pluginId: PluginId;
      readonly channel: string;
    }) => Stream.Stream<
      Schema.Json,
      PluginNotFoundError | PluginNotActiveError | PluginNoServerError
    >;
  }
>()("t3/plugins/PluginHost") {}

type PluginSettingsError =
  | PluginSettingsStore.PluginSettingsPersistenceError
  | PluginSettingsStore.PluginSettingsSchemaError
  | PluginSettingsStore.PluginSettingsValidationError;

// Unknown keys survive a rewrite, so a newer build's additions outlive a toggle by an older one.
const PluginConfigRecord = Schema.StructWithRest(
  Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    /** Where `install` got it, so `update` can fetch it again. */
    source: Schema.optionalKey(PluginInstallSource),
    /** The git commit its install fetched, which update checks compare against. */
    installed: Schema.optionalKey(Schema.String),
    /** A newer commit the last update check found at its source. */
    availableUpdate: Schema.optionalKey(Schema.String),
    /** Why it stopped the server, kept until the user turns it on again or reloads it. */
    crashed: Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
);
type PluginConfigRecord = typeof PluginConfigRecord.Type;
const PluginsConfigFile = Schema.StructWithRest(
  Schema.Struct({
    plugins: Schema.optionalKey(Schema.Record(Schema.String, PluginConfigRecord)),
    /** Whether agents get the `ciel_plugins_*` tools; off until the user turns them on. */
    agentTools: Schema.optionalKey(Schema.Boolean),
    devPaths: Schema.optionalKey(Schema.Array(Schema.String)),
    updates: Schema.optionalKey(Schema.Struct({ checkedAt: Schema.Number })),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
);
type PluginsConfigFile = typeof PluginsConfigFile.Type;
const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginsConfigFile));
const decodeConfigSync = Schema.decodeUnknownSync(Schema.fromJsonString(PluginsConfigFile));
const encodeConfigSync = Schema.encodeSync(fromJsonStringPretty(PluginsConfigFile));
const ReplacedRecord = Schema.Struct({
  pluginId: Schema.String,
  record: Schema.optionalKey(PluginConfigRecord),
});
const decodeReplacedRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(ReplacedRecord));
const encodeReplacedRecord = Schema.encodeEffect(Schema.fromJsonString(ReplacedRecord));

/** `config` with one plugin's record replaced, or dropped for `undefined`. */
const withPlugin = (
  config: PluginsConfigFile,
  pluginId: string,
  record: PluginConfigRecord | undefined,
): PluginsConfigFile => {
  const { [pluginId]: _replaced, ...others } = config.plugins ?? {};
  return { ...config, plugins: record === undefined ? others : { ...others, [pluginId]: record } };
};
const withCrash = (config: PluginsConfigFile, pluginId: string, message: string) =>
  withPlugin(config, pluginId, { ...config.plugins?.[pluginId], enabled: false, crashed: message });
const withoutCrash = ({ crashed: _cleared, ...record }: PluginConfigRecord) => record;

const STOPPED_WHILE_STARTING =
  "Ciel stopped while this plugin was starting, such as from process.exit, running out of memory or a loop that never ended.";
const encodeClaudePluginManifest = Schema.encodeEffect(
  fromJsonStringPretty(Schema.Struct({ name: Schema.String, description: Schema.String })),
);
const encodeConfig = Schema.encodeEffect(fromJsonStringPretty(PluginsConfigFile));

/** What plugins.json says about the plugins discovery finds, by id. */
type Found = Readonly<Record<string, PluginConfigRecord>>;

interface PluginRecord {
  readonly plugin: DiscoveredPlugin;
  readonly status: PluginStatus;
  readonly failure?: PluginFailure;
  readonly activation?: PluginActivation;
  readonly revision?: number;
  /** The skills its agent folder holds, read once per start. Absent without a skills folder. */
  readonly skills?: ReadonlyArray<PluginHooks.PluginSkill> | undefined;
}

const manifestOf = (plugin: DiscoveredPlugin): PluginManifest | undefined =>
  "manifest" in plugin ? plugin.manifest : undefined;

/** Why this server cannot run `manifest`'s plugin, as an install refuses it. */
const compatibilityRefusal = (manifest: PluginManifest) => {
  if (!satisfiesSemverRange(packageJson.version, manifest.engines.ciel)) {
    return `${manifest.name} ${manifest.version} needs Ciel ${manifest.engines.ciel}, and this server is ${packageJson.version}.`;
  }
  const schemaProblem =
    manifest.settingsSchema === undefined
      ? undefined
      : PluginSettingsStore.settingsSchemaProblem(manifest.settingsSchema);
  return schemaProblem?.kind === "unreadable"
    ? `${manifest.name} ${manifest.version} has a settingsSchema Ciel cannot validate: ${schemaProblem.reason}`
    : undefined;
};

// Git URLs can carry credentials, and plugin state reaches read-only clients and agents.
const shownSource = (source: PluginInstallSource): PluginInstallSource => {
  if (source.type !== "git" || !URL.canParse(source.url)) return source;
  const url = new URL(source.url);
  // A token can sit in the user info, the query or the fragment, and clients only show the URL.
  if (url.username === "" && url.password === "" && url.search === "" && url.hash === "") {
    return source;
  }
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return { ...source, url: url.toString() };
};

// Git output can carry the URL's credentials too, whole or in parts: the user info without its
// scheme (`unable to look up user:token@host`), and the query and fragment as written.
const withoutCredentials = (text: string, source: PluginInstallSource) => {
  if (source.type !== "git") return text;
  const parts = /^(?:[a-z][a-z0-9+.-]*:\/\/([^/?#]*)@)?[^?#]*(?:\?([^#]*))?(?:#(.*))?$/i.exec(
    source.url,
  );
  const [, userinfo, query, fragment] = parts ?? [];
  const redacted = shownSource(source);
  let shown = redacted.type === "git" ? text.replaceAll(source.url, redacted.url) : text;
  if (userinfo) shown = shown.replaceAll(`${userinfo}@`, "***@");
  if (query) shown = shown.replaceAll(query, "***");
  if (fragment) shown = shown.replaceAll(fragment, "***");
  return shown;
};

/** What an install takes a plugin from: a source it records, or files a client sent. */
type InstallOrigin =
  | { readonly source: PluginInstallSource }
  | { readonly files: ReadonlyArray<PluginUploadFile> };

const toState = (
  record: PluginRecord,
  saved: PluginConfigRecord | undefined,
  webFailure: string | undefined,
  serverFailure: string | undefined,
): PluginState => {
  const manifest = manifestOf(record.plugin);
  const installSource = saved?.source;
  return {
    id: record.plugin.id,
    name: manifest?.name ?? record.plugin.id,
    ...(manifest === undefined
      ? {}
      : {
          version: manifest.version,
          ...(manifest.description === undefined ? {} : { description: manifest.description }),
          ...(manifest.settingsSchema === undefined
            ? {}
            : { settingsSchema: manifest.settingsSchema }),
          ...(manifest.contributes === undefined ? {} : { contributes: manifest.contributes }),
        }),
    permissions: manifest?.permissions ?? [],
    source: record.plugin.source,
    ...(record.plugin.source === "dev" ? { linkedFolder: record.plugin.folder } : {}),
    enabled: saved?.enabled === true,
    status: record.status,
    ...(record.failure === undefined ? {} : { failure: record.failure }),
    ...(record.revision === undefined ? {} : { revision: record.revision }),
    ...(installSource === undefined || record.plugin.source !== "installed"
      ? {}
      : {
          installSource: shownSource(installSource),
          ...(saved?.availableUpdate === undefined
            ? {}
            : { availableUpdate: { version: saved.availableUpdate } }),
        }),
    hasServer: manifest?.server !== undefined,
    hasWeb: manifest?.web !== undefined,
    ...("hasSkills" in record.plugin ? { hasSkills: record.plugin.hasSkills } : {}),
    ...(webFailure === undefined ? {} : { webFailure }),
    ...(serverFailure === undefined ? {} : { serverFailure }),
  };
};

// One loader for the packaged single executable and plain Node: a require created from an
// absolute path loads files from disk in both, and plugin code resolves its own imports.
const requireFromDisk = NodeModule.createRequire(process.execPath);

const isPluginDefinition = (value: unknown): value is PluginDefinition =>
  typeof value === "object" &&
  value !== null &&
  "activate" in value &&
  typeof value.activate === "function";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<never>();
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const crypto = yield* SecureRandom.SecureRandom;
  const services: PluginApiServices = {
    version: packageJson.version,
    settings: yield* PluginSettingsStore.PluginSettingsStore,
    storage: yield* PluginStorage.PluginStorage,
    orchestrator,
    eventStore,
    threads,
    projects: yield* ProjectStore.ProjectStoreV2,
    launches: yield* ThreadLaunchService.ThreadLaunchService,
    projectService: yield* ProjectService.ProjectService,
    git: yield* GitVcsDriver.GitVcsDriver,
    secretRequests: yield* SecretRequests.SecretRequests,
    textGeneration: yield* TextGeneration.TextGeneration,
    providers: yield* ProviderRegistry.ProviderRegistry,
    providerDrivers: yield* ProviderDriverRegistration.ProviderDriverRegistration,
    sourceControlDrivers: yield* SourceControlDrivers.SourceControlPluginDrivers,
    hooks: yield* PluginHooks.PluginHooks,
    runtimeRequests: makeRuntimeRequestHooks({ context, orchestrator, threads, crypto }),
    mcpTools: yield* PluginMcpTools.PluginMcpTools,
    httpRoutes: yield* PluginHttpRoutes.PluginHttpRoutes,
    environment: yield* ServerEnvironment.ServerEnvironment,
    serverSettings: yield* ServerSettings.ServerSettingsService,
    crypto,
  };
  const settingsStore = services.settings;
  const environmentThemes = yield* EnvironmentTheme.EnvironmentThemeService;
  const processRunner = yield* ProcessRunner.ProcessRunner;

  const pluginsDir = path.join(config.stateDir, "plugins");
  // Claude loads a plugin folder whole, with its commands, agents, hooks and MCP servers, so
  // agents get a generated folder holding only the plugin's skills. Copied, not linked: linking
  // a folder needs extra rights on Windows.
  const agentFoldersRoot = path.join(config.stateDir, "plugin-agents");
  const agentFolderOf = (pluginId: PluginId) => path.join(agentFoldersRoot, pluginId);
  const configPath = path.join(config.stateDir, "plugins.json");
  // One empty file per plugin whose server code is loading or activating. One still there at the
  // next start ended the server in a way the failure guard can't see, such as `process.exit`.
  const startingDir = path.join(config.stateDir, "plugin-starting");

  const records = yield* Ref.make<ReadonlyArray<PluginRecord>>([]);
  // Changes on every start, so a client can tell a restarted plugin from one that kept running.
  // Seeded with the clock so a restarted server never repeats a revision a client already saw.
  let revision = yield* Clock.currentTimeMillis;
  const nextRevision = () => ++revision;
  const pluginsConfig = yield* Ref.make<PluginsConfigFile>({});
  // By plugin id, for the start it was reported for: a new start's revision hides the old one.
  const webFailures = yield* Ref.make<
    ReadonlyMap<PluginId, { readonly revision: number; readonly message: string }>
  >(new Map());
  // Like web failures. A stopped plugin's leftover timers fail with no revision.
  const serverFailures = yield* Ref.make<
    ReadonlyMap<PluginId, { readonly revision: number | undefined; readonly message: string }>
  >(new Map());
  // Taken before `lifecycle`, never inside it. An install holds its plugin's lock from the swap
  // until the new version started or the old one is back, so no other change lands in between.
  const pluginLocks = yield* KeyedLock.make<PluginId>();
  const lifecycle = yield* Semaphore.make(1);
  const publishLock = yield* Semaphore.make(1);
  // Starts from the empty list clients get before any publish. Settings rescans on every visit,
  // and a list sent again would make every client and provider stream rebuild what it shows.
  const states = yield* SubscriptionRef.make<PluginStates>({ plugins: [], agentTools: false });
  // Update checks write plugins.json outside the lifecycle lock, so every read that is written
  // back, or kept as the current config, holds this one.
  const configLock = yield* Semaphore.make(1);
  const updateCheckLock = yield* Semaphore.make(1);
  const activations = yield* FiberMap.make<PluginId>();
  const hostScope = yield* Effect.scope;

  const statesOf = Effect.fn("PluginHost.statesOf")(function* (all: ReadonlyArray<PluginRecord>) {
    const saved = (yield* Ref.get(pluginsConfig)).plugins ?? {};
    const failures = yield* Ref.get(webFailures);
    const serverFailed = yield* Ref.get(serverFailures);
    return all.map((record) => {
      const webFailure = failures.get(record.plugin.id);
      const serverFailure = serverFailed.get(record.plugin.id);
      return toState(
        record,
        saved[record.plugin.id],
        webFailure !== undefined && webFailure.revision === record.revision
          ? webFailure.message
          : undefined,
        serverFailure !== undefined && serverFailure.revision === record.revision
          ? serverFailure.message
          : undefined,
      );
    });
  });
  const currentStates = SubscriptionRef.get(states).pipe(Effect.map(({ plugins }) => plugins));
  // The theme service reads every folder it is given, so it gets the list only when it changes.
  let themeDirectories: ReadonlyArray<EnvironmentTheme.PluginThemeDirectory> = [];
  // Agents get the management tools only once the user turns them on, so no turn pays for them
  // unasked.
  const offerAgentTools = Ref.get(pluginsConfig).pipe(
    Effect.map((config) => config.agentTools ?? false),
    Effect.tap(services.mcpTools.offerManagementTools),
  );
  const syncAgentTools = Effect.gen(function* () {
    const agentTools = yield* offerAgentTools;
    if ((yield* SubscriptionRef.get(states)).agentTools !== agentTools) {
      yield* SubscriptionRef.update(states, (current) => ({ ...current, agentTools }));
    }
  });
  // Reading and publishing under one lock, so a slower fiber cannot publish an older list last.
  const publishUnderLock = publishLock.withPermits(1)(
    Effect.gen(function* () {
      const all = yield* Ref.get(records);
      const plugins = yield* statesOf(all);
      // Still synced, so a saved choice applies at startup in an environment with no plugins.
      if (Equal.equals(plugins, (yield* SubscriptionRef.get(states)).plugins)) {
        return yield* syncAgentTools;
      }
      yield* services.mcpTools.setInstalledPlugins(plugins);
      // Every enabled plugin that has not failed, so a starting or restarting one keeps its themes:
      // windows would otherwise paint T3's colors, forget the saved theme, then switch back.
      const themes = all.flatMap((record, index) => {
        const state = plugins[index];
        return config.noPlugins !== true && state?.enabled === true && state.status !== "failed"
          ? [{ pluginId: record.plugin.id, directory: path.join(record.plugin.rootDir, "themes") }]
          : [];
      });
      if (!Equal.equals(themes, themeDirectories)) {
        yield* environmentThemes.setPluginThemeDirectories(themes);
        themeDirectories = themes;
      }
      const withSkills = all.flatMap((record, index) =>
        plugins[index]?.status === "active" && record.skills !== undefined
          ? [{ id: record.plugin.id, skills: record.skills }]
          : [],
      );
      yield* services.hooks.setSkillFolders(
        withSkills.map(({ id }) => {
          const folder = agentFolderOf(id);
          return { plugin: folder, skills: path.join(folder, "skills") };
        }),
        withSkills.flatMap(({ skills }) => skills),
      );
      yield* SubscriptionRef.set(states, { plugins, agentTools: yield* offerAgentTools });
    }),
  );
  // A caller that disconnects mid-publish must not leave a change it made unsent.
  const publishStates = Effect.uninterruptible(publishUnderLock);
  // A restart reads its theme files again, which an unchanged list would not.
  const rereadThemes = publishLock.withPermits(1)(
    Effect.suspend(() => environmentThemes.setPluginThemeDirectories(themeDirectories)),
  );
  const findRecord = (pluginId: string) =>
    Ref.get(records).pipe(Effect.map((all) => all.find((record) => record.plugin.id === pluginId)));
  // Callers publish first, so the list holds their change.
  const stateOf = (pluginId: PluginId) =>
    currentStates.pipe(
      Effect.flatMap((plugins) => {
        const state = plugins.find((candidate) => candidate.id === pluginId);
        return state === undefined
          ? Effect.fail(new PluginNotFoundError({ pluginId }))
          : Effect.succeed(state);
      }),
    );
  // Records are replaced by id; a shadowed duplicate keeps its own failure entry.
  const setRecord = (pluginId: PluginId, update: Omit<PluginRecord, "plugin">) =>
    Ref.update(records, (all) => {
      const index = all.findIndex((record) => record.plugin.id === pluginId);
      if (index === -1) return all;
      const next = [...all];
      next[index] = { plugin: all[index]!.plugin, ...update };
      return next;
    }).pipe(Effect.andThen(publishStates));

  // When each plugin's failure was last published, and the plugins whose next one is waiting.
  const failurePublishedAt = new Map<PluginId, number>();
  const failurePublishWaiting = new Set<PluginId>();
  // A timer that fails every second with the same text logs and publishes once.
  const recordServerFailure = Effect.fnUntraced(function* (pluginId: PluginId, error: unknown) {
    const record = yield* findRecord(pluginId);
    const message = errorText(error);
    const known = (yield* Ref.get(serverFailures)).get(pluginId);
    if (known?.revision === record?.revision && known?.message === message) return;
    yield* Ref.update(serverFailures, (all) =>
      new Map(all).set(pluginId, { revision: record?.revision, message }),
    );
    if (failurePublishWaiting.has(pluginId)) return;
    const publishedAt = failurePublishedAt.get(pluginId);
    const wait =
      publishedAt === undefined
        ? 0
        : publishedAt +
          Duration.toMillis(FAILURE_PUBLISH_INTERVAL) -
          (yield* Clock.currentTimeMillis);
    if (wait > 0) {
      failurePublishWaiting.add(pluginId);
      yield* Effect.sleep(Duration.millis(wait)).pipe(
        Effect.ensuring(Effect.sync(() => failurePublishWaiting.delete(pluginId))),
      );
    }
    failurePublishedAt.set(pluginId, yield* Clock.currentTimeMillis);
    yield* Effect.logWarning("plugin code failed outside a call", {
      pluginId,
      reason: (yield* Ref.get(serverFailures)).get(pluginId)?.message ?? message,
    });
    yield* publishStates;
  });
  // Recorded at once and outside the plugin's scope, where the guard hears of it, and in the
  // host's scope, so a publish still waiting ends with the host.
  const reportServerFailure = (pluginId: PluginId, error: unknown) =>
    pluginCodeScope.exit(() => {
      Effect.runForkWith(context)(
        Effect.forkIn(recordServerFailure(pluginId, error), hostScope, { startImmediately: true }),
      );
    });
  /**
   * Saves that the plugin crashed the server and turns it off, so the next start lists it as
   * failed with its switch off. Synchronous, because Node exits right after; it throws if the
   * write fails.
   */
  const recordCrash = (pluginId: PluginId, message: string) => {
    // From disk, like `writeConfig`, unless it can't be read.
    let last = Ref.getUnsafe(pluginsConfig);
    try {
      last = decodeConfigSync(NodeFS.readFileSync(configPath, "utf8"));
    } catch {
      // Such as a file edited by hand into invalid JSON.
    }
    const temporary = `${configPath}.crash-${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, `${encodeConfigSync(withCrash(last, pluginId, message))}\n`);
    NodeFS.renameSync(temporary, configPath);
    // The guard knows what stopped the server, so no plugin starting then is blamed next time.
    NodeFS.rmSync(startingDir, { recursive: true, force: true });
  };
  const failureGuard = makePluginFailureGuard({
    onRejection: reportServerFailure,
    onCrash: (pluginId, error) => recordCrash(pluginId, errorText(error)),
  });
  // Added before the teardown finalizer, so it runs after plugin cleanups.
  yield* Effect.addFinalizer(() => Effect.sync(failureGuard.uninstall));

  const readConfig = Effect.gen(function* () {
    const exists = yield* fs.exists(configPath);
    if (!exists) {
      const emptyConfig: PluginsConfigFile = {};
      return emptyConfig;
    }
    const raw = yield* fs.readFileString(configPath);
    return yield* decodeConfig(raw);
  }).pipe(Effect.mapError((cause) => new PluginConfigError({ path: configPath, cause })));

  const writeConfig = Effect.fnUntraced(function* (
    update: (current: PluginsConfigFile) => PluginsConfigFile,
  ) {
    const next = update(yield* readConfig);
    const contents = yield* encodeConfig(next).pipe(
      Effect.mapError((cause) => new PluginConfigError({ path: configPath, cause })),
    );
    yield* writeFileStringAtomically({ filePath: configPath, contents: `${contents}\n` }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) => new PluginConfigError({ path: configPath, cause })),
    );
    yield* Ref.set(pluginsConfig, next);
  }, configLock.withPermits(1));

  const writePlugin = (
    pluginId: PluginId,
    update: (record: PluginConfigRecord) => PluginConfigRecord,
  ) =>
    writeConfig((current) =>
      withPlugin(current, pluginId, update(current.plugins?.[pluginId] ?? {})),
    );

  /** Also forgets that the plugin crashed the server: the user chose what happens next. */
  const writeEnabled = (pluginId: PluginId, enabled: boolean) =>
    writePlugin(pluginId, (record) => ({ ...withoutCrash(record), enabled }));

  // A safety net, so a marker that can't be written doesn't stop a plugin from starting.
  const markStarting = (pluginId: PluginId) =>
    fs.makeDirectory(startingDir, { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(path.join(startingDir, pluginId), "")),
      Effect.catchCause((cause) =>
        Effect.logWarning("could not mark a plugin as starting", {
          pluginId,
          cause: Cause.pretty(cause).slice(0, 500),
        }),
      ),
    );
  const unmarkStarting = (pluginId: PluginId) =>
    fs.remove(path.join(startingDir, pluginId), { force: true }).pipe(Effect.ignore);

  /**
   * At startup, records every plugin a start left marked as one that stopped the server. A
   * plugin whose install was rolled back keeps its restored record: the new version crashed.
   */
  const recoverStarting = Effect.fnUntraced(
    function* (rolledBack: ReadonlySet<string>) {
      const marked = yield* fs
        .readDirectory(startingDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      if (marked.length === 0) return;
      const crashed = marked.filter((pluginId) => !rolledBack.has(pluginId));
      if (crashed.length > 0) {
        yield* writeConfig((current) => {
          let next = current;
          for (const pluginId of crashed) next = withCrash(next, pluginId, STOPPED_WHILE_STARTING);
          return next;
        });
      }
      yield* fs.remove(startingDir, { recursive: true, force: true }).pipe(Effect.ignore);
    },
    Effect.catchTags({
      PluginConfigError: (error) =>
        Effect.logWarning("could not update plugins.json", { path: error.path }),
    }),
  );

  // Aborts first so handlers and iterators stop, then runs cleanups newest first. Teardown also
  // runs where interruption is off, so the deadline gets an interruptible region to cut.
  const teardown = Effect.fnUntraced(function* (pluginId: PluginId, activation: PluginActivation) {
    activation.controller.abort();
    const timedOut = yield* Effect.forEach(
      activation.cleanups.toReversed(),
      (cleanup) =>
        runPluginCode({ pluginId, activation }, () => cleanup(), { afterStop: true }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("plugin cleanup failed", { pluginId, reason: error.message }),
          ),
        ),
      { discard: true },
    ).pipe(Effect.interruptible, Effect.timeoutOption(CLEANUP_DEADLINE), Effect.map(Option.isNone));
    if (timedOut) yield* Effect.logWarning("plugin cleanup timed out", { pluginId });
    activation.ended.abort();
    yield* PubSub.shutdown(activation.publications);
  });

  const loadDefinition = (plugin: DiscoveredPlugin, entry: string) =>
    Effect.try({
      try: () => {
        const prefix = `${plugin.rootDir}${path.sep}`;
        // The manifest's path is checked as text; a link inside the folder could still lead out.
        const entryPath = NodeFS.realpathSync(path.join(plugin.rootDir, entry));
        // A folder would load whatever Node's package resolution picks inside it.
        if (!NodeFS.statSync(entryPath).isFile()) {
          throw new Error(`The server entry ${entry} is not a file.`);
        }
        // The module Node would load, checked again in case it resolves somewhere else.
        const modulePath = NodeFS.realpathSync(requireFromDisk.resolve(entryPath));
        if (!entryPath.startsWith(prefix) || !modulePath.startsWith(prefix)) {
          throw new Error(`The server entry ${entry} leads outside the plugin folder.`);
        }
        // Drop every cached module under the plugin so reload runs current code. Node still
        // holds the old instances until the server restarts.
        for (const cached of Object.keys(requireFromDisk.cache)) {
          if (cached.startsWith(prefix)) Reflect.deleteProperty(requireFromDisk.cache, cached);
        }
        const exported: unknown = pluginCodeScope.run({ pluginId: plugin.id }, () =>
          requireFromDisk(modulePath),
        );
        // Bundlers that compile `export default` to CommonJS put the definition on `default`.
        const definition =
          typeof exported === "object" && exported !== null && "default" in exported
            ? exported.default
            : exported;
        if (!isPluginDefinition(definition)) {
          throw new Error("The server entry does not export a plugin with an activate function.");
        }
        return definition;
      },
      catch: (cause) => new PluginCodeError({ cause }),
    });

  // Web files are served from the plugin's real folder; a path or symlink out of `within` is refused.
  const readWebFile = Effect.fnUntraced(function* (within: string, file: string | undefined) {
    const notFound = { status: 404, body: "Not found." };
    if (file === undefined) return notFound;
    const resolved = yield* fs.realPath(file).pipe(Effect.option);
    if (Option.isNone(resolved)) return notFound;
    const real = resolved.value;
    if (real !== within && !real.startsWith(`${within}${path.sep}`)) return notFound;
    const info = yield* fs.stat(real).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") return notFound;
    const body = yield* fs.readFile(real).pipe(Effect.option);
    if (Option.isNone(body)) return notFound;
    const extension = path.extname(real).toLowerCase();
    return {
      status: 200,
      headers: {
        "content-type": Option.match(Mime.getType(real), {
          onNone: () => "application/octet-stream",
          onSome: (type) => (type.startsWith("text/") ? `${type}; charset=utf-8` : type),
        }),
        // Sandboxed like T3's own SVG assets, so one opened as a page runs no script on T3's
        // origin.
        ...(extension === ".svg" ? { "content-security-policy": SVG_CONTENT_SECURITY_POLICY } : {}),
        "cache-control": "no-store",
      },
      body: body.value,
    };
  });

  const serveWebFiles = Effect.fnUntraced(function* (plugin: DiscoveredPlugin, entry: string) {
    const register = (
      routePath: string,
      read: (requestPath: string) => string | undefined,
      within: string,
    ) =>
      services.httpRoutes
        .register({
          pluginId: plugin.id,
          method: "GET",
          path: routePath,
          handler: (request) => readWebFile(within, read(request.path)),
        })
        .pipe(Effect.orDie);
    yield* register("/web.js", () => path.join(plugin.rootDir, entry), plugin.rootDir);
    const assetsDir = yield* fs.realPath(path.join(plugin.rootDir, "assets")).pipe(Effect.option);
    // A symlinked `assets` folder outside the plugin would serve whatever it points at.
    if (Option.isSome(assetsDir) && assetsDir.value.startsWith(`${plugin.rootDir}${path.sep}`)) {
      yield* register(
        "/assets/*",
        (requestPath) => {
          try {
            return path.join(
              assetsDir.value,
              decodeURIComponent(requestPath.slice("/assets/".length)),
            );
          } catch {
            // A malformed escape names no file.
            return undefined;
          }
        },
        assetsDir.value,
      );
    }
  });

  // Read once per start, so provider lists name each skill without reading files.
  const skillsIn = (plugin: DiscoveredPlugin, skillsDir: string) =>
    fs.readDirectory(skillsDir).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.flatMap((folders) =>
        Effect.forEach(folders.toSorted(), (folder) => {
          const skillPath = path.join(skillsDir, folder, "SKILL.md");
          return fs.readFileString(skillPath).pipe(
            Effect.map((contents): ReadonlyArray<PluginHooks.PluginSkill> => {
              const frontmatter = parseSkillFrontmatter(contents);
              // Agents cannot load a skill they cannot parse, and agent-only skills stay unlisted.
              if (
                frontmatter.kind === "malformed" ||
                (frontmatter.kind === "parsed" && frontmatter.userInvocable === false)
              ) {
                return [];
              }
              return [
                {
                  pluginId: plugin.id,
                  pluginName: manifestOf(plugin)?.name ?? plugin.id,
                  folder,
                  path: skillPath,
                  ...(frontmatter.kind === "parsed" && frontmatter.name !== undefined
                    ? { name: frontmatter.name }
                    : {}),
                  ...(frontmatter.kind === "parsed" && frontmatter.description !== undefined
                    ? { description: frontmatter.description }
                    : {}),
                },
              ];
            }),
            Effect.orElseSucceed((): ReadonlyArray<PluginHooks.PluginSkill> => []),
          );
        }),
      ),
      Effect.map((lists) => lists.flat()),
    );
  const removeAgentFolder = (pluginId: PluginId) =>
    fs.remove(agentFolderOf(pluginId), { recursive: true, force: true }).pipe(Effect.ignore);
  const prepareAgentFolder = Effect.fn("PluginHost.prepareAgentFolder")(
    function* (plugin: DiscoveredPlugin, name: string) {
      yield* removeAgentFolder(plugin.id);
      const skills = path.join(plugin.rootDir, "skills");
      if (!(yield* fs.exists(skills))) return undefined;
      const target = agentFolderOf(plugin.id);
      yield* fs.makeDirectory(path.join(target, ".claude-plugin"), { recursive: true });
      const manifest = yield* encodeClaudePluginManifest({
        name: plugin.id,
        description: `Skills from the Ciel plugin ${name}.`,
      });
      yield* fs.writeFileString(
        path.join(target, ".claude-plugin", "plugin.json"),
        `${manifest}\n`,
      );
      yield* fs.copy(skills, path.join(target, "skills"));
      return yield* skillsIn(plugin, path.join(target, "skills"));
    },
    (effect, plugin) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not prepare a plugin's skills for agents", {
            pluginId: plugin.id,
            cause: Cause.pretty(cause).slice(0, 500),
          }).pipe(Effect.andThen(removeAgentFolder(plugin.id)), Effect.as(undefined)),
        ),
      ),
  );

  const activatePlugin = Effect.fnUntraced(function* (plugin: DiscoveredPlugin) {
    const manifest = manifestOf(plugin);
    if (manifest === undefined) return;
    if (!satisfiesSemverRange(packageJson.version, manifest.engines.ciel)) {
      return yield* setRecord(plugin.id, {
        status: "failed",
        failure: {
          stage: "compatibility",
          message: `Needs Ciel ${manifest.engines.ciel}; this server is ${packageJson.version}.`,
        },
      });
    }
    if (manifest.web !== undefined) {
      const webEntry = yield* fs
        .realPath(path.join(plugin.rootDir, manifest.web))
        .pipe(Effect.option);
      const isFile =
        Option.isSome(webEntry) &&
        (yield* fs.stat(webEntry.value).pipe(
          Effect.map((info) => info.type === "File"),
          Effect.orElseSucceed(() => false),
        ));
      if (
        !isFile ||
        Option.isNone(webEntry) ||
        !webEntry.value.startsWith(`${plugin.rootDir}${path.sep}`)
      ) {
        return yield* setRecord(plugin.id, {
          status: "failed",
          failure: {
            stage: "load",
            message: `The web entry ${manifest.web} is missing, is not a file, or leads outside the plugin folder.`,
          },
        });
      }
    }
    if (manifest.server === undefined) {
      if (manifest.web !== undefined) yield* serveWebFiles(plugin, manifest.web);
      const skills = yield* prepareAgentFolder(plugin, manifest.name);
      return yield* setRecord(plugin.id, { status: "active", revision: nextRevision(), skills });
    }
    yield* setRecord(plugin.id, { status: "loading" });
    const server = manifest.server;
    // Marked while its code loads and activates, so a start that ends the server, such as with
    // process.exit, leaves the mark for the next start to find.
    yield* Effect.acquireUseRelease(
      markStarting(plugin.id),
      () =>
        Effect.gen(function* () {
          // Before loading, since a module can start timers as it loads.
          failureGuard.watch(`${plugin.rootDir}${path.sep}`, plugin.id);
          const definition = yield* Effect.exit(loadDefinition(plugin, server));
          if (definition._tag === "Failure") {
            // The web routes went up before the code loaded, and nothing will serve them.
            yield* services.httpRoutes.unregisterPlugin(plugin.id);
            return yield* setRecord(plugin.id, {
              status: "failed",
              failure: { stage: "load", message: errorText(Cause.squash(definition.cause)) },
            });
          }
          const activation = makePluginActivation(
            yield* PubSub.sliding<PluginPublication>(PUBLICATION_BUFFER),
          );
          const api = makePluginApi({
            id: plugin.id,
            name: manifest.name,
            rootDir: plugin.rootDir,
            settingsSchema: manifest.settingsSchema,
            activation,
            context,
            services,
            // A stopped activation's late failure would land on the plugin's next start.
            onFailure: (error) => {
              if (!activation.controller.signal.aborted) reportServerFailure(plugin.id, error);
            },
          });
          // Only `activate` can be interrupted. A stop that lands after it waits until the record holds
          // the activation, so `stopPlugin` always finds what to tear down.
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const activated = yield* restore(
                runPluginCode({ pluginId: plugin.id, activation }, () =>
                  definition.value.activate(api),
                ).pipe(Effect.timeoutOption(ACTIVATE_DEADLINE)),
              ).pipe(Effect.exit);
              if (activated._tag === "Success" && Option.isSome(activated.value)) {
                // What it registered while loading is offered only now, its web files too.
                markStarted(activation);
                if (manifest.web !== undefined) yield* serveWebFiles(plugin, manifest.web);
                const skills = yield* prepareAgentFolder(plugin, manifest.name);
                yield* setRecord(plugin.id, {
                  status: "active",
                  activation,
                  revision: nextRevision(),
                  skills,
                });
                return yield* Effect.logInfo("plugin activated", { pluginId: plugin.id });
              }
              yield* teardown(plugin.id, activation);
              yield* services.httpRoutes.unregisterPlugin(plugin.id);
              // Whatever stopped the activation may set the plugin's next status, or fail first.
              if (activated._tag === "Failure" && Cause.hasInterruptsOnly(activated.cause)) {
                return yield* setRecord(plugin.id, { status: "disabled" });
              }
              const message =
                activated._tag === "Failure"
                  ? errorText(Cause.squash(activated.cause))
                  : `activate did not finish within ${Duration.toSeconds(ACTIVATE_DEADLINE)} seconds.`;
              yield* Effect.logWarning("plugin failed to activate", {
                pluginId: plugin.id,
                reason: message,
              });
              yield* setRecord(plugin.id, {
                status: "failed",
                failure: { stage: "activate", message },
              });
            }),
          );
        }),
      () => unmarkStarting(plugin.id),
    );
  });

  /**
   * Interrupts a pending activation, then tears down a finished one. The record stops routing
   * calls before cleanups run; the caller sets the plugin's next status.
   */
  const stopPlugin = Effect.fnUntraced(function* (pluginId: PluginId) {
    yield* FiberMap.remove(activations, pluginId);
    // A failure from before the stop, even one while loading, which has no revision, belongs to
    // that start; failures of code left running after it are recorded again.
    yield* Ref.update(serverFailures, (all) => {
      const next = new Map(all);
      next.delete(pluginId);
      return next;
    });
    yield* removeAgentFolder(pluginId);
    // Its next start reads settings.json again, so an edit by hand takes effect on a reload.
    yield* settingsStore.forget(pluginId);
    // Web-only plugins have no activation but still serve their bundle.
    yield* services.httpRoutes.unregisterPlugin(pluginId);
    const record = yield* findRecord(pluginId);
    if (record?.activation === undefined) return;
    yield* setRecord(pluginId, { status: "disabled" });
    yield* teardown(pluginId, record.activation);
  });

  const startPlugin = (plugin: DiscoveredPlugin) =>
    config.noPlugins === true
      ? setRecord(plugin.id, {
          status: "disabled",
          failure: {
            stage: "skipped",
            message:
              "Ciel started with --no-plugins, so no plugin runs until it restarts without it.",
          },
        })
      : FiberMap.run(activations, plugin.id, activatePlugin(plugin)).pipe(Effect.asVoid);

  // A plugin that stopped the server was turned off then, or the restart would only crash again.
  const initialRecord = (plugin: DiscoveredPlugin, found: Found): PluginRecord => {
    if ("failure" in plugin) return { plugin, status: "failed", failure: plugin.failure };
    const saved = found[plugin.id];
    if (saved?.crashed !== undefined) {
      return { plugin, status: "failed", failure: { stage: "crash", message: saved.crashed } };
    }
    return { plugin, status: saved?.enabled === true ? "loading" : "disabled" };
  };
  // A shadowed copy keeps its manifest for its row, but started it would take over the record
  // of the copy in use, which shares its id.
  const startsAtDiscovery = (plugin: DiscoveredPlugin, found: Found) =>
    initialRecord(plugin, found).status === "loading";

  // Startup tolerates an unreadable plugins.json; an explicit reload reports it instead.
  const discover = Effect.fnUntraced(function* (lenient: boolean) {
    const emptyConfig: PluginsConfigFile = {};
    const current = yield* (
      lenient
        ? readConfig.pipe(
            Effect.catchTags({
              PluginConfigError: (error) =>
                Effect.logWarning("ignoring unreadable plugins.json", { path: error.path }).pipe(
                  Effect.as(emptyConfig),
                ),
            }),
          )
        : readConfig
    ).pipe(
      Effect.tap((config) => Ref.set(pluginsConfig, config)),
      configLock.withPermits(1),
    );
    const plugins = yield* discoverPlugins({ pluginsDir, devPaths: current.devPaths ?? [] }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const found: Found = current.plugins ?? {};
    return { plugins, found };
  });

  const stagingRoot = path.join(config.stateDir, "plugin-staging");
  const decodeManifestJson = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginManifest));
  const installFailed = (reason: string) => (cause: unknown) =>
    new PluginInstallError({ reason, cause });
  /** A journal file's contents, or nothing when it was never written. */
  const readJournalFile = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    );

  // Staging folders of rollbacks that failed, by the plugin folder they put back. A later swap of
  // that folder finishes one first, or the next start would undo the swap.
  const unfinishedRollbacks = new Map<string, string>();

  /**
   * Puts back the version a swap replaced and its plugins.json record, then drops the staging
   * folder, and returns the plugin's id when the journal names it. It picks up wherever an earlier
   * attempt stopped, and keeps the folder until both are back, so the next start can try again.
   */
  const rollBack = Effect.fn("PluginHost.rollBack")(
    function* (stagingDir: string, target: string) {
      const previous = path.join(stagingDir, "previous");
      if (yield* fs.exists(previous)) {
        const failed = path.join(stagingDir, "failed");
        if (yield* fs.exists(target)) {
          yield* fs.remove(failed, { recursive: true, force: true });
          yield* fs.rename(target, failed);
        }
        yield* fs.makeDirectory(pluginsDir, { recursive: true });
        yield* fs.rename(previous, target);
      }
      const replaced = yield* readJournalFile(path.join(stagingDir, STAGING_REPLACED_FILE));
      const pluginId = Option.isSome(replaced)
        ? yield* decodeReplacedRecord(replaced.value).pipe(
            Effect.tap(({ pluginId, record }) =>
              writeConfig((current) => withPlugin(current, pluginId, record)),
            ),
            Effect.map(({ pluginId }) => pluginId),
          )
        : undefined;
      yield* fs.remove(stagingDir, { recursive: true, force: true });
      return pluginId;
    },
    (effect, stagingDir, target) =>
      effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (exit._tag === "Success") unfinishedRollbacks.delete(target);
            else unfinishedRollbacks.set(target, stagingDir);
          }),
        ),
      ),
    Effect.mapError(
      installFailed("Could not put the previous version back. Restart Ciel to finish."),
    ),
  );
  // Also by the id in its journal: a folder the rollback emptied is no longer the plugin's.
  const unfinishedRollbackOf = (pluginId: PluginId, folder: string) =>
    Effect.findFirst([...unfinishedRollbacks], ([target, stagingDir]) =>
      target === folder
        ? Effect.succeed(true)
        : readJournalFile(path.join(stagingDir, STAGING_REPLACED_FILE)).pipe(
            Effect.flatMap((raw) => Effect.transposeOption(Option.map(raw, decodeReplacedRecord))),
            Effect.map(Option.exists((replaced) => replaced.pluginId === pluginId)),
            Effect.orElseSucceed(() => false),
          ),
    ).pipe(Effect.map(Option.map(([target, stagingDir]) => ({ target, stagingDir }))));

  // An install interrupted mid-swap (a crash) can leave the old version only in staging. Put it
  // back, then drop every leftover staging folder.
  // Listed while the layer builds, before the server serves requests, so recovery never touches
  // the staging folder of an install that starts after that.
  const leftoverStaging = yield* fs
    .readDirectory(stagingRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  /** Returns the ids of the plugins it rolled back. */
  const recoverStaging = Effect.forEach(leftoverStaging, (entry) => {
    const stagingDir = path.join(stagingRoot, entry);
    return Effect.gen(function* () {
      // The folder the old version came from, written before it moved. A copy found by hand
      // under another name goes back there, not to a folder named after its id.
      const target = yield* readJournalFile(path.join(stagingDir, STAGING_TARGET_FILE));
      // Nothing moved yet, or the new version started.
      if (Option.isNone(target)) {
        yield* fs.remove(stagingDir, { recursive: true, force: true });
        return undefined;
      }
      // The journal names the destination, so recovery checks it is a plugin's own folder.
      if (path.dirname(path.resolve(target.value)) !== pluginsDir) {
        yield* Effect.logWarning("ignoring a plugin staging folder with a foreign destination", {
          path: stagingDir,
        });
        return undefined;
      }
      return yield* rollBack(stagingDir, target.value);
    }).pipe(
      // Kept, so a later start can try again instead of deleting the only copy.
      Effect.catchCause((cause) =>
        Effect.logWarning("could not recover an interrupted plugin install", {
          path: stagingDir,
          cause: Cause.pretty(cause).slice(0, 500),
        }).pipe(Effect.as(undefined)),
      ),
    );
  }).pipe(Effect.map((ids) => new Set(ids.filter((pluginId) => pluginId !== undefined))));

  const startup = lifecycle.withPermits(1)(
    Effect.gen(function* () {
      yield* recoverStarting(yield* recoverStaging);
      // Folders of plugins the last run left active; activation writes them again.
      yield* fs.remove(agentFoldersRoot, { recursive: true, force: true }).pipe(Effect.ignore);
      const { plugins, found } = yield* discover(true);
      yield* Ref.set(
        records,
        plugins.map((plugin) => initialRecord(plugin, found)),
      );
      yield* publishStates;
      // Each plugin activates in its own fiber, so a slow one delays nobody else.
      for (const plugin of plugins) {
        if (startsAtDiscovery(plugin, found)) yield* startPlugin(plugin);
      }
    }),
  );

  // Lifecycle changes run in the host's scope, so a caller that disconnects only stops waiting
  // and never leaves a plugin half torn down.
  const inHost = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.forkIn(hostScope), Effect.flatMap(Fiber.join));
  const runLifecycle = lifecycle.withPermits(1);

  const awaitActivation = (pluginId: PluginId) =>
    FiberMap.get(activations, pluginId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (fiber) => Effect.asVoid(Fiber.await(fiber)),
        }),
      ),
    );
  // Waits outside the plugin's lock, so a stop asked meanwhile cuts the start short, then for
  // the change that cut it, so the state is the one that change left.
  const settle = (pluginId: PluginId): Effect.Effect<PluginState, PluginNotFoundError> =>
    FiberMap.get(activations, pluginId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => stateOf(pluginId),
          onSome: (fiber) =>
            Fiber.await(fiber).pipe(
              Effect.andThen(pluginLocks.withLock(pluginId, Effect.void)),
              Effect.andThen(Effect.suspend(() => settle(pluginId))),
            ),
        }),
      ),
    );

  // By plugin id, the changes that will stop it and are waiting for its lock. An install holding
  // the lock ends its new version's start while one waits, instead of making it wait for that.
  // A count, not an event, so an install that looks after one asked still sees it.
  const pendingStops = yield* SubscriptionRef.make<ReadonlyMap<PluginId, number>>(new Map());
  const countStop = (pluginId: PluginId, change: 1 | -1) =>
    SubscriptionRef.update(pendingStops, (all) => {
      const next = new Map(all);
      const count = (all.get(pluginId) ?? 0) + change;
      if (count === 0) next.delete(pluginId);
      else next.set(pluginId, count);
      return next;
    });
  const stopPending = (pluginId: PluginId) =>
    SubscriptionRef.get(pendingStops).pipe(Effect.map((all) => all.has(pluginId)));
  const stopAsked = (pluginId: PluginId) =>
    SubscriptionRef.changes(pendingStops).pipe(
      Stream.filter((all) => all.has(pluginId)),
      Stream.runHead,
    );
  /** Takes the plugin's lock for a change that stops it when `acts` says, as things stand, it will. */
  const withStopLock = Effect.fnUntraced(function* <A, E>(
    pluginId: PluginId,
    acts: Effect.Effect<boolean>,
    effect: Effect.Effect<A, E>,
  ) {
    if (!(yield* acts)) return yield* pluginLocks.withLock(pluginId, effect);
    let waiting = true;
    const arrived = Effect.suspend(() => {
      if (!waiting) return Effect.void;
      waiting = false;
      return countStop(pluginId, -1);
    });
    return yield* Effect.acquireUseRelease(
      countStop(pluginId, 1),
      () => pluginLocks.withLock(pluginId, arrived.pipe(Effect.andThen(effect))),
      () => arrived,
    );
  });

  const setEnabled: PluginHost["Service"]["setEnabled"] = Effect.fn("PluginHost.setEnabled")((
    pluginId,
    enabled,
  ) => {
    const change = runLifecycle(
      Effect.gen(function* () {
        const record = yield* findRecord(pluginId);
        if (record === undefined) return yield* new PluginNotFoundError({ pluginId });
        yield* writeEnabled(pluginId, enabled);
        if ("failure" in record.plugin) return yield* publishStates;
        // Enabling a plugin that is running or starting keeps it; a failed one is retried.
        if (enabled && (record.status === "active" || record.status === "loading")) {
          return yield* publishStates;
        }
        yield* stopPlugin(pluginId);
        if (enabled) {
          yield* startPlugin(record.plugin);
        } else {
          yield* setRecord(pluginId, { status: "disabled" });
        }
      }),
    );
    // Turning off stops only a plugin whose switch is on.
    const switchedOn = Ref.get(pluginsConfig).pipe(
      Effect.map((config) => config.plugins?.[pluginId]?.enabled === true),
    );
    return inHost(
      (enabled
        ? pluginLocks.withLock(pluginId, change)
        : withStopLock(pluginId, switchedOn, change)
      ).pipe(Effect.andThen(settle(pluginId))),
    );
  });

  // Plugins an install swapped and has not restarted yet. Other rescans leave them as they are,
  // or they would start the new version before the install does.
  const awaitingRestart = new Set<PluginId>();

  /**
   * Rescans the plugin folders and lists what appeared; `restart` also restarts with new code, or
   * with `start` false only reads it again and leaves it stopped.
   */
  const rediscover = Effect.fnUntraced(function* (restart: PluginId | undefined, start = true) {
    // Reloading a plugin that stopped the server clears that failure; it stays off until turned on.
    if (restart !== undefined) {
      const latest = yield* readConfig;
      if (latest.plugins?.[restart]?.crashed !== undefined) {
        yield* writePlugin(restart, withoutCrash);
      }
    }
    const { plugins: discovered, found } = yield* discover(false);
    if (restart !== undefined) yield* stopPlugin(restart);
    const busy = new Set([...awaitingRestart].filter((pluginId) => pluginId !== restart));
    const plugins = discovered.filter((plugin) => !busy.has(plugin.id));
    const known = yield* Ref.get(records);
    // A record survives only while discovery still finds the same copy the same way. One whose copy
    // changed, such as a link that was shadowed until the installed copy went, starts over.
    const sameCopy = (record: (typeof known)[number], plugin: (typeof plugins)[number]) =>
      record.plugin.id === plugin.id &&
      record.plugin.folder === plugin.folder &&
      "failure" in record.plugin === "failure" in plugin;
    const next = plugins.map((plugin) => {
      const kept =
        plugin.id === restart ? undefined : known.find((record) => sameCopy(record, plugin));
      return { plugin, kept };
    });
    // Copies that are gone or changed stop, or they would keep running unlisted.
    for (const record of known) {
      if (
        record.plugin.id !== restart &&
        !busy.has(record.plugin.id) &&
        !next.some(({ kept }) => kept === record) &&
        !("failure" in record.plugin)
      ) {
        yield* stopPlugin(record.plugin.id);
      }
    }
    // In discovery's order, which puts the copy in use before the copies it shadows. A kept copy
    // that runs nothing takes discovery's reason, which names the copy now in use. Kept records
    // are read again here: one still starting may have finished while the others stopped.
    yield* Ref.update(records, (current) => [
      ...next.map(({ plugin, kept }): PluginRecord => {
        if (kept === undefined) {
          const record = initialRecord(plugin, found);
          return !start && plugin.id === restart && record.status === "loading"
            ? { ...record, status: "disabled" }
            : record;
        }
        const latest = current.find((record) => record.plugin === kept.plugin) ?? kept;
        if ("failure" in plugin) return { ...latest, plugin, failure: plugin.failure };
        // One that runs nothing takes the files found now, so starting it loads their manifest.
        return latest.status === "active" || latest.status === "loading"
          ? latest
          : { ...latest, plugin };
      }),
      ...current.filter((record) => busy.has(record.plugin.id)),
    ]);
    yield* publishStates;
    for (const { plugin, kept } of next) {
      if (
        kept === undefined &&
        (start || plugin.id !== restart) &&
        startsAtDiscovery(plugin, found)
      ) {
        yield* startPlugin(plugin);
      }
    }
    return discovered;
  });

  /**
   * Restarts a plugin with fresh code without waiting for its start, or with `start` false reads
   * it again and leaves it stopped. Callers hold its lock.
   */
  const restart = Effect.fnUntraced(function* (pluginId: PluginId, start = true) {
    const plugins = yield* runLifecycle(rediscover(pluginId, start));
    if (!plugins.some((plugin) => plugin.id === pluginId)) {
      return yield* new PluginNotFoundError({ pluginId });
    }
    yield* rereadThemes;
  });

  const listed = (pluginId: PluginId) =>
    findRecord(pluginId).pipe(Effect.map((record) => record !== undefined));
  const reload: PluginHost["Service"]["reload"] = Effect.fn("PluginHost.reload")((pluginId) =>
    inHost(
      withStopLock(pluginId, listed(pluginId), restart(pluginId)).pipe(
        Effect.andThen(settle(pluginId)),
      ),
    ),
  );

  const rescan = Effect.fn("PluginHost.rescan")(function* () {
    // The docs tell people to copy plugin folders here, so it has to exist.
    yield* fs.makeDirectory(pluginsDir, { recursive: true }).pipe(Effect.ignore);
    yield* inHost(runLifecycle(rediscover(undefined)));
    return { plugins: yield* currentStates };
  });

  const readSourceManifest = (folder: string) =>
    readPluginManifestFile(folder).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.flatMap((read) => {
        switch (read._tag) {
          case "Missing":
            return Effect.fail(
              new PluginInstallError({ reason: "The source has no ciel-plugin.json." }),
            );
          case "TooLarge":
            return Effect.fail(
              new PluginInstallError({
                reason: `The source's ciel-plugin.json is larger than ${read.limit} bytes.`,
              }),
            );
          case "Read":
            return decodeManifestJson(read.raw).pipe(
              Effect.mapError(
                installFailed("The source's ciel-plugin.json is not a valid manifest."),
              ),
            );
        }
      }),
    );

  // Prompts off, and only transports that cannot run commands (no `ext::`).
  const runGit = (args: ReadonlyArray<string>) =>
    processRunner.run({
      command: "git",
      args: [...args],
      timeout: "2 minutes",
      env: {
        ...process.env,
        ...STATUS_UPSTREAM_REFRESH_ENV,
        GIT_ALLOW_PROTOCOL: "https:http:ssh:git:file",
      },
    });

  // The upload schema checks that every path stays inside `into`.
  const writeFiles = Effect.fnUntraced(function* (
    files: ReadonlyArray<PluginUploadFile>,
    into: string,
  ) {
    for (const file of files) {
      const target = path.join(into, ...file.path.split("/"));
      yield* fs
        .makeDirectory(path.dirname(target), { recursive: true })
        .pipe(
          Effect.andThen(fs.writeFile(target, file.contents)),
          Effect.mapError(installFailed(`Could not write ${file.path}.`)),
        );
    }
  });

  // Plugins run with T3's own access, so install takes code only from the sources the user named.
  const fetchSource = Effect.fnUntraced(function* (source: PluginInstallSource, into: string) {
    if (source.type === "path") {
      const from = path.resolve(source.path);
      const info = yield* fs
        .stat(from)
        .pipe(Effect.mapError(installFailed(`${source.path} does not exist on the server.`)));
      if (info.type !== "Directory") {
        return yield* new PluginInstallError({ reason: `${source.path} is not a folder.` });
      }
      // Before copying, so a folder that is not a plugin (a home folder) is never copied.
      yield* readSourceManifest(from);
      // Copied rather than linked: the installed plugin never changes when the source does.
      yield* fs
        .copy(from, into)
        .pipe(Effect.mapError(installFailed(`Could not copy ${source.path}.`)));
      return undefined;
    }
    const result = yield* runGit([
      "clone",
      "--depth",
      "1",
      ...(source.ref === undefined ? [] : ["--branch", source.ref]),
      "--",
      source.url,
      into,
    ]).pipe(Effect.mapError(installFailed("Could not run git.")));
    if (result.code !== 0) {
      return yield* new PluginInstallError({
        reason: `git clone failed: ${withoutCredentials(result.stderr.trim(), source).slice(-300) || `exit ${result.code}`}`,
      });
    }
    const head = yield* runGit(["-C", into, "rev-parse", "HEAD"]).pipe(Effect.option);
    yield* fs.remove(path.join(into, ".git"), { recursive: true, force: true }).pipe(Effect.ignore);
    return Option.isSome(head) && head.value.code === 0 ? head.value.stdout.trim() : undefined;
  });

  /**
   * Whether `next` installs from where `recorded` did: the same folder however it is written, or
   * the same repository whatever ref each names.
   */
  // Windows and macOS volumes ignore case in paths by default.
  const folderKey = (folder: string) =>
    platform === "win32" || platform === "darwin"
      ? path.resolve(folder).toLowerCase()
      : path.resolve(folder);
  const sameSource = (
    recorded: PluginInstallSource | undefined,
    next: PluginInstallSource | undefined,
  ) => {
    if (recorded === undefined || next === undefined) return recorded === next;
    switch (next.type) {
      case "path":
        return recorded.type === "path" && folderKey(recorded.path) === folderKey(next.path);
      case "git":
        return recorded.type === "git" && recorded.url === next.url;
    }
  };

  /** The commit installing `source` would fetch now. */
  const remoteCommit = Effect.fnUntraced(function* (
    source: Extract<PluginInstallSource, { readonly type: "git" }>,
  ) {
    const result = yield* runGit(["ls-remote", "--", source.url, ...lsRemotePatterns(source.ref)]);
    // A failed lookup is not "no newer version": the check keeps what it found before.
    if (result.code !== 0) {
      return yield* new PluginInstallError({
        reason: `git ls-remote failed: ${withoutCredentials(result.stderr.trim(), source).slice(-300) || `exit ${result.code}`}`,
      });
    }
    return commitFromLsRemote(result.stdout, source.ref);
  });

  // Each swap or removal of a plugin's installed folder, so an update or an update check that
  // started before one can tell.
  const installGenerations = new Map<PluginId, number>();
  const bumpGeneration = (pluginId: PluginId) => {
    const next = (installGenerations.get(pluginId) ?? 0) + 1;
    installGenerations.set(pluginId, next);
    return next;
  };

  /** Folders discovery would read now, so an install never adds one past its limit. */
  const pluginFolderCount = Effect.gen(function* () {
    const entries = yield* fs
      .readDirectory(pluginsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const folders = yield* Effect.filter(
      entries.filter((entry) => !entry.startsWith(".")),
      (entry) =>
        fs.stat(path.join(pluginsDir, entry)).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ),
    );
    return folders.length + ((yield* Ref.get(pluginsConfig)).devPaths?.length ?? 0);
  });

  const installInHost = Effect.fnUntraced(function* (
    origin: InstallOrigin,
    /**
     * Set by `update`: the installation it started from, which must still be there, from the
     * same source and folder and not replaced since, when the swap begins, and the id the source
     * must still provide.
     */
    expected:
      | {
          readonly id: PluginId;
          readonly folder: string;
          readonly source: PluginInstallSource;
          readonly generation: number;
        }
      | undefined,
  ) {
    const source = "source" in origin ? origin.source : undefined;
    const id = yield* services.crypto.uuidV4().pipe(Effect.orDie);
    const stagingDir = path.join(stagingRoot, id);
    const staged = path.join(stagingDir, "plugin");
    const previous = path.join(stagingDir, "previous");
    // Set once the journal is written. From then on only a commit or a finished rollback drops
    // the staging folder, which may hold the old version's only copy.
    let journaled = false;
    yield* Effect.addFinalizer(() =>
      journaled
        ? Effect.void
        : fs.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore),
    );
    yield* fs
      .makeDirectory(stagingDir, { recursive: true })
      .pipe(Effect.mapError(installFailed("Could not create the staging folder.")));
    const fetched =
      "source" in origin
        ? yield* fetchSource(origin.source, staged)
        : yield* writeFiles(origin.files, staged).pipe(Effect.as(undefined));
    const manifest = yield* readSourceManifest(staged);
    // Checked before anything is stopped or moved, so a version this server cannot run never
    // replaces one it can.
    const incompatible = compatibilityRefusal(manifest);
    if (incompatible !== undefined) {
      return yield* new PluginInstallError({ reason: incompatible });
    }
    // Downloads run side by side. From the swap until the new version started or the old one is
    // back, no other change to this plugin runs; a stop waiting meanwhile ends the new version's
    // start, and another install waits for this one.
    let stopped = false;
    // A change waiting to stop the plugin acts on the version that is back, so it stays stopped.
    const restartUnlessStopping = stopPending(manifest.id).pipe(
      Effect.flatMap((pending) => restart(manifest.id, !pending)),
      Effect.ignore,
    );
    const locked = pluginLocks.withLock(
      manifest.id,
      Effect.gen(function* () {
        const swapped = yield* runLifecycle(
          Effect.gen(function* () {
            const unfinished = yield* unfinishedRollbackOf(
              manifest.id,
              (yield* findRecord(manifest.id))?.plugin.folder ?? path.join(pluginsDir, manifest.id),
            );
            if (Option.isSome(unfinished)) {
              stopped = true;
              yield* stopPlugin(manifest.id);
              yield* rollBack(unfinished.value.stagingDir, unfinished.value.target).pipe(
                Effect.mapError(
                  () =>
                    new PluginInstallError({
                      reason: `An earlier failed install of ${manifest.id} could not put its previous version back, and still cannot. Restart Ciel to finish that, then install again.`,
                    }),
                ),
              );
              // The swap below reads the version that is back, and stops it again.
              yield* rediscover(manifest.id, false);
            }
            const existing = yield* findRecord(manifest.id);
            const saved = (yield* Ref.get(pluginsConfig)).plugins?.[manifest.id];
            const recorded = saved?.source;
            // A source may only replace the plugin it installed: another package claiming an
            // installed id would take over that plugin's folder, settings, secrets and storage.
            // Sent files have no source, so they replace only plugins sent or put in the plugins
            // folder.
            const refusal =
              existing?.plugin.source === "dev"
                ? `${manifest.id} is linked from ${existing.plugin.folder}. Unlink it first.`
                : expected !== undefined && manifest.id !== expected.id
                  ? `The source now provides ${manifest.id}, not ${expected.id}.`
                  : expected !== undefined &&
                      (existing === undefined ||
                        existing.plugin.folder !== expected.folder ||
                        !sameSource(recorded, expected.source) ||
                        (installGenerations.get(expected.id) ?? 0) !== expected.generation)
                    ? `${expected.id} was removed or replaced while its update downloaded.`
                    : existing !== undefined && !sameSource(recorded, source)
                      ? `${manifest.id} is already installed from somewhere else. Remove it first to replace it.`
                      : undefined;
            if (refusal !== undefined) return yield* new PluginInstallError({ reason: refusal });
            const target =
              existing === undefined ? path.join(pluginsDir, manifest.id) : existing.plugin.folder;
            // A folder put there by hand holds another plugin, or none, which the swap would delete.
            if (
              existing === undefined &&
              (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => true)))
            ) {
              const owner = (yield* Ref.get(records)).find(
                (record) => record.plugin.folder === target,
              );
              return yield* new PluginInstallError({
                reason: `The plugins folder already has a ${manifest.id} folder${owner === undefined ? "" : ` holding ${owner.plugin.id}`}. Move it, then install again.`,
              });
            }
            // Discovery reads only so many folders, so a new one past that would never be listed.
            if (existing === undefined && (yield* pluginFolderCount) >= MAX_PLUGIN_DIRECTORIES) {
              return yield* new PluginInstallError({
                reason: `Ciel reads at most ${MAX_PLUGIN_DIRECTORIES} plugin folders. Remove a plugin, then install again.`,
              });
            }
            // An update keeps a disabled plugin disabled; a new install is enabled.
            const enabled = existing === undefined ? true : saved?.enabled === true;
            stopped = true;
            yield* stopPlugin(manifest.id);
            yield* fs
              .makeDirectory(pluginsDir, { recursive: true })
              .pipe(Effect.mapError(installFailed("Could not create the plugins folder.")));
            const hadPrevious = yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false));
            if (hadPrevious) {
              // Written before anything moves, so a rollback, now or at the next start, knows
              // where the old version goes and what plugins.json said about it.
              yield* encodeReplacedRecord({
                pluginId: manifest.id,
                ...(saved === undefined ? {} : { record: saved }),
              }).pipe(
                Effect.flatMap((contents) =>
                  fs.writeFileString(path.join(stagingDir, STAGING_REPLACED_FILE), contents),
                ),
                Effect.andThen(
                  fs.writeFileString(path.join(stagingDir, STAGING_TARGET_FILE), target),
                ),
                Effect.mapError(installFailed("Could not prepare the swap.")),
              );
              journaled = true;
            }
            // A folder source is kept absolute, so it means the same after a restart elsewhere.
            const recordedSource =
              source?.type === "path" ? { ...source, path: path.resolve(source.path) } : source;
            yield* Effect.gen(function* () {
              if (hadPrevious) {
                yield* fs
                  .rename(target, previous)
                  .pipe(
                    Effect.mapError(installFailed("Could not move the installed version aside.")),
                  );
              }
              yield* fs
                .rename(staged, target)
                .pipe(Effect.mapError(installFailed("Could not move the new version into place.")));
              yield* writePlugin(
                manifest.id,
                ({
                  availableUpdate: _found,
                  source: _source,
                  installed: _installed,
                  ...record
                }) => ({
                  ...record,
                  enabled,
                  ...(recordedSource === undefined ? {} : { source: recordedSource }),
                  ...(fetched === undefined ? {} : { installed: fetched }),
                }),
              );
            }).pipe(
              // The version that worked goes back, or a new install goes away, as nothing
              // recorded it.
              Effect.tapError(() =>
                hadPrevious
                  ? rollBack(stagingDir, target).pipe(Effect.asVoid)
                  : fs.remove(target, { recursive: true, force: true }).pipe(Effect.ignore),
              ),
            );
            awaitingRestart.add(manifest.id);
            return {
              target,
              hadPrevious,
              generation: bumpGeneration(manifest.id),
              replacedVersion:
                existing === undefined ? undefined : manifestOf(existing.plugin)?.version,
            };
          }),
        ).pipe(
          // Whatever failed after the stop, the plugin folder holds one version; start it again.
          Effect.tapError(() => (stopped ? restartUnlessStopping : Effect.void)),
        );
        const starting = restart(manifest.id).pipe(
          Effect.ensuring(Effect.sync(() => awaitingRestart.delete(manifest.id))),
          // A version that is not starting, such as a disabled plugin's, commits, and a waiting
          // change acts on it.
          Effect.andThen(FiberMap.has(activations, manifest.id)),
          Effect.flatMap((running) =>
            running
              ? stopPending(manifest.id).pipe(
                  Effect.flatMap((pending) =>
                    pending
                      ? Effect.succeed(true)
                      : Effect.raceFirst(
                          awaitActivation(manifest.id).pipe(Effect.as(false)),
                          stopAsked(manifest.id).pipe(Effect.as(true)),
                        ),
                  ),
                )
              : Effect.succeed(false),
          ),
          Effect.tap((stopping) =>
            stopping
              ? FiberMap.remove(activations, manifest.id).pipe(
                  // A fiber interrupted before activate ran sets no status of its own.
                  Effect.andThen(Ref.get(records)),
                  Effect.flatMap((all) =>
                    all.find((record) => record.plugin.id === manifest.id)?.status === "loading"
                      ? setRecord(manifest.id, { status: "disabled" })
                      : Effect.void,
                  ),
                )
              : Effect.void,
          ),
          Effect.flatMap((stopping) =>
            stateOf(manifest.id).pipe(Effect.map((state) => ({ state, stopping }))),
          ),
        );
        if (!swapped.hadPrevious) return (yield* starting).state;
        // A restart that fails, a start that fails or one cut short all put the old version back.
        const started = yield* Effect.result(starting);
        if (
          started._tag === "Success" &&
          !started.success.stopping &&
          started.success.state.status !== "failed"
        ) {
          // Without its destination, recovery drops the journal instead of rolling back.
          yield* fs.remove(path.join(stagingDir, STAGING_TARGET_FILE)).pipe(Effect.ignore);
          journaled = false;
          return started.success.state;
        }
        yield* runLifecycle(
          stopPlugin(manifest.id).pipe(Effect.andThen(rollBack(stagingDir, swapped.target))),
        ).pipe(Effect.ensuring(restartUnlessStopping));
        const back = `so ${swapped.replacedVersion ?? "the previous version"} is back`;
        return yield* new PluginInstallError({
          reason:
            started._tag === "Failure"
              ? `${manifest.name} ${manifest.version} could not be started, ${back}. ${started.failure.message}`
              : started.success.stopping
                ? `${manifest.name} ${manifest.version} was stopped before it started, ${back}.`
                : `${manifest.name} ${manifest.version} failed to start, ${back}. It failed with: ${started.success.state.failure?.message ?? "an unknown error"}`,
        });
      }),
    );
    return yield* locked.pipe(
      // What a failure restarted starts outside the lock, so a stop asked meanwhile cuts it short.
      Effect.tapError(() => (stopped ? awaitActivation(manifest.id) : Effect.void)),
    );
  }, Effect.scoped);

  // A folder loaded where it is, so an author's edits plus a reload are the whole loop.
  const linkFolder = Effect.fnUntraced(function* (folder: string) {
    const from = path.resolve(folder);
    const info = yield* fs
      .stat(from)
      .pipe(Effect.mapError(installFailed(`${folder} does not exist on the server.`)));
    if (info.type !== "Directory") {
      return yield* new PluginInstallError({ reason: `${folder} is not a folder.` });
    }
    const manifest = yield* readSourceManifest(from);
    // Under the lifecycle lock, so the copies and the folder count it checks are still the
    // ones there when the config is written.
    const link = runLifecycle(
      Effect.gen(function* () {
        const existing = yield* findRecord(manifest.id);
        // Linking an installed plugin's own folder would list it twice, and the copy that loses
        // shares its id, so removing that copy would delete the installed one.
        if (existing !== undefined && existing.plugin.source !== "dev") {
          return yield* new PluginInstallError({
            reason: `${manifest.id} is already installed. Remove it first.`,
          });
        }
        if (existing !== undefined && existing.plugin.folder !== from) {
          return yield* new PluginInstallError({
            reason: `${manifest.id} is already linked from ${existing.plugin.folder}. Unlink it first.`,
          });
        }
        // Discovery lists what is in the plugins folder as installed, and that copy wins, so
        // removing the plugin would delete the folder instead of unlinking it.
        const realPath = (target: string) =>
          fs.realPath(target).pipe(Effect.orElseSucceed(() => target));
        const fromPlugins = path.relative(yield* realPath(pluginsDir), yield* realPath(from));
        const outside =
          fromPlugins === ".." ||
          fromPlugins.startsWith(`..${path.sep}`) ||
          path.isAbsolute(fromPlugins);
        if (!outside) {
          return yield* new PluginInstallError({
            reason: `${folder} is already in the plugins folder, so Ciel finds it there without a link, and removing it deletes it. To keep the folder when removing the plugin, link one outside ${pluginsDir}.`,
          });
        }
        // Discovery reads only so many folders, so a new link past that would never be listed.
        const linked = (yield* Ref.get(pluginsConfig)).devPaths?.some(
          (entry) => path.resolve(entry) === from,
        );
        if (linked !== true && (yield* pluginFolderCount) >= MAX_PLUGIN_DIRECTORIES) {
          return yield* new PluginInstallError({
            reason: `Ciel reads at most ${MAX_PLUGIN_DIRECTORIES} plugin folders. Remove a plugin, then link again.`,
          });
        }
        yield* writeConfig((current) =>
          withPlugin(
            {
              ...current,
              devPaths: [
                ...(current.devPaths ?? []).filter((entry) => path.resolve(entry) !== from),
                from,
              ],
            },
            manifest.id,
            { ...current.plugins?.[manifest.id], enabled: true },
          ),
        );
      }),
    );
    yield* pluginLocks.withLock(manifest.id, link.pipe(Effect.andThen(restart(manifest.id))));
    return yield* settle(manifest.id);
  });

  const install: PluginHost["Service"]["install"] = Effect.fn("PluginHost.install")((source) =>
    inHost(
      source.type === "path" && source.link === true
        ? linkFolder(source.path)
        : installInHost({ source }, undefined),
    ),
  );

  // `PluginInstallFilesInput` bounds the folder's size before it gets here.
  const installFiles: PluginHost["Service"]["installFiles"] = Effect.fn("PluginHost.installFiles")(
    (files) => inHost(installInHost({ files }, undefined)),
  );

  const update: PluginHost["Service"]["update"] = Effect.fn("PluginHost.update")(
    function* (pluginId) {
      const source = (yield* Ref.get(pluginsConfig)).plugins?.[pluginId]?.source;
      const record = yield* findRecord(pluginId);
      if (source === undefined || record === undefined) {
        return yield* new PluginInstallError({
          reason: `${pluginId} has no source to update from. Add the folder of its new version to replace it.`,
        });
      }
      return yield* inHost(
        installInHost(
          { source },
          {
            id: pluginId,
            folder: record.plugin.folder,
            source,
            generation: installGenerations.get(pluginId) ?? 0,
          },
        ),
      );
    },
  );

  // One check at a time, so an older one cannot write its results over a newer one's.
  const checkUpdates = Effect.fn("PluginHost.checkUpdates")(function* () {
    const config = yield* Ref.get(pluginsConfig);
    // A plugin replaced or removed while the check ran gets no result from its old source.
    const generations = new Map(installGenerations);
    const found = new Map<string, string>();
    yield* Effect.forEach(
      Object.entries(config.plugins ?? {}),
      ([pluginId, { source, availableUpdate }]) =>
        source?.type !== "git"
          ? Effect.void
          : remoteCommit(source).pipe(
              Effect.map((latest) => {
                if (latest !== undefined) found.set(pluginId, latest);
              }),
              // A source that cannot be reached keeps what the last check found.
              Effect.catchCause((cause) => {
                if (availableUpdate !== undefined) found.set(pluginId, availableUpdate);
                return Effect.logWarning("plugin update check failed", {
                  pluginId,
                  cause: withoutCredentials(Cause.pretty(cause), source).slice(0, 500),
                });
              }),
            ),
      { concurrency: 4, discard: true },
    );
    const checkedAt = yield* Clock.currentTimeMillis;
    // Compared with what is installed when writing, so an update that finished meanwhile counts.
    yield* writeConfig((current) => ({
      ...current,
      updates: { checkedAt },
      plugins: Object.fromEntries(
        Object.entries(current.plugins ?? {}).map(
          ([pluginId, { availableUpdate: _previous, ...record }]) => {
            const latest = found.get(pluginId);
            const id = PluginId.make(pluginId);
            const newer =
              latest !== undefined &&
              record.installed !== undefined &&
              record.installed !== latest &&
              generations.get(id) === installGenerations.get(id);
            return [pluginId, newer ? { ...record, availableUpdate: latest } : record];
          },
        ),
      ),
    }));
    yield* publishStates;
    return yield* currentStates;
  }, updateCheckLock.withPermits(1));

  // Sleeps until the next check is due, so a start between checks reaches no network. A server
  // with no plugin installed from git never checks.
  const scheduleUpdateChecks = Effect.gen(function* () {
    const checkedAt = (yield* Ref.get(pluginsConfig)).updates?.checkedAt ?? 0;
    const dueIn =
      checkedAt + Duration.toMillis(UPDATE_CHECK_INTERVAL) - (yield* Clock.currentTimeMillis);
    if (dueIn > 0) yield* Effect.sleep(Duration.millis(dueIn));
    const checkIfInstalled = Ref.get(pluginsConfig).pipe(
      Effect.flatMap((config) =>
        Object.values(config.plugins ?? {}).some((record) => record.source?.type === "git")
          ? checkUpdates()
          : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("plugin update check failed", {
          cause: Cause.pretty(cause).slice(0, 500),
        }),
      ),
    );
    return yield* checkIfInstalled.pipe(
      Effect.andThen(Effect.sleep(UPDATE_CHECK_INTERVAL)),
      Effect.forever,
    );
  });

  // Forgets a linked copy that another copy with its id shadows; the copy in use keeps running.
  // Under the lifecycle lock, like every decision about which copy is which.
  const unlinkShadowed = Effect.fn("PluginHost.unlinkShadowed")(function* (
    pluginId: PluginId,
    folder: string,
  ) {
    yield* writeConfig((current) => ({
      ...current,
      devPaths: (current.devPaths ?? []).filter((entry) => path.resolve(entry) !== folder),
    }));
    yield* Ref.update(records, (all) =>
      all.filter(
        ({ plugin }) =>
          plugin.id !== pluginId || plugin.source !== "dev" || plugin.folder !== folder,
      ),
    );
    yield* publishStates;
  });

  const uninstall: PluginHost["Service"]["uninstall"] = Effect.fn("PluginHost.uninstall")((
    pluginId,
    removeData,
    linkedFolder,
  ) => {
    let stopped = false;
    // What the removal does with the copies listed now.
    const decide = Ref.get(records).pipe(
      Effect.map((all) => {
        const copies = all.filter(({ plugin }) => plugin.id === pluginId);
        const inUse = { _tag: "InUse", current: copies[0] } as const;
        if (copies.length === 0 || linkedFolder === undefined) return inUse;
        const folder = path.resolve(linkedFolder);
        const link = copies.findIndex(
          ({ plugin }) => plugin.source === "dev" && plugin.folder === folder,
        );
        if (link === -1) {
          return {
            _tag: "Refused",
            reason: `No copy of ${pluginId} is linked from ${linkedFolder}.`,
          } as const;
        }
        // The first copy is the one in use, and the others share its settings and storage.
        if (link > 0 && removeData) {
          return {
            _tag: "Refused",
            reason: `${linkedFolder} is not the copy of ${pluginId} in use, and the copy in use keeps the data. Unlink it without removing data.`,
          } as const;
        }
        return link > 0 ? ({ _tag: "Shadowed", folder } as const) : inUse;
      }),
    );
    // Decided again under the lock, so a reinstall that finished meanwhile keeps its data, and a
    // rescan cannot change which copy is in use between the choice and the removal.
    const remove = runLifecycle(
      Effect.gen(function* () {
        const decided = yield* decide;
        if (decided._tag === "Refused") {
          return yield* new PluginInstallError({ reason: decided.reason });
        }
        if (decided._tag === "Shadowed") return yield* unlinkShadowed(pluginId, decided.folder);
        const current = decided.current;
        if (current === undefined) return yield* new PluginNotFoundError({ pluginId });
        const { folder, source } = current.plugin;
        stopped = true;
        bumpGeneration(pluginId);
        yield* stopPlugin(pluginId);
        // Its journal would bring the replaced version back at the next start.
        const unfinished =
          source === "dev" ? Option.none() : yield* unfinishedRollbackOf(pluginId, folder);
        if (Option.isSome(unfinished)) {
          yield* fs
            .remove(unfinished.value.stagingDir, { recursive: true, force: true })
            .pipe(Effect.mapError(installFailed("Could not delete an unfinished install.")));
          unfinishedRollbacks.delete(unfinished.value.target);
        }
        // Before the folder goes: a failure leaves the plugin listed, so removing it again
        // reaches what is left.
        if (removeData) {
          yield* settingsStore
            .clear(pluginId, manifestOf(current.plugin)?.settingsSchema)
            .pipe(Effect.mapError(installFailed("Could not delete the plugin's settings.")));
          yield* services.storage
            .clear(pluginId)
            .pipe(Effect.mapError(installFailed("Could not delete the plugin's storage.")));
        }
        // A linked folder is the author's own; only plugins.json forgets it. Otherwise the
        // folder as listed goes, not `rootDir`: that is the real path, so a symlinked plugin
        // would delete the user's own folder behind the link.
        if (source !== "dev") {
          yield* fs
            .remove(folder, { recursive: true, force: true })
            .pipe(Effect.mapError(installFailed(`Could not delete ${folder}.`)));
        }
        yield* writeConfig((latest) =>
          withPlugin(
            source === "dev"
              ? {
                  ...latest,
                  devPaths: (latest.devPaths ?? []).filter(
                    (entry) => path.resolve(entry) !== folder,
                  ),
                }
              : latest,
            pluginId,
            undefined,
          ),
        );
        // Stopping replaces the record, so match it by folder rather than identity: a copy it
        // shadowed may share its source.
        yield* Ref.update(records, (all) =>
          all.filter((entry) => entry.plugin.id !== pluginId || entry.plugin.folder !== folder),
        );
        // A copy it shadowed takes its place, found afresh rather than left as the shadow.
        if ((yield* Ref.get(records)).some((entry) => entry.plugin.id === pluginId)) {
          yield* rediscover(undefined);
        } else {
          yield* publishStates;
        }
        stopped = false;
      }),
    ).pipe(
      // As for an install: whatever failed after the stop, what is left starts again if on.
      Effect.tapError(() => (stopped ? restart(pluginId).pipe(Effect.ignore) : Effect.void)),
    );
    const stopsCopyInUse = decide.pipe(
      Effect.map((decided) => decided._tag === "InUse" && decided.current !== undefined),
    );
    return inHost(withStopLock(pluginId, stopsCopyInUse, remove));
  });

  const manifestFor = Effect.fnUntraced(function* (pluginId: PluginId) {
    const record = yield* findRecord(pluginId);
    if (record === undefined) return yield* new PluginNotFoundError({ pluginId });
    const manifest = manifestOf(record.plugin);
    if (manifest === undefined) {
      return yield* new PluginNotActiveError({ pluginId, status: record.status });
    }
    return manifest;
  });

  const activeRecord = Effect.fnUntraced(function* (pluginId: PluginId) {
    const record = yield* findRecord(pluginId);
    if (record === undefined) return yield* new PluginNotFoundError({ pluginId });
    const manifest = manifestOf(record.plugin);
    if (manifest !== undefined && manifest.server === undefined) {
      return yield* new PluginNoServerError({ pluginId });
    }
    if (record.status !== "active" || record.activation === undefined) {
      return yield* new PluginNotActiveError({ pluginId, status: record.status });
    }
    return record.activation;
  });

  yield* forkParked(startup.pipe(Effect.andThen(scheduleUpdateChecks)));
  yield* Effect.addFinalizer(() =>
    Ref.get(records).pipe(
      Effect.flatMap((all) =>
        Effect.forEach(
          all,
          (record) =>
            record.activation === undefined
              ? Effect.void
              : teardown(record.plugin.id, record.activation),
          { concurrency: "unbounded", discard: true },
        ),
      ),
    ),
  );

  const service = PluginHost.of({
    list: currentStates,
    states,
    setEnabled,
    reload,
    rescan: rescan(),
    install,
    installFiles,
    update,
    checkUpdates: checkUpdates(),
    setAgentTools: Effect.fn("PluginHost.setAgentTools")(function* (enabled) {
      yield* writeConfig((current) => ({ ...current, agentTools: enabled }));
      yield* publishLock.withPermits(1)(syncAgentTools);
      return enabled;
    }),
    uninstall,
    check: Effect.fn("PluginHost.check")(function* (target) {
      const { folder, state } =
        "path" in target
          ? { folder: path.resolve(target.path), state: undefined }
          : yield* findRecord(target.pluginId).pipe(
              Effect.flatMap((record) =>
                record === undefined
                  ? Effect.fail(new PluginNotFoundError({ pluginId: target.pluginId }))
                  : stateOf(target.pluginId).pipe(
                      Effect.map((state) => ({ folder: record.plugin.rootDir, state })),
                    ),
              ),
            );
      const report = yield* checkPluginFolder(folder, packageJson.version).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const failures: ReadonlyArray<PluginCheckFinding> = [
        ...(state?.failure === undefined
          ? []
          : [
              {
                code: "last-start-failed",
                severity: "error" as const,
                file: null,
                problem: `Its last start failed at ${state.failure.stage}: ${state.failure.message}`,
                fix: "Fix it, then reload the plugin.",
              },
            ]),
        ...(state?.webFailure === undefined
          ? []
          : [
              {
                code: "web-failed",
                severity: "error" as const,
                file: null,
                problem: `Its web half failed in the browser: ${state.webFailure}`,
                fix: "Fix it, rebuild the web bundle, then reload the plugin.",
              },
            ]),
        ...(state?.serverFailure === undefined
          ? []
          : [
              {
                code: "server-failed",
                severity: "error" as const,
                file: null,
                problem: `Its server code failed outside a call, such as in a timer or a hook: ${state.serverFailure}`,
                fix: "Catch errors in its timers and callbacks, and stop its timers in onDeactivate, then reload the plugin.",
              },
            ]),
      ];
      return { ...report, findings: [...failures, ...report.findings] };
    }),
    reportWebFailure: Effect.fn("PluginHost.reportWebFailure")(function* (report) {
      const record = yield* findRecord(report.pluginId);
      if (record === undefined) {
        return yield* new PluginNotFoundError({ pluginId: report.pluginId });
      }
      if (record.revision !== report.revision) return;
      yield* Ref.update(webFailures, (all) =>
        new Map(all).set(report.pluginId, {
          revision: report.revision,
          message: report.message.slice(0, MAX_WEB_FAILURE_CHARS),
        }),
      );
      yield* publishStates;
    }),
    getSettings: Effect.fn("PluginHost.getSettings")(function* (pluginId) {
      const manifest = yield* manifestFor(pluginId);
      return yield* settingsStore.getForClient(pluginId, manifest.settingsSchema);
    }),
    // Under the lifecycle lock, so a save cannot land between uninstall clearing the settings and
    // removing the plugin; not the plugin's lock, which an install holds while `activate` may wait
    // on this save. The patch's secrets are read first: an unlock prompt can hold that lock 45s.
    updateSettings: Effect.fn("PluginHost.updateSettings")(function* (pluginId, patch) {
      const patchSecrets = yield* settingsStore.readPatchSecrets(
        (yield* manifestFor(pluginId)).settingsSchema,
        patch,
      );
      return yield* runLifecycle(
        manifestFor(pluginId).pipe(
          Effect.flatMap((manifest) =>
            settingsStore.update(pluginId, manifest.settingsSchema, patch, patchSecrets),
          ),
        ),
      );
    }),
    invalidateSettingsSecrets: settingsStore.invalidateSecrets,
    settingsChanges: (pluginId) =>
      Stream.unwrap(
        manifestFor(pluginId).pipe(
          Effect.map((manifest) => settingsStore.clientChanges(pluginId, manifest.settingsSchema)),
        ),
      ),
    invoke: Effect.fn("PluginHost.invoke")(function* (request) {
      yield* Effect.annotateCurrentSpan({
        "plugin.id": request.pluginId,
        "plugin.method": request.method,
      });
      const activation = yield* activeRecord(request.pluginId);
      const registered = activation.methods.get(request.method);
      if (registered === undefined) {
        return yield* new PluginMethodNotFoundError({
          pluginId: request.pluginId,
          method: request.method,
          methods: [...activation.methods.keys()],
        });
      }
      if (
        registered.access === "write" &&
        !request.scopes.includes(AuthOrchestrationOperateScope)
      ) {
        return yield* new PluginAccessDeniedError({
          pluginId: request.pluginId,
          method: request.method,
          requiredScope: AuthOrchestrationOperateScope,
        });
      }
      const handlerError = (cause: unknown) =>
        new PluginHandlerError({
          pluginId: request.pluginId,
          method: request.method,
          reason: errorText(cause),
          cause,
        });
      const output = yield* runPluginCode(
        { pluginId: request.pluginId, activation },
        (signal) => registered.handler(request.input, { signal }),
        { deadline: INVOKE_DEADLINE },
      ).pipe(
        Effect.mapError((error) =>
          error._tag === "PluginStoppedError"
            ? new PluginNotActiveError({ pluginId: request.pluginId, status: "disabled" })
            : handlerError(error._tag === "PluginCodeError" ? error.cause : error),
        ),
      );
      if (output === undefined) return null;
      if (!isJson(output)) {
        return yield* handlerError(new TypeError("The method returned a value that is not JSON."));
      }
      return output;
    }),
    subscribe: (request) =>
      Stream.unwrap(
        activeRecord(request.pluginId).pipe(
          Effect.map((activation) =>
            Stream.fromPubSub(activation.publications).pipe(
              Stream.filter((publication) => publication.channel === request.channel),
              Stream.map((publication) => publication.value),
            ),
          ),
        ),
      ),
  });
  // The composer lists the commands of the thread's folder, where a repository adds its own.
  const workspaceOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null) return undefined;
    if (shell.worktreePath !== null) return shell.worktreePath;
    const project = yield* services.projectService.getById(shell.projectId);
    return Option.isSome(project) ? project.value.workspaceRoot : undefined;
  });
  yield* services.hooks.setProviderSlashCommands((instanceId, threadId) =>
    Effect.gen(function* () {
      const provider = (yield* services.providers.getProviders).find(
        (candidate) => candidate.instanceId === instanceId,
      );
      if (provider === undefined) return [];
      const cwd = yield* workspaceOf(threadId).pipe(Effect.orElseSucceed(() => undefined));
      const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
      return [...provider.slashCommands, ...(workspace?.slashCommands ?? [])].map(
        (command) => command.name,
      );
    }),
  );
  // Agents reach these through the `ciel_plugins_*` tools, which MCP already gates as writes, so
  // the call carries operate access.
  yield* services.mcpTools.setHostActions({
    invoke: (pluginId, method, input) =>
      service.invoke({
        pluginId,
        method,
        input,
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      }),
    setEnabled: service.setEnabled,
    reload: service.reload,
    install: service.install,
    uninstall: service.uninstall,
    check: service.check,
    getSettings: Effect.fn("PluginHost.getSettingsForAgent")(function* (pluginId) {
      const { settingsSchema } = yield* manifestFor(pluginId);
      const settings = yield* settingsStore.getForClient(pluginId, settingsSchema);
      return settingsSchema === undefined ? { settings } : { settings, settingsSchema };
    }),
    updateSettings: service.updateSettings,
    slashCommands: SubscriptionRef.get(services.hooks.catalog).pipe(
      Effect.map((catalog) => catalog.commands),
    ),
  });
  return service;
});

export const layer = Layer.effect(PluginHost, make);
