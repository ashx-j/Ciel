#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - hashes binaries with node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
// `<process.platform>-<process.arch>`; it also names a folder, so no separators.
const Platform = Schema.String.check(Schema.isPattern(/^[a-z0-9]+-[a-z0-9]+$/));

/** `apps/server/cielr.lock.json`: the cielR release Ciel ships, pinned by hash per platform. */
export const CielrLock = Schema.Struct({
  version: Schema.String,
  wireVersion: Schema.Int,
  commit: Schema.String,
  platforms: Schema.Record(Platform, Schema.Struct({ path: Schema.String, sha256: Sha256 })),
});
export type CielrLock = typeof CielrLock.Type;

/** `manifest.json` in a cielR release folder. Paths are relative to that folder. */
const CielrManifest = Schema.Struct({
  version: Schema.String,
  wireVersion: Schema.Int,
  commit: Schema.String,
  files: Schema.Array(Schema.Struct({ platform: Platform, path: Schema.String, sha256: Sha256 })),
});

export class CielrSyncError extends Schema.TaggedError<CielrSyncError>()("CielrSyncError", {
  message: Schema.String,
}) {}

const RELEASE_HINT =
  "Set CIELR_RELEASE_DIR to the cielR release folder and run `vp run sync:cielr` in apps/server.";

export const cielrBinaryName = (platform: string) =>
  platform.startsWith("win32-") ? "cielr.exe" : "cielr";

const readJson = Effect.fn("readCielrJson")(function* <S extends Schema.Codec<unknown, unknown>>(
  file: string,
  schema: S,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) {
    return yield* new CielrSyncError({ message: `${file} does not exist.` });
  }
  const text = yield* fs.readFileString(file);
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError(
      (cause) => new CielrSyncError({ message: `${file} is not valid: ${cause.message}` }),
    ),
  );
});

/** Fails unless `file` exists and its SHA-256 is `expected`. */
const verifyBinary = Effect.fn("verifyCielrBinary")(function* (
  file: string,
  expected: string,
  label: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) {
    return yield* new CielrSyncError({ message: `${label}: ${file} is missing.` });
  }
  const actual = NodeCrypto.createHash("sha256")
    .update(yield* fs.readFile(file))
    .digest("hex");
  if (actual !== expected) {
    return yield* new CielrSyncError({
      message: `${label}: ${file} has SHA-256 ${actual}, expected ${expected}.`,
    });
  }
});

/** Resolves a manifest path inside the release folder and refuses one that leaves it. */
const releaseFile = Effect.fn("cielrReleaseFile")(function* (releaseDir: string, file: string) {
  const path = yield* Path.Path;
  const resolved = path.resolve(releaseDir, file);
  const relative = path.relative(releaseDir, resolved);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return yield* new CielrSyncError({ message: `${file} is outside the release folder.` });
  }
  return resolved;
});

/** Copies a binary to `<root>/<platform>/cielr[.exe]` with the executable bit, replacing by rename. */
const installBinary = Effect.fn("installCielrBinary")(function* (
  source: string,
  root: string,
  platform: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, platform);
  const target = path.join(directory, cielrBinaryName(platform));
  yield* fs.makeDirectory(directory, { recursive: true });
  // On Linux a rename replaces a binary that is running, where an overwrite fails with ETXTBSY.
  // Windows refuses to replace a running .exe either way.
  yield* fs.copyFile(source, `${target}.tmp`);
  yield* fs.chmod(`${target}.tmp`, 0o755);
  yield* fs.rename(`${target}.tmp`, target).pipe(
    Effect.mapError(
      (cause) =>
        new CielrSyncError({
          message: `Could not replace ${target} (${cause.message}). Stop any server that runs it and sync again.`,
        }),
    ),
  );
});

export interface CielrSyncOptions {
  /** `apps/server`: holds `cielr.lock.json`, and the binaries land in its `cielr/`. */
  readonly serverDir: string;
  /** A cielR release folder with `manifest.json`, or undefined to check the copied binaries only. */
  readonly releaseDir: string | undefined;
  /** Rewrites the lock from the release's manifest before copying. */
  readonly update: boolean;
}

/**
 * Puts the locked cielR binaries in `apps/server/cielr/<platform>/` and returns the lock.
 * Every binary must match the lock's SHA-256. Without a release folder it only checks the copies.
 */
