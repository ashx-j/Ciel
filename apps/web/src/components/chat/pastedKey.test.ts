import { describe, expect, it } from "vite-plus/test";

import { detectPastedKey, maskKey, pastedKeyReference } from "./pastedKey";

describe("detectPastedKey", () => {
  it("names a key by its provider prefix", () => {
    expect(detectPastedKey("  sk-or-v1-0123456789abcdef0123456789abcdef\n")).toEqual({
      value: "sk-or-v1-0123456789abcdef0123456789abcdef",
      suggestedName: "OPENROUTER_API_KEY",
    });
    expect(detectPastedKey("sk-ant-api03-0123456789abcdefghij")?.suggestedName).toBe(
      "ANTHROPIC_API_KEY",
    );
    expect(detectPastedKey("ghp_0123456789abcdefghijABCDEFGHIJ0123")?.suggestedName).toBe(
      "GITHUB_TOKEN",
    );
  });

  it("leaves text that only contains a key, hashes and short prefixes alone", () => {
    expect(detectPastedKey("my key is sk-or-v1-0123456789abcdef0123456789abcdef")).toBeNull();
    expect(detectPastedKey("3406295f75a1b2c3d4e5f60718293a4b5c6d7e8f")).toBeNull();
    expect(detectPastedKey("sk-short")).toBeNull();
  });
});

describe("maskKey", () => {
  it("keeps the prefix and the last 4 characters", () => {
    expect(maskKey("sk-or-v1-0123456789abcdef35cc")).toBe("sk-or-••••••••35cc");
    expect(maskKey("AKIA0123456789ABCDEF")).toBe("AKIA••••••••CDEF");
    expect(maskKey("sk-abcdefghijklmnopqrst-1234")).toBe("sk-••••••••1234");
  });
});

describe("pastedKeyReference", () => {
  it("quotes the path for the shell", () => {
    expect(pastedKeyReference("GITHUB_TOKEN", "/home/Ash's PC/key")).toBe(
      `GITHUB_TOKEN (saved in /home/Ash's PC/key; use "$(cat '/home/Ash'\\''s PC/key')" in a command and never print it)`,
    );
  });
});
