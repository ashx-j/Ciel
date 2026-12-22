import { describe, expect, it } from "vite-plus/test";

import { typingRate, typingStart } from "./typedReveal";

describe("typingRate", () => {
  it("types short text at the base speed", () => {
    expect(typingRate(60)).toBe(250);
  });

  it("speeds up so long text finishes in 0.6 seconds", () => {
    expect(typingRate(600) * 0.6).toBeCloseTo(600);
  });
});

describe("typingStart", () => {
  it("starts over for new text", () => {
    expect(typingStart({ text: "Reading the row", shown: 15 }, "Checking the tests")).toBe(0);
    expect(typingStart(undefined, "Checking the tests")).toBe(0);
  });

  it("continues when the text grew", () => {
    expect(typingStart({ text: "Reading", shown: 4 }, "Reading the row")).toBe(4);
  });

  it("is done for text typed before", () => {
    expect(typingStart({ text: "Reading", shown: 7 }, "Reading")).toBe(7);
  });

  it("keeps what still matches when closing markdown changes earlier text", () => {
    expect(
      typingStart({ text: "Let me look at _the", shown: 19 }, "Let me look at the file first"),
    ).toBe(15);
  });
});
