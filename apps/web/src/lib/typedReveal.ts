const HIGHLIGHT = "typed-reveal-untyped";
const MIN_CHARS_PER_SECOND = 250;
const MAX_SECONDS = 0.6;
const REMEMBERED = 64;

/** How far each text has been typed, so a row that remounts does not type its text again. */
const progress = new Map<string, { text: string; shown: number }>();

/** Characters per second that type `remaining` characters in at most `MAX_SECONDS`. */
export function typingRate(remaining: number): number {
  return Math.max(MIN_CHARS_PER_SECOND, remaining / MAX_SECONDS);
}

/**
 * Where typing resumes in `text`: after what was already typed, as far as `text` still starts the
 * same way. Markdown that closes mid-stream changes earlier characters, so only those retype.
 */
export function typingStart(
  previous: { text: string; shown: number } | undefined,
  text: string,
): number {
  if (!previous) return 0;
  const limit = Math.min(previous.shown, text.length);
  let shared = 0;
  while (shared < limit && previous.text[shared] === text[shared]) shared++;
  return shared;
}

function untypedHighlight(): Highlight | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") {
    return null;
  }
  const existing = CSS.highlights.get(HIGHLIGHT);
  if (existing) return existing;
  const created = new Highlight();
  CSS.highlights.set(HIGHLIGHT, created);
  return created;
}

function locate(container: Node, index: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let passed = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue;
    if (index < passed + node.length) return { node, offset: index - passed };
    passed += node.length;
    last = node;
  }
  return last ? { node: last, offset: last.length } : null;
}

/** Whether `key` has been typed before, so showing it again would not type it. */
export function wasTyped(key: string): boolean {
  return progress.has(key);
}

function remember(key: string, text: string, shown: number) {
  progress.delete(key);
  progress.set(key, { text, shown });
  if (progress.size > REMEMBERED) progress.delete(progress.keys().next().value!);
}

/**
 * Types the text already laid out in `container`: the text keeps its final layout and the part not
 * typed yet is painted transparent, so no word moves while it types. `key` names the text across
 * remounts. Call it after each commit that changes the text, and call the result to stop.
 */
export function typeIn(container: HTMLElement, caret: HTMLElement | null, key: string): () => void {
  const text = container.textContent ?? "";
  const length = text.length;
  const start = typingStart(progress.get(key), text);
  const highlight = untypedHighlight();
  if (
    highlight === null ||
    start >= length ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    remember(key, text, length);
    return () => undefined;
  }
  const rate = typingRate(length - start);
  const untyped = document.createRange();
  untyped.selectNodeContents(container);
  const first = locate(container, start);
  if (first) untyped.setStart(first.node, first.offset);
  highlight.add(untyped);
  remember(key, text, start);
  const startedAt = performance.now();
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    highlight.delete(untyped);
    caret?.removeAttribute("data-typing");
  };
  const step = (now: number) => {
    // A frame's timestamp can be earlier than the time read when typing started.
    const shown = Math.min(length, start + (rate * Math.max(0, now - startedAt)) / 1000);
    remember(key, text, shown);
    const next = locate(container, Math.floor(shown));
    if (shown >= length || next === null) {
      stop();
      return;
    }
    untyped.setStart(next.node, next.offset);
    if (caret) {
      const edge = document.createRange();
      edge.setStart(next.node, next.offset);
      edge.setEnd(next.node, Math.min(next.node.length, next.offset + 1));
      const at = edge.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      caret.style.transform = `translate(${at.left - box.left}px, ${at.top - box.top}px)`;
      caret.style.height = `${at.height}px`;
      caret.setAttribute("data-typing", "");
    }
    frame = requestAnimationFrame(step);
  };
  // Placing the caret measures text, so the first step waits for the frame's own layout instead
  // of forcing one during this commit.
  frame = requestAnimationFrame(step);
  return stop;
}
