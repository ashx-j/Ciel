import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { Argument, Command, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as RunningServer from "./runningServer.ts";

/**
 * Every key, so a rewrite keeps what this command does not know. The plugin host owns the file's
 * schema; importing it here would load the whole host into every CLI command.
 */
const PluginsConfigObject = Schema.Record(Schema.String, Schema.Json);
const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(PluginsConfigObject));
const encodeConfig = Schema.encodeEffect(fromJsonStringPretty(PluginsConfigObject));

const readConfig = Effect.fn("cli.plugin.readConfig")(
  function* (configPath: string) {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(configPath))) return {};
    return yield* decodeConfig(yield* fs.readFileString(configPath));
  },
  (effect, configPath) =>
    Effect.mapError(
      effect,
      (cause) =>
        new CliError.UserError({
          cause,
          userMessage: `Could not read ${configPath}. If it was edited by hand, fix or delete it.`,
        }),
    ),
);

const writeAgentTools = Effect.fn("cli.plugin.writeAgentTools")(function* (
  configPath: string,
  enabled: boolean,
) {
  const config = yield* readConfig(configPath);
  const contents = yield* encodeConfig({ ...config, agentTools: enabled }).pipe(Effect.orDie);
  yield* writeFileStringAtomically({ filePath: configPath, contents: `${contents}\n` });
  return enabled;
});

const describeAgentTools = (enabled: boolean) =>
  `The ciel_plugins_* agent tools are ${enabled ? "on" : "off"}.`;

const agentToolsCommand = Command.make("agent-tools", {
  ...projectLocationFlags,
  state: Argument.Literals("state", ["on", "off"]).pipe(
    Argument.withDescription("Turn the tools on or off. Without it, shows whether they are on."),
    Argument.optional,
  ),
}).pipe(
  Command.withDescription(
    "Show or set whether agents get the ciel_plugins_* tools that manage plugins, like the switch in Settings → Plugins.",
  ),
  Command.withHandler(
    Effect.fn("cli.plugin.agentTools")(function* (flags) {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const configPath = (yield* Path.Path).join(config.stateDir, "plugins.json");
      if (Option.isNone(flags.state)) {
        const { agentTools } = yield* readConfig(configPath);
        return yield* Console.log(describeAgentTools(agentTools === true));
      }
      const enabled = flags.state.value === "on";
      const result = yield* RunningServer.changeState({
        scopes: [AuthSettingsWriteScope],
        viaServer: (client) =>
          client.plugins.setAgentTools({ headers: {}, payload: { enabled } }).pipe(
            Effect.map((answer) => answer.agentTools),
            // The server's reason for a failed write, such as a hand-edited plugins.json.
            Effect.catchTags({
              EnvironmentInternalError: (cause) =>
                Effect.fail(
                  cause.detail === undefined
                    ? cause
                    : new CliError.UserError({ cause, userMessage: cause.detail }),
                ),
            }),
          ),
        locally: writeAgentTools(configPath, enabled),
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provideMerge(ServerConfig.layer(config)),
            // Signing in can migrate the database, which logs at info level.
            Layer.provide(
              Layer.succeed(
                References.MinimumLogLevel,
                Option.isSome(logLevel) ? config.logLevel : "Warn",
              ),
            ),
          ),
        ),
      );
      yield* Console.log(describeAgentTools(result));
    }),
  ),
);

export const pluginCommand = Command.make("plugin").pipe(
  Command.withDescription("Manage this environment's plugins."),
  Command.withSubcommands([agentToolsCommand]),
);
