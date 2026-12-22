#!/usr/bin/env node
/**
 * Uploads release files to Ciel's GitHub release feed with the `gh` CLI, which uses its own
 * stored login. The Windows installer is built on the PC and the server archive on Linux, so each
 * machine runs this for its own files against the same release.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CLI_RELEASE_CHECKSUMS_FILE, parseChecksums } from "@t3tools/shared/cliRelease";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import { requireReleaseVersion } from "./lib/release-version.ts";

export const RELEASE_REPOSITORY = "ashx-j/Ciel";
const MODEL_MANIFEST_PATH = "apps/server/src/provider/model-manifest.json";
const DESKTOP_UPDATE_FILE = "latest.yml";

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("..", import.meta.url))),
);

export class PublishReleaseCommandError extends Schema.TaggedError<PublishReleaseCommandError>()(
  "PublishReleaseCommandError",
  { command: Schema.String, exitCode: Schema.Int, stderr: Schema.String },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.${this.stderr ? `\n${this.stderr}` : ""}`;
  }
}

export class PublishReleaseInputError extends Schema.TaggedError<PublishReleaseInputError>()(
  "PublishReleaseInputError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

const decodeReleaseView = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      isDraft: Schema.Boolean,
      targetCommitish: Schema.String,
      assets: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  ),
);

/** Server archives are the files installs verify against SHA256SUMS. */
export const isChecksummedReleaseFile = (fileName: string): boolean =>
  /^ciel-.+\.(?:tar\.gz|zip)$/.test(fileName);

/** The release's SHA256SUMS with `updates` replacing or adding lines, one per file, sorted by name. */
export function mergeChecksums(existing: string, updates: ReadonlyMap<string, string>): string {
  const merged = new Map(parseChecksums(existing));
  for (const [fileName, digest] of updates) merged.set(fileName, digest.toLowerCase());
  return [...merged.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([fileName, digest]) => `${digest}  ${fileName}\n`)
    .join("");
}

const run = Effect.fn("publishRelease.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly allowFailure?: boolean } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repoRoot = yield* RepoRoot;
  const resolved = yield* resolveSpawnCommand(command, args);
  const child = yield* spawner.spawn(
    ChildProcess.make(resolved.command, resolved.args, {
      cwd: repoRoot,
      shell: resolved.shell,
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
  const text = <E>(stream: Stream.Stream<Uint8Array, E>) =>
    stream.pipe(Stream.decodeText(), Stream.mkString);
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [text(child.stdout), text(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  );
  if (exitCode !== 0 && options.allowFailure !== true) {
    return yield* new PublishReleaseCommandError({
      command: `${command} ${args.slice(0, 2).join(" ")}`,
      exitCode,
      stderr: stderr.trim(),
    });
  }
  return { stdout, stderr, exitCode };
}, Effect.scoped);

const sha256File = Effect.fn("publishRelease.sha256File")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(filePath);
  const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes));
  return Buffer.from(digest).toString("hex");
});

