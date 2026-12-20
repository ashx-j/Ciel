import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import type { TimelineRow, TimelineWorkEntry } from "./timelineRowContext";

export function formatWorkingTimerNow(startIso: string, environmentId: EnvironmentId): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) {
    return m(msg("{seconds}s", { seconds: 0 }));
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor((toServerClock(environmentId, Date.now()) - startedAtMs) / 1000),
  );
  if (elapsedSeconds < 60) {
    return m(msg("{seconds}s", { seconds: elapsedSeconds }));
  }

  return formatDuration(elapsedSeconds * 1_000, m);
}

export type LiveActivityTimelineRowData = Extract<TimelineRow, { kind: "thinking" | "work-live" }>;

/** The tool whose failure the live row shows, if any. */
export function liveFailedEntry(row: LiveActivityTimelineRowData): TimelineWorkEntry | undefined {
  if (row.kind === "thinking") return row.failedEntry;
  return workEntryDisplayIndicatesToolFailure(row.entry) ? row.entry : undefined;
}

/**
 * Which face of the live row's slab `row` shows. A new key turns the slab, backward into a
 * failure. Text that changes while one thing stays live, such as a streamed preview, is not in
 * the key.
 */
export function liveRollFace(row: LiveActivityTimelineRowData): {
  key: string;
  backward: boolean;
} {
  const failedEntry = liveFailedEntry(row);
  if (failedEntry) return { key: `failed:${failedEntry.id}`, backward: true };
  if (row.kind === "thinking") {
    return { key: row.label === undefined ? "thinking" : "waiting", backward: false };
  }
  // Reasoning reads "Thinking" like the thinking row does, so the two share a face.
  return {
    key: row.entry.itemType === "reasoning" ? "thinking" : `entry:${row.entry.id}`,
    backward: false,
  };
}
