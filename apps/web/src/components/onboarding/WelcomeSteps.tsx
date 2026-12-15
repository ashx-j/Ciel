import { useGT } from "gt-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import "./welcomeSteps.css";

const WELCOME_STEPS = ["agents", "machines", "projects"] as const;
type WelcomeStep = (typeof WELCOME_STEPS)[number];

// Matches the leave animation in welcomeSteps.css.
const LEAVE_MS = 130;

interface WelcomeStepState {
  readonly step: WelcomeStep;
  readonly phase: "idle" | "leaving" | "entering";
  readonly direction: 1 | -1;
}

/** Which welcome page shows, and the leave and enter phases that animate a change of page. */
export function useWelcomeSteps() {
  const [state, setState] = useState<WelcomeStepState>({
    step: "agents",
    phase: "idle",
    direction: 1,
  });
  const leaveTimerRef = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the timer of a page change still in flight when the flow unmounts
  useEffect(
    () => () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    },
    [],
  );

  const goTo = (next: WelcomeStep) => {
    if (next === state.step || state.phase === "leaving") return;
    const direction = WELCOME_STEPS.indexOf(next) > WELCOME_STEPS.indexOf(state.step) ? 1 : -1;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setState({ step: next, phase: "idle", direction });
      return;
    }
    setState({ step: state.step, phase: "leaving", direction });
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      setState({ step: next, phase: "entering", direction });
    }, LEAVE_MS);
  };

  return { ...state, index: WELCOME_STEPS.indexOf(state.step), goTo };
}

/** One welcome page. Its direct children are the blocks that arrive one after another. */
export function WelcomeStepFrame({
  step,
  phase,
  direction,
  children,
}: Pick<WelcomeStepState, "step" | "phase" | "direction"> & { readonly children: ReactNode }) {
  const gt = useGT();
  const number = WELCOME_STEPS.indexOf(step) + 1;
  return (
    <div
      // A new element per page, so the enter animation runs again.
      key={step}
      data-welcome-step={step}
      data-phase={phase}
      style={{ "--welcome-step-direction": direction } as CSSProperties}
      className="flex flex-col"
    >
      {children}
      <p className="sr-only" aria-live="polite">
        {gt("Step {number} of {total}", { number, total: WELCOME_STEPS.length })}
      </p>
    </div>
  );
}

export function WelcomeStepDots({
  index,
  className,
}: {
  readonly index: number;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1.5", className)} aria-hidden>
      {WELCOME_STEPS.map((step, stepIndex) => (
        <span
          key={step}
          data-welcome-step-dot
          className={cn(
            "h-1 rounded-full",
            stepIndex === index
              ? "w-6 bg-foreground"
              : stepIndex < index
                ? "w-1.5 bg-foreground/45"
                : "w-1.5 bg-foreground/15",
          )}
        />
      ))}
    </div>
  );
}

export function WelcomeStepHeader({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <header>
      <h1 className="text-3xl leading-tight font-semibold tracking-tighter text-foreground sm:text-4xl">
        {title}
      </h1>
      {children ? <div className="mt-2.5 text-sm text-muted-foreground">{children}</div> : null}
    </header>
  );
}

/** A page's buttons: the main one across the full width, with the others under it. */
export function WelcomeStepFooter({ children }: { readonly children: ReactNode }) {
  return (
    <div className="mt-8 grid gap-2 [--control-radius:0.75rem] [--primary:var(--foreground)] [--primary-foreground:var(--background)]">
      {children}
    </div>
  );
}

/**
 * One view of a page that swaps its whole content, such as a question it has to ask. A view
 * arrives like a page each time it shows: on mount, on a new `viewKey`, and when `hidden` ends,
 * from the right for `1` and the left for `-1`. A hidden view stays mounted and keeps running.
 */
export function WelcomeStepView({
  viewKey,
  direction,
  hidden = false,
  children,
}: {
  readonly viewKey: string;
  readonly direction: 1 | -1 | null;
  readonly hidden?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      key={viewKey}
      data-welcome-view
      className={hidden ? "hidden" : "contents"}
      style={
        direction === null
          ? undefined
          : ({ "--welcome-step-direction": direction } as CSSProperties)
      }
    >
      {children}
    </div>
  );
}