export const syncCielr = Effect.fn("syncCielr")(function* (options: CielrSyncOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lockPath = path.join(options.serverDir, "cielr.lock.json");
  const bundleDir = path.join(options.serverDir, "cielr");

  // Until cielR publishes releases, CIELR_RELEASE_DIR names a local release folder. A download
  // by version goes here later; the lock's hashes still decide what is accepted.
  const releaseDir = options.releaseDir;
  if (releaseDir === undefined) {
    if (options.update) {
      return yield* new CielrSyncError({ message: `--update needs a release. ${RELEASE_HINT}` });
    }
    const lock = yield* readJson(lockPath, CielrLock);
    for (const [platform, entry] of Object.entries(lock.platforms)) {
      const copy = path.join(bundleDir, platform, cielrBinaryName(platform));
      yield* verifyBinary(copy, entry.sha256, `cielR ${platform}`).pipe(
        Effect.mapError(
          (error) => new CielrSyncError({ message: `${error.message} ${RELEASE_HINT}` }),
        ),
      );
    }
    return { lock, copied: false };
  }

  const manifest = yield* readJson(path.join(releaseDir, "manifest.json"), CielrManifest);
  const listed = new Set<string>();
  for (const file of manifest.files) {
    if (listed.has(file.platform)) {
      return yield* new CielrSyncError({
        message: `The manifest lists ${file.platform} more than once.`,
      });
    }
    listed.add(file.platform);
  }
  let lock: CielrLock;
  if (options.update) {
    lock = {
      version: manifest.version,
      wireVersion: manifest.wireVersion,
      commit: manifest.commit,
      platforms: Object.fromEntries(
        manifest.files.map((file) => [file.platform, { path: file.path, sha256: file.sha256 }]),
      ),
    };
  } else {
    lock = yield* readJson(lockPath, CielrLock);
    if (
      manifest.version !== lock.version ||
      manifest.wireVersion !== lock.wireVersion ||
      manifest.commit !== lock.commit
    ) {
      return yield* new CielrSyncError({
        message: `The release is cielR ${manifest.version} (wire ${manifest.wireVersion}, commit ${manifest.commit}), but the lock pins ${lock.version} (wire ${lock.wireVersion}, commit ${lock.commit}). Run with --update to take this release.`,
      });
    }
    for (const [platform, entry] of Object.entries(lock.platforms)) {
      const file = manifest.files.find((candidate) => candidate.platform === platform);
      if (file === undefined) {
        return yield* new CielrSyncError({ message: `The manifest has no ${platform} binary.` });
      }
      if (file.sha256 !== entry.sha256 || file.path !== entry.path) {
        return yield* new CielrSyncError({
          message: `The manifest lists ${platform} as ${file.path} with SHA-256 ${file.sha256}, but the lock pins ${entry.path} with ${entry.sha256}.`,
        });
      }
    }
  }

  // Check every binary before writing anything, so a bad release leaves the lock and the old
  // copies as they were. With --update the lock's hashes are the manifest's.
  const sources: Array<[platform: string, source: string]> = [];
  for (const [platform, entry] of Object.entries(lock.platforms)) {
    const source = yield* releaseFile(releaseDir, entry.path);
    yield* verifyBinary(source, entry.sha256, `cielR ${platform}`);
    sources.push([platform, source]);
  }
  for (const [platform, source] of sources) {
    yield* installBinary(source, bundleDir, platform);
  }
  // The lock names the new release only once its binaries are in place.
  if (options.update) {
    const text = yield* Schema.encodeEffect(fromJsonStringPretty(CielrLock))(lock);
    yield* fs.writeFileString(lockPath, `${text}\n`);
  }
  return { lock, copied: true };
});

/** The host is `<process.platform>-<arch>`. `--target` uses nodejs.org names, which spell Windows `win`. */
const cielrPlatform = (target: string | undefined, host: string) =>
  target === undefined ? host : target.replace(/^win-/, "win32-");

/** The lock's platform key for a `build-exe` target, failing when the lock pins no binary for it. */
export const lockedCielrPlatform = Effect.fn("lockedCielrPlatform")(function* (
  lock: CielrLock,
  target: string | undefined,
  host: string,
) {
  const platform = cielrPlatform(target, host);
  if (lock.platforms[platform] === undefined) {
    return yield* new CielrSyncError({
      message: `cielr.lock.json pins no cielR binary for ${platform}, so this build would ship without one.`,
    });
  }
  return platform;
});

/**
 * The cielR a build ships: the lock and its platform, or undefined to build without cielR.
 * A release folder asks for cielR, so the build then fails without it. Without one, a build leaves
 * cielR out only when no pinned binary was synced. After a sync every one must match the lock.
 */
export const cielrForBuild = Effect.fn("cielrForBuild")(function* (options: {
  readonly serverDir: string;
  readonly releaseDir: string | undefined;
  readonly target: string | undefined;
  readonly host: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { serverDir, releaseDir, target, host } = options;
  if (releaseDir === undefined) {
    const pinned = yield* readJson(path.join(serverDir, "cielr.lock.json"), CielrLock);
    const synced = yield* Effect.filter(Object.keys(pinned.platforms), (platform) =>
      fs.exists(path.join(serverDir, "cielr", platform, cielrBinaryName(platform))),
    );
    if (synced.length === 0) return undefined;
  }
  const { lock } = yield* syncCielr({ serverDir, releaseDir, update: false });
  return { lock, platform: yield* lockedCielrPlatform(lock, target, host) };
});

/** Copies one platform's locked binary from `apps/server/cielr/` to `<outDir>/cielr/<platform>/`. */
export const placeCielrBinary = Effect.fn("placeCielrBinary")(function* (options: {
  readonly serverDir: string;
  readonly outDir: string;
  readonly platform: string;
}) {
  const path = yield* Path.Path;
  const { platform } = options;
  const source = path.join(options.serverDir, "cielr", platform, cielrBinaryName(platform));
  yield* installBinary(source, path.join(options.outDir, "cielr"), platform);
});

/** Reads CIELR_RELEASE_DIR; an empty value counts as unset. */
export const cielrReleaseDirFromEnv = () => process.env.CIELR_RELEASE_DIR?.trim() || undefined;

const syncCielrCommand = Command.make(
  "sync-cielr",
  {
    update: Flag.Boolean("update").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Rewrite cielr.lock.json from the release's manifest, then copy."),
    ),
  },
  ({ update }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const serverDir = yield* path.fromFileUrl(new URL("..", import.meta.url));
      const { lock, copied } = yield* syncCielr({
        serverDir,
        releaseDir: cielrReleaseDirFromEnv(),
        update,
      });
      const platforms = Object.keys(lock.platforms).join(", ");
      yield* Console.log(
        `cielR ${lock.version} (wire ${lock.wireVersion}) ${copied ? "copied to" : "already in"} apps/server/cielr/ for ${platforms}.`,
      );
    }),
).pipe(
  Command.withDescription(
    "Copy the cielR binaries pinned in cielr.lock.json from CIELR_RELEASE_DIR into apps/server/cielr/, refusing any whose hash differs.",
  ),
);

if (import.meta.main) {
  Command.run(syncCielrCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
