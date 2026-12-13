// @effect-diagnostics nodeBuiltinImport:off - builds real worktree layouts on disk.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

import * as HostProcess from "./HostProcess.ts";

import {
  findT3CodeData,
  isLiveDatabaseFile,
  isLiveDataFolder,
  isLiveHome,
  resolveGitWorktreePath,
  resolveRealPath,
  resolveWorktreeT3Home,
  type LiveHome,
} from "./devHome.ts";
import { symlinksSupported } from "./testing/symlinks.ts";

const makeRepo = (
  kind:
    | "worktree"
    | "checkout"
    | "bare"
    | "submodule"
    | "unreadable-git-file"
    | "bare-repo-worktree"
    | "custom-common-dir-worktree",
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-devhome-"));
      if (kind === "worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
      } else if (kind === "bare-repo-worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /srv/myrepo.git/worktrees/x\n");
      } else if (kind === "custom-common-dir-worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /srv/store/worktrees/x\n");
      } else if (kind === "submodule") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: ../.git/modules/sub\n");
      } else if (kind === "unreadable-git-file") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "not a gitdir pointer\n");
      } else if (kind === "checkout") {
        NodeFS.mkdirSync(NodePath.join(root, ".git"));
      }
      const nested = NodePath.join(root, "apps", "web", "src");
      NodeFS.mkdirSync(nested, { recursive: true });
      return { root, nested };
    }),
    ({ root }) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  );

