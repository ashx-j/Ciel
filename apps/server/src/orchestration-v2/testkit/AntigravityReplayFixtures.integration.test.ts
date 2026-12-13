import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderReplayEntry,
  type ProviderReplayTranscript,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import { AntigravityOrchestratorReplayHarness } from "../Adapters/AntigravityAdapterV2.testkit.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as Orchestrator from "../Orchestrator.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { materializeFixtureInput, SIMPLE_PROMPT } from "./fixtures/shared.ts";
import { itRunsReplayFixtures, runReplayFixture } from "./ProviderReplayFixtures.ts";
import { layerProviderReplay } from "./ProviderReplayHarness.ts";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const SESSION_ID = "antigravity-replay-session-1";
const ACCEPTED_MODEL = "replay-model-a";
const REJECTED_MODEL = "replay-model-b";

const MODEL_OPTIONS = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: ACCEPTED_MODEL,
    options: [
      { value: ACCEPTED_MODEL, name: "Model A" },
      { value: REJECTED_MODEL, name: "Model B" },
    ],
  },
];

/** Frames through `session/new`, as `agy acp` before 1.5.0 answers them. */
const sessionOpenEntries: ReadonlyArray<ProviderReplayEntry> = [
  {
    type: "expect_outbound",
    label: "initialize",
    frame: {
      kind: "request",
      method: "initialize",
      params: {
        protocolVersion: 2,
        info: "<any>",
        capabilities: "<any>",
        clientCapabilities: "<any>",
        clientInfo: "<any>",
      },
    },
  },
  {
    type: "emit_inbound",
    label: "initialized",
    frame: {
      kind: "response",
      method: "initialize",
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true, sse: true },
          promptCapabilities: { audio: false, embeddedContext: true, image: false },
        },
        authMethods: [{ id: "oauth-personal", name: "Sign in with Google" }],
        agentInfo: { name: "antigravity-replay", version: "1.4.0" },
      },
    },
  },
  {
    type: "expect_outbound",
    label: "authenticate",
    frame: { kind: "request", method: "authenticate", params: { methodId: "oauth-personal" } },
  },
  {
    type: "emit_inbound",
    label: "authenticated",
    frame: { kind: "response", method: "authenticate", result: {} },
  },
  {
    type: "expect_outbound",
    label: "session.new",
    frame: {
      kind: "request",
      method: "session/new",
      params: { cwd: "<workspace>", mcpServers: "<any>" },
    },
  },
  {
    type: "emit_inbound",
    label: "session.created",
    frame: {
      kind: "response",
      method: "session/new",
      result: {
        sessionId: SESSION_ID,
        configOptions: MODEL_OPTIONS,
      },
    },
  },
];

const setConfigOption = (configId: string, value: string): ReadonlyArray<ProviderReplayEntry> => [
  {
    type: "expect_outbound",
    label: `session.set_${configId}`,
    frame: {
      kind: "request",
      method: "session/set_config_option",
      params: { sessionId: SESSION_ID, configId, value },
    },
  },
  {
    type: "emit_inbound",
    label: `session.${configId}_set`,
    // The agent answers with its full option set, so the model list survives the write.
    frame: {
      kind: "response",
      method: "session/set_config_option",
      result: { configOptions: MODEL_OPTIONS },
    },
  },
];

const firstTurnEntries: ReadonlyArray<ProviderReplayEntry> = [
  {
    type: "expect_outbound",
    label: "session.prompt",
    frame: {
      kind: "request",
      method: "session/prompt",
      params: {
        sessionId: SESSION_ID,
        prompt: [
          {
            type: "text",
            text: `<t3_code_instructions>\n<any>\n</t3_code_instructions>\n\n<user_request>\n${SIMPLE_PROMPT}\n</user_request>`,
          },
        ],
      },
    },
  },
  {
    type: "emit_inbound",
    label: "assistant",
    frame: {
      kind: "notification",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "fixture simple ok" },
        },
      },
    },
  },
  {
    type: "emit_inbound",
    label: "usage",
    frame: {
      kind: "notification",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: { sessionUpdate: "usage_update", used: 9000, size: 1048576 },
      },
    },
  },
  {
    type: "emit_inbound",
    label: "prompt.completed",
    frame: { kind: "response", method: "session/prompt", result: { stopReason: "end_turn" } },
  },
];

