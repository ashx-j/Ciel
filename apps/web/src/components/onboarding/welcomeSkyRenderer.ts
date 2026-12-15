import { observeResize } from "~/lib/observeResize";

import { morphSteps } from "./welcomeSkyMorph";
import { SKY_GRID, type SkyCell, type SkyShape, skyShapeCells } from "./welcomeSkyShapes";

// A move between shapes plays one of its steps per this long, within the limits below.
const MORPH_STEP_MS = 26;
const SHORTEST_MORPH_MS = 700;
const LONGEST_MORPH_MS = 1_400;
// The squares light up one diagonal after another, 12 ms apart.
const LIGHT_STEP_MS = 12;
const DIM_ALPHA = 0.16;
const TWINKLE_PERIOD_MS = 6_800;
const TWINKLE_DARK_SHARE = 0.11;
const TWINKLE_REDRAW_MS = 200;
const LARGEST_SUN_PX = 304;

// Slow out of the old shape, fast through the middle, slow into the new one.
const ease = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;

const at = (cell: SkyCell) => cell.y * SKY_GRID + cell.x;

const lightDelay = (cell: SkyCell) => (SKY_GRID - 1 - cell.x + cell.y) * LIGHT_STEP_MS;

// A fifth of the squares with no neighbour beside them blink once the shape is whole.
function twinklers(cells: ReadonlyArray<SkyCell>): ReadonlySet<string> {
  const lit = new Set(cells.map((cell) => `${cell.x}:${cell.y}`));
  return new Set(
    cells
      .filter(
        (cell) =>
          (cell.x * 7 + cell.y * 3) % 5 === 0 &&
          !lit.has(`${cell.x - 1}:${cell.y}`) &&
          !lit.has(`${cell.x + 1}:${cell.y}`),
      )
      .map((cell) => `${cell.x}:${cell.y}`),
  );
}

/**
 * Draws the welcome sky's squares on a canvas and moves them from one shape into the next.
 * The canvas holds a whole number of device pixels per square, so squares stay sharp at any
 * display scaling.
 */
export function createSkyRenderer(
  canvas: HTMLCanvasElement,
  initial: { readonly shape: SkyShape; readonly lit: boolean; readonly animate: boolean },
) {
  const context = canvas.getContext("2d");
  const { animate } = initial;
  let shape = initial.shape;
  let cells = skyShapeCells(shape);
  let blinking = twinklers(cells);
  // The move into `cells` that is under way: the lit cells it started from, then at each step.
  let steps: ReadonlyArray<ReadonlyArray<SkyCell>> = [];
  let morphStartedAt = 0;
  let morphMs = 0;
  let lit = initial.lit;
  // Far in the past, so the first frame shows the lit state without the sweep.
  let litChangedAt = -Infinity;
  let cell = 0;
  let frame: number | null = null;

  const resize = () => {
    const panel = canvas.parentElement;
    if (!panel) return;
    const { width, height } = panel.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const side = Math.min(width * 0.62, height * 0.72, LARGEST_SUN_PX);
    const next = Math.max(2, Math.round((side / SKY_GRID) * scale));
    if (next === cell) return;
    cell = next;
    canvas.width = cell * SKY_GRID;
    canvas.height = cell * SKY_GRID;
    canvas.style.width = `${(cell * SKY_GRID) / scale}px`;
    canvas.style.height = `${(cell * SKY_GRID) / scale}px`;
    draw(performance.now());
  };

  const morphing = (now: number) => now < morphStartedAt + morphMs;
  const lighting = (now: number) => now < litChangedAt + lightDelay({ x: 0, y: SKY_GRID }) + 100;

  // How many steps into the move `now` is. The part after the point is the way to the next step.
  const position = (now: number) => ease((now - morphStartedAt) / morphMs) * (steps.length - 1);

  // The lit cells at `now`: the resting shape, or the nearest step of the move into it.
  const shown = (now: number) =>
    morphing(now) ? (steps[Math.round(position(now))] ?? cells) : cells;

  function draw(now: number) {
    if (!context || cell === 0) return;
    const pen = context;
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.fillStyle = "#fff";
    const paint = (square: SkyCell, share: number) => {
      const switched = now - litChangedAt >= lightDelay(square);
      pen.globalAlpha = share * ((switched ? lit : !lit) ? 1 : DIM_ALPHA);
      pen.fillRect(square.x * cell, square.y * cell, cell, cell);
    };
    if (morphing(now)) {
      // A step fades into the next one, so a square's hop to the next cell is soft, not a jump.
      const step = Math.floor(position(now));
      const blend = position(now) - step;
      const leaving = steps[step] ?? cells;
      const arriving = steps[step + 1] ?? cells;
      const stays = new Set(arriving.map(at));
      const was = new Set(leaving.map(at));
      for (const square of leaving) paint(square, stays.has(at(square)) ? 1 : 1 - blend);
      for (const square of arriving) if (!was.has(at(square))) paint(square, blend);
      return;
    }
    for (const square of cells) {
      const dark =
        lit &&
        animate &&
        blinking.has(`${square.x}:${square.y}`) &&
        ((now + ((square.x * 5 + square.y * 11) % 17) * 400) % TWINKLE_PERIOD_MS) /
          TWINKLE_PERIOD_MS >
          1 - TWINKLE_DARK_SHARE;
      if (!dark) paint(square, 1);
    }
  }

  const tick = (now: number) => {
    frame = null;
    draw(now);
    if (morphing(now) || lighting(now)) frame = requestAnimationFrame(tick);
  };
  const run = () => {
    if (frame === null) frame = requestAnimationFrame(tick);
  };

  const stopObserving = canvas.parentElement
    ? observeResize([canvas.parentElement], resize)
    : () => undefined;
  resize();
  const twinkle = animate
    ? window.setInterval(() => {
        if (lit && frame === null) draw(performance.now());
      }, TWINKLE_REDRAW_MS)
    : null;

  return {
    setShape(next: SkyShape) {
      if (next === shape) return;
      const now = performance.now();
      // A change of shape in mid move carries on from the step that shows.
      const from = shown(now);
      shape = next;
      cells = skyShapeCells(shape);
      blinking = twinklers(cells);
      steps = animate ? [from, ...morphSteps(from, cells)] : [];
      morphStartedAt = now;
      morphMs = animate
        ? Math.min(LONGEST_MORPH_MS, Math.max(SHORTEST_MORPH_MS, steps.length * MORPH_STEP_MS))
        : 0;
      run();
    },
    setLit(next: boolean) {
      if (next === lit) return;
      lit = next;
      litChangedAt = animate ? performance.now() : -Infinity;
      run();
    },
    dispose() {
      stopObserving();
      if (twinkle !== null) window.clearInterval(twinkle);
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}
