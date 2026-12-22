// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { CielrClaudeSettings } from "../settings.ts";
import { makeCielrTextGeneration } from "./textGeneration.ts";

const claudeSettings = Schema.decodeSync(CielrClaudeSettings)({});
const environment = { PATH: process.env.PATH };
const modelSelection = {
  instanceId: ProviderInstanceId.make("cielrClaude"),
  model: "claude-haiku-5-5",
  options: [{ id: "reasoningEffort", value: "low" }],
};

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("cielR text generation", () => {
  it.effect("decodes each operation's answer from `cielr run --print`", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-run-" });
      const files = {
        log: path.join(directory, "commands.log"),
        stdin: path.join(directory, "stdin.txt"),
        reply: path.join(directory, "reply.txt"),
        binary: path.join(directory, "cielr"),
      };
      yield* fileSystem.writeFileString(files.log, "");
      yield* fileSystem.writeFileString(
        files.binary,
        [
          "#!/bin/sh",
          `printf '%s\\n' "$*" >> '${files.log}'`,
          `cat > '${files.stdin}'`,
          `cat '${files.reply}'`,
          "",
        ].join("\n"),
      );
      yield* fileSystem.chmod(files.binary, 0o755);
      const textGeneration = yield* makeCielrTextGeneration({
        route: "claude",
        settings: { ...claudeSettings, binaryPath: files.binary },
        environment,
      });
      const replyWith = (reply: string) =>
        fileSystem.writeFileString(files.reply, reply).pipe(Effect.orDie);
      const lastCommand = () => NodeFS.readFileSync(files.log, "utf8").trim().split("\n").at(-1);
      const run = "run --print --model claude-haiku-5-5 --effort low";

      yield* replyWith('{"title": "Fix the login redirect"}');
      const title = yield* textGeneration.generateThreadTitle({
        cwd: directory,
        message: "The login page redirects twice.",
        modelSelection,
      });
      assert.strictEqual(title.title, "Fix the login redirect");
      assert.strictEqual(lastCommand(), `${run} --route claude`);
      assert.include(NodeFS.readFileSync(files.stdin, "utf8"), "The login page redirects twice.");

      // The model may wrap its JSON in prose or a fence.
      yield* replyWith(
        'Here it is:\n```json\n{"subject": "Fix login redirect", "body": "Stop the second redirect."}\n```',
      );
      const commit = yield* textGeneration.generateCommitMessage({
        cwd: directory,
        branch: "fix/login",
        stagedSummary: "M src/login.ts",
        stagedPatch: "diff --git a/src/login.ts b/src/login.ts",
        modelSelection,
      });
      assert.deepEqual(commit, {
        subject: "Fix login redirect",
        body: "Stop the second redirect.",
      });

      yield* replyWith('{"title": "Fix login redirect", "body": "The page redirected twice."}');
      const pullRequest = yield* textGeneration.generatePrContent({
        cwd: directory,
        baseBranch: "main",
        headBranch: "fix/login",
        commitSummary: "Fix login redirect",
        diffSummary: "1 file changed",
        diffPatch: "diff --git a/src/login.ts b/src/login.ts",
        modelSelection,
      });
      assert.deepEqual(pullRequest, {
        title: "Fix login redirect",
        body: "The page redirected twice.",
      });

      yield* replyWith('{"branch": "fix/login-redirect"}');
      const branch = yield* textGeneration.generateBranchName({
        cwd: directory,
        message: "The login page redirects twice.",
        modelSelection,
      });
      assert.include(branch.branch, "login-redirect");

      yield* replyWith('{"stops": []}');
      const guide = yield* textGeneration.generateReviewGuide({
        cwd: directory,
        projectCwd: directory,
        number: 7,
        title: "Fix login redirect",
        description: "",
        baseBranch: "main",
        baseCommit: "abc1234",
        settledReview: "",
        modelSelection,
      });
      assert.deepEqual(guide, { stops: [] });
      // A review guide reads the checkout with cielR's read-only tools.
      assert.strictEqual(lastCommand(), `${run} --read-only --cwd ${directory} --route claude`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports cielR's one-line error", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-run-" });
      const binary = path.join(directory, "cielr");
      yield* fileSystem.writeFileString(
        binary,
        "#!/bin/sh\ncat > /dev/null\necho 'Signed out. Run `cielr login claude`.' >&2\nexit 3\n",
      );
      yield* fileSystem.chmod(binary, 0o755);
      const textGeneration = yield* makeCielrTextGeneration({
        route: "claude",
        settings: { ...claudeSettings, binaryPath: binary },
        environment,
      });
      const error = yield* Effect.flip(
        textGeneration.generateThreadTitle({ cwd: directory, message: "hi", modelSelection }),
      );
      assert.strictEqual(error.detail, "Signed out. Run `cielr login claude`.");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
