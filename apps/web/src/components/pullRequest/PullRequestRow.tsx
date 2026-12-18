import type { PullRequestAction } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon, UserRoundXIcon } from "lucide-react";
import { PullRequestChangeBreakdownStat } from "./PullRequestChangeBreakdownStat";
import { PullRequestStackPopover } from "./PullRequestStackPopover";
import {
  PullRequestSpeedActions,
  type PullRequestSpeedActionResult,
} from "./PullRequestSpeedActions";
import { memo, type ReactNode, type RefCallback } from "react";

import { cn } from "~/lib/utils";
import { getSourceControlPresentationForKind } from "~/sourceControlPresentation";

import { RelativeTime } from "~/components/RelativeTime";

import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PullRequestChecksPopover } from "./PullRequestChecksPopover";
import { pullRequestPanelReference } from "./usePullRequestDetail";
import { pullRequestLabelColor, type EnvironmentPullRequestEntry } from "./pullRequestList.logic";
import { openOnHostLabel, showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowAuthor,
  PullRequestRowGlyph,
} from "./PullRequestListRow";
import { PullRequestPrivateMark } from "./PullRequestDetailLayout";
import {
  PullRequestReviewDecisionGlyph,
  resolvePullRequestConflict,
} from "./pullRequestPresentation";

const LABEL_SLOTS = [
  { shown: "hidden @lg/pr-row-meta:inline-flex", overflow: "@2xl/pr-row-meta:hidden" },
  { shown: "hidden @2xl/pr-row-meta:inline-flex", overflow: "@4xl/pr-row-meta:hidden" },
  { shown: "hidden @4xl/pr-row-meta:inline-flex", overflow: "" },
] as const;

// Labels are context, not status: a colored dot keeps them findable without a filled chip each.
function PullRequestRowLabel({
  label,
  className,
  children,
}: {
  label: EnvironmentPullRequestEntry["labels"][number];
  className: string;
  children: ReactNode;
}) {
  const color = pullRequestLabelColor(label.color);
  const content = (
    <span className={cn("min-w-0 max-w-40 items-center gap-1", className)}>
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
        style={color ? { backgroundColor: color } : undefined}
      />
      <span className="truncate">{label.name}</span>
      {label.description ? <span className="sr-only">: {label.description}</span> : null}
      {children}
    </span>
  );
  if (!label.description) return content;
  return <SharedTooltipTrigger render={content} label={label.description} />;
}

function PullRequestRowLabels({ labels }: { labels: EnvironmentPullRequestEntry["labels"] }) {
  if (labels.length === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {LABEL_SLOTS.map((slot, index) => {
        const label = labels[index];
        if (!label) return null;
        const remaining = labels.length - index - 1;
        return (
          <PullRequestRowLabel key={label.name} label={label} className={slot.shown}>
            {remaining > 0 ? (
              <span className={cn("shrink-0 text-muted-foreground/70", slot.overflow)}>
                +{remaining}
              </span>
            ) : null}
          </PullRequestRowLabel>
        );
      })}
    </span>
  );
}

// A passing state is the expected one, so its colored icon would only add noise. `!` beats the
// icon's own dark-mode tone.
const QUIET_ICON_CLASS = "inline-flex [&_svg]:text-muted-foreground/60!";

/** What blocks a merge reads as text; everything else stays an icon with a tooltip. */
function PullRequestRowStatus({ entry }: { entry: EnvironmentPullRequestEntry }) {
  const gt = useGT();
  const resolve = useMessages();
  const conflict = resolvePullRequestConflict(entry, resolve);
  const checksReference = {
    ...pullRequestPanelReference({ ...entry, host: entry.host.toLowerCase() }),
    allowStale: false,
  };
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {conflict === null ? null : (
        <SharedTooltipTrigger render={<Badge variant="error" />} label={conflict.label}>
          <conflict.Icon aria-hidden />
          <T>Conflicts</T>
        </SharedTooltipTrigger>
      )}
      {entry.checksState === "failing" ? (
        <PullRequestChecksPopover
          checksState={entry.checksState}
          environmentId={entry.environmentId}
          reference={checksReference}
          label={gt("Checks failing")}
          variant="badge"
        />
      ) : null}
      {entry.reviewDecision === "changes-requested" ? (
        <Badge variant="warning">
          <UserRoundXIcon aria-hidden />
          <T>Changes requested</T>
        </Badge>
      ) : null}
      {entry.visibility === "private" ? (
        <PullRequestPrivateMark className="size-3 text-muted-foreground" />
      ) : null}
      {entry.checksState === "passing" ? (
        <span className={QUIET_ICON_CLASS}>
          <PullRequestChecksPopover
            checksState={entry.checksState}
            environmentId={entry.environmentId}
            reference={checksReference}
          />
        </span>
      ) : entry.checksState === "pending" ? (
        <PullRequestChecksPopover
          checksState={entry.checksState}
          environmentId={entry.environmentId}
          reference={checksReference}
        />
      ) : null}
      {entry.reviewDecision === undefined || entry.reviewDecision === "changes-requested" ? null : (
        <span className={QUIET_ICON_CLASS}>
          <PullRequestReviewDecisionGlyph decision={entry.reviewDecision} />
        </span>
      )}
    </span>
  );
}

const PAGE_ROW_CLASS = "gap-3 px-3 py-2.5";

// The same lift as a menu popup, so the open pull request reads as raised.
const SELECTED_ROW_CLASS = "bg-popover shadow-menu dark:shadow-menu-dark";

export type PullRequestRowTarget = Pick<
  EnvironmentPullRequestEntry,
  "environmentId" | "projectId" | "host" | "repository" | "number"
>;

