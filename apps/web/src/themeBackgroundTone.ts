export type ThemeBackgroundTone = "bright" | "dark";

const SAMPLE_WIDTH = 96;
// White text holds up on mid-tones better than the contrast formula says, so dark text only takes over on a bright photo.
const BRIGHT_ABOVE = 0.42;

const linear = (channel: number) =>
  channel <= 10 ? channel / 3294.6 : ((channel / 255 + 0.055) / 1.055) ** 2.4;

/** Median relative luminance (0 to 1) of RGBA pixels. */
export function medianLuminance(pixels: Uint8ClampedArray): number {
  const values: number[] = [];
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    values.push(
      0.2126 * linear(pixels[index]!) +
        0.7152 * linear(pixels[index + 1]!) +
        0.0722 * linear(pixels[index + 2]!),
    );
  }
  values.sort((a, b) => a - b);
  return values[values.length >> 1] ?? 0;
}

export function toneFromLuminance(luminance: number): ThemeBackgroundTone {
  return luminance > BRIGHT_ABOVE ? "bright" : "dark";
}

/**
 * Measures the middle half of the image's width and 60% of its height, where the chat column sits
 * when the image covers the conversation area. Resolves `undefined` when the browser cannot decode it.
 */
export async function measureBackgroundTone(image: Blob): Promise<ThemeBackgroundTone | undefined> {
  try {
    const bitmap = await createImageBitmap(image, {
      resizeWidth: SAMPLE_WIDTH,
      resizeQuality: "medium",
    });
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context !== null) context.drawImage(bitmap, 0, 0);
    bitmap.close();
    if (context === null) return undefined;
    const left = Math.floor(width / 4);
    const top = Math.floor(height / 5);
    const { data } = context.getImageData(
      left,
      top,
      Math.max(1, width - left * 2),
      Math.max(1, height - top * 2),
    );
    return toneFromLuminance(medianLuminance(data));
  } catch {
    return undefined;
  }
}
