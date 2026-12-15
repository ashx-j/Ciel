import { expect, it } from "vite-plus/test";

import { morphSteps } from "./welcomeSkyMorph";
import { SKY_GRID, SKY_SQUARES, type SkyShape, skyShapeCells } from "./welcomeSkyShapes";

const SHAPES: ReadonlyArray<SkyShape> = [
  "sun",
  "laptop",
  "desktop",
  "server",
  "cloud",
  "folder",
  "key",
];
const key = (cell: { readonly x: number; readonly y: number }) => `${cell.x}:${cell.y}`;

it.each(SHAPES)("the %s fits the grid and the sun's squares", (shape) => {
  const cells = skyShapeCells(shape);
  expect(new Set(cells.map(key)).size).toBe(cells.length);
  expect(cells.every((cell) => cell.x >= 0 && cell.x < SKY_GRID)).toBe(true);
  expect(cells.every((cell) => cell.y >= 0 && cell.y < SKY_GRID)).toBe(true);
  expect(cells.length).toBeLessThanOrEqual(SKY_SQUARES);
  // Enough squares for the shape to read, even when the silhouette is small.
  expect(cells.length).toBeGreaterThan(SKY_SQUARES * 0.6);
});

it("thins a shape out toward the bottom left, as the logo does its sun", () => {
  const cells = skyShapeCells("server");
  const lit = (inHalf: (cell: { readonly x: number; readonly y: number }) => boolean) =>
    cells.filter(inHalf).length;
  expect(lit((cell) => cell.x > cell.y)).toBeGreaterThan(lit((cell) => cell.x < cell.y) * 1.3);
});

it.each([
  ["sun", "laptop"],
  ["server", "cloud"],
  ["key", "folder"],
  ["folder", "sun"],
] as const)(
  "moves the %s into the %s one cell at a time, with one square to a cell",
  (from, to) => {
    const steps = morphSteps(skyShapeCells(from), skyShapeCells(to));

    for (const step of steps) expect(new Set(step.map(key)).size).toBe(step.length);
    expect(new Set(steps.at(-1)?.map(key))).toEqual(new Set(skyShapeCells(to).map(key)));
    // The squares reach the shape by moving, so the last step has nothing left to jump.
    expect(new Set(steps.at(-2)?.map(key))).toEqual(new Set(skyShapeCells(to).map(key)));
  },
);

it("has nothing to move when the shape does not change", () => {
  const sun = skyShapeCells("sun");
  expect(morphSteps(sun, sun)).toEqual([sun]);
});
