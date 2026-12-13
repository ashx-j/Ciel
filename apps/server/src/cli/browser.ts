import { CIEL_HOME_DIRECTORY } from "@t3tools/shared/cielIdentity";
import { findT3CodeData } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";
import { resolveBaseDir, t3CodeDataError } from "../os-jank.ts";
import { baseDirFlag } from "./config.ts";
import { resolveHostCliCommand, resolveRootCliCommand } from "./invocation.ts";

export class BrowserSetupStepError extends Schema.TaggedError<BrowserSetupStepError>()(
  "BrowserSetupStepError",
  { step: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Could not ${this.step}: ${this.detail}`;
  }
}

const runStep = Effect.fn("browserSetup.runStep")(function* (
  step: string,
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, { stdin: "inherit", stdout: "inherit", stderr: "inherit" }),
    )
    .pipe(Effect.mapError((cause) => new BrowserSetupStepError({ step, detail: String(cause) })));
  if (exitCode !== 0) {
    return yield* new BrowserSetupStepError({ step, detail: `${command} exited with ${exitCode}` });
  }
});

/**
 * Under sudo, an unspecified home uses the invoking user's ~/.ciel. Every case passes
 * `resolveBaseDir`, which refuses T3 Code's data: a Ciel profile for T3 Code's home would match
 * T3 Code's Chrome more specifically than its own.
 */
const setupBaseDir = Effect.fn("browserSetup.baseDir")(function* (explicit: Option.Option<string>) {
  const env = yield* HostProcess.Environment;
  const raw = Option.getOrUndefined(explicit) ?? env.CIEL_HOME;
  if (raw !== undefined || env.SUDO_USER === undefined) return yield* resolveBaseDir(raw);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const entry = yield* spawner
    .string(
      ChildProcess.make("getent", ["passwd", env.SUDO_USER], { stdin: "ignore", stderr: "ignore" }),
    )
    .pipe(Effect.orElseSucceed(() => ""));
  const home = entry.trim().split(":")[5];
  const path = yield* Path.Path;
  return yield* resolveBaseDir(home ? path.join(home, CIEL_HOME_DIRECTORY) : undefined);
});

const aptOffers = Effect.fn("browserSetup.aptOffers")(function* (name: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const policy = yield* spawner
    .string(ChildProcess.make("apt-cache", ["policy", name], { stdin: "ignore", stderr: "ignore" }))
    .pipe(Effect.orElseSucceed(() => ""));
  const candidate = /Candidate:\s*(\S+)/.exec(policy)?.[1];
  return candidate !== undefined && candidate !== "(none)";
});

const installedBrowser = Effect.fn("browserSetup.installedBrowser")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(baseDir, "tools", "chrome-headless-shell");
  for (const platform of yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []))) {
    for (const version of yield* fs
      .readDirectory(path.join(root, platform))
      .pipe(Effect.orElseSucceed(() => []))) {
      const executable = path.join(root, platform, version, "chrome-headless-shell");
      if (yield* fs.exists(executable).pipe(Effect.orElseSucceed(() => false))) {
        return Option.some(executable);
      }
    }
  }
  return Option.none<string>();
});

/**
 * Chrome starts without fonts, but pages then render no text. Without
 * fontconfig there is no `fc-match` at all, which counts as no font.
 */
const fontAvailable = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const font = yield* spawner
    .string(
      ChildProcess.make("fc-match", ["--format=%{file}", "sans-serif"], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  return font.trim() !== "";
}).pipe(Effect.withSpan("browserSetup.fontAvailable"));

const FONT_PACKAGES = ["fontconfig", "fonts-liberation"];

const browserSetupCommand = Command.make("setup", { baseDir: baseDirFlag }).pipe(
  Command.withDescription(
    "Set up this Linux host for Ciel's browser: allow Chrome's sandbox and install its libraries and fonts.",
  ),
  Command.withHandler(({ baseDir }) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") {
        return yield* Console.log("Nothing to set up: Ciel's browser runs as is on this system.");
      }
      const fs = yield* FileSystem.FileSystem;
      const isRoot = (yield* HostProcess.UserId) === 0;
      const env = yield* HostProcess.Environment;
      const baseDirPath = yield* setupBaseDir(baseDir);
      // sudo resets the environment, so a chosen home has to be on the command line.
      const baseDirArgs =
        Option.isSome(baseDir) || env.CIEL_HOME !== undefined ? ["--base-dir", baseDirPath] : [];
      const setupCommand = yield* resolveRootCliCommand(
        PreviewBrowserHost.SETUP_SUBCOMMAND,
        baseDirArgs,
      );
      // Root, unless sudo came from another user, is likely the server's own account.
      const rootWarning =
        isRoot && (env.SUDO_USER ?? "root") === "root" && !PreviewBrowserHost.sandboxDisabled(env)
          ? new PreviewBrowserHost.PreviewBrowserRootError({
              serveCommand: (yield* resolveHostCliCommand("serve", baseDirArgs)).command,
            }).message
          : undefined;

      const restricted = yield* PreviewBrowserHost.usernsRestricted;
      // Each data folder has its own profile, so another folder's profile never counts here.
      const profile = yield* PreviewBrowserHost.appArmorProfile(baseDirPath);
      // A profile on disk for this folder that no longer names Chrome under it does not count.
      const staleProfile =
        !isRoot &&
        restricted &&
        (yield* fs.readFileString(profile.path).pipe(
          Effect.map((contents) => !contents.includes(profile.attachment)),
          Effect.orElseSucceed(() => false),
        ));
      // The kernel can lack a profile that is on disk, as on a host restored from an image,
      // and only root can read the loaded list, so root reloads it on every run.
      const needsProfile = isRoot
        ? restricted
        : staleProfile || (yield* PreviewBrowserHost.sandboxBlocked(baseDirPath));
      const reloadHint =
        restricted && !isRoot
          ? `\nIf the browser still reports a blocked sandbox, the AppArmor profile at ${profile.path} is not loaded. To load it, run:\n\n  ${setupCommand}\n`
          : "";
      const browser = yield* installedBrowser(baseDirPath);
      // Setup runs the Chrome it finds, and a link below `tools` can lead elsewhere.
      if (Option.isSome(browser)) {
        const match = yield* findT3CodeData({ paths: [browser.value], stateDirs: [] });
        if (match !== undefined) return yield* t3CodeDataError(match);
      }
      const missing = Option.isSome(browser)
        ? yield* PreviewBrowserHost.missingLibraries(browser.value)
        : [];
      const needsFonts = !(yield* fontAvailable);
      const hasApt = yield* fs.exists("/usr/bin/apt-get").pipe(Effect.orElseSucceed(() => false));

      if (!needsProfile && missing.length === 0 && !needsFonts) {
        const firstUse =
          "Ciel's browser installs on first use; if it then reports missing libraries, run this again.";
        // Without root the loaded profiles cannot be read, so only the file on disk is known.
        const state =
          restricted && !isRoot
            ? `Ciel's AppArmor profile for this data folder is installed at ${profile.path}. ${
                Option.isSome(browser)
                  ? "Ciel's browser has the libraries and fonts it needs."
                  : firstUse
              }`
            : Option.isSome(browser)
              ? "This host is ready for Ciel's browser."
              : `Chrome's sandbox is allowed here. ${firstUse}`;
        return yield* Console.log(rootWarning ?? state + reloadHint);
      }

      if (!isRoot) {
        if (staleProfile) {
          yield* Console.log(
            `The AppArmor profile at ${profile.path} no longer names Chrome under ${profile.baseDir}, so the sandbox can stay blocked there. Setup never overwrites a profile on disk, because an administrator may have edited it.`,
          );
        } else if (needsProfile) {
          yield* Console.log(
            `This host restricts the sandbox Ciel's browser runs in, and no Ciel profile for this data folder is installed. Setup installs an AppArmor profile at ${profile.path} that allows it for Chrome under ${profile.baseDir}.`,
          );
        }
        if (missing.length > 0) {
          yield* Console.log(
            `Ciel's browser is missing ${missing.join(", ")}; setup installs them.`,
          );
        }
        if (needsFonts) {
          yield* Console.log(
            "Ciel's browser needs fontconfig and system fonts; setup installs them.",
          );
        }
        // Setup as root only reloads a stale profile, so the file has to go first.
        return yield* Console.log(
          staleProfile
            ? `\nThis needs root. Delete the profile, then run setup to rewrite it:\n\n  sudo rm ${profile.path}\n  ${setupCommand}\n`
            : `\nThis needs root. Run:\n\n  ${setupCommand}\n`,
        );
      }

      // False when the profile on disk for this folder no longer names Chrome under it.
      let profileCovers = true;
      if (needsProfile) {
        // An existing profile may carry an administrator's edits, so it is reloaded as is.
        const profileOnDisk = yield* fs.readFileString(profile.path).pipe(Effect.option);
        if (Option.isNone(profileOnDisk)) {
          yield* fs.writeFileString(profile.path, profile.contents).pipe(
            Effect.mapError(
              (cause) =>
                new BrowserSetupStepError({
                  step: `write ${profile.path}`,
                  detail: cause.message,
                }),
            ),
          );
        }
        yield* runStep("load the AppArmor profile", "apparmor_parser", ["-r", profile.path]);
        profileCovers =
          Option.isNone(profileOnDisk) || profileOnDisk.value.includes(profile.attachment);
        yield* Console.log(
          Option.isNone(profileOnDisk)
            ? `Wrote and loaded the AppArmor profile at ${profile.path} that allows Chrome's sandbox for Ciel's browser under ${profile.baseDir}.`
            : profileCovers
              ? `Reloaded the AppArmor profile at ${profile.path} that allows Chrome's sandbox for Ciel's browser under ${profile.baseDir}.`
              : `Reloaded the AppArmor profile at ${profile.path}, but it no longer names Chrome under ${profile.baseDir}, so the sandbox can stay blocked there. Delete that file and run this again to rewrite it.`,
        );
      }

      if ((missing.length > 0 || needsFonts) && !hasApt) {
        if (missing.length > 0) {
          yield* Console.log(
            `Ciel's browser is missing ${missing.join(", ")}. Install them with your package manager, then run this again.`,
          );
        }
        if (needsFonts) {
          yield* Console.log(
            "Ciel's browser needs fontconfig and system fonts. Install them with your package manager, then run this again.",
          );
        }
        return;
      }
      if (missing.length > 0 || needsFonts) {
        yield* runStep("refresh the package lists", "apt-get", ["update"]);
      }

      if (missing.length > 0) {
        const packages = yield* Effect.forEach(PreviewBrowserHost.DEBIAN_PACKAGES, (names) =>
          Effect.findFirst(names, aptOffers).pipe(Effect.map(Option.getOrElse(() => names[0]!))),
        );
        yield* runStep("install the browser's libraries", "apt-get", [
          "install",
          "-y",
          "--no-install-recommends",
          ...packages,
        ]);
        yield* Console.log("Installed the browser's libraries.");
      }

      if (needsFonts) {
        yield* runStep("install the browser's fonts", "apt-get", [
          "install",
          "-y",
          "--no-install-recommends",
          ...FONT_PACKAGES,
        ]);
        if (!(yield* fontAvailable)) {
          return yield* Console.log(
            "Font packages are installed, but Fontconfig still finds no system font. Check its configuration and run setup again.",
          );
        }
        yield* Console.log(
          "Installed the browser's fonts. Restart the Ciel server if browser tabs were already open.",
        );
      }

      yield* Console.log(
        rootWarning ??
          (profileCovers
            ? "This host is ready for Ciel's browser."
            : `Ciel's browser under ${profile.baseDir} may still report a blocked sandbox until its AppArmor profile names it.`),
      );
    }),
  ),
);

export const browserCommand = Command.make("browser").pipe(
  Command.withDescription("Manage Ciel's headless browser on this host."),
  Command.withSubcommands([browserSetupCommand]),
);
