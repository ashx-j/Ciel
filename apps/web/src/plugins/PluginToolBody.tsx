import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { PluginRenderBoundary } from "./PluginRenderBoundary";
import { pluginToolNameOf, pluginToolRendererAtom, pluginToolRendererKey } from "./pluginRegistry";

interface PluginToolBodyProps {
  readonly environmentId: EnvironmentId;
  readonly toolName: string | null;
  readonly input: unknown;
  readonly output: string | null;
  readonly status: string;
  /** Ciel's own view of the call, drawn while no plugin renderer exists or once it throws. */
  readonly children: ReactNode;
}

function PluginToolRenderer(props: PluginToolBodyProps & { readonly pluginToolName: string }) {
  const renderer = useAtomValue(
    pluginToolRendererAtom(pluginToolRendererKey(props.environmentId, props.pluginToolName)),
  );
  if (renderer === undefined) return props.children;
  const Renderer = renderer.component;
  return (
    <PluginRenderBoundary
      owner={renderer.owner}
      what={`Its view of the ${props.pluginToolName} tool`}
      resetKeys={[renderer]}
      fallback={props.children}
    >
      <Renderer input={props.input} output={props.output} status={props.status} />
    </PluginRenderBoundary>
  );
}

/**
 * A tool call's details, drawn by a plugin that registered a renderer for its tool. Only calls of
 * plugin tools (`plg_` names) read the registry; others draw `children` straight away.
 */
export function PluginToolBody(props: PluginToolBodyProps) {
  const pluginToolName = pluginToolNameOf(props.toolName);
  if (pluginToolName === undefined) return props.children;
  return <PluginToolRenderer {...props} pluginToolName={pluginToolName} />;
}
