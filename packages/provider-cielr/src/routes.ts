// Browser-safe: the client definitions and the server drivers both read these.
import { ProviderDriverKind } from "@t3tools/contracts";

/**
 * One cielR route per Ciel provider. cielR serves one route per process, so a change of route is
 * a change of driver, which Ciel hands off like a switch from Claude to Codex. The key routes
 * (`anthropic`, `openai`) are added here when cielR ships them.
 */
export const CIELR_ROUTES = {
  claude: {
    driverKind: ProviderDriverKind.make("cielrClaude"),
    label: "Claude (cielR)",
    description:
      "Claude on your Claude subscription through cielR. Runs without a sandbox, so tools act with your user's rights.",
    modelFamilies: ["Claude "],
    // Claude Code's own tool search loads Ciel's tools, so Ciel lists them all.
    deferMcpTools: false,
  },
  chatgpt: {
    driverKind: ProviderDriverKind.make("cielrChatgpt"),
    label: "ChatGPT (cielR)",
    description:
      "GPT models on your ChatGPT subscription through cielR. Runs without a sandbox, so tools act with your user's rights.",
    modelFamilies: ["GPT-", "GPT "],
    // cielR adds a tool after its own tool_search call, so Ciel lists a few up front.
    deferMcpTools: true,
  },
} as const;

export type CielrRoute = keyof typeof CIELR_ROUTES;
