import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { SshPasswordPromptError } from "./errors.ts";

export interface SshPasswordRequest {
  readonly destination: string;
  readonly username: string | null;
  /** ssh's own question, such as "julius@devbox's password:". */
  readonly prompt: string;
  readonly attempt: number;
  // False when the host does not offer publickey sign-in at this step, so the app key cannot help.
  readonly canInstallAppKey: boolean;
  // False once the user turned the app key down for this connection, so a retry keeps their choice.
  readonly installAppKeyDefault: boolean;
}

export interface SshPasswordAnswer {
  readonly secret: string;
  readonly installAppKey: boolean;
}

export interface SshHostKeyRequest {
  readonly destination: string;
  readonly username: string | null;
  /** The host as ssh names it in its question; a jump host when ssh is still on the way. */
  readonly host: string;
  readonly keyType: string;
  readonly fingerprint: string;
}

interface SshAskpassFile {
  readonly path: string;
  readonly contents: string;
  readonly mode?: number;
}

export interface SshAskpassHelperDescriptor {
  readonly helperPath: string;
  readonly files: ReadonlyArray<SshAskpassFile>;
}

/** A secret the user typed, and the one ssh question the askpass helper answers with it. */
export interface SshAuthAnswer {
  readonly prompt: string;
  readonly secret: string;
}

/** A host key the user trusted, answered only when ssh asks about this host and this key. */
export interface SshTrustedHostKey {
  readonly host: string;
  readonly fingerprint: string;
}

export interface SshAuthOptions {
  readonly authAnswer?: SshAuthAnswer | null;
  readonly batchMode?: "yes" | "no";
  readonly interactiveAuth?: boolean;
  /** Passed as `-i`, on top of the identities the user's own ssh config gives. */
  readonly identityFiles?: ReadonlyArray<string>;
  /** The helper appends every question ssh asks it to this file; see `parseAskpassLog`. */
  readonly promptLogPath?: string;
}

export interface SshPasswordPromptShape {
  readonly isAvailable: boolean;
  readonly request: (
    request: SshPasswordRequest,
  ) => Effect.Effect<SshPasswordAnswer | null, SshPasswordPromptError>;
  /** True once the user trusts the key; false when no one can be asked. */
  readonly confirmHostKey: (
    request: SshHostKeyRequest,
  ) => Effect.Effect<boolean, SshPasswordPromptError>;
}

export class SshPasswordPrompt extends Context.Service<SshPasswordPrompt, SshPasswordPromptShape>()(
  "@t3tools/ssh/auth/SshPasswordPrompt",
) {
  static readonly disabledLayer = Layer.succeed(
    SshPasswordPrompt,
    SshPasswordPrompt.of({
      isAvailable: false,
      request: Effect.fn("SshPasswordPrompt.request")(function () {
        return Effect.succeed(null);
      }),
      confirmHostKey: Effect.fn("SshPasswordPrompt.confirmHostKey")(function () {
        return Effect.succeed(false);
      }),
    }),
  );
}

export interface SshChildEnvironmentOptions {
  readonly interactiveAuth?: boolean;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly askpassDirectory?: string;
  readonly authAnswer?: SshAuthAnswer | null;
  /** Without it, the helper answers "no" to every unknown host key question. */
  readonly trustedHostKey?: SshTrustedHostKey;
  readonly promptLogPath?: string;
}

const SSH_ASKPASS_DIR_NAME = "ciel-ssh-askpass";

function joinSshAskpassPath(
  directory: string,
  fileName: string,
  platform: NodeJS.Platform,
): string {
  const trimmed = directory.replace(/[\\/]+$/u, "");
  return platform === "win32" ? `${trimmed}\\${fileName}` : `${trimmed}/${fileName}`;
}

