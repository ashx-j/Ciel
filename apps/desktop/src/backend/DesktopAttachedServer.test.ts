import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAttachedServer from "./DesktopAttachedServer.ts";

const owner = { pid: process.pid, port: 4773, origin: "http://127.0.0.1:4773" };

// The home's server holds the lock and records itself; whatever listens on the port answers.
const searchHome = (input: {
  readonly answeredEnvironmentId: string;
  readonly lockHeld?: boolean;
  readonly quitting?: boolean;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-desktop-attach-" });
    const userdata = `${home}/userdata`;
    yield* fs.makeDirectory(userdata, { recursive: true });
    // In memory, so every wait in the search runs on the test clock.
    const path = yield* Path.Path;
    const files = new Map([
      [path.join(userdata, "environment-id"), "home-environment\n"],
      [path.join(userdata, "server-runtime.json"), JSON.stringify(owner)],
    ]);
    const lock = new NodeSqlite.DatabaseSync(`${userdata}/server-owner.sqlite`);
    if (input.lockHeld !== false) lock.exec("BEGIN EXCLUSIVE;");
    const fiber = yield* Effect.gen(function* () {
      if (input.quitting) yield* Ref.set((yield* DesktopState.DesktopState).quitting, true);
      return yield* DesktopAttachedServer.findHomeServer;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          DesktopEnvironment.layer({
            dirname: "/repo/apps/desktop/src",
            homeDirectory: home,
            platform: "linux",
            processArch: "x64",
            appVersion: "0.0.0",
            appPath: "/repo",
            isPackaged: true,
            resourcesPath: "/missing/resources",
            runningUnderArm64Translation: false,
          }).pipe(
            Layer.provide(
              Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ CIEL_HOME: home })),
            ),
          ),
          DesktopState.layer,
          FileSystem.layerNoop({
            readFileString: (path) => Effect.fromNullishOr(files.get(path)).pipe(Effect.orDie),
          }),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ environmentId: input.answeredEnvironmentId })),
                ),
              ),
            ),
          ),
        ),
      ),
      Effect.forkChild,
    );
    yield* TestClock.adjust("4 minutes");
    const search = yield* Fiber.join(fiber);
    lock.close();
    return search;
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopAttachedServer.findHomeServer", () => {
  it.effect("finds the server that answers as this home's environment", () =>
    Effect.gen(function* () {
      const search = yield* searchHome({ answeredEnvironmentId: "home-environment" });
      assert.deepStrictEqual(search, { _tag: "Found", owner });
    }),
  );

  it.effect("never accepts another environment on the recorded port", () =>
    Effect.gen(function* () {
      const search = yield* searchHome({ answeredEnvironmentId: "other-environment" });
      assert.equal(search._tag, "NotFound");
    }),
  );

  it.effect("stops when the lock frees, so the app can start its own server", () =>
    Effect.gen(function* () {
      const search = yield* searchHome({
        answeredEnvironmentId: "other-environment",
        lockHeld: false,
      });
      assert.equal(search._tag, "Released");
    }),
  );

  it.effect("stops when the app quits", () =>
    Effect.gen(function* () {
      const search = yield* searchHome({
        answeredEnvironmentId: "home-environment",
        quitting: true,
      });
      assert.equal(search._tag, "Quitting");
    }),
  );
});
