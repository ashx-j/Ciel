// @effect-diagnostics nodeBuiltinImport:off - the service launcher calls this without Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { T3_CODE_HOME_DIRECTORY } from "./cielIdentity.ts";

/** The one-sentence refusal for a path that is T3 Code's data. */
export const t3CodeDataMessage = (path: string) =>
  `Ciel will not use ${path} because it belongs to T3 Code.`;

/** The refusal for a path whose symlinks the check could not follow to the end. */
export const unresolvedLinksMessage = (path: string) =>
  `Ciel will not use ${path} because it goes through more symlinks than Ciel follows, so Ciel cannot tell where it ends.`;

/** The folders inside a T3 Code home where this repo's checkouts live, and Ciel may work. */
export const CHECKOUT_FOLDERS: ReadonlyArray<string> = ["projects", "worktrees"];

const tryOrUndefined = <A>(read: () => A): A | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

/**
 * The real path of `file`, as `resolveRealPath` in `devHome.ts` finds it: a path that does not
 * exist yet resolves its nearest existing ancestor, a dangling symlink resolves to its target,
 * and `..` applies to where the links before it lead. Undefined when the walk cannot follow the
 * path's symlinks to the end, after 40 links.
 */
export const realPathOf = (file: string, links = 0): string | undefined => {
  // Effect's file system uses the native call on Windows, which sees through subst drives,
  // mapped drives and 8.3 names differently.
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The launcher has no Effect runtime.
  const realpath = process.platform === "win32" ? NodeFS.realpathSync.native : NodeFS.realpathSync;
  const absolute = NodePath.isAbsolute(file) ? file : `${process.cwd()}${NodePath.sep}${file}`;
  const root = NodePath.parse(absolute).root;
  let current = NodePath.resolve(root);
  for (const segment of absolute.slice(root.length).split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") {
      current = NodePath.join(current, segment);
      continue;
    }
    // `NodePath.resolve` would drop the folder before `..` by its name, not where it leads.
    const real = realPathOf(current, links);
    if (real === undefined) return undefined;
    current = NodePath.dirname(real);
  }
  const rest: Array<string> = [];
  for (;;) {
    const real = tryOrUndefined(() => realpath(current));
    if (real !== undefined) return NodePath.join(real, ...[...rest].reverse());
    const target = tryOrUndefined(() => NodeFS.readlinkSync(current));
    if (target !== undefined) {
      // Bounds a symlink loop, as the kernel does.
      if (links === 40) return undefined;
      // The kernel resolves a relative target against the link's real parent.
      const parent = NodePath.dirname(current);
      const base = NodePath.isAbsolute(target)
        ? target
        : `${tryOrUndefined(() => realpath(parent)) ?? parent}${NodePath.sep}${target}`;
      return realPathOf([base, ...[...rest].reverse()].join(NodePath.sep), links + 1);
    }
    const parent = NodePath.dirname(current);
    if (parent === current) return NodePath.join(current, ...[...rest].reverse());
    rest.push(NodePath.basename(current));
    current = parent;
  }
};

const userHomes = (): ReadonlyArray<string> =>
  [NodeOS.homedir(), tryOrUndefined(() => NodeOS.userInfo().homedir)].flatMap((home) =>
    home ? [home] : [],
  );

/**
 * The launcher's copy of `t3CodeHomesFor` in `devHome.ts`: the T3 Code homes of the `users`, and
 * every folder named `.t3` that directly contains `userdata` on `file` as given or on `real`.
 */
const t3CodeHomesFor = (
  file: string,
  real: string,
  users: ReadonlyArray<string>,
  fold: (path: string) => string,
) => {
  const homes = new Set(users.map((user) => NodePath.join(user, T3_CODE_HOME_DIRECTORY)));
  for (const start of new Set([NodePath.resolve(file), real])) {
    for (let folder = start; ; folder = NodePath.dirname(folder)) {
      if (
        fold(NodePath.basename(folder)) === T3_CODE_HOME_DIRECTORY &&
        NodeFS.existsSync(NodePath.join(folder, "userdata"))
      ) {
        homes.add(folder);
      }
      if (NodePath.dirname(folder) === folder) break;
    }
  }
  return homes;
};

/**
 * Throws when `file`, by real path, is T3 Code's data, or when its symlinks cannot be followed to
 * the end. A smaller copy of `findT3CodeData` in `devHome.ts`: the service launcher uses only
 * Node built-ins, and the server it starts runs the full check.
 */
export function assertNotT3CodeData(
  file: string,
  options: { readonly homes?: ReadonlyArray<string>; readonly platform?: NodeJS.Platform } = {},
): void {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The launcher has no Effect runtime.
  const platform = options.platform ?? process.platform;
  const fold = (path: string) => (platform === "linux" ? path : path.toLowerCase());
  const realFile = realPathOf(file);
  if (realFile === undefined) throw new Error(unresolvedLinksMessage(file));
  const real = fold(realFile);
  for (const home of t3CodeHomesFor(file, realFile, options.homes ?? userHomes(), fold)) {
    const realHome = realPathOf(home);
    if (realHome === undefined) continue;
    const relative = NodePath.relative(fold(realHome), real);
    if (
      relative === ".." ||
      relative.startsWith(`..${NodePath.sep}`) ||
      NodePath.isAbsolute(relative)
    ) {
      continue;
    }
    const [folder, ...rest] = relative.split(NodePath.sep);
    if (folder !== undefined && CHECKOUT_FOLDERS.includes(folder) && rest.length > 0) continue;
    throw new Error(t3CodeDataMessage(file));
  }
}
