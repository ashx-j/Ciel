import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { PROJECT_TRACKED_FOLDERS_MAX, type AgentSessionProjectCandidate } from "@t3tools/contracts";
import { AccountHomeDirectory } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readT3CodeProjects, withT3CodeProjects } from "./t3CodeProjects.ts";

interface StoredProject {
  readonly title: string;
  readonly root: string;
  readonly archived?: boolean;
  readonly deleted?: boolean;
  readonly trackedFolders?: string;
}

/** A user home with a T3 Code database in WAL mode, as a running T3 Code leaves it. */
const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "ciel-t3-import-" }));
  yield* fs.makeDirectory(path.join(home, ".t3", "userdata"), { recursive: true });
  const databasePath = path.join(home, ".t3", "userdata", "statev2.sqlite");
  const folder = (...segments: ReadonlyArray<string>) =>
    fs
      .makeDirectory(path.join(home, ...segments), { recursive: true })
      .pipe(Effect.as(path.join(home, ...segments)));
  const writeProjects = (projects: ReadonlyArray<StoredProject>) =>
    Effect.sync(() => {
      const database = new NodeSqlite.DatabaseSync(databasePath);
      try {
        database.exec(`PRAGMA journal_mode = WAL;
          CREATE TABLE projection_projects (
            project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
            scripts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            deleted_at TEXT, archived_at TEXT, tracked_folders_json TEXT NOT NULL DEFAULT '[]')`);
        const insert = database.prepare(
          `INSERT INTO projection_projects VALUES (?, ?, ?, '[]', 'now', 'now', ?, ?, ?)`,
        );
        projects.forEach((project, index) =>
          insert.run(
            `project-${index}`,
            project.title,
            project.root,
            project.deleted ? "2026-12-01T00:00:00.000Z" : null,
            project.archived ? "2026-12-01T00:00:00.000Z" : null,
            project.trackedFolders ?? "[]",
          ),
        );
      } finally {
        database.close();
      }
    });
  return { home, databasePath, folder, writeProjects };
});

const inHome =
  (home: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(AccountHomeDirectory, home),
    );

