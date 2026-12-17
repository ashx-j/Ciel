import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { useId, useState } from "react";
import { create } from "zustand";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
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
import { Label } from "../ui/label";
import { maskKey, pastedKeyReference, type PastedKey } from "./pastedKey";

interface PastedKeyRequest {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly pastedKey: PastedKey;
  /** Gets the text to paste, or null when the user dismissed the dialog. */
  readonly onResolve: (text: string | null) => void;
}

const useRequest = create<{ request: PastedKeyRequest | null }>(() => ({ request: null }));

export function openPastedKeyDialog(request: PastedKeyRequest) {
  useRequest.setState({ request });
}

export function PastedKeyDialogHost() {
  const request = useRequest((state) => state.request);
  return request ? <PastedKeyDialog {...request} /> : null;
}

function PastedKeyDialog(props: PastedKeyRequest) {
  const { pastedKey } = props;
  const onResolve = (text: string | null) => {
    useRequest.setState({ request: null });
    props.onResolve(text);
  };
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const nameId = useId();
  const errorId = useId();
  const [name, setName] = useState(pastedKey.suggestedName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savePasted = useAtomCommand(serverEnvironment.savePastedSecret, {
    label: "save pasted key",
    // The failure cause holds the key; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const trimmedName = name.trim();

  const save = async () => {
    if (saving || trimmedName === "") return;
    setSaving(true);
    setError(null);
    const result = await savePasted({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, secret: pastedKey.value },
    });
    setSaving(false);
    if (result._tag === "Success") {
      onResolve(pastedKeyReference(trimmedName, result.value.file));
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt("Could not save the key. Try again."),
      );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onResolve(null);
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <KeyRoundIcon className="size-4" aria-hidden />
              <T>That looks like a key</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Save it to a private file instead of sending it in chat. Your message gets the file's
              path, and the agent's commands can read the key for 24 hours.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-muted-foreground text-xs">
              <KeyRoundIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{maskKey(pastedKey.value)}</span>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={nameId}>
                <T>Name</T>
              </Label>
              <Input
                id={nameId}
                value={name}
                maxLength={64}
                spellCheck={false}
                autoFocus
                aria-invalid={error !== null}
                aria-describedby={error !== null ? errorId : undefined}
                onChange={(event) => setName(event.target.value)}
              />
              {error !== null ? (
                <p id={errorId} role="alert" className="text-destructive text-xs">
                  {error}
                </p>
              ) : null}
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={saving} onClick={() => onResolve(pastedKey.value)}>
            <T>Paste as is</T>
          </Button>
          <Button type="submit" form={formId} disabled={saving || trimmedName === ""}>
            <T>Save securely</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
