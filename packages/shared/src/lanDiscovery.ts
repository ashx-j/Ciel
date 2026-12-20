import * as NodeDgram from "node:dgram";
import * as NodeNet from "node:net";
import * as Dns from "dns-packet";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

const GROUP = "224.0.0.251";
const PORT = 5353;
const SERVICE = "_ciel._tcp.local";
const QUESTION: Dns.Question = { name: SERVICE, type: "PTR" };

interface LanInterface {
  readonly address: string;
  readonly netmask: string;
}

const isLanAddress = (address: string) =>
  NodeNet.isIPv4(address) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address);

interface NetworkAddress {
  readonly address: string;
  readonly netmask?: string;
  readonly internal: boolean;
}

export function lanInterfaces(
  interfaces: Readonly<Record<string, readonly NetworkAddress[] | undefined>>,
) {
  return Object.values(interfaces).flatMap((entries) =>
    (entries ?? []).flatMap(({ address, netmask, internal }) =>
      !internal &&
      isLanAddress(address) &&
      netmask &&
      NodeNet.isIPv4(netmask) &&
      netmask !== "0.0.0.0"
        ? [{ address, netmask }]
        : [],
    ),
  );
}

const ipv4 = (address: string) =>
  address.split(".").reduce((n, octet) => (n << 8) | Number(octet), 0);

const onLink = (local: LanInterface, address: string) =>
  isLanAddress(address) && ((ipv4(address) ^ ipv4(local.address)) & ipv4(local.netmask)) === 0;

function decode(message: Buffer) {
  // Bound record counts before dns-packet allocates the arrays declared in the header.
  if (message.length < 12 || message.length > 9000) return;
  for (let offset = 4; offset < 12; offset += 2) {
    if (message.readUInt16BE(offset) > 64) return;
  }
  try {
    return Dns.decode(message);
  } catch {
    return;
  }
}

class MdnsError extends Schema.TaggedError<MdnsError>()("MdnsError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "Could not use multicast DNS on the local network.";
  }
}

const openSocket = Effect.fn("lanDiscovery.openSocket")(function* (
  local: LanInterface,
  listen: boolean,
) {
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => NodeDgram.createSocket({ type: "udp4", reuseAddr: listen })),
    (socket) => Effect.sync(() => socket.close()),
  );
  yield* Effect.callback<void, MdnsError>((resume) => {
    const fail = (cause: unknown) => resume(Effect.fail(new MdnsError({ cause })));
    socket.on("error", fail);
    socket.bind(listen ? PORT : 0, listen ? "0.0.0.0" : local.address, () => {
      try {
        socket.setMulticastInterface(local.address);
        socket.setMulticastTTL(255);
        if (listen) socket.addMembership(GROUP, local.address);
        resume(Effect.void);
      } catch (cause) {
        fail(cause);
      }
    });
  });
  return socket;
});

export const advertise = Effect.fn("lanDiscovery.advertise")(function* (
  local: LanInterface,
  port: number,
) {
  const socket = yield* openSocket(local, true);
  const name = `ciel-${(yield* Random.nextIntBetween(0, 2 ** 48)).toString(16)}`;
  const instance = `${name}.${SERVICE}`;
  const target = `${name}.local`;
  const response = (ttl: number, query?: Dns.Packet) =>
    Dns.encode({
      type: "response",
      flags: Dns.AUTHORITATIVE_ANSWER,
      ...(query ? { id: query.id, questions: [QUESTION] } : {}),
      answers: [{ name: SERVICE, type: "PTR", ttl, data: instance }],
      additionals: [
        { name: instance, type: "SRV", ttl, data: { port, target } },
        { name: instance, type: "TXT", ttl, data: [""] },
        { name: target, type: "A", ttl, data: local.address },
      ],
    });
  const announcement = response(120);
  socket.on("message", (message, peer) => {
    if (!peer.port || !onLink(local, peer.address)) return;
    const packet = decode(message);
    if (
      packet?.type !== "query" ||
      !packet.questions?.some((q) => q.type === "PTR" && q.name.toLowerCase() === SERVICE)
    ) {
      return;
    }
    if (peer.port === PORT) socket.send(announcement, PORT, GROUP);
    else socket.send(response(10, packet), peer.port, peer.address);
  });
  socket.send(announcement, PORT, GROUP);
  // Waits for the send, because closing the socket right after it drops the queued goodbye.
  yield* Effect.addFinalizer(() =>
    Effect.callback<void>((resume) => {
      socket.send(response(0), PORT, GROUP, () => resume(Effect.void));
    }),
  );
  return yield* Effect.never;
}, Effect.scoped);

export function readLanOrigin(
  message: Buffer,
  local: LanInterface,
  peer: Pick<NodeDgram.RemoteInfo, "address" | "port">,
  id: number,
) {
  if (peer.port !== PORT || !onLink(local, peer.address)) return;
  const packet = decode(message);
  if (packet?.type !== "response" || packet.id !== id || !packet.flag_aa) return;
  const records = [...(packet.answers ?? []), ...(packet.additionals ?? [])].filter(
    (r) => r.type !== "OPT" && r.ttl && r.class === "IN",
  );
  for (const ptr of records) {
    if (ptr.type !== "PTR" || ptr.name.toLowerCase() !== SERVICE) continue;
    const instance = ptr.data.toLowerCase();
    if (!instance.endsWith(`.${SERVICE}`)) continue;
    const srv = records.find((r) => r.type === "SRV" && r.name.toLowerCase() === instance);
    if (srv?.type !== "SRV" || !srv.data.port) continue;
    // Never resolve an advertised name or let a responder direct HTTP to another host.
    if (
      records.some(
        (r) =>
          r.type === "A" &&
          r.name.toLowerCase() === srv.data.target.toLowerCase() &&
          r.data === peer.address,
      )
    ) {
      return `http://${peer.address}:${srv.data.port}`;
    }
  }
}

export const browse = Effect.fn("lanDiscovery.browse")(function* (
  interfaces: readonly LanInterface[],
) {
  const origins = new Set<string>();
  const scans = yield* Effect.forEach(
    interfaces,
    (local) =>
      Effect.gen(function* () {
        // An ephemeral source port requests a unicast reply, even with another mDNS daemon on 5353.
        const socket = yield* openSocket(local, false);
        const id = yield* Random.nextIntBetween(1, 65535);
        const query = Dns.encode({ type: "query", id, questions: [QUESTION] });
        socket.on("message", (message, peer) => {
          if (origins.size >= 24) return;
          const origin = readLanOrigin(message, local, peer, id);
          if (origin) origins.add(origin);
        });
        socket.send(query, PORT, GROUP);
        yield* Effect.sleep("1 second");
        socket.send(query, PORT, GROUP);
        yield* Effect.sleep("500 millis");
      }).pipe(Effect.scoped, Effect.result),
    { concurrency: "unbounded" },
  );
  if (scans.length && scans.every((scan) => scan._tag === "Failure")) {
    return yield* scans[0]!.failure;
  }
  return [...origins];
});
