import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { runSshCommand } from "./command.ts";

interface SshHostKey {
  readonly keyType: string;
  readonly fingerprint: string;
}

const HOST_KEY_CHECK_TIMEOUT_MS = 20_000;

// Only the host key exchange matters here, so every sign-in method is off and the run ends right
// after ssh has asked about the key. A user's ControlMaster must not answer in its place.
const HOST_KEY_CHECK_ARGS = [
  "-o",
  "FingerprintHash=sha256",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "PubkeyAuthentication=no",
  "-o",
  "PasswordAuthentication=no",
  "-o",
  "KbdInteractiveAuthentication=no",
];

// OpenSSH 10 writes "fingerprint is: SHA256:..."; older releases leave out the colon. Win32-OpenSSH
// can split the prompt into whitespace-joined arguments, so the pattern allows any whitespace.
const HOST_KEY_PROMPT =
  /authenticity of host[\s\S]*?(\S+)\s+key\s+fingerprint\s+is:?\s+(SHA256:[A-Za-z0-9+/]+)/u;

/** The key in ssh's "authenticity of host ... can't be established" question. */
export function parseHostKeyPrompt(text: string): SshHostKey | null {
  const match = HOST_KEY_PROMPT.exec(text);
  const keyType = match?.[1];
  const fingerprint = match?.[2];
  return keyType === undefined || fingerprint === undefined ? null : { keyType, fingerprint };
}

/** A host key ssh could not verify because it has none on file. A changed key never qualifies. */
export function isUnknownHostKeyFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Host key verification failed") &&
    !message.includes("REMOTE HOST IDENTIFICATION HAS CHANGED") &&
    !message.includes("REVOKED HOST KEY")
  );
}

// Runs ssh through the askpass helper, which answers ssh's host key question with `answer` and logs
// every yes/no question it gets. Returns the log, or null when ssh asked nothing.
const askHostKeyQuestion = Effect.fn("ssh/hostKey.askHostKeyQuestion")(
  function* (target: DesktopSshEnvironmentTarget, answer: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-ssh-hostkey-" });
    const promptLogPath = path.join(directory, "prompts.log");
    yield* runSshCommand(target, {
      interactiveAuth: true,
      batchMode: "no",
      hostKeyAnswer: answer,
      promptLogPath,
      preHostArgs: HOST_KEY_CHECK_ARGS,
      remoteCommandArgs: ["true"],
      timeoutMs: HOST_KEY_CHECK_TIMEOUT_MS,
    }).pipe(Effect.ignore);
    return yield* fs.readFileString(promptLogPath);
  },
  Effect.scoped,
  Effect.orElseSucceed((): string | null => null),
);

/** The key ssh would ask the user to trust, or null when ssh does not ask. */
export const readUnknownHostKey = Effect.fn("ssh/hostKey.readUnknownHostKey")(function* (
  target: DesktopSshEnvironmentTarget,
) {
  const prompts = yield* askHostKeyQuestion(target, "no");
  return prompts === null ? null : parseHostKeyPrompt(prompts);
});

/**
 * Lets ssh save `hostKey` in the user's known hosts the way it does when someone answers its
 * question. ssh takes the fingerprint as the answer only when it matches the key it was just shown.
 */
export const trustHostKey = Effect.fn("ssh/hostKey.trustHostKey")(function* (
  target: DesktopSshEnvironmentTarget,
  hostKey: SshHostKey,
) {
  const prompts = yield* askHostKeyQuestion(target, hostKey.fingerprint);
  return (
    prompts !== null &&
    parseHostKeyPrompt(prompts)?.fingerprint === hostKey.fingerprint &&
    !prompts.includes("Please type")
  );
});
