import { useEffect, useState } from "react";

import type { SkyShape } from "../components/onboarding/welcomeSkyShapes";

const MACHINE_SHAPES = [
  "laptop",
  "desktop",
  "server",
  "cloud",
] as const satisfies ReadonlyArray<SkyShape>;
const NEXT_SHAPE_MS = 7_000;

/**
 * The machine the welcome sky shows on the machines page: the next kind every 7 seconds while
 * `running`. It holds the current one while paused, and for users who asked for less motion.
 */
export function useMachineShapeCycle(running: boolean): SkyShape {
  const [index, setIndex] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer moves the sky on to the next machine while the page is idle
  useEffect(() => {
    if (!running || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(
      () => setIndex((current) => (current + 1) % MACHINE_SHAPES.length),
      NEXT_SHAPE_MS,
    );
    return () => window.clearInterval(timer);
  }, [running]);
  return MACHINE_SHAPES[index] ?? "laptop";
}
