import type { ReactNode } from "react";

import { PluginReplaceable } from "./PluginUi";

/**
 * The diff panel's file diffs, which a plugin may draw its own way through the `diff.view` part.
 * A component of its own so `DiffPanel` keeps upstream's layout and indentation.
 */
export function DiffViewPart(props: {
  readonly patch: string | null;
  readonly children: ReactNode;
}) {
  return (
    <PluginReplaceable part="diff.view" pieces={(original) => ({ original, patch: props.patch })}>
      <div className="flex min-h-0 flex-1 overflow-hidden">{props.children}</div>
    </PluginReplaceable>
  );
}
