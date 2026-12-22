import { defineProviderClient, type ProviderIcon } from "@t3tools/provider-core/client";

import { CIELR_ROUTES } from "./routes.ts";
import { CielrChatgptSettings, CielrClaudeSettings } from "./settings.ts";

// A plain ring and dot: cielR is Ciel's own harness and has no brand mark.
const cielrIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#0F0F0F", dark: "#F5F5F5" },
  paths: [
    {
      d: "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20Zm0 3a7 7 0 1 1 0 14a7 7 0 1 1 0-14Z",
      fillRule: "evenodd",
    },
    { d: "M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z" },
  ],
};

// `description` is not part of ProviderClientDefinition, and the provider snapshot does not carry
// it, so no UI shows it yet. It stays on these definitions for the UI Ciel builds later.
export const cielrClaudeClient = defineProviderClient({
  driverKind: CIELR_ROUTES.claude.driverKind,
  label: CIELR_ROUTES.claude.label,
  description: CIELR_ROUTES.claude.description,
  modelFamilies: CIELR_ROUTES.claude.modelFamilies,
  settingsSchema: CielrClaudeSettings,
  icon: cielrIcon,
  featured: false,
});

export const cielrChatgptClient = defineProviderClient({
  driverKind: CIELR_ROUTES.chatgpt.driverKind,
  label: CIELR_ROUTES.chatgpt.label,
  description: CIELR_ROUTES.chatgpt.description,
  modelFamilies: CIELR_ROUTES.chatgpt.modelFamilies,
  settingsSchema: CielrChatgptSettings,
  icon: cielrIcon,
  featured: false,
});