function PullRequestRowImpl({
  entry,
  selected,
  showAuthor,
  showRepository,
  showProvider,
  environmentLabel,
  matchedElsewhere,
  statsKey,
  statsRef,
  onSelect,
  onIntent,
  hostActions,
  onActed,
  closing = false,
  sweeping = false,
  onCloseSweepStart,
}: {
  entry: EnvironmentPullRequestEntry;
  selected: boolean;
  /** Off where every row is the viewer's own. */
  showAuthor: boolean;
  /** Off when every row on screen comes from one repository. */
  showRepository: boolean;
  showProvider: boolean;
  environmentLabel?: string;
  matchedElsewhere?: boolean;
  /** Visibility key for deferred line-count reads. */
  statsKey?: string;
  statsRef?: RefCallback<HTMLDivElement>;
  onSelect: (entry: PullRequestRowTarget) => void;
  /** The row the pointer or focus rests on, or null when it leaves. */
  onIntent?: (entry: PullRequestRowTarget | null) => void;
  hostActions: ReadonlySet<PullRequestAction>;
  onActed: (result: PullRequestSpeedActionResult) => void;
  closing?: boolean;
  sweeping?: boolean;
  onCloseSweepStart?: (entry: EnvironmentPullRequestEntry, event: PointerEvent) => void;
}) {
  const { Icon, providerName, terminology } = getSourceControlPresentationForKind(entry.provider);
  return (
    <div
      ref={statsRef}
      data-pull-request-stats-key={statsKey}
      data-pull-request-key={statsKey}
      className={cn(
        "flex items-center rounded-lg transition-[background-color,box-shadow] duration-150 ease-out [content-visibility:auto] [contain-intrinsic-block-size:60px]",
        selected ? SELECTED_ROW_CLASS : "hover:bg-accent/35",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(entry)}
        onPointerEnter={() => onIntent?.(entry)}
        onPointerLeave={(event) => {
          if (event.currentTarget !== document.activeElement) onIntent?.(null);
        }}
        onFocus={() => onIntent?.(entry)}
        onBlur={(event) => {
          if (!event.currentTarget.matches(":hover")) onIntent?.(null);
        }}
        className={cn(
          PULL_REQUEST_ROW_CLASS,
          PAGE_ROW_CLASS,
          "min-w-0 flex-1 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        )}
      >
        <PullRequestRowGlyph
          state={entry.state}
          isDraft={entry.isDraft}
          className="self-start pt-0.5"
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm">{entry.title}</span>
            <PullRequestRowStatus entry={entry} />
            <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-2xs">
              {entry.stack ? (
                <PullRequestStackPopover
                  environmentId={entry.environmentId}
                  reference={{
                    projectId: entry.projectId,
                    host: entry.host,
                    repository: entry.repository,
                    number: entry.number,
                  }}
                  membership={entry.stack}
                  onSelect={(target) =>
                    onSelect({ ...target, host: entry.host, environmentId: entry.environmentId })
                  }
                />
              ) : null}
              <PullRequestChangeBreakdownStat
                environmentId={entry.environmentId}
                reference={{
                  projectId: entry.projectId,
                  host: entry.host,
                  repository: entry.repository,
                  number: entry.number,
                }}
                additions={entry.additions}
                deletions={entry.deletions}
                className="font-mono"
              />
            </span>
          </span>
          <span className="@container/pr-row-meta mt-0.5 flex min-w-0 items-center gap-2.5 overflow-hidden text-xs text-muted-foreground">
            {matchedElsewhere ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="flex min-w-6 items-center gap-1 overflow-hidden rounded-full bg-muted px-1.5 text-2xs" />
                  }
                >
                  <span className="sr-only">
                    <T>matched in the description</T>
                  </span>
                  <SearchIcon aria-hidden className="size-3 shrink-0" />
                  <span aria-hidden className="hidden truncate @xs/pr-row-meta:block">
                    <T>matched in the description</T>
                  </span>
                </TooltipTrigger>
                <TooltipPopup side="top">
                  <T>Matched in the description</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <span
              className={PULL_REQUEST_ROW_NUMBER_CLASS}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void showPullRequestLinkContextMenu({
                  url: entry.url,
                  openLabel: openOnHostLabel(sourceControlClients.get(entry.provider)),
                  position: { x: event.clientX, y: event.clientY },
                  source: contextMenuSourceOf(event),
                });
              }}
            >
              #{entry.number}
            </span>
            {showProvider ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
                  <Icon aria-label={providerName} className="size-3" />
                </TooltipTrigger>
                <TooltipPopup>{providerName}</TooltipPopup>
              </Tooltip>
            ) : null}
            {showAuthor ? (
              <PullRequestRowAuthor
                actor={entry.author}
                className="min-w-3.5 max-w-32 shrink-0"
                labelClassName="sr-only @xs/pr-row-meta:not-sr-only @xs/pr-row-meta:truncate"
              />
            ) : null}
            {showRepository ? (
              <span className="min-w-0 shrink truncate">{entry.repository}</span>
            ) : null}
            {environmentLabel ? (
              <span className="min-w-0 max-w-32 truncate">{environmentLabel}</span>
            ) : null}
            <PullRequestRowLabels labels={entry.labels} />
            {entry.updatedAt ? (
              <span className="ml-auto shrink-0 whitespace-nowrap pl-2 tabular-nums">
                <RelativeTime timestamp={entry.updatedAt} />
              </span>
            ) : null}
          </span>
        </span>
      </button>
      {hostActions.size > 0 ? (
        <PullRequestSpeedActions
          entry={entry}
          hostActions={hostActions}
          terminology={terminology}
          onActed={onActed}
          closing={closing}
          sweeping={sweeping}
          {...(onCloseSweepStart ? { onCloseSweepStart } : {})}
        />
      ) : null}
    </div>
  );
}

export const PullRequestRow = memo(PullRequestRowImpl);
