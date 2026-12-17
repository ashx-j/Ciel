import type { EnvironmentIdentificationMode } from "@t3tools/contracts";

import {
  chatBackgroundPreview,
  rememberChatBackground,
  rememberedChatBackground,
} from "./chatBackgroundBoot";

export type ChatBackgroundSlot = "dark" | "light";

/** The point of the image, in percent of its width and height, that stays in view when it is cropped. */
export interface ChatBackgroundPosition {
  readonly x: number;
  readonly y: number;
}

export interface ChatBackgroundImage {
  /** The picked file, or the preview until the file is read from IndexedDB. */
  readonly url: string;
  /** A small copy that draws at once, before the file is read and decoded. Null when none was kept. */
  readonly preview: string | null;
  /** False when the image has see-through pixels, or when that is not known yet. */
  readonly opaque: boolean;
  /** The file's size in bytes and its modification time, which tell it from a replacement. */
  readonly fileSize: number;
  readonly fileModifiedAt: number;
  readonly name: string;
  readonly position: ChatBackgroundPosition;
  /** The image's own size in pixels, which says how much of it a window crops. */
  readonly width: number;
  readonly height: number;
}

export type ChatBackgroundImages = Readonly<Record<ChatBackgroundSlot, ChatBackgroundImage | null>>;

export type ChatBackgroundFileProblem = "type" | "size" | "unreadable" | "storage";

export const CHAT_BACKGROUND_FILE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;
export const MAX_CHAT_BACKGROUND_FILE_BYTES = 32 * 1024 * 1024;

const DATABASE_NAME = "ciel-chat-backgrounds";
const STORE_NAME = "images";
const SLOTS = ["dark", "light"] as const satisfies ReadonlyArray<ChatBackgroundSlot>;
export const CENTERED_CHAT_BACKGROUND: ChatBackgroundPosition = { x: 50, y: 50 };

const positionKey = (slot: ChatBackgroundSlot) => `${slot}-position`;
const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

export function backgroundPositionCss(position: ChatBackgroundPosition): string {
  return `${position.x}% ${position.y}%`;
}

/**
 * The image over its preview, which shows until the browser has the image decoded. A see-through
 * image is drawn alone, since its preview would show through it.
 */
export function backgroundImageCss(
  image: Pick<ChatBackgroundImage, "url" | "preview" | "opaque">,
): string {
  const layers =
    image.opaque && image.preview && image.preview !== image.url
      ? [image.url, image.preview]
      : [image.url];
  return layers.map((url) => `url("${url}")`).join(", ");
}

/**
 * Where a cover-fitted image ends up after a drag of `drag` pixels. `overflow` is how many pixels
 * of the image are cropped off on each axis; an axis with nothing cropped cannot move.
 */
export function draggedChatBackgroundPosition(
  start: ChatBackgroundPosition,
  drag: { readonly x: number; readonly y: number },
  overflow: { readonly x: number; readonly y: number },
): ChatBackgroundPosition {
  const along = (from: number, moved: number, cropped: number) =>
    cropped > 0 ? clampPercent(from - (moved / cropped) * 100) : from;
  return { x: along(start.x, drag.x, overflow.x), y: along(start.y, drag.y, overflow.y) };
}

export function chatBackgroundFileProblem(file: {
  readonly type: string;
  readonly size: number;
}): Extract<ChatBackgroundFileProblem, "type" | "size"> | null {
  if (!CHAT_BACKGROUND_FILE_TYPES.some((type) => type === file.type)) return "type";
  return file.size > MAX_CHAT_BACKGROUND_FILE_BYTES ? "size" : null;
}

/** The image a mode shows. A mode without its own image shows the other mode's. */
export function shownChatBackground<Image>(
  images: Readonly<Record<ChatBackgroundSlot, Image | null>>,
  appearance: ChatBackgroundSlot,
): Image | null {
  return images[appearance] ?? images[appearance === "dark" ? "light" : "dark"];
}

