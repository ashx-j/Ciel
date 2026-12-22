import { useEffect, useRef } from "react";

import { createSkyRenderer } from "./welcomeSkyRenderer";
import type { SkyShape } from "./welcomeSkyShapes";
import "./welcomeSky.css";

/**
 * The logo's sky. Its squares form the logo's sun, or rearrange into `shape`. The sky is cold and
 * the squares faint until `lit`, so the panel shows whether this computer can start.
 */
export function WelcomeSky({
  lit,
  shape = "sun",
  className,
}: {
  readonly lit: boolean;
  readonly shape?: SkyShape;
  readonly className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<ReturnType<typeof createSkyRenderer> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the canvas in step: its squares move into the shape and take the light now asked for
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer = rendererRef.current;
    if (!renderer) {
      renderer = createSkyRenderer(canvas, {
        shape,
        lit,
        animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
      rendererRef.current = renderer;
    }
    renderer.setShape(shape);
    renderer.setLit(lit);
  }, [shape, lit]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the canvas's timers and observer when the sky unmounts
  useEffect(
    () => () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    },
    [],
  );

  return (
    <div data-welcome-sky className={className} data-lit={lit} aria-hidden>
      <div data-welcome-sky-warm />
      <div data-welcome-sky-grain />
      <canvas ref={canvasRef} data-welcome-sun />
    </div>
  );
}
