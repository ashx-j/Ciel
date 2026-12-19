import { describe, expect, it } from "vite-plus/test";

import { medianLuminance, toneFromLuminance } from "./themeBackgroundTone";

const pixels = (...rgb: ReadonlyArray<readonly [number, number, number]>) =>
  new Uint8ClampedArray(rgb.flatMap(([r, g, b]) => [r, g, b, 255]));

describe("theme background tone", () => {
  it("takes the median pixel, so a few highlights do not flip the tone", () => {
    const night = pixels([20, 20, 30], [30, 30, 40], [255, 255, 255]);
    expect(toneFromLuminance(medianLuminance(night))).toBe("dark");
  });

  it("keeps white text over mid-tones and switches to dark text over bright images", () => {
    expect(toneFromLuminance(medianLuminance(pixels([150, 150, 150])))).toBe("dark");
    expect(toneFromLuminance(medianLuminance(pixels([230, 230, 230])))).toBe("bright");
  });
});
