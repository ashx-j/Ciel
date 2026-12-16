import type { DesktopSshPasswordPromptRequest } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { SshPasswordPromptDialog, startSshPasswordPromptQueue } from "./SshPasswordPromptDialog";

function stubPromptBridge() {
  const listeners: Array<(request: DesktopSshPasswordPromptRequest) => void> = [];
  const settledListeners: Array<(requestId: string) => void> = [];
  const resolve = vi.fn().mockResolvedValue(undefined);
  const bridge = stubGlobal("desktopBridge", {
    onSshPasswordPrompt: (listener: (request: DesktopSshPasswordPromptRequest) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    onSshPasswordPromptSettled: (listener: (requestId: string) => void) => {
      settledListeners.push(listener);
      return () => settledListeners.splice(settledListeners.indexOf(listener), 1);
    },
    resolveSshPasswordPrompt: resolve,
  });
  return {
    resolve,
    prompt: (
      requestId: string,
      destination: string,
      { canInstallAppKey = false, installAppKeyDefault = true } = {},
    ) => {
      for (const listener of listeners) {
        listener({
          requestId,
          destination,
          username: "julius",
          prompt: `julius@${destination}'s password:`,
          expiresAt: "2999-01-01T00:00:00.000Z",
          canInstallAppKey,
          installAppKeyDefault,
        });
      }
    },
    settle: (requestId: string) => {
      for (const listener of settledListeners) listener(requestId);
    },
    [Symbol.dispose]: () => bridge[Symbol.dispose](),
  };
}

it("drops a prompt the desktop ended, whether it is on screen or still waiting", async () => {
  using bridge = stubPromptBridge();
  const stopQueue = startSshPasswordPromptQueue();
  using _queue = { [Symbol.dispose]: stopQueue };
  await using screen = await render(<SshPasswordPromptDialog />);

  bridge.prompt("ssh-1", "first-host");
  bridge.prompt("ssh-1", "first-host");
  bridge.prompt("ssh-2", "second-host");
  bridge.prompt("ssh-3", "third-host");
  await expect.element(screen.getByText("julius@first-host")).toBeVisible();

  // ssh-2 ended while it waited behind ssh-1, and ssh-1 ended on screen.
  bridge.settle("ssh-2");
  bridge.settle("ssh-1");
  await expect.element(screen.getByText("julius@third-host")).toBeVisible();

  bridge.settle("ssh-3");
  await expect.element(screen.getByText("SSH verification required")).not.toBeInTheDocument();
});

it("shows a prompt that arrived before the dialog mounted", async () => {
  using bridge = stubPromptBridge();
  const stopQueue = startSshPasswordPromptQueue();
  using _queue = { [Symbol.dispose]: stopQueue };

  // The desktop asks while the app is still on a page without the dialog (pairing, sign-in).
  bridge.prompt("ssh-1", "devbox");

  await using screen = await render(<SshPasswordPromptDialog />);
  await expect.element(screen.getByText("SSH verification required")).toBeVisible();
});

// The dialog's backdrop covers the test page, so a pointer click never reaches the dialog.
function press(target: { element(): Element }) {
  const element = target.element();
  if (element instanceof HTMLElement) element.click();
}

function typeAnswer(value: string) {
  const field = document.querySelector<HTMLInputElement>('input[name="ssh-password"]');
  if (!field) throw new Error("Missing the answer field");
  // React reads a typed value through the element's own setter.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

it("asks before it adds the app's key, and sends the choice with the answer", async () => {
  using bridge = stubPromptBridge();
  const stopQueue = startSshPasswordPromptQueue();
  using _queue = { [Symbol.dispose]: stopQueue };
  await using screen = await render(<SshPasswordPromptDialog />);
  // The queue outlives a test, and the test above leaves its prompt in it.
  bridge.settle("ssh-1");

  // A prompt the key cannot replace, such as a verification code, offers nothing.
  bridge.prompt("key-1", "first-host");
  await expect.element(screen.getByText("julius@first-host")).toBeVisible();
  await expect.element(screen.getByRole("checkbox")).not.toBeInTheDocument();
  typeAnswer("123456");
  press(screen.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(bridge.resolve).toHaveBeenLastCalledWith("key-1", "123456", { installAppKey: false }),
  );

  bridge.prompt("key-2", "second-host", { canInstallAppKey: true });
  await expect.element(screen.getByText("julius@second-host")).toBeVisible();
  await expect.element(screen.getByText("Don't ask again on this machine")).toBeVisible();
  typeAnswer("hunter2");
  press(screen.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(bridge.resolve).toHaveBeenLastCalledWith("key-2", "hunter2", { installAppKey: true }),
  );

  bridge.prompt("key-3", "third-host", { canInstallAppKey: true });
  await expect.element(screen.getByText("julius@third-host")).toBeVisible();
  press(screen.getByRole("checkbox"));
  typeAnswer("hunter2");
  press(screen.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(bridge.resolve).toHaveBeenLastCalledWith("key-3", "hunter2", { installAppKey: false }),
  );

  // A retry after the user unchecked the offer for this connection starts unchecked.
  bridge.prompt("key-5", "third-host", { canInstallAppKey: true, installAppKeyDefault: false });
  await expect.element(screen.getByText("julius@third-host")).toBeVisible();
  await expect.element(screen.getByRole("checkbox")).not.toBeChecked();
  typeAnswer("hunter2");
  press(screen.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(bridge.resolve).toHaveBeenLastCalledWith("key-5", "hunter2", { installAppKey: false }),
  );

  // An empty answer never carries the consent, whatever the checkbox says.
  bridge.prompt("key-4", "fourth-host", { canInstallAppKey: true });
  await expect.element(screen.getByText("julius@fourth-host")).toBeVisible();
  press(screen.getByRole("button", { name: "Continue" }));
  await vi.waitFor(() =>
    expect(bridge.resolve).toHaveBeenLastCalledWith("key-4", "", { installAppKey: false }),
  );
});
