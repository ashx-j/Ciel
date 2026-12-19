import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { initialRoll, rollTo, settleRoll } from "./LiveRoll.logic";

// Matches --live-roll-duration and --live-roll-ease in index.css.
const ROLL_MS = 320;
const ROLL_EASE = "cubic-bezier(0.2, 0.9, 0.25, 1)";
const FADE_IN = [{ opacity: 0 }, { opacity: 1 }];
// A row that just mounted is catching up with the thread, as after switching back to it.
const SETTLING_MS = 500;

/**
 * Tracks the faces a `LiveRoll` shows. Each face keeps the data it showed when it stopped being
 * current, so it can still render while it turns away. `data` should keep its identity while it
 * is unchanged, as timeline rows do.
 */
export function useLiveRoll<Data>(faceKey: string, data: Data, backward: boolean) {
  const [shown, setShown] = useState({ key: faceKey, data });
  const [roll, setRoll] = useState(() => initialRoll<Data>(faceKey));
  if (shown.key !== faceKey) {
    setRoll(rollTo(roll, faceKey, shown.data, backward ? -1 : 1));
    setShown({ key: faceKey, data });
  } else if (shown.data !== data) {
    setShown({ key: faceKey, data });
  }
  return { roll, data, settle: () => setRoll(settleRoll) };
}

/**
 * Shows the live row as one face of a 4-sided slab. When the face key changes, the slab turns a
 * quarter: the old face tips away and the new one comes up from below, or down from above when
 * the turn is backward. A turn that starts while another is running carries on from the slab's
 * current pose.
 */
export function LiveRoll<Data>({
  state,
  renderFace,
}: {
  state: ReturnType<typeof useLiveRoll<Data>>;
  /** `current` is false for a face turning away; it should keep what it showed. */
  renderFace: (data: Data, current: boolean) => ReactNode;
}) {
  const { roll, data, settle } = state;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const mountedAtRef = useRef(0);
  // The step the user last saw the slab rest on. Several turns can commit before one frame.
  const restingStepRef = useRef(roll.step);
  const turning = roll.faces.length > 1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records when the slab's DOM mounted, read by the turn effect below
  useLayoutEffect(() => {
    mountedAtRef.current = performance.now();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the slab's CSS transition after the new face commits, and settles it when no transition will end
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    if (!turning) {
      restingStepRef.current = roll.step;
      delete wrapper.dataset.rolling;
      return;
    }
    if (
      document.visibilityState === "hidden" ||
      performance.now() - mountedAtRef.current < SETTLING_MS ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      settle();
      return;
    }
    // A tab hidden before the frame can defer it until the user returns.
    const settleIfHidden = () => {
      if (document.visibilityState !== "hidden") return;
      cancelAnimationFrame(frame);
      settle();
    };
    let fallback = 0;
    // Commits before the frame share one style pass.
    const frame = requestAnimationFrame(() => {
      document.removeEventListener("visibilitychange", settleIfHidden);
      if (wrapper.dataset.rolling === undefined) {
        const depth = wrapper.offsetHeight / 2;
        // The slab takes its 3D pose on the outgoing face first, so the turn has a pose to leave.
        wrapper.style.setProperty("--live-roll-step", String(restingStepRef.current));
        wrapper.style.setProperty("--live-roll-depth", `${depth}px`);
        wrapper.dataset.rolling = "armed";
        wrapper.getBoundingClientRect();
      }
      wrapper.dataset.rolling = "turning";
      if (wrapper.style.getPropertyValue("--live-roll-step") !== String(roll.step)) {
        wrapper.style.setProperty("--live-roll-step", String(roll.step));
        wrapper
          .querySelector(":scope > .live-roll-slab > .live-roll-face[data-current]")
          ?.animate(FADE_IN, { duration: ROLL_MS, easing: ROLL_EASE });
      }
      // A tab hidden mid-turn may never fire transitionend.
      fallback = window.setTimeout(settle, ROLL_MS + 150);
    });
    document.addEventListener("visibilitychange", settleIfHidden);
    return () => {
      document.removeEventListener("visibilitychange", settleIfHidden);
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
    };
  }, [turning, roll.step, settle]);

  return (
    <div ref={wrapperRef} className="live-roll w-full min-w-0">
      <div
        className="live-roll-slab"
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget || event.propertyName !== "transform") return;
          // A turn waiting for its frame has not started, so the transition that ended is older.
          if (
            wrapperRef.current?.style.getPropertyValue("--live-roll-step") !== String(roll.step)
          ) {
            return;
          }
          settle();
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
              {current
                ? renderFace(data, true)
                : face.node === null
                  ? null
                  : renderFace(face.node, false)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
