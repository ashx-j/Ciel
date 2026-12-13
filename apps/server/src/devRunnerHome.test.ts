import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AccountHomeDirectory } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { createDevRunnerEnv, runDevRunnerWithInput } from "../../../scripts/dev-runner.ts";
import { deriveServerPaths } from "./config.ts";
import { resolveBaseDir } from "./os-jank.ts";

/**
 * A temporary user home with both live homes in it, standing in for `HOME` and for the account's
 * home, so no test reaches the machine's real `~/.ciel` or `~/.t3`.
 */
const makeFakeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "ciel-dev-home-" }));
  const home = path.join(root, "home");
  // A checkout T3 Code manages, as this repo's own worktrees are.
  const checkout = path.join(home, ".t3", "worktrees", "project-2", "wt");
  for (const folder of [
    path.join(home, ".ciel", "userdata"),
    path.join(home, ".t3", "userdata"),
    checkout,
  ]) {
    yield* fs.makeDirectory(folder, { recursive: true });
  }
  return { root, home, checkout };
});

const inFakeHome =
  (home: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(AccountHomeDirectory, home),
    );

const envFor = (t3Home: string | undefined, baseEnv: NodeJS.ProcessEnv = {}) =>
  createDevRunnerEnv({
    mode: "dev",
    baseEnv,
    serverOffset: 0,
    webOffset: 0,
    t3Home,
    browser: undefined,
    autoBootstrapProjectFromCwd: undefined,
    logWebSocketEvents: undefined,
    host: undefined,
    port: undefined,
    devUrl: undefined,
  });

/**
 * Follows the runner's `CIEL_HOME` and dev URL through the server's own home and path resolution.
 */
const assertNotLive = Effect.fn("devRunnerHome.assertNotLive")(function* (
  cielHome: string | undefined,
  home: string,
  devUrl?: string,
) {
  const path = yield* Path.Path;
  const { stateDir } = yield* deriveServerPaths(
    yield* resolveBaseDir(cielHome),
    devUrl === undefined ? undefined : new URL(devUrl),
    { baseDirIsExplicit: cielHome !== undefined },
  );
  for (const live of [path.join(home, ".ciel", "userdata"), path.join(home, ".t3", "userdata")]) {
    const relative = path.relative(live, stateDir);
    assert.ok(
      relative.startsWith("..") || path.isAbsolute(relative),
      `${stateDir} is inside ${live}`,
    );
  }
});

