import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runSqliteState } from "./t3-sqlite-state.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { AccountHomeDirectory } from "@t3tools/shared/devHome";

const createFixtureDatabase = Effect.fn("createSqliteStateFixtureDatabase")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE fixtures (id INTEGER PRIMARY KEY, label TEXT NOT NULL)`;
    yield* sql`INSERT INTO fixtures (id, label) VALUES (1, 'existing')`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
});

it.layer(NodeServices.layer)("t3-sqlite-state", (it) => {
  it.effect("enables checkpoint_fullfsync on its direct connection", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-fsync-" });
      yield* createFixtureDatabase(baseDir);

      const result = yield* runSqliteState({
        operation: "query",
        baseDir,
        sql: "PRAGMA checkpoint_fullfsync",
      });

      assert.equal(result.operation, "query");
      if (result.operation === "query") {
        assert.deepStrictEqual(result.rows, [{ checkpoint_fullfsync: 1 }]);
      }
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "backs up isolated state before writes and refuses the shared home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-exec-" });
        yield* createFixtureDatabase(baseDir);

        const mutation = yield* runSqliteState({
          operation: "exec",
          baseDir,
          sql: "INSERT INTO fixtures (id, label) VALUES (2, 'seeded')",
        });
        assert.equal(mutation.operation, "exec");
        if (mutation.operation === "exec" && (yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fs.stat(mutation.backup)).mode & 0o777, 0o600);
        }

        const error = yield* runSqliteState(
          {
            operation: "exec",
            baseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(error._tag, "SqliteStateSharedHomeMutationError");

        const aliasParent = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-sqlite-state-alias-",
        });
        const aliasBaseDir = path.join(aliasParent, "shared-home-alias");
        yield* fs.symlink(baseDir, aliasBaseDir);
        const aliasError = yield* runSqliteState(
          {
            operation: "exec",
            baseDir: aliasBaseDir,
            sql: "DELETE FROM fixtures",
          },
          { sharedHome: baseDir },
        ).pipe(Effect.flip);
        assert.equal(aliasError._tag, "SqliteStateSharedHomeMutationError");
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "refuses a scratch folder whose database leads into the shared userdata",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sharedHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-live-" });
        yield* createFixtureDatabase(sharedHome);
        const live = path.join(sharedHome, "userdata", "statev2.sqlite");

        const linkedUserdata = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-a-" });
        yield* fs.symlink(path.dirname(live), path.join(linkedUserdata, "userdata"));
        const linkedFile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-b-" });
        yield* fs.makeDirectory(path.join(linkedFile, "userdata"));
        yield* fs.symlink(live, path.join(linkedFile, "userdata", "statev2.sqlite"));
        const hardLinked = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-c-" });
        yield* fs.makeDirectory(path.join(hardLinked, "userdata"));
        yield* fs.link(live, path.join(hardLinked, "userdata", "statev2.sqlite"));

        for (const baseDir of [linkedUserdata, linkedFile, hardLinked]) {
          const error = yield* runSqliteState(
            { operation: "exec", baseDir, sql: "DELETE FROM fixtures" },
            { sharedHome },
          ).pipe(Effect.flip);
          assert.equal(error._tag, "SqliteStateSharedHomeMutationError", baseDir);
        }
        // Ciel's own live home may be read.
        const result = yield* runSqliteState(
          {
            operation: "query",
            baseDir: sharedHome,
            sql: "SELECT COUNT(*) AS n FROM fixtures",
          },
          { sharedHome },
        );
        assert.equal(result.operation, "query");
        if (result.operation === "query") assert.deepStrictEqual(result.rows, [{ n: 1 }]);
        assert.deepStrictEqual(
          (yield* fs.readDirectory(path.dirname(live))).filter((name) => name.includes("backup")),
          [],
        );
      }),
  );

  it.effect("refuses to query T3 Code's live home, by any path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userHome = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-state-user-" }),
      );
      const t3Home = path.join(userHome, ".t3");
      yield* createFixtureDatabase(t3Home);
      const hardLinked = path.join(userHome, "scratch");
      yield* fs.makeDirectory(path.join(hardLinked, "userdata"), { recursive: true });
      yield* fs.link(
        path.join(t3Home, "userdata", "statev2.sqlite"),
        path.join(hardLinked, "userdata", "statev2.sqlite"),
      );

      for (const baseDir of [t3Home, hardLinked]) {
        const error = yield* runSqliteState({
          operation: "query",
          baseDir,
          sql: "SELECT COUNT(*) AS n FROM fixtures",
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, userHome),
          Effect.provideService(AccountHomeDirectory, userHome),
          Effect.flip,
        );
        assert.equal(error._tag, "SqliteStateT3HomeError", baseDir);
      }
    }),
  );
});
