import { CIEL_COMMAND, CIEL_RELEASE_TOKEN_SECRET } from "@t3tools/shared/cielIdentity";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Command, GlobalFlag, Prompt } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  RELEASE_REPOSITORY_NAME,
  decodeReleaseToken,
  releaseFeedAccessErrorOf,
  withReleaseFeed,
} from "../ciel/releaseFeed.ts";
import * as ServerConfig from "../config.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

export class ReleaseTokenError extends Schema.TaggedError<ReleaseTokenError>()(
  "ReleaseTokenError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

const readTokenInput = Effect.gen(function* () {
  const text = process.stdin.isTTY
    ? Redacted.value(
        yield* Prompt.run(
          Prompt.Password({ message: `Read-only token for ${RELEASE_REPOSITORY_NAME}` }),
        ),
      )
    : yield* Stdio.Stdio.pipe(
        Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
      );
  const token = decodeReleaseToken(new TextEncoder().encode(text));
  if (Option.isNone(token) || /\s/.test(token.value)) {
    return yield* new ReleaseTokenError({
      reason: "Expected 1 token, on standard input or at the prompt.",
    });
  }
  return token.value;
});

/** A token is saved only once GitHub shows it can list the feed's releases. */
const verifyReleaseToken = Effect.fn("cli.releaseToken.verify")(function* (token: string) {
  const client = withReleaseFeed(yield* HttpClient.HttpClient, Effect.succeedSome(token));
  yield* client
    .get(`https://api.github.com/repos/${RELEASE_REPOSITORY_NAME}/releases?per_page=1`)
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.mapError(
        (cause) =>
          new ReleaseTokenError({
            reason:
              releaseFeedAccessErrorOf(cause)?.message ??
              `Could not reach GitHub to check the token for ${RELEASE_REPOSITORY_NAME}. Nothing was saved.`,
            cause,
          }),
      ),
    );
});

const withStore = Effect.fn("cli.releaseToken.withStore")(function* (flags: {
  readonly baseDir: Option.Option<string>;
}) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  return Layer.mergeAll(
    ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config))),
    FetchHttpClient.layer,
  );
});

const setCommand = Command.make("set", projectLocationFlags).pipe(
  Command.withDescription(
    "Save the token. It is read from standard input when one is piped in, and asked for otherwise, so it never appears on a command line.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const layer = yield* withStore(flags);
      return yield* Effect.gen(function* () {
        const token = yield* readTokenInput;
        yield* verifyReleaseToken(token);
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.set(CIEL_RELEASE_TOKEN_SECRET, new TextEncoder().encode(token));
        yield* Console.log(
          `Saved. This machine can download Ciel's releases from ${RELEASE_REPOSITORY_NAME}.`,
        );
      }).pipe(
        Effect.provide(layer),
        // An expected outcome: print its message, not a stack.
        Effect.catchTags({
          ReleaseTokenError: (error) =>
            Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
        }),
      );
    }),
  ),
);

const removeCommand = Command.make("remove", projectLocationFlags).pipe(
  Command.withDescription("Remove the saved token."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const layer = yield* withStore(flags);
      return yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.remove(CIEL_RELEASE_TOKEN_SECRET);
        yield* Console.log("Removed the release token.");
      }).pipe(Effect.provide(layer));
    }),
  ),
);

export const releaseTokenCommand = Command.make("release-token").pipe(
  Command.withDescription(
    `Save or remove this machine's read-only token for Ciel's private release feed, ${RELEASE_REPOSITORY_NAME}. \`${CIEL_COMMAND} update\`, \`${CIEL_COMMAND} service install\` and the server's own updates download with it.`,
  ),
  Command.withSubcommands([setCommand, removeCommand]),
);
