import { ExecutionEnvironmentDescriptor, ServerSettings } from "@t3tools/contracts";
import type { PluginApi } from "@ciel/plugin-sdk/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import { asJsonObject, type FacadeContext } from "./facade.ts";

const encodeDescriptor = Schema.encodeUnknownEffect(
  Schema.toCodecJson(ExecutionEnvironmentDescriptor),
);
const encodeSettings = Schema.encodeUnknownEffect(Schema.toCodecJson(ServerSettings));

export const makeServerApi = (
  facade: FacadeContext,
  services: {
    readonly version: string;
    readonly environment: ServerEnvironment.ServerEnvironment["Service"];
    readonly settings: ServerSettingsModule.ServerSettingsService["Service"];
  },
): PluginApi["server"] => ({
  version: services.version,
  environment: () =>
    facade.call(
      services.environment.getDescriptor.pipe(
        Effect.flatMap(encodeDescriptor),
        Effect.map(asJsonObject),
      ),
    ),
  settings: () =>
    facade.call(
      services.settings.getSettings.pipe(
        // Plugins decode with this server's own schema, so they read every current field.
        Effect.map((settings) =>
          ServerSettingsModule.redactServerSettingsForClient(settings, {
            secretReferences: true,
            httpUsageLimitSources: true,
          }),
        ),
        Effect.flatMap(encodeSettings),
        Effect.map(asJsonObject),
      ),
    ),
});
