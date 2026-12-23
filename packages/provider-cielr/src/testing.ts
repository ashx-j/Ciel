export { makeCielrAdapterV2 } from "./server/adapter.ts";

/** A fake `cielr acp`; its source says which prompts and script lines it knows. */
export const cielrFakeAgentUrl = new URL(
  "./server/testFixtures/cielr-acp-agent.mjs",
  import.meta.url,
);
