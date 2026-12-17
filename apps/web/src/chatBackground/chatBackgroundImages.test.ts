import { describe, expect, it } from "vite-plus/test";

import {
  backgroundImageCss,
  CENTERED_CHAT_BACKGROUND,
  chatBackgroundFileProblem,
  draggedChatBackgroundPosition,
  MAX_CHAT_BACKGROUND_FILE_BYTES,
  shownChatBackground,
  shownSidebarCorner,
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

describe("draggedChatBackgroundPosition", () => {
  it("moves the image with the pointer, by the share of the cropped part dragged", () => {
    // 200 px cropped off a wide image: dragging 50 px right shows 25% more of its left side.
    expect(
      draggedChatBackgroundPosition(CENTERED_CHAT_BACKGROUND, { x: 50, y: 0 }, { x: 200, y: 0 }),
    ).toEqual({ x: 25, y: 50 });
  });

  it("keeps an axis with nothing cropped where it is", () => {
    expect(
      draggedChatBackgroundPosition(CENTERED_CHAT_BACKGROUND, { x: 80, y: -40 }, { x: 0, y: 400 }),
    ).toEqual({ x: 50, y: 60 });
  });

  it("stops at the image's edges", () => {
    expect(
      draggedChatBackgroundPosition(
        CENTERED_CHAT_BACKGROUND,
        { x: -999, y: 999 },
        { x: 100, y: 100 },
      ),
    ).toEqual({ x: 100, y: 0 });
  });
});

describe("shownSidebarCorner", () => {
  it("shows the background through the corner over a solid sidebar", () => {
    expect(
      shownSidebarCorner({ mode: "background", backgroundShown: true, behindSidebar: false }),
    ).toBe("background");
  });

  it("lets a background behind the whole sidebar replace either art", () => {
    expect(
      shownSidebarCorner({ mode: "background", backgroundShown: true, behindSidebar: true }),
    ).toBe("none");
    expect(
      shownSidebarCorner({ mode: "artwork", backgroundShown: true, behindSidebar: true }),
    ).toBe("none");
  });

  it("shows nothing for Background while no image is set", () => {
    expect(
      shownSidebarCorner({ mode: "background", backgroundShown: false, behindSidebar: true }),
    ).toBe("none");
    expect(
      shownSidebarCorner({ mode: "artwork", backgroundShown: false, behindSidebar: true }),
    ).toBe("artwork");
  });
});

describe("backgroundImageCss", () => {
  const image = { url: "blob:file", preview: "data:preview" };

  it("draws an opaque image over its preview", () => {
    expect(backgroundImageCss({ ...image, opaque: true })).toBe(
      'url("blob:file"), url("data:preview")',
    );
  });

  it("draws a see-through image alone, since its preview would show through it", () => {
    expect(backgroundImageCss({ ...image, opaque: false })).toBe('url("blob:file")');
  });
});