/** What the top of the sidebar shows. A background behind the whole sidebar replaces either art. */
export function shownSidebarCorner(input: {
  readonly mode: EnvironmentIdentificationMode;
  readonly backgroundShown: boolean;
  readonly behindSidebar: boolean;
}): EnvironmentIdentificationMode {
  if (!input.backgroundShown) return input.mode === "background" ? "none" : input.mode;
  return input.behindSidebar ? "none" : input.mode;
}

// A transparent pixel, drawn for a mode whose preview did not fit in storage, so the other mode's
// image does not stand in for it until its file is read.
const NOTHING = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

function rememberedImage(slot: ChatBackgroundSlot): ChatBackgroundImage | null {
  const saved = rememberedChatBackground(slot);
  return saved && { ...saved, url: saved.preview ?? NOTHING };
}

// Each mode starts as the preview kept from the last session, so the first render has an image.
let images: ChatBackgroundImages = {
  dark: rememberedImage("dark"),
  light: rememberedImage("light"),
};
let loading: Promise<void> | null = null;
// Modes whose image was moved, which matters until the first read from IndexedDB has finished.
const moved = new Set<ChatBackgroundSlot>();
const listeners = new Set<() => void>();

function replaceImage(slot: ChatBackgroundSlot, image: ChatBackgroundImage | null) {
  const previous = images[slot];
  if (previous && previous.url !== image?.url) URL.revokeObjectURL(previous.url);
  images = { ...images, [slot]: image };
  for (const listener of listeners) listener();
}

/** Keeps the mode's preview and position for the next launch's splash. */
function rememberImage(slot: ChatBackgroundSlot) {
  const image = images[slot];
  rememberChatBackground(
    slot,
    image && {
      preview: image.preview,
      opaque: image.opaque,
      fileSize: image.fileSize,
      fileModifiedAt: image.fileModifiedAt,
      name: image.name,
      width: image.width,
      height: image.height,
      position: image.position,
    },
  );
}

// Saves and removals run one at a time, so memory and storage change in the same order.
let lastChange: Promise<unknown> = Promise.resolve();

function inOrder<Value>(change: () => Promise<Value>): Promise<Value> {
  const done = lastChange.then(change);
  lastChange = done.catch(() => undefined);
  return done;
}

function settled<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

async function withStore<Value>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<Value>,
): Promise<Value> {
  const open = indexedDB.open(DATABASE_NAME, 1);
  open.addEventListener("upgradeneeded", () => open.result.createObjectStore(STORE_NAME));
  const database = await settled(open);
  try {
    const transaction = database.transaction(STORE_NAME, mode);
    // A write can fail after its request succeeds, such as a full disk, so wait for the commit.
    const committed = new Promise<void>((resolve, reject) => {
      transaction.addEventListener("complete", () => resolve());
      transaction.addEventListener("abort", () => reject(transaction.error));
    });
    const [value] = await Promise.all([run(transaction.objectStore(STORE_NAME)), committed]);
    return value;
  } finally {
    database.close();
  }
}

/**
 * Gives a saved file an address the page can draw, and reads its size from the file's header.
 * Nothing is decoded here: the browser decodes the image once, when it draws it.
 */
