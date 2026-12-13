import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { isSameFile, linkPath } from "./fileLinks.ts";

const symlinkRefused = PlatformError.systemError({
  _tag: "PermissionDenied",
  module: "FileSystem",
  method: "symlink",
  description: "A required privilege is not held by the client.",
});

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmp = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-file-links-" });
  const file = path.join(tmp, "AGENTS.md");
  const folder = path.join(tmp, "notes");
  yield* fileSystem.writeFileString(file, "rules\n");
  yield* fileSystem.makeDirectory(folder);
  // Windows without Developer Mode.
  const refusing: FileSystem.FileSystem = {
    ...fileSystem,
    symlink: () => Effect.fail(symlinkRefused),
  };
  return { fileSystem, refusing, path, tmp, file, folder };
});

it.layer(NodeServices.layer)("fileLinks", (it) => {
  it.effect("falls back to a hard link for a file and a junction for a folder on Windows", () =>
    Effect.gen(function* () {
      const { fileSystem, refusing, path, tmp, file, folder } = yield* fixture;
      const fileLink = path.join(tmp, "linked.md");
      const folderLink = path.join(tmp, "linked-notes");

      assert.equal(yield* linkPath(refusing, "win32", file, fileLink), "hardLink");
      assert.isTrue(yield* isSameFile(fileSystem, fileLink, file));
      assert.equal(yield* linkPath(refusing, "win32", folder, folderLink), "junction");
      // Off Windows, Node makes a symlink for the junction type. On Windows the junction's target
      // may end in a backslash, which `path.resolve` drops.
      assert.equal(path.resolve(yield* fileSystem.readLink(folderLink)), folder);
    }),
  );

  it.effect("fails with the fallback's own error when the fallback fails too", () =>
    Effect.gen(function* () {
      const { refusing, path, tmp, file } = yield* fixture;
      const otherDrive = PlatformError.systemError({
        _tag: "Unknown",
        module: "FileSystem",
        method: "link",
        description: "The system cannot move the file to a different disk drive.",
      });
      const error = yield* linkPath(
        { ...refusing, link: () => Effect.fail(otherDrive) },
        "win32",
        file,
        path.join(tmp, "linked.md"),
      ).pipe(Effect.flip);
      assert.strictEqual(error, otherDrive);
    }),
  );

  it.effect("falls back only when Windows refuses the symlink for lack of permission", () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, file } = yield* fixture;
      const taken = PlatformError.systemError({
        _tag: "AlreadyExists",
        module: "FileSystem",
        method: "symlink",
      });
      const link = path.join(tmp, "linked.md");
      const error = yield* linkPath(
        { ...fileSystem, symlink: () => Effect.fail(taken) },
        "win32",
        file,
        link,
      ).pipe(Effect.flip);
      assert.strictEqual(error, taken);
      assert.isFalse(yield* fileSystem.exists(link));
    }),
  );

  it.effect("makes no fallback off Windows", () =>
    Effect.gen(function* () {
      const { fileSystem, refusing, path, tmp, file } = yield* fixture;
      const link = path.join(tmp, "linked.md");
      const error = yield* linkPath(refusing, "linux", file, link).pipe(Effect.flip);
      assert.strictEqual(error, symlinkRefused);
      assert.isFalse(yield* fileSystem.exists(link));
    }),
  );

  it.effect("tells a hard link from a copy, a folder and a missing file", () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, file, folder } = yield* fixture;
      const hardLink = path.join(tmp, "hard.md");
      const copy = path.join(tmp, "copy.md");
      yield* fileSystem.link(file, hardLink);
      yield* fileSystem.copyFile(file, copy);

      assert.isTrue(yield* isSameFile(fileSystem, hardLink, file));
      assert.isFalse(yield* isSameFile(fileSystem, copy, file));
      assert.isFalse(yield* isSameFile(fileSystem, folder, folder));
      assert.isFalse(yield* isSameFile(fileSystem, path.join(tmp, "missing"), file));
    }),
  );

  it.effect.skipIf(!symlinksSupported)("does not count a symlink to a file with one name", () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, file } = yield* fixture;
      const alias = path.join(tmp, "alias.md");
      yield* fileSystem.symlink(file, alias);

      assert.isFalse(yield* isSameFile(fileSystem, alias, file));
    }),
  );

  it.effect.skipIf(!symlinksSupported)("does not count an original that is a symlink", () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, file } = yield* fixture;
      const first = path.join(tmp, "first.md");
      yield* fileSystem.link(file, first);
      yield* fileSystem.link(file, path.join(tmp, "second.md"));
      // The original's name now points at one of its hard links, which has a second name left.
      yield* fileSystem.remove(file);
      yield* fileSystem.symlink(first, file);

      assert.isFalse(yield* isSameFile(fileSystem, first, file));
    }),
  );
});
