import { useSyncExternalStore } from "react";

export type ChatBackgroundSlot = "dark" | "light";

export interface ChatBackgroundImage {
  readonly url: string;
  readonly name: string;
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

let images = NO_IMAGES;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function replaceImage(slot: ChatBackgroundSlot, file: File | null) {
  const previous = images[slot];
  if (previous) URL.revokeObjectURL(previous.url);
  images = {
    ...images,
    [slot]: file ? { url: URL.createObjectURL(file), name: file.name } : null,
  };
  for (const listener of listeners) listener();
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
    return await run(database.transaction(STORE_NAME, mode).objectStore(STORE_NAME));
  } finally {
    database.close();
  }
}

function loadChatBackgroundImages(): Promise<void> {
  loading ??= withStore("readonly", (store) =>
    Promise.all(SLOTS.map((slot) => settled<File | undefined>(store.get(slot)))),
  ).then(
    (files) => {
      for (const [index, slot] of SLOTS.entries()) {
        const file = files[index];
        // A save that finished while this read ran is newer than what was read.
        if (file && images[slot] === null) replaceImage(slot, file);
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

async function decodes(file: File): Promise<boolean> {
  try {
    (await createImageBitmap(file)).close();
    return true;
  } catch {
    return false;
  }
}

/** Saves a mode's image. Resolves with what is wrong with the file when it was not saved. */
export async function saveChatBackgroundImage(
  slot: ChatBackgroundSlot,
  file: File,
): Promise<ChatBackgroundFileProblem | null> {
  const problem = chatBackgroundFileProblem(file);
  if (problem) return problem;
  if (!(await decodes(file))) return "unreadable";
  try {
    await withStore("readwrite", (store) => settled(store.put(file, slot)));
  } catch (error) {
    console.error("Could not save the chat background.", error);
    return "storage";
  }
  replaceImage(slot, file);
  return null;
}

export async function removeChatBackgroundImage(slot: ChatBackgroundSlot): Promise<void> {
  await loadChatBackgroundImages();
  replaceImage(slot, null);
  try {
    await withStore("readwrite", (store) => settled(store.delete(slot)));
  } catch (error) {
    console.error("Could not remove the saved chat background.", error);
  }
}

const getImages = () => images;
const getServerImages = () => NO_IMAGES;

/** Each mode's own image, read from this browser's IndexedDB on first use. */
export function useChatBackgroundImages(): ChatBackgroundImages {
  return useSyncExternalStore(subscribe, getImages, getServerImages);
}