// ssh sends its yes/no host key question through askpass too, without SSH_ASKPASS_PROMPT, so the
// helpers tell it apart by its text. Answering a fingerprint makes ssh accept only that key. A typed
// secret answers only the exact question it was typed for; any other question gets nothing, so the
// app can ask the user that question next.
const ASKPASS_POSIX_SCRIPT = `#!/bin/sh
# Invoked by ssh via SSH_ASKPASS when Ciel re-runs ssh with a secret from the
# renderer's in-app prompt, or checks an unknown host key. It never opens a
# native dialog.
log() {
  if [ -n "\${CIEL_SSH_PROMPT_LOG:-}" ]; then
    printf '%s %s\\000' "$1" "$2" >> "$CIEL_SSH_PROMPT_LOG"
  fi
}
# Confirmations and notices, such as a security key touch, are not questions the app answers.
if [ -n "\${SSH_ASKPASS_PROMPT:-}" ]; then
  exit 1
fi
case "$1" in
  *"(yes/no"*)
    if [ -n "\${CIEL_SSH_HOST_KEY_ANSWER:-}" ] && [ -n "\${CIEL_SSH_HOST_KEY_HOST:-}" ]; then
      case "$1" in
        *"host '$CIEL_SSH_HOST_KEY_HOST'"*"$CIEL_SSH_HOST_KEY_ANSWER"* | \\
          *"host '$CIEL_SSH_HOST_KEY_HOST ("*"$CIEL_SSH_HOST_KEY_ANSWER"*)
          log answered "$1"
          printf '%s\\n' "$CIEL_SSH_HOST_KEY_ANSWER"
          exit 0
          ;;
      esac
    fi
    log asked "$1"
    printf 'no\\n'
    exit 0
    ;;
  *"Please type 'yes'"*)
    log asked "$1"
    printf 'no\\n'
    exit 0
    ;;
esac
if [ "\${T3_SSH_AUTH_SECRET+x}" = "x" ] && [ "$1" = "\${CIEL_SSH_AUTH_PROMPT-}" ]; then
  log answered "$1"
  printf '%s\\n' "$T3_SSH_AUTH_SECRET"
  exit 0
fi
log asked "$1"
exit 1
`;

// Windows has no helper form every ssh can start. Win32-OpenSSH starts `"<node>" "<this file>"`
// directly; Cygwin/MSYS ssh (Git for Windows) execs ssh-askpass.sh through its own sh. Either
// way ssh appends the prompt as plain trailing arguments, so the Node helper reads them joined.
const ASKPASS_WINDOWS_NODE_SCRIPT = `// Invoked by ssh via SSH_ASKPASS when Ciel re-runs ssh with a secret from the
// renderer's in-app prompt, or checks an unknown host key.
const env = process.env;
// Node or ciel.exe can pass this helper's path, or its own, ahead of the question.
const fs = require("fs");
const words = process.argv.slice(1);
const isLauncherPath = (arg) => {
  try {
    const real = fs.realpathSync(arg).toLowerCase();
    return [__filename, process.execPath].some((own) => fs.realpathSync(own).toLowerCase() === real);
  } catch {
    return false;
  }
};
while (words.length > 0 && isLauncherPath(words[0])) words.shift();
const prompt = words.join(" ");
const log = (kind) => {
  if (!env.CIEL_SSH_PROMPT_LOG) return;
  try {
    fs.appendFileSync(env.CIEL_SSH_PROMPT_LOG, kind + " " + prompt + "\\0");
  } catch {}
};
const reply = (kind, answer) => {
  log(kind);
  process.stdout.write(answer + "\\n");
  process.exit(0);
};
if (env.SSH_ASKPASS_PROMPT) process.exit(1);
if (prompt.includes("(yes/no")) {
  const host = env.CIEL_SSH_HOST_KEY_HOST;
  const fingerprint = env.CIEL_SSH_HOST_KEY_ANSWER;
  const asksAboutHost =
    host && (prompt.includes("host '" + host + "'") || prompt.includes("host '" + host + " ("));
  if (asksAboutHost && fingerprint && prompt.includes(fingerprint)) reply("answered", fingerprint);
  reply("asked", "no");
}
if (prompt.includes("Please type 'yes'")) reply("asked", "no");
if ("T3_SSH_AUTH_SECRET" in env && prompt === env.CIEL_SSH_AUTH_PROMPT) {
  reply("answered", env.T3_SSH_AUTH_SECRET);
}
log("asked");
process.exit(1);
`;

export interface SshAskpassQuestion {
  readonly prompt: string;
  readonly answered: boolean;
}

