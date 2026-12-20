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
import { FetchHttpClient } from "effect/http";

import { cli } from "../binCli.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, TestConsole.layer),
    ),
  );

const makeBaseDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-plugin-cli-"));
const configPathFor = (baseDir: string) => NodePath.join(baseDir, "userdata", "plugins.json");

/** Records this process as the running server, so the command calls `fetch` instead of writing. */
const withRunningServer = (baseDir: string, fetch: typeof globalThis.fetch) =>
  Effect.gen(function* () {
    yield* persistServerRuntimeState({
      path: NodePath.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    return (args: ReadonlyArray<string>) =>
      runCli(args).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }).pipe(Effect.provide(NodeServices.layer));

describe("ciel plugin agent-tools", () => {
  it.effect("turns the tools on with no server running and keeps the rest of plugins.json", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const configPath = configPathFor(baseDir);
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

  it.effect("sets the tools through a running server and leaves plugins.json to it", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const requests: Array<{ readonly path: string; readonly body: unknown }> = [];
      const run = yield* withRunningServer(baseDir, async (input, init) => {
        requests.push({
          path: new URL(input instanceof Request ? input.url : input).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return Response.json({ agentTools: false });
      });

      yield* run(["plugin", "agent-tools", "off", "--base-dir", baseDir]);

      assert.deepEqual(requests, [{ path: "/api/plugins/agent-tools", body: { enabled: false } }]);
      assert.deepEqual(yield* TestConsole.logLines, ["The ciel_plugins_* agent tools are off."]);
      assert.isFalse(NodeFS.existsSync(configPathFor(baseDir)));
    }),
  );

  it.effect("fails with the running server's reason when it cannot write plugins.json", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const detail = "Could not update plugins.json. If it was edited by hand, fix or delete it.";
      const run = yield* withRunningServer(baseDir, async () =>
        Response.json(
          {
            _tag: "EnvironmentInternalError",
            code: "internal_error",
            reason: "internal_error",
            detail,
            traceId: "trace-1",
          },
          { status: 500 },
        ),
      );

      const error = yield* run(["plugin", "agent-tools", "on", "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.equal(error.message, detail);
    }),
  );
});
