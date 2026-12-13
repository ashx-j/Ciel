import { ThreadId } from "@t3tools/contracts";
import type {
  PluginApi,
  PluginBeforeDispatchResult,
  PluginCompletedRun,
  PluginStoredEvent,
} from "@ciel/plugin-sdk/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import type * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import type * as PluginHooks from "../PluginHooks.ts";
import type * as PluginStorage from "../PluginStorage.ts";
import { whenStarted } from "../PluginApi.ts";
import {
  errorText,
  type FacadeContext,
  isJsonObject,
  PluginStoppedError,
  runPluginCode,
} from "./facade.ts";
import type { RuntimeRequestHooks } from "./runtimeRequests.ts";

/** Ciel keeps its own records in a plugin's storage under this prefix, out of the plugin's reach. */
export const CIEL_STORAGE_PREFIX = "ciel.";

// A hook sits on the send path of every message, so it gets a short deadline and fails open.
const BEFORE_DISPATCH_DEADLINE = Duration.seconds(2);
const MAX_APPENDED_CHARS = 20_000;
const MAX_BLOCK_REASON_CHARS = 500;

/** What a hook's result does to `text`; anything unrecognised leaves it alone. */
const dispatchOutcome = (text: string, result: PluginBeforeDispatchResult, pluginName: string) => {
  if (typeof result !== "object" || result === null) return undefined;
  if ("block" in result && typeof result.block === "string") {
    return {
      block: result.block.trim().slice(0, MAX_BLOCK_REASON_CHARS) || "Blocked this message.",
      pluginName,
    };
  }
  if ("text" in result && typeof result.text === "string" && result.text.trim().length > 0) {
    return { text: result.text };
  }
  if (
    "appendText" in result &&
    typeof result.appendText === "string" &&
    result.appendText.trim().length > 0
  ) {
    return { text: `${text}\n\n${result.appendText.slice(0, MAX_APPENDED_CHARS)}` };
  }
  return undefined;
};

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

// Ended runs remembered with the cursor: a run can be updated again after it ends (a checkpoint
// lands on an interrupted run), and those later updates must not deliver it twice.
const REMEMBERED_RUNS = 256;
// Marks a remembered run whose rollback was delivered: a revert rolls back a run plugins already
// heard end, and they hear of it once more.
const ROLLED_BACK_SUFFIX = "#rolled_back";
const RESUME_DELAY = Duration.seconds(1);
const isStopped = Schema.is(PluginStoppedError);
// A run handler that never settles would hold every later run of its plugin.
const RUN_HANDLER_DEADLINE = Duration.seconds(60);

interface RunCursor {
  readonly sequence: number;
  readonly runIds: ReadonlyArray<string>;
}

const readCursor = (saved: unknown): RunCursor | undefined => {
  if (typeof saved === "number") return { sequence: saved, runIds: [] };
  if (!isJsonObject(saved) || typeof saved.sequence !== "number") return undefined;
  const runIds = Array.isArray(saved.runIds)
    ? saved.runIds.filter((id): id is string => typeof id === "string")
    : [];
  return { sequence: saved.sequence, runIds };
};

