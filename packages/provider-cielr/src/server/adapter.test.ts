// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ModelSelection,
  ProviderInstanceId,
  ProviderSessionId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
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
      assert.deepEqual(writes, ["model=gpt-6-luna", "mode=full"]);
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
