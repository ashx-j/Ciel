import { DiffStatLabel } from "./DiffStatLabel";
import type { TimelineWorkEntry } from "./timelineRowContext";

/** What trails the live tool's label: an edit's line counts. */
export function LiveToolExtras({ entry }: { entry: TimelineWorkEntry }) {
  const item = entry.projectedItem?.item;
  if (
    item?.type !== "file_change" ||
    (item.additions === undefined && item.deletions === undefined)
  )
    return null;
  return (
    <DiffStatLabel
      additions={item.additions ?? 0}
      deletions={item.deletions ?? 0}
      layout="inline"
      className="shrink-0 text-xs"
    />
  );
}
