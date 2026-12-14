import { describe, expect, it } from "vite-plus/test";

import {
  chatBackgroundFileProblem,
  MAX_CHAT_BACKGROUND_FILE_BYTES,
  shownChatBackground,
} from "./chatBackgroundImages";

describe("shownChatBackground", () => {
  it("shows each mode its own image", () => {
    const images = { dark: "storm", light: "sunset" };
    expect(shownChatBackground(images, "dark")).toBe("storm");
    expect(shownChatBackground(images, "light")).toBe("sunset");
  });

  it("shows the other mode's image to a mode without one", () => {
    expect(shownChatBackground({ dark: "storm", light: null }, "light")).toBe("storm");
    expect(shownChatBackground({ dark: null, light: "sunset" }, "dark")).toBe("sunset");
  });

  it("shows nothing when neither mode has an image", () => {
    expect(shownChatBackground({ dark: null, light: null }, "dark")).toBeNull();
  });
});

describe("chatBackgroundFileProblem", () => {
  it("accepts a 4K photo of a few megabytes", () => {
    expect(chatBackgroundFileProblem({ type: "image/jpeg", size: 6 * 1024 * 1024 })).toBeNull();
  });

  it("rejects a file the browser cannot draw as a background", () => {
    expect(chatBackgroundFileProblem({ type: "image/heic", size: 1024 })).toBe("type");
    expect(chatBackgroundFileProblem({ type: "video/mp4", size: 1024 })).toBe("type");
    expect(chatBackgroundFileProblem({ type: "", size: 1024 })).toBe("type");
  });

  it("rejects a file over the size limit", () => {
    expect(
      chatBackgroundFileProblem({ type: "image/png", size: MAX_CHAT_BACKGROUND_FILE_BYTES + 1 }),
    ).toBe("size");
    expect(
      chatBackgroundFileProblem({ type: "image/png", size: MAX_CHAT_BACKGROUND_FILE_BYTES }),
    ).toBeNull();
  });
});
