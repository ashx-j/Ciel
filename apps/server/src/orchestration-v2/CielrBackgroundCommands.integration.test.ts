// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { CielrChatgptSettings } from "@t3tools/provider-cielr/settings";
import { cielrFakeAgentUrl, makeCielrAdapterV2 } from "@t3tools/provider-cielr/testing";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const settings = Schema.decodeSync(CielrChatgptSettings)({});
const instanceId = ProviderInstanceId.make("cielrChatgpt");
const modelSelection = { instanceId, model: "gpt-6-astra" };
const threadId = ThreadId.make("thread:cielr-background-commands");

const projectionOnce = Effect.fn("CielrBackgroundCommands.projectionOnce")(function* (
  ready: (projection: OrchestrationV2ThreadProjection) => boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const afterSequence = yield* eventSink.latestSequence();
  const current = yield* orchestrator.getThreadProjection(threadId);
  if (ready(current)) return current;
  const next = yield* eventSink.stream({ afterSequence }).pipe(
    Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    Stream.filter(ready),
    Stream.runHead,
  );
  return Option.getOrThrow(next);
});

const commands = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) =>
    item.type === "command_execution" ? [[item.input, item.status]] : [],
  );

it.live(
  "shows cielR's commands as running after a Stop, until they end or a Stop between turns",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* checkpointWorkspace("cielr-background-commands");
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-stop-" });
      const scriptPath = path.join(directory, "script.ndjson");
      yield* fileSystem.writeFileString(scriptPath, "");
      const agentPath = yield* path.fromFileUrl(cielrFakeAgentUrl);
      const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
        Effect.gen(function* () {
          const adapter = yield* makeCielrAdapterV2({
            route: "chatgpt",
            instanceId,
            settings,
            environment: {},
            selfInvocation: yield* resolveSelfInvocation(),
            spawn: (input) => ({
              command: process.execPath,
              args: [agentPath],
              cwd: input.cwd,
              env: { T3_ACP_SCRIPT_PATH: scriptPath },
            }),
            continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
          });
          return [adapter];
        }),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            TestProviderHost.layer().pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
            NodeServices.layer,
            NodeCrypto.layer,
            IdAllocator.layer,
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const stop = (id: string) =>
          orchestrator.dispatch({ type: "thread.stop", commandId: CommandId.make(id), threadId });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:cielr-background-commands"),
          title: "Background commands",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start"),
          threadId,
          messageId: MessageId.make("message:start"),
          text: "background-open",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* projectionOnce((projection) => commands(projection).length === 2);
        yield* stop("stop-turn");
        const stopped = yield* projectionOnce(
          (projection) => projection.runs[0]?.status === "interrupted",
        );
        assert.deepEqual(commands(stopped), [
          ["npm run dev", "running"],
          ["npm run build", "running"],
        ]);

        const wake = [
          {
            turnId: "wake",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tool-build",
              status: "completed",
              rawOutput: { type: "background_exited", taskId: "task-build", exitCode: 0 },
            },
          },
          {
            turnId: "wake",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "BUILT" },
            },
          },
          {
            turnId: "wake",
            turnEnd: true,
            update: { sessionUpdate: "usage_update", used: 100, size: 1000 },
          },
        ];
        NodeFS.appendFileSync(
          scriptPath,
          wake.map((step) => `${JSON.stringify({ ...step, afterPrompts: 1 })}\n`).join(""),
        );
        const woken = yield* projectionOnce(
          (projection) => projection.runs[1]?.status === "completed",
        );
        assert.deepEqual(commands(woken), [
          ["npm run dev", "running"],
          ["npm run build", "completed"],
        ]);

        yield* stop("stop-commands");
        const ended = yield* projectionOnce(
          (projection) => commands(projection)[0]?.[1] !== "running",
        );
        assert.deepEqual(commands(ended), [
          ["npm run dev", "interrupted"],
          ["npm run build", "completed"],
        ]);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry({ name: "cielr-background-commands" }, registry, {
            runContinuationWorker: true,
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
