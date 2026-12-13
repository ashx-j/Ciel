import {
  isSecretReference,
  PluginId,
  PluginInstallSource,
  type PluginState,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import type { PluginMcpTool, PluginRpcAccess } from "@ciel/plugin-sdk/server";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as JsonSchema from "effect/JsonSchema";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { advertisedInputSchema } from "../mcp/advertisedJsonSchema.ts";
import { abortEffect, errorText, isJson } from "./api/facade.ts";
import type * as PluginHost from "./PluginHost.ts";

// MCP clients reject longer tool names.
const MAX_TOOL_NAME_CHARS = 64;
// A call that never answers would hold the agent's turn open.
const TOOL_CALL_DEADLINE = Duration.minutes(5);
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** Whether a plugin tool named `name` is listed as a valid `plg_<pluginId>_<name>`. */
export const isValidPluginToolName = (pluginId: PluginId, name: string) =>
  TOOL_NAME_PATTERN.test(name) && `plg_${pluginId}_${name}`.length <= MAX_TOOL_NAME_CHARS;
const PLUGINS_LIST_TOOL = "ciel_plugins_list";

export class PluginMcpToolNameError extends Schema.TaggedError<PluginMcpToolNameError>()(
  "PluginMcpToolNameError",
  { pluginId: PluginId },
) {
  override get message(): string {
    return `Tool names use letters, digits, "_" and "-", and plg_${this.pluginId}_<name> must fit in ${MAX_TOOL_NAME_CHARS} characters.`;
  }
}

// `reason` is the plugin's own error text, bounded, so the agent can see why the tool failed.
export class PluginMcpToolError extends Schema.TaggedError<PluginMcpToolError>()(
  "PluginMcpToolError",
  { pluginId: PluginId, tool: Schema.String, reason: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} failed in ${this.tool}: ${this.reason}`;
  }
}

export class PluginMcpToolDisabledError extends Schema.TaggedError<PluginMcpToolDisabledError>()(
  "PluginMcpToolDisabledError",
  { pluginId: PluginId },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} is disabled.`;
  }
}