// The helpers log each question as "answered <question>" or "asked <question>", ended by a NUL byte.
export function parseAskpassLog(log: string): SshAskpassQuestion[] {
  return log.split("\0").flatMap((record) => {
    const match = /^(answered|asked) ([\s\S]*)$/u.exec(record);
    return match?.[2] === undefined
      ? []
      : [{ prompt: match[2], answered: match[1] === "answered" }];
  });
}

export function isHostKeyQuestion(prompt: string): boolean {
  return prompt.includes("(yes/no") || prompt.includes("Please type 'yes'");
}

const buildSshAskpassHelperDescriptor = Effect.fn("ssh/auth.buildSshAskpassHelperDescriptor")(
  function* (input: {
    readonly directory: string;
  }): Effect.fn.Return<SshAskpassHelperDescriptor, never, Path.Path> {
    const platform = yield* HostProcess.Platform;
    const path = yield* Path.Path;
    const directory = input.directory;

    if (platform === "win32") {
      const helperPath = joinSshAskpassPath(directory, "ssh-askpass.cjs", platform);
      return {
        helperPath,
        files: [
          { path: helperPath, contents: ASKPASS_WINDOWS_NODE_SCRIPT },
          {
            path: joinSshAskpassPath(directory, "ssh-askpass.sh", platform),
            contents: ASKPASS_POSIX_SCRIPT,
          },
        ],
      };
    }

    return {
      helperPath: path.join(directory, "ssh-askpass.sh"),
      files: [
        {
          path: path.join(directory, "ssh-askpass.sh"),
          contents: ASKPASS_POSIX_SCRIPT,
          mode: 0o700,
        },
      ],
    };
  },
);

const ensureSshAskpassHelpers = Effect.fn("ssh/auth.ensureSshAskpassHelpers")(function* (input: {
  readonly directory: string;
}): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const descriptor = yield* buildSshAskpassHelperDescriptor(input);
  const platform = yield* HostProcess.Platform;

  yield* fs.makeDirectory(path.dirname(descriptor.helperPath), { recursive: true });

  for (const file of descriptor.files) {
    const existing = yield* fs.exists(file.path);
    const current = existing ? yield* fs.readFileString(file.path) : null;
    if (current !== file.contents) {
      yield* fs.writeFileString(file.path, file.contents);
    }
    if (file.mode !== undefined && platform !== "win32") {
      yield* fs.chmod(file.path, file.mode);
    }
  }

  return descriptor.helperPath;
});

// Keep setup serialized through cancellation so writes finish before another command uses the helper.
let defaultSshAskpassRuntimeDirectory: string | undefined;
const defaultSshAskpassLock = Semaphore.makeUnsafe(1);

const ensureDefaultSshAskpassHelpers = Effect.fn("ssh/auth.ensureDefaultSshAskpassHelpers")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userId = yield* HostProcess.UserId;
    let runtimeDirectory = defaultSshAskpassRuntimeDirectory;
    if (runtimeDirectory !== undefined) {
      const cached = runtimeDirectory;
      const reusable = yield* Effect.all([fs.realPath(cached), fs.stat(cached)]).pipe(
        Effect.map(
          ([resolved, info]) =>
            resolved === cached &&
            info.type === "Directory" &&
            (userId === undefined || Option.getOrUndefined(info.uid) === userId),
        ),
        Effect.orElseSucceed(() => false),
      );
      if (!reusable) {
        runtimeDirectory = undefined;
      }
    }
    runtimeDirectory ??= yield* fs.realPath(
      yield* fs.makeTempDirectory({ prefix: "ciel-ssh-runtime-" }),
    );
    const helperPath = yield* ensureSshAskpassHelpers({
      directory: path.join(runtimeDirectory, SSH_ASKPASS_DIR_NAME),
    });
    defaultSshAskpassRuntimeDirectory = runtimeDirectory;
    return helperPath;
  },
  (effect) => defaultSshAskpassLock.withPermit(Effect.uninterruptible(effect)),
);

