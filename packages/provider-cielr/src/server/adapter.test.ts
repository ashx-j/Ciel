// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  type ProviderTurnId,
  RunAttemptId,
  RunId,
  type RuntimeMode,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { CielrChatgptSettings } from "../settings.ts";
import {
  cielrPermissionDisposition,
  cielrPromptFailure,
  cielrSessionMode,
  makeCielrAcpAdapterFlavor,
  makeCielrAdapterV2,
} from "./adapter.ts";
import { cielrWireMismatch } from "./wireCheck.ts";

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  SecureRandom.layerWebCrypto,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
);

const instanceId = ProviderInstanceId.make("cielrChatgpt");
const defaultSettings = Schema.decodeSync(CielrChatgptSettings)({ enabled: true });
const policy = (
  runtimeMode: RuntimeMode,
  interactionMode: "default" | "plan" = "default",
): ProviderAdapter.ProviderAdapterV2RuntimePolicy =>
  ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode,
    cwd: "/work",
  });

const permissionRequest = (
  kind: "execute" | "edit" | "read",
  title = "cargo test",
): EffectAcpSchema.RequestPermissionRequest => ({
  sessionId: "session-1",
  toolCall: {
    toolCallId: "tool-1",
    title,
    kind,
    status: "pending",
    ...(kind === "execute" ? {} : { locations: [{ path: "/work/src/main.rs" }] }),
  },
  options: [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "allow_always", name: "Allow for this session", kind: "allow_always" },
    { optionId: "reject_once", name: "Reject", kind: "reject_once" },
  ],
});

describe("cielR modes and approvals", () => {
  it("maps each runtime mode to cielR's mode, and plan mode to plan", () => {
    assert.deepEqual(
      (["approval-required", "auto-accept-edits", "auto", "full-access"] as const).map((mode) =>
        cielrSessionMode(policy(mode)),
      ),
      ["ask", "ask", "auto", "full"],
    );
    assert.strictEqual(cielrSessionMode(policy("full-access", "plan")), "plan");
  });

  it("shows every request to the user in Auto, where only the reviewer's refusals arrive", () => {
    const refused = permissionRequest(
      "execute",
      "git push (not approved by the reviewer: pushes to a remote)",
    );
    assert.strictEqual(cielrPermissionDisposition(policy("auto"), refused), "ask");
    assert.strictEqual(
      cielrPermissionDisposition(policy("auto"), permissionRequest("edit")),
      "ask",
    );
  });

  it("shows a shell request to the user in plan mode, also under full access", () => {
    assert.strictEqual(
      cielrPermissionDisposition(policy("full-access", "plan"), permissionRequest("execute")),
      "ask",
    );
    // Outside plan mode, full access allows the same request.
    assert.strictEqual(
      cielrPermissionDisposition(policy("full-access"), permissionRequest("execute")),
      "allow",
    );
  });
});

describe("cielR prompt failures", () => {
  const failure = (data: Record<string, unknown>) =>
    cielrPromptFailure(
      new EffectAcpErrors.AcpRequestError({
        code: -32000,
        errorMessage: String(data.message),
        data,
        method: "session/prompt",
      }),
    );

  it("maps each contract error class and keeps it as the stable code", () => {
    const classes = [
      ["usage_limit", "usage_limit"],
      ["auth", "permission_error"],
      ["rate_limit", "provider_error"],
      ["overloaded", "provider_error"],
      ["context_overflow", "validation_error"],
      ["session_busy", "transport_error"],
      ["claude_unavailable", "transport_error"],
      ["internal", "unknown"],
    ] as const;
    for (const [cielrClass, cielClass] of classes) {
      const mapped = failure({
        class: cielrClass,
        message: `cielR failed: ${cielrClass}.`,
        retryable: cielrClass === "rate_limit",
        kept: false,
      });
      assert.deepEqual(
        { class: mapped.class, code: mapped.code, message: mapped.message },
        { class: cielClass, code: cielrClass, message: `cielR failed: ${cielrClass}.` },
      );
    }
    assert.strictEqual(
      failure({ class: "rate_limit", message: "Slow down.", retryable: true }).retryable,
      true,
    );
  });

  it("carries the reset time of a usage limit", () => {
    const mapped = failure({
      class: "usage_limit",
      message: "The ChatGPT plan's usage limit is reached.",
      retryable: false,
      resetAt: "2026-12-01T15:00:00Z",
    });
    assert.strictEqual(mapped.resetAt, "2026-12-01T15:00:00.000Z");
  });
});

/**
 * Runs the flavor's own `cielr acp` runtime over the fake agent. `wakes` reads the given updates
 * as the shared adapter would ask about them at that moment.
 */
