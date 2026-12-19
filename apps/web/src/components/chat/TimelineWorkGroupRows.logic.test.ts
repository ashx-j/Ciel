import { describe, expect, it } from "vite-plus/test";

import type { WorkLogEntry } from "../../session-logic";
import { liveRollFace, type LiveActivityTimelineRowData } from "./TimelineWorkGroupRows.logic";

const entry = (id: string, fields: Partial<WorkLogEntry> = {}): WorkLogEntry => ({
  id,
  createdAt: "2026-12-19T12:00:00.000Z",
  label: id,
  tone: "tool",
  itemType: "command_execution",
  toolLifecycleStatus: "inProgress",
  ...fields,
});

const workLive = (current: WorkLogEntry): LiveActivityTimelineRowData => ({
  kind: "work-live",
  id: "live-activity-row",
  createdAt: current.createdAt,
  entry: current,
  groupedEntries: [current],
  groupId: "group",
  expanded: false,
  active: true,
});

const thinking = (
  fields: Partial<Extract<LiveActivityTimelineRowData, { kind: "thinking" }>> = {},
): LiveActivityTimelineRowData => ({
  kind: "thinking",
  id: "live-activity-row",
  createdAt: null,
  ...fields,
});

const failedCommand = entry("cmd", { toolLifecycleStatus: "failed" });

describe("liveRollFace", () => {
  it.each([
    ["the thinking row", thinking(), { key: "thinking", backward: false }],
    [
      "a reasoning entry, which shares the thinking face",
      workLive(entry("thought", { tone: "thinking", itemType: "reasoning" })),
      { key: "thinking", backward: false },
    ],
    [
      "the row waiting on subagents",
      thinking({ label: "Waiting on 2 agents" }),
      { key: "waiting", backward: false },
    ],
    ["a running tool", workLive(entry("cmd")), { key: "entry:cmd", backward: false }],
    ["a failed tool row", workLive(failedCommand), { key: "failed:cmd", backward: true }],
    [
      "the thinking row that shows the same failure",
      thinking({ failedEntry: failedCommand }),
      { key: "failed:cmd", backward: true },
    ],
  ])("gives %s its face", (_name, row, face) => {
    expect(liveRollFace(row)).toEqual(face);
  });
});
