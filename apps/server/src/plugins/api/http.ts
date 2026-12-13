import type { PluginApi } from "@ciel/plugin-sdk/server";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import * as PluginHttpRoutes from "../PluginHttpRoutes.ts";
import { isServing } from "../PluginApi.ts";
import { type FacadeContext, PluginStoppedError, runPluginCode } from "./facade.ts";

// A handler that never answers would hold the request open for good.
const ROUTE_DEADLINE = Duration.seconds(30);

export const makeHttpApi = (
  facade: FacadeContext,
  services: { readonly httpRoutes: PluginHttpRoutes.PluginHttpRoutes["Service"] },
): PluginApi["http"] => {
  const { activation, pluginId } = facade;
  let unregistersOnAbort = false;
  return {
    route: (method, path, handler) => {
      facade.assertActive();
      const registered = Effect.runSyncExitWith(facade.context)(
        services.httpRoutes.register({
          pluginId,
          method,
          path,
          handler: (request) =>
            isServing(activation)
              ? runPluginCode(facade, (signal) => handler(request, { signal }), {
                  deadline: ROUTE_DEADLINE,
                })
              : Effect.fail(new PluginStoppedError()),
        }),
      );
      if (Exit.isFailure(registered)) {
        const error = Cause.squash(registered.cause);
        throw PluginHttpRoutes.isPluginHttpRouteInvalidError(error)
          ? new TypeError(`"${method} ${path}" is not a valid route. ${error.message}`)
          : error;
      }
      // Abort comes before any cleanup on deactivate, so a cleanup that hangs cannot keep routes live.
      if (!unregistersOnAbort) {
        unregistersOnAbort = true;
        facade.onStop(() => facade.fork(services.httpRoutes.unregisterPlugin(pluginId)));
      }
    },
  };
};
