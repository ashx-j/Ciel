import type { EnvironmentId, PluginState, ServerConfig } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { pluginEnvironment } from "../state/plugins";
import { serverEnvironment } from "../state/server";
import type { PluginLoader } from "./pluginLoader";

/** Whether the web loader should run this plugin's web half. */
export const isLoadableWebPlugin = (plugin: PluginState) =>
  plugin.hasWeb && plugin.enabled && plugin.status === "active";

/**
 * The environment whose plugins' web halves run in this page: the app's own machine, never a
 * remote one, since `web.js` gets the whole page, its storage and the desktop bridge. Null while
 * that machine is unknown or does not serve plugins.
 */
export function createPluginHostEnvironmentIdAtom(input: {
  readonly localEnvironmentIdAtom: Atom.Atom<EnvironmentId | null>;
  readonly configAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
}) {
  return Atom.make((get) => {
    const environmentId = get(input.localEnvironmentIdAtom);
    if (environmentId === null) return null;
    return get(input.configAtom(environmentId))?.environment.capabilities.plugins === true
      ? environmentId
      : null;
  });
}

export const pluginHostEnvironmentIdAtom = createPluginHostEnvironmentIdAtom({
  localEnvironmentIdAtom,
  configAtom: (environmentId) => serverEnvironment.configValueAtom(environmentId),
}).pipe(Atom.withLabel("web-plugin-host-environment-id"));

/**
 * The plugin list the follower last saw: `plugins` is null while it loads, and the whole value
 * is null without a host. Readers share the follower's stream instead of opening their own.
 */
export const pluginHostStateAtom = Atom.make<{
  readonly environmentId: EnvironmentId;
  readonly plugins: ReadonlyArray<PluginState> | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("web-plugin-host-state"));

// Module level: React Compiler cannot compile a component that calls import() itself.
const loadPluginLoader = () => import("./pluginLoader");

// The desktop main process outlives the page and keeps the last page's menu items, tray icon and
// global shortcuts. The loader replaces them once its first plugins have loaded; with no web
// plugins to load, they are cleared here, once.
let desktopCommandsSettled = false;
const clearDesktopPluginCommands = () => {
  if (desktopCommandsSettled) return;
  desktopCommandsSettled = true;
  void window.desktopBridge?.setPluginCommands([]).catch(() => undefined);
};

// A server still starting its plugins lists them as loading; that isn't none yet.
const isStartingWebPlugin = (plugin: PluginState) =>
  plugin.hasWeb && plugin.enabled && plugin.status === "loading";

/**
 * Follows the host's plugin list and hands each list to the web loader, which it imports only
 * once a plugin with a web half is active. Returns the function that stops it and unloads them.
 */
export function followPluginHost(
  environmentId: EnvironmentId,
  navigate: (path: string) => void,
): () => void {
  let stopped = false;
  let loader: PluginLoader | undefined;
  let importing = false;
  let latest: ReadonlyArray<PluginState> = [];
  appAtomRegistry.set(pluginHostStateAtom, { environmentId, plugins: null });
  const stopFollowing = appAtomRegistry.subscribe(
    pluginEnvironment.pluginsLive({ environmentId, input: {} }),
    (result) => {
      if (stopped || !AsyncResult.isSuccess(result)) return;
      latest = result.value.plugins;
      appAtomRegistry.set(pluginHostStateAtom, { environmentId, plugins: latest });
      if (loader !== undefined) {
        loader.reconcile(latest);
        return;
      }
      if (importing) return;
      if (!latest.some(isLoadableWebPlugin)) {
        if (!latest.some(isStartingWebPlugin)) clearDesktopPluginCommands();
        return;
      }
      importing = true;
      void loadPluginLoader().then(
        ({ createPluginLoader }) => {
          if (stopped) return;
          desktopCommandsSettled = true;
          loader = createPluginLoader(environmentId, navigate);
          loader.reconcile(latest);
        },
        // A chunk that failed to load is asked for again with the next list.
        () => {
          importing = false;
        },
      );
    },
    { immediate: true },
  );
  return () => {
    stopped = true;
    stopFollowing();
    loader?.stop();
    appAtomRegistry.set(pluginHostStateAtom, null);
  };
}
