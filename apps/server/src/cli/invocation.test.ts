import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import packageJson from "../../package.json" with { type: "json" };
import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import {
  hostShellWord,
  resolveHostCliCommand,
  resolveRootCliCommand,
  resolveServerInstallation,
  RootPathDirectories,
} from "./invocation.ts";

/** A global npm install: PATH's `ciel` links to the entry file Node runs. */
const npmGlobalCiel = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const prefix = yield* fs.makeTempDirectoryScoped();
  const entry = path.join(prefix, "lib/node_modules/t3/dist/bin.mjs");
  yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
  yield* fs.writeFileString(entry, "", { mode: 0o755 });
  const bin = path.join(prefix, "bin");
  yield* fs.makeDirectory(bin);
  yield* fs.symlink(entry, path.join(bin, "ciel"));
  return { bin, entry };
});

it.layer(NodeServices.layer)("root CLI commands", (it) => {
  const rootCommand = (input: {
    readonly node: string;
    readonly entry: string;
    readonly path?: string;
    readonly env?: Record<string, string>;
    readonly executable?: boolean;
    readonly electron?: boolean;
    readonly args?: ReadonlyArray<string>;
    readonly rootPath?: ReadonlyArray<string>;
  }) =>
    resolveRootCliCommand("browser setup", input.args).pipe(
      Effect.provideService(
        RootPathDirectories,
        input.rootPath ?? RootPathDirectories.defaultValue(),
      ),
      Effect.provideService(HostProcess.ExecutablePath, input.node),
      Effect.provideService(HostProcess.Arguments, [input.node, input.entry]),
      Effect.provideService(HostProcess.IsExecutable, input.executable ?? false),
      Effect.provideService(HostProcess.IsElectron, input.electron ?? false),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: input.path ?? "", ...input.env }),
    );

  const pathWithT3 = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bin = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(bin, "ciel"), "#!/bin/sh\n", { mode: 0o755 });
    return bin;
  });

  it.effect.skipIf(!symlinksSupported)(
    "keeps a user-installed Node reachable when the command runs under sudo",
    () =>
      Effect.gen(function* () {
        const { bin, entry } = yield* npmGlobalCiel;
        expect(
          yield* rootCommand({ node: "/home/theo/.local/node/bin/node", entry, path: bin }),
        ).toBe('sudo env "PATH=$PATH" ciel browser setup');
        // Root's PATH holds a system Node, but not this `ciel`, which is outside the system folders.
        expect(yield* rootCommand({ node: "/usr/bin/node", entry, path: bin })).toBe(
          'sudo env "PATH=$PATH" ciel browser setup',
        );
        expect(yield* rootCommand({ node: "/usr/local/bin/node", entry, path: bin })).toBe(
          'sudo env "PATH=$PATH" ciel browser setup',
        );
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "runs plain ciel under sudo only when root's PATH holds its exact folder",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { bin, entry } = yield* npmGlobalCiel;
        expect(
          yield* rootCommand({
            node: "/usr/bin/node",
            entry,
            path: bin,
            rootPath: [bin, "/usr/bin"],
          }),
        ).toBe("sudo ciel browser setup");
        // A folder below one of root's folders is not on root's PATH.
        expect(
          yield* rootCommand({
            node: "/usr/bin/node",
            entry,
            path: bin,
            rootPath: [path.dirname(bin), "/usr/bin"],
          }),
        ).toBe('sudo env "PATH=$PATH" ciel browser setup');
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "keeps the arguments, so root runs setup on the same T3 home",
    () =>
      Effect.gen(function* () {
        const args = ["--base-dir", "/srv/t3 home"];
        const { bin, entry } = yield* npmGlobalCiel;
        expect(
          yield* rootCommand({ node: "/home/theo/.local/node/bin/node", entry, path: bin, args }),
        ).toBe(`sudo env "PATH=$PATH" ciel browser setup --base-dir '/srv/t3 home'`);
        expect(
          yield* rootCommand({ node: "/opt/t3/t3", entry: "/opt/t3/t3", executable: true, args }),
        ).toBe("sudo /opt/t3/t3 browser setup --base-dir '/srv/t3 home'");
      }),
  );

  it.effect.skipIf(!symlinksSupported)("names this install's launcher when t3 is not on PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shim = path.join(home, ".local bin", "ciel");
      yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
      yield* fs.writeFileString(shim, "#!/bin/sh\n", { mode: 0o755 });
      const desktop = {
        node: "/tmp/.mount_T3abc/t3code",
        entry: "/tmp/.mount_T3abc/resources/app.asar/apps/server/dist/bin.mjs",
        env: { CIEL_CLI_PATH: shim },
        electron: true,
      };

      expect(yield* rootCommand(desktop)).toBe(`sudo '${shim}' browser setup`);

      // An unrelated `ciel` on PATH, such as an older npm global, is another install's CLI.
      expect(yield* rootCommand({ ...desktop, path: yield* pathWithT3 })).toBe(
        `sudo '${shim}' browser setup`,
      );

      // The link the app installs onto PATH leads to its own launcher, so plain `ciel` is right.
      const linked = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(shim, path.join(linked, "ciel"));
      expect(yield* rootCommand({ ...desktop, path: linked })).toBe(
        'sudo env "PATH=$PATH" ciel browser setup',
      );

      expect(
        yield* rootCommand({
          node: "/opt/t3/t3",
          entry: "/opt/t3/t3",
          executable: true,
        }),
      ).toBe("sudo /opt/t3/t3 browser setup");

      // A standalone executable started directly (systemd, no launcher) is still this install.
      expect(
        yield* rootCommand({
          node: "/opt/t3/t3",
          entry: "/opt/t3/t3",
          executable: true,
          path: yield* pathWithT3,
        }),
      ).toBe("sudo /opt/t3/t3 browser setup");

      // A global npm launcher runs the downloaded executable; PATH's `ciel` is that launcher.
      const prefix = path.join(home, "npm");
      const npmLauncher = path.join(prefix, "lib/node_modules/t3/bin/t3.mjs");
      yield* fs.makeDirectory(path.dirname(npmLauncher), { recursive: true });
      yield* fs.makeDirectory(path.join(prefix, "bin"));
      yield* fs.writeFileString(npmLauncher, "", { mode: 0o755 });
      yield* fs.writeFileString(
        path.join(prefix, "lib/node_modules/t3/package.json"),
        `{"name":"t3","version":"${packageJson.version}"}`,
      );
      yield* fs.symlink(npmLauncher, path.join(prefix, "bin/ciel"));
      expect(
        yield* rootCommand({
          node: "/home/theo/.t3/runtime/versions/1.0.0/ciel",
          entry: "/home/theo/.t3/runtime/versions/1.0.0/ciel",
          executable: true,
          path: path.join(prefix, "bin"),
          env: { CIEL_NPM_LAUNCHER_PATH: npmLauncher },
        }),
      ).toBe('sudo env "PATH=$PATH" ciel browser setup');

      expect(
        yield* rootCommand({
          ...desktop,
          env: { CIEL_CLI_PATH: path.join(home, "gone") },
        }),
      ).toBe('sudo env "PATH=$PATH" ciel browser setup');
    }),
  );
});

