import { Dialog } from "@base-ui/react/dialog";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, LockKeyholeIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ComposerBanner } from "./ComposerBanner";
import { detectPastedKey, maskKey, pastedKeyReference, type PastedKey } from "./pastedKey";

export type PastedKeyResult =
  | { readonly kind: "as-is" }
  | { readonly kind: "saved"; readonly reference: string }
  | null;

export interface PastedKeyRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly pastedKey: PastedKey;
  readonly onResolve: (result: PastedKeyResult) => void;
}

export function PastedKeyDialog(props: PastedKeyRequest) {
  const { pastedKey, onResolve } = props;
  const gt = useGT();
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [name, setName] = useState(pastedKey.suggestedName);
  const [pendingSave, setPendingSave] = useState<AbortController | null>(null);
  const saving = pendingSave !== null;
  const [error, setError] = useState<string | null>(null);
  const savePasted = useAtomCommand(serverEnvironment.savePastedSecret, {
    label: "save pasted key",
    // The failure cause holds the key; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const trimmedName = name.trim();

  const dismiss = () => {
    pendingSave?.abort();
    onResolve(null);
  };

  const save = async () => {
    if (saving || trimmedName === "") return;
    const controller = new AbortController();
    setPendingSave(controller);
    setError(null);
    const result = await savePasted(
      {
        environmentId: props.environmentId,
        input: { threadId: props.threadId, secret: pastedKey.value },
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setPendingSave(null);
    if (result._tag === "Success") {
      onResolve({ kind: "saved", reference: pastedKeyReference(trimmedName, result.value.file) });
      return;
    }
    // Never the failure's own message: a decode error can quote the key.
    if (!isAtomCommandInterrupted(result)) setError(gt("Could not save the key. Try again."));
  };

  return (
    <ComposerBanner.Dock ref={setDock} data-pasted-key-dialog>
      <Dialog.Root
        open
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <Dialog.Portal container={dock} className="min-w-0 flex-1">
          <Dialog.Popup
            data-slot="dialog-popup"
            initialFocus={input}
            className="relative outline-none"
          >
            <ComposerBanner.Root density="spacious" className="px-4 pb-4">
              <div className="flex items-start gap-2">
                <KeyRoundIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
                  <Dialog.Title className="text-sm font-semibold tracking-tight">
                    <T>API key detected</T>
                  </Dialog.Title>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {maskKey(pastedKey.value)}
                  </span>
                </div>
                <ComposerBanner.Dismiss
                  aria-label={gt("Close", { $context: "button, closes the dialog" })}
                  onClick={dismiss}
                />
              </div>
              <Dialog.Description className="mt-0.5 text-sm/4.5 text-muted-foreground">
                <T>
                  Save the key in a private file for 24 hours. Ciel pastes the file path into chat.
                </T>
              </Dialog.Description>
              <form
                className="mt-3 flex flex-wrap items-center gap-2"
                autoComplete="off"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <label className="flex min-w-0 flex-[1_1_15rem] items-center rounded-lg border border-input bg-card ps-3 text-sm has-focus-visible:border-ring has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring/12 has-aria-invalid:border-destructive dark:bg-background/65">
                  <span className="shrink-0 border-e border-input pe-3 text-xs font-medium text-muted-foreground">
                    <T>Name</T>
                  </span>
                  <Input
                    ref={input}
                    unstyled
                    font="mono"
                    className="min-w-0 flex-1"
                    value={name}
                    maxLength={64}
                    spellCheck={false}
                    readOnly={saving}
                    aria-invalid={error !== null}
                    aria-describedby={error !== null ? errorId : undefined}
                    onChange={(event) => setName(event.target.value)}
                    // The name goes into the message, so it must never hold a key.
                    onPaste={(event) => {
                      if (detectPastedKey(event.clipboardData.getData("text/plain"))) {
                        event.preventDefault();
                      }
                    }}
                  />
                </label>
                <div className="ms-auto flex flex-wrap justify-end gap-1">
                  <Button
                    data-section-card
                    variant="ghost-muted"
                    disabled={saving}
                    onClick={() => onResolve({ kind: "as-is" })}
                  >
                    <T>Paste as text</T>
                  </Button>
                  <Button data-section-card type="submit" disabled={saving || trimmedName === ""}>
                    <LockKeyholeIcon aria-hidden />
                    <T>Save privately</T>
                  </Button>
                </div>
              </form>
              {error !== null && (
                <p id={errorId} role="alert" className="mt-2 text-xs text-destructive">
                  {error}
                </p>
              )}
            </ComposerBanner.Root>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </ComposerBanner.Dock>
  );
}
