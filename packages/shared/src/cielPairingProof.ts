import * as Kdf from "effect/crypto/Kdf";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";

/** Where a server found on the local network proves it issued a pairing code before the app sends it. */
export const PAIRING_PROOF_PATH = "/.well-known/ciel/pairing-proof";
export const PAIRING_PROOF_CHALLENGE_PARAM = "challenge";
/** An unauthenticated request costs one HMAC per active code, and one slow key per new code. */
export const PAIRING_PROOF_LIMIT = 32;

const CHALLENGE_PATTERN = /^[0-9a-f]{32,128}$/;
const IPV4_PATTERN = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const KEY_SALT = "ciel-pairing-proof";

const utf8 = (value: string) => new TextEncoder().encode(value);

export const isPairingProofChallenge = (value: string): boolean => CHALLENGE_PATTERN.test(value);

/** `ip:port` as both ends write it, or null when the host is not an IPv4 address. */
export function pairingProofAddress(host: string, port: number): string | null {
  const ipv4 = host.replace(/^::ffff:/i, "");
  return IPV4_PATTERN.test(ipv4) && Number.isInteger(port) && port > 0 && port < 65_536
    ? `${ipv4}:${port}`
    : null;
}

/** Slow on purpose: anyone who reaches the server can read proofs, so each guess of a code must cost this much. */
export const pairingProofKey = Effect.fn("cielPairingProof.key")(function* (code: string) {
  const kdf = yield* Kdf.Kdf;
  // People type codes in groups and in lower case. The server stores them compact and upper case.
  const compact = code.replace(/[\s-]/g, "").toUpperCase();
  return yield* Mac.key(
    Mac.hmacSha256,
    yield* kdf.derive(Kdf.pbkdf2Sha256, utf8(compact), { salt: utf8(KEY_SALT), length: 32 }),
  );
}, Effect.orDie);

/** Names the address the server received the question on, so an answer relayed from another machine does not match. */
export const pairingServerProof = Effect.fn("cielPairingProof.derive")(function* (input: {
  readonly key: Mac.Key;
  readonly challenge: string;
  readonly address: string;
}) {
  const mac = yield* Mac.Mac;
  return Hex.encode(
    yield* mac.sign(input.key, utf8(`ciel-pairing-proof:${input.address}:${input.challenge}`)),
  );
}, Effect.orDie);
