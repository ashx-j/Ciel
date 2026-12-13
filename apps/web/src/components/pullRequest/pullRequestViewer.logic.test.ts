import { describe, expect, it } from "vite-plus/test";

import {
  pullRequestDiffRatioSquares,
  resolvePullRequestDockStatus,
  splitPullRequestTitleKind,
} from "./pullRequestViewer.logic";

describe("splitPullRequestTitleKind", () => {
  it("splits a conventional commit prefix off the title", () => {
    expect(splitPullRequestTitleKind("feat(web): sidebar cards take 2 lines")).toEqual({
      kind: "feat(web)",
      text: "sidebar cards take 2 lines",
    });
    expect(splitPullRequestTitleKind("fix!: drop the old flag")).toEqual({
      kind: "fix!",
      text: "drop the old flag",
    });
  });

  it("leaves a title alone when its first word is not a commit type or nothing follows it", () => {
    for (const title of [
      "Note: read this first",
      "feat(web):",
      "feat(web):no space",
      "feature: x",
    ]) {
      expect(splitPullRequestTitleKind(title)).toEqual({ kind: null, text: title });
    }
  });
});

describe("pullRequestDiffRatioSquares", () => {
  it("keeps 1 square for a side that has any lines", () => {
    expect(pullRequestDiffRatioSquares(410, 249)).toBe(3);
    expect(pullRequestDiffRatioSquares(1, 5000)).toBe(1);
    expect(pullRequestDiffRatioSquares(5000, 1)).toBe(4);
    expect(pullRequestDiffRatioSquares(12, 0)).toBe(5);
    expect(pullRequestDiffRatioSquares(0, 12)).toBe(0);
  });
});

describe("resolvePullRequestDockStatus", () => {
  const open = {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    rebaseRequired: false,
    checksState: "passing",
    reviewDecision: null,
    changesRequested: false,
    reviewsKnown: true,
    primaryAction: "merge",
    mergeBlocked: false,
  } as const;

  it("says ready only when nothing known stands in the way of a merge", () => {
    expect(resolvePullRequestDockStatus(open)).toBe("ready");
    expect(resolvePullRequestDockStatus({ ...open, checksState: null })).toBe("ready");
    expect(resolvePullRequestDockStatus({ ...open, mergeability: "unknown" })).toBe("open");
    expect(resolvePullRequestDockStatus({ ...open, primaryAction: null })).toBe("open");
    expect(resolvePullRequestDockStatus({ ...open, mergeBlocked: true })).toBe("open");
    expect(resolvePullRequestDockStatus({ ...open, rebaseRequired: true })).toBe("open");
  });

  it("does not say ready on reviews it has not read in full, unless the host approved", () => {
    const unread = { ...open, reviewsKnown: false } as const;
    expect(resolvePullRequestDockStatus(unread)).toBe("open");
    expect(resolvePullRequestDockStatus({ ...unread, reviewDecision: "approved" })).toBe("ready");
    expect(resolvePullRequestDockStatus({ ...open, reviewDecision: "review-required" })).toBe(
      "review-required",
    );
    expect(resolvePullRequestDockStatus({ ...open, reviewDecision: "changes-requested" })).toBe(
      "changes-requested",
    );
  });

  it("names the first thing in the way", () => {
    const blocked = {
      ...open,
      isDraft: true,
      changesRequested: true,
      checksState: "failing",
    } as const;
    expect(resolvePullRequestDockStatus({ ...blocked, mergeability: "conflicting" })).toBe(
      "conflicts",
    );
    expect(resolvePullRequestDockStatus(blocked)).toBe("draft");
    expect(resolvePullRequestDockStatus({ ...blocked, isDraft: false })).toBe("changes-requested");
    expect(
      resolvePullRequestDockStatus({ ...blocked, isDraft: false, changesRequested: false }),
    ).toBe("checks-failing");
    expect(resolvePullRequestDockStatus({ ...open, checksState: "pending" })).toBe(
      "checks-pending",
    );
    expect(resolvePullRequestDockStatus({ ...blocked, state: "merged" })).toBe("merged");
  });
});
