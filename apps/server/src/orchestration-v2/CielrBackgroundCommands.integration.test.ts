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
  TurnItemId,
} from "@t3tools/contracts";
import { CielrChatgptSettings } from "@t3tools/provider-cielr/settings";
import { cielrFakeAgentUrl, makeCielrAdapterV2 } from "@t3tools/provider-cielr/testing";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const settings = Schema.decodeSync(CielrChatgptSettings)({ enabled: true });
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

/** The updates of a turn cielR starts by itself when a command ends. */
const wake = (task: string) => [
  {
    turnId: `wake-${task}`,
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: `tool-${task}`,
      status: "completed",
      rawOutput: { type: "background_exited", taskId: `task-${task}`, exitCode: 0 },
    },
  },
  {
    turnId: `wake-${task}`,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ENDED" } },
  },
  {
    turnId: `wake-${task}`,
    turnEnd: true,
    update: { sessionUpdate: "usage_update", used: 100, size: 1000 },
  },
];

const layerThreadManagement = ThreadManagementService.layer.pipe(
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
);

/**
 * Runs `body` on a thread whose first turn started 2 background commands. That turn stays open
 * for the text "background-open" and ends for "background".
 */
const withRunningCommands = <E>(
  body: (input: {
    /** Makes the fake agent send these updates by itself. */
    readonly agentSends: (steps: ReadonlyArray<object>) => void;
    readonly stop: (id: string) => ReturnType<Orchestrator.OrchestratorV2["Service"]["dispatch"]>;
    /** Retires the adapter, as the registry does when the user turns the provider off. */
    readonly turnOff: Effect.Effect<unknown>;
  }) => Effect.Effect<
    void,
    E,
    | EventSink.EventSinkV2
    | Orchestrator.OrchestratorV2
    | ThreadManagementService.ThreadManagementService
  >,
  text: "background-open" | "background" = "background-open",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* checkpointWorkspace("cielr-background-commands");
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-stop-" });
    const scriptPath = path.join(directory, "script.ndjson");
    yield* fileSystem.writeFileString(scriptPath, "");
    const agentPath = yield* path.fromFileUrl(cielrFakeAgentUrl);
    const retired = yield* Deferred.make<void>();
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
        return [{ ...adapter, retired: Deferred.await(retired) }];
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
        text,
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* projectionOnce(
        (projection) =>
          commands(projection).filter(([, status]) => status === "running").length === 2,
      );
      yield* body({
        stop,
        turnOff: Deferred.succeed(retired, undefined),
        agentSends: (steps) =>
          NodeFS.appendFileSync(
            scriptPath,
            steps.map((step) => `${JSON.stringify({ ...step, afterPrompts: 1 })}\n`).join(""),
          ),
      });
    }).pipe(
      Effect.provide(
        layerThreadManagement.pipe(
          Layer.provideMerge(
            ProviderReplayHarness.layerWithRegistry(
              { name: "cielr-background-commands" },
              registry,
              {
                runContinuationWorker: true,
              },
            ),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live(
  "shows cielR's commands as running after a Stop, until they end or a Stop between turns",
  () =>
    withRunningCommands(({ agentSends, stop }) =>
      Effect.gen(function* () {
        yield* stop("stop-turn");
        const stopped = yield* projectionOnce(
          (projection) => projection.runs[0]?.status === "interrupted",
        );
        assert.deepEqual(commands(stopped), [
          ["npm run dev", "running"],
          ["npm run build", "running"],
        ]);

        agentSends(wake("build"));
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
      }),
    ),
);

it.live("shows the end of commands a Stop left running, when none runs on", () =>
  withRunningCommands(({ agentSends, stop }) =>
    Effect.gen(function* () {
      yield* stop("stop-turn");
      yield* projectionOnce((projection) => projection.runs[0]?.status === "interrupted");
      const [devExit] = wake("dev");
      agentSends([{ ...devExit, turnId: "wake-build" }, ...wake("build")]);
      const ended = yield* projectionOnce(
        (projection) => projection.runs[1]?.status === "completed",
      );
      assert.deepEqual(commands(ended), [
        ["npm run dev", "completed"],
        ["npm run build", "completed"],
      ]);
    }),
  ),
);

it.live("stops a thread's commands one by one", () =>
  withRunningCommands(({ stop }) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* stop("stop-turn");
      const { turnItems } = yield* projectionOnce(
        (projection) => projection.runs[0]?.status === "interrupted",
      );
      const build = turnItems.find(
        (item) => item.type === "command_execution" && item.input === "npm run build",
      );
      assert.isDefined(build);
      yield* threads.stopBackgroundCommand({ threadId, itemId: build.id });
      const stopped = yield* projectionOnce(
        (projection) => commands(projection)[1]?.[1] !== "running",
      );
      assert.deepEqual(commands(stopped), [
        ["npm run dev", "running"],
        ["npm run build", "completed"],
      ]);
      // A second stop, for example from another client, finds it ended.
      yield* threads.stopBackgroundCommand({ threadId, itemId: build.id });
      const unknown = yield* Effect.flip(
        threads.stopBackgroundCommand({ threadId, itemId: TurnItemId.make("None") }),
      );
      assert.strictEqual(unknown.reason, "not-found");

      const dev = turnItems.find(
        (item) => item.type === "command_execution" && item.input === "npm run dev",
      );
      assert.isDefined(dev);
      yield* threads.stopBackgroundCommand({ threadId, itemId: dev.id });
      yield* projectionOnce((projection) => commands(projection)[0]?.[1] === "completed");
    }),
  ),
);

it.live("ends the running commands when the provider is turned off during a turn", () =>
  withRunningCommands(({ turnOff }) =>
    Effect.gen(function* () {
      yield* turnOff;
      const ended = yield* projectionOnce((projection) =>
        commands(projection).every(([, status]) => status !== "running"),
      );
      assert.deepEqual(commands(ended), [
        ["npm run dev", "interrupted"],
        ["npm run build", "interrupted"],
      ]);
    }),
  ),
);

it.live("ends the running commands when the provider is turned off between turns", () =>
  withRunningCommands(
    ({ turnOff }) =>
      Effect.gen(function* () {
        const idle = yield* projectionOnce(
          (projection) => projection.runs[0]?.status === "completed",
        );
        assert.deepEqual(commands(idle), [
          ["npm run dev", "running"],
          ["npm run build", "running"],
        ]);
        yield* turnOff;
        const ended = yield* projectionOnce((projection) =>
          commands(projection).every(([, status]) => status !== "running"),
        );
        assert.deepEqual(commands(ended), [
          ["npm run dev", "interrupted"],
          ["npm run build", "interrupted"],
        ]);
      }),
    "background",
  ),
);
