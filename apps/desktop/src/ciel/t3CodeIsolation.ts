// @effect-diagnostics nodeBuiltinImport:off - runs at startup, before any Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { removeT3CodeEnv } from "@t3tools/shared/cielIdentity";
import {
  assertNotT3CodeData,
  realPathOf,
  t3CodeDataMessage,
  unresolvedLinksMessage,
} from "@t3tools/shared/t3CodeHome";
import * as Option from "effect/Option";

import { isDevelopmentEnvironment } from "../app/DesktopEarlyElectronStartup.ts";
import { resolveAppDataDirectory } from "../app/DesktopEnvironment.ts";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "../app/DesktopStatePaths.ts";
import { T3_CODE_PROFILE_NAMES, userDataDirectoryName } from "../app/DesktopUserData.ts";

const trimmed = (value: string | undefined): Option.Option<string> => {
  const text = value?.trim();
  return text ? Option.some(text) : Option.none();
};

const realPathOrThrow = (path: string): string => {
  const real = realPathOf(path);
  if (real === undefined) throw new Error(unresolvedLinksMessage(path));
  return real;
};

/** The data folder entries the app opens itself before its server checks the folder. */
const openedBeforeServer = (baseDir: string, stateDir: string): ReadonlyArray<string> => {
  let entries: ReadonlyArray<string> = [];
  try {
    entries = NodeFS.readdirSync(stateDir);
  } catch {}
  return [
    baseDir,
    NodePath.join(baseDir, "bin"),
    stateDir,
    ...entries.map((entry) => NodePath.join(stateDir, entry)),
  ];
};

/** Throws when `userData`, by real path, is one of T3 Code's Electron profiles or inside one. */
const assertNotT3CodeProfile = (
  userData: string,
  appDataDirectory: string,
  platform: NodeJS.Platform,
): void => {
  const fold = (path: string) => (platform === "linux" ? path : path.toLowerCase());
  const real = fold(realPathOrThrow(userData));
  for (const name of T3_CODE_PROFILE_NAMES) {
    const profile = realPathOf(NodePath.join(appDataDirectory, name));
    if (profile === undefined) continue;
    const relative = NodePath.relative(fold(profile), real);
    if (relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative))) {
      throw new Error(t3CodeDataMessage(userData));
    }
  }
};

/**
 * Main runs this first. Deletes T3 Code's variables from `env`, writes CIEL_HOME back as its real
 * path so every later read uses the folder checked here, and throws when the data folder, a state
 * entry opened before the server runs, or the Electron profile is T3 Code's.
 */
export function isolateFromT3Code(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
}): void {
  const { env } = input;
  removeT3CodeEnv(env);
  const configuredHome = trimmed(env.CIEL_HOME);
  if (Option.isSome(configuredHome)) env.CIEL_HOME = realPathOrThrow(configuredHome.value);

  const t3Home = trimmed(env.CIEL_HOME);
  const isDevelopment = isDevelopmentEnvironment(env);
  const baseDir = resolveDesktopBaseDir({
    homeDirectory: input.homeDirectory,
    joinPath: NodePath.join,
    t3Home,
  });
  const stateDir = resolveDesktopStateDir({
    baseDir,
    isDevelopment,
    joinPath: NodePath.join,
    t3Home,
  });
  for (const path of openedBeforeServer(baseDir, stateDir)) assertNotT3CodeData(path);

  const appDataDirectory = resolveAppDataDirectory({
    platform: input.platform,
    homeDirectory: input.homeDirectory,
    joinPath: NodePath.join,
    appData: trimmed(env.APPDATA),
    xdgConfigHome: trimmed(env.XDG_CONFIG_HOME),
  });
  assertNotT3CodeProfile(
    NodePath.join(appDataDirectory, userDataDirectoryName(isDevelopment)),
    appDataDirectory,
    input.platform,
  );
}
