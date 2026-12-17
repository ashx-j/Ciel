import { expect, it, vi } from "vite-plus/test";

import indexHtml from "../../index.html?raw";
import {
  chatBackgroundPreview,
  rememberChatBackground,
  rememberChatBackgroundLook,
  rememberedChatBackground,
} from "./chatBackgroundBoot";

/** Runs `use` in a transaction on the saved files, in the layout chatBackgroundImages.ts reads. */
async function inSavedFiles<Value>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => Value,
): Promise<Value> {
  const open = indexedDB.open("ciel-chat-backgrounds", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("images");
  await new Promise((resolve, reject) => {
    open.onsuccess = resolve;
    open.onerror = reject;
  });
  const transaction = open.result.transaction("images", mode);
  const value = use(transaction.objectStore("images"));
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = reject;
  });
  open.result.close();
  return value;
}

/** Saves files as an earlier session or another window would. An undefined value removes the key. */
const changeSavedFiles = (entries: ReadonlyArray<readonly [key: string, value: unknown]>) =>
  inSavedFiles("readwrite", (store) => {
    for (const [key, value] of entries) {
      if (value === undefined) store.delete(key);
      else store.put(value, key);
    }
  });

const readSavedFile = async (key: string): Promise<unknown> =>
  (await inSavedFiles("readonly", (store) => store.get(key))).result;

async function pngFile(name: string, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.fillRect(0, 0, width, height);
  return new File([await canvas.convertToBlob({ type: "image/png" })], name, {
    type: "image/png",
  });
}

function runSplashScript() {
  const script = indexHtml.match(
    /<script>(\s*\/\/ Draws the saved chat background[\s\S]*?)<\/script>/,
  );
  if (!script?.[1]) throw new Error("Could not find the splash's chat background script.");
  new Function(script[1])();
}

