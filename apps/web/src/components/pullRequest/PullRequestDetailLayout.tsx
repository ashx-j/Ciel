import { T, useGT, Var } from "gt-react";
import { FileDiffIcon, GitBranchIcon, LockIcon } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestMetaLine } from "./pullRequestPresentation";
import { pullRequestDiffRatioSquares } from "./pullRequestViewer.logic";

export function PullRequestPrivateMark({ className }: { className?: string }) {
  const gt = useGT();
  const label = gt("Private");
  return (
    <SharedTooltipTrigger
      render={<LockIcon role="img" aria-label={label} className={cn("shrink-0", className)} />}
      label={label}
    />
  );
}

export function PullRequestPrivateBadge() {
  const gt = useGT();
  return (
    <Badge size="control" variant="outline">
      <span className="flex items-center gap-1 text-muted-foreground">
        <LockIcon className="size-3.5" />
        {gt("Private")}
      </span>
    </Badge>
  );
}

/** The conventional commit prefix of a title, shown apart from it. */
export function PullRequestTitleKind({ kind }: { kind: string }) {
  return (
    <span className="max-w-40 min-w-8 truncate rounded-full border border-border px-1.5 font-mono text-2xs leading-4 text-muted-foreground">
      {kind}
    </span>
  );
}

const DIFF_RATIO_SQUARES = [0, 1, 2, 3, 4] as const;

export function PullRequestDiffRatio({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions === 0 && deletions === 0) return null;
  const added = pullRequestDiffRatioSquares(additions, deletions, DIFF_RATIO_SQUARES.length);
  return (
    <span aria-hidden className="inline-flex shrink-0 gap-0.5 self-center">
      {DIFF_RATIO_SQUARES.map((square) => (
        <span
          key={square}
          className={cn(
            "size-1.5 rounded-xs",
            square < added ? "bg-diff-addition-foreground" : "bg-diff-deletion-foreground",
          )}
        />
      ))}
    </span>
  );
}

export function PullRequestDetailHeaderBody({
  title,
  author,
  updated,
  checkout,
  base,
  head,
  files,
  diffStat,
  people,
}: {
  title: ReactNode;
  author: ReactNode;
  updated: ReactNode;
  checkout?: ReactNode;
  base: ReactNode;
  head: ReactNode;
  files: ReactNode;
  diffStat: ReactNode;
  people?: ReactNode;
}) {
  return (
    <div className="col-span-2 mt-1.5 min-w-0 px-4 pb-3">
      {title}
      <div className="mt-2 flex min-h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <PullRequestMetaLine className="min-w-0 whitespace-nowrap">
          {author}
          {updated}
        </PullRequestMetaLine>
      </div>
      <div className="mt-3 flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-muted/40 py-1 pr-1.5 pl-2.5 text-xs text-muted-foreground">
        <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono">
          <T context="a pull request's branch, then the branch it merges into">
            <Var>{head}</Var>
            <span className="shrink-0 font-sans text-muted-foreground/70">into</span>
            <Var>{base}</Var>
          </T>
        </span>
        {checkout}
      </div>
      <div className="mt-3 flex min-h-6 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
        <span className="inline-flex shrink-0 items-baseline gap-1.5 tabular-nums">
          <FileDiffIcon aria-hidden className="size-3.5 self-center" />
          {files}
        </span>
        {diffStat}
        {people ? (
          <span className="ml-auto flex max-h-16 min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5 overflow-y-auto">
            {people}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function PullRequestDetailTitleRow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("flex min-h-7 min-w-0 items-center sm:min-h-6", className)} {...props} />
  );
}

export function PullRequestDetailTabBar<Tab extends string>({
  tabs,
  value,
  onValueChange,
  onTabIntent,
  inert,
  children,
}: {
  tabs: ReadonlyArray<{ readonly value: Tab; readonly label: string; readonly count?: number }>;
  value: Tab;
  onValueChange?: (tab: Tab) => void;
  onTabIntent?: (tab: Tab) => void;
  inert?: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  // A pointer passing over a tab is not intent; it must rest like a list row does.
  const pointerIntent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A rest timer still pending when the bar unmounts must not read for a closed panel.
  useEffect(() => () => clearTimeout(pointerIntent.current), []);
  return (
    <nav
      className="col-span-2 -mb-px flex min-w-0 flex-wrap items-center gap-x-2 px-4"
      aria-label={gt("Pull request tabs")}
      inert={inert}
    >
      <div className="min-w-0 overflow-x-auto">
        <ToggleGroup
          variant="underline"
          value={[value]}
          onValueChange={(next) => {
            const nextTab = tabs.find((item) => item.value === next[0])?.value;
            if (nextTab) onValueChange?.(nextTab);
          }}
        >
          {tabs.map((tab) => (
            <Toggle
              key={tab.value}
              value={tab.value}
              onPointerEnter={
                onTabIntent
                  ? () => {
                      clearTimeout(pointerIntent.current);
                      pointerIntent.current = setTimeout(() => onTabIntent(tab.value), 150);
                    }
                  : undefined
              }
              onPointerLeave={onTabIntent ? () => clearTimeout(pointerIntent.current) : undefined}
              onFocus={onTabIntent ? () => onTabIntent(tab.value) : undefined}
            >
              {tab.label}
              {tab.count ? (
                <span
                  aria-hidden
                  className="font-normal tabular-nums text-muted-foreground/70 @max-[24rem]/pr-header:hidden"
                >
                  {tab.count.toLocaleString()}
                </span>
              ) : null}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {children}
    </nav>
  );
}

export function PullRequestChecksStatusLine({
  icon,
  label,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & { icon: ReactNode; label: ReactNode }) {
  return (
    <span
      className={cn(
        "flex h-4 min-w-0 flex-wrap content-start items-center gap-x-1.5 overflow-hidden text-xs",
        className,
      )}
      {...props}
    >
      {icon}
      <span className="whitespace-nowrap">{label}</span>
    </span>
  );
}
