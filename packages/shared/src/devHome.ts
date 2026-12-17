/** Worktrees use isolated .ciel state; ambient CIEL_HOME could otherwise select the live userdata database. */

import * as NodeOS from "node:os";

import { CIEL_HOME_DIRECTORY, T3_CODE_HOME_DIRECTORY } from "./cielIdentity.ts";
import { CHECKOUT_FOLDERS } from "./t3CodeHome.ts";
import * as HostProcess from "./HostProcess.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

// Match worktrees/<name>; bare repos and GIT_COMMON_DIR need not use a directory named .git.
const pointsAtLinkedWorktree = (gitFileContents: string, path: Path.Path): boolean => {
  const gitdir = gitFileContents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("gitdir:"))
    ?.slice("gitdir:".length)
    .trim();
  if (gitdir === undefined || gitdir.length === 0) {
    return false;
  }
  const segments = path
    .normalize(gitdir.replaceAll("\\", "/"))
    .split(/[/\\]/)
    .filter((segment) => segment.length > 0);
  return segments.length >= 3 && segments.at(-2) === "worktrees";
};

export const resolveGitWorktreePath = Effect.fn("devHome.resolveGitWorktreePath")(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  let directory = path.resolve(cwd);
  for (;;) {
    const gitPath = path.join(directory, ".git");
    const info = yield* fileSystem.stat(gitPath).pipe(Effect.option);
    if (Option.isSome(info)) {
      if (info.value.type !== "File") {
        return undefined;
      }
      const contents = yield* fileSystem
        .readFileString(gitPath)
        .pipe(Effect.orElseSucceed(() => ""));
      return pointsAtLinkedWorktree(contents, path) ? directory : undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
});

/**
 * Deliberately does not require the directory to exist yet: falling back
 * because it is missing would send callers at the shared home.
 */
export const resolveWorktreeT3Home = Effect.fn("devHome.resolveWorktreeT3Home")(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const worktreePath = yield* resolveGitWorktreePath(cwd);
  if (worktreePath === undefined) {
    return undefined;
  }
  const path = yield* Path.Path;
  return path.join(worktreePath, CIEL_HOME_DIRECTORY);
});

/** The account's home from the password database. A changed `HOME` does not move it. */
export const AccountHomeDirectory = Context.Reference<string | undefined>(
  "@t3tools/shared/devHome/AccountHomeDirectory",
  {
    defaultValue: () => {
      try {
        return NodeOS.userInfo().homedir || undefined;
      } catch {
        return undefined;
      }
    },
  },
);

export interface LiveHome {
  readonly product: "ciel" | "t3";
  readonly path: string;
}

/**
 * The live homes dev tooling must never write: Ciel's own, and T3 Code's, whose shells run
 * Ciel's agents. They come from both `HOME` and the account's home, so a changed `HOME` cannot
 * hide them. `cielHome`, for tests, replaces Ciel's; T3 Code's stay either way.
 */
export const liveHomeDirectories = Effect.fn("devHome.liveHomeDirectories")(function* (
  cielHome?: string,
): Effect.fn.Return<ReadonlyArray<LiveHome>, never, Path.Path> {
  const path = yield* Path.Path;
  const users = new Set(
    [yield* HostProcess.HomeDirectory, yield* AccountHomeDirectory].flatMap((home) =>
      home === undefined || home.trim() === "" ? [] : [path.resolve(home)],
    ),
  );
  const ciel: ReadonlyArray<LiveHome> =
    cielHome === undefined
      ? [...users].map((user) => ({ product: "ciel", path: path.join(user, CIEL_HOME_DIRECTORY) }))
      : [{ product: "ciel", path: path.resolve(cielHome) }];
  return [
    ...ciel,
    ...[...users].map((user): LiveHome => ({
      product: "t3",
      path: path.join(user, T3_CODE_HOME_DIRECTORY),
    })),
  ];
});

interface RealPathEntry {
  readonly real: string;
  /** Whether the real path exists. A path inside one that does not cannot exist either. */
  readonly exists: boolean;
  /** Whether the walk stopped at its bound of 40 links, so `real` may not be where the path leads. */
  readonly cutShort: boolean;
}

/**
 * A resolver of real paths that remembers each folder it resolved, for checking many paths that
 * share folders. A path below one that does not exist costs no file system call.
 */
