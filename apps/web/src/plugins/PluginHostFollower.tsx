import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { followPluginHost, pluginHostEnvironmentIdAtom } from "./pluginHost";

const whenIdle = (run: () => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run);
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(run, 1);
  return () => window.clearTimeout(handle);
};

/** Once the app is idle, follows the plugins of the app's own machine when it serves them. */
export function PluginHostFollower() {
  const environmentId = useAtomValue(pluginHostEnvironmentIdAtom);
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and stops a runtime that lives outside React
  useEffect(() => {
    if (environmentId === null) return;
    let stop: (() => void) | undefined;
    const cancelIdle = whenIdle(() => {
      stop = followPluginHost(environmentId, (path) => router.history.push(path));
    });
    return () => {
      cancelIdle();
      stop?.();
    };
  }, [environmentId, router]);
  return null;
}
