import { assert, it } from "@effect/vitest";

import { parseChecksums } from "@t3tools/shared/cliRelease";

import { cliArchiveFileName } from "./build-cli-archive.ts";
import { isChecksummedReleaseFile, mergeChecksums } from "./publish-release.ts";

const digest = (fill: string) => fill.repeat(64);

it("merges a machine's archives into the release's SHA256SUMS without dropping the other machine's", () => {
  const linux = cliArchiveFileName("0.2.0", "linux", "x64");
  const windows = cliArchiveFileName("0.2.0", "win", "x64");
  const fromPc = mergeChecksums("", new Map([[windows, digest("A")]]));
  const merged = mergeChecksums(fromPc, new Map([[linux, digest("b")]]));

  assert.deepStrictEqual(
    parseChecksums(merged),
    new Map([
      [linux, digest("b")],
      [windows, digest("a")],
    ]),
  );
  // The SSH installer matches "<digest>  <name>" lines with grep.
  assert.include(merged, `${digest("b")}  ${linux}\n`);
});

it("replaces the line of an archive uploaded again", () => {
  const linux = cliArchiveFileName("0.2.0", "linux", "x64");
  const first = mergeChecksums("", new Map([[linux, digest("1")]]));
  const again = mergeChecksums(first, new Map([[linux, digest("2")]]));

  assert.equal(again, `${digest("2")}  ${linux}\n`);
});

it("checksums only server archives, which installs verify", () => {
  assert.isTrue(isChecksummedReleaseFile(cliArchiveFileName("0.2.0", "linux", "arm64")));
  assert.isTrue(isChecksummedReleaseFile(cliArchiveFileName("0.2.0", "win", "x64")));
  assert.isFalse(isChecksummedReleaseFile("Ciel-0.2.0-x64.exe"));
  assert.isFalse(isChecksummedReleaseFile("latest.yml"));
});
