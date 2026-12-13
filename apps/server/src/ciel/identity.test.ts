import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CIEL_COMMAND, T3_CODE_HOME_DIRECTORY } from "@t3tools/shared/cielIdentity";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { BOOT_SERVICE_UNIT_FILE } from "../cloud/bootService.ts";
import { DEFAULT_PORT } from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";

// T3 Code runs on the same machines with these names; sharing one would open its data or service.
it.effect("never uses T3 Code's data folder, port, service unit or command", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const home = path.resolve("/home/me");
    const baseDir = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    assert.notStrictEqual(baseDir, path.join(home, T3_CODE_HOME_DIRECTORY));
    assert.notStrictEqual(DEFAULT_PORT, 3773);
    assert.notStrictEqual(BOOT_SERVICE_UNIT_FILE, "t3code.service");
    assert.notStrictEqual(CIEL_COMMAND, "t3");
  }).pipe(Effect.provide(NodeServices.layer)),
);
