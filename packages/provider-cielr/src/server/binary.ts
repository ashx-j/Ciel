import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import type { CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";

export const CIELR_PATH_ENV = "CIEL_CIELR_PATH";

/** Where the cielR that runs came from, in the order the resolver tries them. */
export type CielrBinarySource = "setting" | "environment" | "bundled" | "path";

/** An override that names a file that does not exist. The resolver then tries the next source. */
export interface CielrMissingOverride {
  readonly source: "setting" | "environment";
  readonly path: string;
}

export interface CielrBinary {
  readonly command: string;
  readonly source: CielrBinarySource;
  readonly missingOverrides?: ReadonlyArray<CielrMissingOverride>;
}

const SOURCE_DESCRIPTIONS: Record<CielrBinarySource, string> = {
  setting: "the provider's binary path setting",
  environment: CIELR_PATH_ENV,
  bundled: "the cielr bundled with Ciel",
  path: "cielr on PATH",
};

/** A sentence for each override that names a missing file, for the provider status. */
export function describeMissingCielrOverrides(binary: CielrBinary): string {
  return (binary.missingOverrides ?? [])
    .map(
      (missing) =>
        `${missing.source === "setting" ? "The binary path setting" : CIELR_PATH_ENV} names ${missing.path}, which does not exist.`,
    )
    .join(" ");
}

/** Sentences for the provider status that name the binary in use and any missing override. */
export function describeCielrBinary(binary: CielrBinary): string {
  const inUse =
    binary.source === "path"
      ? "Runs cielr from PATH."
      : `Runs ${binary.command}, from ${SOURCE_DESCRIPTIONS[binary.source]}.`;
  const missing = describeMissingCielrOverrides(binary);
  return missing ? `${missing} ${inUse}` : inUse;
}

/**
 * `cielr/<platform>-<arch>/cielr[.exe]` beside the running module (`dist-exe/`), in its parent
 * (`apps/server/` from `dist/bin.mjs`), and in `apps/server/` of a source checkout. The last also
 * finds the desktop app's `resources/apps/server/`, from `resources/server.asar/apps/server/dist/`.
 */
export function bundledCielrCandidates(
  path: Path.Path,
  platform: NodeJS.Platform,
  architecture: NodeJS.Architecture,
  moduleDirectory: string = import.meta.dirname,
): ReadonlyArray<string> {
  const relative = [
    "cielr",
    `${platform}-${architecture}`,
    platform === "win32" ? "cielr.exe" : "cielr",
  ];
  return [
    path.resolve(moduleDirectory, ...relative),
    path.resolve(moduleDirectory, "..", ...relative),
    path.resolve(moduleDirectory, "../../../../apps/server", ...relative),
  ];
}

/**
 * Picks the cielR to run: the `binaryPath` setting, then `CIEL_CIELR_PATH`, then the bundled
 * binary, then `cielr` on PATH. The first 3 are used only when the file exists. A leading `~` in
 * an override is the home directory. An override that names a missing file is kept in
 * `missingOverrides`, so the provider status can say so.
 */
export const resolveCielrBinary = Effect.fn("resolveCielrBinary")(function* (input: {
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly bundledCandidates?: ReadonlyArray<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const isFile = (candidate: string) =>
    fileSystem.stat(candidate).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  const missingOverrides: Array<CielrMissingOverride> = [];
  const overrides = [
    ["setting", input.binaryPath],
    ["environment", input.environment[CIELR_PATH_ENV] ?? ""],
  ] as const;
  for (const [source, value] of overrides) {
    const candidate = expandHomePath(value.trim(), home);
    if (candidate.length === 0) continue;
    if (yield* isFile(candidate)) {
      return {
        command: candidate,
        source,
        ...(missingOverrides.length === 0 ? {} : { missingOverrides }),
      } satisfies CielrBinary;
    }
    missingOverrides.push({ source, path: candidate });
  }
  const withMissing = missingOverrides.length === 0 ? {} : { missingOverrides };
  const bundled =
    input.bundledCandidates ??
    bundledCielrCandidates(path, yield* HostProcess.Platform, yield* HostProcess.Architecture);
  for (const candidate of bundled) {
    if (yield* isFile(candidate)) {
      return { command: candidate, source: "bundled", ...withMissing } satisfies CielrBinary;
    }
  }
  return { command: "cielr", source: "path", ...withMissing } satisfies CielrBinary;
});

export class CielrLaunchArgsError extends Schema.TaggedError<CielrLaunchArgsError>()(
  "CielrLaunchArgsError",
  { argument: Schema.String },
) {
  override get message(): string {
    return `cielR launch argument '${this.argument}' is set by Ciel and cannot be overridden.`;
  }
}

/** The `launchArgs` setting as `cielr acp` arguments. Ciel owns `--route`. */
export function resolveCielrLaunchArgs(
  launchArgs: string,
): Effect.Effect<ReadonlyArray<string>, CielrLaunchArgsError> {
  const args = tokenizeCliArgs(launchArgs);
  const route = args.find((arg) => arg === "--route" || arg.startsWith("--route="));
  return route === undefined
    ? Effect.succeed(args)
    : Effect.fail(new CielrLaunchArgsError({ argument: "--route" }));
}

/**
 * The environment of every cielR command of an instance. `CIELR_CLAUDE_PATH` and
 * `CIELR_CLAUDE_CONFIG_DIR` are cielR's only source for these, and it reads empty as unset. An
 * empty setting is not passed, so a value from the instance's environment still applies.
 */
export function cielrEnvironment(
  settings: Pick<CielrSettings, "claudePath" | "claudeConfigDir">,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const claudePath = settings.claudePath?.trim();
  const claudeConfigDir = settings.claudeConfigDir?.trim();
  return {
    ...environment,
    ...(claudePath ? { CIELR_CLAUDE_PATH: claudePath } : {}),
    ...(claudeConfigDir ? { CIELR_CLAUDE_CONFIG_DIR: claudeConfigDir } : {}),
  };
}

/** Runs one short cielR command to its end and collects its output. */
export const runCielrCommand = Effect.fn("runCielrCommand")(function* (input: {
  readonly binary: CielrBinary;
  readonly route: CielrRoute;
  readonly args: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly stdin?: string;
}) {
  const args = [...input.args, "--route", input.route];
  const spawnCommand = yield* resolveSpawnCommand(input.binary.command, args, {
    env: input.environment,
  });
  return yield* spawnAndCollect(
    input.binary.command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: input.environment,
      shell: spawnCommand.shell,
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      ...(input.stdin === undefined
        ? {}
        : { stdin: Stream.make(new TextEncoder().encode(input.stdin)) }),
    }),
  );
});