it.layer(NodeServices.layer)("host CLI commands", (it) => {
  it.effect("runs a script Node started through Node and its entry file", () =>
    Effect.gen(function* () {
      const hostCommand = (
        platform: NodeJS.Platform,
        node: string,
        entry: string,
        env: Record<string, string> = { PATH: "" },
      ) =>
        resolveHostCliCommand("browser setup", ["--base-dir", "/srv/ciel home"]).pipe(
          Effect.provideService(HostProcess.ExecutablePath, node),
          Effect.provideService(HostProcess.Arguments, [node, entry]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.IsElectron, false),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, env),
        );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checkout = yield* fs.makeTempDirectoryScoped();
      const sourceEntry = path.join(checkout, "apps/server/src/bin.ts");
      yield* fs.makeDirectory(path.dirname(sourceEntry), { recursive: true });
      yield* fs.writeFileString(sourceEntry, "");
      const sourceCommand = `/usr/bin/node ${hostShellWord("linux", sourceEntry)} browser setup --base-dir '/srv/ciel home'`;
      // Another build's `ciel` on PATH, and a variable a parent process left set, change nothing.
      if (symlinksSupported) {
        const { bin } = yield* npmGlobalCiel;
        expect(
          (yield* hostCommand("linux", "/usr/bin/node", sourceEntry, {
            PATH: bin,
            ELECTRON_RUN_AS_NODE: "1",
          })).command,
        ).toBe(sourceCommand);
      }
      expect(
        yield* hostCommand(
          "linux",
          "/home/me/.local/node/bin/node",
          "/home/me/src/ciel checkout/apps/server/src/bin.ts",
        ),
      ).toEqual({
        command:
          "/home/me/.local/node/bin/node '/home/me/src/ciel checkout/apps/server/src/bin.ts' browser setup --base-dir '/srv/ciel home'",
        launcher: true,
      });
      expect(
        (yield* hostCommand(
          "win32",
          "C:\\node\\node.exe",
          "C:\\src\\ciel\\apps\\server\\src\\bin.ts",
        )).command,
      ).toBe(
        '& "C:\\node\\node.exe" "C:\\src\\ciel\\apps\\server\\src\\bin.ts" browser setup "--base-dir" "/srv/ciel home"',
      );
      // A `ciel.cmd` on PATH never realpaths to this entry, so it is never named.
      const windowsBin = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(windowsBin, "ciel.cmd"), "@echo off\r\n");
      expect(
        (yield* hostCommand("win32", "C:\\node\\node.exe", "C:\\src\\bin.ts", {
          PATH: windowsBin,
          PATHEXT: ".COM;.EXE;.BAT;.CMD",
        })).command,
      ).toBe(
        '& "C:\\node\\node.exe" "C:\\src\\bin.ts" browser setup "--base-dir" "/srv/ciel home"',
      );
    }),
  );

  it.effect("renders a PowerShell command line on Windows", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shim = path.join(home, "ciel.cmd");
      yield* fs.writeFileString(shim, "@echo off\r\n");
      const hostCommand = (platform: NodeJS.Platform, env: Record<string, string>) =>
        resolveHostCliCommand("doctor", ["--base-dir", "C:\\Users\\Jane Doe\\.t3"]).pipe(
          Effect.provideService(HostProcess.ExecutablePath, "C:\\Program Files\\T3 Code\\ciel.exe"),
          Effect.provideService(HostProcess.Arguments, [
            "C:\\Program Files\\T3 Code\\ciel.exe",
            "C:\\Program Files\\T3 Code\\resources\\app.asar\\apps\\server\\dist\\bin.mjs",
          ]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.IsElectron, true),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, { PATH: "", ...env }),
        );
      expect((yield* hostCommand("win32", { CIEL_CLI_PATH: shim })).command).toBe(
        `& "${shim}" doctor "--base-dir" "C:\\Users\\Jane Doe\\.t3"`,
      );
      expect((yield* hostCommand("win32", {})).command).toBe(
        'ciel doctor "--base-dir" "C:\\Users\\Jane Doe\\.t3"',
      );
      expect(
        (yield* resolveHostCliCommand("doctor", ["--base-dir", "C:\\T3\\\u201CArchive\u201D"]).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, { PATH: "" }),
          Effect.provideService(HostProcess.IsElectron, true),
          Effect.provideService(HostProcess.ExecutablePath, "C:\\ciel.exe"),
          Effect.provideService(HostProcess.Arguments, ["C:\\ciel.exe", "C:\\bin.mjs"]),
          Effect.provideService(HostProcess.IsExecutable, false),
        )).command,
      ).toBe('ciel doctor "--base-dir" "C:\\T3\\\u201C\u201CArchive\u201D\u201D"');
      expect((yield* hostCommand("linux", { CIEL_CLI_PATH: shim })).command).toMatch(
        / doctor --base-dir 'C:\\Users\\Jane Doe\\\.t3'$/,
      );
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "names the absolute path of a t3 found through a relative PATH entry",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { bin, entry } = yield* npmGlobalCiel;
        const hostCommand = (searchPath: string) =>
          resolveHostCliCommand("doctor").pipe(
            Effect.provideService(HostProcess.ExecutablePath, "/usr/bin/node"),
            Effect.provideService(HostProcess.Arguments, ["/usr/bin/node", entry]),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.provideService(HostProcess.Environment, { PATH: searchPath }),
          );

        // A relative entry was searched from this process's directory, unlike the user's shell.
        expect(yield* hostCommand(path.relative(process.cwd(), bin))).toEqual({
          command: `${hostShellWord("linux", path.join(bin, "ciel"))} doctor`,
          launcher: false,
        });
        // An empty entry makes the shell search its own directory first, wherever that is.
        expect(yield* hostCommand(`:${bin}`)).toEqual({
          command: `${hostShellWord("linux", path.join(bin, "ciel"))} doctor`,
          launcher: false,
        });
        expect(yield* hostCommand(bin)).toEqual({ command: "ciel doctor", launcher: false });
      }),
  );
});

