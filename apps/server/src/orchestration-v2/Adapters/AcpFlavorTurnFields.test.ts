// Covers the optional flavor fields for agents that mark kept prompts, turn ends and turn ids:
// `promptKept`, `isTurnEndUpdate` and the runtime's `turnIdOf`, each set and unset.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  type ProviderReplayEntry,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  acpScopedNativeId,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
} from "@t3tools/provider-acp/server/adapter";
import { makeProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import * as DocumentText from "../../provider/DocumentText.ts";
import {
  decodeAcpReplayTranscript,
  holdGatedReplayLines,
  makeAcpReplayCompletenessAssertion,
  makeAcpReplayRuntime,
  makeTurnInput,
} from "./AcpAdapterV2.testkit.ts";

const DRIVER = ProviderDriverKind.make("acp-test");
const SESSION = "agent-session";

const layerTest = Layer.mergeAll(
  DocumentText.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

const request = (method: string): ProviderReplayEntry => ({
  type: "expect_outbound",
  frame: { kind: "request", method, params: "<any>" },
});
const response = (method: string, result: unknown): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: { kind: "response", method, result },
});
const update = (sessionUpdate: unknown, turnId?: string, label?: string): ProviderReplayEntry => ({
  type: "emit_inbound",
  ...(label === undefined ? {} : { label }),
  frame: {
    kind: "notification",
    method: "session/update",
    params: {
      sessionId: SESSION,
      update: sessionUpdate,
      ...(turnId === undefined ? {} : { _meta: { cielr: { turnId } } }),
    },
  },
});
const opening: ReadonlyArray<ProviderReplayEntry> = [
  request("initialize"),
  response("initialize", { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }),
  request("session/new"),
  response("session/new", { sessionId: SESSION }),
];

const cielrMeta = (meta: unknown): Record<string, unknown> | undefined => {
  if (typeof meta !== "object" || meta === null) return undefined;
  const cielr: unknown = Reflect.get(meta, "cielr");
  return typeof cielr === "object" && cielr !== null ? { ...cielr } : undefined;
};
// cielR's reading: `_meta.cielr.kept` on a result, `data.kept` on an error.
const cielrPromptKept: NonNullable<AcpAdapterV2Flavor["promptKept"]> = (outcome) => {
  const kept =
    "result" in outcome
      ? cielrMeta(outcome.result._meta)?.kept
      : outcome.error._tag === "AcpRequestError" &&
          typeof outcome.error.data === "object" &&
          outcome.error.data !== null
        ? Reflect.get(outcome.error.data, "kept")
        : undefined;
  return typeof kept === "boolean" ? kept : undefined;
};
const cielrTurnEnd = (notification: EffectAcpSchema.SessionNotification) =>
  cielrMeta(notification._meta)?.turnEnd === true;
const cielrTurnId = (notification: EffectAcpSchema.SessionNotification) => {
  const turnId = cielrMeta(notification._meta)?.turnId;
  return typeof turnId === "string" ? turnId : undefined;
};

const replayScriptPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL("../../../scripts/acp-replay-agent.ts", import.meta.url));
});

