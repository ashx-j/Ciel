import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { awaitLauncherLoss, stopOnLauncherLoss } from "./launcherWatch.ts";

const launcherPid = 4100;
// Orphans are adopted by init or a subreaper, so the new parent is not always 1.
const subreaperPid = 1800;

const watch = (getParentPid: () => number, platform: NodeJS.Platform, startPid = launcherPid) =>
  awaitLauncherLoss({ launcherPid: startPid, getParentPid }).pipe(
    Effect.provideService(HostProcess.Platform, platform),
  );

it.effect("notices a launcher that was already gone when the watch began", () =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(watch(() => subreaperPid, "linux"));
    yield* Effect.yieldNow;
    yield* Fiber.join(fiber);
  }),
);

it.effect("exits when shutdown after launcher loss outlasts the grace period", () =>
  Effect.gen(function* () {
    let exits = 0;
    const cleanupDone = yield* Deferred.make<void>();
    const stuckCleanup = Effect.never.pipe(Effect.onInterrupt(() => Deferred.await(cleanupDone)));
    const fiber = yield* Effect.forkChild(
      stopOnLauncherLoss(stuckCleanup, {
        launcherPid,
        getParentPid: () => subreaperPid,
        shutdownGrace: "5 seconds",
        exit: () => void exits++,
      }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
    );
    yield* Effect.yieldNow;
    yield* TestClock.adjust("4 seconds");
    assert.strictEqual(exits, 0);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(exits, 1);
    yield* Deferred.succeed(cleanupDone, undefined);
    yield* Fiber.await(fiber);
  }),
);

it.live("stops a backend once the desktop writes to its stop fd", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stop = yield* Deferred.make<void>();
    const child = yield* spawner.spawn(
      ChildProcess.make(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
import * as Effect from "effect/Effect";
import { awaitDesktopStop } from ${JSON.stringify(new URL("./launcherWatch.ts", import.meta.url).href)};
process.stdout.write("waiting\\n");
await Effect.runPromise(awaitDesktopStop(3));
process.stdout.write("stopped\\n");
`,
        ],
        {
          cwd: path.resolve(import.meta.dirname, ".."),
          env: { NODE_OPTIONS: "" },
          additionalFds: {
            fd3: {
              type: "input",
              stream: Stream.encodeText(
                Stream.fromEffect(Deferred.await(stop).pipe(Effect.as("stop\n"))),
              ),
            },
          },
        },
      ),
    );
    const lines = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.tap((line) => (line === "waiting" ? Deferred.succeed(stop, undefined) : Effect.void)),
      Stream.runCollect,
      Effect.forkChild,
    );
    assert.strictEqual(yield* child.exitCode, ChildProcessSpawner.ExitCode(0));
    assert.strictEqual(Array.from(yield* Fiber.join(lines)).at(-1), "stopped");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
