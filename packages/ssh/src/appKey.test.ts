import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { appKeyIdentityFiles, buildAuthorizedKeysInstallScript, makeSshAppKey } from "./appKey.ts";

// These tests run the remote POSIX script and the real ssh-keygen.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const PUBLIC_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGNpZWwtdGVzdC1rZXk ciel@desk";
const target = { alias: "devbox", hostname: "devbox", username: null, port: null };

const runInstallScript = (home: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("sh", ["-s"], {
        env: { HOME: home },
        extendEnv: true,
        stdin: {
          stream: Stream.make(
            new TextEncoder().encode(buildAuthorizedKeysInstallScript(PUBLIC_KEY)),
          ),
          endOnDone: true,
        },
      }),
    );
    return Number(yield* child.exitCode);
  }).pipe(Effect.scoped);

const sshConfigSpawner = (stdout: string, exitCode = 0) =>
  ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(123),
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    ),
  );

describe("ssh app key", () => {
  it.effect.skipIf(windowsHost)("adds the key to authorized_keys once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cases = [
        { name: "no .ssh folder", existing: null, expected: `${PUBLIC_KEY}\n` },
        { name: "empty file", existing: "", expected: `${PUBLIC_KEY}\n` },
        {
          name: "no trailing newline",
          existing: "ssh-rsa AAAAB3other user@laptop",
          expected: `ssh-rsa AAAAB3other user@laptop\n${PUBLIC_KEY}\n`,
        },
        {
          name: "key only in a commented-out line",
          existing: `# ${PUBLIC_KEY}\n`,
          expected: `# ${PUBLIC_KEY}\n${PUBLIC_KEY}\n`,
        },
        {
          name: "key already there under another comment",
          existing:
            "ssh-rsa AAAAB3other user@laptop\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGNpZWwtdGVzdC1rZXk old\n",
          expected:
            "ssh-rsa AAAAB3other user@laptop\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGNpZWwtdGVzdC1rZXk old\n",
        },
      ];
      for (const testCase of cases) {
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-app-key-home-" });
        const authorizedKeys = path.join(home, ".ssh", "authorized_keys");
        if (testCase.existing !== null) {
          yield* fs.makeDirectory(path.join(home, ".ssh"), { mode: 0o755 });
          yield* fs.writeFileString(authorizedKeys, testCase.existing, { mode: 0o644 });
        }

        assert.equal(yield* runInstallScript(home), 0, testCase.name);
        assert.equal(yield* runInstallScript(home), 0, testCase.name);

        assert.equal(yield* fs.readFileString(authorizedKeys), testCase.expected, testCase.name);
        const folderMode = (yield* fs.stat(path.join(home, ".ssh"))).mode & 0o777;
        const fileMode = (yield* fs.stat(authorizedKeys)).mode & 0o777;
        // Only what the script creates gets private modes; the user's own files keep theirs.
        assert.deepEqual(
          [folderMode, fileMode],
          testCase.existing === null ? [0o700, 0o600] : [0o755, 0o644],
          testCase.name,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(windowsHost)(
    "creates one key pair, offers it only to recorded hosts, and keeps it without its public file",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "ciel-app-key-" }),
          "ssh-app-key",
        );
        const appKey = yield* makeSshAppKey(directory);
        const otherTarget = { ...target, alias: "other", hostname: "other" };
        const privateKeyPath = path.join(directory, "id_ed25519");

        assert.isNull(yield* appKey.installedPrivateKeyPath(target));
        const publicKey = yield* appKey.ensurePublicKey;
        assert.match(publicKey, /^ssh-ed25519 \S+ ciel@\S+$/u);
        assert.equal((yield* fs.stat(privateKeyPath)).mode & 0o777, 0o600);
        assert.equal(yield* appKey.ensurePublicKey, publicKey);
        assert.isNull(yield* appKey.installedPrivateKeyPath(target));

        yield* appKey.recordInstalled(target);
        assert.equal(yield* appKey.installedPrivateKeyPath(target), privateKeyPath);
        assert.isNull(yield* appKey.installedPrivateKeyPath(otherTarget));

        const privateKey = yield* fs.readFileString(privateKeyPath);
        yield* fs.remove(`${privateKeyPath}.pub`);
        assert.equal(
          (yield* appKey.ensurePublicKey).split(" ").slice(0, 2).join(" "),
          publicKey.split(" ").slice(0, 2).join(" "),
        );
        assert.equal(yield* fs.readFileString(privateKeyPath), privateKey);
        assert.equal(yield* appKey.installedPrivateKeyPath(target), privateKeyPath);

        // A new key pair is in no host's authorized_keys yet.
        yield* fs.remove(privateKeyPath);
        assert.notEqual(yield* appKey.ensurePublicKey, publicKey);
        assert.isNull(yield* appKey.installedPrivateKeyPath(target));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(windowsHost)("keeps the key when it cannot tell whether the key exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "ciel-app-key-" }),
        "ssh-app-key",
      );
      const privateKeyPath = path.join(directory, "id_ed25519");
      yield* (yield* makeSshAppKey(directory)).ensurePublicKey;
      const privateKey = yield* fs.readFileString(privateKeyPath);

      const failingFs: FileSystem.FileSystem = {
        ...fs,
        exists: (file) =>
          file === privateKeyPath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "exists",
                  pathOrDescriptor: file,
                }),
              )
            : fs.exists(file),
      };
      const appKey = yield* makeSshAppKey(directory).pipe(
        Effect.provideService(FileSystem.FileSystem, failingFs),
      );
      assert.isTrue(Result.isFailure(yield* Effect.result(appKey.ensurePublicKey)));
      assert.equal(yield* fs.readFileString(privateKeyPath), privateKey);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("offers the app key without dropping the identities ssh would use", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-app-key-home-" });
      yield* fs.makeDirectory(path.join(home, ".ssh"));
      yield* fs.writeFileString(path.join(home, ".ssh", "id_ed25519"), "");
      const appKeyPath = "/data/ssh-app-key/id_ed25519";
      const identityFiles = (stdout: string, exitCode = 0) =>
        appKeyIdentityFiles(target, appKeyPath).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            sshConfigSpawner(stdout, exitCode),
          ),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );

      assert.deepEqual(
        yield* identityFiles(
          "user julius\nidentityfile ~/.ssh/id_rsa\nidentityfile ~/.ssh/id_ecdsa\nidentityfile ~/.ssh/id_ed25519\nidentityfile ~/.ssh/id_ed25519_sk\n",
        ),
        [path.join(home, ".ssh", "id_ed25519"), appKeyPath],
      );
      assert.deepEqual(yield* identityFiles("identityfile ~/.ssh/work_key\n"), [appKeyPath]);
      assert.deepEqual(yield* identityFiles("", 255), []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
