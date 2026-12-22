// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  PAIRING_PROOF_CHALLENGE_PARAM,
  PAIRING_PROOF_PATH,
  pairingProofKey,
  pairingServerProof,
} from "@t3tools/shared/cielPairingProof";
import * as Context from "effect/Context";
import * as Kdf from "effect/crypto/Kdf";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";

import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as ServerConfig from "../config.ts";
import { MCP_APPROVAL_SUBJECT_PREFIX } from "../persistence/AuthPairingLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PairingProofRoute from "./pairingProofRoute.ts";

const challenge = "ab".repeat(16);
const proofPath = (value: string) =>
  `${PAIRING_PROOF_PATH}?${PAIRING_PROOF_CHALLENGE_PARAM}=${value}`;

// A real listener, because the proof names the address the socket received the request on.
const serve = Effect.fn("PairingProofRouteTest.serve")(function* (advertiseOnLan: boolean) {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({ ...config, advertiseOnLan })),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "pairing-proof-test-" })));
  const derivations = { count: 0, started: yield* Deferred.make<void>() };
  const layerCountingKdf = Layer.effect(
    Kdf.Kdf,
    Effect.map(Kdf.Kdf, (kdf) =>
      Kdf.Kdf.of({
        derive: (...args) =>
          Deferred.succeed(derivations.started, undefined).pipe(
            Effect.andThen(Effect.sync(() => (derivations.count += 1))),
            Effect.andThen(kdf.derive(...args)),
          ),
      }),
    ),
  );
  const services = yield* Layer.build(
    HttpRouter.serve(PairingProofRoute.layer, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(layerCountingKdf),
      Layer.provideMerge(PairingGrantStore.layer),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provideMerge(layerConfig),
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );
  const { address } = Context.get(services, HttpServer.HttpServer);
  const port = Number(new URL(HttpServer.formatAddress(address)).port);
  return {
    port,
    derivations,
    store: Context.get(services, PairingGrantStore.PairingGrantStore),
    hangUpWhileDeriving: (path: string) =>
      Effect.acquireUseRelease(
        Effect.sync(() => NodeHttp.get({ host: "127.0.0.1", port, path }).on("error", () => {})),
        () => Deferred.await(derivations.started),
        (request) => Effect.sync(() => request.destroy()),
      ),
    // Sent with node:http, because fetch does not let a caller choose the Host header.
    get: (path: string, headers: Record<string, string> = {}) =>
      Effect.callback<{
        readonly status: number | undefined;
        readonly cacheControl: string | undefined;
        readonly body: string;
      }>((resume) => {
        NodeHttp.get({ host: "127.0.0.1", port, path, headers }, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (body += chunk));
          response.on("end", () =>
            resume(
              Effect.succeed({
                status: response.statusCode,
                cacheControl: response.headers["cache-control"],
                body,
              }),
            ),
          );
        }).on("error", (error) => resume(Effect.die(error)));
      }),
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("pairing proof route", (it) => {
  it.effect("proves each code a client can pair with, for the address the request arrived on", () =>
    Effect.gen(function* () {
      const { port, store, get } = yield* serve(true);
      const issued = yield* store.issueOneTimeToken();
      yield* store.issueOneTimeToken({ subject: `${MCP_APPROVAL_SUBJECT_PREFIX}read` });
      const expected = yield* pairingServerProof({
        key: yield* pairingProofKey(issued.credential),
        challenge,
        address: `127.0.0.1:${port}`,
      });

      const response = yield* get(proofPath(challenge), { origin: "ciel://app" });

      expect(response.status).toBe(200);
      expect(response.cacheControl).toBe("no-store");
      expect(JSON.parse(response.body)).toEqual({ proofs: [expected] });
    }).pipe(Effect.scoped),
  );

  it.effect("derives a code's key once, even when the caller hangs up while it runs", () =>
    Effect.gen(function* () {
      const { store, get, hangUpWhileDeriving, derivations } = yield* serve(true);
      yield* store.issueOneTimeToken();

      yield* hangUpWhileDeriving(proofPath(challenge));

      expect((yield* get(proofPath(challenge))).status).toBe(200);
      expect(derivations.count).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("stops proving a code once it is spent", () =>
    Effect.gen(function* () {
      const { store, get } = yield* serve(true);
      const issued = yield* store.issueOneTimeToken();
      yield* store.consume(issued.credential);

      expect(JSON.parse((yield* get(proofPath(challenge))).body)).toEqual({ proofs: [] });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "stays silent for a web page, a malformed challenge, or a server that is not announced",
    () =>
      Effect.gen(function* () {
        const announcing = yield* serve(true);
        yield* announcing.store.issueOneTimeToken();
        const statusOf = (path: string, headers?: Record<string, string>) =>
          Effect.map(announcing.get(path, headers), (response) => response.status);
        expect(yield* statusOf(proofPath(challenge), { origin: "https://example.com" })).toBe(404);
        // A rebound DNS name reaches the server as its own origin, but under the name it dialed.
        expect(
          yield* statusOf(proofPath(challenge), { host: `example.com:${announcing.port}` }),
        ).toBe(404);
        expect(yield* statusOf(proofPath("short"))).toBe(404);
        expect(yield* statusOf(PAIRING_PROOF_PATH)).toBe(404);

        const hidden = yield* serve(false);
        yield* hidden.store.issueOneTimeToken();
        expect((yield* hidden.get(proofPath(challenge))).status).toBe(404);
      }).pipe(Effect.scoped),
  );
});

it("answers only a connection that stays inside the private network", () => {
  const dialed = new URL("http://192.168.0.20:4888");
  const socket = { localAddress: "192.168.0.20", localPort: 4888, remoteAddress: "192.168.0.7" };
  const ask = (remoteAddress: string) =>
    PairingProofRoute.proofAddress(
      { socket: { ...socket, remoteAddress }, dialed, origin: undefined },
      new Set(),
    );

  expect(ask("192.168.0.7")).toBe("192.168.0.20:4888");
  expect(ask("203.0.113.9")).toBeNull();
});
