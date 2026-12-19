// @effect-diagnostics nodeBuiltinImport:off - CLI integration exercises the filesystem boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { cli } from "../binCli.ts";

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, TestConsole.layer),
    ),
  );

describe("ciel plugin agent-tools", () => {
  it.effect("turns the tools on with no server running and keeps the rest of plugins.json", () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-plugin-cli-"));
      const configPath = NodePath.join(baseDir, "userdata", "plugins.json");
      NodeFS.mkdirSync(NodePath.dirname(configPath), { recursive: true });
      NodeFS.writeFileSync(configPath, JSON.stringify({ devPaths: ["/plugins/dev"], later: 1 }));

      yield* runCli(["plugin", "agent-tools", "on", "--base-dir", baseDir]);
      yield* runCli(["plugin", "agent-tools", "--base-dir", baseDir]);

      assert.deepEqual(JSON.parse(NodeFS.readFileSync(configPath, "utf8")), {
        devPaths: ["/plugins/dev"],
        later: 1,
        agentTools: true,
      });
      assert.deepEqual(yield* TestConsole.logLines, [
        "The ciel_plugins_* agent tools are on.",
        "The ciel_plugins_* agent tools are on.",
      ]);
    }),
  );
});
