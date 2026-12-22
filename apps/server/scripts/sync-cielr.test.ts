// @effect-diagnostics nodeBuiltinImport:off - hashes the fake binaries with node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { CIELR_WIRE_VERSION } from "@t3tools/provider-cielr/wire";

import cielrLock from "../cielr.lock.json" with { type: "json" };
import { cielrForBuild, type CielrLock, lockedCielrPlatform, syncCielr } from "./sync-cielr.ts";

const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const [LINUX, WINDOWS] = [
  { platform: "linux-x64", path: "linux-x64/cielr", content: "linux cielr" },
  { platform: "win32-x64", path: "win32-x64/cielr.exe", content: "windows cielr" },
] as const;
const FILES = [LINUX, WINDOWS].map((file) => ({ ...file, sha256: sha256(file.content) }));

const lockFor = (version = "0.1.0", wireVersion = 1): CielrLock => ({
  version,
  wireVersion,
  commit: "abc",
  platforms: Object.fromEntries(
    FILES.map((file) => [file.platform, { path: file.path, sha256: file.sha256 }]),
  ),
});

/** A temp server dir holding `lock`, and a release folder whose manifest matches its files. */
const setup = Effect.fn("setupCielrSync")(function* (options: {
  readonly lock: CielrLock;
  readonly version?: string;
  readonly wireVersion?: number;
  readonly commit?: string;
  readonly files?: ReadonlyArray<{ platform: string; path: string; sha256: string }>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-sync-cielr-" });
  const serverDir = path.join(root, "server");
  const releaseDir = path.join(root, "release");
  yield* fs.makeDirectory(serverDir);
  yield* fs.writeFileString(path.join(serverDir, "cielr.lock.json"), JSON.stringify(options.lock));
  for (const file of FILES) {
    yield* fs.makeDirectory(path.join(releaseDir, file.platform), { recursive: true });
    yield* fs.writeFileString(path.join(releaseDir, file.path), file.content);
  }
  yield* fs.writeFileString(
    path.join(releaseDir, "manifest.json"),
    JSON.stringify({
      version: options.version ?? "0.1.0",
      wireVersion: options.wireVersion ?? 1,
      commit: options.commit ?? options.lock.commit,
      phase: 0,
      files:
        options.files ?? FILES.map(({ platform, path, sha256 }) => ({ platform, path, sha256 })),
    }),
  );
  return { serverDir, releaseDir };
});

const syncError = (options: Parameters<typeof syncCielr>[0]) =>
  syncCielr(options).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

it.layer(NodeServices.layer)("sync-cielr", (it) => {
  it.effect("copies the locked binaries with the executable bit, then accepts them as copied", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverDir, releaseDir } = yield* setup({ lock: lockFor() });

      const result = yield* syncCielr({ serverDir, releaseDir, update: false });
      assert.isTrue(result.copied);
      const linux = path.join(serverDir, "cielr/linux-x64/cielr");
      assert.strictEqual(yield* fs.readFileString(linux), LINUX.content);
      assert.strictEqual((yield* fs.stat(linux)).mode & 0o111, 0o111);
      assert.strictEqual(
        yield* fs.readFileString(path.join(serverDir, "cielr/win32-x64/cielr.exe")),
        WINDOWS.content,
      );

      const recheck = yield* syncCielr({ serverDir, releaseDir: undefined, update: false });
      assert.isFalse(recheck.copied);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a manifest whose hash differs from the lock", () =>
    Effect.gen(function* () {
      const lock = lockFor();
      const changed: CielrLock = {
        ...lock,
        platforms: {
          ...lock.platforms,
          [LINUX.platform]: { path: LINUX.path, sha256: sha256("old") },
        },
      };
      const { serverDir, releaseDir } = yield* setup({ lock: changed });
      const message = yield* syncError({ serverDir, releaseDir, update: false });
      assert.include(message, "the lock pins linux-x64/cielr with");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a binary whose content differs from the manifest", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverDir, releaseDir } = yield* setup({ lock: lockFor() });
      yield* fs.writeFileString(path.join(releaseDir, WINDOWS.path), "tampered");

      const message = yield* syncError({ serverDir, releaseDir, update: false });
      assert.include(message, `has SHA-256 ${sha256("tampered")}`);
      // Nothing was copied, the good linux binary included.
      assert.isFalse(yield* fs.exists(path.join(serverDir, "cielr")));
      // --update checks the files against the manifest too, and leaves the lock alone.
      assert.include(yield* syncError({ serverDir, releaseDir, update: true }), "has SHA-256");
      assert.include(
        yield* fs.readFileString(path.join(serverDir, "cielr.lock.json")),
        `"commit":"abc"`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a missing binary in the release and in apps/server/cielr/", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverDir, releaseDir } = yield* setup({ lock: lockFor() });

      const notCopied = yield* syncError({ serverDir, releaseDir: undefined, update: false });
      assert.include(notCopied, "cielr/linux-x64/cielr is missing");
      assert.include(notCopied, "CIELR_RELEASE_DIR");

      yield* fs.remove(path.join(releaseDir, LINUX.path));
      const notReleased = yield* syncError({ serverDir, releaseDir, update: false });
      assert.include(notReleased, "release/linux-x64/cielr is missing");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a release whose version or wire version differs from the lock", () =>
    Effect.gen(function* () {
      const newer = yield* setup({ lock: lockFor(), version: "0.2.0" });
      assert.include(
        yield* syncError({ ...newer, update: false }),
        "The release is cielR 0.2.0 (wire 1, commit abc), but the lock pins 0.1.0 (wire 1, commit abc)",
      );
      const rewired = yield* setup({ lock: lockFor(), wireVersion: 2 });
      assert.include(
        yield* syncError({ ...rewired, update: false }),
        "The release is cielR 0.1.0 (wire 2",
      );
      const rebuilt = yield* setup({ lock: lockFor(), commit: "other" });
      assert.include(yield* syncError({ ...rebuilt, update: false }), "commit other");
    }).pipe(Effect.scoped),
  );

  it.effect("--update rewrites the lock from the manifest and copies", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverDir, releaseDir } = yield* setup({
        lock: lockFor("0.0.9", 0),
        version: "0.2.0",
        wireVersion: 2,
        commit: "def",
      });

      const result = yield* syncCielr({ serverDir, releaseDir, update: true });
      assert.isTrue(result.copied);
      const written: unknown = JSON.parse(
        yield* fs.readFileString(path.join(serverDir, "cielr.lock.json")),
      );
      assert.deepStrictEqual(written, { ...lockFor("0.2.0", 2), commit: "def" });
      assert.isTrue(yield* fs.exists(path.join(serverDir, "cielr/linux-x64/cielr")));
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a manifest that lacks a locked platform or lists one twice", () =>
    Effect.gen(function* () {
      const [linux, windows] = FILES.map(({ platform, path, sha256 }) => ({
        platform,
        path,
        sha256,
      }));
      const lacking = yield* setup({ lock: lockFor(), files: [linux!] });
      assert.include(
        yield* syncError({ ...lacking, update: false }),
        "The manifest has no win32-x64 binary.",
      );
      const twice = yield* setup({ lock: lockFor(), files: [linux!, windows!, linux!] });
      assert.include(
        yield* syncError({ ...twice, update: true }),
        "The manifest lists linux-x64 more than once.",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a manifest path outside the release folder", () =>
    Effect.gen(function* () {
      for (const escape of ["../cielr", ".", ""]) {
        const lock = lockFor();
        const files = FILES.map(({ platform, path, sha256 }) => ({
          platform,
          path: platform === LINUX.platform ? escape : path,
          sha256,
        }));
        const { serverDir, releaseDir } = yield* setup({ lock, files });
        assert.include(
          yield* syncError({ serverDir, releaseDir, update: true }),
          "is outside the release folder",
        );
      }
    }).pipe(Effect.scoped),
  );

  it.effect("builds without cielR when none was synced, unless a release folder asks for it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { serverDir, releaseDir } = yield* setup({ lock: lockFor() });
      const build = (releaseDir?: string, target?: string) =>
        cielrForBuild({ serverDir, releaseDir, target, host: "linux-x64" });
      assert.isUndefined(yield* build());

      const linux = path.join(releaseDir, LINUX.path);
      yield* fs.rename(linux, `${linux}.away`);
      assert.include((yield* Effect.flip(build(releaseDir))).message, "is missing");

      yield* fs.rename(`${linux}.away`, linux);
      assert.strictEqual((yield* build(releaseDir))?.platform, "linux-x64");
      assert.strictEqual((yield* build())?.platform, "linux-x64");

      const windows = path.join(serverDir, "cielr", WINDOWS.path);
      yield* fs.rename(windows, `${windows}.away`);
      for (const target of ["win-x64", undefined]) {
        assert.include((yield* Effect.flip(build(undefined, target))).message, "is missing");
      }
      yield* fs.rename(`${windows}.away`, windows);

      yield* fs.writeFileString(path.join(serverDir, "cielr", LINUX.path), "changed");
      assert.include((yield* Effect.flip(build())).message, "expected");
    }).pipe(Effect.scoped),
  );

  it.effect("maps a build target to the lock's platform and refuses one the lock lacks", () =>
    Effect.gen(function* () {
      const lock = lockFor();
      assert.strictEqual(yield* lockedCielrPlatform(lock, undefined, "linux-x64"), "linux-x64");
      assert.strictEqual(yield* lockedCielrPlatform(lock, "win-x64", "linux-x64"), "win32-x64");
      const refused = yield* lockedCielrPlatform(lock, "darwin-arm64", "linux-x64").pipe(
        Effect.flip,
      );
      assert.include(refused.message, "pins no cielR binary for darwin-arm64");
    }),
  );
});

it("ships a cielR that speaks this build's wire version", () => {
  assert.strictEqual(cielrLock.wireVersion, CIELR_WIRE_VERSION);
});
