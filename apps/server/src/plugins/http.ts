import { AuthSettingsWriteScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as PluginHost from "./PluginHost.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "plugins",
  Effect.fnUntraced(function* (handlers) {
    const pluginHost = yield* PluginHost.PluginHost;
    return handlers.handle(
      "setAgentTools",
      Effect.fn("environment.plugins.setAgentTools")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.name);
        yield* requireEnvironmentScope(AuthSettingsWriteScope);
        const agentTools = yield* pluginHost
          .setAgentTools(args.payload.enabled)
          .pipe(
            Effect.catch((error) =>
              failEnvironmentInternal("internal_error", error, error.message),
            ),
          );
        return { agentTools };
      }),
    );
  }),
);
