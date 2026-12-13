import type { EnvironmentId, PullRequestDetailView, PullRequestRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { cn } from "~/lib/utils";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { latestPullRequestReviewOutcomes } from "./pullRequestDetail.logic";
import { PullRequestLabelPicker } from "./PullRequestLabelPicker";
import {
  PullRequestActorLabel,
  PullRequestLabelChip,
  PullRequestReviewOutcomeAvatarBadge,
  pullRequestReviewOutcomeLabel,
  pullRequestReviewOutcomeRingClassName,
  pullRequestReviewOutcomeStaleLabel,
} from "./pullRequestPresentation";
import { PullRequestReviewerPicker } from "./PullRequestReviewerPicker";

function reviewerKey(login: string): string {
  return login.toLowerCase();
}

/** The reviewers and labels of a pull request, each followed by the button that changes them. */
export function PullRequestPeople({
  environmentId,
  reference,
  detail,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
}) {
  const resolve = useMessages();
  // Verdicts outside the visible comment window still count.
  const reviewOutcomes = latestPullRequestReviewOutcomes(detail.comments, detail.commits);
  // Host login casing varies; normalize to preserve verdicts and deduplicate reviewers.
  const outcomeByLogin = new Map(
    reviewOutcomes.flatMap((entry) =>
      entry.actor ? [[reviewerKey(entry.actor.login), entry] as const] : [],
    ),
  );
  // Hosts remove reviewed actors from requests; include submitted verdicts.
  const reviewerEntries = [
    ...detail.reviewers.map((actor) => ({
      key: actor.login,
      actor,
      outcome: outcomeByLogin.get(reviewerKey(actor.login))?.outcome ?? null,
      stale: outcomeByLogin.get(reviewerKey(actor.login))?.stale ?? false,
    })),
    ...reviewOutcomes
      .filter(
        (entry) =>
          !detail.reviewers.some(
            (actor) =>
              entry.actor !== null && reviewerKey(actor.login) === reviewerKey(entry.actor.login),
          ),
      )
      .map((entry) => ({
        key: entry.key,
        actor: entry.actor,
        outcome: entry.outcome,
        stale: entry.stale,
      })),
  ];
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {reviewerEntries.length === 0 ? null : (
          <span className="flex items-center -space-x-1">
            {reviewerEntries.map((entry) => {
              const login = entry.actor?.login ?? "ghost";
              const named =
                entry.actor?.name && entry.actor.name !== login
                  ? `${entry.actor.name} (@${login})`
                  : login;
              return (
                <SharedTooltipTrigger
                  key={entry.key}
                  render={
                    <span
                      className={cn(
                        "relative rounded-full hover:z-10",
                        entry.outcome
                          ? pullRequestReviewOutcomeRingClassName(entry.outcome, entry.stale)
                          : undefined,
                      )}
                    />
                  }
                  label={
                    entry.outcome
                      ? `${named}: ${
                          entry.stale
                            ? pullRequestReviewOutcomeStaleLabel(entry.outcome, resolve)
                            : pullRequestReviewOutcomeLabel(entry.outcome, resolve)
                        }`
                      : named
                  }
                  side="bottom"
                >
                  <PullRequestActorLabel actor={entry.actor} tooltip={false} variant="avatar" />
                  {entry.outcome ? (
                    <>
                      <PullRequestReviewOutcomeAvatarBadge
                        outcome={entry.outcome}
                        stale={entry.stale}
                      />
                      <span className="sr-only">
                        {entry.stale
                          ? pullRequestReviewOutcomeStaleLabel(entry.outcome, resolve)
                          : pullRequestReviewOutcomeLabel(entry.outcome, resolve)}
                      </span>
                    </>
                  ) : null}
                </SharedTooltipTrigger>
              );
            })}
          </span>
        )}
        {/* A host may accept reviewers but be unable to list candidates. */}
        {detail.capabilities.reviewers.request && detail.capabilities.reviewers.listCandidates ? (
          <PullRequestReviewerPicker
            searchable={detail.capabilities.reviewers.searchCandidates === true}
            environmentId={environmentId}
            reference={reference}
            allowed={detail.viewerPermissions.requestReviewers}
          />
        ) : null}
      </span>
      {detail.labels.length > 0 || detail.capabilities.labels === true ? (
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {detail.labels.length === 0
            ? null
            : detail.labels.map((label) => (
                <PullRequestLabelChip
                  key={label.name}
                  label={label}
                  size="default"
                  className="max-w-48"
                  focusable
                />
              ))}
          {detail.capabilities.labels === true ? (
            <PullRequestLabelPicker
              environmentId={environmentId}
              reference={reference}
              allowed={detail.viewerPermissions.labels !== false}
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
}