const makeRealPathResolver = Effect.fn("devHome.makeRealPathResolver")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const cache = new Map<string, RealPathEntry>();
  // Untraced: it runs once for each folder of every checked path.
  const resolveEntry = Effect.fnUntraced(function* (
    file: string,
    links: number,
  ): Effect.fn.Return<RealPathEntry> {
    const cached = cache.get(file);
    if (cached !== undefined) return cached;
    const parentPath = path.dirname(file);
    const parent = parentPath === file ? undefined : yield* resolveEntry(parentPath, links);
    let entry: RealPathEntry;
    if (parent !== undefined && !parent.exists) {
      entry = {
        real: path.join(parent.real, path.basename(file)),
        exists: false,
        cutShort: parent.cutShort,
      };
    } else {
      const real = yield* fs.realPath(file).pipe(Effect.option);
      const target = Option.isSome(real)
        ? Option.none<string>()
        : yield* fs.readLink(file).pipe(Effect.option);
      entry = Option.isSome(real)
        ? { real: real.value, exists: true, cutShort: false }
        : // The kernel resolves a relative target against the link's real parent, and bounds a loop.
          Option.isSome(target) && links < 40
          ? yield* resolveWalk(
              path.isAbsolute(target.value)
                ? target.value
                : `${parent?.real ?? parentPath}${path.sep}${target.value}`,
              links + 1,
            )
          : {
              real: parent === undefined ? file : path.join(parent.real, path.basename(file)),
              exists: false,
              cutShort: Option.isSome(target),
            };
    }
    // An answer reached with link budget already spent may have been cut short by the bound.
    if (links === 0) cache.set(file, entry);
    return entry;
  });
  // The kernel applies `..` to where the links before it lead, so `..` is resolved after them.
  // `path.resolve` would drop the folder before each `..` by its name instead.
  const resolveWalk = Effect.fnUntraced(function* (
    file: string,
    links: number,
  ): Effect.fn.Return<RealPathEntry> {
    const absolute = path.isAbsolute(file) ? file : `${path.resolve(".")}${path.sep}${file}`;
    const segments = absolute.split(/[\\/]+/);
    if (!segments.includes("..")) return yield* resolveEntry(path.resolve(absolute), links);
    const root = path.parse(absolute).root;
    let current = path.resolve(root);
    let cutShort = false;
    for (const segment of absolute.slice(root.length).split(/[\\/]+/)) {
      if (segment === "" || segment === ".") continue;
      if (segment !== "..") {
        current = path.join(current, segment);
        continue;
      }
      const entry = yield* resolveEntry(current, links);
      cutShort ||= entry.cutShort;
      current = path.dirname(entry.real);
    }
    const entry = yield* resolveEntry(current, links);
    return cutShort ? { ...entry, cutShort } : entry;
  });
  const resolve = (file: string) => resolveWalk(file, 0);
  return {
    resolve,
    /** The real path, folded to lower case off Linux, whose file systems usually ignore case. */
    comparable: (file: string) =>
      resolve(file).pipe(
        Effect.map((entry) => (platform === "linux" ? entry.real : entry.real.toLowerCase())),
      ),
  };
});

type RealPathResolver = Effect.Success<ReturnType<typeof makeRealPathResolver>>;

/**
 * The real path of `file`, following symlinks. A path that does not exist yet resolves its
 * nearest existing ancestor and keeps the rest, and a dangling symlink resolves to its target,
 * so the result names what a later write would create.
 */
export const resolveRealPath = Effect.fn("devHome.resolveRealPath")(function* (
  file: string,
): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const resolver = yield* makeRealPathResolver();
  return (yield* resolver.resolve(file)).real;
});

const isWithin = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

/**
 * Whether `folder`, by real path, is a live home, its `userdata` or inside it, or has a `userdata`
 * leading into a live one. Elsewhere inside a live home is fine: this repo's checkouts live under
 * `~/.t3/projects` and `~/.t3/worktrees`. `homes` defaults to {@link liveHomeDirectories}.
 */
export const isLiveDataFolder = Effect.fn("devHome.isLiveDataFolder")(function* (
  folder: string,
  homes?: ReadonlyArray<LiveHome>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const resolver = yield* makeRealPathResolver();
  const userdata = path.join(folder, "userdata");
  // A path the walk cannot follow to its end may lead anywhere, so it counts as live.
  if ((yield* resolver.resolve(folder)).cutShort || (yield* resolver.resolve(userdata)).cutShort) {
    return true;
  }
  const real = yield* resolver.comparable(folder);
  const realUserdata = yield* resolver.comparable(userdata);
  for (const home of homes ?? (yield* liveHomeDirectories())) {
    const liveUserdata = yield* resolver.comparable(path.join(home.path, "userdata"));
    if (
      real === (yield* resolver.comparable(home.path)) ||
      isWithin(path, liveUserdata, real) ||
      isWithin(path, liveUserdata, realUserdata)
    ) {
      return true;
    }
  }
  return false;
});

// Every SQLite file a server start can open in a state folder: the V2 database, the V1 database
// it imports when V2 is missing, and the ownership lock, each with its companions.
const DATABASE_NAMES = ["statev2.sqlite", "state.sqlite", "server-owner.sqlite"] as const;
const DATABASE_FILE_SUFFIXES = ["", "-wal", "-shm", "-journal"] as const;

