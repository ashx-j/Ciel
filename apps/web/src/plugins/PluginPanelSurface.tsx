import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, Var } from "gt-react";
import { BlocksIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { pluginHostStateAtom } from "./pluginHost";
import { PluginRenderBoundary } from "./PluginRenderBoundary";
import { pluginRightPanelAtom, pluginRightPanelKey } from "./pluginRegistry";

function PluginPanelNotice(props: {
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BlocksIcon />
        </EmptyMedia>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="outline" onClick={props.onClose}>
          <T>Close</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** The installed plugin's name, or its id while the list loads or once it is uninstalled. */
function usePluginName(environmentId: EnvironmentId, pluginId: string) {
  const host = useAtomValue(pluginHostStateAtom);
  const plugin =
    host?.environmentId === environmentId
      ? host.plugins?.find((candidate) => candidate.id === pluginId)
      : undefined;
  return plugin?.name ?? pluginId;
}

/** A right panel registered by a web plugin, or a notice when that plugin is not loaded. */
export function PluginPanelSurface(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly pluginId: string;
  readonly panel: string;
  readonly onClose: () => void;
}) {
  const entry = useAtomValue(
    pluginRightPanelAtom(pluginRightPanelKey(props.environmentId, props.pluginId, props.panel)),
  );
  const name = usePluginName(props.environmentId, props.pluginId);
  if (entry === undefined) {
    return (
      <PluginPanelNotice
        title={<T>Plugin not active</T>}
        description={
          <T>
            <Var>{name}</Var> is off or not loaded, so its <Var>{props.panel}</Var> panel is
            unavailable.
          </T>
        }
        onClose={props.onClose}
      />
    );
  }
  const Panel = entry.component;
  return (
    <PluginRenderBoundary
      owner={entry.owner}
      what={`Its panel ${entry.title}`}
      resetKeys={[entry]}
      fallback={
        <PluginPanelNotice
          title={<T>Plugin panel failed</T>}
          description={
            <T>
              <Var>{entry.title}</Var> from <Var>{entry.owner.pluginName}</Var> stopped with an
              error.
            </T>
          }
          onClose={props.onClose}
        />
      }
    >
      <Panel threadId={props.threadId} />
    </PluginRenderBoundary>
  );
}
