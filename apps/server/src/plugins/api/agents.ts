import type { PluginApi } from "@ciel/plugin-sdk/server";
import * as Effect from "effect/Effect";

import { whenStarted } from "../PluginApi.ts";
import type * as PluginHooks from "../PluginHooks.ts";
import type { FacadeContext } from "./facade.ts";

// Codex truncates a context entry past this, and every turn pays for the text.
const MAX_INSTRUCTION_BYTES = 4_000;

export const makeAgentsApi = (
  facade: FacadeContext,
  services: { readonly hooks: PluginHooks.PluginHooksRegistry },
  pluginName: string,
): PluginApi["agents"] => ({
  addInstructions: (text) => {
    facade.assertActive();
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new TypeError("Instructions need some text.");
    }
    if (new TextEncoder().encode(text).byteLength > MAX_INSTRUCTION_BYTES) {
      throw new RangeError(`Instructions are limited to ${MAX_INSTRUCTION_BYTES} bytes.`);
    }
    whenStarted(facade.activation, () => {
      const remove = Effect.runSyncWith(facade.context)(
        services.hooks.addAgentInstructions(
          facade.pluginId,
          `<ciel_plugin name="${pluginName.replaceAll('"', "'")}">\n${text.trim()}\n</ciel_plugin>`,
        ),
      );
      // Removing is a synchronous update, so the next turn after a disable no longer sees the text.
      facade.onStop(() => Effect.runSyncWith(facade.context)(remove));
    });
  },
});
