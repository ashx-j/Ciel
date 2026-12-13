import { msg } from "gt-react";
import type { ReactNode } from "react";

import { RenderErrorBoundary } from "../components/RenderErrorBoundary";
import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { type PluginOwner, setPluginWebFailure } from "./pluginRegistry";

// Once per plugin start: a broken part in every timeline row would otherwise report once each.
const reported = new WeakSet<PluginOwner>();

// On the plugin's row in Settings, to agents through the server, and in a toast, since the
// fallback quietly takes the plugin's place. The row and agents get English, like server errors.
const reportRenderFailure = (owner: PluginOwner, what: string, error: unknown) => {
  if (reported.has(owner)) return;
  reported.add(owner);
  const reason = error instanceof Error ? error.message : String(error);
  const message = `${what} stopped with an error: ${reason}`;
  setPluginWebFailure(owner.environmentId, owner.pluginId, message);
  owner.report?.(message);
  toastManager.add({
    type: "error",
    title: m(msg("{plugin} hit an error", { plugin: owner.pluginName })),
    description: m(msg("Part of it stopped working until the plugin reloads.")),
  });
};

/**
 * Draws something a plugin contributed, and `fallback` once it throws. `what` names it in
 * English for the plugin's failure, such as "Its sidebar section Notes".
 */
export function PluginRenderBoundary(props: {
  readonly owner: PluginOwner;
  readonly what: string;
  readonly fallback: ReactNode;
  readonly resetKeys: ReadonlyArray<unknown>;
  readonly children: ReactNode;
}) {
  return (
    <RenderErrorBoundary
      resetKeys={props.resetKeys}
      fallback={props.fallback}
      onError={(error) => reportRenderFailure(props.owner, props.what, error)}
    >
      {props.children}
    </RenderErrorBoundary>
  );
}
