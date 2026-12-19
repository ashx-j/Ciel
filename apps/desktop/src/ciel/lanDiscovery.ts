// @effect-diagnostics nodeBuiltinImport:off - mDNS needs a UDP socket per network interface.
import * as NodeDgram from "node:dgram";
import * as NodeOS from "node:os";

import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { type DesktopLanServer, DesktopLanServerSchema } from "@t3tools/contracts";
import { CIEL_LAN_SERVICE } from "@t3tools/shared/cielIdentity";
import * as DnsPacket from "dns-packet";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";

const MDNS_ADDRESS = "224.0.0.251";
const MDNS_PORT = 5353;
const ANSWER_WINDOW = Duration.millis(1_500);
const DESCRIPTOR_TIMEOUT_MS = 2_000;

interface LanServerAnswer {
  readonly address: string;
  readonly port: number;
}

const sameName = (a: string, b: string): boolean =>
  a.replace(/\.$/u, "").toLowerCase() === b.replace(/\.$/u, "").toLowerCase();

/** The ports of the Ciel servers one mDNS response names. */
export const readLanServerPorts = (packet: DnsPacket.Packet): ReadonlyArray<number> => {
  const records = [...(packet.answers ?? []), ...(packet.additionals ?? [])];
  const instances = records.flatMap((record) =>
    record.type === "PTR" && sameName(record.name, CIEL_LAN_SERVICE) ? [record.data] : [],
  );
  return records.flatMap((record) =>
    record.type === "SRV" && instances.some((instance) => sameName(record.name, instance))
      ? [record.data.port]
      : [],
  );
};

const queryInterfaceAddresses = (): ReadonlyArray<string> =>
  Object.values(NodeOS.networkInterfaces()).flatMap((entries) =>
    (entries ?? []).flatMap((entry) =>
      entry.family === "IPv4" && !entry.internal && !entry.address.startsWith("169.254.")
        ? [entry.address]
        : [],
    ),
  );

const openQuerySockets = (answers: Map<string, LanServerAnswer>) => {
  const query = DnsPacket.encode({
    type: "query",
    id: 0,
    questions: [{ name: CIEL_LAN_SERVICE, type: "PTR" }],
  });
  return queryInterfaceAddresses().map((interfaceAddress) => {
    const socket = NodeDgram.createSocket("udp4");
    // An interface that cannot send multicast, such as a VPN tunnel, finds nothing.
    socket.on("error", () => {});
    socket.on("message", (message, rinfo) => {
      let packet: DnsPacket.DecodedPacket;
      try {
        packet = DnsPacket.decode(message);
      } catch {
        return;
      }
      if (packet.type !== "response") return;
      for (const port of readLanServerPorts(packet)) {
        answers.set(`${rinfo.address}:${port}`, { address: rinfo.address, port });
      }
    });
    socket.bind(0, interfaceAddress, () => {
      try {
        socket.setMulticastInterface(interfaceAddress);
        socket.send(query, MDNS_PORT, MDNS_ADDRESS);
      } catch {}
    });
    return socket;
  });
};

const closeSockets = (sockets: ReadonlyArray<NodeDgram.Socket>) => {
  for (const socket of sockets) {
    try {
      socket.close();
    } catch {}
  }
};

/**
 * Asks every IPv4 interface's network for Ciel servers and collects the answers that arrive in
 * the window. The query is a legacy unicast one, sent from an ephemeral port, so servers answer
 * this socket directly and the app never binds port 5353, which the OS's own responder may hold.
 */
const browseLanServers = Effect.gen(function* () {
  const answers = new Map<string, LanServerAnswer>();
  yield* Effect.acquireRelease(
    Effect.sync(() => openQuerySockets(answers)),
    (sockets) => Effect.sync(() => closeSockets(sockets)),
  );
  yield* Effect.sleep(ANSWER_WINDOW);
  return [...answers.values()];
}).pipe(Effect.scoped);

/**
 * The Ciel servers on this machine's networks. An answer counts only once its address serves
 * Ciel's public descriptor, which names the environment; finding a server grants nothing.
 */
const findLanServers = Effect.fn("desktop.lanDiscovery.discover")(function* () {
  const answers = yield* browseLanServers;
  const confirmed = yield* Effect.forEach(
    answers,
    ({ address, port }) => {
      const httpBaseUrl = `http://${address}:${port}`;
      return fetchRemoteEnvironmentDescriptor({
        httpBaseUrl,
        timeoutMs: DESCRIPTOR_TIMEOUT_MS,
      }).pipe(
        Effect.map((descriptor): DesktopLanServer => ({
          httpBaseUrl,
          environmentId: descriptor.environmentId,
          label: descriptor.label,
        })),
        Effect.option,
      );
    },
    { concurrency: "unbounded" },
  );
  const servers = new Map<string, DesktopLanServer>();
  for (const server of confirmed) {
    if (server._tag === "Some" && !servers.has(server.value.environmentId)) {
      servers.set(server.value.environmentId, server.value);
    }
  }
  return [...servers.values()];
});

export const discoverLanServers = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DISCOVER_LAN_SERVERS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopLanServerSchema),
  handler: findLanServers,
});
