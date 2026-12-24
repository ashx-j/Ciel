import * as NodeSqlite from "node:sqlite";

import {
  PROJECT_TRACKED_FOLDERS_MAX,
  ProjectTrackedFolder,
  type AgentSessionProjectCandidate,
  type AgentSessionScanResult,
  type AgentSessionT3CodeProject,
  type OrchestrationProjectShell,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { T3_CODE_HOME_DIRECTORY } from "@t3tools/shared/cielIdentity";
import { makeT3CodeDataCheck } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

interface T3CodeProject extends AgentSessionT3CodeProject {
  readonly title: string;
  readonly workspaceRoot: string;
}

class T3CodeProjectsReadError extends Schema.TaggedError<T3CodeProjectsReadError>()(
  "T3CodeProjectsReadError",
  { databasePath: Schema.String, busy: Schema.Boolean, cause: Schema.Defect() },
) {}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const isBusy = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "errcode" in cause &&
  // Extended codes keep the primary code in the low byte.
  [SQLITE_BUSY, SQLITE_LOCKED].includes(Number(cause.errcode) & 0xff);

const REQUIRED_COLUMNS = ["title", "workspace_root", "deleted_at"];

const ProjectRow = Schema.Struct({
  title: Schema.String,
  workspace_root: Schema.String,
  archived_at: Schema.NullOr(Schema.String),
  tracked_folders_json: Schema.NullOr(Schema.String),
});
const decodeProjectRow = Schema.decodeUnknownOption(ProjectRow);
const decodeTrackedFolder = Schema.decodeUnknownOption(ProjectTrackedFolder);

/**
 * One read of T3 Code's live database. The connection is read-only and closes before this returns,
 * so it never holds back T3 Code's checkpoints. Columns added after migration 005 are optional, so an
 * older T3 Code still reads.
 */
const selectProjectRows = (databasePath: string): ReadonlyArray<unknown> => {
  const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const columns = new Set(
      database
        .prepare("PRAGMA table_info(projection_projects)")
        .all()
        .map((column) => column.name),
    );
    const missing = REQUIRED_COLUMNS.filter((column) => !columns.has(column));
    if (missing.length > 0) {
      throw new Error(`projection_projects lacks ${missing.join(", ")}`);
    }
    const optional = (column: string) => (columns.has(column) ? column : `NULL AS ${column}`);
    return database
      .prepare(
        `SELECT title, workspace_root, ${optional("archived_at")}, ${optional("tracked_folders_json")}
         FROM projection_projects WHERE deleted_at IS NULL ORDER BY rowid`,
      )
      .all();
  } finally {
    database.close();
  }
};

const parseTrackedFolders = (json: string | null) => {
  if (json === null) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * The projects of a T3 Code on this machine that Ciel can add: their folders exist, and none is T3
 * Code's own data, such as its scratch folder. Checkouts in its `projects` and `worktrees` folders
 * count. Folders T3 Code found inside a project are left out, because Ciel finds them again. Any
 * failure to read yields no projects, so the rest of the scan still shows.
 */
export const readT3CodeProjects = Effect.fn("t3CodeProjects.read")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const databasePath = path.join(homeDir, T3_CODE_HOME_DIRECTORY, "userdata", "statev2.sqlite");
  if (!(yield* fileSystem.exists(databasePath).pipe(Effect.orElseSucceed(() => false)))) return [];

  const rows = yield* Effect.try({
    try: () => selectProjectRows(databasePath),
    catch: (cause) => new T3CodeProjectsReadError({ databasePath, busy: isBusy(cause), cause }),
  }).pipe(
    // T3 Code takes an exclusive lock only for maintenance, so a short wait usually gets through.
    Effect.retry({
      times: 2,
      schedule: Schedule.spaced(Duration.millis(150)),
      while: (error) => error.busy,
    }),
    Effect.catch((error) =>
      Effect.logWarning("Could not read T3 Code's projects", error).pipe(Effect.as([])),
    ),
  );

  const isT3CodeData = yield* makeT3CodeDataCheck();
  // Checks the path Ciel will store, so `..` after a symlink cannot lead the check elsewhere.
  const usableFolder = Effect.fn("t3CodeProjects.usableFolder")(function* (stored: string) {
    const expanded = expandHomePath(stored.trim(), homeDir);
    if (!path.isAbsolute(expanded)) return null;
    const folder = path.resolve(expanded);
    const info = yield* fileSystem.stat(folder).pipe(Effect.option);
    if (info._tag === "None" || info.value.type !== "Directory") return null;
    if ((yield* isT3CodeData(folder)) !== undefined) return null;
    return folder;
  });

  const projects: Array<T3CodeProject> = [];
  for (const row of rows) {
    const decoded = decodeProjectRow(row);
    if (decoded._tag === "None") continue;
    const { title, workspace_root, archived_at, tracked_folders_json } = decoded.value;
    const workspaceRoot = yield* usableFolder(workspace_root);
    if (workspaceRoot === null) continue;
    const seen = new Set([normalizeProjectPathForComparison(workspaceRoot)]);
    const trackedFolders: Array<{ path: string; name: string }> = [];
    for (const entry of parseTrackedFolders(tracked_folders_json)) {
      if (trackedFolders.length === PROJECT_TRACKED_FOLDERS_MAX) break;
      const folder = decodeTrackedFolder(entry);
      if (folder._tag === "None" || folder.value.discovered === true) continue;
      const folderPath = yield* usableFolder(folder.value.path);
      if (folderPath === null || seen.has(normalizeProjectPathForComparison(folderPath))) continue;
      seen.add(normalizeProjectPathForComparison(folderPath));
      trackedFolders.push({ path: folderPath, name: folder.value.name });
    }
    projects.push({
      title: title.trim() || path.basename(workspaceRoot),
      workspaceRoot,
      archived: archived_at !== null,
      trackedFolders,
    });
  }
  return projects;
});

