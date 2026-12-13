import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";

import packageJson from "../../package.json" with { type: "json" };
import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";
import { browserCommand } from "./browser.ts";

// AppArmor setup is Linux-only.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";
const USERNS_RESTRICTION = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const BASE_DIR = "/home/me/.ciel";
const BROWSER_ROOT = `${BASE_DIR}/tools/chrome-headless-shell`;
const BROWSER = `${BROWSER_ROOT}/linux64/154/chrome-headless-shell`;

const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
  });

/** Symlinks on the fake host, from link to target. */
const REAL_PATHS: ReadonlyArray<readonly [link: string, target: string]> = [
  ["/home/me/linked-ciel", BASE_DIR],
  ["/srv/linked-userdata/userdata", "/home/someone/.t3/userdata"],
  ["/srv/home-link/userdata", "/home/someone/.t3"],
  ["/srv/dev-link/userdata", "/home/someone/.t3/dev"],
  // A `.t3` that is itself a link to a folder of another name.
  ["/home/u/.t3", "/data/t3home"],
];

/** T3 Code's `userdata` folders on the fake host, by the paths that reach them. */
const T3_USERDATA = new Set([
  "/home/me/.t3/userdata",
  "/home/someone/.t3/userdata",
  "/home/u/.t3/userdata",
  "/data/t3home/userdata",
]);

/** The real path of `path` through the first of `links` that it is or is inside. */
const linkedPath = (links: ReadonlyArray<readonly [string, string]>, path: string) => {
  for (const [link, target] of links) {
    if (path === link || path.startsWith(`${link}/`)) return `${target}${path.slice(link.length)}`;
  }
  return path;
};

const fakeFileSystem = (
  files: Map<string, string>,
  directories: Map<string, Array<string>>,
  links: ReadonlyArray<readonly [string, string]> = REAL_PATHS,
) =>
  FileSystem.makeNoop({
    exists: (path) => Effect.succeed(files.has(path) || T3_USERDATA.has(path)),
    realPath: (path) => Effect.succeed(linkedPath(links, path)),
    readFileString: (path) => {
      const content = files.get(path);
      return content === undefined
        ? Effect.fail(notFound("readFileString", path))
        : Effect.succeed(content);
    },
    readDirectory: (path) => {
      const entries = directories.get(path);
      return entries === undefined
        ? Effect.fail(notFound("readDirectory", path))
        : Effect.succeed(entries);
    },
    writeFileString: (path, content) => Effect.sync(() => void files.set(path, content)),
  });

/** The profile setup builds for `baseDir` on the fake host. */
const profileFor = (baseDir: string) =>
  PreviewBrowserHost.appArmorProfile(baseDir).pipe(
    Effect.provideService(FileSystem.FileSystem, fakeFileSystem(new Map(), new Map())),
    Effect.provide(Path.layer),
  );

/**
 * An Ubuntu host with the userns restriction on, the browser installed, and a system font. Setup
 * runs under sudo, or as `userId` when it is not 0.
 */
const runSetup = (input: {
  readonly profiles: ReadonlyArray<readonly [path: string, contents: string]>;
  readonly baseDir?: string;
  readonly userId?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly links?: ReadonlyArray<readonly [string, string]>;
}) => {
  const files = new Map([[USERNS_RESTRICTION, "1\n"], [BROWSER, ""], ...input.profiles]);
  const directories = new Map([
    [BROWSER_ROOT, ["linux64"]],
    [`${BROWSER_ROOT}/linux64`, ["154"]],
  ]);
  const commands: Array<string> = [];
  const fileSystem = fakeFileSystem(files, directories, [...(input.links ?? []), ...REAL_PATHS]);
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { command: name, args } = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
      };
      commands.push([name, ...args].join(" "));
      const output =
        name === "fc-match" ? "/usr/share/fonts/sans.ttf" : name === BROWSER ? "Chrome 154\n" : "";
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(output)),
        stderr: Stream.empty,
        all: Stream.make(new TextEncoder().encode(output)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return Effect.gen(function* () {
    yield* Command.runWith(browserCommand, { version: packageJson.version })([
      "setup",
      "--base-dir",
      input.baseDir ?? BASE_DIR,
    ]);
    return {
      output: (yield* TestConsole.logLines).join("\n"),
      files,
      loads: commands.filter((command) => command.startsWith("apparmor_parser")),
    };
  }).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.UserId, input.userId ?? 0),
    Effect.provideService(
      HostProcess.Environment,
      input.env ?? ((input.userId ?? 0) === 0 ? { SUDO_USER: "me" } : {}),
    ),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provide(Layer.mergeAll(NodeServices.layer, Layer.fresh(TestConsole.layer))),
  );
};

