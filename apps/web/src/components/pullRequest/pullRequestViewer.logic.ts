import type {
  PullRequestChecksState,
  PullRequestMergeability,
  PullRequestReviewDecision,
  PullRequestState,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import type { resolvePullRequestPrimaryControl } from "./pullRequestDetail.logic";

const TITLE_KIND =
  /^((?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^()]+\))?!?):\s+(\S.*)$/s;

/** Splits a conventional commit prefix such as `feat(web)` off a pull request title. */
export function splitPullRequestTitleKind(title: string): {
  readonly kind: string | null;
  readonly text: string;
} {
  const match = TITLE_KIND.exec(title);
  return match?.[1] && match[2] ? { kind: match[1], text: match[2] } : { kind: null, text: title };
}

/** How many of `squares` show additions. A side with any lines keeps at least 1 square. */
export function pullRequestDiffRatioSquares(
  additions: number,
  deletions: number,
  squares = 5,
): number {
  const total = additions + deletions;
  if (total === 0) return 0;
  if (deletions === 0) return squares;
  if (additions === 0) return 0;
  return Math.min(squares - 1, Math.max(1, Math.round((additions / total) * squares)));
}

type PullRequestDockStatus =
  | "merged"
  | "closed"
  | "conflicts"
  | "draft"
  | "changes-requested"
  | "checks-failing"
  | "checks-pending"
  | "review-required"
  | "ready"
  | "open";

/**
 * The one status the dock names. `ready` needs every blocker the client can see cleared: a host
 * that reports no review decision can still require approvals, so reviews must be read in full.
 */
export function resolvePullRequestDockStatus(input: {
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly mergeability: PullRequestMergeability;
  readonly rebaseRequired: boolean;
  readonly checksState: PullRequestChecksState | null;
  readonly reviewDecision: PullRequestReviewDecision | null;
  readonly changesRequested: boolean;
  /** False while the reviews are loading, failed to load, or were cut short. */
  readonly reviewsKnown: boolean;
  readonly primaryAction: ReturnType<typeof resolvePullRequestPrimaryControl>;
  readonly mergeBlocked: boolean;
}): PullRequestDockStatus {
  if (input.state === "merged") return "merged";
  if (input.state === "closed") return "closed";
  if (input.mergeability === "conflicting") return "conflicts";
  if (input.isDraft) return "draft";
  if (input.changesRequested || input.reviewDecision === "changes-requested") {
    return "changes-requested";
  }
  if (input.checksState === "failing") return "checks-failing";
  if (input.checksState === "pending") return "checks-pending";
  if (input.reviewDecision === "review-required") return "review-required";
  return input.primaryAction === "merge" &&
    !input.mergeBlocked &&
    input.mergeability === "mergeable" &&
    !input.rebaseRequired &&
    (input.reviewsKnown || input.reviewDecision === "approved")
    ? "ready"
    : "open";
}

const DOCK_STATUS_LABEL = {
  merged: msg("Merged", { $context: "pull request state" }),
  closed: msg("Closed", { $context: "pull request state" }),
  conflicts: msg("Conflicts with the base branch"),
  draft: msg("Draft", { $context: "pull request state" }),
  "changes-requested": msg("Changes requested"),
  "checks-failing": msg("Checks failed"),
  "checks-pending": msg("Waiting on checks"),
  "review-required": msg("Review required"),
  ready: msg("Ready to merge"),
  open: msg("Open", { $context: "pull request state" }),
} as const satisfies Record<PullRequestDockStatus, string>;

export function pullRequestDockStatusLabel(
  status: PullRequestDockStatus,
  resolve: MessageResolver = m,
): string {
  return resolve(DOCK_STATUS_LABEL[status]);
}
