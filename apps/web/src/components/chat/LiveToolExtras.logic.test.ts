import { describe, expect, it } from "vite-plus/test";

import { lastOutputLine } from "./LiveToolExtras.logic";

describe("lastOutputLine", () => {
  it("returns the last line that has text", () => {
    expect(lastOutputLine("building\n3 pass, 0 fail\n\n")).toBe("3 pass, 0 fail");
  });

  it("drops color codes", () => {
    expect(lastOutputLine("\u001B[32m(pass)\u001B[0m renders a row\n")).toBe(
      "(pass) renders a row",
    );
  });

  it("keeps what a progress line last drew", () => {
    expect(lastOutputLine("fetching 10%\rfetching 80%\r")).toBe("fetching 80%");
  });

  it("skips blank and color-only lines at the end", () => {
    expect(lastOutputLine("first\nsecond\n\u001B[0m\n  \r\n")).toBe("second");
    expect(lastOutputLine("only line")).toBe("only line");
  });

  it("is empty without output", () => {
    expect(lastOutputLine("")).toBe("");
    expect(lastOutputLine("\n \n")).toBe("");
  });
});
