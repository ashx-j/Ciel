// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { commitFromLsRemote, lsRemotePatterns } from "./pluginUpdates.ts";

const head = "a".repeat(40);
const tag = "b".repeat(40);
const peeled = "c".repeat(40);
const other = "d".repeat(40);

it.each([
  ["HEAD", undefined, `${head}\tHEAD\n`, head],
  [
    "a branch, not one whose name ends the same",
    "main",
    `${other}\trefs/heads/backup/main\n${head}\trefs/heads/main\n`,
    head,
  ],
  [
    "an annotated tag, by its commit",
    "v1",
    `${tag}\trefs/tags/v1\n${peeled}\trefs/tags/v1^{}\n`,
    peeled,
  ],
  ["nothing that matched", "main", `${other}\trefs/heads/backup/main\n`, undefined],
  ["a line that is not a ref", undefined, "fatal: not a repository\n", undefined],
] as const)("reads %s from git ls-remote", (_name, ref, output, expected) => {
  assert.strictEqual(commitFromLsRemote(output, ref), expected);
});

it("finds an annotated tag's commit with the refs it asks git ls-remote for", () => {
  const repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-plugin-ls-remote-"));
  try {
    const git = (...args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync("git", ["-C", repo, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.invalid",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.invalid",
        },
      }).trim();
    git("init", "--quiet");
    git("commit", "--quiet", "--allow-empty", "--message", "first");
    git("tag", "--annotate", "v1", "--message", "release");
    const commit = git("rev-parse", "HEAD");
    const output = git("ls-remote", "--", repo, ...lsRemotePatterns("v1"));
    assert.strictEqual(commitFromLsRemote(output, "v1"), commit);
  } finally {
    NodeFS.rmSync(repo, { recursive: true, force: true });
  }
});
