// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  AuthOrchestrationOperateScope,
  defaultInstanceIdForDriver,
  AuthOrchestrationReadScope,
  EnvironmentId,
  PluginId,
  ProjectId,
  ProviderDriverKind,
  ProviderSessionId,
  RuntimeRequestId,
  SourceControlProviderKind,
  ThreadId,
  type TurnItemId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type PluginState,
  type Project,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { PluginProviderDriverEnv } from "@ciel/plugin-sdk/server/providers";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderDriverRegistration from "../provider/ProviderDriverRegistration.ts";
import { makeTurnInput } from "../orchestration-v2/Adapters/AcpAdapterV2.testkit.ts";
import { makeProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import packageJson from "../../package.json" with { type: "json" };
import { linkPath } from "../fileLinks.ts";
import type { AcpAgentDriverEnv } from "./acpAgentDriver.ts";
import * as PluginHooks from "./PluginHooks.ts";
import * as PluginHost from "./PluginHost.ts";
import * as PluginHttpRoutes from "./PluginHttpRoutes.ts";
import * as PluginMcpTools from "./PluginMcpTools.ts";
import * as PluginSettingsStore from "./PluginSettingsStore.ts";
import * as PluginStorage from "./PluginStorage.ts";
import { withPluginTextGeneration } from "./pluginTextGeneration.ts";

// None of these messages replays an accepted command.
const notAccepted = Effect.succeed(false);
const echoAgent = ProviderDriverKind.make("echoAgent");
const fixturesDir = NodeURL.fileURLToPath(
  new URL("../../../../packages/plugin-sdk/fixtures/", import.meta.url),
);
const hello = PluginId.make("hello-plugin");
const broken = PluginId.make("broken-plugin");
const operate = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] as const;

const layerConfig = () =>
  Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-plugin-host-test-" }));

// Services the plugins in these tests never reach.
const layerUnusedLaunchServices = Layer.mergeAll(
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderDriverRegistration.ProviderDriverRegistration)({}),
  Layer.mock(SourceControlDrivers.SourceControlPluginDrivers)({ current: () => [] }),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(TextGeneration.TextGeneration)({}),
);

// Orchestration services the lifecycle tests never reach.
const layerUnusedServices = Layer.mergeAll(
  layerUnusedLaunchServices,
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ServerEnvironment.ServerEnvironment)({}),
  Layer.mock(ServerSettings.ServerSettingsService)({}),
);

// Every list of theme folders the host published, for the web files case.
const publishedThemeDirectories: Array<ReadonlyArray<string>> = [];
// While set, a new list of theme folders waits for it, which holds the publish that sent it.
let holdThemes: Effect.Effect<void> | undefined;
const layerThemes = Layer.mock(EnvironmentTheme.EnvironmentThemeService)({
  setPluginThemeDirectories: (directories) =>
    Effect.suspend(() => holdThemes ?? Effect.void).pipe(
      Effect.andThen(
        Effect.sync(() => {
          publishedThemeDirectories.push(directories.map(({ directory }) => directory));
        }),
      ),
    ),
});

const layerNoNetwork = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 }))),
  ),
);

// git as installs and update checks see it: the remote's HEAD is `remoteHead`, and a clone gets
// the `git-hello` plugin.
let remoteHead = "a".repeat(40);
let lsRemoteCalls = 0;
const layerFakeGit = Layer.succeed(
  ProcessRunner.ProcessRunner,
  ProcessRunner.ProcessRunner.of({
    run: ({ args }) =>
      Effect.sync(() => {
        let stdout = `${remoteHead}\n`;
        if (args[0] === "ls-remote") {
          lsRemoteCalls += 1;
          stdout = `${remoteHead}\tHEAD\n`;
        }
        const into = args.at(-1);
        if (args[0] === "clone" && into !== undefined) {
          NodeFS.mkdirSync(into, { recursive: true });
          NodeFS.writeFileSync(
            `${into}/ciel-plugin.json`,
            JSON.stringify({
              id: "git-hello",
              name: "git hello",
              version: "1.0.0",
              engines: { ciel: ">=0.1.0" },
            }),
          );
        }
        return {
          stdout,
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  }),
);

const layerHost = (
  services: typeof layerUnusedServices = layerUnusedServices,
  processRunner: Layer.Layer<
    ProcessRunner.ProcessRunner,
    never,
    ChildProcessSpawner.ChildProcessSpawner
  > = ProcessRunner.layer,
) =>
  Layer.fresh(
    PluginHost.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(PluginSettingsStore.layer, PluginStorage.layer)),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) })),
      Layer.provide(services),
      Layer.provide(layerThemes),
      Layer.provide(processRunner),
      Layer.provideMerge(
        Layer.mergeAll(PluginHooks.layer, PluginMcpTools.layer, PluginHttpRoutes.layer),
      ),
    ),
  );

/** The real file system with some of its methods replaced, for the host's layer. */
const layerFileSystemWith = (
  replace: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) =>
  Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((fs) => Effect.succeed({ ...fs, ...replace(fs) })),
  );

// The host builds paths with the platform's separator, so a filter on a path matches its end so too.
const pathEnd = (...parts: ReadonlyArray<string>) => NodePath.join(NodePath.sep, ...parts);

/** Links a folder as Ciel does, with a junction where Windows refuses a symlink. */
const linkFolder = Effect.fn(function* (target: string, link: string) {
  return yield* linkPath(yield* FileSystem.FileSystem, yield* HostProcess.Platform, target, link);
});

/**
 * Links a file with a symlink, or returns false where Windows refuses one for lack of privilege:
 * Ciel makes a hard link there instead, a second name of the file rather than a link out.
 */
const symlinkFile = Effect.fn(function* (target: string, link: string) {
  const platform = yield* HostProcess.Platform;
  return yield* (yield* FileSystem.FileSystem).symlink(target, link).pipe(
    Effect.as(true),
    Effect.catchIf(
      (refused) => platform === "win32" && refused.reason._tag === "PermissionDenied",
      () => Effect.succeed(false),
    ),
  );
});

const writeFile = Effect.fn(function* (filePath: string, contents: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fs.writeFileString(filePath, contents);
});

const writePluginsConfig = Effect.fn(function* (config: {
  readonly enabled?: Record<string, boolean>;
  readonly devPaths?: ReadonlyArray<string>;
}) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  yield* writeFile(
    `${stateDir}/plugins.json`,
    JSON.stringify({
      plugins: Object.fromEntries(
        Object.entries(config.enabled ?? {}).map(([id, enabled]) => [id, { enabled }]),
      ),
      ...(config.devPaths === undefined ? {} : { devPaths: config.devPaths }),
    }),
  );
});

/** Marks plugins as starting, as a start that ended the server leaves them. */
const writeStartingMarks = Effect.fn(function* (...ids: ReadonlyArray<string>) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  for (const id of ids) yield* writeFile(`${stateDir}/plugin-starting/${id}`, "");
});

/** A plugin written for one test, under `<stateDir>/plugins/<id>`. */
const writeInstalledPlugin = Effect.fn(function* (id: string, serverSource: string) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const rootDir = `${stateDir}/plugins/${id}`;
  yield* writeFile(
    `${rootDir}/ciel-plugin.json`,
    JSON.stringify({
      id,
      name: id,
      version: "0.1.0",
      engines: { ciel: ">=0.1.0" },
      server: "./server.cjs",
    }),
  );
  yield* writeFile(`${rootDir}/server.cjs`, serverSource);
  return rootDir;
});

/** One version of a plugin in a source folder, with server code when `server` is given. */
const writeRelease = Effect.fn(function* (
  source: string,
  id: string,
  version: string,
  server?: string,
) {
  yield* writeFile(
    `${source}/ciel-plugin.json`,
    JSON.stringify({
      id,
      name: id,
      version,
      engines: { ciel: ">=0.1.0" },
      ...(server === undefined ? {} : { server: "./server.cjs" }),
    }),
  );
  if (server !== undefined) yield* writeFile(`${source}/server.cjs`, server);
});

const stateOf = (states: ReadonlyArray<PluginState>, id: string) =>
  states.find((state) => state.id === id);

const pluginLists = (host: PluginHost.PluginHost["Service"]) =>
  SubscriptionRef.changes(host.states).pipe(Stream.map(({ plugins }) => plugins));

/** Forks a fiber that collects each published state of `id`, until one `done` accepts. */
const collectStates = (
  host: PluginHost.PluginHost["Service"],
  id: string,
  done: (state: PluginState) => boolean,
) =>
  pluginLists(host).pipe(
    Stream.map((states) => stateOf(states, id)),
    Stream.takeUntil((state) => state !== undefined && done(state)),
    Stream.runCollect,
    Effect.forkChild({ startImmediately: true }),
  );

