import {
  isPairingProofChallenge,
  PAIRING_PROOF_CHALLENGE_PARAM,
  PAIRING_PROOF_LIMIT,
  PAIRING_PROOF_PATH,
  pairingProofAddress,
  pairingProofKey,
  pairingServerProof,
} from "@t3tools/shared/cielPairingProof";
import * as Cache from "effect/Cache";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import * as AuthPairingLinks from "../persistence/AuthPairingLinks.ts";
import { requestUrl } from "../requestUrl.ts";
import { acceptsPrivateNetworkConnection } from "../startupAccess.ts";

interface ProofRequest {
  readonly socket?:
    | {
        readonly localAddress?: string | undefined;
        readonly localPort?: number | undefined;
        readonly remoteAddress?: string | undefined;
      }
    | undefined;
  /** Built from the `Host` header, so it is where the caller says it dialed. */
  readonly dialed: URL | undefined;
  readonly origin: string | undefined;
}

/**
 * The `ip:port` a request arrived on, or null when it gets no answer. A page in a browser on the
 * network is turned away: another site by its `Origin`, a rebound DNS name by its `Host`.
 */
export function proofAddress(
  request: ProofRequest,
  trustedOrigins: ReadonlySet<string>,
): string | null {
  const { socket, dialed, origin } = request;
  if (socket === undefined || !acceptsPrivateNetworkConnection(socket)) return null;
  if (origin !== undefined && !trustedOrigins.has(origin)) return null;
  if (dialed === undefined) return null;
  const address = pairingProofAddress(socket.localAddress ?? "", socket.localPort ?? 0);
  const dialedPort = Number(dialed.port) || (dialed.protocol === "https:" ? 443 : 80);
  return pairingProofAddress(dialed.hostname, dialedPort) === address ? address : null;
}

/** Proves to an app on the local network that this server issued a pairing code, without the app sending the code. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const trustedOrigins = new Set<string>([
      ...(config.devUrl ? [config.devUrl.origin] : []),
      ...DESKTOP_RENDERER_ORIGINS,
      ...config.devAllowedOrigins,
    ]);
    // A key takes a fraction of a second of CPU to derive, so a caller must not make the server repeat it.
    const keys = yield* Cache.make({ lookup: pairingProofKey, capacity: PAIRING_PROOF_LIMIT * 2 });

    return HttpRouter.add(
      "GET",
      PAIRING_PROOF_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = Option.getOrUndefined(requestUrl(request));
        const challenge = url?.searchParams.get(PAIRING_PROOF_CHALLENGE_PARAM);
        const address = config.advertiseOnLan
          ? proofAddress(
              {
                socket: (request.source as { readonly socket?: ProofRequest["socket"] } | null)
                  ?.socket,
                dialed: url,
                origin: request.headers.origin,
              },
              trustedOrigins,
            )
          : null;
        if (address === null || !challenge || !isPairingProofChallenge(challenge)) {
          return HttpServerResponse.empty({ status: 404 });
        }
        const pairingLinks = yield* AuthPairingLinks.AuthPairingLinkRepository;
        const active = yield* pairingLinks.listActive({ now: yield* DateTime.now });
        const proofs = yield* Effect.forEach(
          active
            // Purpose-bound codes cannot pair a client, so they prove nothing here.
            .filter(
              ({ subject }) => !subject.startsWith(AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX),
            )
            .slice(0, PAIRING_PROOF_LIMIT),
          ({ credential }) =>
            Effect.flatMap(Cache.get(keys, credential), (key) =>
              pairingServerProof({ key, challenge, address }),
            ),
          { concurrency: 2 },
        );
        return yield* HttpServerResponse.json(
          { proofs },
          { headers: { "cache-control": "no-store" } },
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.as(
            Effect.logWarning("could not answer a pairing proof", cause),
            HttpServerResponse.empty({ status: 500 }),
          ),
        ),
      ),
      // A caller that hangs up would otherwise cancel the key lookup, and the next one would start it again.
      { uninterruptible: true },
    );
  }),
);
