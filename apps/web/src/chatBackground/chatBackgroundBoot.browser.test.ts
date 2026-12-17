import { expect, it, vi } from "vite-plus/test";

import indexHtml from "../../index.html?raw";
import {
  chatBackgroundPreview,
  rememberChatBackground,
  rememberChatBackgroundLook,
  rememberedChatBackground,
} from "./chatBackgroundBoot";

/** Writes what an earlier session saved, in the layout chatBackgroundImages.ts reads. */
async function seedSavedFiles(entries: ReadonlyArray<readonly [key: string, value: unknown]>) {
  const open = indexedDB.open("ciel-chat-backgrounds", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("images");
  await new Promise((resolve, reject) => {
    open.onsuccess = resolve;
    open.onerror = reject;
  });
  const transaction = open.result.transaction("images", "readwrite");
  for (const [key, value] of entries) transaction.objectStore("images").put(value, key);
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = reject;
  });
  open.result.close();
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
  await seedSavedFiles([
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
  const canvas = new OffscreenCanvas(64, 40);
  canvas.getContext("2d")!.fillRect(0, 0, 64, 40);
  const picture = await canvas.convertToBlob({ type: "image/png" });

  const problem = await saveChatBackgroundImage(
    "light",
    new File([picture], "dunes.png", { type: "image/png" }),
  );
  expect(problem).toBeNull();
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
