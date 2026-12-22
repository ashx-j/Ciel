import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  bundledCielrCandidates,
  CIELR_PATH_ENV,
  cielrEnvironment,
  resolveCielrBinary,
  resolveCielrLaunchArgs,
} from "./binary.ts";

describe("resolveCielrBinary", () => {
  it.effect("takes the setting, then CIEL_CIELR_PATH, then the bundled binary, then PATH", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-bin-" });
      const setting = path.join(directory, "setting", "cielr");
      const fromEnvironment = path.join(directory, "environment", "cielr");
      const bundled = path.join(directory, "bundled", "cielr");
      for (const file of [setting, fromEnvironment, bundled]) {
        yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
        yield* fileSystem.writeFileString(file, "");
      }
      const missing = path.join(directory, "missing", "cielr");
      const resolve = (binaryPath: string, environmentPath: string, bundledPath: string) =>
        resolveCielrBinary({
          binaryPath,
          environment: { [CIELR_PATH_ENV]: environmentPath },
          bundledCandidates: [bundledPath],
        });

      assert.deepEqual(yield* resolve(setting, fromEnvironment, bundled), {
        command: setting,
        source: "setting",
      });
      assert.deepEqual(yield* resolve("", fromEnvironment, bundled), {
        command: fromEnvironment,
        source: "environment",
      });
      // A path that does not exist falls through to the next source, and is named for the status.
      assert.deepEqual(yield* resolve(missing, missing, bundled), {
        command: bundled,
        source: "bundled",
        missingOverrides: [
          { source: "setting", path: missing },
          { source: "environment", path: missing },
        ],
      });
      assert.deepEqual(yield* resolve("", "", missing), { command: "cielr", source: "path" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("expands a leading ~ in both overrides", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-home-" });
      yield* fileSystem.makeDirectory(path.join(home, "bin"));
      yield* fileSystem.writeFileString(path.join(home, "bin", "cielr"), "");
      const resolve = (binaryPath: string, environmentPath: string) =>
        resolveCielrBinary({
          binaryPath,
          environment: { [CIELR_PATH_ENV]: environmentPath },
          bundledCandidates: [],
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

      assert.deepEqual(yield* resolve("~/bin/cielr", ""), {
        command: path.join(home, "bin", "cielr"),
        source: "setting",
      });
      assert.deepEqual(yield* resolve("~/missing/cielr", "~/bin/cielr"), {
        command: path.join(home, "bin", "cielr"),
        source: "environment",
        missingOverrides: [{ source: "setting", path: path.join(home, "missing", "cielr") }],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("bundledCielrCandidates", () => {
  it.effect(
    "looks beside the running module, beside dist/, in a source checkout and in the desktop app",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        // `apps/server/dist/bin.mjs` finds the sync script's `apps/server/cielr/`.
        const dist = path.resolve("/opt/ciel/apps/server/dist");
        assert.deepEqual(bundledCielrCandidates(path, "linux", "x64", dist).slice(0, 2), [
          path.resolve(dist, "cielr/linux-x64/cielr"),
          path.resolve(dist, "../cielr/linux-x64/cielr"),
        ]);
        const source = path.resolve("/opt/ciel/packages/provider-cielr/src/server");
        assert.strictEqual(
          bundledCielrCandidates(path, "linux", "x64", source)[2],
          path.resolve("/opt/ciel/apps/server/cielr/linux-x64/cielr"),
        );
        const desktop = path.resolve("/opt/ciel/resources/server.asar/apps/server/dist");
        assert.strictEqual(
          bundledCielrCandidates(path, "win32", "x64", desktop)[2],
          path.resolve("/opt/ciel/resources/apps/server/cielr/win32-x64/cielr.exe"),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("names cielr.exe on Windows", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      for (const candidate of bundledCielrCandidates(path, "win32", "x64", "/srv/ciel/dist")) {
        assert.match(candidate, /[\\/]cielr[\\/]win32-x64[\\/]cielr\.exe$/);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("resolveCielrLaunchArgs", () => {
  it.effect("refuses --route, which Ciel sets per provider", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* resolveCielrLaunchArgs('--log-level debug --name "a b"'), [
        "--log-level",
        "debug",
        "--name",
        "a b",
      ]);
      for (const launchArgs of ["--route claude", "--verbose --route=openai"]) {
        const error = yield* Effect.flip(resolveCielrLaunchArgs(launchArgs));
        assert.strictEqual(error._tag, "CielrLaunchArgsError");
      }
    }),
  );
});

it("hands the Claude route's settings to every cielR command when they are set", () => {
  assert.deepEqual(
    cielrEnvironment(
      { claudePath: "/opt/claude/bin/claude", claudeConfigDir: "" },
      { HOME: "/home/ada" },
    ),
    { HOME: "/home/ada", CIELR_CLAUDE_PATH: "/opt/claude/bin/claude" },
  );
});
