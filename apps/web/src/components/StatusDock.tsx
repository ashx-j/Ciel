import type { ReactNode } from "react";

/** A bar under a viewer's content: where the thing shown stands, and what to do next. */
export function StatusDock({
  label,
  icon,
  status,
  detail,
  children,
}: {
  label: string;
  icon: ReactNode;
  status: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 px-2.5 pt-1 pb-2.5">
      <div
        role="group"
        aria-label={label}
        className="@container/status-dock flex min-h-13 min-w-0 items-center gap-2.5 rounded-xl border border-border bg-card py-2 pr-2 pl-3 shadow-composer dark:shadow-composer-dark"
      >
        {icon}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold leading-5">{status}</p>
          {detail ? (
            <div className="flex min-h-4 min-w-0 items-center text-xs text-muted-foreground">
              {detail}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">{children}</div>
      </div>
    </div>
  );
}
