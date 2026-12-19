import * as DnsPacket from "dns-packet";
import { describe, expect, it } from "vite-plus/test";

import { readLanServerPorts } from "./lanDiscovery.ts";

describe("readLanServerPorts", () => {
  it("reads the port of each Ciel server a response names, and nothing else", () => {
    const packet = DnsPacket.decode(
      DnsPacket.encode({
        type: "response",
        answers: [{ name: "_ciel._tcp.local", type: "PTR", data: "a._ciel._tcp.local" }],
        additionals: [
          { name: "a._ciel._tcp.local", type: "SRV", data: { port: 4773, target: "a.local" } },
          { name: "b._printer._tcp.local", type: "SRV", data: { port: 631, target: "b.local" } },
        ],
      }),
    );

    expect(readLanServerPorts(packet)).toEqual([4773]);
  });
});