export class PluginMcpManagementError extends Schema.TaggedError<PluginMcpManagementError>()(
  "PluginMcpManagementError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

type Host = PluginHost.PluginHost["Service"];

/** What the management tools do. The plugin host supplies them, since it depends on this service. */
export type PluginMcpHostActions = Pick<
  Host,
  "setEnabled" | "reload" | "install" | "uninstall" | "check" | "updateSettings"
> & {
  readonly invoke: (
    pluginId: PluginId,
    method: string,
    input: Schema.Json | undefined,
  ) => ReturnType<Host["invoke"]>;
  /** Saved settings as clients see them, with secrets redacted, and the schema that lists them. */
  readonly getSettings: (
    pluginId: PluginId,
  ) => Effect.Effect<
    { readonly settings: Schema.JsonObject; readonly settingsSchema?: Schema.JsonObject },
    { readonly message: string }
  >;
  /** Slash command names with each plugin's id, so agents can send `/name` to a thread. */
  readonly slashCommands: Effect.Effect<
    ReadonlyArray<{ readonly pluginId: string; readonly name: string }>
  >;
};

const invalidInput = (cause: { readonly message: string }) =>
  new PluginMcpManagementError({ reason: `Invalid input: ${cause.message}` });
const decodeInstallSource = Schema.decodeUnknownEffect(PluginInstallSource);

const CHECK_NEXT = "Run ciel_plugins_check for the cause and a fix.";
const failed = (state: PluginState) =>
  state.failure !== undefined ||
  state.webFailure !== undefined ||
  state.serverFailure !== undefined;

// What a lifecycle tool returns: enough to see whether the plugin runs, and why not.
const toolState = (state: PluginState) => ({
  id: state.id,
  status: state.status,
  enabled: state.enabled,
  ...(state.failure === undefined
    ? {}
    : { failure: `${state.failure.stage}: ${state.failure.message}` }),
  ...(state.webFailure === undefined ? {} : { webFailure: state.webFailure }),
  ...(state.serverFailure === undefined ? {} : { serverFailure: state.serverFailure }),
  ...(state.linkedFolder === undefined ? {} : { linkedFolder: state.linkedFolder }),
});

// Hints that cost nothing until they apply, instead of in every turn's tool descriptions.
const lifecycleResult = (state: PluginState) => {
  const next = failed(state)
    ? CHECK_NEXT
    : state.hasWeb && state.status === "active"
      ? "Its web half loads in open Ciel windows after this returns; ciel_plugins_list then shows any webFailure."
      : undefined;
  return { ...toolState(state), ...(next === undefined ? {} : { next }) };
};

/** One tool as `/mcp` advertises it. `call` runs it; McpHttpServer checks `access` first. */
export interface PluginMcpToolEntry {
  readonly name: string;
  /** Shown to people in MCP clients, not to the model. */
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  /** Picked per call by a tool whose input decides whether it reads or changes something. */
  readonly access: PluginRpcAccess | ((input: Schema.JsonObject) => PluginRpcAccess);
  readonly call: (
    input: Schema.JsonObject,
    caller: { readonly threadId: string | null },
  ) => Effect.Effect<
    Schema.Json,
    PluginMcpToolError | PluginMcpToolDisabledError | PluginMcpManagementError
  >;
}

export class PluginMcpTools extends Context.Service<
  PluginMcpTools,
  {
    /** Offers `tool` to agents as `plg_<pluginId>_<name>`, replacing a tool of that name. */
    readonly register: (input: {
      readonly pluginId: PluginId;
      readonly tool: PluginMcpTool;
      /** `signal` aborts when the agent cancels the call. */
      readonly handler: (
        input: Schema.JsonObject,
        context: { readonly signal: AbortSignal; readonly threadId: string | null },
      ) => Promise<Schema.Json>;
      /** Aborts when the plugin turns off; a call still running then answers that it is disabled. */
      readonly deactivated: AbortSignal;
    }) => Effect.Effect<void, PluginMcpToolNameError>;
    /** Withdraws the plugin's tools from new lists; sessions that listed one get "disabled". */
    readonly unregisterPlugin: (pluginId: PluginId) => Effect.Effect<void>;
    /** The plugins `ciel_plugins_list` reports. */
    readonly setInstalledPlugins: (plugins: ReadonlyArray<PluginState>) => Effect.Effect<void>;
    /**
     * Offers or withdraws the `ciel_plugins_*` management tools. MCP has no tool removal, so a
     * session that already listed them keeps them, and they refuse every call.
     */
    readonly offerManagementTools: (offered: boolean) => Effect.Effect<void>;
    /**
     * Whether `/mcp` lists the tool, read on every list. A withdrawn tool stays registered,
     * because MCP servers can't remove one, so this hides it.
     */
    readonly isOffered: (name: string) => boolean;
    /** Connects the management tools to the plugin host. */
    readonly setHostActions: (actions: PluginMcpHostActions) => Effect.Effect<void>;
    /** Hands `publish` every tool now and each change until the scope closes. */
    readonly attach: (
      publish: (tool: PluginMcpToolEntry) => Effect.Effect<void>,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/plugins/PluginMcpTools") {}

const make = () => {
  // Every change runs synchronously, so plugin activation can register a tool and return.
  const tools = new Map<string, PluginMcpToolEntry>();
  const toolsByPlugin = new Map<PluginId, Set<string>>();
  const publishers = new Set<(tool: PluginMcpToolEntry) => Effect.Effect<void>>();
  let installed: ReadonlyArray<PluginState> = [];
  let hostActions: PluginMcpHostActions | undefined;
  const withHost = <A>(
    run: (actions: PluginMcpHostActions) => Effect.Effect<A, { readonly message: string }>,
  ) =>
    hostActions === undefined
      ? Effect.fail(
          new PluginMcpManagementError({
            reason: "Plugins are still starting. Call again in a moment.",
          }),
        )
      : run(hostActions).pipe(
          Effect.mapError((error) => new PluginMcpManagementError({ reason: error.message })),
        );
  // The tool takes flat fields, which agents fill in more reliably than a tagged union.
  const installSourceOf = (input: {
    readonly path?: string | undefined;
    readonly link?: boolean | undefined;
    readonly gitUrl?: string | undefined;
    readonly gitRef?: string | undefined;
  }) => {
    if ((input.path === undefined) === (input.gitUrl === undefined)) {
      return Effect.fail(invalidInput({ message: "Give one of path or gitUrl." }));
    }
    return decodeInstallSource(
      input.path !== undefined
        ? {
            type: "path",
            path: input.path,
            ...(input.link === undefined ? {} : { link: input.link }),
          }
        : {
            type: "git",
            url: input.gitUrl,
            ...(input.gitRef === undefined ? {} : { ref: input.gitRef }),
          },
    ).pipe(Effect.mapError(invalidInput));
  };
  // Advertised from the schema that decodes it, so the two cannot drift.
  const managementTool = <S extends Schema.Decoder<unknown>>({
    input,
    run,
    ...shown
  }: Omit<PluginMcpToolEntry, "inputSchema" | "call"> & {
    readonly input: S;
    readonly run: (
      request: S["Type"],
      actions: PluginMcpHostActions,
    ) => Effect.Effect<Schema.Json, { readonly message: string }>;
  }): PluginMcpToolEntry => {
    const decode = Schema.decodeUnknownEffect(input);
    return {
      ...shown,
      // Closed, so a stale key such as `npmPackage` fails instead of being dropped.
      inputSchema: { ...advertisedInputSchema(input), additionalProperties: false },
      call: (raw) =>
        decode(raw, { onExcessProperty: "error" }).pipe(
          Effect.mapError(invalidInput),
          Effect.flatMap((request) => withHost((actions) => run(request, actions))),
        ),
    };
  };

  const publish = Effect.fnUntraced(function* (entry: PluginMcpToolEntry) {
    tools.set(entry.name, entry);
    for (const publisher of publishers) yield* publisher(entry);
  });

  const managementTools: ReadonlyArray<PluginMcpToolEntry> = [
    {
      name: PLUGINS_LIST_TOOL,
      title: "List plugins",
      description: "List installed plugins with status, failures, and slash commands.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      access: "read",
      call: () =>
        (hostActions?.slashCommands ?? Effect.succeed([])).pipe(
          Effect.map((commands) => ({
            plugins: installed.map((plugin) => {
              const slashCommands = commands
                .filter((command) => command.pluginId === plugin.id)
                .map((command) => `/${command.name}`);
              return {
                ...toolState(plugin),
                name: plugin.name,
                ...(plugin.version === undefined ? {} : { version: plugin.version }),
                ...(slashCommands.length === 0 ? {} : { slashCommands }),
              };
            }),
            ...(installed.some(failed) ? { next: CHECK_NEXT } : {}),
          })),
        ),
    },
    managementTool({
      name: "ciel_plugins_invoke",
      title: "Call a plugin method",
      description: "Call a method a plugin registered with `api.rpc.register`.",
      input: Schema.Struct({
        pluginId: PluginId,
        method: Schema.String,
        input: Schema.optional(Schema.Json),
      }),
      access: "write",
      run: (request, actions) => actions.invoke(request.pluginId, request.method, request.input),
    }),
    managementTool({
      name: "ciel_plugins_set_enabled",
      title: "Enable or disable a plugin",
      description: "Enable or disable a plugin. Enable only what the user asked for.",
      input: Schema.Struct({ pluginId: PluginId, enabled: Schema.Boolean }),
      access: "write",
      run: (request, actions) =>
        actions.setEnabled(request.pluginId, request.enabled).pipe(Effect.map(lifecycleResult)),
    }),
    managementTool({
      name: "ciel_plugins_install",
      title: "Install a plugin",
      description:
        "Install and enable a plugin from a folder `path` or a git repository. Plugins run with Ciel's access, so install only what the user asked for. While writing one, install its folder with `link: true`, then edit it and call `ciel_plugins_reload`.",
      input: Schema.Struct({
        path: Schema.optional(Schema.String),
        link: Schema.optional(Schema.Boolean),
        gitUrl: Schema.optional(Schema.String),
        gitRef: Schema.optional(Schema.String),
      }),
      access: "write",
      run: (request, actions) =>
        installSourceOf(request).pipe(Effect.flatMap(actions.install), Effect.map(lifecycleResult)),
    }),
    managementTool({
      name: "ciel_plugins_uninstall",
      title: "Remove a plugin",
      description:
        "Remove a plugin. A linked one is only unlinked; its folder stays. `removeData` also deletes its settings and storage.",
      input: Schema.Struct({
        pluginId: PluginId,
        removeData: Schema.optional(Schema.Boolean),
        linkedFolder: Schema.optional(
          Schema.String.annotate({ description: "Unlink only the copy from this folder." }),
        ),
      }),
      access: "write",
      run: (request, actions) =>
        actions
          .uninstall(request.pluginId, request.removeData === true, request.linkedFolder)
          .pipe(Effect.as({ removed: true })),
    }),
    managementTool({
      name: "ciel_plugins_reload",
      title: "Reload a plugin",
      description: "Restart a plugin from its current files, ciel-plugin.json included.",
      input: Schema.Struct({ pluginId: PluginId }),
      access: "write",
      run: (request, actions) => actions.reload(request.pluginId).pipe(Effect.map(lifecycleResult)),
    }),
    managementTool({
      name: "ciel_plugins_check",
      title: "Check a plugin",
      description:
        "Find a plugin's problems, each with a fix, without running it: its failures, manifest, build, and code likely to break when Ciel updates. Pass `pluginId` or a folder `path`.",
      // Flat rather than a union: a schema that is not one object is refused by model clients.
      input: Schema.Struct({
        pluginId: Schema.optional(PluginId),
        path: Schema.optional(TrimmedNonEmptyString),
      }),
      // A path can name any folder on the server, which a read-only client must not probe.
      access: (input) => (input.path === undefined ? "read" : "write"),
      run: ({ pluginId, path }, actions) =>
        pluginId !== undefined
          ? actions.check({ pluginId }).pipe(
              // A read by id shows a folder only where the list does, for a linked plugin.
              Effect.map(({ folder, ...report }) =>
                installed.find((plugin) => plugin.id === pluginId)?.linkedFolder === undefined
                  ? report
                  : { ...report, folder },
              ),
            )
          : path !== undefined
            ? actions.check({ path })
            : Effect.fail(invalidInput({ message: "Give either pluginId or path." })),
    }),
    managementTool({
      name: "ciel_plugins_settings",
      title: "Plugin settings",
      description:
        "Read a plugin's settings and settingsSchema, or change them with `values`. Omitted keys are unchanged; null resets one to its default.",
      input: Schema.Struct({ pluginId: PluginId, values: Schema.optional(Schema.JsonObject) }),
      access: (input) => (input.values === undefined ? "read" : "write"),
      run: ({ pluginId, values }, actions) =>
        values === undefined
          ? actions.getSettings(pluginId)
          : // Only a user in Settings may point a field at a stored secret, which the plugin then reads.
            Object.values(values).some(isSecretReference)
            ? Effect.fail(
                invalidInput({
                  message: "Secret references can only be set in Settings. Pass typed values.",
                }),
              )
            : actions
                .updateSettings(pluginId, values)
                .pipe(Effect.map((settings) => ({ settings }))),
    }),
  ];

  return PluginMcpTools.of({
    register: Effect.fn("PluginMcpTools.register")(function* ({
      pluginId,
      tool,
      handler,
      deactivated,
    }) {
      const name = `plg_${pluginId}_${tool.name}`;
      if (!isValidPluginToolName(pluginId, tool.name)) {
        return yield* new PluginMcpToolNameError({ pluginId });
      }
      const failed = (cause: unknown) =>
        new PluginMcpToolError({ pluginId, tool: tool.name, reason: errorText(cause), cause });
      const names = toolsByPlugin.get(pluginId) ?? new Set();
      toolsByPlugin.set(pluginId, names.add(name));
      yield* publish({
        name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        access: tool.access,
        call: (input, caller) =>
          Effect.raceFirst(
            Effect.tryPromise({
              try: (signal) => handler(input, { signal, threadId: caller.threadId }),
              catch: failed,
            }).pipe(
              Effect.flatMap((output: unknown) =>
                output === undefined
                  ? Effect.succeed(null)
                  : isJson(output)
                    ? Effect.succeed(output)
                    : Effect.fail(
                        failed(new TypeError("The tool returned a value that is not JSON.")),
                      ),
              ),
            ),
            // A handler that ignores its abort signal must not hold the agent's call open.
            abortEffect(deactivated).pipe(
              Effect.andThen(Effect.fail(new PluginMcpToolDisabledError({ pluginId }))),
            ),
          ).pipe(
            Effect.timeoutOrElse({
              duration: TOOL_CALL_DEADLINE,
              orElse: () =>
                Effect.fail(
                  failed(
                    new Error(
                      `It did not answer within ${Duration.toMinutes(TOOL_CALL_DEADLINE)} minutes.`,
                    ),
                  ),
                ),
            }),
          ),
      });
    }),
    unregisterPlugin: Effect.fn("PluginMcpTools.unregisterPlugin")(function* (pluginId) {
      const names = toolsByPlugin.get(pluginId);
      toolsByPlugin.delete(pluginId);
      for (const name of names ?? []) {
        const entry = tools.get(name);
        if (entry === undefined) continue;
        // Withdrawn, so new sessions don't list it; sessions that did get the refusal.
        tools.delete(name);
        const turnedOff = {
          ...entry,
          call: () => Effect.fail(new PluginMcpToolDisabledError({ pluginId })),
        };
        for (const publisher of publishers) yield* publisher(turnedOff);
      }
    }),
    setInstalledPlugins: Effect.fn("PluginMcpTools.setInstalledPlugins")((plugins) =>
      Effect.sync(() => {
        installed = plugins;
      }),
    ),
    offerManagementTools: Effect.fn("PluginMcpTools.offerManagementTools")(function* (offered) {
      if (offered === tools.has(PLUGINS_LIST_TOOL)) return;
      for (const entry of managementTools) {
        if (offered) {
          yield* publish(entry);
          continue;
        }
        tools.delete(entry.name);
        const turnedOff = {
          ...entry,
          call: () =>
            Effect.fail(
              new PluginMcpManagementError({
                reason: "Plugin tools for agents are turned off in Settings > Plugins.",
              }),
            ),
        };
        for (const publisher of publishers) yield* publisher(turnedOff);
      }
    }),
    setHostActions: Effect.fn("PluginMcpTools.setHostActions")((actions) =>
      Effect.sync(() => {
        hostActions = actions;
      }),
    ),
    isOffered: (name) => tools.has(name),
    attach: Effect.fn("PluginMcpTools.attach")((publisher) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          publishers.add(publisher);
          for (const entry of tools.values()) yield* publisher(entry);
        }),
        () => Effect.sync(() => publishers.delete(publisher)),
      ),
    ),
  });
};

export const layer = Layer.sync(PluginMcpTools, make);
