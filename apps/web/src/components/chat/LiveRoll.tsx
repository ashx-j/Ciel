import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { initialRoll, rollTo, settleRoll } from "./LiveRoll.logic";

// Matches --live-roll-duration in index.css.
const ROLL_MS = 320;

/**
 * Tracks the faces a `LiveRoll` shows. Call it above any element that changes type with the row,
 * so the faces outlive the roll's own DOM.
 */
export function useLiveRoll(faceKey: string, node: ReactNode, backward: boolean) {
  const [shown, setShown] = useState({ key: faceKey, node });
  const [roll, setRoll] = useState(() => initialRoll<ReactNode>(faceKey));
  if (shown.key !== faceKey) {
    setRoll(rollTo(roll, faceKey, shown.node, backward ? -1 : 1));
    setShown({ key: faceKey, node });
  } else if (shown.node !== node) {
    setShown({ key: faceKey, node });
  }
  return { roll, node, settle: () => setRoll(settleRoll) };
}

/**
 * Shows the live row as one face of a 4-sided slab. When the face key changes, the slab turns a
 * quarter: the old face tips away and the new one comes up from below, or down from above when
 * the turn is backward.
 */
export function LiveRoll({ state }: { state: ReturnType<typeof useLiveRoll> }) {
  const { roll, node, settle } = state;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const turning = roll.faces.length > 1;
  const from = roll.faces.at(-2)?.step ?? roll.step;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the slab's CSS transition after the new face commits, and settles it when no transition will end
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    if (!turning) {
      delete wrapper.dataset.rolling;
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      settle();
      return;
    }
    if (wrapper.dataset.rolling === undefined) {
      // The slab takes its 3D pose on the outgoing face first, so the turn has a pose to leave.
      wrapper.style.setProperty("--live-roll-depth", `${wrapper.offsetHeight / 2}px`);
      wrapper.style.setProperty("--live-roll-step", String(from));
      wrapper.dataset.rolling = "armed";
      wrapper.getBoundingClientRect();
    }
    wrapper.dataset.rolling = "turning";
    wrapper.style.setProperty("--live-roll-step", String(roll.step));
    // A hidden tab ends no transition.
    const fallback = window.setTimeout(settle, ROLL_MS + 150);
    return () => window.clearTimeout(fallback);
  }, [turning, from, roll.step, settle]);

  return (
    <div ref={wrapperRef} className="live-roll w-full min-w-0">
      <div
        className="live-roll-slab"
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget && event.propertyName === "transform") settle();
        }}
      >
        {roll.faces.map((face, index) => {
          const current = index === roll.faces.length - 1;
          return (
            <div
              key={face.id}
              className="live-roll-face"
              data-current={current ? "" : undefined}
              aria-hidden={current ? undefined : true}
              inert={!current}
              style={{ "--live-roll-face": face.step } as CSSProperties}
            >
              {current ? node : face.node}
            </div>
          );
        })}
      </div>
    </div>
  );
}
