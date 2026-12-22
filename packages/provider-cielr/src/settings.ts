// Shared with the client settings form; keep schema code browser-safe.
import { CustomModelSetting, makeProviderSettingsSchema, TrimmedString } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const emptyByDefault = TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("")));

const routeFields = {
  enabled: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  ),
  // Empty means "not set": the resolver then tries CIEL_CIELR_PATH, the bundled binary and PATH.
  binaryPath: emptyByDefault.pipe(
    Schema.annotateKey({
      title: "Binary path",
      description:
        "Path to a cielr binary. Empty uses CIEL_CIELR_PATH, then the cielr bundled with Ciel, then cielr on PATH.",
      providerSettingsForm: { placeholder: "bundled", clearWhenEmpty: "omit" },
    }),
  ),
  launchArgs: emptyByDefault.pipe(
    Schema.annotateKey({
      title: "Launch arguments",
      description: "Additional arguments passed to cielr acp. Ciel sets --route itself.",
      providerSettingsForm: { clearWhenEmpty: "omit" },
    }),
  ),
  customModels: Schema.Array(CustomModelSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
    Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
  ),
};

export const CielrChatgptSettings = makeProviderSettingsSchema(routeFields, {
  order: ["binaryPath", "launchArgs"],
});
export type CielrChatgptSettings = typeof CielrChatgptSettings.Type;

export const CielrClaudeSettings = makeProviderSettingsSchema(
  {
    ...routeFields,
    claudePath: emptyByDefault.pipe(
      Schema.annotateKey({
        title: "Claude Code path",
        description: "Path to the claude binary cielR starts. Empty uses claude on PATH.",
        providerSettingsForm: { placeholder: "claude", clearWhenEmpty: "omit" },
      }),
    ),
    claudeConfigDir: emptyByDefault.pipe(
      Schema.annotateKey({
        title: "CLAUDE_CONFIG_DIR path",
        description: "Claude Code config directory cielR uses. Empty uses Claude Code's default.",
        providerSettingsForm: { placeholder: "~/.claude", clearWhenEmpty: "omit" },
      }),
    ),
  },
  { order: ["binaryPath", "launchArgs", "claudePath", "claudeConfigDir"] },
);
export type CielrClaudeSettings = typeof CielrClaudeSettings.Type;

/** The settings every route has, with the Claude route's own fields when present. */
export type CielrSettings = CielrChatgptSettings &
  Partial<Pick<CielrClaudeSettings, "claudePath" | "claudeConfigDir">>;
