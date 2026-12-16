import { expect, it, vi } from "vite-plus/test";

import indexHtml from "../../index.html?raw";
import { rememberChatBackground, rememberChatBackgroundLook } from "./chatBackgroundBoot";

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

it("keeps a preview of a saved image, and the splash draws it before the app loads", async () => {
  const canvas = new OffscreenCanvas(48, 32);
  canvas.getContext("2d")!.fillRect(0, 0, 48, 32);
  const picture = await canvas.convertToBlob({ type: "image/png" });
  // Dark was saved before previews existed. Light's file is gone, and its preview is left over.
  await seedSavedFiles([
    ["dark", new File([picture], "storm.png", { type: "image/png" })],
    ["dark-position", { x: 20, y: 80 }],
  ]);
  rememberChatBackground("light", {
    preview: "data:image/webp;base64,AAAA",
    name: "sunset.jpg",
    width: 10,
    height: 10,
    position: { x: 50, y: 50 },
  });
  rememberChatBackgroundLook({ dim: 60, blurPx: 4 });

  // Imported after the seeding, as on a page load: the store starts from what localStorage holds.
  const { getChatBackgroundImages, subscribeChatBackgroundImages } =
    await import("./chatBackgroundImages");
  expect(getChatBackgroundImages().light).toMatchObject({
    url: "data:image/webp;base64,AAAA",
    name: "sunset.jpg",
  });
  using _subscription = { [Symbol.dispose]: subscribeChatBackgroundImages(() => {}) };

  await vi.waitFor(() => expect(getChatBackgroundImages().dark?.preview).toBeTruthy());
  const { dark, light } = getChatBackgroundImages();
  expect(dark).toMatchObject({
    name: "storm.png",
    width: 48,
    height: 32,
    position: { x: 20, y: 80 },
  });
  expect(dark!.url).toMatch(/^blob:/);
  expect(dark!.preview).toMatch(/^data:image\//);
  expect(light).toBeNull();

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
