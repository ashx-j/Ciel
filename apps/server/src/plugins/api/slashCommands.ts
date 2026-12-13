import type { PluginApi, PluginSlashCommandResult } from "@ciel/plugin-sdk/server";
import { T3_SLASH_COMMAND_NAMES } from "@t3tools/shared/slashCommands";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { whenStarted } from "../PluginApi.ts";
import * as PluginHooks from "../PluginHooks.ts";
import { type FacadeContext, runPluginCode } from "./facade.ts";

// The sender waits on the command, so it gets longer than a hook but still a bound.
const SLASH_COMMAND_DEADLINE = Duration.seconds(10);
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_TEXT_CHARS = 500;
// Every client holds a thread's messages in memory, so one reply stays a message, not a document.
const MAX_REPLY_CHARS = 20_000;

const outcomeOf = (result: PluginSlashCommandResult, pluginName: string) => {
  if (typeof result !== "object" || result === null) return undefined;
  if ("block" in result && typeof result.block === "string") {
    return {
      block: result.block.trim().slice(0, MAX_TEXT_CHARS) || "Blocked this message.",
      pluginName,
    };
  }
  if ("reply" in result && typeof result.reply === "string" && result.reply.trim().length > 0) {
    return { reply: result.reply.slice(0, MAX_REPLY_CHARS) };
  }
  if ("text" in result && typeof result.text === "string" && result.text.trim().length > 0) {
    return { text: result.text };
  }
  return undefined;
};

export const makeSlashCommandsApi = (
  facade: FacadeContext,
  services: { readonly hooks: PluginHooks.PluginHooksRegistry },
  pluginName: string,
): PluginApi["slashCommands"] => {
  const { activation, pluginId } = facade;
  const names = new Set<string>();
  return {
    register: (command, handler) => {
      facade.assertActive();
      const { name } = command;
      if (!NAME.test(name) || T3_SLASH_COMMAND_NAMES.has(name)) {
        throw new TypeError(
          `"/${name}" is not available. Use lowercase letters, digits and "-", and none of Ciel's own commands.`,
        );
      }
      if (names.has(name)) {
        throw new PluginHooks.PluginSlashCommandTakenError({ command: name, pluginName });
      }
      names.add(name);
      const block = (reason: string) => Effect.succeed({ block: reason, pluginName });
      whenStarted(activation, () => {
        const added = Effect.runSyncExitWith(facade.context)(
          services.hooks.addSlashCommand(
            {
              pluginId,
              pluginName,
              name,
              ...(typeof command.description === "string"
                ? { description: command.description }
                : {}),
              ...(typeof command.inputHint === "string" ? { inputHint: command.inputHint } : {}),
            },
            // The sender asked this plugin by name, so a failure stops the message with the
            // reason instead of sending `/name` to the agent.
            (message) =>
              runPluginCode(
                facade,
                (signal) =>
                  handler(
                    {
                      threadId: message.threadId,
                      projectId: message.projectId,
                      messageId: message.messageId,
                      name,
                      args: message.args,
                      createdBy: message.createdBy,
                      creationSource: message.creationSource,
                      attachments: message.attachments,
                    },
                    { signal },
                  ),
                { deadline: SLASH_COMMAND_DEADLINE },
              ).pipe(
                Effect.map((result) => outcomeOf(result, pluginName)),
                Effect.catchTags({
                  PluginCodeError: (error) => block(`/${name} failed: ${error.message}`),
                  PluginCodeTimeoutError: () => block(`/${name} took too long.`),
                  PluginStoppedError: () =>
                    block(`/${name} stopped because the plugin was turned off.`),
                }),
              ),
          ),
        );
        if (Exit.isFailure(added)) return facade.reportFailure(Cause.squash(added.cause));
        facade.onStop(() => facade.fork(added.value));
      });
    },
  };
};
