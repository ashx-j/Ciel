import { expect, it } from "@effect/vitest";
import * as Kdf from "effect/crypto/Kdf";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { pairingProofAddress, pairingProofKey, pairingServerProof } from "./cielPairingProof.ts";

const layerCrypto = Layer.merge(
  Kdf.layerWebCrypto,
  Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
);
const challenge = "ab".repeat(16);

it.effect("proves a code as typed, for one address and one challenge only", () =>
  Effect.gen(function* () {
    const address = "192.168.0.20:4888";
    const key = yield* pairingProofKey("ABCD2345WXYZ");
    const issued = yield* pairingServerProof({ key, challenge, address });

    const typedKey = yield* pairingProofKey("abcd-2345 wxyz");
    expect(yield* pairingServerProof({ key: typedKey, challenge, address })).toBe(issued);

    const otherCode = yield* pairingProofKey("ABCD2345WXY2");
    expect(yield* pairingServerProof({ key: otherCode, challenge, address })).not.toBe(issued);
    expect(yield* pairingServerProof({ key, challenge, address: "192.168.0.66:4888" })).not.toBe(
      issued,
    );
    expect(yield* pairingServerProof({ key, challenge: "cd".repeat(16), address })).not.toBe(
      issued,
    );
  }).pipe(Effect.provide(layerCrypto)),
);

it("names an address the same way on both ends, and only an IPv4 one", () => {
  expect(pairingProofAddress("192.168.0.20", 4888)).toBe("192.168.0.20:4888");
  expect(pairingProofAddress("::ffff:192.168.0.20", 4888)).toBe("192.168.0.20:4888");
  expect(pairingProofAddress("desk.local", 4888)).toBeNull();
  expect(pairingProofAddress("fe80::1", 4888)).toBeNull();
  expect(pairingProofAddress("192.168.0.20", 0)).toBeNull();
});
