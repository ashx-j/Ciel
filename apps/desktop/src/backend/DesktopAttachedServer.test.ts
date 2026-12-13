import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAttachedServer from "./DesktopAttachedServer.ts";

const server = { httpBaseUrl: new URL("http://127.0.0.1:4773"), pid: 4242 };

const connectTo = (answeredEnvironmentId: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-desktop-attach-" });
    yield* fs.makeDirectory(`${home}/userdata`, { recursive: true });
    yield* fs.writeFileString(`${home}/userdata/environment-id`, "home-environment\n");
    let spawns = 0;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        spawns += 1;
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          stdout: Stream.make(new TextEncoder().encode("issued-token\n")),
          stderr: Stream.empty,
          all: Stream.empty,
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
        });
      }),
    );
    const fiber = yield* DesktopAttachedServer.connect(server).pipe(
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
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ environmentId: answeredEnvironmentId })),
                ),
              ),
            ),
          ),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ),
      ),
      Effect.exit,
      Effect.forkChild,
    );
    yield* TestClock.adjust("1 minute");
    return { exit: yield* Fiber.join(fiber), spawns };
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopAttachedServer.connect", () => {
  it.effect("issues a session from the server that answers as this home's environment", () =>
    Effect.gen(function* () {
      const { exit, spawns } = yield* connectTo("home-environment");
      assert.deepStrictEqual(exit, Exit.succeed("issued-token"));
      assert.equal(spawns, 1);
    }),
  );

  it.effect("issues nothing when another environment answers on the recorded port", () =>
    Effect.gen(function* () {
      const { exit, spawns } = yield* connectTo("other-environment");
      assert.isTrue(Exit.isFailure(exit));
      assert.equal(spawns, 0);
    }),
  );
});
