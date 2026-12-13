import { describe, expect, it } from "vite-plus/test";

import { withTrustedPluginIcons } from "./pluginIconUrl";

describe("withTrustedPluginIcons", () => {
  it("keeps only inline images from a remote machine's plugin drivers", () => {
    const providers = [
      { driver: "tracker", iconUrl: "https://tracker.example/icon.png" },
      { driver: "inline", iconUrl: "data:image/png;base64,AA==" },
    ];
    expect(withTrustedPluginIcons(providers, false)).toEqual([
      { driver: "tracker" },
      { driver: "inline", iconUrl: "data:image/png;base64,AA==" },
    ]);
    expect(withTrustedPluginIcons(providers, true)).toBe(providers);
  });
});