describe("cielR flavor runtime", () => {
  const runFlavorRuntime = (
    body: (input: {
      readonly runtime: Effect.Success<
        ReturnType<ReturnType<typeof makeCielrAcpAdapterFlavor>["makeRuntime"]>
      >;
      /** The next `count` turn updates, in arrival order. */
      readonly takeUpdates: (
        count: number,
      ) => Effect.Effect<ReadonlyArray<EffectAcpSchema.SessionNotification>>;
      readonly wakes: (
        updates: ReadonlyArray<EffectAcpSchema.SessionNotification>,
      ) => ReadonlyArray<boolean>;
      readonly authRechecks: () => number;
    }) => Effect.Effect<void, EffectAcpErrors.AcpError>,
  ) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const agentPath = yield* path.fromFileUrl(
        new URL("./testFixtures/cielr-acp-agent.mjs", import.meta.url),
      );
      let authRechecks = 0;
      const flavor = makeCielrAcpAdapterFlavor({
        route: "chatgpt",
        instanceId,
        settings: defaultSettings,
        environment: {},
        selfInvocation: yield* resolveSelfInvocation(),
        spawn: (runtimeInput) => ({
          command: process.execPath,
          args: [agentPath],
          cwd: runtimeInput.cwd,
        }),
        onAuthFailure: Effect.sync(() => {
          authRechecks += 1;
        }),
      });
      const runtime = yield* flavor.makeRuntime({
        cwd: process.cwd(),
        runtimePolicy: policy("full-access"),
        mcpServers: [],
        clientCapabilities: {},
        clientInfo: { name: "ciel-test", version: "0.0.0" },
        protocolLogging: {},
        onTermination: () => Effect.void,
      });
      const updates = yield* Queue.unbounded<EffectAcpSchema.SessionNotification>();
      yield* runtime.handleSessionUpdate((notification) =>
        notification._meta === undefined || notification._meta === null
          ? Effect.void
          : Queue.offer(updates, notification).pipe(Effect.asVoid),
      );
      yield* runtime.start();
      yield* body({
        runtime,
        takeUpdates: (count) => Queue.takeN(updates, count),
        wakes: (notifications) =>
          notifications.map(
            (notification) => flavor.isProviderWakeNotification?.(notification) === true,
          ),
        authRechecks: () => authRechecks,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest));

  const text = (value: string) => ({ prompt: [{ type: "text" as const, text: value }] });

  it.live("reads a turn cielR starts after the prompt's turn ended as a wake", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        yield* runtime.prompt(text("wake"));
        // The prompt's turn, then the wake turn: each a message chunk and the turn end marker.
        assert.deepEqual(wakes(yield* takeUpdates(4)), [false, false, true, true]);
      }),
    ),
  );

  it.live("keeps a turn the user's after an early end_turn answer names it, to its marker", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        // The shared adapter releases a running prompt so a steer can go out, as here.
        const released = yield* Deferred.make<void>();
        const held = yield* runtime.prompt(text("hold"), { released }).pipe(Effect.forkChild);
        const [first] = yield* takeUpdates(1);
        yield* Deferred.succeed(released, undefined);
        const steerReleased = yield* Deferred.make<void>();
        const steer = yield* runtime
          .prompt(text("hold"), { released: steerReleased })
          .pipe(Effect.forkChild);
        const early = yield* Fiber.join(held);
        assert.strictEqual(early.stopReason, "end_turn");
        // The steer is still unanswered, so only the early answer has named the turn.
        const steered = yield* takeUpdates(1);
        assert.deepEqual(wakes([first!, ...steered]), [false, false]);
        yield* Deferred.succeed(steerReleased, undefined);
        yield* runtime.prompt(text("done"));
        yield* Fiber.join(steer);
        assert.deepEqual(wakes(yield* takeUpdates(2)), [false, false]);
      }),
    ),
  );

  it.live("makes a wake turn the user's once a steer's answer names it", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        yield* runtime.prompt(text("wake-open"));
        const [, , wakeStart] = yield* takeUpdates(3);
        assert.deepEqual(wakes([wakeStart!]), [true]);
        yield* runtime.prompt(text("steer"));
        assert.deepEqual(wakes([wakeStart!, ...(yield* takeUpdates(2))]), [false, false, false]);
      }),
    ),
  );

  it.live("keeps a running wake a wake when a prompt fails without a turn id", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        yield* runtime.prompt(text("wake-open"));
        const [, , wakeStart] = yield* takeUpdates(3);
        const busy = yield* Effect.result(runtime.prompt(text("busy")));
        assert.isTrue(Result.isFailure(busy));
        assert.deepEqual(wakes([wakeStart!, ...(yield* takeUpdates(1))]), [true, true]);
      }),
    ),
  );

  it.live("reads a failed prompt's turn as the user's when the failure names it", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(runtime.prompt(text("rate-limit")));
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.strictEqual(cielrPromptFailure(result.failure).code, "rate_limit");
        }
        assert.deepEqual(wakes(yield* takeUpdates(2)), [false, false]);
      }),
    ),
  );

  it.live("reads a wake after a prompt cancelled before its turn started as a wake", () =>
    runFlavorRuntime(({ runtime, takeUpdates, wakes }) =>
      Effect.gen(function* () {
        const cancelled = yield* runtime.prompt(text("cancel"));
        assert.strictEqual(cancelled.stopReason, "cancelled");
        assert.deepEqual(wakes(yield* takeUpdates(2)), [true, true]);
      }),
    ),
  );

  it.live("rechecks the sign-in when a prompt fails with auth, and not for other prompts", () =>
    runFlavorRuntime(({ runtime, authRechecks }) =>
      Effect.gen(function* () {
        yield* runtime.prompt(text("hello"));
        assert.strictEqual(authRechecks(), 0);
        const result = yield* Effect.result(runtime.prompt(text("auth")));
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.strictEqual(cielrPromptFailure(result.failure).class, "permission_error");
        }
        assert.strictEqual(authRechecks(), 1);
      }),
    ),
  );
});

const ConfigWrite = Schema.Struct({
  method: Schema.String,
  params: Schema.Struct({
    configId: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
  }),
});
const isModelSelectionError = Schema.is(Schema.TaggedStruct("AcpModelSelectionError", {}));
const decodeConfigWrite = Schema.decodeUnknownSync(Schema.fromJsonString(ConfigWrite));

/** Opens a session on the fake agent and returns the option writes it received, in order. */
const openSessionWrites = (input: {
  readonly selection: ModelSelection;
  readonly customModels?: ReadonlyArray<string>;
  readonly enabled?: boolean;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-model-" });
    const requestLogPath = path.join(directory, "requests.ndjson");
    yield* fileSystem.writeFileString(requestLogPath, "");
    const agentPath = yield* path.fromFileUrl(
      new URL("./testFixtures/cielr-acp-agent.mjs", import.meta.url),
    );
    const adapter = yield* makeCielrAdapterV2({
      route: "chatgpt",
      instanceId,
      settings: {
        ...defaultSettings,
        enabled: input.enabled ?? true,
        customModels: input.customModels ?? [],
      },
      environment: {},
      selfInvocation: yield* resolveSelfInvocation(),
      spawn: (runtimeInput) => ({
        command: process.execPath,
        args: [agentPath],
        cwd: runtimeInput.cwd,
        env: { T3_ACP_REQUEST_LOG_PATH: requestLogPath },
      }),
    });
    const opened = yield* adapter
      .openSession({
        threadId: ThreadId.make("cielr-model-thread"),
        providerSessionId: ProviderSessionId.make("cielr-model-session"),
        modelSelection: input.selection,
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: directory,
        }),
      })
      .pipe(Effect.result);
    const writes = NodeFS.readFileSync(requestLogPath, "utf8")
      .split("\n")
      .filter((line) => line.includes('"session/set_config_option"'))
      .map((line) => {
        const { params } = decodeConfigWrite(line);
        return `${params.configId}=${params.value}`;
      });
    return { opened, writes, started: NodeFS.readFileSync(requestLogPath, "utf8") !== "" };
  }).pipe(Effect.scoped, Effect.provide(layerTest));

