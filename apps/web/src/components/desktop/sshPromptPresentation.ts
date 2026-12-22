import { useEffect, useSyncExternalStore } from "react";

let inlineHosts = 0;
const listeners = new Set<() => void>();

function setInlineHosts(next: number) {
  inlineHosts = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const readShownInline = () => inlineHosts > 0;

/**
 * While the calling component is mounted, it shows the desktop's SSH prompts inside its own page,
 * and the app-wide prompt dialogs stay closed.
 */
export function useInlineSshPrompts(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the caller as the page that shows SSH prompts, until it unmounts
  useEffect(() => {
    setInlineHosts(inlineHosts + 1);
    return () => setInlineHosts(inlineHosts - 1);
  }, []);
}

export function useSshPromptsShownInline(): boolean {
  return useSyncExternalStore(subscribe, readShownInline, () => false);
}
