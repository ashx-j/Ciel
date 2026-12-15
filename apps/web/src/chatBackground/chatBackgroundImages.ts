import type { EnvironmentIdentificationMode } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type ChatBackgroundSlot = "dark" | "light";

/** The point of the image, in percent of its width and height, that stays in view when it is cropped. */
export interface ChatBackgroundPosition {
  readonly x: number;
  readonly y: number;
}

export interface ChatBackgroundImage {
  readonly url: string;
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
const NO_IMAGES: ChatBackgroundImages = { dark: null, light: null };
export const CENTERED_CHAT_BACKGROUND: ChatBackgroundPosition = { x: 50, y: 50 };

const positionKey = (slot: ChatBackgroundSlot) => `${slot}-position`;
const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

export function backgroundPositionCss(position: ChatBackgroundPosition): string {
  return `${position.x}% ${position.y}%`;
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

let images = NO_IMAGES;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

interface DecodedFile {
  readonly file: File;
  readonly width: number;
  readonly height: number;
}

function replaceImage(
  slot: ChatBackgroundSlot,
  decoded: DecodedFile | null,
  position: ChatBackgroundPosition = CENTERED_CHAT_BACKGROUND,
) {
  const previous = images[slot];
  if (previous) URL.revokeObjectURL(previous.url);
  images = {
    ...images,
    [slot]: decoded
      ? {
          url: URL.createObjectURL(decoded.file),
          name: decoded.file.name,
          position,
          width: decoded.width,
          height: decoded.height,
        }
      : null,
  };
  notify();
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

function loadChatBackgroundImages(): Promise<void> {
  loading ??= withStore("readonly", (store) =>
    Promise.all(
      SLOTS.map(async (slot) => ({
        file: await settled<File | undefined>(store.get(slot)),
        position: await settled<ChatBackgroundPosition | undefined>(store.get(positionKey(slot))),
      })),
    ),
  ).then(
    async (saved) => {
      const decoded = await Promise.all(saved.map(({ file }) => (file ? decode(file) : null)));
      for (const [index, slot] of SLOTS.entries()) {
        const image = decoded[index];
        // A save that finished while this read ran is newer than what was read.
        if (image && images[slot] === null) replaceImage(slot, image, saved[index]!.position);
      }
    },
    (error: unknown) => console.error("Could not read the saved chat backgrounds.", error),
  );
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void loadChatBackgroundImages();
  return () => listeners.delete(listener);
}

async function decode(file: File): Promise<DecodedFile | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { file, width, height };
  } catch {
    return null;
  }
}

/** Saves a mode's image. Resolves with what is wrong with the file when it was not saved. */
export async function saveChatBackgroundImage(
  slot: ChatBackgroundSlot,
  file: File,
): Promise<ChatBackgroundFileProblem | null> {
  const problem = chatBackgroundFileProblem(file);
  if (problem) return problem;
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
  replaceImage(slot, decoded);
  return null;
}

export async function removeChatBackgroundImage(slot: ChatBackgroundSlot): Promise<void> {
  await loadChatBackgroundImages();
  replaceImage(slot, null);
  try {
    await withStore("readwrite", (store) =>
      Promise.all([settled(store.delete(slot)), settled(store.delete(positionKey(slot)))]),
    );
  } catch (error) {
    console.error("Could not remove the saved chat background.", error);
  }
}

/** Moves a mode's image on screen. `persist` also saves the position, which a drag does once it ends. */
export async function moveChatBackgroundImage(
  slot: ChatBackgroundSlot,
  position: ChatBackgroundPosition,
  { persist }: { readonly persist: boolean },
): Promise<void> {
  const image = images[slot];
  if (!image) return;
  images = { ...images, [slot]: { ...image, position } };
  notify();
  if (!persist) return;
  try {
    await withStore("readwrite", (store) => settled(store.put(position, positionKey(slot))));
  } catch (error) {
    console.error("Could not save the chat background's position.", error);
  }
}

const getImages = () => images;
const getServerImages = () => NO_IMAGES;

/** Each mode's own image, read from this browser's IndexedDB on first use. */
export function useChatBackgroundImages(): ChatBackgroundImages {
  return useSyncExternalStore(subscribe, getImages, getServerImages);
}
