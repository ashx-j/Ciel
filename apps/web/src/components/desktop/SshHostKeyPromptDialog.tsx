import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { DesktopSshHostKeyPromptRequest } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useRef, useState, useSyncExternalStore } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { Button } from "../ui/button";
import { useSshPromptsShownInline } from "./sshPromptPresentation";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

let promptQueue: readonly DesktopSshHostKeyPromptRequest[] = [];
const promptQueueListeners = new Set<() => void>();

function setPromptQueue(next: readonly DesktopSshHostKeyPromptRequest[]) {
  promptQueue = next;
  for (const listener of promptQueueListeners) listener();
}

function removeSshHostKeyPrompt(requestId: string) {
  if (!promptQueue.some((request) => request.requestId === requestId)) return;
  setPromptQueue(promptQueue.filter((request) => request.requestId !== requestId));
}

/**
 * Queues the desktop's requests to trust a new machine's SSH key for the life of the page, so a
 * request that arrives while no dialog is mounted still waits for one.
 */
export function startSshHostKeyPromptQueue(): () => void {
  const bridge = window.desktopBridge;
  if (!bridge) return () => undefined;
  const stopPrompts = bridge.onSshHostKeyPrompt((request) => {
    if (promptQueue.some((queued) => queued.requestId === request.requestId)) return;
    setPromptQueue([...promptQueue, request]);
  });
  const stopSettled = bridge.onSshHostKeyPromptSettled(removeSshHostKeyPrompt);
  return () => {
    stopPrompts();
    stopSettled();
  };
}

function subscribePromptQueue(listener: () => void): () => void {
  promptQueueListeners.add(listener);
  return () => {
    promptQueueListeners.delete(listener);
  };
}

const readPromptQueue = () => promptQueue;

/** The request waiting for an answer, or null. */
export function useSshHostKeyPromptRequest(): DesktopSshHostKeyPromptRequest | null {
  const queue = useSyncExternalStore(subscribePromptQueue, readPromptQueue, readPromptQueue);
  return queue[0] ?? null;
}

export function SshHostKeyPromptDialog() {
  const currentRequest = useSshHostKeyPromptRequest();
  const shownInline = useSshPromptsShownInline();
  if (!currentRequest || shownInline) return null;
  return <ActiveSshHostKeyPrompt key={currentRequest.requestId} request={currentRequest} />;
}

/** One request's answer and its state, for the dialog and for a page that shows the request itself. */
export function useSshHostKeyPromptAnswer(request: DesktopSshHostKeyPromptRequest) {
  const [isResponding, setIsResponding] = useState(false);
  const isRespondingRef = useRef(false);
  const expiresAtMs = Date.parse(request.expiresAt);
  const isExpired = useDeadlinePassed(Number.isFinite(expiresAtMs) ? expiresAtMs : null);

  const respond = async (trusted: boolean) => {
    if (isRespondingRef.current) return;
    if (isExpired) {
      removeSshHostKeyPrompt(request.requestId);
      return;
    }
    isRespondingRef.current = true;
    setIsResponding(true);
    // The desktop reports a failed answer through the connection itself, so the prompt only closes.
    await settlePromise(async () =>
      window.desktopBridge?.resolveSshHostKeyPrompt(request.requestId, trusted),
    );
    removeSshHostKeyPrompt(request.requestId);
  };

  return {
    // The host as ssh printed it. On the way to `destination` it can be a jump host.
    target: request.host,
    isResponding,
    isExpired,
    trust: (): void => {
      void respond(true);
    },
    decline: (): void => {
      void respond(false);
    },
  };
}

/** The key's fingerprint and what to do with it. */
export function SshHostKeyPromptDetails({
  request,
  isExpired,
}: {
  readonly request: DesktopSshHostKeyPromptRequest;
  readonly isExpired: boolean;
}) {
  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-border/70 bg-muted/50 px-3 py-2.5 font-mono text-xs leading-relaxed break-all text-foreground select-text">
        <span className="text-muted-foreground">{request.keyType}</span> {request.fingerprint}
      </p>
      {isExpired ? (
        <p className="text-sm text-destructive">
          <T>This request expired. Try connecting again.</T>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>
            If you know the machine's fingerprint, check that it matches. Ciel remembers it and
            refuses to connect if it ever changes.
          </T>
        </p>
      )}
    </div>
  );
}

function ActiveSshHostKeyPrompt({ request }: { readonly request: DesktopSshHostKeyPromptRequest }) {
  const gt = useGT();
  const answer = useSshHostKeyPromptAnswer(request);
  const trustRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) answer.decline();
      }}
    >
      <DialogPopup className="max-w-md" initialFocus={trustRef} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            <T>Trust this machine?</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Ciel has not connected to{" "}
              <code>
                <Var>{answer.target}</Var>
              </code>{" "}
              before. The machine identifies itself with this key fingerprint.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <SshHostKeyPromptDetails request={request} isExpired={answer.isExpired} />
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={answer.isResponding}
            type="button"
            variant="outline"
            onClick={answer.decline}
          >
            {answer.isExpired ? gt("Dismiss") : gt("Cancel")}
          </Button>
          <Button
            ref={trustRef}
            disabled={answer.isResponding || answer.isExpired}
            type="button"
            onClick={answer.trust}
          >
            <T>Trust and connect</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
