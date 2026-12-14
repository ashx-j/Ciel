import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { UpdateChannelConfigured } from "../ciel/updateChannel.ts";
import * as NpmRelease from "./npmRelease.ts";

const RELEASES = "https://api.github.com/repos/ashx-j/Ciel/releases";

/** Ciel's release feed, newest first, as the GitHub API lists it. */
const feed = (requests: Array<string>) =>
  HttpClient.make((request) => {
    requests.push(request.url);
    const url = new URL(request.url);
    const respond = (status: number, body?: unknown) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          body === undefined ? new Response(null, { status }) : Response.json(body, { status }),
        ),
      );
    if (url.pathname === "/repos/ashx-j/Ciel/releases") {
      return respond(
        200,
        url.searchParams.get("page") === "1"
          ? [{ tag_name: "v0.3.0-nightly.20261201.1" }, { tag_name: "v0.2.0" }]
          : [],
      );
    }
    return respond(url.pathname.endsWith("/tags/v0.2.0") ? 200 : 404);
  });

const lookup = (spec: string, updateChannelConfigured = true) =>
  Effect.gen(function* () {
    const requests: Array<string> = [];
    const service = yield* NpmRelease.make().pipe(
      Effect.provideService(HttpClient.HttpClient, feed(requests)),
      Effect.provideService(UpdateChannelConfigured, updateChannelConfigured),
    );
    return { release: yield* service.get({ spec }), requests };
  });

it.effect("answers each track with its newest release from the feed", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual((yield* lookup("latest")).release, { version: "0.2.0" });
    assert.deepStrictEqual((yield* lookup("nightly")).release, {
      version: "0.3.0-nightly.20261201.1",
    });
  }),
);

it.effect("answers an exact version only when the feed has its release", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual((yield* lookup("0.2.0")).release, { version: "0.2.0" });
    const missing = yield* lookup("0.2.1");
    assert.isNull(missing.release);
    assert.deepStrictEqual(missing.requests, [`${RELEASES}/tags/v0.2.1`]);
  }),
);

it.effect("asks nothing without an update channel", () =>
  Effect.gen(function* () {
    const { release, requests } = yield* lookup("latest", false);
    assert.isNull(release);
    assert.deepStrictEqual(requests, []);
  }),
);
