import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { probeAskpassQuestions } from "./askpassProbe.ts";

export interface SshHostKey {
  /** As ssh prints it in its question, such as "devbox" or "[10.0.0.5]:2222". */
  readonly host: string;
  readonly keyType: string;
  readonly fingerprint: string;
}

// Only the host key exchange matters here, so every sign-in method is off and the run ends right
// after ssh has asked about the key.
const HOST_KEY_CHECK_ARGS = [
  "-o",
  "FingerprintHash=sha256",
  "-o",
  "PubkeyAuthentication=no",
  "-o",
  "PasswordAuthentication=no",
  "-o",
  "KbdInteractiveAuthentication=no",
];

// OpenSSH 10 writes "fingerprint is: SHA256:..."; older releases leave out the colon. Win32-OpenSSH
// can split the prompt into whitespace-joined arguments, so the pattern allows any whitespace.
// The address in parentheses after the host is left out of `host`.
const HOST_KEY_PROMPT =
  /authenticity of host\s+'([^'\s]+)(?:\s+\([^)]*\))?'[\s\S]*?(\S+)\s+key\s+fingerprint\s+is:?\s+(SHA256:[A-Za-z0-9+/]+)/u;

/** The key in ssh's "authenticity of host ... can't be established" question. */
export function parseHostKeyPrompt(text: string): SshHostKey | null {
  const [, host, keyType, fingerprint] = HOST_KEY_PROMPT.exec(text) ?? [];
  return host === undefined || keyType === undefined || fingerprint === undefined
    ? null
    : { host, keyType, fingerprint };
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

/**
 * The first key ssh would ask the user to trust, or null when ssh does not ask. With a jump host
 * that is not known yet, this is the jump host's key.
 */
export const readUnknownHostKey = Effect.fn("ssh/hostKey.readUnknownHostKey")(function* (
  target: DesktopSshEnvironmentTarget,
) {
  const questions = yield* probeAskpassQuestions(target, { preHostArgs: HOST_KEY_CHECK_ARGS });
  return questions.map((question) => parseHostKeyPrompt(question.prompt)).find(Boolean) ?? null;
});

/**
 * Lets ssh save `hostKey` in the user's known hosts the way it does when someone answers its
 * question. ssh takes the fingerprint as the answer only when it matches the key it was just shown,
 * and the helper gives it only to the question about `hostKey.host`. Any other unknown host on the
 * way gets "no" and its own question on the next try.
 */
export const trustHostKey = Effect.fn("ssh/hostKey.trustHostKey")(function* (
  target: DesktopSshEnvironmentTarget,
  hostKey: SshHostKey,
) {
  const questions = yield* probeAskpassQuestions(target, {
    preHostArgs: HOST_KEY_CHECK_ARGS,
    trustedHostKey: { host: hostKey.host, fingerprint: hostKey.fingerprint },
  });
  const answered = questions.some((question) => {
    const asked = parseHostKeyPrompt(question.prompt);
    return (
      question.answered && asked?.host === hostKey.host && asked.fingerprint === hostKey.fingerprint
    );
  });
  return answered && !questions.some((question) => question.prompt.includes("Please type"));
});