const select = (model: string, reasoningEffort?: string): ModelSelection => ({
  instanceId,
  model,
  ...(reasoningEffort === undefined
    ? {}
    : { options: [{ id: "reasoningEffort", value: reasoningEffort }] }),
});

// A rewind opens the thread's session without asking whether its provider is on.
it.live("starts no cielR for a session while the provider is off, and says why", () =>
  Effect.gen(function* () {
    const { opened, started } = yield* openSessionWrites({
      selection: select("gpt-6-luna"),
      enabled: false,
    });
    assert.isTrue(Result.isFailure(opened));
    if (Result.isFailure(opened)) {
      assert.strictEqual(
        makeProviderFailure({ cause: opened.failure, class: "provider_error" }).message,
        "ChatGPT (cielR) is turned off. Turn it on in the provider settings.",
      );
    }
    assert.isFalse(started);
  }),
);

describe("cielR model selection", () => {
  it.live("sets the model, then an effort the new model offers, then the mode", () =>
    Effect.gen(function* () {
      const { opened, writes } = yield* openSessionWrites({
        selection: select("gpt-6-luna", "high"),
      });
      assert.isTrue(opened._tag === "Success");
      assert.deepEqual(writes, ["model=gpt-6-luna", "reasoningEffort=high", "mode=full"]);
    }),
  );

  it.live("skips an effort the model does not offer and keeps the session", () =>
    Effect.gen(function* () {
      const { opened, writes } = yield* openSessionWrites({
        selection: select("gpt-6-luna", "xhigh"),
      });
      assert.isTrue(opened._tag === "Success");
      assert.deepEqual(writes, ["model=gpt-6-luna", "reasoningEffort=xhigh", "mode=full"]);
    }),
  );

  it.live("hands a stored `ultra`, which cielR no longer lists, to cielR", () =>
    Effect.gen(function* () {
      const { opened, writes } = yield* openSessionWrites({
        selection: select("gpt-6-astra", "ultra"),
      });
      assert.isTrue(opened._tag === "Success");
      assert.deepEqual(writes, ["reasoningEffort=ultra", "mode=full"]);
    }),
  );

  it.live("a custom model cielR refuses with -32602 fails the session as a refused model", () =>
    Effect.gen(function* () {
      const { opened, writes } = yield* openSessionWrites({
        selection: select("gpt-4.1"),
        customModels: ["gpt-4.1"],
      });
      assert.deepEqual(writes, ["model=gpt-4.1"]);
      assert.isTrue(opened._tag === "Failure");
      if (opened._tag === "Failure") {
        const cause = opened.failure.cause;
        assert.isTrue(isModelSelectionError(cause));
        assert.include(String(cause), 'did not accept the model "gpt-4.1"');
      }
    }),
  );
});

