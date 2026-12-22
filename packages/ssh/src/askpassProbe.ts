import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isHostKeyQuestion, parseAskpassLog, type SshAskpassQuestion } from "./auth.ts";
import { runSshCommand, type RunSshCommandOptions } from "./command.ts";

const PROBE_TIMEOUT_MS = 20_000;

// A user's ControlMaster must not answer in place of a fresh connection.
const PROBE_ARGS = ["-o", "ControlMaster=no", "-o", "ControlPath=none"];

/** Runs `ssh <target> true` through the askpass helper and returns every question it got. */
export const probeAskpassQuestions = Effect.fn("ssh/askpassProbe.probeAskpassQuestions")(
  function* (target: DesktopSshEnvironmentTarget, options: RunSshCommandOptions) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ciel-ssh-probe-" });
    const promptLogPath = path.join(directory, "prompts.log");
    yield* runSshCommand(target, {
      interactiveAuth: true,
      batchMode: "no",
      remoteCommandArgs: ["true"],
      timeoutMs: PROBE_TIMEOUT_MS,
      ...options,
      promptLogPath,
      preHostArgs: [...PROBE_ARGS, ...(options.preHostArgs ?? [])],
    }).pipe(Effect.ignore);
    return parseAskpassLog(yield* fs.readFileString(promptLogPath));
  },
  Effect.scoped,
  Effect.orElseSucceed((): SshAskpassQuestion[] => []),
);

/** The first sign-in question ssh asks for `target`, or null when it asks none. */
export const readSignInQuestion = Effect.fn("ssh/askpassProbe.readSignInQuestion")(function* (
  target: DesktopSshEnvironmentTarget,
  identityFiles: ReadonlyArray<string>,
) {
  // The helper answers nothing, so one try per question is enough to learn it.
  const questions = yield* probeAskpassQuestions(target, {
    preHostArgs: ["-o", "NumberOfPasswordPrompts=1"],
    ...(identityFiles.length === 0 ? {} : { identityFiles }),
  });
  return firstUnansweredSignInQuestion(questions);
});

export function firstUnansweredSignInQuestion(
  questions: ReadonlyArray<SshAskpassQuestion>,
): string | null {
  return (
    questions.find((question) => !question.answered && !isHostKeyQuestion(question.prompt))
      ?.prompt ?? null
  );
}
