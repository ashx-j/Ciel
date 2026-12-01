#!/usr/bin/env node
// Drives a scratch Ciel server over its websocket API, for live checks `ciel thread` cannot make.
// Every subcommand prints JSON; a failure prints {"ok": false, "error"} and exits 1. `--help`
// says how to point it at a server. It refuses ports 3773 and 4773, the default ports of T3 Code and Ciel.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  CheckpointId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  CheckpointScopeId,
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
  RuntimeRequestId,
  ThreadId,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

class DriverError extends Schema.TaggedError<DriverError>()("DriverError", {
  message: Schema.String,
}) {}

/** The default ports of T3 Code and Ciel, where live servers listen. */
const LIVE_PORTS = new Set(["3773", "4773"]);
const ACTIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** A run still to finish. A queued run that Stop held waits for the user, as the MCP tools say. */
const isActiveRun = (run: OrchestrationV2Run) =>
  ACTIVE_RUN_STATUSES.has(run.status) && !(run.status === "queued" && run.queueHeld === true);

const connectionFlags = {
  url: Flag.String("url").pipe(
    Flag.withFallbackConfig(Config.String("CIEL_DRIVER_URL")),
    Flag.withDescription("The scratch server's http origin. Falls back to CIEL_DRIVER_URL."),
  ),
  token: Flag.String("token").pipe(
    Flag.withFallbackConfig(Config.String("CIEL_DRIVER_TOKEN")),
    Flag.withDescription(
      "A bearer token from `auth session issue --token-only`. Falls back to CIEL_DRIVER_TOKEN.",
    ),
  ),
};
const threadArgument = Argument.String("thread").pipe(Argument.withDescription("The thread id."));

const errorMessage = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message !== "") return message;
  }
  return String(error);
};

const decodeTicket = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ ticket: Schema.String })),
);
const decodeJsonValue = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Opens the websocket RPC client the web client uses, in the current scope. */
const connect = Effect.fn("cielrTestDriver.connect")(function* (input: {
  readonly url: string;
  readonly token: string;
}) {
  const origin = yield* Effect.try({
    try: () => new URL(input.url),
    catch: () => new DriverError({ message: `--url is not a URL: ${input.url}` }),
  });
  if (LIVE_PORTS.has(origin.port)) {
    return yield* new DriverError({
      message: `port ${origin.port} is a live server; use a scratch server`,
    });
  }
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .execute(
      HttpClientRequest.post(new URL("/api/auth/websocket-ticket", origin).href).pipe(
        HttpClientRequest.bearerToken(input.token),
      ),
    )
    .pipe(Effect.timeout(Duration.seconds(15)));
  if (response.status !== 200) {
    return yield* new DriverError({ message: `the websocket ticket answered ${response.status}` });
  }
  const ticketText = yield* response.text;
  const { ticket } = yield* decodeTicket(ticketText);
  const socketUrl = new URL("/ws", origin);
  socketUrl.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  socketUrl.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
  socketUrl.searchParams.set("wsTicket", ticket);
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(socketUrl.href)),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
});

type Client = Effect.Success<ReturnType<typeof connect>>;

const newId = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return yield* random.uuidV4();
});

const projectionOf = (client: Client, threadId: string) =>
  client["orchestration.getThreadProjection"]({ threadId: ThreadId.make(threadId) });

/** Pending requests with what they ask, so a caller can answer them by id. */
function pendingRequests(projection: OrchestrationV2ThreadProjection) {
  return projection.runtimeRequests
    .filter((request) => request.status === "pending")
    .map((request) => {
      const item = projection.turnItems.find(
        (candidate) =>
          (candidate.type === "approval_request" || candidate.type === "user_input_request") &&
          candidate.requestId === request.id,
      );
      const run = projection.nodes.find((node) => node.id === request.nodeId)?.runId ?? null;
      const base = { requestId: request.id, kind: request.kind, runId: run };
      if (item?.type === "approval_request") {
        return {
          ...base,
          approval: {
            requestKind: item.requestKind,
            prompt: item.prompt ?? null,
            reason: item.reason ?? null,
            options: item.options?.map((option) => option.decision) ?? null,
          },
        };
      }
      if (item?.type === "user_input_request") {
        return {
          ...base,
          questions: item.questions.map((question) => ({
            field: question.id,
            header: question.header,
            question: question.question,
            multiSelect: question.multiSelect ?? false,
            values: question.options.map((option) => option.value ?? option.label),
          })),
        };
      }
      return base;
    });
}