/** Opens a replay session of a test flavor and returns it with the prompts the adapter sent. */
const openReplaySession = Effect.fnUntraced(function* (input: {
  readonly scenario: string;
  readonly frames: ReadonlyArray<ProviderReplayEntry>;
  readonly flavor: Partial<AcpAdapterV2Flavor>;
  readonly continuationOffers?: Queue.Queue<void>;
  readonly cancelBehavior?: AcpSessionRuntime.AcpSessionRuntimeOptions["cancelBehavior"];
  /** Answers the prompts in order here instead of through the transcript. */
  readonly promptAnswers?: ReadonlyArray<Deferred.Deferred<EffectAcpSchema.PromptResponse>>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({
    prefix: `t3-acp-${input.scenario}-`,
  });
  const statusPath = path.join(directory, "status.json");
  const transcript = yield* decodeAcpReplayTranscript(
    {
      provider: DRIVER,
      protocol: "acp.ndjson-jsonrpc",
      version: "1",
      scenario: input.scenario,
      entries: [...opening, ...input.frames],
    },
    DRIVER,
  );
  const replayRuntime = makeAcpReplayRuntime({
    transcript,
    statusPath,
    fileSystem,
    scriptPath: yield* replayScriptPath,
    childProcessSpawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    ...(input.cancelBehavior === undefined ? {} : { cancelBehavior: input.cancelBehavior }),
  });
  const prompts: Array<ReadonlyArray<EffectAcpSchema.ContentBlock>> = [];
  const promptsSent = yield* Queue.unbounded<number>();
  const promptAnswers = input.promptAnswers;
  type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];
  let sessionUpdate: Parameters<Runtime["handleSessionUpdate"]>[0] | undefined;
  let onTermination: AcpSessionRuntime.AcpSessionRuntimeOptions["onTermination"];
  const instanceId = ProviderInstanceId.make(`acp-test-${input.scenario}`);
  const threadId = ThreadId.make(`thread-acp-${input.scenario}`);
  const continuationOffers = input.continuationOffers;
  const adapter = yield* makeAcpAdapterV2({
    instanceId,
    flavor: {
      driver: DRIVER,
      capabilities: AcpProviderCapabilitiesV2,
      ...input.flavor,
      makeRuntime: (runtimeInput) => {
        onTermination = runtimeInput.onTermination;
        return replayRuntime(runtimeInput).pipe(
          Effect.map((runtime): Runtime => ({
            ...runtime,
            handleSessionUpdate: (handler) =>
              Effect.sync(() => {
                sessionUpdate = handler;
              }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            prompt: (payload, options) =>
              Effect.gen(function* () {
                const index = prompts.push(payload.prompt) - 1;
                yield* Queue.offer(promptsSent, index);
                const answer = promptAnswers?.[index];
                if (answer === undefined) return yield* runtime.prompt(payload, options);
                if (options?.dispatched) yield* Deferred.succeed(options.dispatched, undefined);
                return yield* Deferred.await(answer);
              }),
          })),
        );
      },
    },
    selfInvocation: yield* resolveSelfInvocation(),
    ...(continuationOffers === undefined
      ? {}
      : { continuationRequests: { offer: () => Queue.offer(continuationOffers, undefined) } }),
  });
  const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: directory,
  });
  const modelSelection = { instanceId, model: "default" } as const;
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`provider-session-acp-${input.scenario}`),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerTurnId = (ordinal: number) =>
    idAllocator.derive.providerTurn({
      driver: DRIVER,
      nativeTurnId: acpScopedNativeId(instanceId, `${SESSION}:turn:${ordinal}`),
    });
  return {
    prompts,
    /** Takes the index of the next prompt the adapter sends. */
    nextPrompt: Queue.take(promptsSent),
    /** Starts turn `ordinal`; a `continuation` takes in the agent's own output. */
    startTurn: (
      ordinal: number,
      options: {
        readonly continuation?: boolean;
        readonly text?: string;
        readonly appContext?: ReadonlyArray<{ readonly key: string; readonly text: string }>;
      } = {},
    ) =>
      runtime.startTurn({
        ...makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          now,
          ordinal,
          ...(options.continuation === true
            ? {
                messageCreatedBy: "agent" as const,
                messageCreationSource: "provider" as const,
                messageText: "Background command ended.",
              }
            : { messageText: options.text ?? `request ${ordinal}` }),
        }),
        ...(options.appContext === undefined ? {} : { appContext: options.appContext }),
      }),
    steer: (ordinal: number, text: string) =>
      runtime.steerTurn({
        threadId,
        runId: RunId.make(`run:${threadId}:${ordinal}`),
        providerThread,
        providerTurnId: providerTurnId(ordinal),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`steer-${ordinal}`),
          text,
          attachments: [],
        },
      }),
    interrupt: (ordinal: number) =>
      runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId(ordinal) }),
    /** Releases the running tools that outlive their prompt, as `awaited: false` does. */
    releaseTools: Effect.suspend(() => {
      assert.isDefined(runtime.awaitBackgroundTasks);
      return runtime.awaitBackgroundTasks({ providerThread, taskIds: ["task"], awaited: false });
    }),
    /** The assistant text and terminal status of the turn that ends next. */
    nextTerminal: Effect.gen(function* () {
      let text = "";
      while (true) {
        const event = yield* Queue.take(events);
        if (event.type === "message.updated" && event.message.role === "assistant") {
          text += event.message.text;
        }
        if (event.type === "turn.terminal") return { status: event.status, text };
      }
    }),
    /** Delivers an update with no prompt open, as an agent that wakes by itself does. */
    agentUpdate: (
      next: EffectAcpSchema.SessionUpdate,
      meta?: Readonly<Record<string, string | boolean>>,
    ) =>
      Effect.suspend(() => {
        assert.isDefined(sessionUpdate);
        return sessionUpdate({
          sessionId: SESSION,
          update: next,
          ...(meta === undefined ? {} : { _meta: { cielr: meta } }),
        });
      }),
    /** Reports the agent's process as gone, as the runtime does when it exits. */
    agentExit: Effect.suspend(() => {
      assert.isDefined(onTermination);
      return onTermination(
        new EffectAcpErrors.AcpTransportError({
          detail: "The agent process exited.",
          cause: undefined,
        }),
      );
    }),
    assertTranscriptComplete: makeAcpReplayCompletenessAssertion(
      fileSystem,
      statusPath,
      transcript,
    ),
  };
});

