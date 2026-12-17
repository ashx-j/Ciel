import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../hooks/useLocalStorage";

// What the splash needs to draw the chat background in its first frame. It lives in localStorage,
// the only storage a page can read before it paints. The script at the end of index.html reads
// the same keys.
const LOOK_STORAGE_KEY = "ciel:chat-background-look";
const previewStorageKey = (slot: "dark" | "light") => `ciel:chat-background-preview:${slot}`;
// The first size whose data URL fits the budget is kept. localStorage holds about 5 million
// characters for everything the app keeps there, composer drafts included.
const PREVIEW_LONG_SIDES_PX = [1600, 1200, 800];
const PREVIEW_MAX_CHARACTERS = 400_000;

/** How the chat draws its background: the veil's strength in percent and the image's blur. */
const ChatBackgroundLook = Schema.Struct({ dim: Schema.Number, blurPx: Schema.Number });

const SavedChatBackground = Schema.Struct({
  /** A data URL of the image, scaled down. Null when none fits in storage. */
  preview: Schema.NullOr(Schema.String),
  /** False when the image has see-through pixels, or when that is not known. */
  opaque: Schema.Boolean,
  /** The file's size in bytes and its modification time, which tell it from a replacement. */
  fileSize: Schema.Number,
  fileModifiedAt: Schema.Number,
  name: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  position: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
});
type SavedChatBackground = typeof SavedChatBackground.Type;

export function rememberChatBackgroundLook(look: typeof ChatBackgroundLook.Type): void {
  try {
    setLocalStorageItem(LOOK_STORAGE_KEY, look, ChatBackgroundLook);
  } catch {
    // Without it the splash stays plain.
  }
}

export function rememberedChatBackground(slot: "dark" | "light"): SavedChatBackground | null {
  try {
    return getLocalStorageItem(previewStorageKey(slot), SavedChatBackground);
  } catch {
    return null;
  }
}

/**
 * Keeps what the splash draws for a mode on the next launch, or forgets it. When storage has no
 * room for the preview, the rest is kept without it, so the splash still knows the mode has an
 * image of its own.
 */
export function rememberChatBackground(
  slot: "dark" | "light",
  saved: SavedChatBackground | null,
): void {
  for (const record of saved ? [saved, { ...saved, preview: null }] : []) {
    try {
      return setLocalStorageItem(previewStorageKey(slot), record, SavedChatBackground);
    } catch {
      // Try the smaller record, then forget the mode below.
    }
  }
  try {
    removeLocalStorageItem(previewStorageKey(slot));
  } catch {
    // Storage is unavailable, so there is nothing to forget.
  }
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      typeof reader.result === "string" ? resolve(reader.result) : reject(reader.error),
    );
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

/**
 * A data URL of the picture, scaled down, and whether the picture is opaque. The preview is null
 * when no size fits the storage budget. WebP keeps a PNG's transparency.
 */
export async function chatBackgroundPreview(
  bitmap: ImageBitmap,
): Promise<{ preview: string | null; opaque: boolean }> {
  let opaque: boolean | null = null;
  try {
    for (const longSide of PREVIEW_LONG_SIDES_PX) {
      const scale = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)),
      );
      const context = canvas.getContext("2d");
      if (!context) break;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      if (opaque === null) {
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        let alpha = 3;
        while (alpha < data.length && data[alpha] === 255) alpha += 4;
        opaque = alpha >= data.length;
      }
      const preview = await dataUrl(
        await canvas.convertToBlob({ type: "image/webp", quality: 0.8 }),
      );
      if (preview.length <= PREVIEW_MAX_CHARACTERS) return { preview, opaque };
    }
  } catch {
    // Without a preview the image shows once the app has read its file.
  }
  return { preview: null, opaque: opaque ?? false };
}
