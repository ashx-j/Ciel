// @effect-diagnostics nodeBuiltinImport:off - Effect has no synchronous digest for the profile name.
import * as NodeCrypto from "node:crypto";

import { resolveRealPath } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveHostCliCommand } from "../cli/invocation.ts";

export const SETUP_SUBCOMMAND = "browser setup";

export const NO_SANDBOX_SIGNATURE = "No usable sandbox";
/** What chrome-headless-shell prints itself when started sandboxed as root. */
const ROOT_SANDBOX_SIGNATURE = "Running as root without --no-sandbox";

export const sandboxDisabled = (env: Readonly<Record<string, string | undefined>>) =>
  env.CIEL_SERVER_BROWSER_SANDBOX === "0";

/** Set on Ubuntu 23.10+: unprivileged user namespaces need an AppArmor profile. */
const USERNS_RESTRICTION = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const APPARMOR_PROFILE_DIRECTORY = "/etc/apparmor.d";

/** AppArmor reads these as pattern syntax in a profile's attachment path. */
const escapeAppArmorPath = (path: string) => path.replace(/[\\"*?[\]{}^]/g, "\\$&");

interface AppArmorProfile {
  /** The data folder's real path, which the profile attaches under. */
  readonly baseDir: string;
  readonly name: string;
  readonly path: string;
  /** The attachment path, as it appears quoted in the profile. */
  readonly attachment: string;
  readonly contents: string;
}

/**
 * Lets Chrome under `baseDir` use its sandbox. The kernel matches Chrome's real path, so this names
 * the folder's real path, and its name holds a hash of it so each data folder gets its own profile.
 * Attaching more specifically than T3 Code's profile matters: equal matches make the kernel refuse both.
 */
export const appArmorProfile = Effect.fn("PreviewBrowserHost.appArmorProfile")(function* (
  baseDir: string,
) {
  // A folder that does not exist yet resolves through its nearest existing ancestor.
  const realBaseDir = yield* resolveRealPath(baseDir);
  const hash = NodeCrypto.createHash("sha256").update(realBaseDir).digest("hex").slice(0, 12);
  const name = `ciel-chrome-headless-shell-${hash}`;
  const attachment = `"${escapeAppArmorPath(realBaseDir)}/tools/chrome-headless-shell/*/*/chrome-headless-shell"`;
  return {
    baseDir: realBaseDir,
    name,
    path: `${APPARMOR_PROFILE_DIRECTORY}/${name}`,
    attachment,
    contents: `# Written by \`ciel browser setup\`: lets Ciel's headless browser use Chrome's sandbox.
abi <abi/4.0>,
include <tunables/global>

profile ${name} ${attachment} flags=(unconfined) {
  userns,

  include if exists <local/${name}>
}
`,
  } satisfies AppArmorProfile;
});

/** Ubuntu 24.04 and Debian 13 use some t64 library names; choose names available through apt. */
export const DEBIAN_PACKAGES: ReadonlyArray<ReadonlyArray<string>> = [
  ["libnss3"],
  ["libglib2.0-0t64", "libglib2.0-0"],
  ["libatk1.0-0t64", "libatk1.0-0"],
  ["libatk-bridge2.0-0t64", "libatk-bridge2.0-0"],
  ["libatspi2.0-0t64", "libatspi2.0-0"],
  ["libdbus-1-3"],
  ["libx11-6"],
  ["libxcb1"],
  ["libxcomposite1"],
  ["libxdamage1"],
  ["libxext6"],
  ["libxfixes3"],
  ["libxrandr2"],
  ["libxkbcommon0"],
  ["libgbm1"],
  ["libasound2t64", "libasound2"],
  ["libexpat1"],
];

export class PreviewBrowserSandboxError extends Schema.TaggedError<PreviewBrowserSandboxError>()(
  "PreviewBrowserSandboxError",
  { setupCommand: Schema.String },
) {
  override get message(): string {
    return `This host blocks the sandbox Ciel's browser runs in (AppArmor on Ubuntu 23.10+). Run \`${this.setupCommand}\` on the host once to allow it, then try again.`;
  }
}

export class PreviewBrowserLibrariesError extends Schema.TaggedError<PreviewBrowserLibrariesError>()(
  "PreviewBrowserLibrariesError",
  { setupCommand: Schema.String, libraries: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `This host is missing libraries Ciel's browser needs (${this.libraries.join(", ")}). Run \`${this.setupCommand}\` on the host to install them, then try again.`;
  }
}

/** Chrome will not start its sandbox as root (crbug.com/638180), which no host setup fixes. */
export class PreviewBrowserRootError extends Schema.TaggedError<PreviewBrowserRootError>()(
  "PreviewBrowserRootError",
  /** This build's `serve` on this server's data folder, from {@link resolveServeCommand}. */
  { serveCommand: Schema.UndefinedOr(Schema.String) },
) {
  override get message(): string {
    const manual =
      this.serveCommand === undefined
        ? "restart this dev run the way you started it, with `CIEL_SERVER_BROWSER_SANDBOX=0` set"
        : `\`CIEL_SERVER_BROWSER_SANDBOX=0 ${this.serveCommand}\``;
    return `Ciel server is running as root; Chrome's sandbox cannot start. Run Ciel as a nonroot user. Otherwise set \`CIEL_SERVER_BROWSER_SANDBOX=0\` in the Ciel server's environment and restart the server; this disables Chrome's sandbox. Manual: ${manual}. Systemd: add \`Environment=CIEL_SERVER_BROWSER_SANDBOX=0\` under \`[Service]\`, reload systemd, then restart the service. \`ciel browser setup\` cannot fix root sandboxing.`;
  }
}

/**
 * This server's `serve` command, or undefined for a server on the `dev` state folder, which
 * `serve --base-dir` cannot restart because it uses `userdata`.
 */
export const resolveServeCommand = Effect.fn("PreviewBrowserHost.resolveServeCommand")(
  function* (config: { readonly baseDir: string; readonly stateDir: string }) {
    const path = yield* Path.Path;
    if (config.stateDir !== path.join(config.baseDir, "userdata")) return undefined;
    return (yield* resolveHostCliCommand("serve", ["--base-dir", config.baseDir])).command;
  },
);

export type PreviewBrowserHostError =
  | PreviewBrowserSandboxError
  | PreviewBrowserLibrariesError
  | PreviewBrowserRootError;

const MISSING_LIBRARY = /^\s*(\S+) => not found$/gm;
const LOADER_ERROR = /error while loading shared libraries: ([^:\s]+)/;

export const diagnoseLaunchFailure = Effect.fn("PreviewBrowserHost.diagnoseLaunchFailure")(
  function* (input: {
    readonly executable: string;
    readonly output: string;
    readonly setupCommand: string;
    readonly serveCommand: string | undefined;
  }) {
    const { setupCommand, serveCommand } = input;
    if (input.output.includes(ROOT_SANDBOX_SIGNATURE)) {
      return new PreviewBrowserRootError({ serveCommand });
    }
    if (input.output.includes(NO_SANDBOX_SIGNATURE)) {
      // Playwright reports Chrome's refusal to sandbox as root as a sandbox failure too.
      return (yield* HostProcess.UserId) === 0
        ? new PreviewBrowserRootError({ serveCommand })
        : new PreviewBrowserSandboxError({ setupCommand });
    }
    if ((yield* HostProcess.Platform) !== "linux") return undefined;
    const libraries = yield* missingLibraries(input.executable);
    return libraries.length === 0
      ? undefined
      : new PreviewBrowserLibrariesError({ setupCommand, libraries });
  },
);

/** Detect missing libraries with --version; ldd can report misses that NixOS nix-ld provides. */
export const missingLibraries = Effect.fn("PreviewBrowserHost.missingLibraries")(function* (
  executable: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = (command: string, args: ReadonlyArray<string>) =>
    spawner
      .string(ChildProcess.make(command, args, { stdin: "ignore" }), { includeStderr: true })
      .pipe(
        Effect.timeout("5 seconds"),
        Effect.orElseSucceed(() => ""),
      );
  const loaderError = LOADER_ERROR.exec(yield* run(executable, ["--version"]))?.[1];
  if (loaderError === undefined) return [];
  const listed = [...(yield* run("ldd", [executable])).matchAll(MISSING_LIBRARY)].map(
    (match) => match[1]!,
  );
  return listed.length > 0 ? listed : [loaderError];
});

export const usernsRestricted = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "linux") return false;
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(USERNS_RESTRICTION).pipe(
    Effect.map((value) => value.trim() === "1"),
    Effect.orElseSucceed(() => false),
  );
}).pipe(Effect.withSpan("PreviewBrowserHost.usernsRestricted"));

/**
 * Whether the host restricts user namespaces and Ciel's profile for `baseDir` is not on disk. This
 * does not prove Chrome is blocked: another profile can allow it, and a profile on disk can be
 * unloaded. Only a failed launch shows a blocked sandbox.
 */
export const sandboxBlocked = Effect.fn("PreviewBrowserHost.sandboxBlocked")(function* (
  baseDir: string,
) {
  if (!(yield* usernsRestricted)) return false;
  const fs = yield* FileSystem.FileSystem;
  const profile = yield* appArmorProfile(baseDir);
  return !(yield* fs.exists(profile.path).pipe(Effect.orElseSucceed(() => false)));
});
