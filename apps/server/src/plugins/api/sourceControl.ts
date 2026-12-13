import type { PluginApi } from "@ciel/plugin-sdk/server";
import { providerAuth } from "@t3tools/source-control-core/server/discovery";
import { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@t3tools/source-control-core/shared/definition";
import * as Effect from "effect/Effect";

import * as BuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import { type FacadeContext, refused } from "./facade.ts";

export const makeSourceControlApi = (
  facade: FacadeContext,
  services: {
    readonly sourceControlDrivers: BuiltInDrivers.SourceControlPluginDrivers["Service"];
  },
): PluginApi["sourceControl"] => ({
  runtime: { unknownDefinition: UNKNOWN_SOURCE_CONTROL_CLIENT, providerAuth },
  registerDriver: (driver) => {
    if (
      !BuiltInDrivers.isSourceControlProviderKind(driver.kind) ||
      driver.kind === UNKNOWN_SOURCE_CONTROL_CLIENT.kind ||
      typeof driver.definition !== "object" ||
      driver.definition === null ||
      driver.definition.kind !== driver.kind ||
      typeof driver.definition.recognizeRemote !== "function" ||
      !Effect.isEffect(driver.make)
    ) {
      return refused(
        new TypeError(
          "A source control driver needs a kind, a definition of the same kind with recognizeRemote, and make built with runtime.Effect.",
        ),
      );
    }
    // A plugin turned off while its driver starts stops that start, which closes what it opened,
    // instead of leaving it to finish after the plugin is gone.
    return facade.addUntilStop(
      services.sourceControlDrivers.add(driver),
      Effect.logInfo("plugin source control host removed", {
        pluginId: facade.pluginId,
        kind: driver.kind,
      }),
    );
  },
});
