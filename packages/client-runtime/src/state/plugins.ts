import {
  PLUGIN_UPLOAD_PATH,
  type PluginId,
  PluginUploadResult,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpBody, type HttpClient } from "effect/http";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  executeConnectedEnvironmentRawGet,
  executeConnectedEnvironmentRawPost,
} from "./environmentHttpAuth.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

// The web loader gives a plugin's bundle 30 seconds, as the server gives `activate`.
const PLUGIN_FILE_TIMEOUT_MS = 30_000;
// A 25 MiB folder over a slow link.
const PLUGIN_UPLOAD_TIMEOUT_MS = 5 * 60_000;
const decodePluginUploadResult = Schema.decodeUnknownEffect(PluginUploadResult);

/** Plugin management and calls into plugins. Nothing here runs until something reads it. */
export function createPluginEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  return {
    pluginsLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:plugins:live",
      tag: WS_METHODS.pluginsSubscribeStates,
    }),
    pluginSettings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:plugins:settings",
      tag: WS_METHODS.pluginsSettingsGet,
      // Dropped when the editor closes, so reopening it shows the saved values.
      idleTtlMs: 0,
    }),
    readPluginSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:read-settings",
      tag: WS_METHODS.pluginsSettingsGet,
    }),
    pluginSettingsLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:plugins:settings-live",
      tag: WS_METHODS.pluginsSettingsSubscribe,
      // A restart ends the server's stream, so the reloaded web half needs a new one.
      idleTtlMs: 0,
    }),
    setPluginEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:set-enabled",
      tag: WS_METHODS.pluginsSetEnabled,
    }),
    setAgentTools: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:set-agent-tools",
      tag: WS_METHODS.pluginsSetAgentTools,
    }),
    reloadPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:reload",
      tag: WS_METHODS.pluginsReload,
    }),
    installPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:install",
      tag: WS_METHODS.pluginsInstall,
    }),
    installPluginFiles: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:install-files",
      tag: WS_METHODS.pluginsInstallFiles,
    }),
    rescanPlugins: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:rescan",
      tag: WS_METHODS.pluginsRescan,
    }),
    /**
     * Sends a plugin folder as a multipart upload, which `signal` can cancel before the server
     * installs it. Answers with the plugin or the server's reason, as `installPluginFiles` does.
     */
    uploadPluginFolder: createEnvironmentCommand(runtime, {
      label: "environment-data:plugins:upload",
      execute: (input: {
        readonly files: ReadonlyArray<{ readonly path: string; readonly contents: Blob }>;
      }) => {
        const form = new FormData();
        form.append("paths", JSON.stringify(input.files.map((file) => file.path)));
        for (const file of input.files) form.append("file", file.contents, "file");
        return executeConnectedEnvironmentRawPost({
          path: PLUGIN_UPLOAD_PATH,
          body: HttpBody.formData(form),
          timeoutMs: PLUGIN_UPLOAD_TIMEOUT_MS,
          read: (response) => Effect.flatMap(response.json, decodePluginUploadResult),
        });
      },
    }),
    updatePlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:update",
      tag: WS_METHODS.pluginsUpdate,
    }),
    checkPluginUpdates: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:check-updates",
      tag: WS_METHODS.pluginsCheckUpdates,
    }),
    uninstallPlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:uninstall",
      tag: WS_METHODS.pluginsUninstall,
    }),
    // The web loader reports why a plugin's web half failed, so agents can read it.
    reportPluginWebFailure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:report-web-failure",
      tag: WS_METHODS.pluginsReportWebFailure,
    }),
    updatePluginSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:update-settings",
      tag: WS_METHODS.pluginsSettingsUpdate,
    }),
    // Web plugins call their own server half through these.
    invokePlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:plugins:invoke",
      tag: WS_METHODS.pluginsInvoke,
    }),
    pluginChannel: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:plugins:channel",
      tag: WS_METHODS.pluginsSubscribe,
      // A restart ends the server's stream, so the reloaded web half needs a new one, not this one.
      idleTtlMs: 0,
    }),
    /** A file of the plugin's folder, such as `/web.js` or `/assets/icon.svg`. */
    pluginFile: createEnvironmentCommand(runtime, {
      label: "environment-data:plugins:file",
      execute: (input: {
        readonly pluginId: PluginId;
        readonly path: `/${string}`;
        /** Keeps a cached copy of an older version from answering. */
        readonly version: string;
      }) =>
        executeConnectedEnvironmentRawGet({
          path: `/api/plugins/${encodeURIComponent(input.pluginId)}${input.path}?v=${encodeURIComponent(input.version)}`,
          timeoutMs: PLUGIN_FILE_TIMEOUT_MS,
          read: (response) =>
            Effect.map(response.arrayBuffer, (buffer) => ({
              bytes: new Uint8Array(buffer),
              contentType: response.headers["content-type"] ?? "",
            })),
        }),
    }),
  };
}