/** The thread's state as JSON: its runs, rollback points and pending requests. */
function threadState(projection: OrchestrationV2ThreadProjection) {
  const { thread } = projection;
  const activeRun = projection.runs.findLast(isActiveRun);
  const pending = pendingRequests(projection);
  return {
    threadId: thread.id,
    title: thread.title,
    providerInstanceId: thread.providerInstanceId,
    model: thread.modelSelection.model,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    state: pending.length > 0 ? "pending" : activeRun === undefined ? "idle" : "running",
    activeRunId: activeRun?.id ?? null,
    runs: projection.runs.map((run) => ({ id: run.id, ordinal: run.ordinal, status: run.status })),
    rollbackTurns: projection.checkpoints.flatMap((checkpoint) =>
      checkpoint.appRunOrdinal === null ? [] : [checkpoint.appRunOrdinal],
    ),
    pending,
  };
}

const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));

const send = (client: Client, command: OrchestrationV2Command) =>
  client["orchestration.dispatchCommand"](command);

/** Sends one orchestration command and prints the server's answer. */
const dispatch = Effect.fn("cielrTestDriver.dispatch")(function* (
  client: Client,
  command: OrchestrationV2Command,
  extra: Record<string, unknown> = {},
) {
  const result = yield* send(client, command);
  yield* printJson({ ok: true, command: command.type, sequence: result.sequence, ...extra });
});

/** Connects, runs `body` with the client, and disconnects. */
const withClient = <A, E, R>(
  input: { readonly url: string; readonly token: string },
  body: (client: Client) => Effect.Effect<A, E, R>,
) => Effect.scoped(Effect.flatMap(connect(input), body));

const requestArgument = Argument.String("request").pipe(
  Argument.withDescription("The request id; `show` lists them."),
);

const listCommand = Command.make("list", connectionFlags, (input) =>
  withClient(input, (client) =>
    Effect.gen(function* () {
      const snapshot = yield* client["orchestration.subscribeShell"]({}).pipe(
        Stream.filter((item) => item.kind === "snapshot"),
        Stream.runHead,
      );
      if (Option.isNone(snapshot) || snapshot.value.kind !== "snapshot") {
        return yield* new DriverError({ message: "the shell subscription sent no snapshot" });
      }
      yield* printJson(
        snapshot.value.snapshot.threads.map((thread) => ({
          threadId: thread.id,
          title: thread.title,
          providerInstanceId: thread.providerInstanceId,
          model: thread.modelSelection.model,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          activeRunId: thread.activeRunId,
        })),
      );
    }),
  ),
).pipe(Command.withDescription("List the server's threads."));

const showCommand = Command.make("show", { ...connectionFlags, thread: threadArgument }, (input) =>
  withClient(input, (client) =>
    projectionOf(client, input.thread).pipe(Effect.map(threadState), Effect.flatMap(printJson)),
  ),
).pipe(
  Command.withDescription(
    "Show a thread's runs, rollback turns and pending requests with their ids.",
  ),
);

const waitCommand = Command.make(
  "wait",
  {
    ...connectionFlags,
    thread: threadArgument,
    timeout: Flag.Int("timeout").pipe(
      Flag.withDefault(300),
      Flag.withDescription("Seconds to wait before failing."),
    ),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        for (;;) {
          const state = threadState(yield* projectionOf(client, input.thread));
          if (state.state !== "running") return yield* printJson(state);
          yield* Effect.sleep(Duration.millis(500));
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(input.timeout),
          orElse: () =>
            new DriverError({ message: `the thread was still running after ${input.timeout} s` }),
        }),
      ),
    ),
).pipe(
  Command.withDescription(
    "Wait until the thread is idle or has a pending request, then print its state.",
  ),
);

const DECISIONS = {
  "allow-once": "accept",
  "allow-session": "acceptForSession",
  reject: "decline",
} as const;

const approveCommand = Command.make(
  "approve",
  {
    ...connectionFlags,
    thread: threadArgument,
    request: requestArgument,
    decision: Argument.Literals("decision", ["allow-once", "allow-session", "reject"]),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        yield* dispatch(client, {
          type: "runtime-request.respond",
          commandId: CommandId.make(yield* newId),
          threadId: ThreadId.make(input.thread),
          requestId: RuntimeRequestId.make(input.request),
          decision: DECISIONS[input.decision],
        });
      }),
    ),
).pipe(
  Command.withDescription(
    "Answer a pending approval: allow once, allow for the session, or reject.",
  ),
);

