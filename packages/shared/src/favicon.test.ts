import { describe, expect, it } from "@effect/vitest";

import { toolActivityIconUrl } from "./favicon.ts";

describe("toolActivityIconUrl", () => {
  it("uses the provider's icon for the appearance, falling back to its light icon", () => {
    const urls = { light: "https://example.com/light.png", dark: "https://example.com/dark.png" };
    expect(toolActivityIconUrl(urls, "light")).toBe("https://example.com/light.png");
    expect(toolActivityIconUrl(urls, "dark")).toBe("https://example.com/dark.png");
    expect(toolActivityIconUrl({ ...urls, dark: undefined }, "dark")).toBe(
      "https://example.com/light.png",
    );
  });

  it("never loads Google's favicon service or an extension URL", () => {
    for (const light of [
      "https://www.google.com/s2/favicons?domain=firecrawl.dev&sz=64",
      "https://t2.gstatic.com/faviconV2?client=SOCIAL&url=http://firecrawl.dev",
      "chrome-extension://example/_favicon/",
    ]) {
      expect(toolActivityIconUrl({ light, dark: undefined }, "light"), light).toBeNull();
    }
  });
});
