const GLOW_WIDTH = 240;
const GLOW_HEIGHT = 100;
const MASK_SCALE = 2;

const fract = (value: number) => value - Math.floor(value);
const hash = (x: number, y: number, seed: number) =>
  fract(Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453);
const ease = (t: number) => t * t * (3 - 2 * t);

function valueNoise(x: number, y: number, seed: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = ease(x - xi);
  const v = ease(y - yi);
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const smoothstep = (from: number, to: number, t: number) => {
  const k = Math.min(1, Math.max(0, (t - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

// dx and dy are distances from the bar's right and bottom edges, as in the settled mockup.
function glowAlpha(radiusX: number, radiusY: number, dx: number, dy: number) {
  const noise = (valueNoise(dx / 44, dy / 44, 3) * 3 + valueNoise(dx / 20, dy / 20, 4)) / 4;
  return smoothstep(
    0.02,
    0.9,
    1 - Math.hypot((dx - 30) / radiusX, (dy - 26) / radiusY) + (noise - 0.5) * 0.5,
  );
}

function paintMask(radiusX: number, radiusY: number): string {
  const width = GLOW_WIDTH * MASK_SCALE;
  const height = GLOW_HEIGHT * MASK_SCALE;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return "none";
  const image = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = GLOW_WIDTH - (x + 0.5) / MASK_SCALE;
      const dy = GLOW_HEIGHT - (y + 0.5) / MASK_SCALE;
      image.data[(y * width + x) * 4 + 3] = 255 * glowAlpha(radiusX, radiusY, dx, dy);
    }
  }
  context.putImageData(image, 0, 0);
  return `url(${canvas.toDataURL()})`;
}

let masks: { rest: string; breathe: string } | null = null;

// Painted once per page load: about 200,000 pixels, a few milliseconds.
function glowMasks() {
  masks ??= { rest: paintMask(104, 60), breathe: paintMask(158, 84) };
  return masks;
}

export type ComposerGlowState = "idle" | "ready" | "running";

/**
 * The grainy sunset patch behind the dictation and send buttons of a thread's composer bar.
 * `index.css` styles it under `[data-composer-glow]`; the parent must be positioned and rounded.
 */
export function ComposerGlow({ state }: { state: ComposerGlowState }) {
  const { rest, breathe } = glowMasks();
  return (
    <div aria-hidden="true" data-composer-glow={state}>
      <div style={{ maskImage: rest }} />
      <div data-composer-glow-breathe style={{ maskImage: breathe }} />
    </div>
  );
}
