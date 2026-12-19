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

/**
 * Whether the tool ran for `SHOW_AFTER_MS`. It turns true on a timer while the tool runs and stays
 * true once it finishes, so a tool that finished sooner never shows its time.
 */
function useRanLong(startedAtMs: number, environmentId: EnvironmentId, running: boolean): boolean {
  const [ranLong, setRanLong] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that fires once the tool has run long enough to show its time
  useEffect(() => {
    if (!running || !Number.isFinite(startedAtMs)) return;
    const wait = SHOW_AFTER_MS - elapsedMs(startedAtMs, environmentId);
    const timer = window.setTimeout(() => setRanLong(true), Math.max(0, wait));
    return () => window.clearTimeout(timer);
  }, [startedAtMs, environmentId, running]);
  return ranLong;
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

/**
 * Writes how long the tool has run. It ticks faster than the shared second tick, because the time
 * shows tenths below 10 seconds. Once the tool stops it keeps the last time it wrote, which is
 * within one tick of the end.
 */
function tickElapsed(startedAtMs: number, environmentId: EnvironmentId, running: boolean) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    const write = () => {
      const text = formatDuration(elapsedMs(startedAtMs, environmentId), m);
      if (node.textContent !== text) node.textContent = text;
    };
    if (!running) {
      if (node.textContent === "") write();
      return;
    }
    write();
    const timer = window.setInterval(write, 100);
    return () => window.clearInterval(timer);
  };
}

/**
 * The newest line a command printed. It subscribes to the command's output while mounted, so the
 * live activity row mounts it for its command only.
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
      <span key={line} className="live-tool-output min-w-0 flex-1 truncate">
        {line}
      </span>
    </>
  );
}

/**
 * What trails the live tool's label: an edit's line counts, and once a tool has run for a second,
 * how long it ran and, with `showsOutput`, a command's newest output line. Both stay, frozen, after
 * the tool finishes, for as long as the row shows it.
 */
export function LiveToolExtras({
  entry,
  showsOutput,
}: {
  entry: TimelineWorkEntry;
  showsOutput: boolean;
}) {
  const { activeThreadEnvironmentId: environmentId } = use(TimelineRowCtx);
  const streamsOutput = useCommandOutputStreaming(environmentId);
  const startedAtMs = Date.parse(entry.createdAt);
  const running = entry.toolLifecycleStatus === "inProgress";
  const ranLong = useRanLong(startedAtMs, environmentId, running);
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
      {ranLong ? (
        // Basis 0 gives the time and output only the space the label leaves.
        <span className="live-tool-extras flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden text-xs text-secondary-label/80">
          <span
            ref={tickElapsed(startedAtMs, environmentId, running)}
            className="shrink-0 tabular-nums"
          />
          {showsOutput && streamsOutput && projected && item?.type === "command_execution" ? (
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