describe("Antigravity replay fixtures", () => {
  it.effect.each([
    { name: "open", firstTurn: false, code: -32602 },
    { name: "switch", firstTurn: true, code: -32602 },
    { name: "authentication", firstTurn: false, code: -32000 },
  ])("preserves the ACP model-write $name failure through orchestration", (testCase) =>
    Effect.gen(function* () {
      const name = `acp_model_write_${testCase.name}`;
      const modelSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: REJECTED_MODEL,
      };
      const transcript = {
        provider: ANTIGRAVITY,
        protocol: "acp.ndjson-jsonrpc",
        version: "1",
        scenario: name,
        entries: [
          ...sessionOpenEntries,
          // The session already runs the first turn's model, so only the mode is written.
          ...(testCase.firstTurn ? [...setConfigOption("mode", "yolo"), ...firstTurnEntries] : []),
          {
            type: "expect_outbound",
            label: "session.set_model",
            frame: {
              kind: "request",
              method: "session/set_config_option",
              params: { sessionId: SESSION_ID, configId: "model", value: REJECTED_MODEL },
            },
          },
          {
            type: "emit_inbound",
            label: "session.set_model.rejected",
            frame: {
              kind: "response",
              method: "session/set_config_option",
              error: {
                code: testCase.code,
                message: testCase.code === -32602 ? "Invalid provider" : "Authentication required",
              },
            },
          },
        ],
      } satisfies ProviderReplayTranscript;
      const materialized = yield* materializeFixtureInput({
        scenario: name,
        fixtureInput: {
          steps: Array.from({ length: testCase.firstTurn ? 2 : 1 }, () => ({
            type: "message" as const,
            text: SIMPLE_PROMPT,
          })),
        },
        driver: ANTIGRAVITY,
        modelSelection: {
          ...modelSelection,
          model: testCase.firstTurn ? ACCEPTED_MODEL : REJECTED_MODEL,
        },
      });
      const scenario = {
        ...materialized,
        name,
        transcript: yield* AntigravityOrchestratorReplayHarness.decodeTranscript(
          materializeReplayTranscriptRuntimeInstructions(transcript, {
            driver: ANTIGRAVITY,
            model: ACCEPTED_MODEL,
          }),
        ),
        runtimePolicyOverride: { cwd: yield* checkpointWorkspace(name) },
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        if (testCase.firstTurn) yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
        for (const [index, command] of materialized.commands.entries()) {
          const isFirstTurn =
            testCase.firstTurn && command.type === "message.dispatch" && index === 1;
          yield* orchestrator.dispatch(
            command.type === "message.dispatch" && !isFirstTurn
              ? { ...command, modelSelection }
              : command,
          );
          if (isFirstTurn) {
            // Wait for the committed terminal event before switching models.
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) => event.type === "run.updated" && event.payload.status === "completed",
              ),
              Stream.runHead,
            );
          }
        }
        if (testCase.firstTurn) {
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) => event.type === "run.updated" && event.payload.status === "failed",
            ),
            Stream.runHead,
          );
        } else {
          // Failed opens retry on the outbox schedule. Advance to each recorded
          // deadline, draining effects instead of polling the projection.
          for (let attempt = 0; attempt < 10; attempt++) {
            yield* worker.drain();
            const next = yield* worker.nextClaimableAt();
            if (Option.isNone(next)) break;
            const now = yield* DateTime.now;
            yield* TestClock.adjust(
              Math.max(0, DateTime.toEpochMillis(next.value) - DateTime.toEpochMillis(now)),
            );
          }
        }
        const projection = yield* orchestrator.getThreadProjection(
          materialized.projectionThreadIds[0]!,
        );
        assert.deepEqual(
          projection.runs.map((run) => run.status),
          testCase.firstTurn ? ["completed", "failed"] : ["failed"],
        );
        const errors = projection.turnItems.filter((item) => item.type === "error");
        assert.lengthOf(errors, 1);
        assert.equal(errors[0]?.failure.class, "provider_error");
        assert.equal(
          errors[0]?.failure.message,
          testCase.code === -32602
            ? 'The agent did not accept the model "replay-model-b". Choose another model for this provider, then retry.'
            : "The provider needs you to sign in. Sign in from its provider settings or with its own CLI or app, then retry the turn.",
        );
      }).pipe(
        Effect.provide(
          layerProviderReplay(scenario, AntigravityOrchestratorReplayHarness, {
            runEffectWorker: false,
          }),
        ),
      );
    }).pipe(
      Effect.scoped,
      provideDeterministicTestRuntime,
      Effect.provide(Layer.merge(IdAllocator.layer, NodeServices.layer)),
    ),
  );

  itRunsReplayFixtures("antigravity", (input) =>
    runReplayFixture({ ...input, harness: AntigravityOrchestratorReplayHarness }),
  );
});
