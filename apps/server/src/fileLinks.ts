// @effect-diagnostics-next-line nodeBuiltinImport:off - Effect's symlink has no type argument, and Windows needs a junction to link a folder without elevation.
import * as NodeFSP from "node:fs/promises";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

export type LinkKind = "symlink" | "junction" | "hardLink";

/**
 * Links `link` to `target` with a symlink. Where Windows refuses one for lack of privilege, a
 * folder gets a junction and a file a hard link, which only `isSameFile` recognizes. A failed
 * fallback fails with its own error, which names the real cause.
 */
export const linkPath = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  platform: NodeJS.Platform,
  target: string,
  link: string,
): Effect.fn.Return<LinkKind, PlatformError.PlatformError> {
  return yield* fileSystem.symlink(target, link).pipe(
    Effect.as<LinkKind>("symlink"),
    Effect.catchIf(
      (refused) => platform === "win32" && refused.reason._tag === "PermissionDenied",
      () =>
        Effect.gen(function* () {
          if ((yield* fileSystem.stat(target)).type === "Directory") {
            yield* Effect.tryPromise({
              try: () => NodeFSP.symlink(target, link, "junction"),
              catch: (cause) =>
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "symlink",
                  pathOrDescriptor: link,
                  description: `junction: ${cause instanceof Error ? cause.message : String(cause)}`,
                  cause,
                }),
            });
            return "junction" as const;
          }
          yield* fileSystem.link(target, link);
          return "hardLink" as const;
        }),
    ),
  );
});

/**
 * Whether both paths are one existing file with more than one name, as a file and its hard link
 * are. `left` follows symlinks, so a symlink to a file with a single name does not count. `right`
 * is the original. It is read without following a symlink, so a symlink there never counts, also
 * one that points at a second name of `left`.
 */
export const isSameFile = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  left: string,
  right: string,
) {
  const infos = yield* Effect.all([fileSystem.stat(left), fileSystem.lstat(right)]).pipe(
    Effect.option,
  );
  if (Option.isNone(infos)) return false;
  const [a, b] = infos.value;
  return (
    a.type === "File" &&
    b.type === "File" &&
    a.dev === b.dev &&
    Option.exists(a.nlink, (names) => names > 1n) &&
    Option.exists(b.nlink, (names) => names > 1n) &&
    Option.isSome(a.ino) &&
    Option.isSome(b.ino) &&
    a.ino.value === b.ino.value
  );
});
