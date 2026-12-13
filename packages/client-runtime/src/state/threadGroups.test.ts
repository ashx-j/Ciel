import { describe, expect, it } from "vite-plus/test";

import { adjacentGroupMembers, placePinnedGroups } from "./threadGroups.ts";

const launch = { id: "launch", name: "Launch" };
const docs = { id: "docs", name: "Docs" };
const thread = (id: string, group?: typeof launch) => ({ id, ...(group ? { group } : {}) });
const ids = (threads: ReadonlyArray<{ readonly id: string }>) => threads.map((t) => t.id);

describe("adjacentGroupMembers", () => {
  const shelf = [
    thread("a"),
    thread("l1", launch),
    thread("b"),
    thread("d1", docs),
    thread("l2", launch),
  ];

  it("lists each group at its highest member's place", () => {
    expect(ids(adjacentGroupMembers(shelf))).toEqual(["a", "l1", "l2", "b", "d1"]);
  });

  it("lists groups above ungrouped threads when asked", () => {
    expect(ids(adjacentGroupMembers(shelf, true))).toEqual(["l1", "l2", "d1", "a", "b"]);
  });
});

describe("placePinnedGroups", () => {
  it("moves the unpinned members of a pinned group into Pinned", () => {
    const pinned = [thread("p", launch)];
    const active = [thread("a"), thread("l", launch), thread("d", docs)];
    placePinnedGroups(pinned, active);
    expect(ids(pinned)).toEqual(["p", "l"]);
    expect(ids(active)).toEqual(["a", "d"]);
  });
});
