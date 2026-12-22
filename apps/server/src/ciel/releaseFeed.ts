import { CIEL_RELEASE_REPOSITORY } from "@t3tools/shared/cielIdentity";
import {
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const API_REPOSITORY_URL = `https://api.github.com/repos/${CIEL_RELEASE_REPOSITORY.owner}/${CIEL_RELEASE_REPOSITORY.repo}`;

export class ReleaseFeedLookupError extends Schema.TaggedError<ReleaseFeedLookupError>()(
  "ReleaseFeedLookupError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

const lookupFailure = (reason: string) => (cause: unknown) =>
  new ReleaseFeedLookupError({ reason, cause });

const ReleaseIndex = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    prerelease: Schema.optional(Schema.Boolean),
  }),
);
const decodeReleaseIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndex));
const RELEASE_INDEX_TIMEOUT = Duration.seconds(30);
const RELEASE_INDEX_MAX_PAGES = 10;

/** The newest published version on `channel`, from the GitHub API's release list. */
export const newestReleaseVersion = Effect.fn("releaseFeed.newestReleaseVersion")(function* (
  channel: CliReleaseChannel,
) {
  const httpClient = yield* HttpClient.HttpClient;
  for (let page = 1; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
    const body = yield* httpClient
      .execute(
        HttpClientRequest.get(cliReleaseIndexPageUrl(page)).pipe(
          HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.text),
        Effect.timeout(RELEASE_INDEX_TIMEOUT),
        Effect.mapError(lookupFailure("Could not list ciel releases.")),
      );
    const releases = yield* decodeReleaseIndex(body).pipe(
      Effect.mapError(lookupFailure("The ciel release index had an unexpected shape.")),
    );
    const version = newestCliReleaseVersion(releases, channel);
    if (version !== undefined) return version;
    if (releases.length === 0) break;
  }
  return undefined;
});

/** Whether the feed has a published release of exactly `version`. */
export const hasRelease = Effect.fn("releaseFeed.hasRelease")(function* (version: string) {
  const response = yield* (yield* HttpClient.HttpClient)
    .get(`${API_REPOSITORY_URL}/releases/tags/v${encodeURIComponent(version)}`, {
      headers: { accept: "application/vnd.github+json" },
    })
    .pipe(
      Effect.timeout(RELEASE_INDEX_TIMEOUT),
      Effect.mapError(lookupFailure(`Could not look up ciel ${version}.`)),
    );
  if (response.status === 404) return false;
  if (response.status >= 200 && response.status < 300) return true;
  return yield* new ReleaseFeedLookupError({
    reason: `Could not look up ciel ${version} (HTTP ${response.status}).`,
  });
});