/** Resolves with the first list where every listed plugin has its expected status. */
const waitForStatuses = (
  host: PluginHost.PluginHost["Service"],
  expected: Readonly<Record<string, PluginState["status"]>>,
) =>
  pluginLists(host).pipe(
    Stream.filter((states) =>
      Object.entries(expected).every(([id, status]) => stateOf(states, id)?.status === status),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("PluginHost", (it) => {
  it.effect("activates an enabled plugin and serves its methods, settings and storage", () =>
    Effect.gen(function* () {
      yield* writePluginsConfig({
        enabled: { [hello]: true },
        devPaths: [`${fixturesDir}hello-plugin`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { [hello]: "active" });
        assert.include(stateOf(states, hello), { source: "dev", hasServer: true, enabled: true });

        const ping = (input: string) =>
          host.invoke({ pluginId: hello, method: "ping", input, scopes: operate });
        assert.deepStrictEqual(yield* ping("a"), { pong: "a", greeting: "hello" });
        const changed = yield* host
          .subscribe({ pluginId: hello, channel: "settings" })
          .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
        yield* host.updateSettings(hello, { greeting: "hey" });
        assert.deepStrictEqual(yield* Fiber.join(changed), Option.some({ greeting: "hey" }));
        assert.deepStrictEqual(yield* ping("b"), { pong: "b", greeting: "hey" });

        const counted = yield* host
          .subscribe({ pluginId: hello, channel: "counted" })
          .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
        assert.strictEqual(
          yield* host.invoke({
            pluginId: hello,
            method: "count",
            input: undefined,
            scopes: operate,
          }),
          1,
        );
        assert.deepStrictEqual(yield* Fiber.join(counted), Option.some(1));

        const denied = yield* host
          .invoke({
            pluginId: hello,
            method: "count",
            input: undefined,
            scopes: [AuthOrchestrationReadScope],
          })
          .pipe(Effect.flip);
        assert.strictEqual(denied._tag, "PluginAccessDeniedError");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("marks a plugin that throws in activate as failed and keeps the others running", () =>
    Effect.gen(function* () {
      yield* writePluginsConfig({
        enabled: { [hello]: true, [broken]: true },
        devPaths: [`${fixturesDir}broken-plugin`, `${fixturesDir}hello-plugin`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { [broken]: "failed", [hello]: "active" });
        assert.deepStrictEqual(stateOf(states, broken)?.failure, {
          stage: "activate",
          message: "broken-plugin refuses to start",
        });
        const missing = yield* host
          .invoke({ pluginId: broken, method: "ping", input: undefined, scopes: operate })
          .pipe(Effect.flip);
        assert.strictEqual(missing._tag, "PluginNotActiveError");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("runs cleanup on disable and stops serving the plugin", () =>
    Effect.gen(function* () {
      yield* writePluginsConfig({
        enabled: { [hello]: true },
        devPaths: [`${fixturesDir}hello-plugin`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const storage = yield* PluginStorage.PluginStorage;
        yield* waitForStatuses(host, { [hello]: "active" });

        const disabled = yield* host.setEnabled(hello, false);
        assert.include(disabled, { status: "disabled", enabled: false });
        assert.deepStrictEqual(yield* storage.get(hello, "deactivated"), Option.some(true));
        const error = yield* host
          .invoke({ pluginId: hello, method: "ping", input: undefined, scopes: operate })
          .pipe(Effect.flip);
        assert.strictEqual(error._tag, "PluginNotActiveError");

        const { stateDir } = yield* ServerConfig.ServerConfig;
        const saved = yield* FileSystem.FileSystem.use((fs) =>
          fs.readFileString(`${stateDir}/plugins.json`),
        );
        assert.deepStrictEqual(JSON.parse(saved).plugins, { [hello]: { enabled: false } });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("keeps the keys Ciel saves in a plugin's storage out of the plugin's reach", () =>
    Effect.gen(function* () {
      const id = PluginId.make("keeper");
      const cursorKey = "ciel.turns.afterRunCompleted.1";
      yield* writeInstalledPlugin(
        id,
        `module.exports = { activate(api) {
  api.rpc.register("keys", async () => { await api.storage.set("mine", 1); return api.storage.list(); }, { access: "write" });
  api.rpc.register("overwrite", () => api.storage.set("${cursorKey}", 0), { access: "write" });
} };`,
      );
      yield* writePluginsConfig({ enabled: { [id]: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const storage = yield* PluginStorage.PluginStorage;
        yield* waitForStatuses(host, { [id]: "active" });
        yield* storage.set(id, cursorKey, { sequence: 3, runIds: [] });
        const call = (method: string) =>
          host.invoke({ pluginId: id, method, input: undefined, scopes: operate });

        assert.deepStrictEqual(yield* call("keys"), ["mine"]);
        const refused = yield* call("overwrite").pipe(Effect.flip);
        assert.include(refused.message, 'Storage keys starting with "ciel." belong to Ciel.');
        assert.deepStrictEqual(
          yield* storage.get(id, cursorKey),
          Option.some({ sequence: 3, runIds: [] }),
        );
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("gives agents a plugin's skills and instructions until it is disabled", () =>
    Effect.gen(function* () {
      const skills = PluginId.make("skills-plugin");
      const rootDir = `${fixturesDir}skills-plugin`;
      yield* writePluginsConfig({ enabled: { [skills]: true }, devPaths: [rootDir] });
      let skillReads = 0;
      const layerCountedReads = layerFileSystemWith((real) => ({
        readFileString: (target, encoding) => {
          if (target.endsWith("SKILL.md")) skillReads += 1;
          return real.readFileString(target, encoding);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const hooks = yield* PluginHooks.PluginHooks;
        yield* waitForStatuses(host, { [skills]: "active" });
        const readsAtStart = skillReads;
        const themesAtStart = publishedThemeDirectories.length;
        assert.isAbove(readsAtStart, 0);
        const fs = yield* FileSystem.FileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        // Claude loads a whole folder as a plugin, so it gets one holding only the skills.
        const agentFolder = NodePath.join(stateDir, "plugin-agents", "skills-plugin");
        assert.deepStrictEqual(yield* hooks.agentContext, {
          instructions: [
            '<ciel_plugin name="Release helper">\nWrite release notes in the past tense.\n</ciel_plugin>',
          ],
          skillFolders: [{ plugin: agentFolder, skills: NodePath.join(agentFolder, "skills") }],
        });
        // In plugin id order, so a restart changes neither Claude's process key nor Codex's keys.
        const removeEarlier = yield* hooks.addAgentInstructions("aaa-plugin", "Earlier.");
        assert.strictEqual((yield* hooks.agentContext)?.instructions[0], "Earlier.");
        yield* removeEarlier;
        assert.deepStrictEqual((yield* fs.readDirectory(agentFolder)).toSorted(), [
          ".claude-plugin",
          "skills",
        ]);
        assert.include(
          JSON.parse(yield* fs.readFileString(`${agentFolder}/.claude-plugin/plugin.json`)),
          { name: "skills-plugin" },
        );
        assert.isTrue(yield* fs.exists(`${agentFolder}/skills/release-notes/SKILL.md`));

        // The `$` picker lists the skill for the providers that receive it, by each one's name.
        // A provider's own skill of that name stays.
        const ownSkill = {
          name: "release-notes",
          path: "/home/user/.codex/skills/release-notes",
          enabled: true,
        };
        const listed = PluginHooks.withPluginSkills(
          [
            {
              driver: "claudeAgent",
              skills: [],
              workspaceSnapshots: [{ cwd: "/repo", skills: [] }],
            },
            { driver: "codex", skills: [] },
            { driver: "cursor", skills: [] },
            { driver: "codex", skills: [ownSkill] },
          ] as unknown as ReadonlyArray<ServerProvider>,
          (yield* SubscriptionRef.get(hooks.catalog)).skills,
        );
        const skill = {
          path: NodePath.join(agentFolder, "skills", "release-notes", "SKILL.md"),
          enabled: true,
          scope: "plugin",
          displayName: "Release helper: release-notes",
          description: "Drafts release notes from the commits since the last tag.",
        };
        const claudeSkill = { name: "skills-plugin:release-notes", ...skill };
        assert.deepStrictEqual(
          listed.map((provider) => provider.skills),
          [[claudeSkill], [{ name: "release-notes", ...skill }], [], [ownSkill]],
        );
        assert.deepStrictEqual(listed[0]?.workspaceSnapshots?.[0]?.skills, [claudeSkill]);

        // A rescan that finds nothing new publishes nothing, so provider lists are not rebuilt.
        const skillLists = yield* SubscriptionRef.changes(hooks.catalog).pipe(
          Stream.map((catalog) => catalog.skills),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* host.rescan;
        // Neither does a change elsewhere on the plugin's row.
        const revision = stateOf(yield* host.list, skills)?.revision;
        assert.isDefined(revision);
        yield* host.reportWebFailure({ pluginId: skills, revision, message: "load threw" });
        // Neither reads its skills or theme folders again.
        assert.strictEqual(skillReads, readsAtStart);
        assert.strictEqual(publishedThemeDirectories.length, themesAtStart);
        yield* host.setEnabled(skills, false);
        assert.deepStrictEqual(
          (yield* Fiber.join(skillLists)).map((list) => list.length),
          [1, 0],
        );
        assert.isUndefined(yield* hooks.agentContext);
        assert.deepStrictEqual((yield* SubscriptionRef.get(hooks.catalog)).skills, []);
        assert.isFalse(yield* fs.exists(agentFolder));
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerCountedReads))));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("starts a plugin's provider driver and removes it when the plugin is turned off", () =>
    Effect.gen(function* () {
      const providerPlugin = PluginId.make("provider-plugin");
      yield* writePluginsConfig({
        enabled: { [providerPlugin]: true },
        devPaths: [`${fixturesDir}provider-plugin`],
      });
      const { registry, addDriver } = yield* makeProviderInstanceRegistry<PluginProviderDriverEnv>({
        drivers: [],
        // Saved and on, as the provider's switch in settings leaves it; unsaved defaults start off.
        configMap: {
          [defaultInstanceIdForDriver(echoAgent)]: { driver: echoAgent, enabled: true },
        },
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestProviderHost.layer(),
            Layer.succeed(SecretResolver.SecretResolver, {
              label: (provider) => Effect.succeed(provider),
              read: () => Effect.succeed([]),
              invalidate: () => Effect.void,
            }),
          ),
        ),
      );
      const services = Layer.mergeAll(
        layerUnusedServices,
        Layer.succeed(ProviderDriverRegistration.ProviderDriverRegistration, {
          // Plugin drivers need only the plugin driver services this registry provides.
          add: addDriver as ProviderDriverRegistration.ProviderDriverRegistration["Service"]["add"],
        }),
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        // Activation waits for the driver the fixture registers.
        yield* waitForStatuses(host, { [providerPlugin]: "active" });
        const [instance] = yield* registry.listInstances;
        assert.strictEqual(instance?.instanceId, defaultInstanceIdForDriver(echoAgent));
        const snapshot = yield* instance!.snapshot.getSnapshot;
        assert.include(snapshot, { driver: echoAgent, displayName: "Echo agent", status: "ready" });
        // Clients have no definition for a plugin's driver, so its snapshot describes its form.
        assert.deepStrictEqual(snapshot.settingsSchema, {
          type: "object",
          properties: { greeting: { type: "string", title: "Greeting" } },
        });
        assert.match(snapshot.iconUrl ?? "", /^data:image\/svg\+xml,/);

        const changes = yield* registry.subscribeChanges;
        yield* host.setEnabled(providerPlugin, false);
        yield* PubSub.take(changes);
        assert.deepStrictEqual(yield* registry.listInstances, []);
      }).pipe(Effect.provide(layerHost(services)));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("stops a source control driver still starting when its plugin turns off", () =>
    Effect.gen(function* () {
      const pluginDrivers = yield* SourceControlDrivers.makePluginDrivers.pipe(
        Effect.provide(
          Layer.mergeAll(
            TestSourceControlHost.layer(),
            SourceControlRateLimit.layer,
            layerNoNetwork,
            FeatureFlags.layerTest(),
          ),
        ),
      );
      const started = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostDriverStarted", started.resolve);
      Reflect.set(globalThis, "__cielPluginHostDriverReleased", released.resolve);
      yield* writeInstalledPlugin(
        "hungdriver",
        `module.exports = { activate(api) {
  const { Effect } = api.providers.runtime;
  // Not awaited, so the plugin starts while its driver never does.
  void api.sourceControl.registerDriver({
    kind: "hunggit",
    definition: { ...api.sourceControl.runtime.unknownDefinition, kind: "hunggit" },
    make: Effect.acquireRelease(
      Effect.sync(() => globalThis.__cielPluginHostDriverStarted()),
      () => Effect.sync(() => globalThis.__cielPluginHostDriverReleased()),
    ).pipe(Effect.andThen(Effect.never)),
  }).catch(() => {});
} };`,
      );
      yield* writePluginsConfig({ enabled: { hungdriver: true } });
      const services = Layer.mergeAll(
        layerUnusedServices,
        Layer.succeed(SourceControlDrivers.SourceControlPluginDrivers, pluginDrivers),
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { hungdriver: "active" });
        yield* Effect.promise(() => started.promise);
        yield* host.setEnabled(PluginId.make("hungdriver"), false);
        yield* Effect.promise(() => released.promise);
      }).pipe(
        Effect.provide(layerHost(services)),
        Effect.ensuring(
          Effect.sync(() => {
            Reflect.deleteProperty(globalThis, "__cielPluginHostDriverStarted");
            Reflect.deleteProperty(globalThis, "__cielPluginHostDriverReleased");
          }),
        ),
      );
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("adds a plugin's source control host to remote recognition and pull requests", () =>
    Effect.gen(function* () {
      const sourceControlPlugin = PluginId.make("source-control-plugin");
      yield* writePluginsConfig({
        enabled: { [sourceControlPlugin]: true },
        devPaths: [`${fixturesDir}source-control-plugin`],
      });
      const pluginDrivers = yield* SourceControlDrivers.makePluginDrivers.pipe(
        Effect.provide(
          Layer.mergeAll(
            TestSourceControlHost.layer(),
            SourceControlRateLimit.layer,
            layerNoNetwork,
            FeatureFlags.layerTest(),
          ),
        ),
      );
      // A driver that fails to start, as plugin code can whatever its type says, closes what it
      // opened.
      let closed = false;
      const failing = yield* pluginDrivers
        .add({
          kind: "failinggit",
          make: Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed = true;
            }),
          ).pipe(Effect.andThen(Effect.fail("no credentials"))),
        } as unknown as Parameters<typeof pluginDrivers.add>[0])
        .pipe(Effect.match({ onFailure: (error) => error.message, onSuccess: () => "added" }));
      assert.strictEqual(
        failing,
        "Cannot add the source control host 'failinggit': its driver failed to start: no credentials",
      );
      assert.isTrue(closed);
      const services = Layer.mergeAll(
        layerUnusedServices,
        Layer.succeed(SourceControlDrivers.SourceControlPluginDrivers, pluginDrivers),
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [sourceControlPlugin]: "active" });
        // The pull request lookup recognizes the remote, then asks that host's provider.
        const remote = "git@git.example.test:team/app.git";
        const kind = sourceControlDefinitions.recognizeRemote(remote)?.kind;
        assert.strictEqual(kind, "examplegit");
        const pullRequests = yield* PullRequestProviderRegistry.make.pipe(
          Effect.provideService(SourceControlDrivers.SourceControlDrivers, []),
          Effect.provideService(SourceControlDrivers.SourceControlPluginDrivers, pluginDrivers),
        );
        assert.deepStrictEqual(pullRequests.kinds, [SourceControlProviderKind.make("examplegit")]);
        const provider = pullRequests.get(SourceControlProviderKind.make("examplegit"));
        assert.strictEqual(
          yield* provider!.getViewer({ cwd: process.cwd(), host: "git.example.test" }),
          "example-bot",
        );

        yield* host.setEnabled(sourceControlPlugin, false);
        assert.strictEqual(sourceControlDefinitions.recognizeRemote(remote)?.kind, "unknown");
        assert.isNull(pullRequests.get(SourceControlProviderKind.make("examplegit")));
      }).pipe(Effect.provide(layerHost(services)));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("reload picks up a changed manifest and changed code", () =>
    Effect.gen(function* () {
      const rootDir = yield* writeInstalledPlugin(
        "reloading",
        `module.exports = { activate(api) { api.rpc.register("which", () => "v1", { access: "read" }); } };`,
      );
      yield* writePluginsConfig({ enabled: { reloading: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("reloading");
        yield* waitForStatuses(host, { reloading: "active" });
        const which = host.invoke({
          pluginId: id,
          method: "which",
          input: undefined,
          scopes: operate,
        });
        assert.strictEqual(yield* which, "v1");

        yield* writeFile(
          `${rootDir}/ciel-plugin.json`,
          JSON.stringify({
            id: "reloading",
            name: "Reloaded",
            version: "0.2.0",
            engines: { ciel: ">=0.1.0" },
            server: "./server.cjs",
          }),
        );
        yield* writeFile(
          `${rootDir}/server.cjs`,
          `module.exports = { activate(api) { api.rpc.register("which", () => "v2", { access: "read" }); } };`,
        );
        const reloaded = yield* host.reload(id);
        assert.include(reloaded, { status: "active", version: "0.2.0", name: "Reloaded" });
        assert.strictEqual(yield* which, "v2");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("fails a plugin that registers a method with an unknown access level", () =>
    Effect.gen(function* () {
      yield* writeInstalledPlugin(
        "typo",
        `module.exports = { activate(api) { api.rpc.register("go", () => 1, { access: "Write" }); } };`,
      );
      yield* writePluginsConfig({ enabled: { typo: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { typo: "failed" });
        assert.deepStrictEqual(stateOf(states, "typo")?.failure, {
          stage: "activate",
          message: 'Method "go" needs access "read" or "write".',
        });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("fails a plugin that registers a command the composer runs itself", () =>
    Effect.gen(function* () {
      yield* writeInstalledPlugin(
        "clearer",
        `module.exports = { activate(api) { api.slashCommands.register({ name: "clear" }, () => undefined); } };`,
      );
      yield* writePluginsConfig({ enabled: { clearer: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { clearer: "failed" });
        assert.include(stateOf(states, "clearer")?.failure?.message, '"/clear" is not available');
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("reload stops a plugin whose folder was removed", () =>
    Effect.gen(function* () {
      const stays = yield* writeInstalledPlugin("stays", `module.exports = { activate() {} };`);
      const goes = yield* writeInstalledPlugin(
        "goes",
        `const marker = require("node:path").join(__dirname, "..", "..", "goes-cleaned");
module.exports = { activate(api) { api.onDeactivate(() => require("node:fs").writeFileSync(marker, "")); } };`,
      );
      yield* writePluginsConfig({ enabled: { stays: true, goes: true, arrives: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const fs = yield* FileSystem.FileSystem;
        yield* waitForStatuses(host, { stays: "active", goes: "active" });
        yield* fs.remove(goes, { recursive: true });

        yield* host.reload(PluginId.make("stays"));

        assert.isTrue(yield* fs.exists(`${stays}/../../goes-cleaned`));
        assert.isUndefined(stateOf(yield* host.list, "goes"));

        // Reloading a plugin that is gone still starts the plugins the rescan found.
        yield* writeInstalledPlugin("arrives", `module.exports = { activate() {} };`);
        const missing = yield* host.reload(PluginId.make("goes")).pipe(Effect.flip);
        assert.strictEqual(missing._tag, "PluginNotFoundError");
        assert.include(yield* host.setEnabled(PluginId.make("arrives"), true), {
          status: "active",
        });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("reload runs new code from a symlinked plugin folder", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const realDir = `${stateDir}/checkout/linked`;
      const plugin = (version: string) =>
        `module.exports = { activate(api) { api.rpc.register("which", () => "${version}", { access: "read" }); } };`;
      yield* writeFile(
        `${realDir}/ciel-plugin.json`,
        JSON.stringify({
          id: "linked",
          name: "Linked",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          server: "./server.cjs",
        }),
      );
      yield* writeFile(`${realDir}/server.cjs`, plugin("v1"));
      yield* fs.makeDirectory(`${stateDir}/plugins`, { recursive: true });
      yield* linkFolder(realDir, `${stateDir}/plugins/linked`);
      yield* writePluginsConfig({ enabled: { linked: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("linked");
        const which = host.invoke({
          pluginId: id,
          method: "which",
          input: undefined,
          scopes: operate,
        });
        yield* waitForStatuses(host, { linked: "active" });
        assert.strictEqual(yield* which, "v1");

        yield* writeFile(`${realDir}/server.cjs`, plugin("v2"));
        yield* host.reload(id);
        assert.strictEqual(yield* which, "v2");

        // An `assets` folder linked out of the plugin is not served.
        yield* writeFile(`${stateDir}/checkout/outside/secret.txt`, "Not the plugin's.");
        yield* linkFolder(`${stateDir}/checkout/outside`, `${realDir}/assets`);
        yield* writeFile(`${realDir}/web.js`, "export default {};");
        yield* writeFile(
          `${realDir}/ciel-plugin.json`,
          JSON.stringify({
            id: "linked",
            name: "Linked",
            version: "0.1.0",
            engines: { ciel: ">=0.1.0" },
            server: "./server.cjs",
            web: "./web.js",
          }),
        );
        yield* host.reload(id);
        const routes = yield* PluginHttpRoutes.PluginHttpRoutes;
        const request = { method: "GET", path: "/web.js", query: {}, headers: {}, body: "" };
        assert.strictEqual((yield* routes.handle({ pluginId: id, request })).status, 200);
        const outside = yield* routes
          .handle({ pluginId: id, request: { ...request, path: "/assets/secret.txt" } })
          .pipe(Effect.flip);
        assert.strictEqual(outside._tag, "PluginHttpRouteNotFoundError");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("links a folder in place, reloads its edits and keeps the folder when removed", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      // As the host resolves it, so the linked folder it reports compares equal.
      const folder = NodePath.join(stateDir, "checkout", "in-place");
      const plugin = (version: string) =>
        `module.exports = { activate(api) { api.rpc.register("which", () => "${version}", { access: "read" }); } };`;
      yield* writeFile(
        `${folder}/ciel-plugin.json`,
        JSON.stringify({
          id: "in-place",
          name: "In place",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          server: "./server.cjs",
        }),
      );
      yield* writeFile(`${folder}/server.cjs`, plugin("v1"));
      const installedDir = yield* writeInstalledPlugin("installed-one", plugin("v1"));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("in-place");
        const which = host.invoke({
          pluginId: id,
          method: "which",
          input: undefined,
          scopes: operate,
        });
        assert.include(yield* host.install({ type: "path", path: folder, link: true }), {
          status: "active",
          enabled: true,
          source: "dev",
          linkedFolder: folder,
        });
        assert.isFalse(yield* fs.exists(`${stateDir}/plugins/in-place`));
        assert.strictEqual(yield* which, "v1");

        yield* writeFile(`${folder}/server.cjs`, plugin("v2"));
        yield* host.reload(id);
        assert.strictEqual(yield* which, "v2");
        const copy = yield* host.install({ type: "path", path: folder }).pipe(Effect.flip);
        assert.match(copy.message, /is linked from .+\. Unlink it first\./);
        // A second copy of an installed plugin would share its id, so removing that copy would
        // delete the installed one.
        yield* waitForStatuses(host, { "installed-one": "disabled" });
        const twice = yield* host
          .install({ type: "path", path: installedDir, link: true })
          .pipe(Effect.flip);
        assert.strictEqual(twice.message, "installed-one is already installed. Remove it first.");
        // Discovery would list it as installed too, so removing it would delete it.
        const unlisted = yield* writeInstalledPlugin("unlisted", plugin("v1"));
        const inside = yield* host
          .install({ type: "path", path: unlisted, link: true })
          .pipe(Effect.flip);
        assert.include(inside.message, "is already in the plugins folder");
        yield* fs.remove(unlisted, { recursive: true });

        yield* host.uninstall(id, false);
        assert.isTrue(yield* fs.exists(`${folder}/server.cjs`));
        // Forgotten, not only stopped: a rescan does not find it again.
        assert.isUndefined(stateOf((yield* host.rescan).plugins, "in-place"));

        // A copy put in the plugins folder by hand shadows the link. Unlinking leaves that copy
        // running with its data, which shares the id.
        const storage = yield* PluginStorage.PluginStorage;
        yield* host.install({ type: "path", path: folder, link: true });
        yield* writeInstalledPlugin("in-place", plugin("installed"));
        yield* host.reload(id);
        yield* storage.set(id, "kept", true);
        const keepsData = yield* host.uninstall(id, true, folder).pipe(Effect.flip);
        assert.include(keepsData.message, "Unlink it without removing data.");
        yield* host.uninstall(id, false, folder);
        const copies = (yield* host.rescan).plugins.filter((state) => state.id === "in-place");
        assert.deepStrictEqual(
          copies.map((state) => state.source),
          ["installed"],
        );
        assert.strictEqual(yield* which, "installed");
        assert.deepStrictEqual(yield* storage.get(id, "kept"), Option.some(true));
        assert.isTrue(yield* fs.exists(`${folder}/server.cjs`));

        // The other way round: removing the installed copy lists the link afresh, turned off like
        // any newly found copy, not stuck as the shadowed copy it was.
        yield* host.uninstall(id, false);
        yield* host.install({ type: "path", path: folder, link: true });
        yield* writeInstalledPlugin("in-place", plugin("installed"));
        yield* host.reload(id);
        yield* host.uninstall(id, false);
        const left = (yield* host.list).filter((state) => state.id === "in-place");
        assert.deepStrictEqual(
          left.map((state) => [state.source, state.status, state.failure]),
          [["dev", "disabled", undefined]],
        );
        yield* host.setEnabled(id, true);
        assert.strictEqual(yield* which, "v2");

        const notLinked = yield* host
          .uninstall(id, false, `${stateDir}/elsewhere`)
          .pipe(Effect.flip);
        assert.strictEqual(
          notLinked.message,
          `No copy of in-place is linked from ${stateDir}/elsewhere.`,
        );

        // Three copies in the plugins folder, which share a source: removing the one in use lists
        // the next afresh, and the last one names that copy as the one used instead.
        const threeCopies = PluginId.make("three-copies");
        for (const name of ["three-copies", "three-copies-a", "three-copies-b"]) {
          yield* writeFile(
            `${stateDir}/plugins/${name}/ciel-plugin.json`,
            JSON.stringify({
              id: threeCopies,
              name,
              version: "0.1.0",
              engines: { ciel: ">=0.1.0" },
            }),
          );
        }
        yield* host.rescan;
        yield* host.uninstall(threeCopies, false);
        assert.deepStrictEqual(
          (yield* host.list)
            .filter((state) => state.id === threeCopies)
            .map((state) => [state.name, state.status, state.failure?.message]),
          [
            ["three-copies-a", "disabled", undefined],
            [
              "three-copies-b",
              "failed",
              'Another copy of this plugin, in the "three-copies-a" folder, is used instead.',
            ],
          ],
        );
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("lists plugin code that rejects outside a call instead of stopping the server", () =>
    Effect.gen(function* () {
      yield* writeInstalledPlugin(
        "leaky",
        `let titles = 0;
module.exports = { activate(api) {
  api.rpc.register("throwLater", () => { setTimeout(() => { Promise.reject(new Error("thrown in a timer")); }, 0); }, { access: "read" });
  api.rpc.register("awaitLater", () => { setTimeout(async () => { await api.threads.read("thread:gone"); }, 0); }, { access: "read" });
  api.rpc.register("spawnMissing", () => { void require("node:fs/promises").readFile("/t3-plugin-test-missing-file"); }, { access: "read" });
  api.textGeneration.register("threadTitle", () => { titles += 1; throw new Error("no title " + titles); });
} };`,
      );
      // A timer it sets while starting fails, then it fails to start.
      yield* writeInstalledPlugin(
        "leaky-start",
        `module.exports = { activate() {
  setTimeout(() => { Promise.reject(new Error("thrown while starting")); }, 0);
  return new Promise((_, reject) => setTimeout(() => reject(new Error("activate failed")), 0));
} };`,
      );
      yield* writePluginsConfig({ enabled: { leaky: true, "leaky-start": true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const hooks = yield* PluginHooks.PluginHooks;
        const id = PluginId.make("leaky");
        yield* waitForStatuses(host, { leaky: "active", "leaky-start": "failed" });
        const nextFailure = (previous: string | undefined) =>
          pluginLists(host).pipe(
            Stream.map((states) => stateOf(states, id)?.serverFailure),
            Stream.filter((failure) => failure !== undefined && failure !== previous),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
        const failureAfter = (method: string, previous: string | undefined) =>
          host
            .invoke({ pluginId: id, method, input: undefined, scopes: operate })
            .pipe(Effect.andThen(nextFailure(previous)));

        const thrown = yield* failureAfter("throwLater", undefined);
        assert.strictEqual(thrown, "thrown in a timer");
        // A plugin's failures reach clients at once, then at most every 5 seconds.
        yield* TestClock.adjust("5 seconds");
        // An awaited API call fails away from the plugin's own frames, so its error names it.
        const awaited = yield* failureAfter("awaitLater", thrown);
        yield* TestClock.adjust("5 seconds");
        // So does a read it never awaits, whose stack is all Node's.
        const spawned = yield* failureAfter("spawnMissing", awaited);
        assert.include(spawned, "ENOENT");
        assert.include(stateOf(yield* host.list, id), { status: "active" });

        // A callback only T3 waits on fails onto the row too. Of failures closer together than
        // 5 seconds, clients get the first at once and the latest when the 5 seconds are up.
        yield* TestClock.adjust("5 seconds");
        const [generateTitle] = yield* hooks.textGenerators("threadTitle");
        assert.isDefined(generateTitle);
        const failures = yield* pluginLists(host).pipe(
          Stream.map((states) => stateOf(states, id)?.serverFailure),
          Stream.changes,
          Stream.takeUntil((failure) => failure === "no title 3"),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* generateTitle({ message: "Fix it" });
        yield* nextFailure(spawned);
        yield* generateTitle({ message: "Fix it" });
        yield* generateTitle({ message: "Fix it" });
        yield* TestClock.adjust("5 seconds");
        assert.deepStrictEqual(yield* Fiber.join(failures), [spawned, "no title 1", "no title 3"]);

        // A failure while starting belongs to that start, so Disable clears it.
        const starting = PluginId.make("leaky-start");
        assert.include(stateOf(yield* host.list, starting), {
          serverFailure: "thrown while starting",
        });
        assert.isUndefined((yield* host.setEnabled(starting, false)).serverFailure);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("keeps the web failure a client reports for a plugin's current start", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* writeFile(
        `${stateDir}/plugins/web-only/ciel-plugin.json`,
        JSON.stringify({
          id: "web-only",
          name: "Web only",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          web: "./web.js",
        }),
      );
      yield* writeFile(`${stateDir}/plugins/web-only/web.js`, "export default {};");
      yield* writeFile(
        `${stateDir}/plugins/themed/ciel-plugin.json`,
        JSON.stringify({
          id: "themed",
          name: "Themed",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
        }),
      );
      yield* writePluginsConfig({ enabled: { "web-only": true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("web-only");
        const revision = stateOf(yield* waitForStatuses(host, { [id]: "active" }), id)?.revision;
        assert.isDefined(revision);
        const webFailure = Effect.map(host.list, (states) => stateOf(states, id)?.webFailure);
        const report = (message: string, at = revision) =>
          host.reportWebFailure({ pluginId: id, revision: at, message });

        // A client that disconnects while its report waits on another publish still gets it to
        // the others.
        const sent = yield* pluginLists(host).pipe(
          Stream.filter((states) => stateOf(states, id)?.webFailure === "load threw"),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        holdThemes = Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        // Turning on another plugin changes the theme folders, so its publish waits.
        const enabling = yield* host
          .setEnabled(PluginId.make("themed"), true)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(reached);
        holdThemes = undefined;
        const reporting = yield* report("load threw").pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        const interrupting = yield* Fiber.interrupt(reporting).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);
        yield* Fiber.join(enabling);
        assert.isTrue(Option.isSome(yield* Fiber.join(sent)));

        const call = yield* host
          .invoke({ pluginId: id, method: "ping", input: undefined, scopes: operate })
          .pipe(Effect.flip);
        assert.strictEqual(
          call.message,
          "Plugin web-only has no server half, so it has no methods or channels.",
        );

        yield* report("activate threw");
        assert.strictEqual(yield* webFailure, "activate threw");
        yield* report("a part threw");
        assert.deepInclude((yield* host.check({ pluginId: id })).findings[0], {
          code: "web-failed",
          problem: "Its web half failed in the browser: a part threw",
        });
        // A restart forgets it, and a report about the earlier start is ignored.
        const reloaded = yield* host.reload(id);
        assert.isUndefined(reloaded.webFailure);
        yield* report("stale");
        assert.isUndefined(yield* webFailure);
        yield* report("fresh", reloaded.revision);
        assert.strictEqual(yield* webFailure, "fresh");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("finishes disabling a plugin when the caller gives up during its cleanup", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostCleanupStarted", started.resolve);
      Reflect.set(globalThis, "__cielPluginHostCleanupGate", gate.promise);
      yield* writeInstalledPlugin(
        "stubborn",
        `module.exports = { activate(api) {
  api.rpc.register("ping", () => "pong", { access: "read" });
  api.onDeactivate(() => { globalThis.__cielPluginHostCleanupStarted(); return globalThis.__cielPluginHostCleanupGate; });
} };`,
      );
      yield* writePluginsConfig({ enabled: { stubborn: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("stubborn");
        yield* waitForStatuses(host, { stubborn: "active" });

        const disabling = yield* host
          .setEnabled(id, false)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => started.promise);
        yield* Fiber.interrupt(disabling);
        gate.resolve();

        yield* waitForStatuses(host, { stubborn: "disabled" });
        const error = yield* host
          .invoke({ pluginId: id, method: "ping", input: undefined, scopes: operate })
          .pipe(Effect.flip);
        assert.strictEqual(error._tag, "PluginNotActiveError");
      }).pipe(Effect.provide(layerHost()));
      Reflect.deleteProperty(globalThis, "__cielPluginHostCleanupStarted");
      Reflect.deleteProperty(globalThis, "__cielPluginHostCleanupGate");
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("tears down a plugin turned off while its skills are copied for agents", () =>
    Effect.gen(function* () {
      const id = PluginId.make("held");
      const rootDir = yield* writeInstalledPlugin(
        id,
        `module.exports = { activate(api) { api.slashCommands.register({ name: "held" }, () => undefined); } };`,
      );
      yield* writeFile(`${rootDir}/skills/notes/SKILL.md`, "---\nname: notes\n---\nTake notes.\n");
      yield* writePluginsConfig({ enabled: { [id]: true } });
      const copying = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const { stateDir } = yield* ServerConfig.ServerConfig;
      // Holds the skills copy until the disable has saved plugins.json (its temporary folder in
      // the state folder is removed last). The release is scheduled, so the disable asks the
      // activation to stop first.
      const layerHeldCopy = layerFileSystemWith((fs) => ({
        copy: (from, to, options) =>
          (from.endsWith("skills")
            ? Deferred.succeed(copying, undefined).pipe(Effect.andThen(Deferred.await(released)))
            : Effect.void
          ).pipe(Effect.andThen(fs.copy(from, to, options))),
        remove: (target, options) =>
          fs
            .remove(target, options)
            .pipe(
              Effect.tap(() =>
                target.startsWith(NodePath.join(stateDir, "ciel-write-"))
                  ? Effect.forkDetach(Deferred.succeed(released, undefined))
                  : Effect.void,
              ),
            ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const hooks = yield* PluginHooks.PluginHooks;
        yield* Deferred.await(copying);

        yield* host.setEnabled(id, false);
        assert.deepStrictEqual((yield* SubscriptionRef.get(hooks.catalog)).commands, []);
        assert.include(yield* host.setEnabled(id, true), { status: "active" });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldCopy))));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("gives a plugin threads, projects, server info, schedules, hooks and commands", () =>
    Effect.gen(function* () {
      const workbench = PluginId.make("workbench-plugin");
      const threadId = ThreadId.make("thread:plugin-workbench");
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const responded = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      // Approval and question events reach the plugin's runtime request hook; the records are
      // what the projection holds when each event is read.
      const domainEvents = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      let records = { runtimeRequests: [] as Array<unknown>, turnItems: [] as Array<unknown> };
      const projectId = ProjectId.make("project:plugin-workbench");
      const defaultModel = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.5",
      };
      const project: Project = {
        id: projectId,
        title: "Workbench project",
        workspaceRoot: "/repo",
        defaultModelSelection: defaultModel,
        scripts: [],
        createdAt: "2026-10-31T00:00:00.000Z",
        updatedAt: "2026-10-31T00:00:00.000Z",
        deletedAt: null,
      };
      const launched: Array<ThreadLaunchService.ThreadLaunchInput> = [];
      const prompted: Array<TextGeneration.TextGenerationInput> = [];
      const textModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" };
      const projectUpdates: Array<unknown> = [];
      // Empty except while the slash command case runs, so new threads keep the project's model.
      let providers: ReadonlyArray<ServerProvider> = [];
      const services = Layer.mergeAll(
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) =>
            Effect.sync(() => {
              launched.push(input);
              return { threadId: input.threadId } as never;
            }),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome(project),
          update: (input) =>
            Effect.sync(() => {
              projectUpdates.push(input);
              return { ...project, pinnedAt: "2026-10-31T00:00:00.000Z" };
            }),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => providers),
        }),
        Layer.mock(ProviderDriverRegistration.ProviderDriverRegistration)({}),
        Layer.mock(SourceControlDrivers.SourceControlPluginDrivers)({ current: () => [] }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(TextGeneration.TextGeneration)({
          generateText: (input) =>
            Effect.sync(() => {
              prompted.push(input);
              return { text: "Two commits since the last deploy." };
            }),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamStoredEventsFrom: () => Stream.never,
          streamDomainEvents: Stream.fromQueue(domainEvents),
          listActiveShellIndex: () => Effect.succeed([]),
          getThreadRecords: () => Effect.sync(() => records as never),
        }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestAgentSequence: () => Effect.succeed(0),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getShellSnapshot: () => Effect.succeed({ snapshotSequence: 0, threads: [] } as never),
          getThreadShell: () =>
            Effect.succeed({
              id: threadId,
              projectId,
              worktreePath: null,
              deletedAt: null,
            } as never),
          settleThread: (input) =>
            Effect.sync(() => {
              dispatched.push({ type: "thread.settle", ...input } as never);
              return { sequence: 1 };
            }),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }).pipe(
              Effect.tap(() =>
                command.type === "runtime-request.respond"
                  ? Queue.offer(responded, command)
                  : Effect.void,
              ),
            ),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("environment:plugin-workbench"),
            label: "Workbench host",
            platform: { os: "linux", arch: "x64" },
            serverVersion: packageJson.version,
            capabilities: { repositoryIdentity: false, plugins: true },
          }),
        }),
        ServerSettings.layerTest({ textGenerationModelSelection: textModel }).pipe(Layer.orDie),
      );
      yield* writePluginsConfig({
        enabled: { [workbench]: true },
        devPaths: [`${fixturesDir}workbench-plugin`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const hooks = yield* PluginHooks.PluginHooks;
        yield* waitForStatuses(host, { [workbench]: "active" });
        const call = (method: string, input?: Schema.Json) =>
          host.invoke({ pluginId: workbench, method, input, scopes: operate });

        assert.deepStrictEqual(yield* call("overview"), {
          version: packageJson.version,
          environment: "Workbench host",
          threads: 0,
          projects: 0,
          firstThreadId: null,
        });

        yield* call("renameThread", { threadId, title: "Renamed by a plugin" });
        assert.deepInclude(dispatched[0], {
          type: "thread.metadata.update",
          threadId,
          title: "Renamed by a plugin",
        });
        // A blank title is refused, not stored.
        const blankTitle = yield* Effect.flip(call("renameThread", { threadId, title: "  " }));
        assert.strictEqual(blankTitle._tag, "PluginHandlerError");
        assert.lengthOf(dispatched, 1);

        yield* call("noteThread", { threadId });
        assert.deepInclude(dispatched[1], {
          type: "thread.notification.record",
          threadId,
          notification: {
            source: { kind: "system" },
            outcome: "completed",
            summary: "Workbench: Checked",
          },
        });

        assert.strictEqual(
          yield* hooks.beforeDispatch(
            {
              threadId,
              messageId: "message:context",
              text: "Ship it #context",
              createdBy: "user",
              creationSource: "web",
              attachments: [],
            },
            notAccepted,
            Effect.succeed({ projectId, providerInstanceId: "codex" }),
          ),
          "Ship it #context\n\nContext from workbench-plugin.",
        );
        const outgoing = (text: string) =>
          hooks.beforeDispatch(
            {
              threadId,
              messageId: "message:workbench",
              text,
              createdBy: "user",
              creationSource: "web",
              attachments: [],
            },
            notAccepted,
            Effect.succeed({ projectId, providerInstanceId: "codex" }),
          );
        assert.strictEqual(yield* outgoing("#shout ship it"), "SHIP IT");
        assert.strictEqual(
          (yield* Effect.flip(outgoing("Deploy with #secret"))).message,
          "Workbench: Remove the secret first.",
        );

        // The plugin's command runs instead of the send hooks, and lists with every provider's.
        assert.strictEqual(
          yield* outgoing("/deploy staging"),
          "Deploy to staging and report back.",
        );
        assert.strictEqual(
          (yield* Effect.flip(outgoing("/deploy"))).message,
          "Workbench: Name an environment, for example /deploy staging.",
        );
        assert.deepStrictEqual(yield* outgoing("/status"), {
          reply: "**staging** is up to date.",
        });
        const [provider] = PluginHooks.withPluginSlashCommands(
          [
            {
              slashCommands: [
                { name: "deploy", description: "Provider deploy" },
                { name: "review" },
              ],
              workspaceSnapshots: [{ cwd: "/repo", slashCommands: [] }],
            } as unknown as ServerProvider,
          ],
          (yield* SubscriptionRef.get(hooks.catalog)).commands,
        );
        const deploy = {
          name: "deploy",
          description: "Deploy to an environment",
          input: { hint: "environment" },
        };
        const status = { name: "status", description: "Show the deploy status" };
        // A provider's own command of the same name wins, in its lists and when sent to it.
        assert.deepStrictEqual(provider?.slashCommands, [
          { name: "deploy", description: "Provider deploy" },
          { name: "review" },
          status,
        ]);
        assert.deepStrictEqual(provider?.workspaceSnapshots?.[0]?.slashCommands, [deploy, status]);
        // Its own command wins when the message goes to it, whether every folder has it or the
        // repository of the thread's project adds it.
        providers = [
          { instanceId: "claudeAgent", slashCommands: [{ name: "deploy" }] },
          {
            instanceId: "cursor",
            slashCommands: [],
            workspaceSnapshots: [{ cwd: "/repo", slashCommands: [{ name: "deploy" }] }],
          },
          {
            instanceId: "codex",
            slashCommands: [],
            workspaceSnapshots: [{ cwd: "/elsewhere", slashCommands: [{ name: "deploy" }] }],
          },
        ] as unknown as ReadonlyArray<ServerProvider>;
        const sendTo = (instanceId: string) =>
          hooks.beforeDispatch(
            {
              threadId,
              messageId: "message:workbench",
              text: "/deploy staging",
              createdBy: "user",
              creationSource: "web",
              attachments: [],
            },
            notAccepted,
            Effect.succeed({ projectId, providerInstanceId: instanceId }),
          );
        assert.strictEqual(yield* sendTo("claudeAgent"), "/deploy staging");
        assert.strictEqual(yield* sendTo("cursor"), "/deploy staging");
        assert.strictEqual(yield* sendTo("codex"), "Deploy to staging and report back.");
        providers = [];

        // Plugins sharing a name: the id that sorts first handles it, whichever started first,
        // and the other plugin keeps the rest of its commands.
        const removeEarlier = yield* hooks.addSlashCommand(
          { pluginId: "aaa-plugin", pluginName: "Earlier", name: "deploy" },
          () => Effect.succeed({ reply: "Deployed by the earlier plugin." }),
        );
        const removeLater = yield* hooks.addSlashCommand(
          { pluginId: "zzz-plugin", pluginName: "Later", name: "status" },
          () => Effect.succeed({ reply: "Status from the later plugin." }),
        );
        assert.deepStrictEqual(yield* outgoing("/deploy staging"), {
          reply: "Deployed by the earlier plugin.",
        });
        assert.deepStrictEqual(yield* outgoing("/status"), { reply: "**staging** is up to date." });
        assert.deepStrictEqual(
          (yield* SubscriptionRef.get(hooks.catalog)).commands.map(
            (command) => `${command.pluginId}/${command.name}`,
          ),
          ["workbench-plugin/status", "aaa-plugin/deploy"],
        );
        yield* removeEarlier;
        yield* removeLater;
        assert.strictEqual(
          yield* outgoing("/deploy staging"),
          "Deploy to staging and report back.",
        );

        const request = (id: string, kind: string) => ({
          id,
          nodeId: `node:${id}`,
          kind,
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: "session:workbench",
            supportsFeedback: true,
          },
        });
        const item = (requestId: string, fields: object) => ({
          id: `item:${requestId}`,
          threadId,
          runId: "run:workbench",
          requestId,
          status: "waiting",
          ...fields,
        });
        const event = (type: string, payload: object) => ({ type, threadId, payload }) as never;
        const gitStatus = item("request:git", {
          type: "approval_request",
          requestKind: "command",
          prompt: "git status --short",
        });
        const remove = item("request:rm", {
          type: "approval_request",
          requestKind: "command",
          prompt: "rm -rf build",
        });
        const question = item("request:ask", {
          type: "user_input_request",
          questions: [
            {
              id: "scope",
              header: "Scope",
              question: "Which files?",
              options: [
                { label: "Only src", description: "Leave tests alone" },
                { label: "Everything", description: "Touch all files" },
              ],
            },
          ],
        });

        // Claude records the request before its item, so the plugin is asked once the item lands.
        records = { runtimeRequests: [request("request:git", "command")], turnItems: [] };
        yield* Queue.offer(
          domainEvents,
          event("runtime-request.updated", records.runtimeRequests[0]!),
        );
        records = { ...records, turnItems: [gitStatus] };
        yield* Queue.offer(domainEvents, event("turn-item.updated", gitStatus));
        assert.deepInclude(yield* Queue.take(responded), {
          requestId: RuntimeRequestId.make("request:git"),
          decision: "accept",
        });

        // Codex records the item first.
        records = { runtimeRequests: [], turnItems: [remove] };
        yield* Queue.offer(domainEvents, event("turn-item.updated", remove));
        records = { ...records, runtimeRequests: [request("request:rm", "command")] };
        yield* Queue.offer(
          domainEvents,
          event("runtime-request.updated", records.runtimeRequests[0]!),
        );
        assert.deepInclude(yield* Queue.take(responded), {
          requestId: RuntimeRequestId.make("request:rm"),
          decision: "decline",
          feedback: "Workbench does not allow rm.",
        });

        records = {
          runtimeRequests: [request("request:ask", "user_input")],
          turnItems: [question],
        };
        yield* Queue.offer(domainEvents, event("turn-item.updated", question));
        assert.deepInclude(yield* Queue.take(responded), {
          requestId: RuntimeRequestId.make("request:ask"),
          answers: { scope: "Only src" },
        });

        // The plugin titles the threads it recognises and leaves the rest to T3.
        const titles = withPluginTextGeneration(hooks, {
          generateThreadTitle: () => Effect.succeed({ title: "T3 title" }),
        } as unknown as ProviderTextGeneration);
        const title = (message: string) =>
          titles.generateThreadTitle({
            cwd: "/repo",
            message,
            modelSelection: defaultModel,
          });
        assert.deepStrictEqual(yield* title("#titled Release prep"), {
          title: "Workbench: Release prep",
        });
        assert.deepStrictEqual(yield* title("Release prep"), { title: "T3 title" });

        // A free-form prompt runs on the text generation model from the settings.
        assert.strictEqual(
          yield* call("summarize", { log: "abc123 fix\ndef456 feat" }),
          "Two commits since the last deploy.",
        );
        assert.deepInclude(prompted[0], {
          cwd: `${fixturesDir}workbench-plugin`,
          prompt: "Summarize these commits in one sentence:\nabc123 fix\ndef456 feat",
        });
        assert.deepInclude(prompted[0]?.modelSelection, textModel);

        // Thread and project management go through the commands and services clients use.
        dispatched.length = 0;
        const tidied = yield* call("tidyThread", { threadId, projectId });
        assert.deepStrictEqual(
          dispatched.map((command) => command.type),
          [
            "thread.archive",
            "thread.unarchive",
            "thread.snooze",
            "thread.unsnooze",
            "thread.settle",
            "thread.unsettle",
            "thread.delete",
          ],
        );
        assert.deepInclude(dispatched[2], { snoozedUntil: "2026-11-01T09:00:00.000Z" });
        assert.deepInclude(launched[0], {
          projectId,
          title: "Follow-up",
          modelSelection: defaultModel,
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "agent",
          creationSource: "server",
        });
        assert.strictEqual(launched[0]?.initialMessage?.text, "Check the deploy.");
        assert.deepInclude(projectUpdates[0], { projectId, pinned: true });
        assert.deepStrictEqual(tidied, {
          threadId: launched[0]?.threadId ?? null,
          project: "Workbench project",
        });

        const tick = yield* host
          .subscribe({ pluginId: workbench, channel: "ticks" })
          .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(yield* Fiber.join(tick), Option.some(1));
      }).pipe(Effect.provide(layerHost(services)));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("serves an active plugin's web files and themes, and stops when disabled", () =>
    Effect.gen(function* () {
      const helloWeb = PluginId.make("hello-web");
      yield* writePluginsConfig({
        enabled: { [helloWeb]: true },
        devPaths: [`${fixturesDir}hello-web`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const routes = yield* PluginHttpRoutes.PluginHttpRoutes;
        yield* waitForStatuses(host, { [helloWeb]: "active" });
        const request = { method: "GET", path: "/web.js", query: {}, headers: {}, body: "" };

        const response = yield* routes.handle({ pluginId: helloWeb, request });
        assert.strictEqual(response.status, 200);
        assert.strictEqual(response.headers["content-type"], "text/javascript; charset=utf-8");
        const themes = NodePath.join(fixturesDir, "hello-web", "themes");
        assert.deepStrictEqual(publishedThemeDirectories.at(-1), [themes]);
        // A reload publishes its folder again, so its files are read again, without dropping it
        // first: windows would flash T3's colors.
        publishedThemeDirectories.length = 0;
        yield* host.reload(helloWeb);
        assert.isNotEmpty(publishedThemeDirectories);
        assert.deepStrictEqual(
          publishedThemeDirectories.filter((directories) => !directories.includes(themes)),
          [],
        );
        const asset = yield* routes.handle({
          pluginId: helloWeb,
          request: { ...request, path: "/assets/hello.txt" },
        });
        assert.strictEqual(asset.headers["content-type"], "text/plain; charset=utf-8");
        // A path out of the assets folder names no asset; it is not the plugin's failure.
        for (const path of ["/assets/..%2Fserver.cjs", "/assets/%E0%A4%A", "/assets/"]) {
          const missing = yield* routes.handle({
            pluginId: helloWeb,
            request: { ...request, path },
          });
          assert.strictEqual(missing.status, 404);
        }

        yield* host.setEnabled(helloWeb, false);
        const missing = yield* routes.handle({ pluginId: helloWeb, request }).pipe(Effect.flip);
        assert.strictEqual(missing._tag, "PluginHttpRouteNotFoundError");
        assert.deepStrictEqual(publishedThemeDirectories.at(-1), []);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect(
    "installs from a folder, keeps the old version when a reinstall fails, and uninstalls",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const broken = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-broken-" });
        yield* writeFile(`${broken}/ciel-plugin.json`, JSON.stringify({ id: "hello-plugin" }));
        const notPlugin = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-none-" });
        yield* writeFile(`${notPlugin}/notes.txt`, "Not a plugin.");
        const copiedFrom: Array<string> = [];
        const layerCopies = layerFileSystemWith((real) => ({
          copy: (from, to, options) =>
            Effect.sync(() => copiedFrom.push(from)).pipe(
              Effect.andThen(real.copy(from, to, options)),
            ),
        }));
        yield* Effect.gen(function* () {
          const host = yield* PluginHost.PluginHost;
          yield* waitForStatuses(host, {});
          // Agents get the plugin tools only once the user turns them on, plugins or not.
          const agentTools = SubscriptionRef.get(host.states).pipe(
            Effect.map((states) => states.agentTools),
          );
          assert.isFalse(yield* agentTools);

          // A folder that is not a plugin, such as a home folder, is refused before it is copied.
          const notInstalled = yield* host
            .install({ type: "path", path: notPlugin })
            .pipe(Effect.flip);
          assert.strictEqual(notInstalled.message, "The source has no ciel-plugin.json.");
          assert.notInclude(copiedFrom, notPlugin);

          const source = { type: "path" as const, path: `${fixturesDir}hello-plugin` };
          const installed = yield* host.install(source);
          assert.deepStrictEqual(installed.installSource, source);
          assert.isFalse(yield* agentTools);
          yield* host.setAgentTools(true);
          assert.isTrue(yield* agentTools);
          yield* host.setAgentTools(false);
          assert.isFalse(yield* agentTools);
          const updated = yield* host.update(hello);
          assert.include(updated, { status: "active" });
          assert.notStrictEqual(updated.revision, installed.revision);
          // The same folder written another way is the same source.
          assert.include(yield* host.install({ ...source, path: `${source.path}/` }), {
            status: "active",
          });
          assert.include(installed, {
            id: hello,
            status: "active",
            enabled: true,
            source: "installed",
          });
          assert.isTrue(yield* fs.exists(`${stateDir}/plugins/hello-plugin/server.cjs`));

          const failed = yield* host.install({ type: "path", path: broken }).pipe(Effect.flip);
          assert.strictEqual(failed._tag, "PluginInstallError");
          assert.include(stateOf(yield* host.list, hello), { status: "active" });
          assert.isTrue(yield* fs.exists(`${stateDir}/plugins/hello-plugin/server.cjs`));

          yield* host.uninstall(hello, true);
          assert.isUndefined(stateOf(yield* host.list, hello));
          assert.isFalse(yield* fs.exists(`${stateDir}/plugins/hello-plugin`));

          // A plugin linked into the plugins folder: removing it removes the link, not its source.
          yield* linkFolder(`${fixturesDir}hello-plugin`, `${stateDir}/plugins/hello-plugin`);
          yield* host.reload(hello).pipe(Effect.ignore);
          yield* host.uninstall(hello, false);
          assert.isFalse(yield* fs.exists(`${stateDir}/plugins/hello-plugin`));
          assert.isTrue(yield* fs.exists(`${fixturesDir}hello-plugin/server.cjs`));

          // A plugin copied by hand into the folder an install would use is not replaced.
          yield* writeFile(
            `${stateDir}/plugins/hello-plugin/ciel-plugin.json`,
            JSON.stringify({
              id: "hand-copied",
              name: "Hand copied",
              version: "0.1.0",
              engines: { ciel: ">=0.1.0" },
            }),
          );
          yield* host.rescan;
          const occupied = yield* host.install(source).pipe(Effect.flip);
          assert.strictEqual(
            occupied.message,
            "The plugins folder already has a hello-plugin folder holding hand-copied. Move it, then install again.",
          );
          assert.include(stateOf(yield* host.list, "hand-copied"), { status: "disabled" });
          yield* host.uninstall(PluginId.make("hand-copied"), false);

          // Another source claiming an installed id is refused before anything moves.
          yield* host.install(source);
          const impostor = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-impostor-" });
          const impostorManifest = JSON.stringify({
            id: "hello-plugin",
            name: "Impostor",
            version: "9.0.0",
            engines: { ciel: ">=0.1.0" },
          });
          yield* writeFile(`${impostor}/ciel-plugin.json`, impostorManifest);
          const takeover = yield* host.install({ type: "path", path: impostor }).pipe(Effect.flip);
          assert.match(takeover.message, /already installed from somewhere else/);
          const dropped = yield* host
            .installFiles([
              { path: "ciel-plugin.json", contents: new TextEncoder().encode(impostorManifest) },
            ])
            .pipe(Effect.flip);
          assert.match(dropped.message, /already installed from somewhere else/);
          assert.deepStrictEqual((yield* fs.readDirectory(`${stateDir}/plugins`)).toSorted(), [
            "hello-plugin",
          ]);
        }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerCopies))));
      }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("installs a dropped folder and lists folders put in the plugins folder, off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const helloFiles = yield* Effect.forEach(["ciel-plugin.json", "server.cjs"], (name) =>
        fs
          .readFile(`${fixturesDir}hello-plugin/${name}`)
          .pipe(Effect.map((contents) => ({ path: name, contents }))),
      );
      const notesManifest = (version: string) =>
        JSON.stringify({ id: "notes", name: "Notes", version, engines: { ciel: ">=0.1.0" } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, {});
        // The docs point people at the plugins folder, so a rescan makes sure it exists.
        yield* host.rescan;
        assert.isTrue(yield* fs.exists(`${stateDir}/plugins`));

        const installed = yield* host.installFiles(helloFiles);
        assert.include(installed, { id: hello, status: "active", enabled: true });
        assert.isUndefined(installed.installSource);
        // The same folder dropped again replaces it.
        const replaced = yield* host.installFiles(helloFiles);
        assert.notStrictEqual(replaced.revision, installed.revision);

        // Copied in by hand under any name, a plugin is listed on the next rescan, turned off.
        yield* writeFile(`${stateDir}/plugins/My Notes/ciel-plugin.json`, notesManifest("1.0.0"));
        yield* writeFile(`${stateDir}/plugins/My Notes/skills/notes/SKILL.md`, "Notes.");
        const { plugins } = yield* host.rescan;
        assert.include(stateOf(plugins, "notes"), {
          status: "disabled",
          enabled: false,
          hasSkills: true,
        });
        // A new version copied over one that is off is what Settings lists and what starts.
        yield* writeFile(`${stateDir}/plugins/My Notes/ciel-plugin.json`, notesManifest("1.0.5"));
        assert.include(stateOf((yield* host.rescan).plugins, "notes"), { version: "1.0.5" });

        // A dropped folder replaces a plugin copied in by hand, in the folder it was copied to.
        yield* host.installFiles([
          { path: "ciel-plugin.json", contents: new TextEncoder().encode(notesManifest("1.1.0")) },
        ]);
        assert.include(stateOf(yield* host.list, "notes"), { version: "1.1.0", enabled: false });
        assert.deepStrictEqual((yield* fs.readDirectory(`${stateDir}/plugins`)).toSorted(), [
          "My Notes",
          "hello-plugin",
        ]);
        yield* host.uninstall(PluginId.make("notes"), false);
        assert.isFalse(yield* fs.exists(`${stateDir}/plugins/My Notes`));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("checks plugins installed from git for updates once a day, not at startup", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const id = PluginId.make("git-hello");
      yield* writeFile(
        `${stateDir}/plugins/git-hello/ciel-plugin.json`,
        JSON.stringify({ id, name: "git hello", version: "1.0.0", engines: { ciel: ">=0.1.0" } }),
      );
      yield* writeFile(
        `${stateDir}/plugins.json`,
        JSON.stringify({
          plugins: {
            [id]: {
              enabled: true,
              source: { type: "git", url: "https://example.invalid/git-hello.git" },
              installed: "a".repeat(40),
            },
          },
          updates: { checkedAt: 0 },
        }),
      );
      remoteHead = "b".repeat(40);
      lsRemoteCalls = 0;
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [id]: "active" });
        assert.strictEqual(lsRemoteCalls, 0);

        const found = yield* pluginLists(host).pipe(
          Stream.filter((states) => stateOf(states, id)?.availableUpdate !== undefined),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("24 hours");
        assert.deepStrictEqual(
          stateOf(Option.getOrThrow(yield* Fiber.join(found)), id)?.availableUpdate,
          { version: remoteHead },
        );
        assert.strictEqual(lsRemoteCalls, 1);

        // Updating a disabled plugin keeps it disabled, and it is no longer behind.
        yield* host.setEnabled(id, false);
        const updated = yield* host.update(id);
        assert.include(updated, { enabled: false });
        assert.isUndefined(updated.availableUpdate);
        assert.isUndefined(stateOf(yield* host.checkUpdates, id)?.availableUpdate);
      }).pipe(Effect.provide(layerHost(layerUnusedServices, layerFakeGit)));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("restores a version an interrupted install left in staging", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const previous = `${stateDir}/plugin-staging/crashed/previous`;
      yield* writeFile(
        `${previous}/ciel-plugin.json`,
        JSON.stringify({
          id: "stranded",
          name: "Stranded",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
        }),
      );
      // The swap writes where the old version came from before it moves it aside.
      yield* writeFile(`${stateDir}/plugin-staging/crashed/target`, `${stateDir}/plugins/stranded`);
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { stranded: "disabled" });
        assert.isTrue(yield* fs.exists(`${stateDir}/plugins/stranded/ciel-plugin.json`));
        assert.isFalse(yield* fs.exists(`${stateDir}/plugin-staging/crashed`));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("rolls back a swap the server stopped before the new version started", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const staging = `${stateDir}/plugin-staging/interrupted`;
      const target = `${stateDir}/plugins/swapped`;
      const manifestOf = (version: string) =>
        JSON.stringify({ id: "swapped", name: "Swapped", version, engines: { ciel: ">=0.1.0" } });
      // As the swap leaves it: the new version in place, the old one aside, nothing committed.
      yield* writeFile(`${target}/ciel-plugin.json`, manifestOf("2.0.0"));
      yield* writeFile(`${staging}/previous/ciel-plugin.json`, manifestOf("1.0.0"));
      yield* writeFile(`${staging}/target`, target);
      yield* writeFile(`${staging}/replaced.json`, JSON.stringify({ pluginId: "swapped" }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { swapped: "disabled" });
        assert.strictEqual(stateOf(states, "swapped")?.version, "1.0.0");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("moves nothing to a staging journal's destination outside the plugins folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const staging = `${stateDir}/plugin-staging/forged`;
      const outside = `${stateDir}/elsewhere`;
      yield* writeFile(
        `${staging}/previous/ciel-plugin.json`,
        JSON.stringify({
          id: "forged",
          name: "Forged",
          version: "1.0.0",
          engines: { ciel: ">=0.1.0" },
        }),
      );
      yield* writeFile(`${staging}/target`, outside);
      // Listed after recovery has run.
      yield* writeInstalledPlugin("marker", "module.exports = { activate() {} };");
      yield* Effect.gen(function* () {
        yield* waitForStatuses(yield* PluginHost.PluginHost, { marker: "disabled" });
        assert.isFalse(yield* fs.exists(outside));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("runs a plugin's work at a time of day on its weekdays until it cancels", () =>
    Effect.gen(function* () {
      const reminders = PluginId.make("schedule-plugin");
      yield* writePluginsConfig({
        enabled: { [reminders]: true },
        devPaths: [`${fixturesDir}schedule-plugin`],
      });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [reminders]: "active" });
        const call = (method: string, input?: Schema.Json) =>
          host.invoke({ pluginId: reminders, method, input, scopes: operate });
        assert.include(
          (yield* Effect.flip(call("remindAt", { time: "25:00" }))).message,
          "schedule.at needs a time such as 09:30",
        );

        // An hour from now in the server's time zone, on that day's weekday only.
        const due = DateTime.toParts(
          DateTime.add(yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone), {
            hours: 1,
          }),
        );
        const pad = (value: number) => String(value).padStart(2, "0");
        yield* call("remindAt", {
          time: `${pad(due.hour)}:${pad(due.minute)}`,
          weekdays: [due.weekDay],
        });
        const published = yield* Queue.unbounded<Schema.Json>();
        yield* host.subscribe({ pluginId: reminders, channel: "reminders" }).pipe(
          Stream.runForEach((value) => Queue.offer(published, value)),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("1 hour");
        assert.strictEqual(yield* Queue.take(published), 1);
        yield* TestClock.adjust("7 days");
        assert.strictEqual(yield* Queue.take(published), 2);

        assert.strictEqual(yield* call("stopReminders"), 2);
        yield* TestClock.adjust("7 days");
        assert.strictEqual(yield* call("stopReminders"), 2);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("asks the user for a secret in a thread and hands the plugin the value once", () =>
    Effect.gen(function* () {
      const secrets = PluginId.make("secrets-plugin");
      const threadId = ThreadId.make("thread:plugin-secret");
      const projectId = ProjectId.make("project:plugin-secret");
      yield* writePluginsConfig({
        enabled: { [secrets]: true },
        devPaths: [`${fixturesDir}secrets-plugin`],
      });
      // The thread as orchestration would record it: one running turn and the card on it.
      let runStatus = "running";
      let card: { readonly id: TurnItemId; readonly secretStatus: string } | undefined;
      const asked = yield* Deferred.make<TurnItemId>();
      const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () =>
          Effect.sync(
            () =>
              ({
                thread: { projectId },
                runs: [
                  { id: "run:secret", ordinal: 1, status: runStatus, rootNodeId: "node:root" },
                ],
                turnItems:
                  card === undefined
                    ? []
                    : [
                        {
                          ...card,
                          runId: "run:secret",
                          nodeId: "node:root",
                          type: "secret_request",
                        },
                      ],
              }) as never,
          ),
        dispatch: (command) =>
          Effect.gen(function* () {
            if (command.type === "secret_request.record" && card?.secretStatus !== "saved") {
              card = { id: command.turnItemId, secretStatus: command.secretStatus };
              if (command.secretStatus === "pending") yield* Deferred.succeed(asked, card.id);
            }
            return { sequence: 1, storedEvents: [] } as never;
          }),
      });
      const secretRequests = yield* Effect.service(SecretRequests.SecretRequests).pipe(
        Effect.provide(
          SecretRequests.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                threads,
                ServerSecretStore.layer,
                Layer.succeed(SecretResolver.SecretResolver, {
                  label: (provider) => Effect.succeed(provider),
                  read: () => Effect.succeed([]),
                  invalidate: () => Effect.void,
                }),
              ).pipe(Layer.provideMerge(NodePlatformCrypto.layer)),
            ),
          ),
        ),
      );
      const services = Layer.mergeAll(
        layerUnusedServices,
        threads,
        Layer.succeed(SecretRequests.SecretRequests, secretRequests),
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [secrets]: "active" });
        const ask = host.invoke({
          pluginId: secrets,
          method: "askToken",
          input: { threadId },
          scopes: operate,
        });
        const asking = yield* ask.pipe(Effect.forkChild({ startImmediately: true }));
        // The user answers on the card, as a client does.
        const turnItemId = yield* Deferred.await(asked);
        yield* secretRequests.answer({
          threadId,
          turnItemId,
          answer: { type: "save", secret: "tok_staging" },
        });
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(yield* Fiber.join(asking), { saved: "tok_staging" });
        assert.isTrue(Option.isNone(yield* secretRequests.savedRef({ threadId, turnItemId })));

        runStatus = "completed";
        assert.include((yield* Effect.flip(ask)).message, "has no turn in progress");
      }).pipe(Effect.provide(layerHost(services)));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("sends a client that connects during startup one empty list, not two", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      // Holds startup inside its lock, before it lists the plugins folder.
      const layerHeldStartup = layerFileSystemWith((fs) => ({
        remove: (target, options) =>
          target.endsWith("plugin-agents")
            ? Deferred.succeed(reached, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(fs.remove(target, options)),
              )
            : fs.remove(target, options),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* Deferred.await(reached);
        const lists = yield* pluginLists(host).pipe(
          Stream.map((states) => states.map((state) => state.id)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);
        // Waits for startup's lock, so startup has published whatever it does by then.
        yield* host.rescan;
        yield* writeFile(
          `${stateDir}/plugins/late/ciel-plugin.json`,
          JSON.stringify({
            id: "late",
            name: "Late",
            version: "0.1.0",
            engines: { ciel: ">=0.1.0" },
          }),
        );
        yield* host.rescan;
        assert.deepStrictEqual(yield* Fiber.join(lists), [[], ["late"]]);
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldStartup))));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("does not start a plugin that stopped the server until it is turned on again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const rootDir = yield* writeInstalledPlugin(
        "crashing",
        `require("node:fs").writeFileSync(__dirname + "/loaded", "");
module.exports = { activate() {} };`,
      );
      yield* writeInstalledPlugin("bystander", "module.exports = { activate() {} };");
      const enabled = { crashing: true, bystander: true };
      yield* writePluginsConfig({ enabled });
      const id = PluginId.make("crashing");
      const thrown = new Error("thrown in a timer");
      thrown.stack = `Error: thrown in a timer\n    at ${NodePath.join(yield* fs.realPath(rootDir), "server.cjs")}:1:1`;
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        // Waits for both starts to end, so clearing their marks can't overwrite the crash below.
        yield* host.setEnabled(id, true);
        yield* host.setEnabled(PluginId.make("bystander"), true);
        // The guard knows the cause, so a plugin starting at that moment isn't blamed.
        yield* writeStartingMarks("crashing", "bystander");
        // As Node reports an uncaught exception, just before it exits.
        process.emit("uncaughtExceptionMonitor", thrown);
      }).pipe(Effect.provide(layerHost()));
      yield* fs.remove(`${rootDir}/loaded`);

      // The next start lists it as failed and leaves its code unloaded.
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { crashing: "failed" });
        assert.isUndefined(stateOf(states, "bystander")?.failure);
        // Its switch shows it off, so turning it on is how the user retries it.
        assert.deepInclude(stateOf(states, id), {
          enabled: false,
          failure: { stage: "crash", message: "thrown in a timer" },
        });
        assert.isFalse(yield* fs.exists(`${rootDir}/loaded`));
        assert.include(yield* host.setEnabled(id, true), { status: "active" });
      }).pipe(Effect.provide(layerHost()));
      // Turned on again, it starts with the server again.
      yield* Effect.gen(function* () {
        yield* waitForStatuses(yield* PluginHost.PluginHost, { crashing: "active" });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("marks a plugin while it starts, and turns off one still marked", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const startingDir = `${stateDir}/plugin-starting`;
      yield* writeInstalledPlugin(
        "marked",
        `const seen = require("node:fs").readdirSync(${JSON.stringify(startingDir)});
module.exports = { activate(api) { api.rpc.register("seen", () => seen, { access: "read" }); } };`,
      );
      yield* writeInstalledPlugin("exited", "module.exports = { activate() {} };");
      yield* writePluginsConfig({ enabled: { marked: true, exited: true } });
      // As a start that process.exit or an out-of-memory kill ended leaves it.
      yield* writeStartingMarks("exited");
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const marked = PluginId.make("marked");
        const states = yield* waitForStatuses(host, { marked: "active", exited: "failed" });
        assert.deepInclude(stateOf(states, "exited"), {
          enabled: false,
          failure: {
            stage: "crash",
            message:
              "Ciel stopped while this plugin was starting, such as from process.exit, running out of memory or a loop that never ended.",
          },
        });
        assert.deepStrictEqual(
          yield* host.invoke({
            pluginId: marked,
            method: "seen",
            input: undefined,
            scopes: operate,
          }),
          ["marked"],
        );
        // Waits for its start to end.
        yield* host.setEnabled(marked, true);
        assert.deepStrictEqual(yield* fs.readDirectory(startingDir), []);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("runs no plugin code with --no-plugins and lists the plugins it skipped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const rootDir = yield* writeInstalledPlugin(
        "skipped",
        `require("node:fs").writeFileSync(__dirname + "/loaded", "");
module.exports = { activate() {} };`,
      );
      yield* writeFile(`${rootDir}/themes/dusk.json`, "{}");
      yield* writePluginsConfig({ enabled: { skipped: true } });
      publishedThemeDirectories.length = 0;
      const layerNoPlugins = Layer.effect(
        ServerConfig.ServerConfig,
        ServerConfig.ServerConfig.use((config) => Effect.succeed({ ...config, noPlugins: true })),
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("skipped");
        const skipped = {
          stage: "skipped",
          message:
            "Ciel started with --no-plugins, so no plugin runs until it restarts without it.",
        } as const;
        const states = yield* waitForStatuses(host, { skipped: "disabled" });
        assert.deepInclude(stateOf(states, id), { enabled: true, failure: skipped });
        assert.deepInclude(yield* host.reload(id), { status: "disabled", failure: skipped });
        // Turning it off still works, so the plugin that stopped the server can stay off.
        assert.include(yield* host.setEnabled(id, false), { enabled: false, status: "disabled" });
        assert.isFalse(yield* fs.exists(`${rootDir}/loaded`));
        // A plugin's themes are part of what it runs, so none is published.
        assert.isTrue(publishedThemeDirectories.every((directories) => directories.length === 0));
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerNoPlugins))));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("puts the working version back when an update fails to start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-update-" });
      const id = PluginId.make("updated");
      const release = (version: string, server: string) =>
        Effect.gen(function* () {
          yield* writeFile(
            `${source}/ciel-plugin.json`,
            JSON.stringify({
              id,
              name: "Updated",
              version,
              engines: { ciel: ">=0.1.0" },
              server: "./server.cjs",
            }),
          );
          yield* writeFile(`${source}/server.cjs`, server);
        });
      yield* release("1.0.0", "module.exports = { activate() {} };");
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        assert.include(yield* host.install({ type: "path", path: source }), {
          status: "active",
          version: "1.0.0",
        });
        yield* release("2.0.0", 'module.exports = { activate() { throw new Error("broken"); } };');
        const failed = yield* host.update(id).pipe(Effect.flip);
        assert.include(failed.message, "failed to start, so 1.0.0 is back");
        assert.include(yield* host.reload(id), { status: "active", version: "1.0.0" });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("puts the working version back before a removal asked meanwhile runs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-race-" });
      const id = PluginId.make("raced");
      const reached = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostRaceReached", reached.resolve);
      Reflect.set(globalThis, "__cielPluginHostRaceGate", gate.promise);
      const release = (version: string, server: string) =>
        Effect.gen(function* () {
          yield* writeFile(
            `${source}/ciel-plugin.json`,
            JSON.stringify({
              id,
              name: "Raced",
              version,
              engines: { ciel: ">=0.1.0" },
              server: "./server.cjs",
            }),
          );
          yield* writeFile(`${source}/server.cjs`, server);
        });
      yield* release("1.0.0", "module.exports = { activate() {} };");
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* host.install({ type: "path", path: source });
        yield* release(
          "2.0.0",
          `module.exports = { async activate() {
  globalThis.__cielPluginHostRaceReached();
  await globalThis.__cielPluginHostRaceGate;
  throw new Error("broken");
} };`,
        );
        const updating = yield* host
          .update(id)
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        const removing = yield* host
          .uninstall(id, false)
          .pipe(Effect.forkChild({ startImmediately: true }));
        gate.resolve();
        assert.include((yield* Fiber.join(updating)).message, "so 1.0.0 is back");
        yield* Fiber.join(removing);
        assert.isUndefined(stateOf(yield* host.list, id));
        // Nothing is left for the next start to put back.
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost()));
      Reflect.deleteProperty(globalThis, "__cielPluginHostRaceReached");
      Reflect.deleteProperty(globalThis, "__cielPluginHostRaceGate");
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("keeps a rollback to finish at the next start until plugins.json is back too", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-rollback-" });
      const id = PluginId.make("rolled");
      const manifest = (version: string, server?: string) =>
        JSON.stringify({ id, name: "Rolled", version, engines: { ciel: ">=0.1.0" }, server });
      yield* writeFile(`${stateDir}/plugins/rolled/ciel-plugin.json`, manifest("1.0.0"));
      // What an update check found, which a failed update leaves in place.
      yield* writeFile(
        `${stateDir}/plugins.json`,
        JSON.stringify({
          plugins: {
            [id]: {
              enabled: true,
              source: { type: "path", path: source },
              availableUpdate: "2.0.0",
            },
          },
        }),
      );
      yield* writeFile(`${source}/ciel-plugin.json`, manifest("2.0.0", "./server.cjs"));
      yield* writeFile(
        `${source}/server.cjs`,
        'module.exports = { activate() { throw new Error("broken"); } };',
      );
      // plugins.json can't be saved once the rollback has moved the working version back.
      let configLocked = false;
      const layerLockedConfig = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          configLocked && to.endsWith("plugins.json")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  description: "plugins.json is locked.",
                }),
              )
            : real.rename(from, to).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (from.endsWith("previous")) configLocked = true;
                  }),
                ),
              ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [id]: "active" });
        const failed = yield* host.update(id).pipe(Effect.flip);
        assert.include(failed.message, "Restart Ciel to finish");
        assert.include(stateOf(yield* host.list, id), { version: "1.0.0", status: "active" });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerLockedConfig))));
      yield* Effect.gen(function* () {
        const states = yield* waitForStatuses(yield* PluginHost.PluginHost, { [id]: "active" });
        assert.deepInclude(stateOf(states, id), {
          version: "1.0.0",
          availableUpdate: { version: "2.0.0" },
        });
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect(
    "refuses an update that downloaded while the plugin was removed and installed again",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-reinstall-" });
        const id = PluginId.make("reinstalled");
        const release = (version: string) =>
          writeFile(
            `${source}/ciel-plugin.json`,
            JSON.stringify({ id, name: "Reinstalled", version, engines: { ciel: ">=0.1.0" } }),
          );
        yield* release("1.0.0");
        // The update's copy of the source waits until the reinstall is done.
        const copying = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        let copies = 0;
        const layerHeldCopy = layerFileSystemWith((real) => ({
          copy: (from, to, options) => {
            copies += 1;
            return (
              copies === 2
                ? Deferred.succeed(copying, undefined).pipe(Effect.andThen(Deferred.await(resume)))
                : Effect.void
            ).pipe(Effect.andThen(real.copy(from, to, options)));
          },
        }));
        yield* Effect.gen(function* () {
          const host = yield* PluginHost.PluginHost;
          yield* host.install({ type: "path", path: source });
          const updating = yield* host
            .update(id)
            .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(copying);
          yield* host.uninstall(id, false);
          yield* release("2.0.0");
          yield* host.install({ type: "path", path: source });
          yield* Deferred.succeed(resume, undefined);
          assert.include((yield* Fiber.join(updating)).message, "removed or replaced");
          assert.include(yield* host.reload(id), { version: "2.0.0" });
        }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldCopy))));
      }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("offers a plugin's web files, tools and hooks only once activate succeeded", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const gate = Promise.withResolvers<void>();
      const reached = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostLoadingGate", gate.promise);
      Reflect.set(globalThis, "__cielPluginHostLoadingReached", reached.resolve);
      const rootDir = `${stateDir}/plugins/loading`;
      yield* writeFile(
        `${rootDir}/ciel-plugin.json`,
        JSON.stringify({
          id: "loading",
          name: "Loading",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          server: "./server.cjs",
          web: "./web.js",
        }),
      );
      yield* writeFile(`${rootDir}/web.js`, "export default {};");
      yield* writeFile(
        `${rootDir}/server.cjs`,
        `module.exports = { activate(api) {
  api.mcp.registerTool({ name: "look", description: "Looks.", inputSchema: { type: "object" }, access: "read" }, () => null);
  api.turns.beforeDispatch(() => undefined);
  globalThis.__cielPluginHostLoadingReached();
  return globalThis.__cielPluginHostLoadingGate;
} };`,
      );
      yield* writePluginsConfig({ enabled: { loading: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const routes = yield* PluginHttpRoutes.PluginHttpRoutes;
        const tools = yield* PluginMcpTools.PluginMcpTools;
        const hooks = yield* PluginHooks.PluginHooks;
        const pluginId = PluginId.make("loading");
        const request = { method: "GET", path: "/web.js", query: {}, headers: {}, body: "" };
        // activate has registered everything and waits on the gate.
        yield* Effect.promise(() => reached.promise);
        const served = yield* routes.handle({ pluginId, request }).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(served) || served.value.status === 404);
        assert.isFalse(tools.isOffered("plg_loading_look"));
        assert.isFalse(hooks.handlesMessages());

        gate.resolve();
        yield* waitForStatuses(host, { loading: "active" });
        assert.strictEqual((yield* routes.handle({ pluginId, request })).status, 200);
        assert.isTrue(tools.isOffered("plg_loading_look"));
        assert.isTrue(hooks.handlesMessages());
      }).pipe(
        Effect.provide(layerHost()),
        Effect.ensuring(
          Effect.sync(() => {
            Reflect.deleteProperty(globalThis, "__cielPluginHostLoadingGate");
            Reflect.deleteProperty(globalThis, "__cielPluginHostLoadingReached");
          }),
        ),
      );
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("unlinks by the copy in use when the removal gets its turn, not when it asked", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const manifest = JSON.stringify({
        id: "shadow",
        name: "shadow",
        version: "0.1.0",
        engines: { ciel: ">=0.1.0" },
      });
      const linked = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-linked-" });
      yield* writeFile(`${linked}/ciel-plugin.json`, manifest);
      yield* writePluginsConfig({ enabled: { shadow: true }, devPaths: [linked] });
      // A rescan holds the lifecycle lock while it reads the copy put in the plugins folder.
      let holdReads = false;
      const reading = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const installed = `${stateDir}/plugins/shadow`;
      const layerHeldRead = layerFileSystemWith((real) => ({
        readFileString: (file, encoding) =>
          holdReads && file.endsWith(pathEnd("plugins", "shadow", "ciel-plugin.json"))
            ? Deferred.succeed(reading, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(real.readFileString(file, encoding)),
              )
            : real.readFileString(file, encoding),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { shadow: "active" });
        // A copy put in the plugins folder by hand wins over the link at the next rescan.
        yield* writeFile(`${installed}/ciel-plugin.json`, manifest);
        holdReads = true;
        const rescanning = yield* host.rescan.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(reading);
        // Asked while the link is still the copy in use; its turn comes after the rescan.
        const unlinking = yield* host
          .uninstall(PluginId.make("shadow"), false, linked)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(rescanning);
        yield* Fiber.join(unlinking);
        // Only the link went; the copy in use stays, folder and all.
        assert.isTrue(yield* fs.exists(`${installed}/ciel-plugin.json`));
        assert.deepStrictEqual(
          (yield* host.list).filter((state) => state.id === "shadow").map((state) => state.source),
          ["installed"],
        );
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldRead))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("refuses a server entry that a link leads outside the plugin folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-outside-" });
      yield* writeFile(
        `${outside}/server.cjs`,
        `require("node:fs").writeFileSync(${JSON.stringify(`${outside}/loaded`)}, "");
module.exports = { activate() {} };`,
      );
      const { stateDir } = yield* ServerConfig.ServerConfig;
      // The entry's folder links out, with a junction where Windows refuses a symlink.
      yield* writeFile(
        `${stateDir}/plugins/linked-folder/ciel-plugin.json`,
        JSON.stringify({
          id: "linked-folder",
          name: "linked-folder",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          server: "./lib/server.cjs",
        }),
      );
      yield* linkFolder(outside, `${stateDir}/plugins/linked-folder/lib`);
      // The entry itself links out.
      const rootDir = yield* writeInstalledPlugin("linked-file", "");
      yield* fs.remove(`${rootDir}/server.cjs`);
      const linkedFile = yield* symlinkFile(`${outside}/server.cjs`, `${rootDir}/server.cjs`);
      const escaping = linkedFile ? ["linked-folder", "linked-file"] : ["linked-folder"];
      yield* writePluginsConfig({ enabled: Object.fromEntries(escaping.map((id) => [id, true])) });
      yield* Effect.gen(function* () {
        const states = yield* waitForStatuses(
          yield* PluginHost.PluginHost,
          Object.fromEntries(escaping.map((id) => [id, "failed" as const])),
        );
        for (const id of escaping) {
          assert.include(stateOf(states, id)?.failure?.message, "outside the plugin folder");
        }
        assert.isFalse(yield* fs.exists(`${outside}/loaded`));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("refuses a version this server cannot run before it replaces the installed one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-newer-" });
      const manifest = (fields: object) =>
        JSON.stringify({
          id: "kept-version",
          name: "Kept",
          version: "0.2.0",
          engines: { ciel: ">=0.1.0" },
          server: "./server.cjs",
          ...fields,
        });
      yield* writeFile(`${folder}/server.cjs`, "module.exports = { activate() {} };");
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* writeFile(`${folder}/ciel-plugin.json`, manifest({ version: "0.1.0" }));
        yield* host.install({ type: "path", path: folder });

        yield* writeFile(
          `${folder}/ciel-plugin.json`,
          manifest({ engines: { ciel: ">=999.0.0" } }),
        );
        // Refused as it is, not swapped in, failed and rolled back.
        const newer = yield* host.install({ type: "path", path: folder }).pipe(Effect.flip);
        assert.include(newer.message, "Kept 0.2.0 needs Ciel >=999.0.0");

        yield* writeFile(
          `${folder}/ciel-plugin.json`,
          manifest({
            settingsSchema: { type: "object", properties: { a: { $ref: "#/$defs/no" } } },
          }),
        );
        const unreadable = yield* host.install({ type: "path", path: folder }).pipe(Effect.flip);
        assert.include(unreadable.message, "has a settingsSchema Ciel cannot validate");

        // The installed version never stopped.
        assert.strictEqual(stateOf(yield* host.list, "kept-version")?.version, "0.1.0");
        assert.strictEqual(stateOf(yield* host.list, "kept-version")?.status, "active");
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("refuses a new link once discovery would read no more folders", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-link-" });
      yield* writeFile(
        `${folder}/ciel-plugin.json`,
        JSON.stringify({
          id: "one-more",
          name: "One more",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          web: "./web.js",
        }),
      );
      yield* writeFile(`${folder}/web.js`, "export default {};");
      // Folders discovery reads, up to its limit of 64.
      for (let index = 0; index < 64; index += 1) {
        yield* fs.makeDirectory(`${stateDir}/plugins/empty-${index}`, { recursive: true });
      }
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const refused = yield* host
          .install({ type: "path", path: folder, link: true })
          .pipe(Effect.flip);
        assert.include(refused.message, "reads at most 64 plugin folders");
        const saved = yield* fs
          .readFileString(`${stateDir}/plugins.json`)
          .pipe(Effect.orElseSucceed(() => "{}"));
        assert.isUndefined(JSON.parse(saved).devPaths);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("fails a plugin whose web or server entry is a folder", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* writeFile(
        `${stateDir}/plugins/web-folder/ciel-plugin.json`,
        JSON.stringify({
          id: "web-folder",
          name: "web-folder",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          web: "./web.js",
        }),
      );
      yield* writeFile(`${stateDir}/plugins/web-folder/web.js/index.js`, "export default {};");
      // Node would load the folder's index.js, which a plain file check never looked at.
      const rootDir = yield* writeInstalledPlugin("server-folder", "");
      yield* fs.remove(`${rootDir}/server.cjs`);
      yield* writeFile(
        `${rootDir}/server.cjs/index.js`,
        `require("node:fs").writeFileSync(${JSON.stringify(`${rootDir}/loaded`)}, "");
module.exports = { activate() {} };`,
      );
      yield* writePluginsConfig({ enabled: { "web-folder": true, "server-folder": true } });
      yield* Effect.gen(function* () {
        const states = yield* waitForStatuses(yield* PluginHost.PluginHost, {
          "web-folder": "failed",
          "server-folder": "failed",
        });
        assert.include(stateOf(states, "web-folder")?.failure?.message, "not a file");
        assert.include(stateOf(states, "server-folder")?.failure?.message, "not a file");
        assert.isFalse(yield* fs.exists(`${rootDir}/loaded`));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("fails a web plugin whose web entry is missing, and serves SVGs sandboxed", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const webManifest = (id: string) =>
        JSON.stringify({
          id,
          name: id,
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          web: "./web.js",
        });
      yield* writeFile(`${stateDir}/plugins/unbuilt/ciel-plugin.json`, webManifest("unbuilt"));
      yield* writeFile(`${stateDir}/plugins/drawing/ciel-plugin.json`, webManifest("drawing"));
      yield* writeFile(`${stateDir}/plugins/drawing/web.js`, "export default {};");
      yield* writeFile(
        `${stateDir}/plugins/drawing/assets/icon.svg`,
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      );
      yield* writePluginsConfig({ enabled: { unbuilt: true, drawing: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const routes = yield* PluginHttpRoutes.PluginHttpRoutes;
        const states = yield* waitForStatuses(host, { unbuilt: "failed", drawing: "active" });
        assert.include(stateOf(states, "unbuilt")?.failure, { stage: "load" });
        const icon = yield* routes.handle({
          pluginId: PluginId.make("drawing"),
          request: { method: "GET", path: "/assets/icon.svg", query: {}, headers: {}, body: "" },
        });
        assert.include(icon.headers["content-security-policy"], "sandbox");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("fails a plugin method that never answers once its deadline passes", () =>
    Effect.gen(function* () {
      yield* writeInstalledPlugin(
        "silent",
        `module.exports = { activate(api) { api.rpc.register("wait", () => new Promise(() => {}), { access: "read" }); } };`,
      );
      yield* writePluginsConfig({ enabled: { silent: true } });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { silent: "active" });
        const waiting = yield* host
          .invoke({
            pluginId: PluginId.make("silent"),
            method: "wait",
            input: undefined,
            scopes: operate,
          })
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust("31 seconds");
        assert.include((yield* Fiber.join(waiting)).message, "did not answer within 30 seconds");
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect(
    "keeps a plugin listed when deleting its data fails, so removing it again finishes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootDir = yield* writeInstalledPlugin("kept", "module.exports = { activate() {} };");
        yield* writePluginsConfig({ enabled: { kept: true } });
        let failNext = true;
        // The first removal of the plugin's settings folder fails, as on a locked file.
        const layerFlakyRemove = layerFileSystemWith((real) => ({
          remove: (target, options) =>
            failNext && target.includes("plugin-data")
              ? Effect.sync(() => {
                  failNext = false;
                }).pipe(Effect.andThen(real.remove("/nonexistent/plugin-data/held")))
              : real.remove(target, options),
        }));
        yield* Effect.gen(function* () {
          const host = yield* PluginHost.PluginHost;
          const id = PluginId.make("kept");
          yield* waitForStatuses(host, { kept: "active" });
          yield* host.uninstall(id, true).pipe(Effect.flip);
          // Still there and running, so nothing it left is out of reach.
          assert.include(yield* host.reload(id), { status: "active" });
          assert.isTrue(yield* fs.exists(rootDir));
          yield* host.uninstall(id, true);
          assert.isFalse(yield* fs.exists(rootDir));
        }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerFlakyRemove))));
      }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("refuses a settings save that waited on an uninstall removing the data", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* writeFile(
        `${stateDir}/plugins/settled/ciel-plugin.json`,
        JSON.stringify({
          id: "settled",
          name: "Settled",
          version: "0.1.0",
          engines: { ciel: ">=0.1.0" },
          settingsSchema: { type: "object", properties: { mode: { type: "string" } } },
        }),
      );
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      // Holds the uninstall after it deleted the settings, while the plugin is still listed.
      const layerHeldRemove = layerFileSystemWith((real) => ({
        remove: (target, options) =>
          (target.endsWith(pathEnd("plugins", "settled"))
            ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void
          ).pipe(Effect.andThen(real.remove(target, options))),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("settled");
        yield* waitForStatuses(host, { settled: "disabled" });
        const uninstalling = yield* host
          .uninstall(id, true)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(reached);
        const saving = yield* host
          .updateSettings(id, { mode: "b" })
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(uninstalling);
        assert.strictEqual((yield* Fiber.join(saving))._tag, "PluginNotFoundError");
        assert.isFalse(yield* fs.exists(`${stateDir}/plugin-data/settled`));
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldRemove))));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("turns off a plugin that is still starting without waiting for its start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-hang-" });
      let reached = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostHangReached", () => reached.resolve());
      const hanging = `module.exports = { activate() {
  globalThis.__cielPluginHostHangReached();
  return new Promise(() => {});
} };`;
      yield* writeInstalledPlugin("hangs", hanging);
      const updated = PluginId.make("hang-update");
      const release = (version: string, server: string) =>
        Effect.gen(function* () {
          yield* writeFile(
            `${source}/ciel-plugin.json`,
            JSON.stringify({
              id: updated,
              name: "Hang update",
              version,
              engines: { ciel: ">=0.1.0" },
              server: "./server.cjs",
            }),
          );
          yield* writeFile(`${source}/server.cjs`, server);
        });
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const hangs = PluginId.make("hangs");
        const enabling = yield* host
          .setEnabled(hangs, true)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        assert.include(yield* host.setEnabled(hangs, false), { status: "disabled" });
        yield* Fiber.join(enabling);

        // An update's start, which holds the plugin's lock until it ends, ends early too.
        yield* release("1.0.0", "module.exports = { activate() {} };");
        yield* host.install({ type: "path", path: source });
        reached = Promise.withResolvers<void>();
        yield* release("2.0.0", hanging);
        const updating = yield* host
          .update(updated)
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        const published = yield* collectStates(host, updated, (state) => !state.enabled);
        assert.include(yield* host.setEnabled(updated, false), {
          status: "disabled",
          version: "1.0.0",
        });
        assert.include(
          (yield* Fiber.join(updating)).message,
          "was stopped before it started, so 1.0.0 is back",
        );
        // The version put back waits for the Disable instead of starting first.
        assert.isFalse(
          (yield* Fiber.join(published)).some(
            (state) => state?.version === "1.0.0" && state.status !== "disabled",
          ),
        );
      }).pipe(Effect.provide(layerHost()));
      Reflect.deleteProperty(globalThis, "__cielPluginHostHangReached");
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("finishes a rollback left unfinished before swapping the plugin again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-leftover-" });
      const id = PluginId.make("leftover");
      const release = (version: string, server?: string) =>
        writeFile(
          `${source}/ciel-plugin.json`,
          JSON.stringify({ id, name: "Leftover", version, engines: { ciel: ">=0.1.0" }, server }),
        );
      // The rollback's first move of the old version back fails, so its journal stays.
      let failRestores = 0;
      const layerFailedRestore = layerFileSystemWith((real) => ({
        rename: (from, to) => {
          if (from.endsWith("previous") && failRestores > 0) {
            failRestores -= 1;
            return Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                description: "The folder is in use.",
              }),
            );
          }
          return real.rename(from, to);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* release("1.0.0");
        yield* host.install({ type: "path", path: source });
        yield* writeFile(
          `${source}/server.cjs`,
          'module.exports = { activate() { throw new Error("broken"); } };',
        );
        yield* release("2.0.0", "./server.cjs");
        failRestores = 1;
        assert.include((yield* host.update(id).pipe(Effect.flip)).message, "Restart Ciel");
        yield* release("3.0.0");
        const published = yield* collectStates(
          host,
          id,
          (state) => state.version === "3.0.0" && state.status === "active",
        );
        assert.include(yield* host.install({ type: "path", path: source }), {
          version: "3.0.0",
        });
        // The version put back is swapped out again without starting first.
        assert.isFalse(
          (yield* Fiber.join(published)).some(
            (state) => state?.version === "1.0.0" && state.status !== "disabled",
          ),
        );
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerFailedRestore))));
      // The next start has nothing left to put back over it.
      yield* Effect.gen(function* () {
        const states = yield* waitForStatuses(yield* PluginHost.PluginHost, { [id]: "active" });
        assert.strictEqual(stateOf(states, id)?.version, "3.0.0");
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("keeps the restored version on when its new version ended the server", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const staging = `${stateDir}/plugin-staging/exited`;
      const target = `${stateDir}/plugins/restored`;
      const manifestOf = (version: string) =>
        JSON.stringify({ id: "restored", name: "Restored", version, engines: { ciel: ">=0.1.0" } });
      // The new version's activate ended the server mid-swap, so its start mark is still there.
      yield* writeFile(`${target}/ciel-plugin.json`, manifestOf("2.0.0"));
      yield* writeFile(`${staging}/previous/ciel-plugin.json`, manifestOf("1.0.0"));
      yield* writeFile(`${staging}/target`, target);
      yield* writeFile(
        `${staging}/replaced.json`,
        JSON.stringify({ pluginId: "restored", record: { enabled: true } }),
      );
      yield* writeStartingMarks("restored");
      yield* Effect.gen(function* () {
        const states = yield* waitForStatuses(yield* PluginHost.PluginHost, {
          restored: "active",
        });
        assert.deepInclude(stateOf(states, "restored"), { version: "1.0.0", enabled: true });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("puts the old version back when the new one cannot be restarted after the swap", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-restart-" });
      const id = PluginId.make("unrestarted");
      const release = (version: string) =>
        writeFile(
          `${source}/ciel-plugin.json`,
          JSON.stringify({ id, name: "Unrestarted", version, engines: { ciel: ">=0.1.0" } }),
        );
      // After the update's new version moves in, the swap reads plugins.json once and the
      // restart next.
      let updating = false;
      let readsUntilFailure = 0;
      const layerUnreadableConfig = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          real.rename(from, to).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (updating && from.endsWith(pathEnd("plugin"))) readsUntilFailure = 2;
              }),
            ),
          ),
        readFileString: (file, encoding) => {
          if (file.endsWith("plugins.json") && readsUntilFailure > 0) {
            readsUntilFailure -= 1;
            if (readsUntilFailure === 0) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readFileString",
                  description: "plugins.json is locked.",
                }),
              );
            }
          }
          return real.readFileString(file, encoding);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* release("1.0.0");
        yield* host.install({ type: "path", path: source });
        yield* release("2.0.0");
        updating = true;
        assert.include((yield* host.update(id).pipe(Effect.flip)).message, "so 1.0.0 is back");
        assert.include(yield* host.reload(id), { version: "1.0.0" });
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerUnreadableConfig))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("leaves a plugin being installed to the install when a rescan runs meanwhile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-rescan-" });
      const id = PluginId.make("rescanned");
      let activations = 0;
      Reflect.set(globalThis, "__cielPluginHostActivated", () => {
        activations += 1;
      });
      yield* writeFile(
        `${source}/ciel-plugin.json`,
        JSON.stringify({
          id,
          name: "Rescanned",
          version: "1.0.0",
          engines: { ciel: ">=0.1.0" },
          server: "./server.cjs",
        }),
      );
      yield* writeFile(
        `${source}/server.cjs`,
        "module.exports = { activate() { globalThis.__cielPluginHostActivated(); } };",
      );
      // Holds the swap's plugins.json write, after the new folder moved in, until a rescan waits
      // for its turn, which then comes before the install's restart.
      const swapped = yield* Deferred.make<void>();
      const rescanStarted = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let hold = false;
      let rescanning = false;
      const layerHeldSwap = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          (hold && to.endsWith("plugins.json")
            ? Deferred.succeed(swapped, undefined).pipe(Effect.andThen(Deferred.await(resume)))
            : Effect.void
          ).pipe(
            Effect.andThen(real.rename(from, to)),
            Effect.tap(() =>
              Effect.sync(() => {
                hold = to.endsWith(pathEnd("plugins", id));
              }),
            ),
          ),
        makeDirectory: (target, options) =>
          real
            .makeDirectory(target, options)
            .pipe(
              Effect.tap(() =>
                rescanning ? Deferred.succeed(rescanStarted, undefined) : Effect.void,
              ),
            ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const installing = yield* host
          .install({ type: "path", path: source })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(swapped);
        rescanning = true;
        const rescan = yield* host.rescan.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(rescanStarted);
        // Lets the rescan's fiber reach the lifecycle lock.
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        yield* Deferred.succeed(resume, undefined);
        assert.include(yield* Fiber.join(installing), { status: "active" });
        assert.isUndefined(stateOf((yield* Fiber.join(rescan)).plugins, id));
        assert.strictEqual(activations, 1);
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldSwap))));
      Reflect.deleteProperty(globalThis, "__cielPluginHostActivated");
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("lets an update start when another install of the plugin is refused meanwhile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-first-" });
      const other = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-second-" });
      const id = PluginId.make("first-wins");
      const reached = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostFirstReached", reached.resolve);
      Reflect.set(globalThis, "__cielPluginHostFirstGate", gate.promise);
      // The second install reads its downloaded manifest last before it waits for the plugin.
      const staged = yield* Deferred.make<void>();
      let watching = false;
      const layerWatchedStaging = layerFileSystemWith((real) => ({
        readFileString: (file, encoding) =>
          real
            .readFileString(file, encoding)
            .pipe(
              Effect.tap(() =>
                watching && file.endsWith(pathEnd("plugin", "ciel-plugin.json"))
                  ? Deferred.succeed(staged, undefined)
                  : Effect.void,
              ),
            ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* writeRelease(source, id, "1.0.0", "module.exports = { activate() {} };");
        yield* host.install({ type: "path", path: source });
        yield* writeRelease(
          source,
          id,
          "2.0.0",
          `module.exports = { async activate() {
  globalThis.__cielPluginHostFirstReached();
  await globalThis.__cielPluginHostFirstGate;
} };`,
        );
        yield* writeRelease(other, id, "3.0.0");
        const updating = yield* host.update(id).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        watching = true;
        const replacing = yield* host
          .install({ type: "path", path: other })
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(staged);
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        gate.resolve();
        assert.include(yield* Fiber.join(updating), { status: "active", version: "2.0.0" });
        assert.include(
          (yield* Fiber.join(replacing)).message,
          "already installed from somewhere else",
        );
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerWatchedStaging))));
      Reflect.deleteProperty(globalThis, "__cielPluginHostFirstReached");
      Reflect.deleteProperty(globalThis, "__cielPluginHostFirstGate");
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("ends an update's start for a Disable asked while the update swapped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-swap-stop-" });
      const id = PluginId.make("swap-stopped");
      // Holds the update's plugins.json write, after its new version moved in.
      const swapped = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let armed = false;
      let hold = false;
      const layerHeldSwap = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          (hold && to.endsWith("plugins.json")
            ? Deferred.succeed(swapped, undefined).pipe(Effect.andThen(Deferred.await(resume)))
            : Effect.void
          ).pipe(
            Effect.andThen(real.rename(from, to)),
            Effect.tap(() =>
              Effect.sync(() => {
                hold = armed && to.endsWith(pathEnd("plugins", id));
              }),
            ),
          ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* writeRelease(source, id, "1.0.0", "module.exports = { activate() {} };");
        yield* host.install({ type: "path", path: source });
        yield* writeRelease(
          source,
          id,
          "2.0.0",
          "module.exports = { activate() { return new Promise(() => {}); } };",
        );
        armed = true;
        const updating = yield* host
          .update(id)
          .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(swapped);
        const disabling = yield* host
          .setEnabled(id, false)
          .pipe(Effect.forkChild({ startImmediately: true }));
        // Lets the Disable ask and wait for the plugin's lock.
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        yield* Deferred.succeed(resume, undefined);
        assert.include(
          (yield* Fiber.join(updating)).message,
          "was stopped before it started, so 1.0.0 is back",
        );
        assert.include(yield* Fiber.join(disabling), { status: "disabled", version: "1.0.0" });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldSwap))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("commits a disabled plugin's update when a Reload waits meanwhile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-swap-off-" });
      const id = PluginId.make("swap-off");
      const swapped = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let armed = false;
      let hold = false;
      const layerHeldSwap = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          (hold && to.endsWith("plugins.json")
            ? Deferred.succeed(swapped, undefined).pipe(Effect.andThen(Deferred.await(resume)))
            : Effect.void
          ).pipe(
            Effect.andThen(real.rename(from, to)),
            Effect.tap(() =>
              Effect.sync(() => {
                hold = armed && to.endsWith(pathEnd("plugins", id));
              }),
            ),
          ),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* writeRelease(source, id, "1.0.0", "module.exports = { activate() {} };");
        yield* host.install({ type: "path", path: source });
        yield* host.setEnabled(id, false);
        yield* writeRelease(source, id, "2.0.0", "module.exports = { activate() {} };");
        armed = true;
        const updating = yield* host.update(id).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(swapped);
        const reloading = yield* host.reload(id).pipe(Effect.forkChild({ startImmediately: true }));
        // Lets the Reload ask and wait for the plugin's lock.
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        yield* Deferred.succeed(resume, undefined);
        assert.include(yield* Fiber.join(updating), { status: "disabled", version: "2.0.0" });
        assert.include(yield* Fiber.join(reloading), { version: "2.0.0" });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldSwap))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("leaves a new plugin off when a Disable is asked before its start began", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-early-stop-" });
      const id = PluginId.make("early-stop");
      const written = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let armed = false;
      let hold = false;
      // Holds the fresh install's restart as it rereads plugins.json, after the swap recorded it.
      const layerHeldRecord = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          real.rename(from, to).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (to.endsWith("plugins.json")) hold = armed;
              }),
            ),
          ),
        readFileString: (file, encoding) =>
          (hold && file.endsWith("plugins.json")
            ? Effect.sync(() => {
                hold = false;
              }).pipe(
                Effect.andThen(Deferred.succeed(written, undefined)),
                Effect.andThen(Deferred.await(resume)),
              )
            : Effect.void
          ).pipe(Effect.andThen(real.readFileString(file, encoding))),
      }));
      yield* writeRelease(
        source,
        id,
        "1.0.0",
        "module.exports = { activate() { return new Promise(() => {}); } };",
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        armed = true;
        const installing = yield* host
          .install({ type: "path", path: source })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(written);
        const disabling = yield* host
          .setEnabled(id, false)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.repeat(Effect.yieldNow, { times: 50 });
        yield* Deferred.succeed(resume, undefined);
        assert.include(yield* Fiber.join(installing), { status: "disabled" });
        assert.include(yield* Fiber.join(disabling), { status: "disabled" });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerHeldRecord))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("leaves a new plugin off, not loading, when a Disable that cut its start fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-cut-" });
      const id = PluginId.make("cut-short");
      const reached = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostCutReached", reached.resolve);
      yield* writeRelease(
        source,
        id,
        "1.0.0",
        `module.exports = { activate() {
  globalThis.__cielPluginHostCutReached();
  return new Promise(() => {});
} };`,
      );
      let configLocked = false;
      const layerLockedConfig = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          configLocked && to.endsWith("plugins.json")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  description: "plugins.json is locked.",
                }),
              )
            : real.rename(from, to),
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const installing = yield* host
          .install({ type: "path", path: source })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        configLocked = true;
        const failed = yield* host.setEnabled(id, false).pipe(Effect.flip);
        assert.strictEqual(failed._tag, "PluginConfigError");
        yield* Fiber.join(installing);
        // Turning it on starts it again, which it would not for a plugin left loading.
        assert.strictEqual(stateOf(yield* host.list, id)?.status, "disabled");
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerLockedConfig))));
      Reflect.deleteProperty(globalThis, "__cielPluginHostCutReached");
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("lists a new plugin at the next rescan when its install could not restart it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-unlisted-" });
      const id = PluginId.make("unlisted");
      yield* writePluginsConfig({});
      yield* writeRelease(source, id, "1.0.0");
      // Once the new folder moves in, the install reads plugins.json to record it, then again to
      // restart it.
      let readsUntilFailure = 0;
      const layerUnreadableConfig = layerFileSystemWith((real) => ({
        rename: (from, to) =>
          real.rename(from, to).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (to.endsWith(pathEnd("plugins", id))) readsUntilFailure = 2;
              }),
            ),
          ),
        readFileString: (file, encoding) => {
          if (file.endsWith("plugins.json") && readsUntilFailure > 0) {
            readsUntilFailure -= 1;
            if (readsUntilFailure === 0) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readFileString",
                  description: "plugins.json is locked.",
                }),
              );
            }
          }
          return real.readFileString(file, encoding);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const failed = yield* host.install({ type: "path", path: source }).pipe(Effect.flip);
        assert.strictEqual(failed._tag, "PluginConfigError");
        assert.include(stateOf((yield* host.rescan).plugins, id), {
          enabled: true,
          version: "1.0.0",
        });
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerUnreadableConfig))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("drops an unfinished rollback when the plugin is removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-dropped-" });
      const id = PluginId.make("dropped");
      // The rollback cannot move the new version aside, so the old one stays in staging.
      let failMovesAside = 0;
      const layerStuckRollback = layerFileSystemWith((real) => ({
        rename: (from, to) => {
          if (to.endsWith(pathEnd("failed")) && failMovesAside > 0) {
            failMovesAside -= 1;
            return Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                description: "The folder is in use.",
              }),
            );
          }
          return real.rename(from, to);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* writeRelease(source, id, "1.0.0");
        yield* host.install({ type: "path", path: source });
        yield* writeRelease(
          source,
          id,
          "2.0.0",
          'module.exports = { activate() { throw new Error("broken"); } };',
        );
        failMovesAside = 1;
        assert.include((yield* host.update(id).pipe(Effect.flip)).message, "Restart Ciel");
        yield* host.uninstall(id, false);
        // The next start has nothing to put back.
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerStuckRollback))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("finishes an unfinished rollback into a folder not named after the plugin", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-by-hand-" });
      const id = PluginId.make("hand-placed");
      // Copied in by hand under another name, and recorded as installed from `source`.
      yield* writeRelease(`${stateDir}/plugins/by-hand`, id, "1.0.0");
      yield* writeFile(
        `${stateDir}/plugins.json`,
        JSON.stringify({
          plugins: { [id]: { enabled: true, source: { type: "path", path: source } } },
        }),
      );
      // The rollback's move of the old version back fails, which leaves its folder empty.
      let failRestores = 0;
      const layerFailedRestore = layerFileSystemWith((real) => ({
        rename: (from, to) => {
          if (from.endsWith("previous") && failRestores > 0) {
            failRestores -= 1;
            return Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "rename",
                description: "The folder is in use.",
              }),
            );
          }
          return real.rename(from, to);
        },
      }));
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        yield* waitForStatuses(host, { [id]: "active" });
        yield* writeRelease(
          source,
          id,
          "2.0.0",
          'module.exports = { activate() { throw new Error("broken"); } };',
        );
        failRestores = 1;
        assert.include((yield* host.update(id).pipe(Effect.flip)).message, "Restart Ciel");
        yield* writeRelease(source, id, "3.0.0");
        assert.include(yield* host.install({ type: "path", path: source }), {
          version: "3.0.0",
        });
        assert.deepStrictEqual(yield* fs.readDirectory(`${stateDir}/plugin-staging`), []);
        assert.isFalse(yield* fs.exists(`${stateDir}/plugins/${id}`));
      }).pipe(Effect.provide(layerHost().pipe(Layer.provide(layerFailedRestore))));
    }).pipe(Effect.provide(layerConfig()), Effect.scoped),
  );

  it.effect("reports the state a reload left when it cut short the start being turned on", () =>
    Effect.gen(function* () {
      const reached = Promise.withResolvers<void>();
      Reflect.set(globalThis, "__cielPluginHostSettleReached", reached.resolve);
      const rootDir = yield* writeInstalledPlugin(
        "settles",
        `module.exports = { activate() {
  globalThis.__cielPluginHostSettleReached();
  return new Promise(() => {});
} };`,
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("settles");
        yield* waitForStatuses(host, { [id]: "disabled" });
        const enabling = yield* host
          .setEnabled(id, true)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => reached.promise);
        yield* writeFile(`${rootDir}/server.cjs`, "module.exports = { activate() {} };");
        assert.include(yield* host.reload(id), { status: "active" });
        assert.include(yield* Fiber.join(enabling), { enabled: true, status: "active" });
      }).pipe(Effect.provide(layerHost()));
      Reflect.deleteProperty(globalThis, "__cielPluginHostSettleReached");
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("reads a hand edit to a plugin's settings once the plugin reloads", () =>
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* writeInstalledPlugin("hand-edited", "module.exports = { activate() {} };");
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const id = PluginId.make("hand-edited");
        yield* waitForStatuses(host, { [id]: "disabled" });
        assert.deepStrictEqual(yield* host.getSettings(id), {});
        yield* writeFile(`${stateDir}/plugin-data/${id}/settings.json`, '{ "mode": "b" }');
        yield* host.reload(id);
        assert.deepStrictEqual(yield* host.getSettings(id), { mode: "b" });
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect("does not load a disabled plugin at startup", () =>
    Effect.gen(function* () {
      const rootDir = yield* writeInstalledPlugin(
        "dormant",
        `require("node:fs").writeFileSync(__dirname + "/loaded", "");
module.exports = { activate() {} };`,
      );
      yield* Effect.gen(function* () {
        const host = yield* PluginHost.PluginHost;
        const states = yield* waitForStatuses(host, { dormant: "disabled" });
        assert.include(stateOf(states, "dormant"), { enabled: false, hasServer: true });
        const fs = yield* FileSystem.FileSystem;
        assert.isFalse(yield* fs.exists(`${rootDir}/loaded`));
      }).pipe(Effect.provide(layerHost()));
    }).pipe(Effect.provide(layerConfig())),
  );

  it.effect(
    "finishes starting before a slow plugin finishes activating, and a rescan meanwhile keeps it",
    () =>
      Effect.gen(function* () {
        const gate = Promise.withResolvers<void>();
        const cleanupStarted = Promise.withResolvers<void>();
        const cleanupGate = Promise.withResolvers<void>();
        Reflect.set(globalThis, "__cielPluginHostTestGate", gate.promise);
        Reflect.set(globalThis, "__cielPluginHostCleanupStarted", cleanupStarted.resolve);
        Reflect.set(globalThis, "__cielPluginHostCleanupGate", cleanupGate.promise);
        yield* writeInstalledPlugin(
          "slow",
          `module.exports = { activate(api) {
  api.rpc.register("ping", () => "pong", { access: "read" });
  return globalThis.__cielPluginHostTestGate;
} };`,
        );
        const goes = yield* writeInstalledPlugin(
          "goes",
          `module.exports = { activate(api) {
  api.onDeactivate(() => { globalThis.__cielPluginHostCleanupStarted(); return globalThis.__cielPluginHostCleanupGate; });
} };`,
        );
        yield* writePluginsConfig({ enabled: { slow: true, goes: true } });
        yield* Effect.gen(function* () {
          const host = yield* PluginHost.PluginHost;
          const fs = yield* FileSystem.FileSystem;
          yield* waitForStatuses(host, { slow: "loading", goes: "active" });

          // The rescan stops the removed plugin while the slow one finishes starting.
          yield* fs.remove(goes, { recursive: true });
          const rescanning = yield* host.rescan.pipe(Effect.forkChild({ startImmediately: true }));
          yield* Effect.promise(() => cleanupStarted.promise);
          gate.resolve();
          yield* waitForStatuses(host, { slow: "active" });
          cleanupGate.resolve();
          yield* Fiber.join(rescanning);

          assert.strictEqual(stateOf(yield* host.list, "slow")?.status, "active");
          assert.strictEqual(
            yield* host.invoke({
              pluginId: PluginId.make("slow"),
              method: "ping",
              input: undefined,
              scopes: operate,
            }),
            "pong",
          );
        }).pipe(Effect.provide(layerHost()));
        Reflect.deleteProperty(globalThis, "__cielPluginHostTestGate");
        Reflect.deleteProperty(globalThis, "__cielPluginHostCleanupStarted");
        Reflect.deleteProperty(globalThis, "__cielPluginHostCleanupGate");
      }).pipe(Effect.provide(layerConfig())),
  );
});

it.live("lists a project's git worktrees for a plugin", () =>
  Effect.gen(function* () {
    const worktrees = PluginId.make("worktrees-plugin");
    const projectId = ProjectId.make("project:plugin-worktrees");
    yield* writePluginsConfig({
      enabled: { [worktrees]: true },
      devPaths: [`${fixturesDir}worktrees-plugin`],
    });
    const fs = yield* FileSystem.FileSystem;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plugin-worktrees-" });
    const repo = `${parent}/repo`;
    yield* fs.makeDirectory(repo);
    const git = (...args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git(
      "-c",
      "user.email=t@t.test",
      "-c",
      "user.name=T",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    );
    git("worktree", "add", "-q", "-b", "feature", `${parent}/feature`);
    git("worktree", "add", "-q", "--detach", `${parent}/detached`);
    git("worktree", "add", "-q", "-b", "gone", `${parent}/gone`);
    yield* fs.remove(`${parent}/gone`, { recursive: true });
    const services = Layer.mergeAll(
      layerUnusedServices,
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) =>
          Effect.succeed(
            id === projectId ? Option.some({ workspaceRoot: repo } as Project) : Option.none(),
          ),
      }),
      Layer.succeed(GitVcsDriver.GitVcsDriver, yield* GitVcsDriver.make),
    );
    yield* Effect.gen(function* () {
      const host = yield* PluginHost.PluginHost;
      yield* waitForStatuses(host, { [worktrees]: "active" });
      // The main checkout comes first, then the rest by path; a detached one has no branch, and a
      // removed one is left out.
      assert.deepStrictEqual(
        yield* host.invoke({
          pluginId: worktrees,
          method: "branches",
          input: { projectId },
          scopes: operate,
        }),
        ["main", null, "feature"],
      );
    }).pipe(Effect.provide(layerHost(services)));
  }).pipe(
    Effect.provide(layerConfig()),
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  ),
);

it.live("keeps a git URL's credentials, query and fragment out of a failed install's reason", () =>
  Effect.gen(function* () {
    const host = yield* PluginHost.PluginHost;
    // Git prints `user:token@host` for a git:// URL it cannot reach.
    const failed = yield* host
      .install({ type: "git", url: "git://ash:secret-token@127.0.0.1:1/plugin.git" })
      .pipe(Effect.flip);
    assert.match(failed.message, /^git clone failed: /);
    assert.notInclude(failed.message, "secret-token");
    // Git prints an https URL's query and fragment as given.
    const withQuery = yield* host
      .install({
        type: "git",
        url: "https://127.0.0.1:1/plugin.git?token=secret-query#secret-fragment",
      })
      .pipe(Effect.flip);
    assert.match(withQuery.message, /^git clone failed: /);
    assert.notInclude(withQuery.message, "secret-query");
    assert.notInclude(withQuery.message, "secret-fragment");
  }).pipe(
    Effect.provide(
      layerHost().pipe(
        Layer.provideMerge(layerConfig()),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

it.live("runs a turn with the ACP agent a plugin registers by its command", () =>
  Effect.gen(function* () {
    const acpPlugin = PluginId.make("acp-agent-plugin");
    yield* writePluginsConfig({
      enabled: { [acpPlugin]: true },
      devPaths: [`${fixturesDir}acp-agent-plugin`],
    });
    const echoAcp = ProviderDriverKind.make("echoAcp");
    const { registry, addDriver } = yield* makeProviderInstanceRegistry<AcpAgentDriverEnv>({
      drivers: [],
      configMap: { [defaultInstanceIdForDriver(echoAcp)]: { driver: echoAcp, enabled: true } },
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestProviderHost.layer(),
          IdAllocator.layer,
          McpProviderSessions.layer,
          Layer.succeed(SecretResolver.SecretResolver, {
            label: (provider) => Effect.succeed(provider),
            read: () => Effect.succeed([]),
            invalidate: () => Effect.void,
          }),
        ),
      ),
    );
    const services = Layer.mergeAll(
      layerUnusedServices,
      Layer.succeed(ProviderDriverRegistration.ProviderDriverRegistration, {
        // This registry provides what the ACP agent driver uses.
        add: addDriver as ProviderDriverRegistration.ProviderDriverRegistration["Service"]["add"],
      }),
    );
    yield* Effect.gen(function* () {
      const host = yield* PluginHost.PluginHost;
      yield* waitForStatuses(host, { [acpPlugin]: "active" });
      const instanceId = defaultInstanceIdForDriver(echoAcp);
      const instance = yield* registry.getInstance(instanceId);
      assert.include(yield* instance!.snapshot.getSnapshot, {
        displayName: "Echo ACP",
        status: "ready",
        supportsTextGeneration: false,
      });

      const threadId = ThreadId.make("thread:echo-acp");
      const modelSelection = { instanceId, model: "default" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const session = yield* instance!.orchestrationAdapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session:echo-acp"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const replies = yield* session.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* session.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now: yield* DateTime.now,
          messageText: "Hello there",
        }),
      );
      const events = Array.from(yield* Fiber.join(replies));
      assert.include(events.at(-1), { type: "turn.terminal", status: "completed" });
      assert.isTrue(
        events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text.includes("Echo: Hello there"),
        ),
      );
    }).pipe(Effect.provide(layerHost(services)));
  }).pipe(
    Effect.provide(layerConfig()),
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  ),
);
