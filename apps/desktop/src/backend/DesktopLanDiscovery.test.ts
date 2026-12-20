import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";

import { confirmServers } from "./DesktopLanDiscovery.ts";

it.effect("only lists servers with a valid public descriptor, once per environment", () =>
  Effect.gen(function* () {
    const origins = [
      "http://192.168.1.5:4888",
      "http://192.168.1.6:4888",
      "http://192.168.1.7:4888",
    ];
    const requests: string[] = [];
    const servers = yield* confirmServers(origins).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, async (input) => {
        const url = new URL(String(input));
        requests.push(url.pathname);
        return Response.json(
          url.origin === origins[1]
            ? { environmentId: "invalid" }
            : {
                environmentId: "office",
                label: "Office",
                serverVersion: "1.0.0",
                platform: { os: "windows", arch: "x64" },
                capabilities: { repositoryIdentity: true },
              },
        );
      }),
    );
    expect(requests).toEqual(origins.map(() => "/.well-known/t3/environment"));
    expect(servers).toEqual([{ origin: origins[0], environmentId: "office", label: "Office" }]);
  }),
);
