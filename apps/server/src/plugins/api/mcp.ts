import type { PluginApi } from "@ciel/plugin-sdk/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as PluginMcpTools from "../PluginMcpTools.ts";
import { isServing, notServing, whenStarted } from "../PluginApi.ts";
import { type FacadeContext, isJsonObject } from "./facade.ts";

const isAccess = Schema.is(Schema.Literals(["read", "write"]));
// Anthropic's API refuses a tool whose input schema combines schemas at its top level.
const TOP_LEVEL_COMBINATORS = ["anyOf", "oneOf", "allOf"];

export const makeMcpApi = (
  facade: FacadeContext,
  services: { readonly mcpTools: PluginMcpTools.PluginMcpTools["Service"] },
): PluginApi["mcp"] => {
  const { activation, pluginId } = facade;
  const deactivated = activation.controller.signal;
  let unregistersOnAbort = false;
  return {
    registerTool: (tool, handler) => {
      facade.assertActive();
      // Plugins are untyped JavaScript, and a misspelled access level must not open a write.
      if (!isAccess(tool.access)) {
        throw new TypeError(`Tool "${tool.name}" needs access "read" or "write".`);
      }
      // Model APIs reject a tool whose schema is not an object, which would fail every turn.
      if (
        typeof tool.description !== "string" ||
        !isJsonObject(tool.inputSchema) ||
        tool.inputSchema.type !== "object"
      ) {
        throw new TypeError(
          `Tool "${tool.name}" needs a description and an object JSON Schema for its input.`,
        );
      }
      const combinator = TOP_LEVEL_COMBINATORS.find((keyword) => keyword in tool.inputSchema);
      if (combinator !== undefined) {
        throw new TypeError(
          `Tool "${tool.name}" has ${combinator} at the top of its input schema, which model APIs refuse. Put the alternatives in a property instead.`,
        );
      }
      if (!PluginMcpTools.isValidPluginToolName(pluginId, tool.name)) {
        throw new TypeError(
          `"${tool.name}" is not a valid tool name. ${new PluginMcpTools.PluginMcpToolNameError({ pluginId }).message}`,
        );
      }
      // Offered to agents once activate succeeded, not while the plugin is still loading.
      whenStarted(activation, () =>
        Effect.runSyncWith(facade.context)(
          services.mcpTools
            .register({
              pluginId,
              tool,
              handler: (input, { signal, threadId }) =>
                !isServing(activation)
                  ? notServing()
                  : facade.asPlugin(() =>
                      Promise.resolve().then(() =>
                        handler(input, {
                          signal: AbortSignal.any([signal, deactivated]),
                          threadId,
                        }),
                      ),
                    ),
              deactivated,
            })
            // The name was checked above, which is the register's only failure.
            .pipe(Effect.ignore),
        ),
      );
      // Abort comes before any cleanup on deactivate, so a cleanup that hangs cannot keep tools live.
      if (!unregistersOnAbort) {
        unregistersOnAbort = true;
        facade.onStop(() => facade.fork(services.mcpTools.unregisterPlugin(pluginId)));
      }
    },
  };
};