async function openSavedFile(file: File) {
  const url = URL.createObjectURL(file);
  const element = new Image();
  try {
    await new Promise((resolve, reject) => {
      element.addEventListener("load", resolve);
      element.addEventListener("error", reject);
      element.src = url;
    });
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
  return {
    url,
    name: file.name,
    width: element.naturalWidth,
    height: element.naturalHeight,
    fileSize: file.size,
    fileModifiedAt: file.lastModified,
  };
}

/**
 * Whether the file has more than one frame. Only the first frame's pixels are checked for
 * transparency, so a later one could show the preview through it. A browser without ImageDecoder
 * counts every type but JPEG.
 */
async function isAnimated(file: File): Promise<boolean> {
  if (typeof ImageDecoder === "undefined") return file.type !== "image/jpeg";
  let decoder: ImageDecoder | null = null;
  try {
    decoder = new ImageDecoder({ data: file.stream(), type: file.type });
    await decoder.tracks.ready;
    return decoder.tracks.selectedTrack?.animated ?? false;
  } catch {
    return file.type !== "image/jpeg";
  } finally {
    decoder?.close();
  }
}

/** Decodes a file whole, which finds a damaged one, and makes its preview. */
async function decode(file: File) {
  try {
    const [bitmap, animated] = await Promise.all([createImageBitmap(file), isAnimated(file)]);
    const { width, height } = bitmap;
    const { preview, opaque } = await chatBackgroundPreview(bitmap);
    bitmap.close();
    return { width, height, preview, opaque: opaque && !animated };
  } catch {
    return null;
  }
}

const isOfFile = (
  file: File | undefined,
  image: Pick<ChatBackgroundImage, "fileSize" | "fileModifiedAt">,
) => file?.size === image.fileSize && file.lastModified === image.fileModifiedAt;

/** Shows what another window saved for the mode, with its preview when that is of the same file. */
async function showSaved(
  slot: ChatBackgroundSlot,
  shownUrl: string | undefined,
  file: File | undefined,
  position: ChatBackgroundPosition | undefined,
) {
  const opened = file ? await openSavedFile(file) : null;
  if (images[slot]?.url !== shownUrl) {
    if (opened) URL.revokeObjectURL(opened.url);
    return;
  }
  const kept = rememberedChatBackground(slot);
  const preview = kept && isOfFile(file, kept) ? kept : null;
  replaceImage(
    slot,
    opened && {
      ...opened,
      preview: preview?.preview ?? null,
      opaque: preview?.opaque ?? false,
      position: position ?? CENTERED_CHAT_BACKGROUND,
    },
  );
}

/**
 * Keeps the mode's preview and position for the next launch, and runs `write` in the same
 * transaction, while the mode's image is of its saved file. When another window has replaced or
 * removed that file, this writes nothing and shows what the other window saved.
 */
async function rememberIfSaved(
  slot: ChatBackgroundSlot,
  write?: (store: IDBObjectStore, image: ChatBackgroundImage) => Promise<unknown>,
): Promise<void> {
  try {
    const stale = await withStore(write ? "readwrite" : "readonly", async (store) => {
      const [file, position] = await Promise.all([
        settled<File | undefined>(store.get(slot)),
        settled<ChatBackgroundPosition | undefined>(store.get(positionKey(slot))),
      ]);
      const image = images[slot];
      if (image ? !isOfFile(file, image) : file) return { url: image?.url, file, position };
      // IndexedDB runs one transaction on the store at a time, across windows too, and a window
      // that saves or removes a file writes localStorage after its transaction. Writing inside
      // this one keeps a stale preview from landing after theirs.
      rememberImage(slot);
      if (image && write) await write(store, image);
      return null;
    });
    if (stale) await showSaved(slot, stale.url, stale.file, stale.position);
  } catch (error) {
    console.error("Could not save the chat background.", error);
  }
}

/** Makes the preview of a file that has none, or whose preview is of an earlier file. */
async function addPreview(slot: ChatBackgroundSlot, file: File) {
  const url = images[slot]?.url;
  const decoded = await decode(file);
  const image = images[slot];
  if (!decoded || !image || image.url !== url) return;
  replaceImage(slot, { ...image, preview: decoded.preview, opaque: decoded.opaque });
  await rememberIfSaved(slot);
}

function loadChatBackgroundImages(): Promise<void> {
  loading ??= withStore("readonly", (store) =>
    Promise.all(
      SLOTS.map(async (slot) => ({
        slot,
        file: await settled<File | undefined>(store.get(slot)),
        position: await settled<ChatBackgroundPosition | undefined>(store.get(positionKey(slot))),
      })),
    ),
  ).then(
    async (saved) => {
      const opened = await Promise.all(
        saved.map(async (entry) => ({
          ...entry,
          opened: entry.file ? await openSavedFile(entry.file) : null,
        })),
      );
      for (const { slot, file, position, opened: image } of opened) {
        const shown = images[slot];
        if (shown?.url.startsWith("blob:")) {
          // A save that finished while this read ran is newer than what was read.
          if (image) URL.revokeObjectURL(image.url);
        } else if (image && file) {
          // A file other than the one last session previewed was saved in another window.
          const kept = shown && isOfFile(file, shown) ? shown : null;
          // A move made while this read ran is newer than the position it returned.
          const current =
            kept && moved.has(slot) ? kept.position : (position ?? CENTERED_CHAT_BACKGROUND);
          replaceImage(slot, {
            ...image,
            preview: kept?.preview ?? null,
            opaque: kept?.opaque ?? false,
            position: current,
          });
          if (!kept?.preview) void addPreview(slot, file);
          else if (backgroundPositionCss(kept.position) !== backgroundPositionCss(current)) {
            void rememberIfSaved(slot);
          }
        } else {
          // No file is left, so whatever the last session kept is stale.
          if (shown) replaceImage(slot, null);
          void rememberIfSaved(slot);
        }
      }
    },
    (error: unknown) => console.error("Could not read the saved chat backgrounds.", error),
  );
  return loading;
}

/** Each mode's own image. The first subscriber starts reading the files from IndexedDB. */
export function subscribeChatBackgroundImages(listener: () => void): () => void {
  listeners.add(listener);
  void loadChatBackgroundImages();
  return () => listeners.delete(listener);
}

export const getChatBackgroundImages = () => images;

/** Saves a mode's image. Resolves with what is wrong with the file when it was not saved. */
export async function saveChatBackgroundImage(
  slot: ChatBackgroundSlot,
  file: File,
): Promise<ChatBackgroundFileProblem | null> {
  const problem = chatBackgroundFileProblem(file);
  if (problem) return problem;
  return inOrder(async () => {
    const decoded = await decode(file);
    if (!decoded) return "unreadable";
    try {
      await withStore("readwrite", (store) =>
        Promise.all([settled(store.put(file, slot)), settled(store.delete(positionKey(slot)))]),
      );
    } catch (error) {
      console.error("Could not save the chat background.", error);
      return "storage";
    }
    replaceImage(slot, {
      ...decoded,
      url: URL.createObjectURL(file),
      name: file.name,
      position: CENTERED_CHAT_BACKGROUND,
      fileSize: file.size,
      fileModifiedAt: file.lastModified,
    });
    rememberImage(slot);
    return null;
  });
}

export function removeChatBackgroundImage(slot: ChatBackgroundSlot): Promise<void> {
  return inOrder(async () => {
    await loadChatBackgroundImages();
    replaceImage(slot, null);
    try {
      await withStore("readwrite", (store) =>
        Promise.all([settled(store.delete(slot)), settled(store.delete(positionKey(slot)))]),
      );
    } catch (error) {
      console.error("Could not remove the saved chat background.", error);
    }
    // After the removal commits, so a window that moves the image meanwhile cannot write it back.
    rememberImage(slot);
  });
}

/**
 * Moves a mode's image on screen. `persist` also saves the position, which a drag does once it
 * ends, unless another window has replaced or removed the image since.
 */
export async function moveChatBackgroundImage(
  slot: ChatBackgroundSlot,
  position: ChatBackgroundPosition,
  { persist }: { readonly persist: boolean },
): Promise<void> {
  const image = images[slot];
  if (!image) return;
  moved.add(slot);
  replaceImage(slot, { ...image, position });
  if (!persist) return;
  await inOrder(() =>
    rememberIfSaved(slot, (store, current) =>
      settled(store.put(current.position, positionKey(slot))),
    ),
  );
}
