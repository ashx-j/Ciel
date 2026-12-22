import { createFileRoute } from "@tanstack/react-router";

import { BackgroundsSettingsPanel } from "../components/settings/BackgroundsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/backgrounds")({
  component: BackgroundsSettingsPanel,
});
