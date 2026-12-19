import { describe, expect, it } from "vite-plus/test";

import { rollsFrom } from "./tickRollingText";

describe("rollsFrom", () => {
  it("rolls a digit change and a new leading digit", () => {
    expect(rollsFrom("8s", "9s")).toBe(true);
    expect(rollsFrom("9s", "10s")).toBe(true);
    expect(rollsFrom("1m 10s", "1m 11s")).toBe(true);
  });

  it("does not roll when the text changes shape", () => {
    expect(rollsFrom("59s", "1m 0s")).toBe(false);
    expect(rollsFrom("1m 9s", "1m 10s")).toBe(false);
    expect(rollsFrom("10s", "9s")).toBe(false);
    expect(rollsFrom("1m 59s", "2m 0s")).toBe(false);
    expect(rollsFrom("5s", "5 s")).toBe(false);
  });
});