const mockSpawner = (onSpawn: (cielHome: string | undefined) => void) =>
  ChildProcessSpawner.make((command) => {
    if (command._tag === "StandardCommand") {
      const cielHome = command.options.env?.CIEL_HOME;
      onSpawn(typeof cielHome === "string" ? cielHome : undefined);
    }
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

const netServiceLayer = Layer.succeed(NetService.NetService, {
  canListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(false),
  reserveLoopbackPort: () => Effect.succeed(49_152),
  findAvailablePort: (port) => Effect.succeed(port),
});

/** Runs the dev runner outside a worktree and returns the `CIEL_HOME` it gave the server. */
const spawnedHome = (input: {
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly runArgs?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    let spawned = false;
    let captured: string | undefined;
    yield* runDevRunnerWithInput({
      mode: "dev:server",
      t3Home: undefined,
      browser: undefined,
      autoBootstrapProjectFromCwd: undefined,
      logWebSocketEvents: undefined,
      host: undefined,
      port: 13_773,
      devUrl: undefined,
      dryRun: false,
      seed: false,
      memoryLimitGb: 0,
      runArgs: input.runArgs ?? [],
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          netServiceLayer,
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            mockSpawner((cielHome) => {
              spawned = true;
              captured = cielHome;
            }),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.WorkingDirectory, input.cwd),
      Effect.provideService(HostProcess.Environment, input.environment),
    );
    return { spawned, cielHome: captured };
  });

// The dev runner always sets CIEL_HOME, so the server keeps state in <home>/userdata even with
// the dev URL that web and desktop dev set.
it.layer(NodeServices.layer)("dev runner environment", (it) => {
  it.effect.each([
    { case: "no home outside a worktree", t3Home: undefined },
    { case: "a worktree home", t3Home: "/work/tree/.ciel" },
    { case: "an explicit scratch home", t3Home: "~/scratch" },
  ])("never gives the server a live state folder: $case", ({ t3Home }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home } = yield* makeFakeHome;
      const env = yield* envFor(t3Home, {
        CIEL_HOME: path.join(home, ".ciel"),
        VITE_DEV_SERVER_URL: "http://localhost:5733/",
      }).pipe(inFakeHome(home));
      yield* assertNotLive(env.CIEL_HOME, home, env.VITE_DEV_SERVER_URL);
    }).pipe(Effect.scoped),
  );

  it.effect("accepts a checkout's home under the worktrees folder in T3 Code's home", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home, checkout } = yield* makeFakeHome;
      const checkoutHome = path.join(checkout, ".ciel");
      const env = yield* envFor(checkoutHome).pipe(inFakeHome(home));
      assert.equal(env.CIEL_HOME, checkoutHome);
      yield* assertNotLive(env.CIEL_HOME, home);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a live home's userdata folder and anything inside it", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { home } = yield* makeFakeHome;
      for (const t3Home of [
        path.join(home, ".t3"),
        path.join(home, ".t3", "userdata"),
        path.join(home, ".ciel", "userdata"),
        path.join(home, ".ciel", "userdata", "not-yet-created"),
      ]) {
        const error = yield* envFor(t3Home).pipe(inFakeHome(home), Effect.flip);
        assert.equal(error._tag, "DevRunnerLiveHomeError", t3Home);
      }
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(!symlinksSupported)("refuses a live home reached through a symlink", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, home } = yield* makeFakeHome;
      const linkedHome = path.join(root, "linked-ciel");
      yield* fs.symlink(path.join(home, ".ciel"), linkedHome);
      // A scratch folder whose userdata leads into a live userdata is refused too.
      const scratch = path.join(root, "scratch");
      yield* fs.makeDirectory(scratch);
      yield* fs.symlink(path.join(home, ".t3", "userdata"), path.join(scratch, "userdata"));

      for (const t3Home of [linkedHome, path.join(linkedHome, "userdata"), scratch]) {
        const error = yield* envFor(t3Home).pipe(inFakeHome(home), Effect.flip);
        assert.equal(error._tag, "DevRunnerLiveHomeError", t3Home);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a scratch home whose database is a hard link to a live one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, home } = yield* makeFakeHome;
      const live = path.join(home, ".t3", "userdata", "statev2.sqlite");
      yield* fs.writeFileString(live, "");
      const scratch = path.join(root, "scratch");
      yield* fs.makeDirectory(path.join(scratch, "userdata"), { recursive: true });
      yield* fs.link(live, path.join(scratch, "userdata", "statev2.sqlite"));

      const error = yield* envFor(scratch).pipe(inFakeHome(home), Effect.flip);
      assert.equal(error._tag, "DevRunnerLiveHomeError");
    }).pipe(Effect.scoped),
  );

  it.effect("ignores a CIEL_HOME inherited from the shell", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, home } = yield* makeFakeHome;
      // An installed Ciel started on another data folder exports that folder to its agents.
      const inherited = [
        path.join(home, ".ciel"),
        path.join(home, ".t3", "userdata"),
        path.join(root, "installed-ciel"),
      ];
      if (symlinksSupported) {
        const linkedHome = path.join(root, "linked-ciel");
        yield* fs.symlink(path.join(home, ".ciel"), linkedHome);
        inherited.push(linkedHome);
      }
      for (const ambientHome of inherited) {
        const { spawned, cielHome } = yield* spawnedHome({
          cwd: root,
          environment: { CIEL_HOME: ambientHome },
        }).pipe(inFakeHome(home));
        assert.isTrue(spawned, `no server started for ${ambientHome}`);
        assert.notEqual(cielHome, ambientHome);
        yield* assertNotLive(cielHome, home);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("refuses --base-dir passed through to the server", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, home } = yield* makeFakeHome;
      const live = path.join(home, ".ciel");
      for (const runArgs of [["--base-dir", live], [`--base-dir=${live}`]]) {
        const error = yield* spawnedHome({ cwd: root, environment: {}, runArgs }).pipe(
          inFakeHome(home),
          Effect.flip,
        );
        assert.equal(error._tag, "DevRunnerBaseDirArgumentError");
        assert.include(error.message, "--home-dir");
      }
    }).pipe(Effect.scoped),
  );
});