it.layer(NodeServices.layer)("manual server installation ownership", (it) => {
  it.effect("recognizes runner caches for script packages and the npm launcher", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const executable = path.join(root, ".t3/runtime/versions/1.0.0/ciel");
      yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
      yield* fs.writeFileString(executable, "");
      for (const [relative, kind] of [
        ["npm/_npx/hash/node_modules/t3/dist/bin.mjs", "npx"],
        ["npm/_npx/hash/node_modules/t3/bin/t3.mjs", "npx"],
        ["pnpm/dlx/hash/node_modules/t3/dist/bin.mjs", "pnpm-dlx"],
        [".bun/install/cache/t3/dist/bin.mjs", "bunx"],
      ] as const) {
        const entry = path.join(root, relative);
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
        yield* fs.writeFileString(entry, "");
        yield* fs.writeFileString(
          path.join(path.dirname(entry), "../package.json"),
          `{"name":"t3","version":"${packageJson.version}","bin":{"ciel":"./bin/t3.mjs"}}`,
        );
        const launchedBy = entry.endsWith("t3.mjs");
        const installation = yield* resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.Arguments, [launchedBy ? executable : "node", entry]),
          Effect.provideService(HostProcess.ExecutablePath, executable),
          Effect.provideService(HostProcess.IsExecutable, launchedBy),
          Effect.provideService(
            HostProcess.Environment,
            launchedBy ? { CIEL_NPM_LAUNCHER_PATH: entry } : {},
          ),
        );
        expect(installation).toEqual({ kind });
      }
    }),
  );

  // The npm-global layout it fakes for Linux only matches forward-slash paths.
  it.effect.skipIf(!symlinksSupported || HostProcess.Platform.defaultValue() === "win32")(
    "requires the npm prefix's bin to point to the running package",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const prefix = path.join(root, "bunx-tools");
        const packageRoot = path.join(prefix, "lib/node_modules/t3");
        const entry = path.join(packageRoot, "dist/bin.mjs");
        const globalBin = path.join(prefix, "bin/ciel");
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
        yield* fs.makeDirectory(path.dirname(globalBin), { recursive: true });
        yield* fs.writeFileString(entry, "");
        yield* fs.writeFileString(
          path.join(packageRoot, "package.json"),
          '{"name":"t3","version":"0.0.45","bin":{"ciel":"./dist/bin.mjs"}}',
        );
        const resolve = resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.Arguments, ["node", entry]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.Platform, "linux"),
        );
        expect(yield* resolve).toBeNull();
        yield* fs.symlink(entry, globalBin);
        expect(yield* resolve).toEqual({ kind: "npm-global", prefix });
        yield* fs.remove(globalBin);
        yield* fs.writeFileString(globalBin, "an unrelated t3 command");
        expect(yield* resolve).toBeNull();
        expect(
          yield* resolve.pipe(Effect.provideService(HostProcess.Platform, "win32")),
        ).toBeNull();
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "proves the downloaded executable was started by a global npm launcher",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const prefix = path.join(root, "bunx-tools");
        const packageRoot = path.join(prefix, "lib/node_modules/t3");
        const launcher = path.join(packageRoot, "bin/t3.mjs");
        const executable = path.join(root, ".t3/runtime/versions/1.0.0/ciel");
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
        yield* fs.makeDirectory(path.join(prefix, "bin"));
        yield* fs.writeFileString(launcher, "");
        yield* fs.writeFileString(executable, "");
        yield* fs.symlink(launcher, path.join(prefix, "bin/ciel"));
        const resolve = resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.ExecutablePath, executable),
          Effect.provideService(HostProcess.Arguments, [executable, executable]),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.Environment, { CIEL_NPM_LAUNCHER_PATH: launcher }),
        );
        for (const [version, expected] of [
          ["0.0.1", null],
          [packageJson.version, { kind: "npm-global", prefix }],
        ] as const) {
          yield* fs.writeFileString(
            path.join(packageRoot, "package.json"),
            `{"name":"t3","version":"${version}","bin":{"ciel":"./bin/t3.mjs"}}`,
          );
          expect(yield* resolve).toEqual(expected);
        }
      }),
  );

  it.effect.skipIf(!symlinksSupported)("names the launcher that started a downloaded runtime", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      // The install script's launcher names ~/.t3, which here links to a home elsewhere.
      const executable = path.join(root, "data/t3/runtime/versions/1.0.0/ciel");
      const launcher = path.join(root, "bin/ciel");
      const copy = path.join(root, "bin/t3-copy");
      yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(executable, "", { mode: 0o755 });
      yield* fs.writeFileString(copy, "", { mode: 0o755 });
      yield* fs.symlink(path.join(root, "data/t3"), path.join(root, ".t3"));
      yield* fs.symlink(path.join(root, ".t3/runtime/versions/1.0.0/ciel"), launcher);
      // Earlier PATH entries hold a directory and a non-executable file named t3.
      yield* fs.makeDirectory(path.join(root, "shadow-dir/ciel"), { recursive: true });
      yield* fs.makeDirectory(path.join(root, "shadow-file"));
      yield* fs.writeFileString(path.join(root, "shadow-file/ciel"), "");
      const resolve = (invokedAs: string, PATH = "shadow-dir:shadow-file:bin") =>
        resolveServerInstallation.pipe(
          Effect.provideService(HostProcess.ExecutablePath, executable),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.InvokedAs, invokedAs),
          Effect.provideService(HostProcess.WorkingDirectory, root),
          Effect.provideService(HostProcess.Environment, { PATH }),
          Effect.provideService(HostProcess.HomeDirectory, root),
          Effect.provideService(HostProcess.Platform, "linux"),
        );
      const baseDir = path.join(root, ".t3");

      expect(yield* resolve("ciel")).toEqual({ kind: "t3-launcher", launcher, baseDir });
      expect(yield* resolve(launcher)).toEqual({ kind: "t3-launcher", launcher, baseDir });
      expect(yield* resolve(executable)).toBeNull();
      expect(yield* resolve(copy)).toBeNull();

      // The script launcher execs the runtime by absolute path, so argv0 names the runtime.
      yield* fs.remove(launcher);
      yield* fs.writeFileString(
        launcher,
        posixLauncherScript(path.join(root, ".t3/runtime/versions/1.0.0/ciel")),
        { mode: 0o755 },
      );
      expect(yield* resolve(executable, path.join(root, "bin"))).toEqual({
        kind: "t3-launcher",
        launcher,
        baseDir,
      });
    }),
  );

  it.effect("leaves local, standalone, missing and unreadable installs unknown", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      for (const relative of [
        "project/node_modules/t3/dist/bin.mjs",
        "project/apps/server/dist/bin.mjs",
        ".t3/runtime/0.0.45/t3",
        "missing/dist/bin.mjs",
      ]) {
        const entry = path.join(root, relative);
        if (!relative.startsWith("missing")) {
          yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
          yield* fs.writeFileString(entry, "");
        }
        expect(
          yield* resolveServerInstallation.pipe(
            Effect.provideService(HostProcess.Arguments, ["node", entry]),
            Effect.provideService(HostProcess.IsExecutable, false),
          ),
        ).toBeNull();
      }
    }),
  );
});
