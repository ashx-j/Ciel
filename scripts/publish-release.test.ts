import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { parseChecksums } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { cliArchiveFileName } from "./build-cli-archive.ts";
import { isChecksummedReleaseFile, mergeChecksums, publishRelease } from "./publish-release.ts";

const digest = (fill: string) => fill.repeat(64);

it("merges a machine's archives into the release's SHA256SUMS without dropping the other machine's", () => {
  const linux = cliArchiveFileName("0.2.0", "linux", "x64");
  const windows = cliArchiveFileName("0.2.0", "win", "x64");
  const fromPc = mergeChecksums("", new Map([[windows, digest("A")]]));
  const merged = mergeChecksums(fromPc, new Map([[linux, digest("b")]]));

  assert.deepStrictEqual(
    parseChecksums(merged),
    new Map([
      [linux, digest("b")],
      [windows, digest("a")],
    ]),
  );
  // The SSH installer matches "<digest>  <name>" lines with grep.
  assert.include(merged, `${digest("b")}  ${linux}\n`);
});

it("replaces the line of an archive uploaded again", () => {
  const linux = cliArchiveFileName("0.2.0", "linux", "x64");
  const first = mergeChecksums("", new Map([[linux, digest("1")]]));
  const again = mergeChecksums(first, new Map([[linux, digest("2")]]));

  assert.equal(again, `${digest("2")}  ${linux}\n`);
});

it("checksums only server archives, which installs verify", () => {
  assert.isTrue(isChecksummedReleaseFile(cliArchiveFileName("0.2.0", "linux", "arm64")));
  assert.isTrue(isChecksummedReleaseFile(cliArchiveFileName("0.2.0", "win", "x64")));
  assert.isFalse(isChecksummedReleaseFile("Ciel-0.2.0-x64.exe"));
  assert.isFalse(isChecksummedReleaseFile("latest.yml"));
});

const HEAD = "0".repeat(40);

/**
 * Runs publish-release against a fake `gh` that answers `release view` with `draftAssets`, or as
 * a missing release when it is undefined. Returns the outcome and the `gh` command lines it ran.
 */
const publishWith = (
  draftAssets: ReadonlyArray<string> | undefined,
  fileNames: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "publish-release-test-" });
    const files = fileNames.map((name) => path.join(dir, name));
    for (const file of files) yield* fs.writeFileString(file, "build output");

    const ghCalls: Array<string> = [];
    const answer = (command: string, args: ReadonlyArray<unknown>) => {
      if (command === "git") return { stdout: `${HEAD}\n`, exitCode: 0 };
      ghCalls.push(args.join(" "));
      if (args[1] !== "view") return { stdout: "", exitCode: 0 };
      return draftAssets === undefined
        ? { stdout: "", exitCode: 1 }
        : {
            stdout: JSON.stringify({
              isDraft: true,
              targetCommitish: HEAD,
              assets: draftAssets.map((name) => ({ name })),
            }),
            exitCode: 0,
          };
    };
    const spawner = ChildProcessSpawner.make((command) => {
      const result =
        command._tag === "StandardCommand"
          ? answer(command.command, command.args)
          : { stdout: "", exitCode: 127 };
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(result.stdout)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });
    const outcome = yield* publishRelease({
      version: "0.2.0-preview.20261214.1",
      files,
      prerelease: true,
      publish: true,
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      // On Windows and macOS resolveSpawnCommand would hand the fake git's full path, or a shell line.
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.result,
    );
    return { outcome, ghCalls };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("refuses a release without latest.yml before it creates or uploads anything", () =>
  Effect.gen(function* () {
    const { outcome, ghCalls } = yield* publishWith(undefined, [
      cliArchiveFileName("0.2.0-preview.20261214.1", "linux", "x64"),
    ]);

    assert.isTrue(Result.isFailure(outcome));
    assert.include(Result.isFailure(outcome) ? outcome.failure.message : "", "latest.yml");
    assert.deepStrictEqual(ghCalls.length, 1);
    assert.match(ghCalls[0] ?? "", /^release view /);
  }),
);

it.effect.each([
  ["this upload holds latest.yml", undefined, ["latest.yml"]],
  [
    "the draft already holds latest.yml",
    ["latest.yml"],
    [cliArchiveFileName("0.2.0-preview.20261214.1", "linux", "x64")],
  ],
] as const)("publishes when %s", ([, draftAssets, fileNames]) =>
  Effect.gen(function* () {
    const { outcome, ghCalls } = yield* publishWith(draftAssets, fileNames);

    assert.isTrue(Result.isSuccess(outcome));
    assert.match(ghCalls.at(-1) ?? "", /^release edit .* --draft=false$/);
  }),
);
