import type { CSSProperties } from "react";

import sunSvg from "../../../../../assets/logo/ciel-sun.svg?raw";
import "./welcomeSky.css";

// One rect per run of squares in the logo's sun, which the SVG draws on a 64 by 64 grid.
const SUN_RUNS = [...sunSvg.matchAll(/M(\d+) (\d+)h(\d+)v1/g)].map(([, x, y, width]) => ({
  x: Number(x),
  y: Number(y),
  width: Number(width),
}));
const SUN_LEFT = Math.min(...SUN_RUNS.map((run) => run.x));
const SUN_TOP = Math.min(...SUN_RUNS.map((run) => run.y));
const SUN_RIGHT = Math.max(...SUN_RUNS.map((run) => run.x + run.width));
const SUN_SIZE = Math.max(
  SUN_RIGHT - SUN_LEFT,
  Math.max(...SUN_RUNS.map((run) => run.y)) + 1 - SUN_TOP,
);

/**
 * The logo's sky with its sun. The sky is cold and the sun faint until `lit`, so the panel shows
 * whether this computer can start. `rise` is how many welcome pages the user has moved past.
 */
export function WelcomeSky({
  lit,
  rise = 0,
  className,
}: {
  readonly lit: boolean;
  readonly rise?: number;
  readonly className?: string;
}) {
  return (
    <div
      data-welcome-sky
      className={className}
      data-lit={lit}
      style={{ "--sun-rise": rise } as CSSProperties}
      aria-hidden
    >
      <div data-welcome-sky-warm />
      <div data-welcome-sky-grain />
      <svg
        data-welcome-sun
        viewBox={`${SUN_LEFT} ${SUN_TOP} ${SUN_SIZE} ${SUN_SIZE}`}
        shapeRendering="crispEdges"
        fill="currentColor"
        style={{ "--sun-squares": SUN_SIZE } as CSSProperties}
      >
        {SUN_RUNS.map(({ x, y, width }) => (
          <rect
            key={`${x}:${y}`}
            x={x}
            y={y}
            width={width}
            height={1}
            // A fifth of the loose single squares blink once the sun is whole.
            data-welcome-sun-edge={width === 1 && (x * 7 + y * 3) % 5 === 0 ? "" : undefined}
            style={{
              // Squares light up from the solid top right toward the broken bottom left.
              transitionDelay: `${(SUN_RIGHT - x + y - SUN_TOP) * 12}ms`,
              animationDelay: `${1200 + ((x * 5 + y * 11) % 17) * 400}ms`,
            }}
          />
        ))}
      </svg>
    </div>
  );
}