/** `field=value`; a value that starts with `[`, `{` or `"` is JSON, else plain text. */
const parseAnswer = Effect.fn("cielrTestDriver.parseAnswer")(function* (pair: string) {
  const split = pair.indexOf("=");
  if (split <= 0) {
    return yield* new DriverError({ message: `an answer is field=value, got ${pair}` });
  }
  const raw = pair.slice(split + 1);
  const value: unknown = /^[[{"]/.test(raw) ? yield* decodeJsonValue(raw) : raw;
  return [pair.slice(0, split), value] as const;
});

const answerCommand = Command.make(
  "answer",
  {
    ...connectionFlags,
    thread: threadArgument,
    request: requestArgument,
    answers: Argument.String("answer").pipe(Argument.variadic({ min: 1 })),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        const entries = yield* Effect.forEach(input.answers, parseAnswer);
        yield* dispatch(client, {
          type: "runtime-request.respond",
          commandId: CommandId.make(yield* newId),
          threadId: ThreadId.make(input.thread),
          requestId: RuntimeRequestId.make(input.request),
          answers: Object.fromEntries(entries),
        });
      }),
    ),
).pipe(
  Command.withDescription(
    'Answer a pending question form with one field=value per question; `show` lists the fields and their values. A multi-select value is a JSON array, as in q2=\'["a","b"]\'.',
  ),
);

const dismissCommand = Command.make(
  "dismiss",
  { ...connectionFlags, thread: threadArgument, request: requestArgument },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        yield* dispatch(client, {
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(yield* newId),
          threadId: ThreadId.make(input.thread),
          requestId: RuntimeRequestId.make(input.request),
        });
      }),
    ),
).pipe(Command.withDescription("Dismiss a pending question form, as closing its card does."));

const stopCommand = Command.make(
  "stop",
  {
    ...connectionFlags,
    thread: threadArgument,
    run: Flag.String("run").pipe(
      Flag.optional,
      Flag.withDescription(
        "Interrupt only this run and hold the queue, as stopping a run by id does; `show` lists them.",
      ),
    ),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        const commandId = CommandId.make(yield* newId);
        const threadId = ThreadId.make(input.thread);
        if (Option.isNone(input.run)) {
          // Also stops background work, delegated tasks and idle orphans.
          return yield* dispatch(client, { type: "thread.stop", commandId, threadId });
        }
        const runId = RunId.make(input.run.value);
        yield* dispatch(
          client,
          { type: "run.interrupt", commandId, threadId, runId, holdQueue: true },
          { runId },
        );
      }),
    ),
).pipe(Command.withDescription("Stop the thread, as the Stop button does."));

const forkCommand = Command.make(
  "fork",
  {
    ...connectionFlags,
    thread: threadArgument,
    run: Flag.String("run").pipe(
      Flag.optional,
      Flag.withDescription(
        "The run to fork from; `show` lists them. Default: the newest finished run.",
      ),
    ),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        const projection = yield* projectionOf(client, input.thread);
        const runId = Option.isSome(input.run)
          ? RunId.make(input.run.value)
          : projection.runs.findLast((candidate) => candidate.status === "completed")?.id;
        if (runId === undefined) {
          return yield* new DriverError({ message: "the thread has no finished run to fork from" });
        }
        const targetThreadId = ThreadId.make(yield* newId);
        yield* dispatch(
          client,
          {
            type: "thread.fork",
            commandId: CommandId.make(yield* newId),
            createdBy: "user",
            creationSource: "web",
            sourceThreadId: ThreadId.make(input.thread),
            targetThreadId,
            sourcePoint: { type: "run", runId },
            title: `${projection.thread.title} fork`,
          },
          { threadId: targetThreadId, forkedFromRunId: runId },
        );
      }),
    ),
).pipe(Command.withDescription("Fork the thread from a run, and print the new thread's id."));

