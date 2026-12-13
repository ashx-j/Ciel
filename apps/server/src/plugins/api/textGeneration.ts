import { TextGenerationUnsupportedError } from "@t3tools/contracts";
import type { PluginApi } from "@ciel/plugin-sdk/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as ServerSettings from "../../serverSettings.ts";
import type * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import { whenStarted } from "../PluginApi.ts";
import type * as PluginHooks from "../PluginHooks.ts";
import { type FacadeContext, refused, stopOnAbort } from "./facade.ts";

// T3's own generators call a model and take seconds, so a plugin gets as long before T3 takes over.
const TEXT_GENERATION_DEADLINE = Duration.seconds(30);
const KINDS = new Set(["threadTitle", "commitMessage", "prContent", "branchName", "reviewGuide"]);
const isKind = (kind: string): kind is PluginHooks.PluginTextGenerationKind => KINDS.has(kind);

/** Runs a plugin's own prompt on the text generation model from the settings. */
export const makeGenerateText =
  (
    facade: FacadeContext,
    services: {
      readonly textGeneration: TextGeneration.TextGeneration["Service"];
      readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
    },
    rootDir: string,
  ): PluginApi["textGeneration"]["generate"] =>
  ({ prompt, signal }) => {
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      return refused(new TypeError("textGeneration.generate needs a prompt."));
    }
    const { generateText } = services.textGeneration;
    return facade.call(
      Effect.gen(function* () {
        const settings = yield* services.serverSettings.getSettings;
        const modelSelection = settings.textGenerationModelSelection;
        if (generateText === undefined) {
          return yield* new TextGenerationUnsupportedError({
            instanceId: modelSelection.instanceId,
          });
        }
        const generated = yield* generateText({ cwd: rootDir, prompt, modelSelection }).pipe(
          stopOnAbort(facade.activation, signal),
        );
        return generated.text;
      }),
    );
  };

export const makeTextGenerationApi = (
  facade: FacadeContext,
  services: { readonly hooks: PluginHooks.PluginHooksRegistry },
): Omit<PluginApi["textGeneration"], "generate"> => ({
  register: (kind, generate) => {
    facade.assertActive();
    if (!isKind(kind)) throw new TypeError(`"${kind}" is not a kind of text Ciel generates.`);
    whenStarted(facade.activation, () => {
      const remove = Effect.runSyncWith(facade.context)(
        services.hooks.addTextGenerator(facade.pluginId, kind, (input) =>
          // withPluginTextGeneration builds each kind's input to match its task type. Without an
          // answer, T3 writes the text instead.
          facade.runOrSkip(
            (signal) => generate(input as never, { signal }),
            TEXT_GENERATION_DEADLINE,
          ),
        ),
      );
      facade.onStop(() => facade.fork(remove));
    });
  },
});