const textOf = (blocks: ReadonlyArray<EffectAcpSchema.ContentBlock> | undefined) =>
  (blocks ?? []).map((block) => (block.type === "text" ? block.text : "")).join("\n");

describe("promptKept", () => {
  const cancelledKept = {
    type: "emit_inbound",
    frame: {
      kind: "response",
      method: "session/prompt",
      result: { stopReason: "cancelled", _meta: { cielr: { kept: true } } },
    },
  } satisfies ProviderReplayEntry;
  const failed = (kept: boolean) =>
    ({
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "session/prompt",
        error: {
          code: -32000,
          message: "The request does not fit.",
          data: { class: "context_overflow", message: "x", retryable: false, kept },
        },
      },
    }) satisfies ProviderReplayEntry;
  const endTurnNotKept = {
    type: "emit_inbound",
    frame: {
      kind: "response",
      method: "session/prompt",
      result: { stopReason: "end_turn", _meta: { cielr: { kept: false } } },
    },
  } satisfies ProviderReplayEntry;

  it.live.each([
    { name: "a cancelled prompt kept", first: cancelledKept, field: true, resent: false },
    { name: "a failed prompt kept", first: failed(true), field: true, resent: false },
    { name: "a failed prompt not kept", first: failed(false), field: true, resent: true },
    { name: "an ended prompt not kept", first: endTurnNotKept, field: true, resent: true },
    { name: "a cancelled prompt, field unset", first: cancelledKept, field: false, resent: true },
    { name: "a failed prompt kept, field unset", first: failed(true), field: false, resent: true },
  ])("after $name, the next prompt resends T3's notes: $resent", ({ first, field, resent }) =>
    Effect.gen(function* () {
      const session = yield* openReplaySession({
        scenario: "prompt-kept",
        frames: [
          request("session/prompt"),
          first,
          request("session/prompt"),
          response("session/prompt", { stopReason: "end_turn" }),
        ],
        flavor: field ? { promptKept: cielrPromptKept } : {},
      });
      yield* session.startTurn(1);
      yield* session.nextTerminal;
      yield* session.startTurn(2);
      assert.equal((yield* session.nextTerminal).status, "completed");
      const firstPrompt = textOf(session.prompts[0]);
      assert.include(firstPrompt, "<t3_code_instructions>");
      assert.include(firstPrompt, "<runtime_info>");
      const secondPrompt = textOf(session.prompts[1]);
      assert.equal(secondPrompt.includes("<t3_code_instructions>"), resent);
      assert.equal(secondPrompt.includes("<runtime_info>"), resent);
      yield* session.assertTranscriptComplete;
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.live.each([
    { field: true, resent: false },
    { field: false, resent: true },
  ])(
    "after a Stop the agent answers with a kept prompt, the next prompt resends app context: $resent",
    ({ field, resent }) =>
      Effect.gen(function* () {
        const session = yield* openReplaySession({
          scenario: "prompt-kept-stop",
          frames: [
            request("session/prompt"),
            {
              type: "expect_outbound",
              frame: { kind: "notification", method: "session/cancel", params: "<any>" },
            },
            cancelledKept,
            request("session/prompt"),
            response("session/prompt", { stopReason: "end_turn" }),
          ],
          flavor: field ? { promptKept: cielrPromptKept } : {},
          cancelBehavior: "wait-for-prompt",
        });
        const appContext = [{ key: "mcp_app_item-1", text: "APP_NOTE" }];
        yield* session.startTurn(1, { appContext });
        yield* session.nextPrompt;
        yield* session.interrupt(1);
        assert.equal((yield* session.nextTerminal).status, "interrupted");
        yield* session.startTurn(2, { appContext });
        assert.equal((yield* session.nextTerminal).status, "completed");
        assert.include(textOf(session.prompts[0]), "APP_NOTE");
        assert.equal(textOf(session.prompts[1]).includes("APP_NOTE"), resent);
        yield* session.assertTranscriptComplete;
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

const chunk = (text: string) =>
  ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  }) satisfies EffectAcpSchema.SessionUpdate;

describe("isTurnEndUpdate", () => {
  /** Opens a session whose agent wakes by itself after turn 1, and starts the wake run. */
  const openWakeRun = Effect.fnUntraced(function* (
    scenario: string,
    turnEndField: boolean,
    flavor: Partial<AcpAdapterV2Flavor> = {},
  ) {
    const continuationOffers = yield* Queue.unbounded<void>();
    const session = yield* openReplaySession({
      scenario,
      frames: [request("session/prompt"), response("session/prompt", { stopReason: "end_turn" })],
      flavor: {
        deferFinalizeForBackgroundWork: true,
        enablePostSettleContinuation: true,
        replyEndsWithUsageUpdate: true,
        isProviderWakeNotification: () => true,
        ...(turnEndField ? { isTurnEndUpdate: cielrTurnEnd } : {}),
        ...flavor,
      },
      continuationOffers,
    });
    yield* session.startTurn(1);
    assert.equal((yield* session.nextTerminal).status, "completed");
    yield* session.agentUpdate(chunk("WAKE_FIRST "), { turnId: "wake" });
    yield* Queue.take(continuationOffers);
    yield* session.startTurn(2, { continuation: true });
    return session;
  });

  it.effect.each([
    { field: true, settlesOn: "the marked update" },
    { field: false, settlesOn: "the first usage_update" },
  ])("settles a wake run on $settlesOn", ({ field }) =>
    Effect.gen(function* () {
      const session = yield* openWakeRun("turn-end", field);
      // A model request's usage, before the tools of its response run.
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 10, size: 100 },
        {
          turnId: "wake",
        },
      );
      yield* TestClock.adjust("3 seconds");
      if (!field) {
        const settled = yield* session.nextTerminal;
        assert.equal(settled.status, "completed");
        assert.include(settled.text, "WAKE_FIRST");
        return;
      }
      yield* session.agentUpdate(chunk("WAKE_SECOND"), { turnId: "wake" });
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 20, size: 100 },
        { turnId: "wake", turnEnd: true },
      );
      yield* TestClock.adjust("3 seconds");
      const settled = yield* session.nextTerminal;
      assert.equal(settled.status, "completed");
      assert.include(settled.text, "WAKE_FIRST");
      assert.include(settled.text, "WAKE_SECOND");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("settles a wake run whose turn end never arrives after 2 quiet minutes", () =>
    Effect.gen(function* () {
      const session = yield* openWakeRun("turn-end-missing", true);
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 10, size: 100 },
        {
          turnId: "wake",
        },
      );
      yield* TestClock.adjust("3 minutes");
      const settled = yield* session.nextTerminal;
      assert.equal(settled.status, "completed");
      assert.include(settled.text, "WAKE_FIRST");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("keeps a wake run open past 2 quiet minutes while a foreground tool runs", () =>
    Effect.gen(function* () {
      const session = yield* openWakeRun("turn-end-tool", true);
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 10, size: 100 },
        {
          turnId: "wake",
        },
      );
      yield* session.agentUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "test",
          title: "cargo test",
          kind: "execute",
          status: "pending",
        },
        { turnId: "wake" },
      );
      yield* session.agentUpdate(
        { sessionUpdate: "tool_call_update", toolCallId: "test", status: "in_progress" },
        { turnId: "wake" },
      );
      yield* TestClock.adjust("5 minutes");
      yield* session.agentUpdate(
        { sessionUpdate: "tool_call_update", toolCallId: "test", status: "completed" },
        { turnId: "wake" },
      );
      yield* session.agentUpdate(chunk("AFTER_TOOL"), { turnId: "wake" });
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 20, size: 100 },
        { turnId: "wake", turnEnd: true },
      );
      yield* TestClock.adjust("3 seconds");
      // A run that settled at the quiet limit would not hold the text sent after the tool.
      const settled = yield* session.nextTerminal;
      assert.equal(settled.status, "completed");
      assert.include(settled.text, "AFTER_TOOL");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("settles a wake run after 2 quiet minutes when its running tool was released", () =>
    Effect.gen(function* () {
      const session = yield* openWakeRun("turn-end-released", true, {
        toolOutlivesPrompt: () => true,
      });
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 10, size: 100 },
        { turnId: "wake" },
      );
      yield* session.agentUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "server",
          title: "dev server",
          kind: "execute",
          status: "in_progress",
        },
        { turnId: "wake" },
      );
      assert.deepEqual((yield* session.releaseTools).matched, ["task"]);
      yield* TestClock.adjust("3 minutes");
      const settled = yield* session.nextTerminal;
      assert.equal(settled.status, "completed");
      assert.include(settled.text, "WAKE_FIRST");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("fails a wake run held by a running tool when the agent exits", () =>
    Effect.gen(function* () {
      const session = yield* openWakeRun("turn-end-exit", true);
      yield* session.agentUpdate(
        { sessionUpdate: "usage_update", used: 10, size: 100 },
        { turnId: "wake" },
      );
      yield* session.agentUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "test",
          title: "cargo test",
          kind: "execute",
          status: "in_progress",
        },
        { turnId: "wake" },
      );
      yield* TestClock.adjust("3 minutes");
      yield* session.agentExit;
      assert.equal((yield* session.nextTerminal).status, "failed");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );
});

/** Sends the prompt's answer and the line after it in 1 chunk, as a pipe can deliver them. */
const answerJoinsNextLine = <E>(stdout: Stream.Stream<Uint8Array, E>) => {
  const encoder = new TextEncoder();
  let held = "";
  return stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.map((line) => {
      if (line.includes('"stopReason"')) {
        held = `${line}\n`;
        return "";
      }
      const lines = `${held}${line}\n`;
      held = "";
      return lines;
    }),
    Stream.filter((lines) => lines.length > 0),
    Stream.map((lines) => encoder.encode(lines)),
  );
};

