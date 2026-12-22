import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { DesktopSshPasswordPromptRequest } from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { msg, T, useGT, Var } from "gt-react";
import { useId, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { m } from "../../i18n/messages";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowSecond } from "../../hooks/useNowSecond";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { useSshPromptsShownInline } from "./sshPromptPresentation";

function describeSshTarget(request: DesktopSshPasswordPromptRequest): string {
  return request.username ? `${request.username}@${request.destination}` : request.destination;
}

function formatRemainingSeconds(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function getPromptErrorMessage(error: unknown): string {
  const message = thrownErrorMessage(error, m) ?? m(msg("SSH verification prompt failed."));
  return message.includes("expired") || message.includes("no longer pending")
    ? m(msg("This SSH verification prompt expired. Try connecting again."))
    : message;
}

let promptQueue: readonly DesktopSshPasswordPromptRequest[] = [];
const promptQueueListeners = new Set<() => void>();

function setPromptQueue(next: readonly DesktopSshPasswordPromptRequest[]) {
  promptQueue = next;
  for (const listener of promptQueueListeners) listener();
}

/**
 * Queues the desktop's SSH password prompts for the life of the page, so a prompt
 * that arrives while no dialog is mounted still waits for one.
 */
export function startSshPasswordPromptQueue(): () => void {
  const bridge = window.desktopBridge;
  if (!bridge) return () => undefined;
  const stopPrompts = bridge.onSshPasswordPrompt((request) => {
    if (promptQueue.some((queued) => queued.requestId === request.requestId)) return;
    setPromptQueue([...promptQueue, request]);
  });
  const stopSettled = bridge.onSshPasswordPromptSettled(removeSshPasswordPrompt);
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

function removeSshPasswordPrompt(requestId: string) {
  if (!promptQueue.some((request) => request.requestId === requestId)) return;
  setPromptQueue(promptQueue.filter((request) => request.requestId !== requestId));
}

/** The prompt waiting for an answer, or null. */
export function useSshPasswordPromptRequest(): DesktopSshPasswordPromptRequest | null {
  const queue = useSyncExternalStore(subscribePromptQueue, readPromptQueue, readPromptQueue);
  return queue[0] ?? null;
}

export function SshPasswordPromptDialog() {
  const currentRequest = useSshPasswordPromptRequest();
  const shownInline = useSshPromptsShownInline();

  if (!currentRequest || shownInline) {
    return null;
  }

  return <ActiveSshPasswordPrompt key={currentRequest.requestId} request={currentRequest} />;
}

/** One prompt's answer and its state, for the dialog and for a page that shows the prompt itself. */
export function useSshPasswordPromptForm(request: DesktopSshPasswordPromptRequest) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [installAppKey, setInstallAppKey] = useState(request.installAppKeyDefault);
  const [isResponding, setIsResponding] = useState(false);
  const [responseError, setResponseError] = useState<string | null>(null);
  const isRespondingRef = useRef(false);

  const expiresAtMs = Date.parse(request.expiresAt);
  const now = useNowSecond();
  const isExpired = useDeadlinePassed(Number.isFinite(expiresAtMs) ? expiresAtMs : null);
  const remainingMs = Number.isFinite(expiresAtMs)
    ? isExpired
      ? 0
      : Math.max(0, expiresAtMs - now)
    : null;
  const remainingSeconds = remainingMs === null ? null : Math.ceil(remainingMs / 1_000);
  const remainingLabel =
    remainingSeconds === null ? null : formatRemainingSeconds(remainingSeconds);
  const error = isExpired
    ? gt("This SSH verification prompt expired. Try connecting again.")
    : responseError;

  const respond = async (nextPassword: string | null) => {
    if (isRespondingRef.current) {
      return;
    }

    const requestId = request.requestId;
    if (nextPassword !== null && isExpired) {
      setResponseError(gt("This SSH verification prompt expired. Try connecting again."));
      return;
    }

    isRespondingRef.current = true;
    setIsResponding(true);
    setResponseError(null);
    const result = await settlePromise(async () =>
      window.desktopBridge?.resolveSshPasswordPrompt(requestId, nextPassword, {
        // The key is added only after a secret the user typed got them in.
        installAppKey: request.canInstallAppKey && installAppKey && Boolean(nextPassword),
      }),
    );
    if (AsyncResult.isSuccess(result) || nextPassword === null) {
      removeSshPasswordPrompt(requestId);
    } else {
      setResponseError(getPromptErrorMessage(Cause.squash(result.cause)));
    }
    isRespondingRef.current = false;
    setIsResponding(false);
  };

  return {
    target: describeSshTarget(request),
    password,
    setPassword,
    installAppKey,
    setInstallAppKey,
    isResponding,
    isExpired,
    remainingLabel,
    error,
    submit: (): void => {
      void respond(password);
    },
    cancel: (): void => {
      if (isExpired) {
        removeSshPasswordPrompt(request.requestId);
        return;
      }
      void respond(null);
    },
  };
}

/** The prompt's fields: what ssh asked, the answer, and the offer to stop asking on this machine. */
export function SshPasswordPromptFields({
  request,
  form,
  formId,
  inputRef,
  autoFocus = false,
}: {
  readonly request: DesktopSshPasswordPromptRequest;
  readonly form: ReturnType<typeof useSshPasswordPromptForm>;
  readonly formId: string;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  // A dialog focuses the field itself; a page that shows the prompt asks for it here.
  readonly autoFocus?: boolean;
}) {
  const gt = useGT();
  return (
    <form
      className="space-y-3"
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-foreground">{request.prompt}</p>
          {form.remainingLabel ? (
            <span
              className={
                form.isExpired
                  ? "shrink-0 text-xs font-medium text-destructive"
                  : "shrink-0 text-xs text-muted-foreground"
              }
            >
              {form.isExpired ? gt("Expired") : form.remainingLabel}
            </span>
          ) : null}
        </div>
        <Input
          {...(inputRef ? { ref: inputRef } : {})}
          autoFocus={autoFocus}
          autoComplete="current-password"
          disabled={form.isResponding || form.isExpired}
          name="ssh-password"
          type="password"
          value={form.password}
          onChange={(event) => form.setPassword(event.target.value)}
        />
      </div>
      {request.canInstallAppKey ? (
        <label className="flex items-start gap-2.5">
          <Checkbox
            className="mt-0.5"
            checked={form.installAppKey}
            disabled={form.isResponding || form.isExpired}
            onCheckedChange={(checked) => form.setInstallAppKey(Boolean(checked))}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">
              <T>Don't ask again on this machine</T>
            </span>
            <span className="block text-sm text-muted-foreground">
              <T>Ciel adds its own SSH key to the machine and signs in with it from now on.</T>
            </span>
          </span>
        </label>
      ) : null}
      {form.error ? (
        <p className="text-sm text-destructive">{form.error}</p>
      ) : request.canInstallAppKey ? null : (
        <p className="text-sm text-muted-foreground">
          <T>
            SSH keys may replace a password, but your server can still require a verification code.
          </T>
        </p>
      )}
    </form>
  );
}

function ActiveSshPasswordPrompt({
  request,
}: {
  readonly request: DesktopSshPasswordPromptRequest;
}) {
  const gt = useGT();
  const form = useSshPasswordPromptForm(request);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const formId = useId();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          form.cancel();
        }
      }}
    >
      <DialogPopup className="max-w-md" initialFocus={inputRef} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            <T>SSH verification required</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Enter the password or verification code required by{" "}
              <code>
                <Var>{form.target}</Var>
              </code>
              . Ciel passes your response to the local SSH process and keeps it in memory to reuse
              for this host. Ciel does not write it to disk.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <SshPasswordPromptFields
            request={request}
            form={form}
            formId={formId}
            inputRef={inputRef}
          />
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={form.isResponding}
            type="button"
            variant="outline"
            onClick={form.cancel}
          >
            {form.isExpired ? gt("Dismiss") : gt("Cancel")}
          </Button>
          <Button disabled={form.isResponding || form.isExpired} form={formId} type="submit">
            <T>Continue</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
