import { SKY_GRID, type SkyCell } from "./welcomeSkyShapes";

// A square sets off up to this many steps after the first one, the lit side first.
const STAGGER_STEPS = 10;
// Squares still on their way after this many steps jump to their cells.
const LONGEST_MORPH_STEPS = 110;

// What a square is doing: going to `target`, or with no target, leaving the grid. It starts at step `from`.
interface Errand {
  readonly target: SkyCell | null;
  readonly from: number;
}

const distance = (a: SkyCell, b: SkyCell) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const at = (cell: SkyCell) => cell.y * SKY_GRID + cell.x;

/** 1 at the grid's top right corner, where the logo's light comes from, 0 at its bottom left. */
const towardLight = (cell: SkyCell) => (cell.x + (SKY_GRID - 1 - cell.y)) / (2 * (SKY_GRID - 1));

// A number from 0 to `below` for a cell, the same every time, so squares come and go in no order.
const spread = (cell: SkyCell, below: number) => ((cell.x * 73 + cell.y * 151) % 97) % below;

/**
 * Gives each of the next shape's cells the nearest square still free, outer cells first, so
 * squares travel a short way. Returns the cell each square goes to, or null for a square the
 * next shape has no room for, and the cells no square was left for.
 */
function pairSquares(squares: ReadonlyArray<SkyCell>, cells: ReadonlyArray<SkyCell>) {
  const center = { x: (SKY_GRID - 1) / 2, y: (SKY_GRID - 1) / 2 };
  const outerFirst = cells.toSorted(
    (a, b) => distance(b, center) - distance(a, center) || a.y - b.y || a.x - b.x,
  );
  const targets = new Array<SkyCell | null>(squares.length).fill(null);
  const free = new Set(squares.keys());
  const unfilled: SkyCell[] = [];
  for (const cell of outerFirst) {
    let nearest = -1;
    let nearestDistance = Infinity;
    for (const index of free) {
      const square = squares[index];
      if (!square) continue;
      const candidate = distance(square, cell);
      if (candidate < nearestDistance) {
        nearest = index;
        nearestDistance = candidate;
      }
    }
    if (nearest === -1) {
      unfilled.push(cell);
      continue;
    }
    free.delete(nearest);
    targets[nearest] = cell;
  }
  return { targets, unfilled };
}

/**
 * The lit cells at each step of a move from one shape into the next. The last step is `to`.
 * A square moves one cell per step and only into a free cell, so no 2 squares ever share one.
 * A square with another in its way hands it its errand, and the one in front carries on.
 */
export function morphSteps(
  from: ReadonlyArray<SkyCell>,
  to: ReadonlyArray<SkyCell>,
): ReadonlyArray<ReadonlyArray<SkyCell>> {
  const { targets, unfilled } = pairSquares(from, to);
  const places: Array<SkyCell | null> = [...from];
  const errands: Errand[] = targets.map((target, index) => ({
    target,
    from:
      target === null
        ? spread(from[index] ?? { x: 0, y: 0 }, STAGGER_STEPS * 2)
        : Math.round((1 - towardLight(target)) * STAGGER_STEPS),
  }));
  const waiting = unfilled.map((cell) => ({
    cell,
    from: STAGGER_STEPS + spread(cell, STAGGER_STEPS * 2),
  }));
  const taken = new Int16Array(SKY_GRID * SKY_GRID).fill(-1);
  for (const [index, place] of places.entries()) if (place) taken[at(place)] = index;

  const steps: Array<ReadonlyArray<SkyCell>> = [];
  for (let step = 0; step < LONGEST_MORPH_STEPS; step += 1) {
    let busy = false;
    for (const [index, place] of places.entries()) {
      const errand = errands[index];
      if (!place || !errand) continue;
      const { target } = errand;
      if (target !== null && target.x === place.x && target.y === place.y) continue;
      busy = true;
      if (errand.from > step) continue;
      if (target === null) {
        taken[at(place)] = -1;
        places[index] = null;
        continue;
      }
      const next = {
        x: place.x + Math.sign(target.x - place.x),
        y: place.y + Math.sign(target.y - place.y),
      };
      const inTheWay = taken[at(next)] ?? -1;
      const theirs = errands[inTheWay];
      if (theirs) {
        errands[index] = theirs;
        errands[inTheWay] = errand;
        continue;
      }
      taken[at(place)] = -1;
      taken[at(next)] = index;
      places[index] = next;
    }
    // A cell no square was left for lights up by itself once nothing is passing over it.
    for (let index = waiting.length - 1; index >= 0; index -= 1) {
      const arriving = waiting[index];
      if (!arriving) continue;
      busy = true;
      if (arriving.from > step || taken[at(arriving.cell)] !== -1) continue;
      taken[at(arriving.cell)] = places.length;
      places.push(arriving.cell);
      errands.push({ target: arriving.cell, from: 0 });
      waiting.splice(index, 1);
    }
    if (!busy) break;
    steps.push(places.filter((place) => place !== null));
  }
  steps.push(to);
  return steps;
}