it("replaces a stale preview, drops one without a file, and hands the splash script what is left", async () => {
  const canvas = new OffscreenCanvas(48, 32);
  canvas.getContext("2d")!.fillRect(0, 0, 48, 32);
  const picture = await canvas.convertToBlob({ type: "image/png" });
  await changeSavedFiles([
    ["dark", new File([picture], "storm.png", { type: "image/png" })],
    ["dark-position", { x: 20, y: 80 }],
  ]);
  // Dark's preview is of a file that another window has since replaced. Light's file is gone.
  const stale = {
    preview: "data:image/webp;base64,AAAA",
    opaque: true,
    fileSize: 1,
    fileModifiedAt: 1,
    width: 10,
    height: 10,
    position: { x: 50, y: 50 },
  };
  rememberChatBackground("dark", { ...stale, name: "old.jpg" });
  rememberChatBackground("light", { ...stale, name: "sunset.jpg" });
  rememberChatBackgroundLook({ dim: 60, blurPx: 4 });

  // Imported after the seeding, as on a page load: the store starts from what localStorage holds.
  const { getChatBackgroundImages, subscribeChatBackgroundImages } =
    await import("./chatBackgroundImages");
  expect(getChatBackgroundImages().light).toMatchObject({ url: stale.preview, name: "sunset.jpg" });
  using _subscription = { [Symbol.dispose]: subscribeChatBackgroundImages(() => {}) };

  await vi.waitFor(() => expect(rememberedChatBackground("dark")?.name).toBe("storm.png"));
  const { dark, light } = getChatBackgroundImages();
  expect(dark).toMatchObject({
    name: "storm.png",
    width: 48,
    height: 32,
    opaque: true,
    position: { x: 20, y: 80 },
  });
  expect(dark!.url).toMatch(/^blob:/);
  expect(dark!.preview).toMatch(/^data:image\//);
  expect(dark!.preview).not.toBe(stale.preview);
  expect(light).toBeNull();
  expect(rememberedChatBackground("light")).toBeNull();

  const splash = document.createElement("div");
  splash.id = "boot-shell";
  document.body.append(splash);
  const wasDark = document.documentElement.classList.contains("dark");
  using _page = {
    [Symbol.dispose]: () => {
      splash.remove();
      document.documentElement.classList.toggle("dark", wasDark);
    },
  };
  // Light mode has no image left, so the splash shows dark's.
  document.documentElement.classList.remove("dark");
  runSplashScript();

  expect(splash.dataset.backdrop).toBe("");
  expect(splash.style.getPropertyValue("--boot-backdrop-image")).toBe(`url("${dark!.preview}")`);
  expect(splash.style.getPropertyValue("--boot-backdrop-position")).toBe("20% 80%");
  expect(splash.style.getPropertyValue("--boot-backdrop-blur")).toBe("4px");
  expect(splash.style.getPropertyValue("--boot-backdrop-dim")).toBe("60%");
});

it("keeps the splash's preview in step when an image is saved, moved and removed", async () => {
  const { moveChatBackgroundImage, removeChatBackgroundImage, saveChatBackgroundImage } =
    await import("./chatBackgroundImages");
  expect(await saveChatBackgroundImage("light", await pngFile("dunes.png", 64, 40))).toBeNull();
  const saved = rememberedChatBackground("light");
  expect(saved).toMatchObject({
    preview: expect.stringMatching(/^data:image\//),
    name: "dunes.png",
    width: 64,
    height: 40,
    position: { x: 50, y: 50 },
  });

  await moveChatBackgroundImage("light", { x: 10, y: 90 }, { persist: true });
  expect(rememberedChatBackground("light")).toEqual({ ...saved, position: { x: 10, y: 90 } });

  await removeChatBackgroundImage("light");
  expect(rememberedChatBackground("light")).toBeNull();
});

it("tells an opaque picture from one with a see-through pixel", async () => {
  const canvas = new OffscreenCanvas(48, 32);
  const context = canvas.getContext("2d")!;
  context.fillRect(0, 0, 48, 32);
  expect((await chatBackgroundPreview(canvas.transferToImageBitmap())).opaque).toBe(true);
  context.fillRect(0, 0, 48, 32);
  context.clearRect(47, 31, 1, 1);
  expect((await chatBackgroundPreview(canvas.transferToImageBitmap())).opaque).toBe(false);
});

it("draws an animated image without its preview under it, since a later frame can be see-through", async () => {
  const {
    backgroundImageCss,
    getChatBackgroundImages,
    removeChatBackgroundImage,
    saveChatBackgroundImage,
  } = await import("./chatBackgroundImages");
  // 2 frames of 1 pixel: opaque red, then see-through.
  const gif = new File(
    [
      new Uint8Array([
        ...new TextEncoder().encode("GIF89a"),
        1,
        0,
        1,
        0,
        128,
        0,
        0,
        255,
        0,
        0,
        0,
        0,
        0,
        33,
        249,
        4,
        9,
        10,
        0,
        1,
        0,
        44,
        0,
        0,
        0,
        0,
        1,
        0,
        1,
        0,
        0,
        2,
        2,
        68,
        1,
        0,
        33,
        249,
        4,
        1,
        10,
        0,
        1,
        0,
        44,
        0,
        0,
        0,
        0,
        1,
        0,
        1,
        0,
        0,
        2,
        2,
        76,
        1,
        0,
        59,
      ]),
    ],
    "blink.gif",
    { type: "image/gif" },
  );
  expect(await saveChatBackgroundImage("light", gif)).toBeNull();
  const light = getChatBackgroundImages().light!;
  expect(light.opaque).toBe(false);
  expect(backgroundImageCss(light)).toBe(`url("${light.url}")`);
  await removeChatBackgroundImage("light");
});

it("writes nothing back when moving an image that another window removed or replaced", async () => {
  const {
    getChatBackgroundImages,
    moveChatBackgroundImage,
    removeChatBackgroundImage,
    saveChatBackgroundImage,
  } = await import("./chatBackgroundImages");
  expect(await saveChatBackgroundImage("light", await pngFile("dunes.png", 64, 40))).toBeNull();

  // Another window removes the image, from IndexedDB and then from localStorage.
  await changeSavedFiles([
    ["light", undefined],
    ["light-position", undefined],
  ]);
  rememberChatBackground("light", null);
  await moveChatBackgroundImage("light", { x: 10, y: 90 }, { persist: true });
  expect(rememberedChatBackground("light")).toBeNull();
  expect(await readSavedFile("light-position")).toBeUndefined();
  expect(getChatBackgroundImages().light).toBeNull();

  // Another window replaces the image and moves the new one.
  expect(await saveChatBackgroundImage("light", await pngFile("dunes.png", 64, 40))).toBeNull();
  const tide = await pngFile("tide.png", 30, 20);
  const tideRecord = {
    ...rememberedChatBackground("light")!,
    name: tide.name,
    fileSize: tide.size,
    fileModifiedAt: tide.lastModified,
    width: 30,
    height: 20,
    position: { x: 30, y: 70 },
  };
  await changeSavedFiles([
    ["light", tide],
    ["light-position", tideRecord.position],
  ]);
  rememberChatBackground("light", tideRecord);
  await moveChatBackgroundImage("light", { x: 10, y: 90 }, { persist: true });
  expect(rememberedChatBackground("light")).toEqual(tideRecord);
  expect(await readSavedFile("light-position")).toEqual(tideRecord.position);
  expect(getChatBackgroundImages().light).toMatchObject({
    name: "tide.png",
    preview: tideRecord.preview,
    position: tideRecord.position,
  });
  await removeChatBackgroundImage("light");
});
