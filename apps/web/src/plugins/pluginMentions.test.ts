import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchPluginMentionItems } from "./pluginMentions";
import { pluginMentionContextId } from "./pluginRegistry";

const environmentId = EnvironmentId.make("environment:plugin-mentions");

const item = (id: string, label: string, description = "") => ({
  key: `plugin-mention:notes:${id}`,
  contextId: pluginMentionContextId(environmentId, "notes", id),
  pluginName: "Notes",
  label,
  description,
  text: label,
});

describe("matchPluginMentionItems", () => {
  it("keeps the 8 best matches, newest first among equals, named before the rest", () => {
    const items = [
      ...Array.from({ length: 500 }, (_, index) =>
        item(`old-${index}`, `deploy note ${String(index).padStart(3, "0")}`),
      ),
      item("described", "Release checklist", "deploy steps"),
      item("newest", "deploy"),
    ];
    const { named, rest } = matchPluginMentionItems(items, "deploy");
    expect(named.map((entry) => entry.id)).toEqual([
      "plugin-mention:notes:newest",
      ...[499, 498, 497, 496, 495, 494, 493].map((index) => `plugin-mention:notes:old-${index}`),
    ]);
    expect(rest).toEqual([]);
    expect(matchPluginMentionItems(items, "steps").rest).toEqual([
      expect.objectContaining({
        contextId: pluginMentionContextId(environmentId, "notes", "described"),
        description: "deploy steps · Notes",
      }),
    ]);
  });

  it("offers nothing before a query is typed", () => {
    expect(matchPluginMentionItems([item("a", "Alpha")], " ")).toEqual({ named: [], rest: [] });
  });
});
