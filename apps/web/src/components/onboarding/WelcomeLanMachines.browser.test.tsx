import { AsyncResult } from "effect/reactivity";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  connectPairing: vi.fn<() => Promise<AtomCommandResult<void, Error>>>(async () =>
    AsyncResult.success(undefined),
  ),
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: mocks.connectPairing as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [{ environmentId: "added" }] })) as never,
}));

import { useLanServers, WelcomeLanMachines } from "./WelcomeLanMachines";

function Machines() {
  return <WelcomeLanMachines servers={useLanServers()} onAdding={() => {}} />;
}

describe("WelcomeLanMachines", () => {
  it("lists only new servers and pairs one with its token and identity", async () => {
    const origin = "http://192.168.1.5:4888";
    const discoverLanServers = vi.fn(async () => [
      { environmentId: "added", origin: "http://192.168.1.4:4888", label: "Laptop" },
      { environmentId: "office", origin, label: "Office" },
    ]);
    using _bridge = stubGlobal("desktopBridge", { discoverLanServers });
    await using _screen = await render(<Machines />);

    await expect.element(page.getByText("Office")).toBeInTheDocument();
    await expect.element(page.getByText("Laptop")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Add Office" }));
    const token = page.getByRole("textbox", { name: "Pairing token" });
    await expect.element(token).toHaveFocus();
    await userEvent.fill(token, "K7QM4XRT9PAD");
    await userEvent.click(page.getByRole("button", { name: "Add Office" }));

    expect(mocks.connectPairing).toHaveBeenCalledWith({
      host: origin,
      pairingCode: "K7QM4XRT9PAD",
      discoveredEnvironmentId: "office",
    });
  });
});
