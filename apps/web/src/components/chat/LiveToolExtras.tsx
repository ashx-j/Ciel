import { toServerClock } from "@t3tools/client-runtime/clock";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { use, useEffect, useState } from "react";

import { m } from "~/i18n/messages";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useCommandOutputStreaming } from "./CommandOutputPanel";
import { DiffStatLabel } from "./DiffStatLabel";
import { lastOutputLine } from "./LiveToolExtras.logic";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";

const SHOW_AFTER_MS = 1_000;
const OUTPUT_SWAP_MS = 250;

function elapsedMs(startedAtMs: number, environmentId: EnvironmentId): number {
  return toServerClock(environmentId, Date.now()) - startedAtMs;
}

/** Whether the tool has run for `SHOW_AFTER_MS`. It turns true on a timer. */
function useRunsLong(startedAtMs: number, environmentId: EnvironmentId): boolean {
  const [runsLong, setRunsLong] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that fires once the tool has run long enough to show its time
  useEffect(() => {
    if (!Number.isFinite(startedAtMs)) return;
    const wait = SHOW_AFTER_MS - elapsedMs(startedAtMs, environmentId);
    const timer = window.setTimeout(() => setRunsLong(true), Math.max(0, wait));
    return () => window.clearTimeout(timer);
  }, [startedAtMs, environmentId]);
  return runsLong;
}

/** `value`, changing at most once per `intervalMs`. The newest value wins. */
function useSteadyValue<A>(value: A, intervalMs: number): A {
  const [shown, setShown] = useState({ value, at: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a throttle timer that publishes the newest value once the interval has passed
  useEffect(() => {
    if (Object.is(shown.value, value)) return;
    const wait = shown.at + intervalMs - performance.now();
    const timer = window.setTimeout(
      () => setShown({ value, at: performance.now() }),
      Math.max(0, wait),
    );
    return () => window.clearTimeout(timer);
  }, [value, shown, intervalMs]);
  return shown.value;
}

// Ticks faster than the shared second tick, because the time shows tenths below 10 seconds.
function tickElapsed(startedAtMs: number, environmentId: EnvironmentId) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    const write = () => {
      const text = formatDuration(elapsedMs(startedAtMs, environmentId), m);
      if (node.textContent !== text) node.textContent = text;
    };
    write();
    const timer = window.setInterval(write, 100);
    return () => window.clearInterval(timer);
  };
}

/**
 * The newest line a running command printed. It subscribes to the command's output while mounted,
 * so mount it only for the one live command row.
 */
function LiveCommandOutputLine(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  itemId: TurnItemId;
}) {
  const { data } = useEnvironmentQuery<CommandOutputView, unknown>(
    orchestrationEnvironment.v2.commandOutput({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId },
    }),
  );
  const line = useSteadyValue(lastOutputLine(data?.output.text ?? ""), OUTPUT_SWAP_MS);
  if (line === "") return null;
  return (
    <>
      <span aria-hidden>·</span>
      <span key={line} className="live-tool-output min-w-0 truncate">
        {line}
      </span>
    </>
  );
}

/**
 * What trails the live tool's label: an edit's line counts, and once a tool has run for a second,
 * how long it has run and a command's newest output line.
 */
export function LiveToolExtras({ entry }: { entry: TimelineWorkEntry }) {
  const { activeThreadEnvironmentId: environmentId } = use(TimelineRowCtx);
  const streamsOutput = useCommandOutputStreaming(environmentId);
  const startedAtMs = Date.parse(entry.createdAt);
  const running = entry.toolLifecycleStatus === "inProgress";
  const runsLong = useRunsLong(startedAtMs, environmentId) && running;
  const projected = entry.projectedItem;
  const item = projected?.item;
  return (
    <>
      {item?.type === "file_change" &&
      (item.additions !== undefined || item.deletions !== undefined) ? (
        <DiffStatLabel
          additions={item.additions ?? 0}
          deletions={item.deletions ?? 0}
          layout="inline"
          className="shrink-0 text-xs"
        />
      ) : null}
      {runsLong ? (
        <span className="live-tool-extras flex min-w-0 items-baseline gap-2 text-xs text-secondary-label/80">
          <span ref={tickElapsed(startedAtMs, environmentId)} className="shrink-0 tabular-nums" />
          {streamsOutput && projected && item?.type === "command_execution" ? (
            <LiveCommandOutputLine
              environmentId={environmentId}
              threadId={projected.sourceThreadId}
              itemId={projected.sourceItemId}
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
}