// Anything that does not identify as Win32-OpenSSH gets the shell helper. A client that cannot
// start it fails to authenticate.
const isWin32OpenSsh = Effect.fn("ssh/auth.isWin32OpenSsh")(
  function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("ssh.exe", ["-V"]));
    const banner = yield* handle.stderr.pipe(Stream.decodeText(), Stream.mkString);
    return banner.includes("OpenSSH_for_Windows");
  },
  Effect.scoped,
  Effect.orElseSucceed(() => false),
);

export const buildSshChildEnvironment = Effect.fn("ssh/auth.buildSshChildEnvironment")(function* (
  input: SshChildEnvironmentOptions = {},
): Effect.fn.Return<
  NodeJS.ProcessEnv,
  PlatformError.PlatformError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const baseEnv = { ...input.baseEnv };
  if (!input.interactiveAuth) {
    return baseEnv;
  }

  const platform = yield* HostProcess.Platform;
  const hostDisplay = input.baseEnv
    ? input.baseEnv.DISPLAY
    : yield* Config.String("DISPLAY").pipe(
        Config.option,
        Effect.orElseSucceed(() => Option.none<string>()),
        Effect.map(Option.getOrUndefined),
      );
  const helperPath =
    input.askpassDirectory === undefined
      ? yield* ensureDefaultSshAskpassHelpers()
      : yield* ensureSshAskpassHelpers({ directory: input.askpassDirectory });

  const authSecretEnv = {
    ...(input.authAnswer
      ? {
          T3_SSH_AUTH_SECRET: input.authAnswer.secret,
          CIEL_SSH_AUTH_PROMPT: input.authAnswer.prompt,
        }
      : {}),
    ...(input.trustedHostKey === undefined
      ? {}
      : {
          CIEL_SSH_HOST_KEY_HOST: input.trustedHostKey.host,
          CIEL_SSH_HOST_KEY_ANSWER: input.trustedHostKey.fingerprint,
        }),
    ...(input.promptLogPath === undefined ? {} : { CIEL_SSH_PROMPT_LOG: input.promptLogPath }),
  };

  if (platform === "win32") {
    if (!(yield* isWin32OpenSsh())) {
      return {
        ...baseEnv,
        SSH_ASKPASS: helperPath.replace(/\.cjs$/u, ".sh"),
        SSH_ASKPASS_REQUIRE: "force",
        ...authSecretEnv,
      };
    }
    // Win32-OpenSSH uses a value that starts with a quote as the command line as written; an
    // unquoted one is split after a lower-case ".exe" only. The single-executable ciel.exe ignores
    // a script argument, so it loads the helper through NODE_OPTIONS instead.
    const execPath = yield* HostProcess.ExecutablePath;
    const preload = (yield* HostProcess.IsExecutable)
      ? { NODE_OPTIONS: `--require "${helperPath.replaceAll("\\", "/")}"` }
      : {};
    return {
      ...baseEnv,
      SSH_ASKPASS: `"${execPath}" "${helperPath}"`,
      SSH_ASKPASS_REQUIRE: "force",
      ELECTRON_RUN_AS_NODE: "1",
      ...preload,
      ...authSecretEnv,
    };
  }

  return {
    ...baseEnv,
    SSH_ASKPASS: helperPath,
    SSH_ASKPASS_REQUIRE: "force",
    ...authSecretEnv,
    ...(baseEnv.DISPLAY || hostDisplay ? {} : { DISPLAY: "t3code" }),
  };
});

export function isSshAuthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return (
    /permission denied \((?:publickey|password|keyboard-interactive|hostbased|gssapi-with-mic)[^)]*\)/u.test(
      normalized,
    ) ||
    /authentication failed/u.test(normalized) ||
    /too many authentication failures/u.test(normalized)
  );
}

// A local agent signing failure cannot be remedied by the remote account password.
export function isSshAgentSigningFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /sign_and_send_pubkey: signing failed(?: for [^\n]* from agent:|: (?:agent refused operation|communication with agent failed))/u.test(
    message,
  );
}

// The methods in "Permission denied (...)" are the ones the server still accepts at that step.
export function sshAuthFailureAllowsPublicKey(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const methods = /permission denied \(([^)]*)\)/iu.exec(message)?.[1];
  return methods === undefined || methods.split(",").includes("publickey");
}
