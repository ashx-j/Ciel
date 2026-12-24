import { assert, describe, it } from "@effect/vitest";

import { makeInstallProgressFilter } from "./installProgress.ts";

const run = (chunks: ReadonlyArray<string>) => {
  const filter = makeInstallProgressFilter();
  let kept = "";
  const reports = chunks.flatMap((chunk) => {
    const result = filter.push(chunk);
    kept += result.kept;
    return result.reports;
  });
  return { kept: kept + filter.flush(), reports };
};

describe("makeInstallProgressFilter", () => {
  it("reports progress lines split across chunks and keeps other stderr", () => {
    const { kept, reports } = run([
      "warning: slow link\nCIEL_INSTALL_",
      "PROGRESS 1024 4096\nCIEL_INSTALL_PROGRESS 40",
      "96 4096\r\nChecksum mismatch for ciel.tar.gz.\n",
    ]);

    assert.deepStrictEqual(reports, [
      { receivedBytes: 1024, totalBytes: 4096 },
      { receivedBytes: 4096, totalBytes: 4096 },
    ]);
    assert.strictEqual(kept, "warning: slow link\nChecksum mismatch for ciel.tar.gz.\n");
  });

  it("reports an unknown size when the downloader gave none", () => {
    assert.deepStrictEqual(run(["CIEL_INSTALL_PROGRESS 512 0\n"]).reports, [
      { receivedBytes: 512, totalBytes: null },
    ]);
  });

  it("keeps unfinished output that cannot be a progress line", () => {
    const filter = makeInstallProgressFilter();

    assert.strictEqual(filter.push("Could not download").kept, "Could not download");
  });
});
