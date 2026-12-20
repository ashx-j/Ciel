export interface RollFace<Node> {
  /** Unique per face, so a face that returns to an earlier key is still a new face. */
  readonly id: number;
  readonly key: string;
  /** Quarter turns from the slab's first position. */
  readonly step: number;
  /** What the face showed when it stopped being current. Null for the current face. */
  readonly node: Node | null;
}

/** The faces on the slab, oldest first. The last one is current. */
export interface RollState<Node> {
  readonly step: number;
  readonly nextId: number;
  readonly faces: ReadonlyArray<RollFace<Node>>;
}

const SIDES = 4;
const side = (step: number) => ((step % SIDES) + SIDES) % SIDES;

export function initialRoll<Node>(key: string): RollState<Node> {
  return { step: 0, nextId: 1, faces: [{ id: 0, key, step: 0, node: null }] };
}

/**
 * Turns the slab a quarter to a new face. A side that still holds a face is in view while the
 * slab turns, so when the next side is taken the turn goes one side further the same way, and
 * only turns the other way when that side is taken too.
 */
export function rollTo<Node>(
  state: RollState<Node>,
  key: string,
  outgoing: Node,
  direction: 1 | -1,
): RollState<Node> {
  const taken = new Set(state.faces.map((face) => side(face.step)));
  const wanted = state.step + direction;
  const step =
    [wanted, wanted + direction, state.step - direction].find(
      (candidate) => !taken.has(side(candidate)),
    ) ?? wanted;
  const faces = state.faces
    .map((face, index) => (index === state.faces.length - 1 ? { ...face, node: outgoing } : face))
    .filter((face) => side(face.step) !== side(step))
    .slice(1 - SIDES);
  return {
    step,
    nextId: state.nextId + 1,
    faces: [...faces, { id: state.nextId, key, step, node: null }],
  };
}

/** Drops every face but the current one, once the slab has stopped. */
export function settleRoll<Node>(state: RollState<Node>): RollState<Node> {
  return state.faces.length === 1 ? state : { ...state, faces: state.faces.slice(-1) };
}
