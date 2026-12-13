import {
  CIEL_COMMAND,
  CIEL_RELEASE_REPOSITORY,
  CIEL_RELEASE_TOKEN_SECRET,
} from "@t3tools/shared/cielIdentity";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const { owner, repo } = CIEL_RELEASE_REPOSITORY;
export const RELEASE_REPOSITORY_NAME = `${owner}/${repo}`;
const API_ORIGIN = "https://api.github.com";
const API_REPOSITORY_PATH = `/repos/${owner}/${repo}`;
const API_REPOSITORY_URL = `${API_ORIGIN}${API_REPOSITORY_PATH}`;
const ASSET_URL_PREFIX = `${API_REPOSITORY_URL}/releases/assets/`;
const DOWNLOAD_PATH = new RegExp(
  `^/${owner}/${repo}/releases/(?:download/([^/]+)|latest/download)/([^/]+)$`,
  "i",
);

export class ReleaseFeedAccessError extends Schema.TaggedError<ReleaseFeedAccessError>()(
  "ReleaseFeedAccessError",
  {
    reason: Schema.Literals(["missing-token", "token-rejected"]),
    status: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    return this.reason === "missing-token"
      ? `Ciel's releases are in the private GitHub repository ${RELEASE_REPOSITORY_NAME}, so this machine needs a read-only token to download them. Save one with \`${CIEL_COMMAND} release-token set\`, then try again.`
      : `GitHub refused this machine's release token${
          this.status === undefined ? "" : ` (HTTP ${this.status})`
        }. It needs read access to the contents of ${RELEASE_REPOSITORY_NAME}. Save a working token with \`${CIEL_COMMAND} release-token set\`, then try again.`;
  }
}

const isReleaseFeedAccessError = Schema.is(ReleaseFeedAccessError);

/** The token problem behind a failed feed request, found in the error chain the caller kept. */
export const releaseFeedAccessErrorOf = (error: unknown): ReleaseFeedAccessError | undefined => {
  for (let current = error, depth = 0; current !== undefined && depth < 4; depth += 1) {
    if (isReleaseFeedAccessError(current)) return current;
    if (HttpClientError.isHttpClientError(current)) {
      current = current.reason.cause;
      continue;
    }
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? current.cause
        : undefined;
  }
  return undefined;
};

export const decodeReleaseToken = (bytes: Uint8Array): Option.Option<string> => {
  const token = new TextDecoder().decode(bytes).trim();
  return token === "" ? Option.none() : Option.some(token);
};

/** Read on every request, so a token saved while a server runs takes effect without a restart. */
const readReleaseToken = (store: ServerSecretStore.ServerSecretStore["Service"]) =>
  store.get(CIEL_RELEASE_TOKEN_SECRET).pipe(
    Effect.map(Option.flatMap(decodeReleaseToken)),
    Effect.tapError((error) =>
      Effect.logWarning("Could not read the release feed token.", { tag: error._tag }),
    ),
    Effect.orElseSucceed(() => Option.none<string>()),
  );

const authorize = (request: HttpClientRequest.HttpClientRequest, token: string) =>
  request.pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
    HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
  );

const accessFailure = (
  request: HttpClientRequest.HttpClientRequest,
  error: ReleaseFeedAccessError,
) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: error,
      description: error.message,
    }),
  });

const ReleaseAssets = Schema.Struct({
  assets: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })),
});
const decodeReleaseAssets = Schema.decodeUnknownEffect(ReleaseAssets);

/**
 * Turns `github.com/<repo>/releases/download/<tag>/<file>` and `.../releases/latest/download/<file>`
 * URLs into API asset downloads and signs the repository's API requests. GitHub answers 404 to a token that cannot see
 * a private repository, so a 404 is checked against the repository before it counts as unpublished.
 */
