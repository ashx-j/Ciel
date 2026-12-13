import { BlocksIcon } from "lucide-react";
import type { ComponentType } from "react";

import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { PluginRenderBoundary } from "./PluginRenderBoundary";
import type { PluginOwner } from "./pluginRegistry";

/** A plugin's toolbar button: its icon, or Ciel's plugin icon, with its title as the tooltip. */
export function PluginActionButton(props: {
  readonly owner: PluginOwner;
  readonly title: string;
  readonly icon: ComponentType | undefined;
  readonly size: "icon-xs" | "icon-sm";
  readonly onClick: () => void;
}) {
  const Icon = props.icon ?? BlocksIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size={props.size}
            variant="ghost"
            aria-label={props.title}
            onClick={props.onClick}
          />
        }
      >
        <PluginRenderBoundary
          owner={props.owner}
          what={`Its icon for ${props.title}`}
          resetKeys={[Icon]}
          fallback={<BlocksIcon />}
        >
          <Icon />
        </PluginRenderBoundary>
      </TooltipTrigger>
      <TooltipPopup side="top">{props.title}</TooltipPopup>
    </Tooltip>
  );
}

/** A plugin's titled section in the sidebar. */
export function PluginSidebarSection(props: {
  readonly title: string;
  readonly component: ComponentType;
}) {
  const Section = props.component;
  return (
    <section aria-label={props.title} className="py-1">
      <h3 className="px-2 pb-1 font-medium text-2xs text-muted-foreground">{props.title}</h3>
      <Section />
    </section>
  );
}