const rollbackCommand = Command.make(
  "rollback",
  {
    ...connectionFlags,
    thread: threadArgument,
    turn: Argument.Int("turn").pipe(
      Argument.withDescription("The number of turns to keep; 0 rolls back to before the first."),
    ),
    keepFiles: Flag.Boolean("keep-files").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Rewind only the conversation and leave the files as they are."),
    ),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        const { turn, keepFiles } = input;
        const projection = yield* projectionOf(client, input.thread);
        // A tracked repository's checkpoints follow the thread's rewind and are never its target.
        const repositoryScopes = new Set(
          projection.checkpointScopes.flatMap((scope) =>
            scope.repositoryPath === undefined ? [] : [scope.id],
          ),
        );
        const checkpoint = projection.checkpoints.findLast(
          (candidate) =>
            !repositoryScopes.has(candidate.scopeId) &&
            (turn === 0
              ? candidate.ordinalWithinScope === 0 && candidate.appRunOrdinal === null
              : candidate.appRunOrdinal === turn),
        );
        if (checkpoint === undefined) {
          return yield* new DriverError({ message: `turn ${turn} has no checkpoint` });
        }
        if (checkpoint.status !== "ready" && !(keepFiles && checkpoint.status !== "stale")) {
          return yield* new DriverError({
            message: `turn ${turn}'s checkpoint is ${checkpoint.status}; --keep-files rewinds the conversation only`,
          });
        }
        yield* dispatch(
          client,
          {
            type: "checkpoint.rollback",
            restoreFiles: !keepFiles,
            commandId: CommandId.make(yield* newId),
            threadId: ThreadId.make(input.thread),
            scopeId: CheckpointScopeId.make(checkpoint.scopeId),
            checkpointId: CheckpointId.make(checkpoint.id),
          },
          { checkpointId: checkpoint.id },
        );
      }),
    ),
).pipe(Command.withDescription("Roll the thread back to the end of a turn, as rewind does."));

const compactCommand = Command.make(
  "compact",
  { ...connectionFlags, thread: threadArgument },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        const { thread } = yield* projectionOf(client, input.thread);
        const threadId = ThreadId.make(input.thread);
        // The composer runs commands in the default interaction mode.
        const resetInteractionMode = thread.interactionMode !== DEFAULT_PROVIDER_INTERACTION_MODE;
        if (resetInteractionMode) {
          yield* send(client, {
            type: "thread.interaction-mode.set",
            commandId: CommandId.make(yield* newId),
            threadId,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          });
        }
        const messageId = MessageId.make(yield* newId);
        yield* dispatch(
          client,
          {
            type: "message.dispatch",
            commandId: CommandId.make(yield* newId),
            createdBy: "user",
            creationSource: "web",
            threadId,
            messageId,
            text: "/compact",
            attachments: [],
            modelSelection: thread.modelSelection,
            deliveryIntent: "auto",
            dispatchMode: { type: "start_immediately" },
          },
          { messageId, resetInteractionMode },
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Compact the thread: switch to the default interaction mode and send /compact, as the composer's compact action does.",
  ),
);

const runtimeModeCommand = Command.make(
  "runtime-mode",
  {
    ...connectionFlags,
    thread: threadArgument,
    mode: Argument.Literals("mode", RuntimeMode.literals),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        yield* dispatch(client, {
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(yield* newId),
          threadId: ThreadId.make(input.thread),
          runtimeMode: input.mode,
        });
      }),
    ),
).pipe(Command.withDescription("Set the thread's runtime mode."));

const interactionModeCommand = Command.make(
  "interaction-mode",
  {
    ...connectionFlags,
    thread: threadArgument,
    mode: Argument.Literals("mode", ProviderInteractionMode.literals),
  },
  (input) =>
    withClient(input, (client) =>
      Effect.gen(function* () {
        yield* dispatch(client, {
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(yield* newId),
          threadId: ThreadId.make(input.thread),
          interactionMode: input.mode,
        });
      }),
    ),
).pipe(Command.withDescription("Set the thread's interaction mode."));

const driver = Command.make("cielr-test-driver").pipe(
  Command.withDescription(`Drive a scratch Ciel server over its websocket API for live checks.

From apps/server, against a server started as docs/building.md says:
  export CIEL_DRIVER_URL=http://127.0.0.1:<port>
  export CIEL_DRIVER_TOKEN=$(vp env exec --node 26.13.1 node src/bin.ts auth session issue --token-only --base-dir <scratch>/home)
  vp env exec --node 26.13.1 node scripts/cielr-test-driver.ts show <thread id>`),
  Command.withSubcommands([
    listCommand,
    showCommand,
    waitCommand,
    approveCommand,
    answerCommand,
    dismissCommand,
    stopCommand,
    forkCommand,
    rollbackCommand,
    compactCommand,
    runtimeModeCommand,
    interactionModeCommand,
  ]),
);

if (import.meta.main) {
  Command.run(driver, { version: "0.0.0" }).pipe(
    // The command line already printed its own usage errors.
    Effect.catchIf(
      (error) => !CliError.isCliError(error),
      (error) =>
        printJson({ ok: false, error: errorMessage(error) }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              process.exitCode = 1;
            }),
          ),
        ),
    ),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NodeHttpClient.layerUndici,
        NodeSocket.layerWebSocketConstructor,
      ),
    ),
    NodeRuntime.runMain,
  );
}
