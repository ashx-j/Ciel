import { RefreshIcon } from "~/components/ui/refresh-icon";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { T, useGT, Var } from "gt-react";
import { PlusIcon, SearchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { Button } from "../ui/button";
import { PullRequestListGhost } from "./PullRequestGhosts";

// An empty list asks for nothing, so it stays a quiet note under the toolbar.
function EmptyNote({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 pt-16 pb-8 text-center">
      <p className="font-medium text-sm">{title}</p>
      <p className="max-w-sm text-muted-foreground text-xs">{description}</p>
      {children ? <div className="mt-3 flex flex-wrap justify-center gap-1">{children}</div> : null}
    </div>
  );
}

export function PullRequestListEmptyState({
  query,
  filtered,
  searching,
  hasProjects,
  canLoadMore,
  loadingMore,
  refreshing,
  onClearQuery,
  onLoadMore,
  onRefresh,
}: {
  query: string;
  filtered: boolean;
  searching: boolean;
  hasProjects: boolean;
  canLoadMore: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  onClearQuery: () => void;
  onLoadMore: () => void;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const shownQuery =
    query.length > 48 ? `${query.slice(0, splitsSurrogatePair(query, 48) ? 47 : 48)}…` : query;
  if (!hasProjects) {
    return (
      <EmptyNote
        title={<T>No projects in this workspace</T>}
        description={<T>Add a project, and the pull requests from its repository appear here.</T>}
      >
        <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
          <PlusIcon className="size-3.5" />
          <T>Add project</T>
        </Button>
      </EmptyNote>
    );
  }

  if (searching) {
    return (
      <PullRequestListGhost
        rows={5}
        caption={gt("Searching every host for “{query}”", { query: shownQuery })}
      />
    );
  }

  if (query.length > 0) {
    return (
      <EmptyNote
        title={
          <T>
            Nothing matches “<Var>{shownQuery}</Var>”
          </T>
        }
        description={
          <T>
            The hosts were searched for it. Try fewer words, or search by number, author or branch.
          </T>
        }
      >
        <Button size="sm" variant="ghost-muted" onClick={onClearQuery}>
          <SearchIcon className="size-3.5" />
          <T>Clear search</T>
        </Button>
        <Button size="sm" variant="ghost-muted" disabled={refreshing} onClick={onRefresh}>
          <RefreshIcon size="sm" refreshing={refreshing} />
          {refreshing ? gt("Checking...") : gt("Check again")}
        </Button>
      </EmptyNote>
    );
  }

  return (
    <EmptyNote
      title={filtered ? gt("Nothing under these filters") : gt("No pull requests")}
      description={
        filtered
          ? gt("Widen the state, involvement or project filter to see more.")
          : gt("Pull requests from every project in this workspace appear here.")
      }
    >
      {canLoadMore ? (
        <Button size="sm" variant="ghost-muted" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? gt("Loading...") : gt("Load more pull requests")}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost-muted" disabled={refreshing} onClick={onRefresh}>
        <RefreshIcon size="sm" refreshing={refreshing} />
        {refreshing ? gt("Checking...") : gt("Check again")}
      </Button>
    </EmptyNote>
  );
}
