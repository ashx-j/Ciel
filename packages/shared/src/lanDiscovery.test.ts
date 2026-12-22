import * as Dns from "dns-packet";
import { expect, it } from "vite-plus/test";

import { lanInterfaces, readLanOrigin } from "./lanDiscovery.ts";

const local = { address: "192.168.1.10", netmask: "255.255.255.0" };
const peer = { address: "192.168.1.5", port: 5353 };
const service = "_ciel._tcp.local";
const instance = `test.${service}`;
const target = "test.local";

const answer = (address: string, ttl = 10) =>
  Dns.encode({
    type: "response",
    flags: Dns.AUTHORITATIVE_ANSWER,
    id: 123,
    answers: [{ name: service, type: "PTR", ttl, data: instance }],
    additionals: [
      { name: instance, type: "SRV", ttl, data: { port: 4888, target } },
      { name: target, type: "A", ttl, data: address },
    ],
  });

it("only accepts live Ciel records for the responding machine on this subnet", () => {
  const valid = answer(peer.address);
  expect(readLanOrigin(valid, local, peer, 123)).toBe("http://192.168.1.5:4888");
  expect(readLanOrigin(valid, local, peer, 456)).toBeUndefined();
  expect(readLanOrigin(valid.subarray(0, 18), local, peer, 123)).toBeUndefined();
  expect(readLanOrigin(answer(peer.address, 0), local, peer, 123)).toBeUndefined();
  expect(readLanOrigin(answer("192.168.1.6"), local, peer, 123)).toBeUndefined();
  const outside = { ...peer, address: "192.168.2.5" };
  expect(readLanOrigin(answer(outside.address), local, outside, 123)).toBeUndefined();
});

it("keeps local discovery off loopback, public, link-local and shared address space", () => {
  const addresses = [local.address, "127.0.0.1", "203.0.113.1", "169.254.1.1", "100.70.1.2"];
  expect(
    lanInterfaces({
      eth0: addresses.map((address) => ({ ...local, address, internal: false })),
    }),
  ).toEqual([local]);
});
