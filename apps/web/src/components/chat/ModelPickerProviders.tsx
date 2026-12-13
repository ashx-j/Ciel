import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@t3tools/contracts";
import { memo, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg("{label}: Disabled in settings.", { label }));
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg("{label}: Unavailable. {message}", { label, message })
        : entry.status === "warning"
          ? msg("{label}: Limited. {message}", { label, message })
          : msg("{label}: Not ready. {message}", { label, message }),
    );
  }
  return resolve(
    entry.status === "error"
      ? msg("{label}: Unavailable.", { label })
      : entry.status === "warning"
        ? msg("{label}: Limited.", { label })
        : msg("{label}: Not ready.", { label }),
  );
}

const PROVIDER_BUTTON =
  "relative isolate flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] focus-visible:outline-none aria-pressed:bg-foreground/[0.09]";

/** The picker's bottom row: Favorites, then one button per provider, centered. */
export const ModelPickerProviders = memo(function ModelPickerProviders(props: {
  /** Null while a search lists every provider's models. */
  selectedInstanceId: ProviderInstanceId | "favorites" | null;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
}) {
  const m = useMessages();
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  // The row scrolls without a scrollbar once full, so a faded edge shows where more providers are.
  const [hiddenEdges, setHiddenEdges] = useState({ start: false, end: false });
  const updateHiddenEdges = (row: HTMLElement) => {
    const start = row.scrollLeft > 1;
    const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setHiddenEdges((current) =>
      current.start === start && current.end === end ? current : { start, end },
    );
  };

  return (
    <Toolbar.Root
      ref={(row: HTMLDivElement | null) => {
        if (!row) return;
        return observeResize(row, () => updateHiddenEdges(row));
      }}
      onScroll={(event) => updateHiddenEdges(event.currentTarget)}
      style={
        hiddenEdges.start || hiddenEdges.end
          ? {
              maskImage: `linear-gradient(to right, ${hiddenEdges.start ? "transparent, black 1.5rem" : "black"}, ${hiddenEdges.end ? "black calc(100% - 1.5rem), transparent" : "black"})`,
            }
          : undefined
      }
      className="flex min-w-0 shrink-0 items-center justify-center-safe gap-1 overflow-x-auto py-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-model-picker-providers="true"
      aria-label={m(msg("Providers"))}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowUp") {
          event.preventDefault();
          props.onFocusSearch();
        }
      }}
    >
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Toolbar.Button
                className={PROVIDER_BUTTON}
                onClick={() => props.onSelectInstance("favorites")}
                type="button"
                aria-label={m(msg("Favorites"))}
                aria-pressed={props.selectedInstanceId === "favorites"}
                data-model-picker-provider="favorites"
              >
                <StarIcon className="size-4.5 shrink-0 fill-current" aria-hidden />
              </Toolbar.Button>
            }
          />
          <TooltipPopup side="top" sideOffset={6}>
            <T>Favorites</T>
          </TooltipPopup>
        </Tooltip>
        <div className="mx-0.5 h-4 shrink-0 border-l border-border/70" aria-hidden="true" />
      </>

      {props.instanceEntries.map((entry) => {
        const isUnavailable = !isProviderInstancePickerReady(entry);
        const isContextDisabled = props.disabledInstanceIds?.has(entry.instanceId) ?? false;
        const unavailableSelectionIsReachable =
          props.selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
        const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
        const isSelected = props.selectedInstanceId === entry.instanceId;
        const isHovered = hoveredInstanceId === entry.instanceId;
        const showInstanceBadge = shouldShowInstanceBadge(entry, props.instanceEntries);

        const tooltip = isUnavailable
          ? describeUnavailableInstance(entry, m)
          : isContextDisabled
            ? (props.getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
            : entry.displayName;

        const button = (
          <Toolbar.Button
            className={cn(
              PROVIDER_BUTTON,
              isDisabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
            )}
            data-provider-accent-color={entry.accentColor}
            data-model-picker-provider={entry.instanceId}
            onClick={() => !isDisabled && props.onSelectInstance(entry.instanceId)}
            onMouseEnter={() => setHoveredInstanceId(entry.instanceId)}
            onMouseLeave={() =>
              setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
            }
            onFocus={() => setHoveredInstanceId(entry.instanceId)}
            onBlur={() =>
              setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
            }
            disabled={isDisabled}
            focusableWhenDisabled={!isDisabled}
            aria-pressed={isSelected}
            type="button"
            aria-label={isUnavailable || isContextDisabled ? tooltip : entry.displayName}
          >
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={entry.displayName}
              accentColor={entry.accentColor}
              showBadge={showInstanceBadge}
              className="z-30 size-5"
              iconClassName="size-4.5"
              indicatorBackground={
                (isHovered || isSelected) && !isDisabled ? "var(--muted)" : "var(--popover)"
              }
              {...(entry.accentColor ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" } : {})}
            />
          </Toolbar.Button>
        );

        return (
          <Tooltip key={entry.instanceId}>
            <TooltipTrigger
              render={isDisabled ? <span className="block">{button}</span> : button}
            />
            <TooltipPopup side="top" sideOffset={6}>
              {tooltip}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </Toolbar.Root>
  );
});