it.effect.each([
  {
    label: "reloads a profile that is on disk",
    onDisk: true,
    said: "Reloaded the AppArmor profile",
  },
  { label: "writes and loads a missing profile", onDisk: false, said: "Wrote and loaded" },
])(
  "ciel browser setup as root $label",
  (input) =>
    Effect.gen(function* () {
      const profile = yield* profileFor(BASE_DIR);
      const result = yield* runSetup({
        profiles: input.onDisk ? [[profile.path, profile.contents]] : [],
      });
      expect(result.loads).toEqual([`apparmor_parser -r ${profile.path}`]);
      expect(result.files.get(profile.path)).toBe(profile.contents);
      // Only Chrome under this home, so T3 Code's profile for any tools folder never ties with it.
      expect(profile.contents).toContain(
        `"${BASE_DIR}/tools/chrome-headless-shell/*/*/chrome-headless-shell"`,
      );
      expect(profile.contents).toContain(`profile ${profile.name} "`);
      expect(result.output).toContain(input.said);
      expect(result.output).toContain("This host is ready for Ciel's browser.");
    }),
  { skip: windowsHost },
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup as root reloads a customized profile without rewriting it",
  () =>
    Effect.gen(function* () {
      const profile = yield* profileFor(BASE_DIR);
      const customized = profile.contents.replace(
        "  userns,\n",
        "  userns,\n  deny /tmp/t3-admin-private/** rw,\n",
      );
      const result = yield* runSetup({ profiles: [[profile.path, customized]] });
      expect(result.loads).toEqual([`apparmor_parser -r ${profile.path}`]);
      expect(result.files.get(profile.path)).toBe(customized);
      expect(result.output).toContain("Reloaded the AppArmor profile");
      expect(result.output).toContain("This host is ready for Ciel's browser.");
    }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup as root gives a second data folder its own profile",
  () =>
    Effect.gen(function* () {
      const first = yield* profileFor(BASE_DIR);
      const second = yield* profileFor("/srv/x");
      expect(second.name).not.toBe(first.name);
      expect(second.path).not.toBe(first.path);

      const result = yield* runSetup({
        profiles: [[first.path, first.contents]],
        baseDir: "/srv/x",
      });
      expect(result.loads).toEqual([`apparmor_parser -r ${second.path}`]);
      expect(result.files.get(first.path)).toBe(first.contents);
      expect(result.files.get(second.path)).toBe(second.contents);
      expect(second.contents).toContain(
        `"/srv/x/tools/chrome-headless-shell/*/*/chrome-headless-shell"`,
      );
      expect(result.output).toContain(`Wrote and loaded the AppArmor profile at ${second.path}`);
    }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup as root names a symlinked data folder by its real path",
  () =>
    Effect.gen(function* () {
      const real = yield* profileFor(BASE_DIR);
      const linked = yield* profileFor("/home/me/linked-ciel");
      expect(linked).toEqual(real);

      const result = yield* runSetup({ profiles: [], baseDir: "/home/me/linked-ciel" });
      expect(result.loads).toEqual([`apparmor_parser -r ${real.path}`]);
      expect(result.files.get(real.path)).toBe(real.contents);
      expect(real.contents).not.toContain("linked-ciel");
    }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup as root reports a profile that no longer names its folder",
  () =>
    Effect.gen(function* () {
      const profile = yield* profileFor(BASE_DIR);
      const elsewhere = profile.contents.replace(BASE_DIR, "/home/someone-else/.ciel");
      const result = yield* runSetup({ profiles: [[profile.path, elsewhere]] });
      expect(result.loads).toEqual([`apparmor_parser -r ${profile.path}`]);
      expect(result.files.get(profile.path)).toBe(elsewhere);
      expect(result.output).toContain(`no longer names Chrome under ${BASE_DIR}`);
      expect(result.output).not.toContain("This host is ready for Ciel's browser.");
    }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup without root reports a profile that no longer names its folder",
  () =>
    Effect.gen(function* () {
      const profile = yield* profileFor(BASE_DIR);
      const elsewhere = profile.contents.replace(BASE_DIR, "/home/someone-else/.ciel");
      const result = yield* runSetup({ profiles: [[profile.path, elsewhere]], userId: 1000 });
      expect(result.loads).toEqual([]);
      expect(result.output).toContain(`no longer names Chrome under ${BASE_DIR}`);
      expect(result.output).not.toContain("This host is ready for Ciel's browser.");
      // Setup as root keeps the file, so the fix deletes it before setup rewrites it.
      expect(result.output).toMatch(new RegExp(`sudo rm ${profile.path}\\n  \\S.* browser setup`));

      // Without root, a profile file on disk is all setup can see, so it claims no more.
      const ready = yield* runSetup({ profiles: [[profile.path, profile.contents]], userId: 1000 });
      expect(ready.output).toContain(
        `Ciel's AppArmor profile for this data folder is installed at ${profile.path}.`,
      );
      expect(ready.output).not.toContain("This host is ready for Ciel's browser.");
    }),
);

it.effect.skipIf(windowsHost)("ciel browser setup refuses T3 Code's home", () =>
  Effect.gen(function* () {
    const error = yield* runSetup({ profiles: [], baseDir: "/home/me/.t3" }).pipe(Effect.flip);
    expect(error.message).toBe("Ciel will not use /home/me/.t3 because it belongs to T3 Code.");
  }),
);

// Under sudo the known homes are root's, so another user's home is found by its `userdata`.
it.effect.each([
  { label: "its userdata", baseDir: "/home/someone/.t3/userdata" },
  { label: "a folder inside its userdata", baseDir: "/home/someone/.t3/userdata/nested" },
  { label: "a folder whose userdata links into it", baseDir: "/srv/linked-userdata" },
  { label: "a folder whose userdata links to the home", baseDir: "/srv/home-link" },
  { label: "a folder whose userdata links to its dev folder", baseDir: "/srv/dev-link" },
  { label: "a .t3 that links to a folder of another name", baseDir: "/home/u/.t3" },
  { label: "the userdata of that .t3", baseDir: "/home/u/.t3/userdata" },
])(
  "ciel browser setup as root refuses $label in another user's T3 Code home",
  (input) =>
    Effect.gen(function* () {
      const error = yield* runSetup({ profiles: [], baseDir: input.baseDir }).pipe(Effect.flip);
      expect(error.message).toContain("because it belongs to T3 Code.");
    }),
  { skip: windowsHost },
);

it.effect.each([
  // A repository's own `.t3` holds no userdata, so the checkout's folder is not T3 Code's.
  {
    label: "a checkout inside T3 Code's projects",
    baseDir: "/home/someone/.t3/projects/repo/.t3/scratch/.ciel",
  },
  { label: "a folder below a .t3 that holds no userdata", baseDir: "/srv/.t3/ciel" },
])("ciel browser setup as root accepts $label", (input) =>
  Effect.gen(function* () {
    const result = yield* runSetup({ profiles: [], baseDir: input.baseDir });
    expect(result.loads).toHaveLength(1);
  }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup refuses to run a Chrome that leads into T3 Code's data",
  () =>
    Effect.gen(function* () {
      const error = yield* runSetup({
        profiles: [],
        links: [[`${BROWSER_ROOT}/linux64/154`, "/home/someone/.t3/userdata/chrome"]],
      }).pipe(Effect.flip);
      expect(error.message).toBe(`Ciel will not use ${BROWSER} because it belongs to T3 Code.`);
    }),
);

it.effect.skipIf(windowsHost)(
  "ciel browser setup as root, not under sudo, warns that Chrome's sandbox needs a user",
  () =>
    Effect.gen(function* () {
      const profile = yield* profileFor(BASE_DIR);
      const result = yield* runSetup({ profiles: [[profile.path, profile.contents]], env: {} });
      expect(result.output).toContain(
        "Ciel server is running as root; Chrome's sandbox cannot start.",
      );
      expect(result.output).toContain(` serve --base-dir ${BASE_DIR}\``);
      expect(result.output).not.toContain("This host is ready for Ciel's browser.");
    }),
);