/**
 * Adds T3 Code's projects to a scan, matched by real path. A new project takes T3 Code's path, the
 * one its folders were checked against; an existing Ciel project keeps its own, and is left out
 * when it has no agent history to import. Of 2 T3 Code projects on 1 folder, the active one wins.
 */
export const withT3CodeProjects = Effect.fn("t3CodeProjects.merge")(function* (
  scan: AgentSessionScanResult,
  projects: ReadonlyArray<T3CodeProject>,
  cielProjects: ReadonlyArray<Pick<OrchestrationProjectShell, "workspaceRoot">>,
) {
  if (projects.length === 0) return scan;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const identity = Effect.fn("t3CodeProjects.identity")(function* (folder: string) {
    const resolved = path.resolve(expandHomePath(folder, homeDir));
    const real = yield* fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
    return normalizeProjectPathForComparison(real);
  });

  const byFolder = new Map<string, T3CodeProject>();
  for (const project of projects) {
    const key = yield* identity(project.workspaceRoot);
    const existing = byFolder.get(key);
    if (existing === undefined || (existing.archived && !project.archived)) {
      byFolder.set(key, project);
    }
  }

  const candidates: Array<AgentSessionProjectCandidate> = [];
  for (const candidate of scan.candidates) {
    const key = yield* identity(candidate.path);
    const project = byFolder.get(key);
    if (project === undefined) {
      candidates.push(candidate);
      continue;
    }
    byFolder.delete(key);
    candidates.push({
      ...candidate,
      ...(candidate.alreadyImported ? {} : { path: project.workspaceRoot }),
      title: project.title,
      t3Code: { archived: project.archived, trackedFolders: project.trackedFolders },
    });
  }

  const cielFolders = new Set<string>();
  for (const project of cielProjects) {
    cielFolders.add(yield* identity(project.workspaceRoot));
  }
  for (const [key, project] of byFolder) {
    if (cielFolders.has(key)) continue;
    candidates.push({
      path: project.workspaceRoot,
      title: project.title,
      sources: [],
      threadCount: 0,
      lastActiveAt: null,
      alreadyImported: false,
      t3Code: { archived: project.archived, trackedFolders: project.trackedFolders },
    });
  }
  return { ...scan, candidates };
});

/**
 * Gives each candidate the repository identity its project would get, so a client can count the
 * checkouts on several machines the way the sidebar groups them.
 */
export const withRepositoryIdentities = (
  scan: AgentSessionScanResult,
  resolve: (cwd: string) => Effect.Effect<RepositoryIdentity | null>,
) =>
  Effect.forEach(
    scan.candidates,
    (candidate) =>
      resolve(candidate.path).pipe(
        Effect.map((repositoryIdentity) => ({ ...candidate, repositoryIdentity })),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map((candidates) => ({ ...scan, candidates })));