describe("resolveGitWorktreePath", () => {
  it.effect("finds a worktree root from a nested directory", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("worktree");
      assert.equal(yield* resolveGitWorktreePath(nested), NodePath.resolve(root));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a main checkout as not a linked worktree", () =>
    Effect.gen(function* () {
      const { nested } = yield* makeRepo("checkout");
      assert.equal(yield* resolveGitWorktreePath(nested), undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a submodule as not a linked worktree", () =>
    Effect.gen(function* () {
      const { nested } = yield* makeRepo("submodule");
      assert.equal(yield* resolveGitWorktreePath(nested), undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds a worktree of a bare repository", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("bare-repo-worktree");
      assert.equal(yield* resolveGitWorktreePath(nested), NodePath.resolve(root));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("resolveWorktreeT3Home", () => {
  it.effect("answers with .t3 before the dev runner creates it", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("worktree");
      const home = yield* resolveWorktreeT3Home(nested);
      assert.equal(home, NodePath.join(NodePath.resolve(root), ".ciel"));
      assert.isFalse(NodeFS.existsSync(home ?? ""));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

/** A temporary user home holding a live `.t3` with its `userdata`. */
const makeUserHome = Effect.acquireRelease(
  Effect.sync(() => {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-live-")),
    );
    NodeFS.mkdirSync(NodePath.join(root, "home", ".t3", "userdata"), { recursive: true });
    const homes: ReadonlyArray<LiveHome> = [
      { product: "t3", path: NodePath.join(root, "home", ".t3") },
    ];
    return { root, live: NodePath.join(root, "home", ".t3"), homes };
  }),
  ({ root }) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
);

describe.skipIf(!symlinksSupported)("resolveRealPath", () => {
  it.effect(
    "follows a symlinked ancestor and a dangling symlink to what a write would create",
    () =>
      Effect.gen(function* () {
        const { root, live } = yield* makeUserHome;
        NodeFS.symlinkSync(live, NodePath.join(root, "link"));
        assert.equal(
          yield* resolveRealPath(NodePath.join(root, "link", "userdata", "new", "file")),
          NodePath.join(live, "userdata", "new", "file"),
        );
        NodeFS.symlinkSync(
          NodePath.join(live, "userdata", "missing.sqlite"),
          NodePath.join(root, "dangling"),
        );
        assert.equal(
          yield* resolveRealPath(NodePath.join(root, "dangling")),
          NodePath.join(live, "userdata", "missing.sqlite"),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("resolves a dangling link's relative target against its real parent", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      NodeFS.mkdirSync(NodePath.join(live, "projects"));
      NodeFS.symlinkSync(NodePath.join(live, "projects"), NodePath.join(root, "link"));
      NodeFS.symlinkSync(
        NodePath.join("..", "userdata", "statev2.sqlite"),
        NodePath.join(live, "projects", "dangling"),
      );
      const dangling = NodePath.join(root, "link", "dangling");
      assert.equal(
        yield* resolveRealPath(dangling),
        NodePath.join(live, "userdata", "statev2.sqlite"),
      );
      assert.isTrue(yield* isLiveDatabaseFile(dangling, homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("isLiveDataFolder", () => {
  it.effect(
    "refuses the live home and its userdata, and allows other folders inside the home",
    () =>
      Effect.gen(function* () {
        const { live, homes } = yield* makeUserHome;
        for (const folder of [
          live,
          NodePath.join(live, "userdata"),
          NodePath.join(live, "userdata", "x"),
        ]) {
          assert.isTrue(yield* isLiveDataFolder(folder, homes), folder);
        }
        const checkoutHome = NodePath.join(live, "worktrees", "project-2", "wt", ".ciel");
        assert.isFalse(yield* isLiveDataFolder(checkoutHome, homes));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("isLiveDatabaseFile", () => {
  it.effect("refuses a hard link to the live database", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const database = NodePath.join(live, "userdata", "statev2.sqlite");
      NodeFS.writeFileSync(database, "");
      const copy = NodePath.join(root, "copy.sqlite");
      NodeFS.linkSync(database, copy);
      assert.isTrue(yield* isLiveDatabaseFile(copy, homes));
      assert.isFalse(yield* isLiveDatabaseFile(NodePath.join(root, "other.sqlite"), homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("isLiveHome and the V1 database", () => {
  it.effect("refuses a home whose state.sqlite or its journal is a live file", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const liveDatabase = NodePath.join(live, "userdata", "state.sqlite");
      NodeFS.writeFileSync(liveDatabase, "");
      NodeFS.writeFileSync(`${liveDatabase}-journal`, "");
      const scratch = NodePath.join(root, "scratch");
      const database = NodePath.join(scratch, "userdata", "state.sqlite");
      NodeFS.mkdirSync(NodePath.dirname(database), { recursive: true });
      NodeFS.linkSync(liveDatabase, database);
      assert.isTrue(yield* isLiveHome(scratch, homes));
      NodeFS.rmSync(database);
      assert.isFalse(yield* isLiveHome(scratch, homes));

      const journal = NodePath.join(root, "copy.sqlite-journal");
      NodeFS.linkSync(`${liveDatabase}-journal`, journal);
      assert.isTrue(yield* isLiveDatabaseFile(journal, homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

/**
 * The folder and its 2 state folders. `resolveBaseDir` also passes every path the server derives,
 * which this package cannot compute.
 */
const serverLayout = (baseDir: string) => {
  const stateDirs = ["userdata", "dev"].map((name) => NodePath.join(baseDir, name));
  return { paths: [baseDir, ...stateDirs], stateDirs };
};

/** The path {@link findT3CodeData} refuses, or undefined. */
const foundPath = (...args: Parameters<typeof findT3CodeData>) =>
  findT3CodeData(...args).pipe(Effect.map((match) => match?.path));

describe("findT3CodeData", () => {
  it.effect("refuses T3 Code's home and what is inside it, except checkouts", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      for (const baseDir of [
        live,
        NodePath.join(live, "userdata", "x"),
        NodePath.join(live, "runtime"),
        NodePath.join(live, "projects"),
      ]) {
        assert.equal(yield* foundPath(serverLayout(baseDir), homes), baseDir);
      }
      for (const baseDir of [
        NodePath.join(live, "projects", "project-2", ".ciel"),
        NodePath.join(live, "worktrees", "project-2", "wt", ".ciel"),
        NodePath.join(root, "scratch"),
      ]) {
        assert.isUndefined(yield* foundPath(serverLayout(baseDir), homes), baseDir);
      }
      // Ciel's own live home is the dev tools' concern, not this check's.
      const ciel = NodePath.join(root, "home", ".ciel");
      assert.isUndefined(
        yield* foundPath(serverLayout(ciel), [...homes, { product: "ciel", path: ciel }]),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("folds case off Linux, also for the checkout folders", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const checkout = NodePath.join(live, "Projects", "project-2", ".ciel");
      // The host-platform calls need a case-sensitive file system, and NTFS reads `.T3` as `.t3`.
      const caseSensitiveHost = HostProcess.Platform.defaultValue() !== "win32";
      if (caseSensitiveHost) {
        assert.equal(yield* foundPath(serverLayout(checkout), homes), checkout);
      }
      assert.isUndefined(
        yield* foundPath(serverLayout(checkout), homes).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
        ),
      );
      const home = NodePath.join(root, "home", ".T3");
      if (caseSensitiveHost) assert.isUndefined(yield* foundPath(serverLayout(home), homes));
      assert.equal(
        yield* foundPath(serverLayout(home), homes).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
        ),
        home,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a hard link to a T3 Code database or ownership lock", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const scratch = NodePath.join(root, "scratch");
      for (const [stateDir, name, liveStateDir] of [
        ["userdata", "statev2.sqlite-wal", "userdata"],
        ["dev", "state.sqlite", "userdata"],
        ["userdata", "server-owner.sqlite", "userdata"],
        ["userdata", "statev2.sqlite", "dev"],
      ] as const) {
        const liveFile = NodePath.join(live, liveStateDir, name);
        NodeFS.mkdirSync(NodePath.dirname(liveFile), { recursive: true });
        NodeFS.writeFileSync(liveFile, "");
        const file = NodePath.join(scratch, stateDir, name);
        NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFS.linkSync(liveFile, file);
        assert.equal(yield* foundPath(serverLayout(scratch), homes), file);
        NodeFS.rmSync(file);
      }
      assert.isUndefined(yield* foundPath(serverLayout(scratch), homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.skipIf(!symlinksSupported)("findT3CodeData through symlinks", () => {
  it.effect(
    "refuses a 40-link chain into T3 Code's home, and a longer chain it cannot follow to the end",
    () =>
      Effect.gen(function* () {
        const { root, live, homes } = yield* makeUserHome;
        const link = (index: number) => NodePath.join(root, `link-${index}`);
        NodeFS.symlinkSync(NodePath.join(live, "userdata", "missing"), link(40));
        for (let index = 39; index >= 1; index -= 1)
          NodeFS.symlinkSync(link(index + 1), link(index));
        assert.equal(yield* foundPath({ paths: [link(1)], stateDirs: [] }, homes), link(1));
        // 41 links: the walk stops there, so where the path ends is unknown.
        const longer = NodePath.join(root, "longer");
        NodeFS.symlinkSync(link(1), longer);
        assert.deepEqual(
          yield* findT3CodeData({ paths: [longer, link(1)], stateDirs: [] }, homes),
          {
            path: longer,
            unresolvedLinks: true,
          },
        );
        // The dev tools' checks count it as live too.
        assert.isTrue(yield* isLiveDataFolder(longer, homes));
        assert.isTrue(yield* isLiveDatabaseFile(longer, homes));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a data folder or a V1 or V2 database that links into T3 Code's home", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const linkedHome = NodePath.join(root, "linked-home");
      NodeFS.symlinkSync(live, linkedHome);
      assert.equal(yield* foundPath(serverLayout(linkedHome), homes), linkedHome);
      const dangling = NodePath.join(root, "dangling-home");
      NodeFS.symlinkSync(NodePath.join(live, "missing"), dangling);
      assert.equal(yield* foundPath(serverLayout(dangling), homes), dangling);

      const scratch = NodePath.join(root, "scratch");
      NodeFS.mkdirSync(scratch);
      const userdata = NodePath.join(scratch, "userdata");
      NodeFS.symlinkSync(NodePath.join(live, "userdata"), userdata);
      assert.equal(yield* foundPath(serverLayout(scratch), homes), userdata);
      NodeFS.rmSync(userdata);

      NodeFS.mkdirSync(userdata);
      for (const [name, target] of [
        ["statev2.sqlite", NodePath.join(live, "userdata", "statev2.sqlite")],
        // Outside T3 Code's userdata, but still its data.
        ["state.sqlite", NodePath.join(live, "backup", "state.sqlite")],
      ] as const) {
        const database = NodePath.join(userdata, name);
        NodeFS.symlinkSync(target, database);
        assert.equal(yield* foundPath(serverLayout(scratch), homes), database);
        NodeFS.rmSync(database);
      }
      assert.isUndefined(yield* foundPath(serverLayout(scratch), homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("findT3CodeData and another account's home", () => {
  it.effect(
    "finds a .t3 that holds userdata on the path, also when the known homes are root's",
    () =>
      Effect.gen(function* () {
        const { root } = yield* makeUserHome;
        const rootHomes: ReadonlyArray<LiveHome> = [
          { product: "t3", path: NodePath.join(root, "root", ".t3") },
        ];
        const alice = NodePath.join(root, "alice", ".t3");
        NodeFS.mkdirSync(NodePath.join(alice, "userdata"), { recursive: true });
        const userdata = NodePath.join(alice, "userdata");
        assert.equal(yield* foundPath({ paths: [userdata], stateDirs: [] }, rootHomes), userdata);
        // A repository's own `.t3` holds no userdata, so a checkout inside it stays allowed.
        const checkout = NodePath.join(alice, "projects", "repo", ".t3", "scratch", ".ciel");
        NodeFS.mkdirSync(checkout, { recursive: true });
        assert.isUndefined(yield* foundPath(serverLayout(checkout), rootHomes));
        // A `.t3` without userdata is no home.
        const other = NodePath.join(root, "srv", ".t3", "ciel");
        NodeFS.mkdirSync(other, { recursive: true });
        assert.isUndefined(yield* foundPath(serverLayout(other), rootHomes));
        NodeFS.mkdirSync(NodePath.join(root, "srv", ".t3", "userdata"));
        assert.equal(yield* foundPath(serverLayout(other), rootHomes), other);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "finds a .t3 that is a symlink to a folder of another name",
    () =>
      Effect.gen(function* () {
        const { root } = yield* makeUserHome;
        const data = NodePath.join(root, "t3-data");
        NodeFS.mkdirSync(NodePath.join(data, "userdata"), { recursive: true });
        const alice = NodePath.join(root, "alice");
        NodeFS.mkdirSync(alice);
        NodeFS.symlinkSync(data, NodePath.join(alice, ".t3"));
        for (const folder of [
          NodePath.join(alice, ".t3"),
          NodePath.join(alice, ".t3", "userdata"),
        ]) {
          assert.equal(yield* foundPath({ paths: [folder], stateDirs: [] }, []), folder);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.skipIf(!symlinksSupported)("findT3CodeData and ..", () => {
  it.effect("applies .. to where the links before it lead, as the file system does", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      NodeFS.mkdirSync(NodePath.join(live, "userdata", "sub"));
      NodeFS.symlinkSync(NodePath.join(live, "userdata", "sub"), NodePath.join(root, "hop"));
      // By name this is `<root>/trace`. The file system opens `userdata/trace` in T3 Code's home.
      const trace = `${NodePath.join(root, "hop")}${NodePath.sep}..${NodePath.sep}trace`;
      assert.equal(yield* resolveRealPath(trace), NodePath.join(live, "userdata", "trace"));
      assert.equal(yield* foundPath({ paths: [trace], stateDirs: [] }, homes), trace);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.skipIf(!symlinksSupported)("isLiveHome", () => {
  it.effect("refuses a home whose database companions lead to live files", () =>
    Effect.gen(function* () {
      const { root, live, homes } = yield* makeUserHome;
      const liveDatabase = NodePath.join(live, "userdata", "statev2.sqlite");
      NodeFS.writeFileSync(`${liveDatabase}-wal`, "");
      const scratch = NodePath.join(root, "scratch");
      const database = NodePath.join(scratch, "userdata", "statev2.sqlite");
      NodeFS.mkdirSync(NodePath.dirname(database), { recursive: true });
      assert.isFalse(yield* isLiveHome(scratch, homes));

      // SQLite keeps the -wal beside the real file, not beside the link.
      const realDatabase = NodePath.join(root, "real.sqlite");
      NodeFS.writeFileSync(realDatabase, "");
      NodeFS.symlinkSync(realDatabase, database);
      NodeFS.linkSync(`${liveDatabase}-wal`, `${realDatabase}-wal`);
      assert.isTrue(yield* isLiveHome(scratch, homes));

      NodeFS.rmSync(`${realDatabase}-wal`);
      assert.isFalse(yield* isLiveHome(scratch, homes));
      NodeFS.symlinkSync(`${liveDatabase}-journal`, `${database}-journal`);
      assert.isTrue(yield* isLiveHome(scratch, homes));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
