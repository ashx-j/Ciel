import { isT3CodeEnvName } from "../cielIdentity.ts";

// Agent shells carry real provider credentials and their app's state (CIEL_*, or T3 Code's names in
// a T3 Code shell), so tests that read the ambient environment pass or fail by who runs them.
// Tests that need one of these set it themselves. CIEL_TEST_KEEP_PROVIDER_ENV=1 keeps them.
const PROVIDER_ENV_PREFIXES = ["ANTHROPIC_", "CLAUDE_", "CODEX_", "OPENAI_", "CIEL_"];

const KEPT_ENV = new Set([
  // CI sets these so the transfer budget integration test writes its report for the job summary.
  "CIEL_TRANSFER_BUDGET_REPORT_PATH",
  "CIEL_TRANSFER_BUDGET_RESULT_PATH",
  "CIEL_TRANSFER_BUDGET_SCENARIOS_PATH",
  // Opt-in: points the HtmlRender tests at a headless browser, which they skip without.
  "CIEL_TEST_HEADLESS_SHELL",
]);

if (process.env.CIEL_TEST_KEEP_PROVIDER_ENV !== "1") {
  for (const key of Object.keys(process.env)) {
    if (KEPT_ENV.has(key)) continue;
    if (isT3CodeEnvName(key) || PROVIDER_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      delete process.env[key];
    }
  }
}
