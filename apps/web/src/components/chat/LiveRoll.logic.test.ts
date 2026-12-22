import { describe, expect, it } from "vite-plus/test";

import { initialRoll, rollTo, settleRoll } from "./LiveRoll.logic";

const steps = (state: ReturnType<typeof initialRoll<string>>) =>
  state.faces.map((face) => `${face.key}@${face.step}`);

describe("rollTo", () => {
  it("turns forward to the next side and keeps what the old face showed", () => {
    const state = rollTo(initialRoll<string>("read"), "edit", "Reading a.ts", 1);
    expect(steps(state)).toEqual(["read@0", "edit@1"]);
    expect(state.faces[0]?.node).toBe("Reading a.ts");
    expect(state.faces[1]?.node).toBeNull();
  });

  it("turns backward from a settled slab", () => {
    const settled = settleRoll(rollTo(initialRoll<string>("read"), "run", "", 1));
    expect(steps(rollTo(settled, "failed", "", -1))).toEqual(["run@1", "failed@0"]);
  });

  it("keeps turning backward past a side that still holds a face in view", () => {
    const turning = rollTo(initialRoll<string>("read"), "run", "", 1);
    expect(steps(rollTo(turning, "failed", "", -1))).toEqual(["read@0", "run@1", "failed@-1"]);
  });

  it("drops the oldest face when a burst fills every side", () => {
    let state = initialRoll<string>("0");
    for (const key of ["1", "2", "3", "4"]) state = rollTo(state, key, "", 1);
    expect(steps(state)).toEqual(["1@1", "2@2", "3@3", "4@4"]);
  });
});

describe("settleRoll", () => {
  it("keeps only the current face", () => {
    const state = settleRoll(rollTo(initialRoll<string>("read"), "edit", "", 1));
    expect(steps(state)).toEqual(["edit@1"]);
  });
});