export const publishRelease = Effect.fn("publishRelease")(function* (input: {
  readonly version: string;
  readonly files: ReadonlyArray<string>;
  readonly prerelease: boolean;
  readonly publish: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tag = `v${yield* requireReleaseVersion(input.version)}`;
  const repo = ["--repo", RELEASE_REPOSITORY];

  // Servers fetch the model list from the newest release, so every release carries this commit's.
  const files = [
    ...input.files.map((file) => path.resolve(file)),
    path.join(yield* RepoRoot, MODEL_MANIFEST_PATH),
  ];
  for (const file of files) {
    if (!(yield* fs.exists(file))) {
      return yield* new PublishReleaseInputError({ reason: `${file} does not exist.` });
    }
    if (path.basename(file) === CLI_RELEASE_CHECKSUMS_FILE) {
      return yield* new PublishReleaseInputError({
        reason: `${CLI_RELEASE_CHECKSUMS_FILE} is written by this command; leave it out.`,
      });
    }
  }

  // Hashed before the upload, so a file rebuilt meanwhile cannot get another file's checksum.
  const checksummed = new Map<string, string>();
  for (const file of files) {
    const name = path.basename(file);
    if (isChecksummedReleaseFile(name)) checksummed.set(name, yield* sha256File(file));
  }

  const head = (yield* run("git", ["rev-parse", "HEAD"])).stdout.trim();
  const view = yield* run(
    "gh",
    ["release", "view", tag, ...repo, "--json", "isDraft,targetCommitish,assets"],
    { allowFailure: true },
  );
  const existing = view.exitCode === 0 ? yield* decodeReleaseView(view.stdout) : undefined;
  if (existing !== undefined && !existing.isDraft) {
    return yield* new PublishReleaseInputError({
      reason: `${tag} is already published, and installs may be reading it. Publish a new version instead.`,
    });
  }
  if (existing !== undefined && existing.targetCommitish !== head) {
    return yield* new PublishReleaseInputError({
      reason: `The draft ${tag} was started at ${existing.targetCommitish}, but this checkout is at ${head}. Build every file of a release from the same commit.`,
    });
  }
  // Installed apps take one release from the feed and fail when it lacks latest.yml, without
  // trying an older one. See docs/releasing.md.
  if (
    input.publish &&
    !files.some((file) => path.basename(file) === DESKTOP_UPDATE_FILE) &&
    !existing?.assets.some((asset) => asset.name === DESKTOP_UPDATE_FILE)
  ) {
    return yield* new PublishReleaseInputError({
      reason: `${tag} has no ${DESKTOP_UPDATE_FILE}, so installed desktop apps would stop updating. Publish with the upload of the Windows installer's files.`,
    });
  }
  if (existing === undefined) {
    yield* Effect.log(`[publish-release] Creating draft release ${tag} at ${head}...`);
    yield* run("gh", [
      "release",
      "create",
      tag,
      ...repo,
      "--draft",
      "--target",
      head,
      "--title",
      `Ciel ${input.version}`,
      "--notes",
      "",
      ...(input.prerelease ? ["--prerelease"] : []),
    ]);
  }

  if (files.length > 0) {
    yield* Effect.log(`[publish-release] Uploading ${files.length} file(s) to ${tag}...`);
    yield* run("gh", ["release", "upload", tag, ...repo, "--clobber", ...files]);
  }

  if (checksummed.size > 0) {
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-publish-" });
    const checksumsPath = path.join(scratch, CLI_RELEASE_CHECKSUMS_FILE);
    // A failed download must not replace the other machine's lines with this machine's alone.
    const previous = existing?.assets.some((asset) => asset.name === CLI_RELEASE_CHECKSUMS_FILE)
      ? yield* run("gh", [
          "release",
          "download",
          tag,
          ...repo,
          "--pattern",
          CLI_RELEASE_CHECKSUMS_FILE,
          "--dir",
          scratch,
        ]).pipe(Effect.andThen(fs.readFileString(checksumsPath)))
      : "";
    yield* fs.writeFileString(checksumsPath, mergeChecksums(previous, checksummed));
    yield* Effect.log(`[publish-release] Updating ${CLI_RELEASE_CHECKSUMS_FILE}...`);
    yield* run("gh", ["release", "upload", tag, ...repo, "--clobber", checksumsPath]);
  }

  if (existing !== undefined && input.prerelease) {
    yield* run("gh", ["release", "edit", tag, ...repo, "--prerelease"]);
  }
  if (input.publish) {
    yield* Effect.log(`[publish-release] Publishing ${tag}...`);
    yield* run("gh", ["release", "edit", tag, ...repo, "--draft=false"]);
  }
  yield* Effect.log(
    `[publish-release] Done: https://github.com/${RELEASE_REPOSITORY}/releases/tag/${tag}`,
  );
}, Effect.scoped);

const command = Command.make(
  "publish-release",
  {
    version: Flag.String("version").pipe(
      Flag.withDescription("Release version; the release is tagged v<version>."),
    ),
    prerelease: Flag.Boolean("prerelease").pipe(
      Flag.withDescription("Mark the release as a prerelease."),
      Flag.withDefault(false),
    ),
    publish: Flag.Boolean("publish").pipe(
      Flag.withDescription(
        "Turn the draft into a published release. Installs see only published releases.",
      ),
      Flag.withDefault(false),
    ),
    files: Argument.String("file").pipe(
      Argument.withDescription("Build outputs to upload, such as release/ciel-*.tar.gz."),
      Argument.variadic(),
    ),
  },
  publishRelease,
).pipe(
  Command.withDescription(
    `Upload release files to ${RELEASE_REPOSITORY}'s GitHub release v<version> and keep its SHA256SUMS current.`,
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
