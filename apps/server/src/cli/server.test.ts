import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AccountHomeDirectory } from "@t3tools/shared/devHome";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { serveCommand, serveDescription } from "./server.ts";

it("keeps the upstream `serve` help when the build has a release channel", () => {
  expect(serveDescription(true)).toContain(
    "To set up access from your other devices, run `ciel up`.",
  );
});

it.effect("drops the agent MCP variables a T3 Code agent shell passed to `serve`", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const user = yield* fs
      .makeTempDirectoryScoped({ prefix: "ciel-serve-mcp-" })
      .pipe(Effect.flatMap(fs.realPath));
    const env: NodeJS.ProcessEnv = {
      T3_MCP_URL: "http://127.0.0.1:3773/mcp",
      T3_MCP_BEARER_TOKEN: "t3-token",
      T3_ACP_MCP_SERVER: "t3-code",
      PATH: "/usr/bin",
    };
    // T3 Code's home stops the start at the data folder check, before it creates anything.
    yield* Command.runWith(serveCommand, { version: "0.0.0" })([
      "--base-dir",
      path.join(user, ".t3"),
    ]).pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.HomeDirectory, user),
      Effect.provideService(AccountHomeDirectory, user),
      Effect.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          NetService.layer,
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          Layer.fresh(TestConsole.layer),
        ),
      ),
      Effect.flip,
    );
    expect(env).toEqual({ PATH: "/usr/bin" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
