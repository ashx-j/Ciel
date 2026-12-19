import { useLayoutEffect, useRef, type ReactNode } from "react";

import { typeIn } from "~/lib/typedReveal";

/**
 * Types its text in character by character with a caret, in at most 0.6 seconds. `revealKey`
 * names the text, so the same text is typed once even when the row remounts.
 */
export function TypedReveal({
  revealKey,
  text,
  enabled,
  children,
}: {
  revealKey: string;
  text: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- types the committed text in through the DOM, so no frame re-renders the row
  useLayoutEffect(() => {
    if (!enabled || !containerRef.current) return;
    return typeIn(containerRef.current, caretRef.current, revealKey);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- typeIn reads the rendered text from the DOM, so a new `text` must type its new characters in.
  }, [enabled, revealKey, text]);
  return (
    <span ref={containerRef} className="relative line-clamp-4">
      {children}
      <span ref={caretRef} aria-hidden className="typed-reveal-caret" />
    </span>
  );
}