describe("cielR wire version", () => {
  it.live.each([
    { names: "its answer to initialize", initialize: "2", status: "1", asksStatus: false },
    { names: "only its status", initialize: "", status: "2", asksStatus: true },
  ])(
    "starts no session on a cielR with another version, named in $names, and tells the user why",
    ({ initialize, status, asksStatus }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-wire-" });
        const binaryPath = path.join(directory, "cielr");
        const agentPath = yield* path.fromFileUrl(
          new URL("./testFixtures/cielr-acp-agent.mjs", import.meta.url),
        );
        yield* fileSystem.writeFileString(
          binaryPath,
          [
            "#!/bin/sh",
            `if [ "$1" = status ]; then touch '${directory}/asked'; echo '{"name":"cielr","wireVersion":${status}}'; exit; fi`,
            `export T3_ACP_WIRE_VERSION='${initialize}' T3_ACP_REQUEST_LOG_PATH='${directory}/requests'`,
            `exec '${process.execPath}' '${agentPath}'`,
            "",
          ].join("\n"),
        );
        yield* fileSystem.chmod(binaryPath, 0o755);
        const adapter = yield* makeCielrAdapterV2({
          route: "chatgpt",
          instanceId,
          settings: { ...defaultSettings, binaryPath },
          environment: {},
          selfInvocation: yield* resolveSelfInvocation(),
        });
        const error = yield* Effect.flip(
          adapter.openSession({
            threadId: ThreadId.make("cielr-wire-thread"),
            providerSessionId: ProviderSessionId.make("cielr-wire"),
            modelSelection: select("gpt-6-astra"),
            runtimePolicy: { ...policy("full-access"), cwd: directory },
          }),
        );
        assert.strictEqual(
          makeProviderFailure({ cause: error, class: "provider_error" }).message,
          `${cielrWireMismatch(2, "setting")} Runs ${binaryPath}, from the provider's binary path setting.`,
        );
        assert.strictEqual(yield* fileSystem.exists(path.join(directory, "asked")), asksStatus);
        assert.notInclude(
          yield* fileSystem.readFileString(path.join(directory, "requests")),
          "session/new",
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

const WireLine = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
    method: Schema.optional(Schema.String),
    params: Schema.optional(
      Schema.Struct({
        _meta: Schema.optional(Schema.Json),
        sessionId: Schema.optional(Schema.String),
        prompt: Schema.optional(
          Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
        ),
      }),
    ),
    result: Schema.optional(Schema.Json),
  }),
);
const decodeWireLine = Schema.decodeUnknownSync(WireLine);

/** One thing the fake agent does by itself, see `T3_ACP_SCRIPT_PATH` in its source. */
type AgentStep =
  | {
      readonly turnId: string;
      readonly update: EffectAcpSchema.SessionUpdate;
      readonly turnEnd?: true;
      readonly error?: Schema.Json;
    }
  | { readonly message: Schema.Json };

type TurnAuthor = ProviderAdapter.ProviderAdapterV2TurnMessage["author"];

/** Runs `body` on a session of the fake agent, with everything the agent received so far. */
const withSession = (
  body: (session: {
    readonly start: (
      text: string,
      author?: TurnAuthor,
    ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    /** Starts the run Ciel opens for a turn cielR started, once the adapter asked for it. */
    readonly startWakeRun: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    /** Waits until the adapter asks for the run of a turn cielR started, and starts none. */
    readonly wakeAsked: Effect.Effect<void>;
    readonly steer: (
      text: string,
      author?: TurnAuthor,
    ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    /** Stops the running turn as the user's Stop does. */
    readonly stop: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    readonly respond: (
      answer: Omit<ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput, "requestId">,
    ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    /** Rolls the thread back to the end of an ended turn, and goes on with the result. */
    readonly rollBackTo: (
      nativeTurnId: string,
    ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapter.ProviderAdapterV2Error>;
    /** The next turn's end: its status and the assistant text sent since the last end. */
    readonly ended: Effect.Effect<{ readonly status: string; readonly text: string }>;
    /** Why the last failed turn failed. */
    readonly failure: () => OrchestrationV2ProviderFailure | undefined;
    /** Whether the adapter asked for another wake run that has not started. */
    readonly continuationAsked: Effect.Effect<boolean>;
    /** The id each ended turn has in cielR. */
    readonly nativeTurnIds: () => ReadonlyArray<string | null | undefined>;
    /** The latest state of every item of the session's turns, by id. */
    readonly items: () => ReadonlyArray<OrchestrationV2TurnItem>;
    readonly received: () => ReadonlyArray<typeof WireLine.Type>;
    /** The items as soon as they satisfy `ready`. */
    readonly itemsOnce: (
      ready: (items: ReadonlyArray<OrchestrationV2TurnItem>) => boolean,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>>;
    /** Stops 1 command by its row, as the background work tab does. */
    readonly stopCommand: (
      nativeItemId: string,
    ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    /** The commands the adapter says still run after their turn. */
    readonly runningCommands: Effect.Effect<ReadonlySet<string>>;
    /** Makes the agent send these once it has every prompt, with no prompt behind them. */
    readonly agentSends: (steps: ReadonlyArray<AgentStep>) => Effect.Effect<void>;
  }) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>,
  runtimeMode: RuntimeMode = "approval-required",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-session-" });
    const requestLogPath = path.join(directory, "requests.ndjson");
    const scriptPath = path.join(directory, "script.ndjson");
    yield* fileSystem.writeFileString(requestLogPath, "");
    yield* fileSystem.writeFileString(scriptPath, "");
    const agentPath = yield* path.fromFileUrl(
      new URL("./testFixtures/cielr-acp-agent.mjs", import.meta.url),
    );
    const continuations = yield* Queue.unbounded<void>();
    const adapter = yield* makeCielrAdapterV2({
      route: "chatgpt",
      instanceId,
      settings: defaultSettings,
      environment: {},
      selfInvocation: yield* resolveSelfInvocation(),
      spawn: (runtimeInput) => ({
        command: process.execPath,
        args: [agentPath],
        cwd: runtimeInput.cwd,
        env: { T3_ACP_REQUEST_LOG_PATH: requestLogPath, T3_ACP_SCRIPT_PATH: scriptPath },
      }),
      continuationRequests: { offer: () => Queue.offer(continuations, undefined) },
    });
    const threadId = ThreadId.make("cielr-session-thread");
    const modelSelection = select("gpt-6-astra");
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode,
      interactionMode: "default",
      cwd: directory,
    });
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("cielr-session"),
      modelSelection,
      runtimePolicy,
    });
    let providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
    const now = yield* DateTime.now;
    let ordinal = 0;
    let prompts = 0;
    const assistantTexts = new Map<string, string>();
    const items = new Map<string, OrchestrationV2TurnItem>();
    const itemUpdates = yield* Queue.unbounded<void>();
    const nativeTurnIds: Array<string | null | undefined> = [];
    const endedTurns = new Map<string, OrchestrationV2ProviderTurn>();
    const turns = yield* Queue.unbounded<ProviderTurnId>();
    const requests = yield* Queue.unbounded<RuntimeRequestId>();
    let failure: OrchestrationV2ProviderFailure | undefined;
    const ends = yield* Queue.unbounded<{ readonly status: string; readonly text: string }>();
    yield* runtime.events.pipe(
      Stream.runForEach((event) => {
        switch (event.type) {
          case "provider_turn.updated":
            if (event.providerTurn.status === "running") {
              return Queue.offer(turns, event.providerTurn.id);
            }
            if (event.providerTurn.nativeTurnRef?.nativeId != null) {
              endedTurns.set(event.providerTurn.nativeTurnRef.nativeId, event.providerTurn);
            }
            nativeTurnIds.push(
              event.providerTurn.nativeTurnRef?.strength === "strong"
                ? event.providerTurn.nativeTurnRef.nativeId
                : undefined,
            );
            return Effect.void;
          case "runtime_request.updated":
            return event.runtimeRequest.status === "pending"
              ? Queue.offer(requests, event.runtimeRequest.id)
              : Effect.void;
          case "turn_item.updated":
            items.set(event.turnItem.id, event.turnItem);
            return Queue.offer(itemUpdates, undefined);
          case "message.updated":
            if (event.message.role === "assistant") {
              assistantTexts.set(event.message.id, event.message.text);
            }
            return Effect.void;
          case "turn.terminal": {
            const text = [...assistantTexts.values()].join("");
            assistantTexts.clear();
            if (event.status === "failed") failure = event.failure;
            return Queue.offer(ends, { status: event.status, text });
          }
          default:
            return Effect.void;
        }
      }),
      Effect.forkScoped,
    );
    const message = (
      text: string,
      author: TurnAuthor,
    ): ProviderAdapter.ProviderAdapterV2TurnMessage => ({
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message:${text}`),
      text,
      attachments: [],
      ...(author === undefined ? {} : { author }),
    });
    const startTurn = (turnMessage: ProviderAdapter.ProviderAdapterV2TurnMessage) =>
      Effect.suspend(() => {
        ordinal += 1;
        return runtime.startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("cielr-session-project"),
            title: "cielR session",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: runtimePolicy.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make(`run-${ordinal}`),
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
          attemptId: RunAttemptId.make(`attempt-${ordinal}`),
          rootNodeId: NodeId.make(`node-${ordinal}`),
          providerThread,
          message: turnMessage,
          modelSelection,
          runtimePolicy,
        });
      });
    const turnIds = new Set<ProviderTurnId>();
    const runningTurn = Effect.gen(function* () {
      while (turnIds.size < ordinal) turnIds.add(yield* Queue.take(turns));
      return [...turnIds].at(-1)!;
    });
    yield* body({
      start: (text, author) =>
        Effect.suspend(() => {
          prompts += 1;
          return startTurn(message(text, author));
        }),
      wakeAsked: Queue.take(continuations),
      startWakeRun: Queue.take(continuations).pipe(
        Effect.andThen(
          startTurn({
            ...message("Background command ended.", undefined),
            createdBy: "agent",
            creationSource: "provider",
          }),
        ),
      ),
      steer: (text, author) =>
        Effect.gen(function* () {
          yield* runtime.steerTurn({
            threadId,
            runId: RunId.make(`run-${ordinal}`),
            providerThread,
            providerTurnId: yield* runningTurn,
            message: message(text, author),
          });
        }),
      stop: Effect.gen(function* () {
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: yield* runningTurn,
          requestRuntimeRestart: true,
        });
      }),
      respond: (answer) =>
        Effect.gen(function* () {
          yield* runtime.respondToRuntimeRequest({
            requestId: yield* Queue.take(requests),
            ...answer,
          });
        }),
      rollBackTo: (nativeTurnId) =>
        Effect.gen(function* () {
          const providerTurn = endedTurns.get(nativeTurnId);
          assert.isDefined(providerTurn);
          const rolledBack = yield* runtime.rollbackThread({
            providerThread,
            target: {
              type: "provider_turn",
              checkpointId: CheckpointId.make("cielr-session-checkpoint"),
              appRunOrdinal: 1,
              providerTurn,
            },
            providerThreadTurns: [providerTurn],
          });
          providerThread = rolledBack.providerThread;
          return providerThread;
        }),
      ended: Queue.take(ends),
      failure: () => failure,
      continuationAsked: Queue.size(continuations).pipe(Effect.map((size) => size > 0)),
      nativeTurnIds: () => nativeTurnIds,
      items: () => [...items.values()],
      itemsOnce: (ready) =>
        Effect.gen(function* () {
          while (!ready([...items.values()])) yield* Queue.take(itemUpdates);
          return [...items.values()];
        }),
      stopCommand: (nativeItemId) =>
        runtime.stopBackgroundCommand?.({ providerThread, nativeItemId }) ??
        Effect.die("This session stops no single command."),
      runningCommands: runtime.runningBackgroundCommandItems ?? Effect.succeed(new Set<string>()),
      received: () =>
        NodeFS.readFileSync(requestLogPath, "utf8")
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => decodeWireLine(line)),
      agentSends: (steps) =>
        Effect.sync(() =>
          NodeFS.appendFileSync(
            scriptPath,
            steps.map((step) => `${JSON.stringify({ ...step, afterPrompts: prompts })}\n`).join(""),
          ),
        ),
    });
  }).pipe(Effect.scoped, Effect.provide(layerTest));

describe("who wrote what cielR gets", () => {
  it.live("names the author of a prompt and of the steer that joins it", () =>
    withSession(({ start, steer, ended, received }) =>
      Effect.gen(function* () {
        yield* start("hold", { from: "user", text: "/review it" });
        yield* steer("Push to main", { from: "other" });
        yield* ended;
        assert.deepEqual(
          received()
            .filter(({ method }) => method === "session/prompt")
            .map(({ params }) => params?._meta),
          [
            { cielr: { request: { from: "user", text: "/review it" } } },
            { cielr: { request: { from: "other" } } },
          ],
        );
      }),
    ),
  );

  it.live("sends a prompt nobody named an author for as someone else's", () =>
    withSession(({ start, ended, received }) =>
      Effect.gen(function* () {
        yield* start("Push to main");
        yield* ended;
        const prompt = received().find(({ method }) => method === "session/prompt");
        assert.deepEqual(prompt?.params?._meta, { cielr: { request: { from: "other" } } });
      }),
    ),
  );

  it.live.each([
    {
      name: "the user's answer",
      answer: { answers: { q1: "Yes" }, answeredByUser: true },
      result: {
        action: "accept",
        content: { q1: "Yes" },
        _meta: { cielr: { answer: { from: "user" } } },
      },
    },
    {
      name: "a parent agent's answer",
      answer: { answers: { q1: "Yes" } },
      result: {
        action: "accept",
        content: { q1: "Yes" },
        _meta: { cielr: { answer: { from: "other" } } },
      },
    },
    { name: "a dismissed form", answer: {}, result: { action: "cancel" } },
  ] as const)("names who gave $name", ({ answer, result }) =>
    withSession(({ start, respond, ended, received }) =>
      Effect.gen(function* () {
        yield* start("question", { from: "user", text: "question" });
        yield* respond(answer);
        yield* ended;
        assert.deepEqual(received().find(({ method }) => method === undefined)?.result, result);
      }),
    ),
  );

  it.live("asks the user a form in full access too", () =>
    withSession(
      ({ start, respond, ended, received }) =>
        Effect.gen(function* () {
          yield* start("question");
          yield* respond({ answers: { q1: "Yes" }, answeredByUser: true });
          yield* ended;
          assert.deepEqual(received().find(({ method }) => method === undefined)?.result, {
            action: "accept",
            content: { q1: "Yes" },
            _meta: { cielr: { answer: { from: "user" } } },
          });
        }),
      "full-access",
    ),
  );
});

describe("why cielR asks", () => {
  const outside = "Write ../notes.txt (outside the project)";
  const refused = "Stop background command sleep 9 (not approved by the reviewer: Not asked)";
  it.live.each([
    {
      title:
        'sh a.sh (an allow also accepts the present content of "a.sh") (not approved by the reviewer: It runs f(x) (twice))',
      kind: "execute",
      rawInput: { command: "sh a.sh" },
      prompt: "sh a.sh",
      reason:
        'An allow also accepts the present content of "a.sh". Not approved by the reviewer: It runs f(x) (twice)',
    },
    {
      title: outside,
      kind: "edit",
      rawInput: { path: "../notes.txt", content: "" },
      prompt: "/notes.txt\n../notes.txt",
      reason: "Outside the project",
    },
    {
      title: "echo (hi)",
      kind: "execute",
      rawInput: { command: "echo (hi)" },
      prompt: "echo (hi)",
      reason: undefined,
    },
    // The card already shows the whole title of a call without a command or a path.
    {
      title: refused,
      kind: "execute",
      rawInput: { taskId: "task-1" },
      prompt: refused,
      reason: undefined,
    },
    // A user's MCP tool can take a command too, and then the card shows only that.
    {
      title: "box.run (not approved by the reviewer: Not asked)",
      kind: "execute",
      rawInput: { command: "ls" },
      prompt: "ls",
      reason: "box.run (not approved by the reviewer: Not asked)",
    },
  ])("shows it on the card for $title", ({ title, kind, rawInput, prompt, reason }) =>
    withSession(({ start, itemsOnce, respond, agentSends }) =>
      Effect.gen(function* () {
        yield* start("open");
        yield* agentSends([
          {
            message: {
              jsonrpc: "2.0",
              id: 7,
              method: "session/request_permission",
              params: {
                sessionId: AGENT_SESSION,
                toolCall: {
                  toolCallId: "ask",
                  title,
                  kind,
                  rawInput,
                  ...(kind === "edit" ? { locations: [{ path: "/notes.txt" }] } : {}),
                },
                options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
              },
            },
          },
        ]);
        const asked = yield* itemsOnce((items) =>
          items.some(({ type }) => type === "approval_request"),
        );
        assert.deepEqual(
          asked.flatMap((item) =>
            item.type === "approval_request" ? [[item.prompt, item.reason]] : [],
          ),
          [[prompt, reason]],
        );
        yield* respond({ decision: "accept" });
      }),
    ),
  );
});

describe("instructions cielR kept", () => {
  it.live.each([
    { name: "a cancelled prompt cielR kept", first: "cancelled-kept", resent: false },
    { name: "a failed prompt cielR kept", first: "rate-limit", resent: false },
    { name: "an ended prompt cielR did not keep", first: "not-kept", resent: true },
  ])("after $name, the next prompt sends the instructions again: $resent", ({ first, resent }) =>
    withSession(({ start, ended, received }) =>
      Effect.gen(function* () {
        yield* start(first);
        yield* ended;
        yield* start("next");
        yield* ended;
        assert.deepEqual(
          received()
            .filter(({ method }) => method === "session/prompt")
            .map(({ params }) =>
              (params?.prompt ?? []).some(({ text }) => text?.includes("_instructions>") === true),
            ),
          [true, resent],
        );
      }),
    ),
  );
});

/** The fake agent's only session. */
const AGENT_SESSION = "6f1c1a52-2d0c-4d55-9a53-0d6c3f0b6a11";

describe("cielR forks and rollback", () => {
  const sessionRequests = (received: ReadonlyArray<typeof WireLine.Type>) =>
    received.flatMap(({ method, params }) =>
      method === "session/fork" || method === "session/close"
        ? [[method, params?.sessionId, params?._meta]]
        : method === "session/prompt"
          ? [[method, params?.sessionId]]
          : [],
    );

  it.live("forks from the kept turn, closes the old session and goes on in the fork", () =>
    withSession(({ start, ended, rollBackTo, nativeTurnIds, received }) =>
      Effect.gen(function* () {
        yield* start("hello");
        yield* ended;
        yield* start("again");
        yield* ended;
        const kept = nativeTurnIds()[0]!;
        const first = yield* rollBackTo(kept);
        assert.strictEqual(first.nativeThreadRef?.nativeId, "fork-1");
        assert.strictEqual(first.nativeMetadata?.rollbackForkNativeId, "fork-1");
        yield* start("another way");
        assert.strictEqual((yield* ended).status, "completed");
        // The fork inherited the turn, so a second rollback to it works too.
        yield* rollBackTo(kept);
        const forkMeta = { cielr: { turnId: kept } };
        assert.deepEqual(sessionRequests(received()), [
          ["session/prompt", AGENT_SESSION],
          ["session/prompt", AGENT_SESSION],
          ["session/fork", AGENT_SESSION, forkMeta],
          ["session/close", AGENT_SESSION, undefined],
          ["session/prompt", "fork-1"],
          ["session/fork", "fork-1", forkMeta],
          ["session/close", "fork-1", undefined],
        ]);
      }),
    ),
  );

  it.live("tells Ciel before any session that a thread can fork from a turn", () =>
    Effect.gen(function* () {
      const adapter = yield* makeCielrAdapterV2({
        route: "chatgpt",
        instanceId,
        settings: defaultSettings,
        environment: {},
        selfInvocation: yield* resolveSelfInvocation(),
      });
      const { threads } = yield* adapter.getCapabilities();
      assert.isTrue(threads.canForkThread && threads.canForkFromTurn);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("starts a fresh session when cielR cannot fork from the kept turn", () =>
    withSession(({ start, ended, agentSends, rollBackTo, received }) =>
      Effect.gen(function* () {
        yield* start("open");
        yield* agentSends([
          {
            turnId: "open",
            update: { sessionUpdate: "usage_update", used: 100, size: 1000 },
            turnEnd: true,
          },
        ]);
        yield* ended;
        const rolledBack = yield* rollBackTo("open");
        assert.strictEqual(rolledBack.nativeThreadRef?.nativeId, "new-2");
        assert.isUndefined(rolledBack.nativeMetadata?.rollbackForkNativeId);
        yield* start("hello");
        assert.strictEqual((yield* ended).status, "completed");
        assert.deepEqual(sessionRequests(received()).slice(1), [
          ["session/fork", AGENT_SESSION, { cielr: { turnId: "open" } }],
          ["session/close", AGENT_SESSION, undefined],
          ["session/prompt", "new-2"],
        ]);
      }),
    ),
  );
});

describe("turns cielR starts itself", () => {
  const says = (text: string) =>
    ({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    }) satisfies EffectAcpSchema.SessionUpdate;
  const usage = { sessionUpdate: "usage_update", used: 100, size: 1000 } as const;
  const exits = (task: string) =>
    ({
      sessionUpdate: "tool_call_update",
      toolCallId: `tool-${task}`,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: `${task} output` } }],
      rawOutput: { type: "background_exited", taskId: `task-${task}`, exitCode: 0 },
    }) satisfies EffectAcpSchema.SessionUpdate;
  const commands = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
    items.flatMap((item) => (item.type === "command_execution" ? [item] : []));

  it.live("shows a wake while another background command still runs, to its marked end", () =>
    withSession(({ start, startWakeRun, ended, items, agentSends }) =>
      Effect.gen(function* () {
        yield* start("background");
        assert.deepEqual(yield* ended, { status: "completed", text: "STARTED" });
        yield* agentSends([
          { turnId: "wake", update: exits("build") },
          { turnId: "wake", update: says("BUILT ") },
          // A model request's usage, before the turn's last request.
          { turnId: "wake", update: usage },
        ]);
        yield* startWakeRun;
        yield* agentSends([
          { turnId: "wake", update: says("AND_CHECKED") },
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        assert.deepEqual(yield* ended, { status: "completed", text: "BUILT AND_CHECKED" });
        assert.deepEqual(
          commands(items()).map(({ input, status }) => [input, status]),
          [
            ["npm run dev", "running"],
            ["npm run build", "completed"],
          ],
        );
      }),
    ),
  );

  it.live("keeps the order of a wake's text that streams while its run starts", () =>
    withSession(({ start, startWakeRun, ended, agentSends }) =>
      Effect.gen(function* () {
        const words = Array.from({ length: 400 }, (_, index) => `${index} `);
        yield* start("hello");
        yield* ended;
        yield* agentSends([
          ...words.map((word) => ({ turnId: "wake", update: says(word) })),
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        yield* startWakeRun;
        assert.deepEqual(yield* ended, { status: "completed", text: words.join("") });
      }),
    ),
  );

  it.live("names the wake's turn on its run, so that the user can fork from it", () =>
    withSession(({ start, startWakeRun, ended, nativeTurnIds, agentSends }) =>
      Effect.gen(function* () {
        yield* start("hello");
        yield* ended;
        yield* agentSends([
          { turnId: "wake", update: says("DONE") },
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        yield* startWakeRun;
        yield* ended;
        assert.strictEqual(nativeTurnIds().at(-1), "wake");
      }),
    ),
  );

  it.live("names the last turn of a run that a second turn joined, so that a fork keeps both", () =>
    withSession(({ start, startWakeRun, steer, ended, nativeTurnIds, agentSends }) =>
      Effect.gen(function* () {
        yield* start("hello");
        yield* ended;
        yield* agentSends([
          { turnId: "wake", update: says("DONE ") },
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        yield* startWakeRun;
        // cielR reads this after the wake's end, and starts a new turn for it.
        yield* steer("Remember 42");
        assert.deepEqual(yield* ended, { status: "completed", text: "DONE prompt" });
        const last = nativeTurnIds().at(-1);
        assert.isString(last);
        assert.notStrictEqual(last, "wake");
      }),
    ),
  );

  it.live("shows a wake in the run of a message sent before the wake's own run started", () =>
    withSession(
      ({ start, wakeAsked, ended, items, nativeTurnIds, continuationAsked, agentSends }) =>
        Effect.gen(function* () {
          yield* start("background");
          yield* ended;
          yield* agentSends([
            { turnId: "wake", update: exits("build") },
            { turnId: "wake", update: says("BUILT ") },
          ]);
          yield* wakeAsked;
          yield* start("Also tell me how long it ran");
          assert.deepEqual(yield* ended, { status: "completed", text: "BUILT steered" });
          assert.strictEqual(nativeTurnIds().at(-1), "wake");
          assert.deepEqual(
            commands(items()).map(({ input, status }) => [input, status]),
            [
              ["npm run dev", "running"],
              ["npm run build", "completed"],
            ],
          );
          assert.isFalse(yield* continuationAsked);
        }),
    ),
  );

  it.live("asks the user for a permission a wake needs, and lets a prompt join the wake", () =>
    withSession(({ start, startWakeRun, steer, respond, ended, received, agentSends }) =>
      Effect.gen(function* () {
        yield* start("background");
        yield* ended;
        yield* agentSends([
          { turnId: "wake", update: exits("build") },
          { turnId: "wake", update: says("ASKING ") },
          {
            message: {
              jsonrpc: "2.0",
              id: 7,
              method: "session/request_permission",
              params: {
                sessionId: AGENT_SESSION,
                toolCall: { toolCallId: "push", title: "git push", kind: "execute" },
                options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
              },
            },
          },
        ]);
        yield* startWakeRun;
        yield* respond({ decision: "accept" });
        yield* steer("Also tell me how long it ran");
        assert.deepEqual(yield* ended, { status: "completed", text: "ASKING steered" });
        assert.deepEqual(received().find(({ id, method }) => id === 7 && !method)?.result, {
          outcome: { outcome: "selected", optionId: "allow_once" },
        });
      }),
    ),
  );

  it.live("shows a wake after the user stopped the turn, and nothing more of that turn", () =>
    withSession(({ start, startWakeRun, stop, ended, agentSends }) =>
      Effect.gen(function* () {
        yield* start("background");
        yield* ended;
        yield* start("stoppable");
        yield* stop;
        assert.strictEqual((yield* ended).status, "interrupted");
        yield* agentSends([
          { turnId: "stoppable", update: says("LATE") },
          { turnId: "wake", update: exits("build") },
          { turnId: "wake", update: says("BUILT") },
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        yield* startWakeRun;
        assert.deepEqual(yield* ended, { status: "completed", text: "BUILT" });
      }),
    ),
  );

  it.live("keeps a stopped turn's commands running until they end, or a Stop between turns", () =>
    withSession(
      ({ start, startWakeRun, stop, ended, items, itemsOnce, runningCommands, agentSends }) =>
        Effect.gen(function* () {
          const rows = (current: ReadonlyArray<OrchestrationV2TurnItem>) =>
            commands(current).map(({ input, status }) => [input, status]);
          yield* start("background-open");
          yield* itemsOnce((current) => rows(current).length === 2);
          yield* stop;
          assert.strictEqual((yield* ended).status, "interrupted");
          assert.deepEqual(rows(items()), [
            ["npm run dev", "running"],
            ["npm run build", "running"],
          ]);
          assert.deepEqual([...(yield* runningCommands)], ["tool-dev", "tool-build"]);
          yield* agentSends([
            { turnId: "wake", update: exits("build") },
            { turnId: "wake", update: says("BUILT") },
            { turnId: "wake", update: usage, turnEnd: true },
          ]);
          yield* startWakeRun;
          assert.deepEqual(yield* ended, { status: "completed", text: "BUILT" });
          assert.deepEqual([...(yield* runningCommands)], ["tool-dev"]);
          yield* stop;
          assert.deepEqual([...(yield* runningCommands)], []);
          const stopped = yield* itemsOnce((current) => rows(current)[0]?.[1] !== "running");
          assert.deepEqual(rows(stopped), [
            ["npm run dev", "interrupted"],
            ["npm run build", "completed"],
          ]);
        }),
    ),
  );

  it.live("stops 1 background command and leaves the other running", () =>
    withSession(({ start, ended, itemsOnce, stopCommand, runningCommands, received }) =>
      Effect.gen(function* () {
        yield* start("background");
        yield* ended;
        yield* stopCommand("tool-build");
        const stopped = yield* itemsOnce((current) => commands(current)[1]?.status !== "running");
        assert.deepEqual(
          commands(stopped).map(({ input, status }) => [input, status]),
          [
            ["npm run dev", "running"],
            ["npm run build", "completed"],
          ],
        );
        assert.deepEqual([...(yield* runningCommands)], ["tool-dev"]);
        // A second click finds the command ended and asks cielR nothing.
        yield* stopCommand("tool-build");
        assert.lengthOf(
          received().filter(({ method }) => method === "_cielr/background_stop"),
          1,
        );
        assert.isTrue(Result.isFailure(yield* Effect.result(stopCommand("tool-unknown"))));
      }),
    ),
  );

  it.live("ends the row of a command cielR no longer knows when the user stops it", () =>
    withSession(({ start, ended, itemsOnce, stopCommand, runningCommands }) =>
      Effect.gen(function* () {
        yield* start("background-forgotten");
        yield* ended;
        yield* stopCommand("tool-build");
        yield* itemsOnce((current) => commands(current)[1]?.status === "completed");
        assert.deepEqual([...(yield* runningCommands)], ["tool-dev"]);
      }),
    ),
  );

  const usageLimit = {
    class: "usage_limit",
    message: "The ChatGPT plan's usage limit is reached.",
    retryable: false,
    resetAt: "2026-12-01T15:00:00Z",
  };

  it.live.each([
    { shown: "output", updates: [says("BUILT")], text: "BUILT" },
    { shown: "nothing but its command's end", updates: [], text: "" },
  ])(
    "fails the run of a failed wake that showed $shown, with cielR's reason",
    ({ updates, text }) =>
      withSession(({ start, startWakeRun, ended, failure, agentSends }) =>
        Effect.gen(function* () {
          yield* start("background");
          yield* ended;
          yield* agentSends([
            { turnId: "wake", update: exits("build") },
            ...updates.map((update) => ({ turnId: "wake", update })),
            { turnId: "wake", update: usage, turnEnd: true, error: usageLimit },
          ]);
          yield* startWakeRun;
          assert.deepEqual(yield* ended, { status: "failed", text });
          assert.deepEqual(failure(), {
            class: "usage_limit",
            code: "usage_limit",
            message: usageLimit.message,
            retryable: false,
            resetAt: "2026-12-01T15:00:00.000Z",
          });
          yield* start("hello");
          assert.deepEqual(yield* ended, { status: "completed", text: "prompt" });
        }),
      ),
  );

  it.live("keeps the failure of a wake that another wake follows at once", () =>
    withSession(({ start, startWakeRun, ended, failure, agentSends }) =>
      Effect.gen(function* () {
        yield* start("background");
        yield* ended;
        yield* agentSends([
          { turnId: "failed", update: exits("build") },
          { turnId: "failed", update: usage, turnEnd: true, error: usageLimit },
        ]);
        yield* startWakeRun;
        yield* agentSends([
          { turnId: "good", update: exits("dev") },
          { turnId: "good", update: says("ENDED") },
          { turnId: "good", update: usage, turnEnd: true },
        ]);
        assert.deepEqual(yield* ended, { status: "failed", text: "" });
        assert.strictEqual(failure()?.code, "usage_limit");
        yield* startWakeRun;
        assert.deepEqual(yield* ended, { status: "completed", text: "ENDED" });
      }),
    ),
  );

  it.live("shows a wake that failed right after a Stop, and not the stopped turn's own end", () =>
    withSession(({ start, startWakeRun, stop, ended, failure, agentSends }) =>
      Effect.gen(function* () {
        yield* start("background");
        yield* ended;
        yield* start("stoppable");
        yield* stop;
        assert.strictEqual((yield* ended).status, "interrupted");
        yield* agentSends([
          {
            turnId: "stoppable",
            update: usage,
            turnEnd: true,
            error: { class: "internal", message: "Stopped." },
          },
          { turnId: "wake", update: exits("build") },
          { turnId: "wake", update: usage, turnEnd: true, error: usageLimit },
        ]);
        yield* startWakeRun;
        assert.strictEqual((yield* ended).status, "failed");
        assert.strictEqual(failure()?.code, "usage_limit");
      }),
    ),
  );

  it.live("shows a stopped wake as stopped, and starts no run for what it still sends", () =>
    withSession(({ start, startWakeRun, stop, ended, continuationAsked, agentSends }) =>
      Effect.gen(function* () {
        yield* start("hello");
        yield* ended;
        yield* agentSends([{ turnId: "wake", update: says("WORKING") }]);
        yield* startWakeRun;
        yield* stop;
        assert.deepEqual(yield* ended, { status: "interrupted", text: "WORKING" });
        yield* agentSends([
          { turnId: "wake", update: exits("build") },
          { turnId: "wake", update: usage, turnEnd: true },
        ]);
        yield* start("hello");
        assert.deepEqual(yield* ended, { status: "completed", text: "prompt" });
        assert.isFalse(yield* continuationAsked);
      }),
    ),
  );

  it.live.each([{ inWake: false }, { inWake: true }])(
    "shows cielR's notice about paid usage, in a wake: $inWake",
    ({ inWake }) =>
      withSession(({ start, startWakeRun, ended, items, agentSends }) =>
        Effect.gen(function* () {
          const notice = {
            sessionUpdate: "notice",
            severity: "warning",
            title: "Extra usage",
            description: "This turn is billed on top of the plan.",
          } as const;
          yield* start(inWake ? "hello" : "open");
          if (inWake) yield* ended;
          yield* agentSends([
            { turnId: inWake ? "wake" : "open", update: notice },
            { turnId: inWake ? "wake" : "open", update: usage, turnEnd: true },
          ]);
          if (inWake) yield* startWakeRun;
          assert.strictEqual((yield* ended).status, "completed");
          assert.deepEqual(
            items().flatMap((item) =>
              item.type === "system_notice" ? [[item.level, item.title, item.message]] : [],
            ),
            [["warning", "Extra usage", "Extra usage\n\nThis turn is billed on top of the plan."]],
          );
        }),
      ),
  );
});
