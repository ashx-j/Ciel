import { CIEL_RELEASE_TOKEN_SECRET } from "@t3tools/shared/cielIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/**
 * This computer's read-only token for Ciel's private release feed, from the local server's secret
 * store, where `ciel release-token set` saves it. Read when needed, never kept or logged.
 */
export const readReleaseToken = Effect.fn("desktop.readReleaseToken")(function* (stateDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem
    .readFileString(path.join(stateDir, "secrets", `${CIEL_RELEASE_TOKEN_SECRET}.bin`))
    .pipe(
      Effect.map((text) => Option.liftPredicate(text.trim(), (token) => token !== "")),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
});