export const makeTurnsApi = <E>(
  facade: FacadeContext,
  services: {
    readonly hooks: PluginHooks.PluginHooksRegistry;
    readonly runtimeRequests: RuntimeRequestHooks;
    readonly orchestrator: Pick<Orchestrator.OrchestratorV2["Service"], "getThreadRecords">;
    readonly storage: Pick<PluginStorage.PluginStorage["Service"], "get" | "set">;
    readonly eventStore: Pick<
      OrchestrationEventStore.OrchestrationEventStore["Service"],
      "latestAgentSequence"
    >;
  },
  api: {
    /** Every `run.updated` event after `afterSequence`; never drops events. */
    readonly runEvents: (afterSequence: number) => Stream.Stream<PluginStoredEvent, E>;
    /** Shown with a block reason, so the sender knows which plugin stopped the message. */
    readonly pluginName: string;
  },
): PluginApi["turns"] => {
  const { activation, pluginId } = facade;
  let runHandlers = 0;
  return {
    afterRunCompleted: (handler) => {
      facade.assertActive();
      runHandlers += 1;
      const cursorKey = `${CIEL_STORAGE_PREFIX}turns.afterRunCompleted.${runHandlers}`;
      const saveCursor = (sequence: number, handled: ReadonlySet<string>) =>
        services.storage.set(pluginId, cursorKey, { sequence, runIds: [...handled] });
      const deliver = Effect.gen(function* () {
        const cursor = readCursor(
          Option.getOrUndefined(yield* services.storage.get(pluginId, cursorKey)),
        );
        const handled = new Set(cursor?.runIds);
        let sequence = cursor?.sequence;
        if (sequence === undefined) {
          // Saved before any run ends, so runs that end while the plugin is off arrive when it
          // starts again, even if it never handled one.
          sequence = yield* services.eventStore.latestAgentSequence();
          yield* saveCursor(sequence, handled);
        }
        yield* Stream.runForEach(api.runEvents(sequence), (stored) =>
          Effect.gen(function* () {
            const run = stored.event.payload;
            if (!isJsonObject(run) || typeof run.status !== "string") return;
            const runId = String(run.id);
            // A retry restarts the same run, which then ends again.
            if (!TERMINAL_RUN_STATUSES.has(run.status)) {
              handled.delete(runId);
              handled.delete(`${runId}${ROLLED_BACK_SUFFIX}`);
              return;
            }
            const key = run.status === "rolled_back" ? `${runId}${ROLLED_BACK_SUFFIX}` : runId;
            if (handled.has(key)) return;
            const threadId = String(run.threadId);
            const projectId = yield* services.orchestrator
              .getThreadRecords(ThreadId.make(threadId), [])
              .pipe(
                Effect.map(({ thread }): string | null => thread.projectId),
                Effect.orElseSucceed(() => null),
              );
            const completed = {
              runId,
              threadId,
              projectId,
              status: run.status,
              run: run as PluginCompletedRun["run"],
            };
            // A handler that never settles would hold every later run, and one still running when
            // the plugin stops must not save a position the next activation also reads.
            yield* runPluginCode(facade, (signal) => handler(completed, { signal }), {
              deadline: RUN_HANDLER_DEADLINE,
            }).pipe(
              Effect.catchTags({
                PluginCodeError: (error) => Effect.sync(() => facade.reportFailure(error)),
                PluginCodeTimeoutError: () =>
                  Effect.sync(() =>
                    facade.reportFailure(
                      new Error(
                        `afterRunCompleted did not finish within ${Duration.toSeconds(RUN_HANDLER_DEADLINE)} seconds for run ${runId}.`,
                      ),
                    ),
                  ),
              }),
            );
            handled.add(key);
            const [oldest] = handled;
            if (handled.size > REMEMBERED_RUNS && oldest !== undefined) handled.delete(oldest);
            yield* saveCursor(stored.sequence, handled);
          }),
        );
      });
      facade.fork(
        deliver.pipe(
          Effect.catchIf(isStopped, () => Effect.void),
          // The stream can end with an error when the reader falls far behind; resume from the
          // saved position instead of going quiet until the plugin restarts.
          Effect.tapError((error) =>
            Effect.logWarning("plugin afterRunCompleted stream failed; resuming", {
              pluginId,
              failure: errorText(error),
            }),
          ),
          Effect.retry({
            schedule: Schedule.spaced(RESUME_DELAY),
            while: () => !activation.controller.signal.aborted,
          }),
        ),
      );
    },
    onRuntimeRequest: (handler) => {
      facade.assertActive();
      whenStarted(activation, () => {
        const remove = services.runtimeRequests.add({
          pluginId,
          // A plugin turned off while it decides no longer speaks for the user, and lets the next
          // hook ask at once. No answer leaves the request to the user.
          answer: (request, signal) =>
            Effect.runPromiseWith(facade.context)(
              facade.runOrSkip((stopped) => handler(request, { signal: stopped })),
              { signal },
            ),
        });
        facade.onStop(remove);
      });
    },
    beforeDispatch: (hook) => {
      facade.assertActive();
      whenStarted(activation, () => {
        const remove = Effect.runSyncWith(facade.context)(
          services.hooks.addBeforeDispatch(pluginId, (message) =>
            facade
              .runOrSkip(
                () =>
                  hook({
                    threadId: message.threadId,
                    projectId: message.projectId,
                    messageId: message.messageId,
                    text: message.text,
                    createdBy: message.createdBy,
                    creationSource: message.creationSource,
                    attachments: message.attachments,
                    ...(message.model === undefined ? {} : { model: message.model }),
                  }),
                BEFORE_DISPATCH_DEADLINE,
              )
              .pipe(Effect.map((result) => dispatchOutcome(message.text, result, api.pluginName))),
          ),
        );
        facade.onStop(() => facade.fork(remove));
      });
    },
  };
};
