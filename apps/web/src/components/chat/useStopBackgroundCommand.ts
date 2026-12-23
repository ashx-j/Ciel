import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** Stops 1 background command of a thread and leaves the others running. */
export function useStopBackgroundCommand(environmentId: EnvironmentId) {
  const stop = useAtomCommand(orchestrationEnvironment.stopBackgroundCommand);
  const permitted = useAtomValue(
    orchestrationEnvironment.stopBackgroundCommand.permissionAtom(environmentId),
  );
  const [stoppingItemIds, setStoppingItemIds] = useState<ReadonlySet<TurnItemId>>(new Set());
  const stopCommand = async (threadId: ThreadId, itemId: TurnItemId) => {
    if (!permitted || stoppingItemIds.has(itemId)) return;
    setStoppingItemIds((current) => new Set(current).add(itemId));
    const result = await stop({ environmentId, input: { threadId, itemId } });
    setStoppingItemIds((current) => new Set([...current].filter((id) => id !== itemId)));
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: m(msg("Could not stop the command")),
      description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
    });
  };
  return { permitted, stoppingItemIds, stopCommand };
}
