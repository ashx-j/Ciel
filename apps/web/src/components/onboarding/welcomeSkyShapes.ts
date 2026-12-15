import sunSvg from "../../../../../assets/logo/ciel-sun.svg?raw";

/** One lit square of a shape, on the shared grid of `SKY_GRID` by `SKY_GRID` squares. */
export interface SkyCell {
  readonly x: number;
  readonly y: number;
}

export type SkyShape = "sun" | "laptop" | "desktop" | "server" | "cloud" | "folder" | "key";

// One run of squares per path segment in the logo's sun, which the SVG draws on a 64 by 64 grid.
const SUN_RUNS = [...sunSvg.matchAll(/M(\d+) (\d+)h(\d+)v1/g)].map(([, x, y, width]) => ({
  x: Number(x),
  y: Number(y),
  width: Number(width),
}));
const SUN_LEFT = Math.min(...SUN_RUNS.map((run) => run.x));
const SUN_TOP = Math.min(...SUN_RUNS.map((run) => run.y));

const SUN_CELLS: ReadonlyArray<SkyCell> = SUN_RUNS.flatMap((run) =>
  Array.from({ length: run.width }, (_, offset) => ({
    x: run.x - SUN_LEFT + offset,
    y: run.y - SUN_TOP,
  })),
);

/** The side of the square grid every shape is drawn on. The sun fills it. */
export const SKY_GRID = Math.max(
  ...SUN_CELLS.map((cell) => cell.x + 1),
  ...SUN_CELLS.map((cell) => cell.y + 1),
);

/** Every shape lights at most this many squares, so the sun's squares can form any of them. */
export const SKY_SQUARES = SUN_CELLS.length;

type Inside = (x: number, y: number) => boolean;

const rect =
  (left: number, top: number, right: number, bottom: number, radius = 0): Inside =>
  (x, y) => {
    if (x < left || x > right || y < top || y > bottom) return false;
    // Outside a corner's quarter circle, the point is cut off the rounded rectangle.
    const cornerX = x < left + radius ? left + radius : x > right - radius ? right - radius : x;
    const cornerY = y < top + radius ? top + radius : y > bottom - radius ? bottom - radius : y;
    return (x - cornerX) ** 2 + (y - cornerY) ** 2 <= radius ** 2;
  };

const circle =
  (centerX: number, centerY: number, radius: number): Inside =>
  (x, y) =>
    (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;

// A straight bar of the given width between 2 points, with flat ends.
const bar = (fromX: number, fromY: number, toX: number, toY: number, width: number): Inside => {
  const length = Math.hypot(toX - fromX, toY - fromY);
  const alongX = (toX - fromX) / length;
  const alongY = (toY - fromY) / length;
  return (x, y) => {
    const along = (x - fromX) * alongX + (y - fromY) * alongY;
    const across = (x - fromX) * -alongY + (y - fromY) * alongX;
    return along >= 0 && along <= length && Math.abs(across) <= width / 2;
  };
};

const any =
  (...parts: ReadonlyArray<Inside>): Inside =>
  (x, y) =>
    parts.some((part) => part(x, y));

const without =
  (shape: Inside, ...holes: ReadonlyArray<Inside>): Inside =>
  (x, y) =>
    shape(x, y) && !holes.some((hole) => hole(x, y));

// Solid silhouettes, in grid squares. The dither below breaks up their lower left like the sun's.
const SILHOUETTES: Record<Exclude<SkyShape, "sun">, Inside> = {
  laptop: any(rect(7, 7, 39, 31, 2.5), rect(1, 33, 45, 39, 2.5)),
  desktop: any(rect(5, 5, 41, 29, 2.5), rect(20, 29, 26, 35), rect(11, 35, 35, 40, 1.5)),
  server: without(
    any(rect(4, 4, 42, 15, 2), rect(4, 17, 42, 28, 2), rect(4, 30, 42, 41, 2)),
    circle(35.5, 9.5, 1.6),
    circle(35.5, 22.5, 1.6),
    circle(35.5, 35.5, 1.6),
  ),
  cloud: any(
    rect(4, 25, 41, 37, 6),
    circle(13, 25, 8),
    circle(23.5, 18, 11),
    circle(32, 23.5, 7.5),
  ),
  // A tab with a slanted side on the back of the folder, and a gap where its front begins.
  folder: any(
    rect(6, 7, 17, 13, 2),
    (x, y) => y >= 7 && y <= 13 && x >= 15 && x <= 17 + (y - 7) * 0.85,
    rect(6, 11, 40, 15.6, 2),
    rect(6, 17.4, 40, 37, 2.5),
  ),
  key: any(
    without(circle(30, 14, 13), circle(32.5, 11.5, 5)),
    bar(23, 21, 4, 40, 8),
    bar(13, 31, 18.5, 36.5, 5.5),
    bar(6.5, 37.5, 12, 43, 5.5),
  ),
};

const SMALLEST_FADE = 0.22;

// A number from 0 to 1 for a square, the same every time and with no pattern across squares.
function scatter(x: number, y: number, seed: number): number {
  let hash =
    Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(seed, 2246822519);
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  hash = Math.imul(hash ^ (hash >>> 16), 2654435769);
  return ((hash ^ (hash >>> 15)) >>> 0) / 2 ** 32;
}

/**
 * Lights the squares of a silhouette the way the logo lights its sun: solid at the top right,
 * thinning out toward the bottom left, with the gaps scattered and not in rows. `fade` moves where
 * the thinning starts, and the highest one that stays within `SKY_SQUARES` is used.
 */
function scatteredCells(inside: Inside, seed: number): ReadonlyArray<SkyCell> {
  const cellsAt = (fade: number) => {
    const cells: SkyCell[] = [];
    for (let y = 0; y < SKY_GRID; y += 1) {
      for (let x = 0; x < SKY_GRID; x += 1) {
        if (!inside(x + 0.5, y + 0.5)) continue;
        // 1 at the grid's top right corner, 0 at its bottom left.
        const towardLight = (x + (SKY_GRID - 1 - y)) / (2 * (SKY_GRID - 1));
        const density = Math.min(1, Math.max(0.2, (towardLight - fade) * 2.6 + 0.5));
        if (density > scatter(x, y, seed)) cells.push({ x, y });
      }
    }
    return cells;
  };
  let low = -1;
  let high = 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (cellsAt(middle).length > SKY_SQUARES) low = middle;
    else high = middle;
  }
  // A small silhouette would fit while solid, so it still thins out at least this far.
  return cellsAt(Math.max(high, SMALLEST_FADE));
}

const cellsByShape = new Map<SkyShape, ReadonlyArray<SkyCell>>([["sun", SUN_CELLS]]);

export function skyShapeCells(shape: SkyShape): ReadonlyArray<SkyCell> {
  let cells = cellsByShape.get(shape);
  if (cells === undefined) {
    // Each shape scatters its own way, so no 2 icons share a pattern of gaps.
    cells =
      shape === "sun"
        ? SUN_CELLS
        : scatteredCells(SILHOUETTES[shape], shape.length * 31 + shape.charCodeAt(0));
    cellsByShape.set(shape, cells);
  }
  return cells;
}
