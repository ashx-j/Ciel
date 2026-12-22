import type { OrchestrationV2PendingBackgroundTask, TurnItemId } from "@t3tools/contracts";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  BotIcon,
  CircleDashedIcon,
  SquareIcon,
  TerminalIcon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { m } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BackgroundWorkDetails } from "./BackgroundWorkDetails";
import type { backgroundWorkNowItem } from "./ThreadActivityBanners";
import { ActivityShimmerOverlay } from "./TimelineRowParts";

export type BackgroundWork = Parameters<typeof backgroundWorkNowItem>[0] & {
  /** Set when the user may stop 1 command and leave the other work running. */
  readonly commandStop?: {
    readonly stoppableItemIds: ReadonlySet<TurnItemId>;
    readonly stoppingItemIds: ReadonlySet<TurnItemId>;
    readonly onStop: (itemId: TurnItemId) => void;
  };
};

type WorkKind = OrchestrationV2PendingBackgroundTask["kind"];

const KIND_ICONS: Record<WorkKind, LucideIcon> = {
  subagent: BotIcon,
  command: TerminalIcon,
  monitor: ActivityIcon,
  background_task: CircleDashedIcon,
};

// Distance from the bar's left edge to the tab, which the popover's left edge matches.
const TAB_INSET = 26;
const CORNER = 9;
const POUR_MS = 520;
const LEAVE_MS = 200;
const POP = "cubic-bezier(0.34, 1.56, 0.64, 1)";
const OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

const fill = "var(--chat-composer-glass-surface, var(--popover))";
const line = "var(--chat-composer-outline)";
// Concave corners where the tab meets the bar: a ring of outline color around a transparent quarter circle.
const cornerStyle = (side: "left" | "right"): CSSProperties => ({
  top: 0,
  width: CORNER,
  height: CORNER,
  [side === "left" ? "right" : "left"]: "100%",
  background: `radial-gradient(circle at ${side === "left" ? "0" : "100%"} 100%, transparent ${CORNER - 1}px, ${line} ${CORNER - 1}px, ${line} ${CORNER}px, ${fill} ${CORNER}px)`,
});

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Pending background work as a tab hanging from the thread's one-row composer bar. Mount it in
 * the row under the bar; it keeps the last work on screen while it animates out.
 */
export function BackgroundWorkTab({ work }: { readonly work: BackgroundWork | null }) {
  const [last, setLast] = useState(work);
  if (work !== null && work !== last) setLast(work);
  const shown = work ?? last;
  if (shown === null || shown.tasks.length === 0) return null;
  return <Tab work={shown} leaving={work === null} onLeft={() => setLast(null)} />;
}

