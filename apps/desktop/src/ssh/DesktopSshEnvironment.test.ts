import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CLI_RELEASE_BASE_URL_ENV } from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import serverPackageJson from "../../../server/package.json" with { type: "json" };

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { resolveDesktopSshCliRunner } from "./DesktopSshEnvironment.ts";

const makeEnvironment = (input: { readonly appVersion: string; readonly isPackaged: boolean }) =>
  DesktopEnvironment.DesktopEnvironment.pipe(
    Effect.provide(
      DesktopEnvironment.layer({
        dirname: "/Applications/T3 Code.app/Contents/Resources/app.asar/dist-electron",
        homeDirectory: "/Users/alice",
        platform: "darwin",
        processArch: "arm64",
        appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
        resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
        runningUnderArm64Translation: false,
        ...input,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest({})),
        ),
      ),
    ),
  );

const packagedEnvironment = makeEnvironment({ appVersion: "0.0.22", isPackaged: true });

describe("resolveDesktopSshCliRunner", () => {
  it.effect("downloads the remote runner from the release mirror", () =>
    Effect.gen(function* () {
      const environment = yield* packagedEnvironment;

      const runner = resolveDesktopSshCliRunner(
        environment,
        { [CLI_RELEASE_BASE_URL_ENV]: "https://mirror.example.com/t3code" },
        true,
      );

      assert.deepStrictEqual(runner, {
        archiveVersion: "0.0.22",
        releaseBaseUrl: "https://mirror.example.com/t3code",
        downloadArchive: true,
      });
    }),
  );

  it.effect("gives the host this computer's release token to download with", () =>
    Effect.gen(function* () {
      const environment = yield* packagedEnvironment;

      const runner = resolveDesktopSshCliRunner(environment, {}, true, Option.some("token"));

      assert.deepStrictEqual(runner, {
        archiveVersion: "0.0.22",
        releaseToken: "token",
        downloadArchive: true,
      });
    }),
  );

  it.effect("never downloads a release without an update channel", () =>
    Effect.gen(function* () {
      const environment = yield* packagedEnvironment;

      const runner = resolveDesktopSshCliRunner(environment, {}, false);

      assert.deepStrictEqual(runner, { archiveVersion: "0.0.22", downloadArchive: false });
    }),
  );

  it.effect("asks an unpackaged app's host for the server version, not Electron's", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({ appVersion: "44.10.1", isPackaged: false });

      const runner = resolveDesktopSshCliRunner(environment, {}, false);

      assert.deepStrictEqual(runner, {
        archiveVersion: serverPackageJson.version,
        downloadArchive: false,
      });
    }),
  );
});
