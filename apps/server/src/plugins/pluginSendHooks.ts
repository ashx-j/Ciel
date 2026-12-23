import {
  type ChatAttachment,
  type CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2TypedByUser,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PluginHooks from "./PluginHooks.ts";

const attachmentsSeen = (attachments: ReadonlyArray<ChatAttachment>) =>
  attachments.map((attachment) => ({
    type: attachment.type,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  }));

const modelSeen = (selection: ModelSelection | undefined) =>
  selection === undefined
    ? {}
    : { model: { instanceId: selection.instanceId, model: selection.model } };

/** A plugin's text replaces the user's, and only what the user typed counts as theirs. */
const withRewrittenText = <
  M extends {
    readonly text: string;
    readonly typedByUser?: OrchestrationV2TypedByUser | undefined;
  },
>(
  message: M,
  text: string,
): M =>
  text === message.text
    ? message
    : {
        ...message,
        text,
        ...(message.typedByUser === undefined
          ? {}
          : { typedByUser: { text: message.typedByUser.text ?? message.text } }),
      };

/** Messages and queued edits whose hooks run, by thread; nothing else waits on hooks. */
const orderedThread = (
  command: OrchestrationV2ServerCommand,
  origin: string | undefined,
): ThreadId | undefined => {
  switch (command.type) {
    case "message.dispatch":
      // A plugin's own send skips the line: a command handler awaiting a send to its own thread
      // would wait on itself.
      return command.notification !== undefined ||
        command.guestMessageId !== undefined ||
        command.createdBy === "system" ||
        origin !== undefined
        ? undefined
        : command.threadId;
    case "queued-run.edit":
      return command.threadId;
    default:
      return undefined;
  }
};

/**
 * Plugins see user and agent text before orchestration records it, may change or block it, and
 * handle their own slash commands: in new messages, edits of queued ones and delegated task
 * prompts. Notifications and guest messages are not the sender's own text, so they skip plugins.
 * Dispatches what the hooks return instead of `command`; a block rejects it with the reason.
 */
export const makePluginSendHooks = Effect.gen(function* () {
  const hooks = yield* PluginHooks.PluginHooks;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;

  const accepted = (commandId: CommandId) =>
    receipts.getByCommandId(commandId).pipe(
      Effect.map(Option.isSome),
      Effect.orElseSucceed(() => false),
    );
  // A steer that missed its turn sends the recorded message again under a new command id, and
  // that text already went through the hooks.
  const acceptedMessage = (commandId: CommandId, threadId: ThreadId, messageId: MessageId) =>
    accepted(commandId).pipe(
      Effect.flatMap((replay) =>
        replay
          ? Effect.succeed(true)
          : orchestrator.getThreadRecords(threadId, ["messages"], { messageIds: [messageId] }).pipe(
              Effect.map((records) => records.messages.some((message) => message.id === messageId)),
              Effect.orElseSucceed(() => false),
            ),
      ),
    );
  // The queued message as hooks see it; nothing when it is not the sender's own text, which the
  // orchestrator refuses to edit anyway.
  const queuedMessage = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
  ) {
    const { thread, runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
      runIds: [runId],
    });
    const run = runs.find((candidate) => candidate.id === runId);
    if (run?.userMessageId == null) return undefined;
    const messageId = run.userMessageId;
    const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"], {
      messageIds: [messageId],
    });
    const message = messages.find((candidate) => candidate.id === messageId);
    if (
      message === undefined ||
      message.createdBy === "system" ||
      message.notification !== undefined ||
      message.context?.guest !== undefined
    ) {
      return undefined;
    }
    return {
      threadId,
      projectId: thread.projectId,
      messageId,
      text: message.text,
      createdBy: message.createdBy,
      creationSource: message.creationSource,
      attachments: attachmentsSeen(attachments ?? message.attachments),
      ...modelSeen(run.modelSelection),
    };
  });

  // The last message in line on each thread. A hook or command can take seconds, and the thread's
  // next message must not reach the orchestrator before it.
  const lines = new Map<ThreadId, Deferred.Deferred<void>>();
  const inThreadOrder = <A, E>(threadId: ThreadId, effect: Effect.Effect<A, E>) =>
    Effect.uninterruptibleMask((restore) => {
      const done = Deferred.makeUnsafe<void>();
      const ahead = lines.get(threadId);
      lines.set(threadId, done);
      return restore(
        ahead === undefined ? effect : Deferred.await(ahead).pipe(Effect.andThen(effect)),
      ).pipe(
        // A sender that gives up while waiting keeps its place until everything ahead of it is
        // done, so a later one never overtakes the message still running.
        Effect.ensuring(
          Effect.suspend(() => {
            const last = lines.get(threadId) === done;
            if (ahead === undefined || Deferred.isDoneUnsafe(ahead)) {
              if (last) lines.delete(threadId);
              return Deferred.succeed(done, undefined);
            }
            if (last) lines.set(threadId, ahead);
            return Deferred.await(ahead).pipe(
              Effect.andThen(Deferred.succeed(done, undefined)),
              Effect.forkDetach,
              Effect.asVoid,
            );
          }),
        ),
      );
    });

  const withHooks = (
    command: OrchestrationV2ServerCommand,
    origin: string | undefined,
  ): Effect.Effect<OrchestrationV2ServerCommand, Orchestrator.OrchestratorCommandRejectedError> => {
    // Every caller already handles a rejected command; its cause carries the plugin's reason,
    // which is what clients show.
    const rejected = (blocked: PluginHooks.PluginMessageBlockedError) =>
      new Orchestrator.OrchestratorCommandRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        cause: blocked,
      });
    switch (command.type) {
      case "message.dispatch": {
        if (
          command.notification !== undefined ||
          command.guestMessageId !== undefined ||
          command.createdBy === "system"
        ) {
          return Effect.succeed(command);
        }
        return hooks
          .beforeDispatch(
            {
              sentByPlugin: origin,
              threadId: command.threadId,
              messageId: command.messageId,
              text: command.text,
              createdBy: command.createdBy,
              creationSource: command.creationSource,
              attachments: attachmentsSeen(command.attachments),
              ...modelSeen(command.modelSelection),
            },
            acceptedMessage(command.commandId, command.threadId, command.messageId),
            orchestrator.getThreadRecords(command.threadId, []).pipe(
              Effect.map(({ thread }) => ({
                projectId: thread.projectId,
                providerInstanceId: (command.modelSelection ?? thread.modelSelection).instanceId,
              })),
              Effect.orElseSucceed(() => undefined),
            ),
          )
          .pipe(
            Effect.map((result): OrchestrationV2ServerCommand => {
              if (typeof result === "string") {
                return withRewrittenText(command, result);
              }
              // Same command id, so a retry of the message replays the recorded reply.
              return {
                type: "thread.command-reply.record",
                commandId: command.commandId,
                threadId: command.threadId,
                messageId: command.messageId,
                text: command.text,
                ...(command.context === undefined ? {} : { context: command.context }),
                attachments: command.attachments,
                ...(command.modelSelection === undefined
                  ? {}
                  : { modelSelection: command.modelSelection }),
                createdBy: command.createdBy,
                creationSource: command.creationSource,
                ...(command.scheduledTaskId === undefined
                  ? {}
                  : { scheduledTaskId: command.scheduledTaskId }),
                ...(command.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: command.senderThreadId }),
                reply: {
                  messageId: MessageId.make(`${command.messageId}:reply`),
                  text: result.reply,
                },
              };
            }),
            Effect.mapError(rejected),
          );
      }
      case "queued-run.edit":
        return hooks
          .beforeRewrite(
            command.text,
            queuedMessage(command.threadId, command.runId, command.attachments).pipe(
              Effect.orElseSucceed(() => undefined),
            ),
            accepted(command.commandId),
          )
          .pipe(
            Effect.map((text) => withRewrittenText(command, text)),
            Effect.mapError(rejected),
          );
      case "delegated_task.request": {
        if (command.createdBy === "system") return Effect.succeed(command);
        // The child thread and its first message take ids derived from the command.
        const message = {
          threadId: derive.delegatedTaskThread({ commandId: command.commandId }),
          messageId: derive.delegatedTaskMessage({ commandId: command.commandId }),
          text: command.task,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          attachments: [],
          ...modelSeen(command.modelSelection),
        };
        // A task without a project of its own runs in its parent's.
        const read =
          command.projectId === undefined
            ? orchestrator.getThreadRecords(command.parentThreadId, []).pipe(
                Effect.map(({ thread }): string | null => thread.projectId),
                Effect.orElseSucceed(() => null),
                Effect.map((projectId) => ({ ...message, projectId })),
              )
            : Effect.succeed({ ...message, projectId: command.projectId });
        return hooks.beforeRewrite(command.task, read, accepted(command.commandId)).pipe(
          Effect.map((text) =>
            text === command.task ? command : { ...command, task: text.trim() },
          ),
          Effect.mapError(rejected),
        );
      }
      default:
        return Effect.succeed(command);
    }
  };

  type ThreadCreate = Extract<OrchestrationV2ServerCommand, { readonly type: "thread.create" }>;
  /**
   * A new thread's first message rides on its create command, so the thread and its run commit
   * together. The hooks see it before anything commits: a block creates no thread, and a plugin
   * command's reply rides on the create command too, recorded as a finished run.
   */
  const withFirstMessageHooks = (
    command: ThreadCreate,
    message: NonNullable<ThreadCreate["initialMessage"]>,
    origin: string | undefined,
  ): Effect.Effect<ThreadCreate, Orchestrator.OrchestratorCommandRejectedError> => {
    if (command.createdBy === "system") return Effect.succeed(command);
    return hooks
      .beforeDispatch(
        {
          sentByPlugin: origin,
          threadId: command.threadId,
          messageId: message.messageId,
          text: message.text,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          attachments: attachmentsSeen(message.attachments),
          ...modelSeen(command.modelSelection),
        },
        accepted(command.commandId),
        Effect.succeed({
          projectId: command.projectId,
          providerInstanceId: command.modelSelection.instanceId,
        }),
      )
      .pipe(
        Effect.map((result) =>
          typeof result !== "string"
            ? {
                ...command,
                initialMessage: {
                  ...message,
                  reply: {
                    messageId: MessageId.make(`${message.messageId}:reply`),
                    text: result.reply,
                  },
                },
              }
            : { ...command, initialMessage: withRewrittenText(message, result) },
        ),
        Effect.mapError(
          (blocked) =>
            new Orchestrator.OrchestratorCommandRejectedError({
              commandId: command.commandId,
              commandType: command.type,
              cause: blocked,
            }),
        ),
      );
  };

  return <E>(
    command: OrchestrationV2ServerCommand,
    dispatch: (
      next: OrchestrationV2ServerCommand,
    ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, E>,
  ): Effect.Effect<
    Orchestrator.OrchestratorV2DispatchResult,
    E | Orchestrator.OrchestratorCommandRejectedError
  > => {
    const lineThread =
      command.type === "message.dispatch" || command.type === "queued-run.edit"
        ? command.threadId
        : undefined;
    const firstMessage = command.type === "thread.create" ? command.initialMessage : undefined;
    const hooked = Effect.fnUntraced(function* () {
      // Set by the server around a plugin's API calls; a command id proves nothing.
      const origin = yield* PluginHooks.PluginSendOrigin;
      // Read when the message's turn comes: the last plugin may have stopped meanwhile.
      const send = Effect.suspend(() =>
        !hooks.handlesMessages()
          ? dispatch(command)
          : command.type === "thread.create" && firstMessage !== undefined
            ? withFirstMessageHooks(command, firstMessage, origin).pipe(Effect.flatMap(dispatch))
            : withHooks(command, origin).pipe(Effect.flatMap(dispatch)),
      );
      const threadId = orderedThread(command, origin);
      // A message still in line keeps the next one behind it after the last plugin stops.
      return yield* threadId !== undefined && (hooks.handlesMessages() || lines.has(threadId))
        ? inThreadOrder(threadId, send)
        : send;
    });
    // With no hook or plugin command registered, a command goes out as it came, unread, unless a
    // message of its thread is still in line.
    return Effect.suspend(() =>
      !hooks.handlesMessages() && (lineThread === undefined || !lines.has(lineThread))
        ? dispatch(command)
        : hooked(),
    );
  };
});
