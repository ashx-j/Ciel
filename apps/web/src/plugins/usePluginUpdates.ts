import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PluginState } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";

import { pluginEnvironment } from "../state/plugins";
import { useAtomCommand } from "../state/use-atom-command";
import { pluginHostStateAtom } from "./pluginHost";

export type PluginUpdateOutcome =
  | { readonly environmentId: EnvironmentId; readonly status: "updated" }
  | { readonly environmentId: EnvironmentId; readonly status: "failed"; readonly line: string };

const NO_PERMISSION = Atom.make(false);

/**
 * Plugin updates for the global update button: the plugin host's only, from the list its
 * follower already reads, so this opens no stream and never reaches a remote machine.
 */
export function usePluginUpdates(labelOf: (environmentId: EnvironmentId) => string) {
  const gt = useGT();
  const host = useAtomValue(pluginHostStateAtom);
  const canUpdate = useAtomValue(
    host === null
      ? NO_PERMISSION
      : pluginEnvironment.updatePlugin.permissionAtom(host.environmentId),
  );
  const update = useAtomCommand(pluginEnvironment.updatePlugin, {
    label: "plugin update",
    reportFailure: false,
  });
  const plugins: ReadonlyArray<PluginState> =
    host?.plugins?.filter((plugin) => plugin.availableUpdate !== undefined) ?? [];
  const machines =
    host === null || !canUpdate || plugins.length === 0
      ? []
      : [{ environmentId: host.environmentId, label: labelOf(host.environmentId), plugins }];

  const updateAll = () =>
    Promise.all(
      machines.flatMap(({ environmentId, plugins: outdated }) =>
        outdated.map(async (plugin): Promise<PluginUpdateOutcome> => {
          const result = await update({ environmentId, input: { pluginId: plugin.id } });
          if (result._tag === "Success") return { environmentId, status: "updated" };
          const error = squashAtomCommandFailure(result);
          const message = error instanceof Error ? error.message : gt("Could not update it.");
          return { environmentId, status: "failed", line: `${plugin.name}: ${message}` };
        }),
      ),
    );

  return { machines, updateAll };
}
