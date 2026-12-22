import { describe, expect, it } from "vite-plus/test";

import { measureBackgroundTone } from "./themeBackgroundTone";

async function solidImage(color: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(320, 180);
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: "image/png" });
}

describe("measureBackgroundTone", () => {
  it("reads a black image as dark and a white one as bright", async () => {
    expect(await measureBackgroundTone(await solidImage("#000"))).toBe("dark");
    expect(await measureBackgroundTone(await solidImage("#fff"))).toBe("bright");
  });
});