describe("turnIdOf", () => {
  it.live.each([
    { field: true, wakeShown: true },
    { field: false, wakeShown: false },
  ])("after a drained cancel, shows a wake turn's text: $wakeShown", ({ field, wakeShown }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-turn-id-" });
      const statusPath = path.join(directory, "status.json");
      const transcript = yield* decodeAcpReplayTranscript(
        {
          provider: DRIVER,
          protocol: "acp.ndjson-jsonrpc",
          version: "1",
          scenario: "turn-id",
          entries: [
            ...opening,
            request("session/prompt"),
            update(chunk("CANCELLED_TURN "), "cancelled"),
            {
              type: "expect_outbound",
              frame: { kind: "notification", method: "session/cancel", params: "<any>" },
            },
            response("session/prompt", { stopReason: "cancelled" }),
            // Reaches the runtime with the answer, before the cancel drains.
            update(chunk("WAKE_EARLY "), "wake"),
            // Held until the cancel drained.
            update(chunk("WAKE_TEXT "), "wake", "late"),
            update(chunk("LATE_CHUNK "), "cancelled"),
            update(chunk("NO_TURN_ID ")),
            update({ sessionUpdate: "usage_update", used: 1, size: 0 }, "wake"),
          ],
        },
        DRIVER,
      );
      const gate = makeProviderReplayGate(["late"]);
      const runtime = yield* AcpSessionRuntime.make({
        spawn: {
          command: process.execPath,
          args: ["--experimental-strip-types", yield* replayScriptPath],
          cwd: directory,
          env: {
            ...process.env,
            T3_ACP_REPLAY_TRANSCRIPT: Buffer.from(JSON.stringify(transcript)).toString("base64"),
            T3_ACP_REPLAY_STATUS_PATH: statusPath,
            T3_ACP_REPLAY_WORKSPACE: directory,
          },
        },
        cwd: directory,
        clientInfo: { name: "t3-test", version: "0.0.0" },
        authMethodId: "replay",
        cancelBehavior: "wait-for-prompt",
        transformStdout: (stdout) =>
          answerJoinsNextLine(holdGatedReplayLines(transcript, gate)(stdout)),
        ...(field ? { turnIdOf: cielrTurnId } : {}),
      });
      const texts: Array<string> = [];
      const cancelledTurnSeen = yield* Deferred.make<void>();
      const usageSeen = yield* Deferred.make<void>();
      yield* runtime.getEvents().pipe(
        Stream.runForEach((event) => {
          if (event._tag === "EventStreamBarrier") {
            return Deferred.succeed(event.acknowledge, undefined);
          }
          if (event._tag === "ContentDelta") {
            texts.push(event.text);
            return Deferred.succeed(cancelledTurnSeen, undefined);
          }
          if (event._tag === "UsageUpdated") return Deferred.succeed(usageSeen, undefined);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* runtime.start();
      yield* runtime.prompt({ prompt: [{ type: "text", text: "run" }] }).pipe(Effect.forkScoped);
      yield* Deferred.await(cancelledTurnSeen);
      yield* runtime.cancel;
      gate.releaseAll();
      yield* Deferred.await(usageSeen);
      const text = texts.join("");
      assert.include(text, "CANCELLED_TURN");
      assert.notInclude(text, "LATE_CHUNK");
      assert.notInclude(text, "NO_TURN_ID");
      assert.equal(text.includes("WAKE_TEXT"), wakeShown);
      if (field) assert.include(text, "WAKE_EARLY");
      yield* makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live.each([
    { field: true, lateShown: false },
    { field: false, lateShown: true },
  ])("stopping a wake turn drops its late text: $field", ({ field, lateShown }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-wake-stop-" });
      const statusPath = path.join(directory, "status.json");
      const transcript = yield* decodeAcpReplayTranscript(
        {
          provider: DRIVER,
          protocol: "acp.ndjson-jsonrpc",
          version: "1",
          scenario: "wake-stop",
          entries: [
            ...opening,
            // A turn the agent started by itself: no prompt is open.
            update(chunk("WAKE_TEXT "), "wake", "wake"),
            {
              type: "expect_outbound",
              frame: { kind: "notification", method: "session/cancel", params: "<any>" },
            },
            // Already on the pipe when the cancel went out.
            update(chunk("LATE_WAKE "), "wake", "late"),
            update(chunk("NEXT_TURN "), "next"),
            update({ sessionUpdate: "usage_update", used: 1, size: 0 }, "next"),
          ],
        },
        DRIVER,
      );
      const gate = makeProviderReplayGate(["wake", "late"]);
      const runtime = yield* AcpSessionRuntime.make({
        spawn: {
          command: process.execPath,
          args: ["--experimental-strip-types", yield* replayScriptPath],
          cwd: directory,
          env: {
            ...process.env,
            T3_ACP_REPLAY_TRANSCRIPT: Buffer.from(JSON.stringify(transcript)).toString("base64"),
            T3_ACP_REPLAY_STATUS_PATH: statusPath,
            T3_ACP_REPLAY_WORKSPACE: directory,
          },
        },
        cwd: directory,
        clientInfo: { name: "t3-test", version: "0.0.0" },
        authMethodId: "replay",
        cancelBehavior: "wait-for-prompt",
        transformStdout: holdGatedReplayLines(transcript, gate),
        ...(field ? { turnIdOf: cielrTurnId } : {}),
      });
      const texts: Array<string> = [];
      const wakeSeen = yield* Deferred.make<void>();
      const usageSeen = yield* Deferred.make<void>();
      yield* runtime.getEvents().pipe(
        Stream.runForEach((event) => {
          if (event._tag === "EventStreamBarrier") {
            return Deferred.succeed(event.acknowledge, undefined);
          }
          if (event._tag === "ContentDelta") {
            texts.push(event.text);
            return Deferred.succeed(wakeSeen, undefined);
          }
          if (event._tag === "UsageUpdated") return Deferred.succeed(usageSeen, undefined);
          return Effect.void;
        }),
        Effect.forkScoped,
      );
      yield* runtime.start();
      // The session must be started before the agent's own turn reaches it.
      gate.release("wake");
      yield* Deferred.await(wakeSeen);
      yield* runtime.cancel;
      gate.release("late");
      yield* Deferred.await(usageSeen);
      const text = texts.join("");
      assert.include(text, "WAKE_TEXT");
      assert.include(text, "NEXT_TURN");
      assert.equal(text.includes("LATE_WAKE"), lateShown);
      yield* makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