function Tab({
  work,
  leaving,
  onLeft,
}: {
  readonly work: BackgroundWork;
  readonly leaving: boolean;
  readonly onLeft: () => void;
}) {
  const messages = useMessages();
  const presentation = presentPendingBackgroundWork(work.tasks, messages);
  const [open, setOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const tabRef = useRef<HTMLButtonElement>(null);
  const shapeRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const ghostRef = useRef<HTMLSpanElement>(null);
  const [appearedAt] = useState(() => performance.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the pour-in animation on the tab's DOM nodes once, on mount
  useLayoutEffect(() => {
    const tab = tabRef.current;
    const shape = shapeRef.current;
    if (!tab || !shape) return;
    if (reducedMotion()) {
      const fade = tab.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 150,
        easing: "ease-out",
      });
      return () => fade.cancel();
    }
    const pour = shape.animate(
      [
        { transform: "scale(0.72, 0)", offset: 0, easing: "cubic-bezier(0.3, 0, 0.2, 1)" },
        { transform: "scale(1.03, 1.12)", offset: 0.55, easing: "cubic-bezier(0.4, 0, 0.3, 1)" },
        { transform: "scale(0.995, 0.97)", offset: 0.8, easing: "ease-in-out" },
        { transform: "scale(1, 1)", offset: 1 },
      ],
      { duration: POUR_MS },
    );
    const drop = labelRef.current?.animate(
      [
        { opacity: 0, transform: "translateY(-7px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { delay: 150, duration: 300, easing: OUT, fill: "backwards" },
    );
    return () => {
      pour.cancel();
      drop?.cancel();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the leave animation on the tab's DOM nodes and unmounts it when done
  useLayoutEffect(() => {
    const tab = tabRef.current;
    const shape = shapeRef.current;
    const content = contentRef.current;
    if (!leaving || !tab || !shape || !content) return;
    if (reducedMotion()) {
      const fade = tab.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 150,
        fill: "forwards",
      });
      void fade.finished.then(onLeft, () => undefined);
      return () => fade.cancel();
    }
    const easing = "cubic-bezier(0.4, 0, 1, 1)";
    const fadeContent = content.animate(
      [
        { opacity: 1, transform: "translateY(0)" },
        { opacity: 0, transform: "translateY(-7px)" },
      ],
      { duration: 120, easing, fill: "forwards" },
    );
    const retract = shape.animate([{ transform: "scale(1, 1)" }, { transform: "scale(0.72, 0)" }], {
      duration: LEAVE_MS,
      easing,
      fill: "forwards",
    });
    void retract.finished.then(onLeft, () => undefined);
    return () => {
      fadeContent.cancel();
      retract.cancel();
    };
  }, [leaving, onLeft]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the label when the full tab would run into the model control portalled into the same row
  useLayoutEffect(() => {
    const tab = tabRef.current;
    const row = tab?.parentElement;
    if (!tab || !row) return;
    const measure = () => {
      const ledge = row.querySelector("[data-composer-ledge]");
      if (!(ledge instanceof HTMLElement)) {
        setCompact(false);
        return;
      }
      const labelShown = labelRef.current !== null;
      const labelWidth = (ghostRef.current?.offsetWidth ?? 0) + 8;
      const fullWidth = tab.offsetWidth + (labelShown ? 0 : labelWidth);
      setCompact(TAB_INSET + fullWidth + 8 > ledge.offsetLeft);
    };
    let stopResize = () => {};
    const watch = () => {
      stopResize();
      const ledge = row.querySelector("[data-composer-ledge]");
      stopResize = observeResize(ledge ? [row, tab, ledge] : [row, tab], measure);
      measure();
    };
    const mutations = new MutationObserver(watch);
    mutations.observe(row, { childList: true });
    watch();
    return () => {
      stopResize();
      mutations.disconnect();
    };
  }, []);

  if (presentation === null) return null;

  const rows = presentation.items.map((item) => {
    const task = work.tasks.find((pending) => pending.taskId === item.taskId);
    // Same key derivePendingBackgroundWork gives turn-item tasks; subagent items carry progress.
    const itemKey = task?.nativeItemId ?? item.taskId;
    const turnItem = work.turnItems.findLast(
      (candidate) => (candidate.nativeItemRef?.nativeId || candidate.id) === itemKey,
    );
    const startedAtMs = turnItem?.startedAt ? DateTime.toEpochMillis(turnItem.startedAt) : null;
    const stopItemId =
      turnItem && work.commandStop?.stoppableItemIds.has(turnItem.id) ? turnItem.id : null;
    const base = { item, startedAtMs, stopItemId, monoTitle: false, detail: null as string | null };
    if (item.kind === "subagent") {
      const progress = turnItem?.type === "subagent" ? turnItem.progress : undefined;
      return {
        ...base,
        title: item.label,
        detail: progress?.replace(/\s+/gu, " ").trim() || null,
      };
    }
    if (item.kind !== "command" && item.kind !== "monitor") return { ...base, title: item.label };
    const rawCommand =
      task?.command ?? (turnItem?.type === "command_execution" ? turnItem.input : undefined);
    const command = rawCommand?.trim() ? commandDisplayText(rawCommand) : null;
    const description = task?.description?.trim();
    if (command === null) return { ...base, title: item.label };
    if (!description || description === rawCommand?.trim() || description === command) {
      return { ...base, title: command, monoTitle: true };
    }
    return { ...base, title: description, detail: command };
  });

  const kinds: Array<{ kind: WorkKind; count: number }> = [];
  for (const item of presentation.items) {
    const group = kinds.find((entry) => entry.kind === item.kind);
    if (group) group.count += 1;
    else kinds.push({ kind: item.kind, count: 1 });
  }

  const label = presentation.waiting ? (
    <T context="followed by icons of the background work the agent waits for">Waiting for</T>
  ) : (
    <T context="followed by icons of the background work that is running">Running</T>
  );
  const stopLabel = work.stopping ? (
    <T>Stopping...</T>
  ) : rows.length > 1 ? (
    <T context="verb, stops every piece of background work">Stop all</T>
  ) : (
    <T context="verb, stops background work">Stop</T>
  );

  const someRowStops = rows.some((row) => row.stopItemId !== null);
  const onlyRowStops = rows.length === 1 && someRowStops;

  const anchor = () =>
    tabRef.current
      ?.closest('[data-slot="composer-shell"]')
      ?.querySelector('[data-slot="composer-host"]') ?? tabRef.current;

  return (
    <>
      <Popover open={open && !leaving} onOpenChange={setOpen}>
        <Tooltip disabled={open}>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <button
                    ref={tabRef}
                    type="button"
                    aria-label={presentation.title}
                    data-background-work-tab=""
                    // The shadow falls below and beside the tab, never up onto the bar.
                    className="group absolute z-30 h-7 cursor-pointer outline-none [clip-path:inset(0_-60px_-60px_-60px)]"
                    style={{ left: TAB_INSET, top: -1 }}
                  />
                }
              />
            }
          >
            <span
              ref={shapeRef}
              aria-hidden
              className={cn(
                "absolute inset-0 origin-top rounded-b-composer-tab border border-t-0",
                "shadow-composer-tab dark:shadow-composer-tab-dark",
                "group-focus-visible:outline-2 group-focus-visible:-outline-offset-2 group-focus-visible:outline-ring",
              )}
              style={{ background: fill, borderColor: line }}
            >
              <span className="absolute" style={cornerStyle("left")} />
              <span className="absolute" style={cornerStyle("right")} />
            </span>
            <span
              ref={contentRef}
              className="relative flex h-full items-center gap-2 px-3 pb-0.5 text-xs leading-4 whitespace-nowrap text-muted-foreground transition-colors duration-150 group-hover:text-foreground group-data-popup-open:text-foreground"
            >
              <span ref={ghostRef} aria-hidden className="invisible absolute">
                {label}
              </span>
              {compact ? null : (
                <span ref={labelRef}>
                  <span ref={observeVisibleAnimation} className="relative block overflow-hidden">
                    {label}
                    <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay>
                  </span>
                </span>
              )}
              <span className="inline-flex items-center gap-1.75">
                {kinds.map(({ kind, count }, index) => (
                  <KindMark
                    key={kind}
                    kind={kind}
                    count={count}
                    delayMs={230 + index * 70}
                    appearedAt={appearedAt}
                  />
                ))}
              </span>
            </span>
          </TooltipTrigger>
          <TooltipPopup side="bottom">{presentation.title}</TooltipPopup>
        </Tooltip>
        <PopoverPopup
          anchor={anchor}
          side="top"
          align="start"
          sideOffset={8}
          alignOffset={TAB_INSET}
          collisionAvoidance={{ side: "none" }}
          padding="none"
          className="w-82 max-w-[calc(100vw-2rem)]"
          aria-label={presentation.title}
        >
          <div className="p-1">
            {rows.map((row) => {
              const Icon = KIND_ICONS[row.item.kind];
              const childThreadId = row.item.childThreadId;
              const details = (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2.5 py-1.75 text-left outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    if (childThreadId) work.onOpenThread(childThreadId);
                    else setDetailsOpen(true);
                  }}
                >
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate text-2sm text-foreground",
                        row.monoTitle && "font-mono text-xs",
                      )}
                    >
                      {row.title}
                    </span>
                    {row.detail ? (
                      <span
                        className={cn(
                          "block truncate text-xs leading-4 text-muted-foreground",
                          row.item.kind !== "subagent" && "font-mono text-2xs",
                        )}
                      >
                        {row.detail}
                      </span>
                    ) : null}
                  </span>
                  {row.startedAtMs === null ? null : <ElapsedTime startedAtMs={row.startedAtMs} />}
                </button>
              );
              return (
                <div key={row.item.taskId} className="flex items-center gap-1">
                  {details}
                  {row.stopItemId !== null && work.commandStop ? (
                    <StopCommandButton
                      title={row.title}
                      itemId={row.stopItemId}
                      commandStop={work.commandStop}
                    />
                  ) : someRowStops ? (
                    <span aria-hidden className="size-7 shrink-0 sm:size-6" />
                  ) : null}
                </div>
              );
            })}
            {onlyRowStops ? null : (
              <>
                <div aria-hidden className="-mx-1 my-1 h-px bg-foreground/7" />
                <button
                  type="button"
                  disabled={work.stopDisabled}
                  className="flex w-full items-center gap-2.5 rounded-sm px-2.5 py-1.75 text-left text-2sm text-muted-foreground outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-64"
                  onClick={() => void work.onStop()}
                >
                  <SquareIcon aria-hidden className="size-3.5 shrink-0" />
                  {stopLabel}
                </button>
              </>
            )}
          </div>
        </PopoverPopup>
      </Popover>
      <BackgroundWorkDetails
        environmentId={work.environmentId}
        threadId={work.threadId}
        tasks={work.tasks}
        turnItems={work.turnItems}
        onOpenThread={work.onOpenThread}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
      />
    </>
  );
}

