import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  PluginId,
  type PluginState,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { PluginApi, PluginDefinition } from "@ciel/plugin-sdk/server";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import { makeFacadeContext } from "./api/facade.ts";
import { makeMcpApi } from "./api/mcp.ts";
import { makePluginActivation, markStarted, type PluginPublication } from "./PluginApi.ts";
import * as PluginMcpTools from "./PluginMcpTools.ts";

const fixturesDir = new URL("../../../../packages/plugin-sdk/fixtures/", import.meta.url);
const mcpPlugin = PluginId.make("mcp-plugin");

const layerTest = McpHttpServer.layerPluginTools.pipe(
  Layer.provideMerge(PluginMcpTools.layer),
  Layer.provideMerge(McpServer.McpServer.layer),
  Layer.provideMerge(liveThreadsLayer),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const threadCaller: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "provider:thread",
  thread: {
    threadId: ThreadId.make("thread:caller"),
    providerSessionId: "provider:thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
};

// Plugin write tools need what environment writes need: a full-access caller.
const fullAccessClient: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:full",
  thread: undefined,
  client: { sessionId: "full", label: "Claude Code", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const readOnlyClient: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "Claude Code", access: "read-only" },
  capabilities: new Set(),
  issuedAt: 0,
};

const call = (
  name: string,
  scope: McpInvocationContext.McpInvocationScope,
  args: Record<string, unknown> = {},
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.map((result) => ({
      isError: result.isError === true,
      text: result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const toolNames = McpServer.McpServer.pipe(
  Effect.map((server) => server.tools.map(({ tool }) => tool.name)),
);

const isDefinition = (value: unknown): value is PluginDefinition =>
  typeof value === "object" &&
  value !== null &&
  "activate" in value &&
  typeof value.activate === "function";

/** Activates the fixture with only the `mcp` group, the one it uses. */
const activateFixture = Effect.fn(function* () {
  const loaded: unknown = yield* Effect.promise(
    () => import(new URL("mcp-plugin/server.cjs", fixturesDir).href),
  );
  const definition =
    typeof loaded === "object" && loaded !== null && "default" in loaded
      ? loaded.default
      : undefined;
  assert(isDefinition(definition));
  const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
  const facade = makeFacadeContext({
    pluginId: mcpPlugin,
    activation,
    context: yield* Effect.context<never>(),
  });
  const api: Pick<PluginApi, "mcp"> = {
    mcp: makeMcpApi(facade, { mcpTools: yield* PluginMcpTools.PluginMcpTools }),
  };
  yield* Effect.promise(() => Promise.resolve(definition.activate(api as PluginApi)));
  // As the host marks an activation that succeeded.
  markStarted(activation);
  return { ...api, activation };
});

const installed: PluginState = {
  id: mcpPlugin,
  name: "MCP tools",
  version: "0.1.0",
  permissions: [],
  source: "dev",
  enabled: true,
  status: "active",
  hasServer: true,
  hasWeb: false,
};

it.effect("answer under plg_ names with access checks, then answer disabled", () =>
  Effect.gen(function* () {
    const api = yield* activateFixture();
    api.mcp.registerTool(
      { name: "fail", description: "Throws.", inputSchema: { type: "object" }, access: "read" },
      () => {
        throw new Error("boom");
      },
    );
    api.mcp.registerTool(
      {
        name: "caller",
        description: "Names its caller.",
        inputSchema: { type: "object" },
        access: "read",
      },
      (_input, { threadId }) => ({ threadId }),
    );
    // A tool that passes every other check, so only its name can fail it.
    assert.throws(
      () =>
        api.mcp.registerTool(
          {
            name: "no spaces",
            description: "Has a space in its name.",
            inputSchema: { type: "object" },
            access: "read",
          },
          () => null,
        ),
      /is not a valid tool name/,
    );
    // Anthropic's API refuses the whole tool list over one of these at the top.
    assert.throws(
      () =>
        api.mcp.registerTool(
          {
            name: "either",
            description: "Takes one of two shapes.",
            inputSchema: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }] },
            access: "read",
          },
          () => null,
        ),
      /oneOf at the top of its input schema/,
    );

    const names = yield* toolNames;
    assert.includeMembers(names, ["plg_mcp-plugin_echo", "plg_mcp-plugin_touch"]);
    assert.deepStrictEqual(yield* call("plg_mcp-plugin_echo", readOnlyClient, { text: "hi" }), {
      isError: false,
      text: '{"echoed":"hi"}',
    });
    const refused = yield* call("plg_mcp-plugin_touch", readOnlyClient);
    assert.isTrue(refused.isError);
    assert.include(refused.text, "read-only");
    assert.deepStrictEqual(yield* call("plg_mcp-plugin_touch", fullAccessClient), {
      isError: false,
      text: '{"touches":1}',
    });
    assert.deepStrictEqual(yield* call("plg_mcp-plugin_caller", threadCaller), {
      isError: false,
      text: '{"threadId":"thread:caller"}',
    });
    assert.deepStrictEqual(yield* call("plg_mcp-plugin_caller", fullAccessClient), {
      isError: false,
      text: '{"threadId":null}',
    });
    assert.deepStrictEqual(yield* call("plg_mcp-plugin_fail", threadCaller), {
      isError: true,
      text: "Plugin mcp-plugin failed in fail: boom",
    });

    // A call to a handler that ignores its abort signal ends when the plugin turns off.
    const reached = Promise.withResolvers<void>();
    api.mcp.registerTool(
      {
        name: "hang",
        description: "Never answers.",
        inputSchema: { type: "object" },
        access: "read",
      },
      () => {
        reached.resolve();
        return new Promise(() => undefined);
      },
    );
    const hanging = yield* call("plg_mcp-plugin_hang", threadCaller).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.promise(() => reached.promise);
    api.activation.controller.abort();
    assert.deepStrictEqual(yield* Fiber.join(hanging), {
      isError: true,
      text: "Plugin mcp-plugin is disabled.",
    });

    // Stopped, its tools are withdrawn: not listed, and not run.
    const tools = yield* PluginMcpTools.PluginMcpTools;
    yield* tools.unregisterPlugin(mcpPlugin);
    const withdrawn = yield* call("plg_mcp-plugin_echo", threadCaller, { text: "hi" }).pipe(
      Effect.flip,
    );
    assert.include(withdrawn.message, "not found");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("offers the plugin management tools only once a plugin is installed", () =>
  Effect.gen(function* () {
    const tools = yield* PluginMcpTools.PluginMcpTools;
    const invoked: Array<unknown> = [];
    const checked: Array<unknown> = [];
    const uninstalled: Array<unknown> = [];
    const settingsPatches: Array<unknown> = [];
    const installedFrom: Array<unknown> = [];
    yield* tools.setHostActions({
      invoke: (pluginId, method, input) =>
        Effect.sync(() => {
          invoked.push({ pluginId, method, input });
          return "pong";
        }),
      setEnabled: (pluginId, enabled) =>
        Effect.succeed({ ...installed, id: pluginId, enabled, serverFailure: "timer threw" }),
      install: (source) =>
        Effect.sync(() => {
          installedFrom.push(source);
          return installed;
        }),
      uninstall: (pluginId, removeData, linkedFolder) =>
        Effect.sync(() => {
          uninstalled.push({ pluginId, removeData, linkedFolder });
        }),
      reload: (pluginId) =>
        Effect.succeed({
          ...installed,
          id: pluginId,
          status: "failed",
          failure: { stage: "load", message: "Cannot find module './util'" },
        }),
      check: (target) =>
        Effect.sync(() => {
          checked.push(target);
          return { folder: "/home/user/plugin", pluginId: null, findings: [] };
        }),
      getSettings: () =>
        Effect.succeed({ settings: { mode: "a" }, settingsSchema: { type: "object" } }),
      updateSettings: (pluginId, patch) =>
        Effect.sync(() => {
          settingsPatches.push({ pluginId, patch });
          return { mode: "b" };
        }),
      slashCommands: Effect.succeed([{ pluginId: "mcp-plugin", name: "deploy" }]),
    });
    yield* tools.setInstalledPlugins([]);
    assert.notInclude(yield* toolNames, "ciel_plugins_list");

    // A linked copy another copy shadows, which the uninstall tool removes by its folder.
    const shadowedLink: PluginState = {
      ...installed,
      status: "failed",
      linkedFolder: "/home/user/plugin",
      failure: { stage: "discovery", message: "Another copy is used." },
      serverFailure: "timer threw",
    };
    yield* tools.setInstalledPlugins([installed, shadowedLink]);
    yield* tools.offerManagementTools(true);
    assert.includeMembers(yield* toolNames, [
      "ciel_plugins_list",
      "ciel_plugins_invoke",
      "ciel_plugins_set_enabled",
      "ciel_plugins_install",
      "ciel_plugins_uninstall",
      "ciel_plugins_reload",
      "ciel_plugins_check",
      "ciel_plugins_settings",
    ]);
    assert.deepStrictEqual(yield* call("ciel_plugins_list", readOnlyClient), {
      isError: false,
      text: JSON.stringify({
        plugins: [
          {
            id: "mcp-plugin",
            status: "active",
            enabled: true,
            name: "MCP tools",
            version: "0.1.0",
            slashCommands: ["/deploy"],
          },
          {
            id: "mcp-plugin",
            status: "failed",
            enabled: true,
            failure: "discovery: Another copy is used.",
            serverFailure: "timer threw",
            linkedFolder: "/home/user/plugin",
            name: "MCP tools",
            version: "0.1.0",
            slashCommands: ["/deploy"],
          },
        ],
        // A failure in the list points to the check, so the descriptions don't have to.
        next: "Run ciel_plugins_check for the cause and a fix.",
      }),
    });
    // Flat fields, mapped to one install source; exactly one of them names it.
    yield* call("ciel_plugins_install", fullAccessClient, {
      path: "/home/user/plugin",
      link: true,
    });
    assert.deepStrictEqual(installedFrom, [
      { type: "path", path: "/home/user/plugin", link: true },
    ]);
    const ambiguous = yield* call("ciel_plugins_install", fullAccessClient, {
      path: "/home/user/plugin",
      gitUrl: "https://example.com/acme-plugin.git",
    });
    assert.isTrue(ambiguous.isError);
    assert.include(ambiguous.text, "Give one of path or gitUrl.");
    // A key the tool no longer takes fails instead of being dropped.
    const stale = yield* call("ciel_plugins_install", fullAccessClient, {
      path: "/home/user/plugin",
      npmPackage: "acme-plugin",
    });
    assert.isTrue(stale.isError);
    assert.include(stale.text, "npmPackage");
    assert.lengthOf(installedFrom, 1);
    const installTool = (yield* McpServer.McpServer).tools.find(
      ({ tool }) => tool.name === "ciel_plugins_install",
    );
    assert.isFalse(installTool?.tool.inputSchema.additionalProperties);
    const ping = { pluginId: "mcp-plugin", method: "ping", input: { n: 1 } };
    assert.isTrue((yield* call("ciel_plugins_invoke", readOnlyClient, ping)).isError);
    assert.deepStrictEqual(yield* call("ciel_plugins_invoke", fullAccessClient, ping), {
      isError: false,
      text: '"pong"',
    });
    assert.deepStrictEqual(invoked, [ping]);
    assert.deepStrictEqual(
      yield* call("ciel_plugins_set_enabled", fullAccessClient, {
        pluginId: "mcp-plugin",
        enabled: false,
      }),
      {
        isError: false,
        text: '{"id":"mcp-plugin","status":"active","enabled":false,"serverFailure":"timer threw","next":"Run ciel_plugins_check for the cause and a fix."}',
      },
    );
    // A failed reload says why, so an agent can fix the plugin without opening Settings.
    assert.deepStrictEqual(
      yield* call("ciel_plugins_reload", fullAccessClient, { pluginId: "mcp-plugin" }),
      {
        isError: false,
        text: '{"id":"mcp-plugin","status":"failed","enabled":true,"failure":"load: Cannot find module \'./util\'","next":"Run ciel_plugins_check for the cause and a fix."}',
      },
    );
    const unnamed = yield* call("ciel_plugins_check", readOnlyClient, {});
    assert.isTrue(unnamed.isError);
    assert.include(unnamed.text, "Give either pluginId or path.");
    // A path can name any folder on the server, so only an installed plugin is a read.
    const folder = { path: "/home/user/plugin" };
    assert.isTrue((yield* call("ciel_plugins_check", readOnlyClient, folder)).isError);
    assert.isFalse((yield* call("ciel_plugins_check", fullAccessClient, folder)).isError);
    // An installed plugin's folder stays out of a read, as in the list.
    assert.deepStrictEqual(
      yield* call("ciel_plugins_check", readOnlyClient, { pluginId: "mcp-plugin" }),
      { isError: false, text: '{"pluginId":null,"findings":[]}' },
    );
    assert.deepStrictEqual(checked, [folder, { pluginId: "mcp-plugin" }]);
    // Reading settings is a read; changing them needs write access.
    assert.deepStrictEqual(
      yield* call("ciel_plugins_settings", readOnlyClient, { pluginId: "mcp-plugin" }),
      { isError: false, text: '{"settings":{"mode":"a"},"settingsSchema":{"type":"object"}}' },
    );
    const readOnlyHints = new Map(
      (yield* McpServer.McpServer).tools.map(({ tool }) => [
        tool.name,
        tool.annotations?.readOnlyHint,
      ]),
    );
    assert.isTrue(readOnlyHints.get("ciel_plugins_list"));
    assert.isFalse(readOnlyHints.get("ciel_plugins_settings"));
    const change = { pluginId: "mcp-plugin", values: { mode: "b" } };
    assert.isTrue((yield* call("ciel_plugins_settings", readOnlyClient, change)).isError);
    // An agent could otherwise hand any stored secret to the plugin.
    const pointed = yield* call("ciel_plugins_settings", fullAccessClient, {
      pluginId: "mcp-plugin",
      values: { token: { provider: "vault", reference: "vault://item" } },
    });
    assert.isTrue(pointed.isError);
    assert.include(pointed.text, "only be set in Settings");
    assert.deepStrictEqual(yield* call("ciel_plugins_settings", fullAccessClient, change), {
      isError: false,
      text: '{"settings":{"mode":"b"}}',
    });
    assert.deepStrictEqual(settingsPatches, [{ pluginId: "mcp-plugin", patch: { mode: "b" } }]);
    // Turned off in Settings: the server neither lists nor runs them, even for a session that
    // listed them before.
    yield* tools.offerManagementTools(false);
    const refused = yield* call("ciel_plugins_list", readOnlyClient).pipe(Effect.flip);
    assert.include(refused.message, "not found");
    yield* tools.offerManagementTools(true);
    // One linked copy that isn't in use is unlinked by its folder, as Settings does it.
    yield* call("ciel_plugins_uninstall", fullAccessClient, {
      pluginId: "mcp-plugin",
      linkedFolder: "/home/user/plugin",
    });
    assert.deepStrictEqual(uninstalled, [
      { pluginId: "mcp-plugin", removeData: false, linkedFolder: "/home/user/plugin" },
    ]);
  }).pipe(Effect.provide(layerTest)),
);

const neverAborted = new AbortController().signal;

it.effect("withdraws a stopped plugin's tools from the lists new sessions get", () =>
  Effect.gen(function* () {
    const tools = yield* PluginMcpTools.PluginMcpTools;
    const lister = PluginId.make("lister");
    yield* tools.register({
      pluginId: lister,
      tool: {
        name: "look",
        description: "Looks.",
        inputSchema: { type: "object" },
        access: "read",
      },
      handler: async () => null,
      deactivated: neverAborted,
    });
    assert.isTrue(tools.isOffered("plg_lister_look"));
    yield* tools.unregisterPlugin(lister);
    assert.isFalse(tools.isOffered("plg_lister_look"));
  }).pipe(Effect.provide(PluginMcpTools.layer)),
);
