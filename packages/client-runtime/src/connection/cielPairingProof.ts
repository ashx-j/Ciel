import { msg } from "gt-i18n";
import {
  PAIRING_PROOF_CHALLENGE_PARAM,
  PAIRING_PROOF_PATH,
  pairingProofAddress,
  pairingProofKey,
  pairingServerProof,
} from "@t3tools/shared/cielPairingProof";
import * as Kdf from "effect/crypto/Kdf";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { translatableDetail } from "../errors/translatable.ts";
import { ConnectionBlockedError, ConnectionTransientError } from "./model.ts";

const REQUEST_TIMEOUT = "15 seconds";
const ProofAnswer = Schema.Struct({ proofs: Schema.Array(Schema.String) });

const layerCrypto = Layer.mergeAll(
  Kdf.layerWebCrypto,
  Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)),
);

const refused = (text: string) =>
  new ConnectionBlockedError({ reason: "configuration", ...translatableDetail(text) });

/** Fails unless the server at `httpBaseUrl` proves it issued `credential`. The request carries only a random challenge. */
export const assertServerIssuedPairingCode = Effect.fn(
  "clientRuntime.connection.cielPairingProof.assertServerIssuedPairingCode",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly credential: string;
  readonly label: string;
}) {
  const url = new URL(input.httpBaseUrl);
  const address = pairingProofAddress(
    url.hostname,
    Number(url.port) || (url.protocol === "https:" ? 443 : 80),
  );
  const cannotConfirm = refused(
    msg(
      "{host} cannot confirm pairing codes on the local network, so the code was not sent. Update Ciel on that machine, or paste its pairing link instead.",
      { host: input.label },
    ),
  );
  const notConfirmed = refused(
    msg(
      "{host} did not confirm this pairing code, so it was not sent. Check the code, and that {address} is the machine that issued it.",
      { host: input.label, address: url.host },
    ),
  );
  if (address === null) return yield* cannotConfirm;

  const proofUrl = new URL(environmentEndpointUrl(input.httpBaseUrl, PAIRING_PROOF_PATH));
  const expected = yield* Effect.gen(function* () {
    const challenge = Hex.encode(yield* (yield* SecureRandom.SecureRandom).randomBytes(32));
    proofUrl.searchParams.set(PAIRING_PROOF_CHALLENGE_PARAM, challenge);
    const key = yield* pairingProofKey(input.credential);
    return yield* pairingServerProof({ key, challenge, address });
  }).pipe(
    Effect.provide(layerCrypto),
    Effect.catchCause(() => Effect.fail(notConfirmed)),
  );
  const unavailable = new ConnectionTransientError({
    reason: "remote-unavailable",
    ...translatableDetail(msg("The environment could not authorize the connection.")),
    hop: "server",
  });
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.get(proofUrl).pipe(
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.mapError(() => unavailable),
  );
  // A server without the route answers 404, 503 or its web page. Only the route's own failure is 500.
  if (response.status === 500) return yield* unavailable;
  const { proofs } = yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ProofAnswer)),
    Effect.mapError(() => cannotConfirm),
  );
  if (!proofs.includes(expected)) return yield* notConfirmed;
});