function KindMark({
  kind,
  count,
  delayMs,
  appearedAt,
}: {
  readonly kind: WorkKind;
  readonly count: number;
  readonly delayMs: number;
  readonly appearedAt: number;
}) {
  const Icon = KIND_ICONS[kind];
  const ref = useRef<HTMLSpanElement>(null);
  // A kind that shows up after the tab has settled pops in at once.
  const [delay] = useState(() => Math.max(0, delayMs - (performance.now() - appearedAt)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops the icon in on its DOM node once, on mount
  useLayoutEffect(() => {
    if (reducedMotion()) return;
    const pop = ref.current?.animate(
      [
        { opacity: 0, transform: "translateY(-6px) scale(0.5)" },
        { opacity: 1, transform: "translateY(0) scale(1)" },
      ],
      { delay, duration: 360, easing: POP, fill: "backwards" },
    );
    return () => pop?.cancel();
  }, [delay]);
  return (
    <span ref={ref} className="inline-flex items-center gap-0.5">
      <Icon aria-hidden className="size-3.5 shrink-0 text-foreground/82" />
      {count > 1 ? (
        <span className="text-2xs leading-none tabular-nums text-muted-foreground">{count}</span>
      ) : null}
    </span>
  );
}

function StopCommandButton({
  title,
  itemId,
  commandStop,
}: {
  readonly title: string;
  readonly itemId: TurnItemId;
  readonly commandStop: NonNullable<BackgroundWork["commandStop"]>;
}) {
  const gt = useGT();
  const stopping = commandStop.stoppingItemIds.has(itemId);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Stop {title}", { title })}
            disabled={stopping}
            onClick={() => commandStop.onStop(itemId)}
          />
        }
      >
        {stopping ? (
          <Spinner aria-hidden size="xs" />
        ) : (
          <SquareIcon aria-hidden className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="right">
        <T context="verb, stops one background command">Stop</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function ElapsedTime({ startedAtMs }: { readonly startedAtMs: number }) {
  return (
    <span
      ref={tickTextContent(
        (nowMs) => formatDuration(Math.max(1_000, nowMs - startedAtMs), m),
        true,
      )}
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
    />
  );
}
