import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { APP_VERSION } from "../../branding";
import { AboutSettingsPanel } from "./SettingsPanels";

vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));

const failedCheck: DesktopUpdateState = {
  enabled: true,
  status: "error",
  channel: "latest",
  currentVersion: APP_VERSION,
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: "2026-12-14T12:00:00.000Z",
  message: "Electron updater failed to check for updates on channel latest.",
  errorContext: "check",
  canRetry: true,
};

it("says under the version that the last update check failed", async () => {
  window.desktopBridge = {
    getUpdateState: async () => failedCheck,
    onUpdateState: () => () => {},
  } as Partial<DesktopBridge> as DesktopBridge;
  onTestFinished(() => {
    delete window.desktopBridge;
  });
  await using screen = await render(<AboutSettingsPanel />);

  await expect
    .element(screen.getByText("Electron updater failed to check for updates on channel latest."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Current version of the application."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Check for Updates" })).toBeEnabled();
});
