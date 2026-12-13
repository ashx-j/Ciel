// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AccountHomeDirectory } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import packageJson from "../../package.json" with { type: "json" };
import { keepsRunningServer, sshHelperCommand } from "./sshHelper.ts";

const runtime = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, pid: 42, port: 3773, ...fields });

it("keeps a same-or-newer server and replaces an older or unidentified one", () => {
  assert.isTrue(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 42, "0.1.6"));
  assert.isTrue(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.6"),
  );
  assert.isFalse(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.7"),
  );
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.5" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 7, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({}), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "latest" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer("", 42, "0.1.6"));
});

it.effect("home-owned refuses T3 Code's home before it opens the ownership lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const user = yield* fs
      .makeTempDirectoryScoped({ prefix: "ciel-ssh-helper-" })
      .pipe(Effect.flatMap(fs.realPath));
    const t3Home = path.join(user, ".t3");
    yield* fs.makeDirectory(path.join(t3Home, "userdata"), { recursive: true });
    const error = yield* Command.runWith(sshHelperCommand, { version: packageJson.version })([
      "home-owned",
      t3Home,
    ]).pipe(
      Effect.provideService(HostProcess.HomeDirectory, user),
      Effect.provideService(AccountHomeDirectory, user),
      Effect.provide(Layer.fresh(TestConsole.layer)),
      Effect.flip,
    );
    assert.equal(error.message, `Ciel will not use ${t3Home} because it belongs to T3 Code.`);
    assert.deepEqual(yield* fs.readDirectory(path.join(t3Home, "userdata")), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("wait-ready accepts a server that serves no UI", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const listening = NodeHttp.createServer((request, response) => {
              response.statusCode = request.url === "/.well-known/t3/environment" ? 200 : 503;
              response.end();
            });
            listening.listen(0, "127.0.0.1", () => resolve(listening));
          }),
      ),
      (listening) => Effect.promise(() => new Promise((resolve) => listening.close(resolve))),
    );
    const { port } = server.address() as { readonly port: number };
    const previousExitCode = process.exitCode;
    const exitCode = yield* Command.runWith(sshHelperCommand, { version: packageJson.version })([
      "wait-ready",
      String(port),
      "1500",
      "500",
    ]).pipe(
      Effect.provide(Layer.fresh(TestConsole.layer)),
      Effect.map(() => process.exitCode),
      Effect.ensuring(Effect.sync(() => (process.exitCode = previousExitCode))),
    );
    assert.strictEqual(exitCode, previousExitCode);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
