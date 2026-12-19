// @effect-diagnostics nodeBuiltinImport:off - mDNS answers carry the OS host name, which Effect does not expose.
import type * as NodeDgram from "node:dgram";
import * as NodeOS from "node:os";

import { CIEL_LAN_SERVICE } from "@t3tools/shared/cielIdentity";
import { isWildcardHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpServer } from "effect/http";
import makeMulticastDns from "multicast-dns";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import { isPrivateNetworkAddress } from "../startupAccess.ts";

const MDNS_PORT = 5353;
// RFC 6762 §6.7 caps the TTL of answers to a legacy unicast query at 10 seconds.
const LEGACY_UNICAST_TTL = 10;
const MULTICAST_TTL = 120;

export interface AnnouncedServer {
  readonly environmentId: string;
  readonly port: number;
  readonly hostName: string;
}

class LanAnnouncementError extends Schema.TaggedError<LanAnnouncementError>()(
  "LanAnnouncementError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not announce this server on the local network over mDNS.";
  }
}

type Answer = makeMulticastDns.ResponseOutgoingPacket["answers"][number];

const sameName = (a: string, b: string): boolean =>
  a.replace(/\.$/u, "").toLowerCase() === b.toLowerCase();

/**
 * The DNS-SD answer to one mDNS query, or null when it does not ask for this server. A query from
 * a port other than 5353 is a legacy unicast query, which gets its id and questions echoed back.
 */
export const answerLanQuery = (
  query: Pick<makeMulticastDns.QueryPacket, "id" | "questions">,
  fromPort: number,
  server: AnnouncedServer,
): makeMulticastDns.ResponseOutgoingPacket | null => {
  const legacyUnicast = fromPort !== MDNS_PORT;
  const ttl = legacyUnicast ? LEGACY_UNICAST_TTL : MULTICAST_TTL;
  const instance = `${server.environmentId}.${CIEL_LAN_SERVICE}`;
  const ptr: Answer = { name: CIEL_LAN_SERVICE, type: "PTR", ttl, data: instance };
  const srv: Answer = {
    name: instance,
    type: "SRV",
    ttl,
    data: { port: server.port, target: server.hostName },
  };
  const txt: Answer = { name: instance, type: "TXT", ttl, data: [] };

  const questions = query.questions ?? [];
  // dns-packet decodes the ANY question type, which its types leave out.
  const asks = (name: string, types: ReadonlyArray<string>) =>
    questions.some(
      (question) =>
        sameName(question.name, name) && [...types, "ANY"].includes(String(question.type)),
    );
  const asksForService = asks(CIEL_LAN_SERVICE, ["PTR"]);
  const asksForInstance = asks(instance, ["SRV", "TXT"]);
  if (!asksForService && !asksForInstance) return null;

  return {
    ...(legacyUnicast ? { id: query.id, questions } : {}),
    answers: asksForService ? [ptr] : [srv, txt],
    additionals: asksForService ? [srv, txt] : [],
  };
};

const answerQueries = (server: AnnouncedServer) =>
  Effect.callback<never, LanAnnouncementError>((resume) => {
    const mdns = makeMulticastDns();
    mdns.on("query", (query, rinfo: NodeDgram.RemoteInfo) => {
      // Only devices on a private network learn the port, as a --lan server only serves them.
      if (!isPrivateNetworkAddress(rinfo.address)) return;
      const response = answerLanQuery(query, rinfo.port, server);
      if (response === null) return;
      if (rinfo.port === MDNS_PORT) mdns.respond(response);
      else mdns.respond(response, { address: rinfo.address, port: rinfo.port });
    });
    // multicast-dns reports a failed send or membership as a warning and keeps answering.
    mdns.on("warning", () => {});
    mdns.on("error", (cause: Error) => resume(Effect.fail(new LanAnnouncementError({ cause }))));
    return Effect.sync(() => mdns.destroy());
  });

/**
 * While the server listens on every interface, it answers mDNS queries for Ciel servers, so an
 * app on the same network can list it in Add environment. Answering grants nothing: the app still
 * pairs with a code.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    if (!isWildcardHost(config.host)) return;
    const address = (yield* HttpServer.HttpServer).address;
    if (typeof address === "string" || !("port" in address)) return;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    const server: AnnouncedServer = {
      environmentId,
      port: address.port,
      hostName: `${NodeOS.hostname().split(".")[0]}.local`,
    };
    yield* forkParked(
      answerQueries(server).pipe(
        Effect.catch((error) => Effect.logWarning(error.message, { cause: error.cause })),
      ),
    );
  }),
);