export const withReleaseFeed = (
  client: HttpClient.HttpClient,
  readToken: Effect.Effect<Option.Option<string>>,
): HttpClient.HttpClient =>
  HttpClient.transform(client, (response, request) => {
    const url = URL.parse(request.url);
    const download = url?.host === "github.com" ? DOWNLOAD_PATH.exec(url.pathname) : null;
    const api =
      url?.origin === API_ORIGIN &&
      (url.pathname === API_REPOSITORY_PATH || url.pathname.startsWith(`${API_REPOSITORY_PATH}/`));
    if (download === null && !api) return response;
    return Effect.gen(function* () {
      const token = yield* readToken;
      if (Option.isNone(token)) {
        return yield* accessFailure(
          request,
          new ReleaseFeedAccessError({ reason: "missing-token" }),
        );
      }
      const rejected = (status: number) =>
        accessFailure(request, new ReleaseFeedAccessError({ reason: "token-rejected", status }));
      const execute = (next: HttpClientRequest.HttpClientRequest) =>
        client.execute(authorize(next, token.value));
      const checkAccess = Effect.fn("releaseFeed.checkAccess")(function* () {
        const repository = yield* execute(
          HttpClientRequest.get(API_REPOSITORY_URL).pipe(
            HttpClientRequest.setHeader("accept", "application/vnd.github+json"),
          ),
        );
        if (repository.status !== 200) return yield* rejected(repository.status);
      });
      if (download === null) {
        const answer = yield* execute(request);
        if (answer.status === 401 || answer.status === 403) return yield* rejected(answer.status);
        if (answer.status === 404) yield* checkAccess();
        return answer;
      }
      const [, tag, fileName = ""] = download;
      const lookup = HttpClientRequest.get(
        tag === undefined
          ? `${API_REPOSITORY_URL}/releases/latest`
          : `${API_REPOSITORY_URL}/releases/tags/${encodeURIComponent(decodeURIComponent(tag))}`,
      ).pipe(HttpClientRequest.setHeader("accept", "application/vnd.github+json"));
      const release = yield* execute(lookup);
      if (release.status === 401 || release.status === 403) return yield* rejected(release.status);
      const notFound = HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
      if (release.status === 404) {
        yield* checkAccess();
        return notFound;
      }
      if (release.status < 200 || release.status >= 300) return release;
      const { assets } = yield* release.json.pipe(
        Effect.flatMap(decodeReleaseAssets),
        Effect.mapError(
          (cause) =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.DecodeError({
                request: lookup,
                response: release,
                cause,
                description: "the release had an unexpected shape",
              }),
            }),
        ),
      );
      const asset = assets.find((candidate) => candidate.name === decodeURIComponent(fileName));
      if (asset === undefined) return notFound;
      // The token goes only to this repository's asset endpoint, whatever the metadata says.
      const assetId = asset.url.startsWith(ASSET_URL_PREFIX)
        ? asset.url.slice(ASSET_URL_PREFIX.length)
        : "";
      if (!/^\d+$/.test(assetId)) return notFound;
      // A Range header from a resumed download carries over to the asset request.
      return yield* execute(
        request.pipe(
          HttpClientRequest.setUrl(asset.url),
          HttpClientRequest.setHeader("accept", "application/octet-stream"),
        ),
      );
    });
  });

export class ReleaseFeedLookupError extends Schema.TaggedError<ReleaseFeedLookupError>()(
  "ReleaseFeedLookupError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

const lookupFailure = (fallback: string) => (cause: unknown) =>
  new ReleaseFeedLookupError({
    reason: releaseFeedAccessErrorOf(cause)?.message ?? fallback,
    cause,
  });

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

/** The newest published version on `channel`, through the client from {@link layer}. */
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

/** The HttpClient for code that reads the release feed, signed with this data folder's token. */
export const layer = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const store = yield* ServerSecretStore.ServerSecretStore;
    return withReleaseFeed(client, readReleaseToken(store));
  }),
);

/**
 * The same client for a CLI command, reading the token of the data folder it was given. The store
 * opens on the first feed request, so a command that downloads nothing creates no secrets folder.
 */
export const layerCli = (config: ServerConfig.ServerConfig["Service"]) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const readToken = ServerSecretStore.make.pipe(
        Effect.flatMap(readReleaseToken),
        Effect.provide(Layer.merge(ServerConfig.layer(config), NodeCrypto.layer)),
        Effect.provide(context),
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      return withReleaseFeed(client, readToken);
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
