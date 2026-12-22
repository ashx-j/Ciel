import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { wasTyped } from "~/lib/typedReveal";

// A thought replaced sooner than this would only flash in and out.
const OPEN_AFTER_MS = 150;
const RESIZE_MS = 240;
// Starts gently: a fast start moves most of the height in the first frame, which reads as a jump.
const RESIZE_EASE = "cubic-bezier(0.45, 0, 0.2, 1)";

/**
 * Whether the live row shows its thought line. The line opens once a thought has lasted
 * `OPEN_AFTER_MS`, or at once, without opening motion, for a thought typed before, as when the row
 * remounts. It stays open while thoughts follow.
 */
export function useThoughtOpen(thoughtId: string | undefined): { open: boolean; instant: boolean } {
  const [state, setState] = useState(() => {
    const typed = thoughtId !== undefined && wasTyped(thoughtId);
    return { open: typed, instant: typed };
  });
  if (thoughtId === undefined && state.open) setState({ open: false, instant: false });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that opens the line once the thought has lasted
  useEffect(() => {
    if (thoughtId === undefined || state.open) return;
    const timer = window.setTimeout(
      () => setState({ open: true, instant: false }),
      wasTyped(thoughtId) ? 0 : OPEN_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [thoughtId, state.open]);
  return state;
}

/**
 * Holds the thought line. It opens from nothing, and when a new thought wraps to a different
 * number of lines its height eases to the new one, so the rows below never move in one frame.
 */
export function LiveThoughtBox({
  opensInstantly,
  children,
}: {
  opensInstantly: boolean;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const heightRef = useRef<number | null>(opensInstantly ? null : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the committed height after each render and animates the box from the height it last showed
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const resizing = box.getAnimations();
    const shown = resizing.length > 0 ? box.getBoundingClientRect().height : heightRef.current;
    for (const animation of resizing) animation.cancel();
    const height = box.getBoundingClientRect().height;
    heightRef.current = height;
    if (shown === null || Math.abs(shown - height) < 0.5) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    box.animate([{ height: `${shown}px` }, { height: `${height}px` }], {
      duration: RESIZE_MS,
      easing: RESIZE_EASE,
    });
  });
  return (
    <div ref={boxRef} className="w-full min-w-0 overflow-clip">
      {children}
    </div>
  );
}
