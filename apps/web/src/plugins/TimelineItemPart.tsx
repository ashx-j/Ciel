import type { ReactNode } from "react";

import type { PluginPartProps } from "./pluginRegistry";
import { PluginReplaceable } from "./PluginUi";

/**
 * The details of an expanded timeline step, which a plugin may draw its own way through the
 * `timeline.item` part. A component of its own so `V2ItemInspector` keeps upstream's indentation.
 */
export function TimelineItemPart({
  children,
  ...pieces
}: Omit<PluginPartProps<"timeline.item">, "original"> & { readonly children: ReactNode }) {
  return (
    <PluginReplaceable part="timeline.item" pieces={(original) => ({ original, ...pieces })}>
      <div className="space-y-2 text-xs" data-v2-item-inspector={pieces.item.type}>
        {children}
      </div>
    </PluginReplaceable>
  );
}
