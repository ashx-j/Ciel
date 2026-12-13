import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ReleaseFeed from "../ciel/releaseFeed.ts";
import { UpdateChannelConfigured } from "../ciel/updateChannel.ts";

const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

/**
 * Answers `server.getNpmRelease` from Ciel's release feed. The name and the wire method stay
 * upstream's, where it read T3's npm package. The feed carries no database migration numbers.
 */
export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const updateChannelConfigured = yield* UpdateChannelConfigured;
  const httpClient = yield* HttpClient.HttpClient;
  const cache = yield* Cache.make({
    capacity: 32,
    timeToLive: Duration.minutes(1),
    lookup: Effect.fn("NpmRelease.lookup")(
      function* (spec: string) {
        const version =
          spec === "latest" || spec === "nightly"
            ? yield* ReleaseFeed.newestReleaseVersion(spec === "latest" ? "stable" : "nightly")
            : (yield* ReleaseFeed.hasRelease(spec))
              ? spec
              : undefined;
        return version === undefined ? null : { version };
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
  });
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      if (!updateChannelConfigured) return null;
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec).pipe(
        Effect.mapError((error) => new ServerNpmReleaseError({ reason: error.reason })),
      );
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make()).pipe(
  Layer.provide(ReleaseFeed.layer),
  Layer.provide(ServerSecretStore.layer),
);
