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
const PREVIEW_LONG_SIDE_PX = 1600;

/** How the chat draws its background: the veil's strength in percent and the image's blur. */
const ChatBackgroundLook = Schema.Struct({ dim: Schema.Number, blurPx: Schema.Number });

const SavedChatBackground = Schema.Struct({
  /** A data URL of the image, scaled down. */
  preview: Schema.String,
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

/** Keeps a mode's preview for the next launch, or forgets it. A preview over the quota is forgotten. */
export function rememberChatBackground(
  slot: "dark" | "light",
  saved: SavedChatBackground | null,
): void {
  try {
    if (saved) return setLocalStorageItem(previewStorageKey(slot), saved, SavedChatBackground);
  } catch {
    // Forget it below, so the splash never draws an older image.
  }
  try {
    removeLocalStorageItem(previewStorageKey(slot));
  } catch {
    // Storage is unavailable, so there is nothing to forget.
  }
}

/** A data URL of the picture at most 1600 px a side. WebP keeps a PNG's transparency. */
export async function chatBackgroundPreview(bitmap: ImageBitmap): Promise<string | null> {
  try {
    const scale = Math.min(1, PREVIEW_LONG_SIDE_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(
      Math.round(bitmap.width * scale),
      Math.round(bitmap.height * scale),
    );
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () =>
        typeof reader.result === "string" ? resolve(reader.result) : reject(reader.error),
      );
      reader.addEventListener("error", () => reject(reader.error));
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}
