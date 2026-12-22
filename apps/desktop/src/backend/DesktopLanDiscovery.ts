import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import type { DesktopLanServer } from "@t3tools/contracts";
import * as LanDiscovery from "@t3tools/shared/lanDiscovery";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import { HttpIncomingMessage } from "effect/http";
import * as Option from "effect/Option";

import * as DesktopNetworkInterfaces from "./DesktopNetworkInterfaces.ts";

export const confirmServers = Effect.fn("DesktopLanDiscovery.confirmServers")(function* (
  origins: readonly string[],
) {
  const results = yield* Effect.forEach(
    origins,
    (origin) =>
      fetchRemoteEnvironmentDescriptor({ httpBaseUrl: origin, timeoutMs: 1500 }).pipe(
        Effect.map(({ environmentId, label }) => ({ environmentId, label, origin })),
        Effect.option,
      ),
    { concurrency: 8 },
  );
  const servers = new Map<string, DesktopLanServer>();
  for (const result of results) {
    if (Option.isSome(result) && !servers.has(result.value.environmentId)) {
      servers.set(result.value.environmentId, result.value);
    }
  }
  return [...servers.values()].sort((a, b) => a.label.localeCompare(b.label));
});

export const discover = Effect.fn("DesktopLanDiscovery.discover")(function* () {
  const network = yield* DesktopNetworkInterfaces.DesktopNetworkInterfaces;
  const origins = yield* LanDiscovery.browse(LanDiscovery.lanInterfaces(yield* network.read));
  // The Node HTTP client enforces a response size limit and does not follow redirects.
  return yield* confirmServers(origins).pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(64 * 1024)),
    Effect.provide(NodeHttpClient.layerNodeHttp),
  );
});
