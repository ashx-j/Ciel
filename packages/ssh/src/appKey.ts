import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { SshAuthOptions } from "./auth.ts";
import { runSshCommand, shellSingleQuote } from "./command.ts";
import { SshAppKeyError } from "./errors.ts";

const APP_KEY_FILE_NAME = "id_ed25519";
const APP_KEY_INSTALL_TIMEOUT_MS = 20_000;

/** One key pair per app install, offered to every host next to the user's own identities. */
export interface SshAppKeyShape {
  /** The private key's path once the key pair exists, otherwise null. */
  readonly existingPrivateKeyPath: Effect.Effect<string | null>;
  /** The public key line, after creating the key pair when it does not exist yet. */
  readonly ensurePublicKey: Effect.Effect<string, SshAppKeyError>;
}

const runKeyTool = Effect.fn("ssh/appKey.runKeyTool")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(ChildProcess.make(command, args));
  const [stderr, exitCode] = yield* Effect.all(
    [child.stderr.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
    { concurrency: "unbounded" },
  );
  if (Number(exitCode) !== 0) {
    return yield* new SshAppKeyError({
      message: `${command} exited with ${Number(exitCode)}: ${stderr.trim()}`,
    });
  }
}, Effect.scoped);

// ssh ignores a private key that other accounts can read. On Windows that is the file's ACL, which
// inherits from the profile folder, so it keeps only the current user.
const restrictPrivateKey = Effect.fn("ssh/appKey.restrictPrivateKey")(function* (
  privateKeyPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if ((yield* HostProcess.Platform) !== "win32") {
    return yield* fs.chmod(privateKeyPath, 0o600);
  }
  const env = yield* HostProcess.Environment;
  const user = env.USERDOMAIN ? `${env.USERDOMAIN}\\${env.USERNAME}` : env.USERNAME;
  if (!user) {
    return yield* new SshAppKeyError({ message: "Cannot tell which Windows user owns the key." });
  }
  yield* runKeyTool("icacls.exe", [privateKeyPath, "/inheritance:r", "/grant:r", `${user}:F`]);
});

export const makeSshAppKey = Effect.fn("ssh/appKey.make")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
  >();
  const keygen = (yield* HostProcess.Platform) === "win32" ? "ssh-keygen.exe" : "ssh-keygen";
  const hostname = yield* HostProcess.Hostname;
  const privateKeyPath = path.join(directory, APP_KEY_FILE_NAME);
  const publicKeyPath = `${privateKeyPath}.pub`;
  const lock = Semaphore.makeUnsafe(1);

  const keyPairExists = Effect.all([fs.exists(privateKeyPath), fs.exists(publicKeyPath)]).pipe(
    Effect.map(([privateKey, publicKey]) => privateKey && publicKey),
    Effect.orElseSucceed(() => false),
  );

  // A half-written pair from an interrupted run is replaced; ssh-keygen would stop to ask.
  const generate = Effect.gen(function* () {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fs.remove(privateKeyPath, { force: true });
    yield* fs.remove(publicKeyPath, { force: true });
    yield* runKeyTool(keygen, [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      `ciel@${hostname}`,
      "-f",
      privateKeyPath,
    ]);
    yield* restrictPrivateKey(privateKeyPath).pipe(
      Effect.tapError(() => fs.remove(privateKeyPath, { force: true }).pipe(Effect.ignore)),
    );
    yield* Effect.logInfo("ssh.appKey.created", { privateKeyPath });
  });

  const ensurePublicKey = Effect.gen(function* () {
    if (!(yield* keyPairExists)) {
      yield* generate;
    }
    return (yield* fs.readFileString(publicKeyPath)).trim();
  }).pipe(
    lock.withPermit,
    Effect.mapError((cause) =>
      cause._tag === "SshAppKeyError"
        ? cause
        : new SshAppKeyError({ message: "Failed to create the app's SSH key.", cause }),
    ),
    Effect.provide(context),
  );

  return {
    existingPrivateKeyPath: keyPairExists.pipe(
      Effect.map((exists) => (exists ? privateKeyPath : null)),
    ),
    ensurePublicKey,
  } satisfies SshAppKeyShape;
});

function parseIdentityFiles(sshConfigOutput: string): string[] {
  return sshConfigOutput
    .split(/\r?\n/u)
    .map((line) => /^identityfile\s+(.+)$/iu.exec(line.trim())?.[1])
    .filter((file) => file !== undefined);
}

const DEFAULT_IDENTITY_FILE = /^~[/\\]\.ssh[/\\]id_[a-z0-9_]+$/u;

// ssh tries its default ~/.ssh/id_* files only while no IdentityFile is set, and `-i` sets one.
// `ssh -G` lists those defaults when the user's config names none.
function isDefaultIdentityList(files: ReadonlyArray<string>): boolean {
  const names = files.map((file) => file.replace(/^~[/\\]\.ssh[/\\]/u, ""));
  return (
    files.every((file) => DEFAULT_IDENTITY_FILE.test(file)) &&
    names.includes("id_rsa") &&
    names.includes("id_ed25519")
  );
}

/**
 * The `-i` files that offer the app key without dropping any identity ssh would try on its own.
 * Empty when the user's config cannot be read, so ssh keeps its usual identities.
 */
export const appKeyIdentityFiles = Effect.fn("ssh/appKey.identityFiles")(function* (
  target: DesktopSshEnvironmentTarget,
  privateKeyPath: string,
) {
  const resolved = yield* runSshCommand(target, { preHostArgs: ["-G"] }).pipe(Effect.option);
  if (Option.isNone(resolved)) {
    return [];
  }
  const configured = parseIdentityFiles(resolved.value.stdout);
  if (!isDefaultIdentityList(configured)) {
    return [privateKeyPath];
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const defaults = yield* Effect.filter(
    configured.map((file) => path.join(home, file.slice(2))),
    (file) => fs.exists(file).pipe(Effect.orElseSucceed(() => false)),
  );
  return [...defaults, privateKeyPath];
});

/** Appends `publicKey` to the remote `~/.ssh/authorized_keys` unless the key is already there. */
export function buildAuthorizedKeysInstallScript(publicKey: string): string {
  return `umask 077
key=${shellSingleQuote(publicKey.trim())}
blob=$(printf '%s\\n' "$key" | cut -d ' ' -f 1,2)
dir="$HOME/.ssh"
file="$dir/authorized_keys"
[ -d "$dir" ] || mkdir "$dir" || exit 1
if [ -f "$file" ] && grep -qF -- "$blob" "$file"; then exit 0; fi
if [ -s "$file" ] && [ -n "$(tail -c 1 "$file")" ]; then printf '\\n' >> "$file" || exit 1; fi
printf '%s\\n' "$key" >> "$file"
`;
}

export const installAppKey = Effect.fn("ssh/appKey.install")(function* (
  target: DesktopSshEnvironmentTarget,
  publicKey: string,
  authOptions: SshAuthOptions,
) {
  yield* runSshCommand(target, {
    remoteCommandArgs: ["sh", "-s"],
    stdin: buildAuthorizedKeysInstallScript(publicKey),
    timeoutMs: APP_KEY_INSTALL_TIMEOUT_MS,
    ...authOptions,
  });
});
