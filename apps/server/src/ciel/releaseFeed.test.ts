import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { releaseFeedAccessErrorOf, withReleaseFeed } from "./releaseFeed.ts";

const API = "https://api.github.com/repos/ashx-j/Ciel";
const DOWNLOAD = "https://github.com/ashx-j/Ciel/releases/download/v1.2.3";
const ASSET_URL = `${API}/releases/assets/7`;

interface Seen {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** GitHub as a private repository: only `token` can see it, and `v1.2.3` has 1 asset. */
const github = (seen: Array<Seen>) =>
  HttpClient.make((request) => {
    seen.push({ url: request.url, headers: request.headers });
    const allowed = request.headers.authorization === "Bearer token";
    const respond = (status: number, body?: unknown) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          body === undefined ? new Response(null, { status }) : Response.json(body, { status }),
        ),
      );
    if (!allowed) return respond(404);
    if (request.url === API) return respond(200, {});
    if (request.url === `${API}/releases/tags/v1.2.3` || request.url === `${API}/releases/latest`) {
      return respond(200, {
        assets: [
          { name: "SHA256SUMS", url: ASSET_URL },
          { name: "elsewhere.txt", url: "https://example.com/repos/ashx-j/Ciel/releases/assets/8" },
        ],
      });
    }
    if (request.url === ASSET_URL) return respond(200, "sums");
    return respond(404);
  });

const feed = (seen: Array<Seen>, token: string | undefined) =>
  withReleaseFeed(github(seen), Effect.succeed(Option.fromUndefinedOr(token)));

it.effect("downloads a release file through the API asset with the token", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const response = yield* feed(seen, "token").execute(
      HttpClientRequest.get(`${DOWNLOAD}/SHA256SUMS`).pipe(
        HttpClientRequest.setHeader("range", "bytes=10-"),
      ),
    );
    assert.equal(response.status, 200);
    assert.deepStrictEqual(
      seen.map(({ url }) => url),
      [`${API}/releases/tags/v1.2.3`, ASSET_URL],
    );
    const download = seen[1]!.headers;
    assert.equal(download.authorization, "Bearer token");
    assert.equal(download.accept, "application/octet-stream");
    assert.equal(download.range, "bytes=10-");
  }),
);

it.effect("downloads a file of the newest release", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const response = yield* feed(seen, "token").get(
      "https://github.com/ashx-j/Ciel/releases/latest/download/SHA256SUMS",
    );
    assert.equal(response.status, 200);
    assert.deepStrictEqual(
      seen.map(({ url }) => url),
      [`${API}/releases/latest`, ASSET_URL],
    );
  }),
);

it.effect("answers 404 for a file the release does not have", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const client = feed(seen, "token");
    assert.equal((yield* client.get(`${DOWNLOAD}/ciel-1.2.3-linux-x64.tar.gz`)).status, 404);
    const missingTag = yield* client.get(
      "https://github.com/ashx-j/Ciel/releases/download/v9.9.9/SHA256SUMS",
    );
    assert.equal(missingTag.status, 404);
  }),
);

it.effect("sends the token to no asset URL outside the repository", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    assert.equal((yield* feed(seen, "token").get(`${DOWNLOAD}/elsewhere.txt`)).status, 404);
    assert.isFalse(seen.some(({ url }) => url.startsWith("https://example.com")));
  }),
);

it.effect("fails with an actionable message without a token", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const result = yield* feed(seen, undefined).get(`${DOWNLOAD}/SHA256SUMS`).pipe(Effect.result);
    assert.isTrue(Result.isFailure(result));
    const access = releaseFeedAccessErrorOf(Result.isFailure(result) ? result.failure : undefined);
    assert.equal(access?.reason, "missing-token");
    assert.include(access?.message ?? "", "ciel release-token set");
    assert.deepStrictEqual(seen, []);
  }),
);

it.effect("reports a token that cannot see the repository, not a missing release", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    const result = yield* feed(seen, "other").get(`${DOWNLOAD}/SHA256SUMS`).pipe(Effect.result);
    const access = releaseFeedAccessErrorOf(Result.isFailure(result) ? result.failure : undefined);
    assert.equal(access?.reason, "token-rejected");
    assert.equal(access?.status, 404);
  }),
);

it.effect("leaves other requests alone", () =>
  Effect.gen(function* () {
    const seen: Array<Seen> = [];
    yield* feed(seen, "token").get("https://api.github.com/repos/someone/else/releases");
    yield* feed(seen, "token").get("https://github.com/someone/else/releases/download/v1/x");
    assert.isTrue(seen.every(({ headers }) => headers.authorization === undefined));
  }),
);
