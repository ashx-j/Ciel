import { secondTick } from "@t3tools/client-runtime/clock";

const ENTER = [
  { opacity: 0, transform: "translateY(55%)" },
  { opacity: 1, transform: "translateY(0)" },
];
const LEAVE = [
  { opacity: 1, transform: "translateY(0)" },
  { opacity: 0, transform: "translateY(-55%)" },
];
const isDigit = (char: string | undefined) => char !== undefined && char >= "0" && char <= "9";

/**
 * Whether `next` can roll in from `previous`. Characters line up from the right, so "9s" rolls to
 * "10s" by turning the 9 into a 0. Only digits may differ, and `next` may only add digits in front.
 */
export function rollsFrom(previous: string, next: string): boolean {
  if (next.length < previous.length) return false;
  for (let fromEnd = 1; fromEnd <= next.length; fromEnd++) {
    const before = previous[previous.length - fromEnd];
    const after = next[next.length - fromEnd];
    if (before === after) continue;
    if (!isDigit(after) || (before !== undefined && !isDigit(before))) return false;
  }
  return true;
}

function cell(char: string): HTMLSpanElement {
  const outer = document.createElement("span");
  outer.className = "rolling-digit";
  const inner = document.createElement("span");
  inner.textContent = char;
  outer.append(inner);
  return outer;
}

function enter(target: HTMLElement) {
  target.firstElementChild?.animate(ENTER, {
    duration: 260,
    easing: "cubic-bezier(0.2,0.8,0.2,1)",
  });
}

/**
 * Like `tickTextContent`, but a digit that changes rolls to its new value. The node's
 * `textContent` is always the formatted text.
 */
export function tickRollingText(format: (nowMs: number) => string, live: boolean) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    let shown: string | null = null;
    const write = () => {
      const text = format(Date.now());
      if (text === shown) return;
      const previous = shown;
      shown = text;
      const rolls =
        previous !== null &&
        rollsFrom(previous, text) &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!rolls) {
        node.replaceChildren(...Array.from(text, cell));
        return;
      }
      for (let added = text.length - previous.length; added > 0; added--) {
        const lead = cell(text[added - 1]!);
        node.prepend(lead);
        enter(lead);
      }
      Array.from(node.children).forEach((child, index) => {
        const inner = child.firstElementChild;
        const char = text[index]!;
        if (!(child instanceof HTMLElement) || !inner || inner.textContent === char) return;
        // The old digit leaves as the cell's ::before, so it never joins the node's text.
        child.dataset.from = inner.textContent ?? "";
        inner.textContent = char;
        enter(child);
        child
          .animate(LEAVE, { duration: 150, easing: "ease-in", pseudoElement: "::before" })
          .finished.then(
            () => delete child.dataset.from,
            () => undefined,
          );
      });
    };
    write();
    return live ? secondTick.subscribe(write) : undefined;
  };
}