it.layer(NodeServices.layer)("t3CodeProjects", (it) => {
  it.effect("offers the projects Ciel can add and leaves T3 Code's own folders out", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home, folder, writeProjects } = yield* makeHome;
      const app = yield* folder("code", "app");
      const docs = yield* folder("code", "docs");
      const managed = yield* folder(".t3", "projects", "cloned");
      const scratch = yield* folder(".t3", "scratch");
      // `link/../..` is the home on disk but T3 Code's userdata by the path's text.
      yield* folder("userdata");
      const fs = yield* FileSystem.FileSystem;
      yield* fs.symlink(yield* folder("deep", "er"), path.join(home, ".t3", "projects", "link"));
      yield* writeProjects([
        {
          title: "App",
          root: "~/code/app",
          trackedFolders: JSON.stringify([
            { path: docs, name: "Docs" },
            { path: path.join(app, "packages", "lib"), name: "lib", discovered: true },
            { path: path.join(home, "gone"), name: "Gone" },
            { path: app, name: "Self" },
            { nonsense: true },
          ]),
        },
        { title: "Cloned", root: managed, archived: true },
        { title: "No project", root: scratch },
        {
          title: "Sneaky",
          root: path.join(home, ".t3", "projects", "link", "..", "..", "userdata"),
        },
        { title: "Removed", root: docs, deleted: true },
        { title: "Missing", root: path.join(home, "missing") },
        { title: "Bad folders", root: docs, trackedFolders: "{not json" },
      ]);

      const projects = yield* inHome(home)(readT3CodeProjects());

      assert.deepStrictEqual(projects, [
        {
          title: "App",
          workspaceRoot: app,
          archived: false,
          trackedFolders: [{ path: docs, name: "Docs" }],
        },
        { title: "Cloned", workspaceRoot: managed, archived: true, trackedFolders: [] },
        { title: "Bad folders", workspaceRoot: docs, archived: false, trackedFolders: [] },
      ]);
    }),
  );

  it.effect("keeps no more folders than a Ciel project can hold", () =>
    Effect.gen(function* () {
      const { home, folder, writeProjects } = yield* makeHome;
      const folders = yield* Effect.forEach(
        Array.from({ length: PROJECT_TRACKED_FOLDERS_MAX + 2 }, (_, index) => `extra-${index}`),
        (name) => folder(name),
      );
      yield* writeProjects([
        {
          title: "App",
          root: yield* folder("app"),
          trackedFolders: JSON.stringify(folders.map((path) => ({ path, name: "Extra" }))),
        },
      ]);

      const [project] = yield* inHome(home)(readT3CodeProjects());
      assert.strictEqual(project?.trackedFolders.length, PROJECT_TRACKED_FOLDERS_MAX);
    }),
  );

  it.effect("reads without writing while T3 Code holds an open transaction", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, databasePath, folder, writeProjects } = yield* makeHome;
      yield* writeProjects([{ title: "App", root: yield* folder("app") }]);
      const before = yield* fs.readFile(databasePath);
      const writer = new NodeSqlite.DatabaseSync(databasePath);
      writer.exec("BEGIN IMMEDIATE; UPDATE projection_projects SET title = 'Renamed'");
      try {
        const projects = yield* inHome(home)(readT3CodeProjects());
        assert.deepStrictEqual(
          projects.map((project) => project.title),
          ["App"],
        );
      } finally {
        writer.exec("ROLLBACK");
        writer.close();
      }
      assert.deepStrictEqual(yield* fs.readFile(databasePath), before);
    }),
  );

  it.effect("offers nothing when T3 Code's table has a shape Ciel does not know", () =>
    Effect.gen(function* () {
      const { home, databasePath, folder } = yield* makeHome;
      yield* folder("app");
      const database = new NodeSqlite.DatabaseSync(databasePath);
      database.exec("CREATE TABLE projection_projects (project_id TEXT, name TEXT)");
      database.close();

      assert.deepStrictEqual(yield* inHome(home)(readT3CodeProjects()), []);
    }),
  );

  it.effect("merges T3 Code's projects into the scan by real path, at T3 Code's path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { home, folder } = yield* makeHome;
      const app = yield* folder("app");
      const added = yield* folder("added");
      const fresh = yield* folder("fresh");
      const appLink = path.join(home, "app-link");
      yield* fs.symlink(app, appLink);
      const scanned: AgentSessionProjectCandidate = {
        path: appLink,
        title: "app-link",
        sources: ["codex"],
        threadCount: 4,
        lastActiveAt: null,
        alreadyImported: false,
      };
      const t3 = (title: string, workspaceRoot: string, archived = false) => ({
        title,
        workspaceRoot,
        archived,
        trackedFolders: [],
      });

      const freshGit = { remoteKey: "github.com/acme/fresh", repository: "acme/fresh" };
      const asked: Array<ReadonlyArray<string>> = [];

      const result = yield* inHome(home)(
        withT3CodeProjects(
          { candidates: [scanned], scannedAt: "2026-12-17T00:00:00.000Z" },
          [t3("App", app), t3("Added", added), t3("Old fresh", fresh, true), t3("Fresh", fresh)],
          [{ workspaceRoot: added }],
          (directories) => {
            asked.push(directories);
            return Effect.succeed(new Map([[fresh, freshGit]]));
          },
        ),
      );

      assert.deepStrictEqual(asked, [[fresh]], "only a project the scan did not find is looked up");
      assert.deepStrictEqual(result.candidates, [
        { ...scanned, path: app, title: "App", t3Code: { archived: false, trackedFolders: [] } },
        {
          path: fresh,
          title: "Fresh",
          sources: [],
          threadCount: 0,
          lastActiveAt: null,
          alreadyImported: false,
          git: freshGit,
          t3Code: { archived: false, trackedFolders: [] },
        },
      ]);
    }),
  );
});

it.live("offers nothing, after a short retry, while T3 Code holds an exclusive lock", () =>
  Effect.gen(function* () {
    const { home, databasePath, folder, writeProjects } = yield* makeHome;
    yield* writeProjects([{ title: "App", root: yield* folder("app") }]);
    const writer = new NodeSqlite.DatabaseSync(databasePath);
    writer.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    try {
      assert.deepStrictEqual(yield* inHome(home)(readT3CodeProjects()), []);
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