const databaseFiles = (path: Path.Path, stateDir: string) =>
  DATABASE_NAMES.flatMap((name) =>
    DATABASE_FILE_SUFFIXES.map((suffix) => path.join(stateDir, `${name}${suffix}`)),
  );

/**
 * A test for whether opening, replacing or deleting a file could change a live database: its real
 * path is inside a live `userdata` folder, or it is the same file as one of the live databases or
 * their companions in `userdata` or `dev`, which catches a hard link. It reads the live files once.
 */
const liveDatabaseMatcher = Effect.fn("devHome.liveDatabaseMatcher")(function* (
  homes: ReadonlyArray<LiveHome>,
  resolver: RealPathResolver,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const identity = (candidate: string) =>
    fs.stat(candidate).pipe(
      Effect.map((info) => Option.map(info.ino, (ino) => `${info.dev}:${ino}`)),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  const liveUserdata: Array<string> = [];
  const liveIdentities = new Set<string>();
  for (const home of homes) {
    liveUserdata.push(yield* resolver.comparable(path.join(home.path, "userdata")));
    for (const live of ["userdata", "dev"].flatMap((stateDir) =>
      databaseFiles(path, path.join(home.path, stateDir)),
    )) {
      const liveIdentity = yield* identity(live);
      if (Option.isSome(liveIdentity)) liveIdentities.add(liveIdentity.value);
    }
  }
  return Effect.fn("devHome.matchesLiveDatabase")(function* (file: string) {
    // A path the walk cannot follow to its end may lead to a live database.
    if ((yield* resolver.resolve(file)).cutShort) return true;
    const real = yield* resolver.comparable(file);
    if (liveUserdata.some((userdata) => isWithin(path, userdata, real))) return true;
    // A file that does not exist links to nothing.
    if (!(yield* resolver.resolve(file)).exists) return false;
    const fileIdentity = yield* identity(file);
    return Option.isSome(fileIdentity) && liveIdentities.has(fileIdentity.value);
  });
});

/** {@link liveDatabaseMatcher} for 1 file. `homes` defaults to {@link liveHomeDirectories}. */
export const isLiveDatabaseFile = Effect.fn("devHome.isLiveDatabaseFile")(function* (
  file: string,
  homes?: ReadonlyArray<LiveHome>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const matches = yield* liveDatabaseMatcher(
    homes ?? (yield* liveHomeDirectories()),
    yield* makeRealPathResolver(),
  );
  return yield* matches(file);
});

/** What SQLite opens for `database`: the file and its companions, beside the given name and beside its real path. */
const sqliteFiles = Effect.fn("devHome.sqliteFiles")(function* (
  database: string,
  resolver: RealPathResolver,
) {
  const names = new Set([database, (yield* resolver.resolve(database)).real]);
  return [...names].flatMap((name) => DATABASE_FILE_SUFFIXES.map((suffix) => `${name}${suffix}`));
});

/** {@link isLiveDatabaseFile} over everything SQLite opens for `database`. */
export const isLiveDatabase = Effect.fn("devHome.isLiveDatabase")(function* (
  database: string,
  homes?: ReadonlyArray<LiveHome>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const resolver = yield* makeRealPathResolver();
  const matches = yield* liveDatabaseMatcher(homes ?? (yield* liveHomeDirectories()), resolver);
  for (const file of yield* sqliteFiles(database, resolver)) {
    if (yield* matches(file)) return true;
  }
  return false;
});

/**
 * Whether a server or dev script using `home` as its data folder could open live data: the folder
 * fails {@link isLiveDataFolder}, or a database a start opens in its `userdata`, such as the V1
 * `state.sqlite` it imports, fails {@link isLiveDatabase}.
 */
export const isLiveHome = Effect.fn("devHome.isLiveHome")(function* (
  home: string,
  homes?: ReadonlyArray<LiveHome>,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const liveHomes = homes ?? (yield* liveHomeDirectories());
  if (yield* isLiveDataFolder(home, liveHomes)) return true;
  for (const name of DATABASE_NAMES) {
    if (yield* isLiveDatabase(path.join(home, "userdata", name), liveHomes)) return true;
  }
  return false;
});

/** Why a path counts as T3 Code's data. */
export interface T3CodeDataMatch {
  readonly path: string;
  /** True when the check could not follow the path's symlinks to the end. */
  readonly unresolvedLinks: boolean;
}

/**
 * The T3 Code homes that `file` may be in: the known `homes`, and every folder named `.t3` that
 * directly contains `userdata` on `file` as given or on its real path. The second part finds
 * another account's home under sudo, and a `.t3` that is a symlink, with no lookup of accounts. A
 * repository's own `.t3` folder holds no `userdata`, so it is not a home.
 */
const t3CodeHomesFor = Effect.fn("devHome.t3CodeHomesFor")(function* (
  file: string,
  homes: ReadonlyArray<string>,
  resolver: RealPathResolver,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const found = new Set(homes);
  for (const start of new Set([path.resolve(file), (yield* resolver.resolve(file)).real])) {
    for (let folder = start; ; folder = path.dirname(folder)) {
      const name = path.basename(folder);
      if (
        (platform === "linux" ? name : name.toLowerCase()) === T3_CODE_HOME_DIRECTORY &&
        (yield* fs.exists(path.join(folder, "userdata")).pipe(Effect.orElseSucceed(() => false)))
      ) {
        found.add(folder);
      }
      if (path.dirname(folder) === folder) break;
    }
  }
  const realHomes = new Set<string>();
  for (const home of found) realHomes.add(yield* resolver.comparable(home));
  return realHomes;
});

/**
 * A test for whether a file, by real path, is T3 Code's data: 1 of the T3 Code homes from
 * {@link t3CodeHomesFor}, or inside one but not inside its `projects` or `worktrees` folder. A
 * path whose symlinks the check cannot follow to the end counts too, because it may lead there.
 */
const t3CodeDataMatcher = Effect.fn("devHome.t3CodeDataMatcher")(function* (
  homes: ReadonlyArray<LiveHome>,
  resolver: RealPathResolver,
) {
  const path = yield* Path.Path;
  const t3Homes = homes.filter((home) => home.product === "t3").map((home) => home.path);
  return Effect.fn("devHome.matchesT3CodeData")(function* (
    file: string,
  ): Effect.fn.Return<T3CodeDataMatch | undefined, never, FileSystem.FileSystem | Path.Path> {
    if ((yield* resolver.resolve(file)).cutShort) return { path: file, unresolvedLinks: true };
    const real = yield* resolver.comparable(file);
    for (const realHome of yield* t3CodeHomesFor(file, t3Homes, resolver)) {
      if (!isWithin(path, realHome, real)) continue;
      const [folder, ...rest] = path.relative(realHome, real).split(path.sep);
      if (!(folder !== undefined && CHECKOUT_FOLDERS.includes(folder) && rest.length > 0)) {
        return { path: file, unresolvedLinks: false };
      }
    }
    return undefined;
  });
});

/**
 * A check for many folders at once of whether each is T3 Code's data, by the rules of
 * {@link t3CodeDataMatcher}. It shares 1 resolver, so folders with common parents resolve once.
 */
export const makeT3CodeDataCheck = Effect.fn("devHome.makeT3CodeDataCheck")(function* () {
  const t3Homes = (yield* liveHomeDirectories()).filter((home) => home.product === "t3");
  return yield* t3CodeDataMatcher(t3Homes, yield* makeRealPathResolver());
});

/**
 * The first path where a server would touch T3 Code's data: one of `paths` that is T3 Code's
 * data by {@link t3CodeDataMatcher}, or a SQLite file in one of `stateDirs` that is, or that is a
 * hard link to a T3 Code database file. `homes` defaults to {@link liveHomeDirectories}.
 * `t3CodeHome.ts` has a smaller copy for the service launcher.
 */
export const findT3CodeData = Effect.fn("devHome.findT3CodeData")(function* (
  input: { readonly paths: ReadonlyArray<string>; readonly stateDirs: ReadonlyArray<string> },
  homes?: ReadonlyArray<LiveHome>,
): Effect.fn.Return<T3CodeDataMatch | undefined, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const t3Homes = (homes ?? (yield* liveHomeDirectories())).filter((home) => home.product === "t3");
  // 1 resolver for the whole check: the paths share folders, and each home resolves once.
  const resolver = yield* makeRealPathResolver();
  const isT3CodeData = yield* t3CodeDataMatcher(t3Homes, resolver);
  const isT3CodeDatabase = yield* liveDatabaseMatcher(t3Homes, resolver);
  const checked = new Set<string>();
  for (const folder of input.paths) {
    if (checked.has(folder)) continue;
    checked.add(folder);
    const match = yield* isT3CodeData(folder);
    if (match !== undefined) return match;
  }
  for (const database of new Set(
    input.stateDirs.flatMap((stateDir) => DATABASE_NAMES.map((name) => path.join(stateDir, name))),
  )) {
    for (const file of yield* sqliteFiles(database, resolver)) {
      const match = checked.has(file) ? undefined : yield* isT3CodeData(file);
      if (match !== undefined) return match;
      if (yield* isT3CodeDatabase(file)) return { path: file, unresolvedLinks: false };
    }
  }
  return undefined;
});
