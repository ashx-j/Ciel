import { msg } from "gt-i18n";
import { translatableMessage } from "../errors/translatable.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  EnvironmentHttpCommonError,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  FetchHttpClient,
  type HttpBody,
  HttpClient,
  type HttpClientError,
  HttpClientResponse,
  type HttpMethod,
} from "effect/http";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection, PreparedHttpAuthorization } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as DpopSigner from "../authorization/dpopSigner.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthTimeoutError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";

export interface EnvironmentHttpAuthHeaders {
  readonly authorization?: string;
  readonly dpop?: string;
}

export function withOrchestrationProtocolHeader(
  headers: EnvironmentHttpAuthHeaders,
): EnvironmentHttpAuthHeaders & {
  readonly [ORCHESTRATION_PROTOCOL_HEADER]: typeof ORCHESTRATION_PROTOCOL_VERSION_TEXT;
} {
  return {
    ...headers,
    [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  };
}

/**
 * Cookie-authenticated environments need credentialed mode for cross-origin fetches; bearer/DPoP uses headers.
 * `FetchHttpClient` reads `RequestInit` from the fiber context per request.
 */
const withEnvironmentRequestInit = <A, E, R>(
  authorization: PreparedHttpAuthorization | null,
  requestInit: RequestInit | undefined,
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  if (authorization !== null && requestInit === undefined) return request;
  return request.pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      ...requestInit,
      ...(authorization === null ? { credentials: "include" as const } : {}),
    }),
  );
};

const buildEnvironmentAuthHeaders = Effect.fn("environmentHttpAuth.buildEnvironmentAuthHeaders")(
  function* (
    authorization: PreparedHttpAuthorization | null,
    method: HttpMethod.HttpMethod,
    url: string,
    signer: Option.Option<DpopSigner.DpopSigner["Service"]>,
  ): Effect.fn.Return<EnvironmentHttpAuthHeaders, RemoteEnvironmentAuthFetchError> {
    if (authorization === null) {
      return {};
    }
    if (authorization._tag === "Bearer") {
      return { authorization: `Bearer ${authorization.token}` };
    }
    if (Option.isNone(signer)) {
      return yield* new RemoteEnvironmentAuthFetchError({
        ...translatableMessage(
          msg("No DPoP signer is available to authorize the environment request."),
        ),
        cause: authorization._tag,
      });
    }
    const proof = yield* signer.value
      .createProof({ method, url, accessToken: authorization.accessToken })
      .pipe(
        Effect.mapError(
          (cause) =>
            new RemoteEnvironmentAuthFetchError({
              ...translatableMessage(
                msg("Could not create the environment request authorization proof."),
              ),
              cause,
            }),
        ),
      );
    return { authorization: `DPoP ${authorization.accessToken}`, dpop: proof };
  },
);

/** Sends an environment request under its own span. */
export const executeAuthenticatedEnvironmentHttpRequest = <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(
  input: Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
) => executeEnvironmentRequest(input).pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN));

const connectedAuthorization = Effect.fnUntraced(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new RemoteEnvironmentAuthFetchError({
      ...translatableMessage(msg("The environment is not connected.")),
      cause: supervisor.target._tag,
    });
  }
  return {
    prepared: prepared.value,
    signer: yield* Effect.serviceOption(DpopSigner.DpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  };
});

/** Sends the request with this client's own credentials on the supervised environment. */
export const executeConnectedEnvironmentHttpRequest = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentHttpRequest",
)(function* <Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1], A, E, R>(
  input: Omit<
    Parameters<typeof executeEnvironmentRequest<Group, A, E, R>>[0],
    "prepared" | "signer" | "remoteAuthorization"
  >,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    ...(yield* connectedAuthorization()),
  });
});

const decodeEnvironmentHttpCommonError = Schema.decodeUnknownEffect(EnvironmentHttpCommonError);

// Raw routes reject credentials with the API's error body, which lets the caller renew a DPoP token.
const readRawResponse = Effect.fnUntraced(function* <A, E>(
  response: HttpClientResponse.HttpClientResponse,
  read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E>,
) {
  if (response.status >= 200 && response.status < 300) return yield* read(response);
  const error = yield* response.json.pipe(
    Effect.flatMap(decodeEnvironmentHttpCommonError),
    Effect.option,
  );
  if (Option.isSome(error)) return yield* error.value;
  return yield* HttpClientResponse.filterStatusOk(response).pipe(Effect.flatMap(read));
});

/**
 * GETs a server route outside the HTTP API, such as a plugin's files, with this client's own
 * credentials. `path` starts with `/` and may carry a query.
 */
export const executeConnectedEnvironmentRawGet = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentRawGet",
)(function* <A>(input: {
  readonly path: string;
  readonly timeoutMs: number;
  readonly read: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, HttpClientError.HttpClientError>;
}) {
  return yield* executeAuthorizedRequest<
    A,
    HttpClientError.HttpClientError | EnvironmentHttpCommonError,
    HttpClient.HttpClient
  >({
    ...(yield* connectedAuthorization()),
    method: "GET",
    timeoutMs: input.timeoutMs,
    requestUrlFor: (baseUrl) => new URL(input.path, baseUrl).href,
    send: (headers, requestUrl) =>
      HttpClient.get(requestUrl, { headers: { ...headers } }).pipe(
        Effect.flatMap((response) => readRawResponse(response, input.read)),
      ),
  }).pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN));
});

/**
 * POSTs `body` to a server route outside the HTTP API with this client's own credentials. `read`
 * gets every response but a rejected credential, whose body lets a DPoP token renew.
 */
export const executeConnectedEnvironmentRawPost = Effect.fn(
  "clientRuntime.state.executeConnectedEnvironmentRawPost",
)(function* <A, E>(input: {
  readonly path: string;
  readonly body: HttpBody.HttpBody;
  readonly timeoutMs: number;
  readonly read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E>;
}) {
  return yield* executeAuthorizedRequest<
    A,
    E | HttpClientError.HttpClientError | EnvironmentHttpCommonError,
    HttpClient.HttpClient
  >({
    ...(yield* connectedAuthorization()),
    method: "POST",
    timeoutMs: input.timeoutMs,
    requestUrlFor: (baseUrl) => new URL(input.path, baseUrl).href,
    send: (headers, requestUrl) =>
      HttpClient.post(requestUrl, { headers: { ...headers }, body: input.body }).pipe(
        Effect.flatMap(
          (
            response,
          ): Effect.Effect<A, E | HttpClientError.HttpClientError | EnvironmentHttpCommonError> =>
            response.status === 401 || response.status === 403
              ? readRawResponse(response, input.read)
              : input.read(response),
        ),
      ),
  }).pipe(Effect.withSpan(ENVIRONMENT_REQUEST_SPAN));
});

const ENVIRONMENT_REQUEST_SPAN = "clientRuntime.state.executeAuthenticatedEnvironmentHttpRequest";

interface EnvironmentRequestAuthorization {
  readonly prepared: Pick<
    PreparedConnection,
    "environmentId" | "httpBaseUrl" | "httpAuthorization" | "target"
  >;
  readonly signer: Option.Option<DpopSigner.DpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]
  >;
}

const executeEnvironmentRequest = <
  Group extends Parameters<typeof makeEnvironmentHttpApiGroupClient>[1],
  A,
  E,
  R,
>(
  input: EnvironmentRequestAuthorization & {
    readonly method: HttpMethod.HttpMethod;
    /**
     * The URL to sign, from the group's contract URL builder. It encodes path
     * params exactly like the request client, so the DPoP proof matches the
     * URL actually sent.
     */
    readonly url: (urls: ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>[Group]) => string;
    readonly timeoutMs: number;
    /** Extra fetch options, such as refusing redirects for credentialed audio uploads. */
    readonly requestInit?: RequestInit;
    readonly group: Group;
    readonly request: (input: {
      readonly client: Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>>;
      readonly headers: EnvironmentHttpAuthHeaders;
    }) => Effect.Effect<A, E, R>;
    /** Some endpoints report rejected credentials in a successful response. */
    readonly isUnauthorizedResponse?: (response: NoInfer<A>) => boolean;
  },
): Effect.Effect<
  A,
  RemoteEnvironmentRequestError,
  Effect.Services<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>> | R
> =>
  executeAuthorizedRequest<
    A,
    E,
    Effect.Services<ReturnType<typeof makeEnvironmentHttpApiGroupClient<Group>>> | R
  >({
    ...input,
    requestUrlFor: (baseUrl) => input.url(makeEnvironmentHttpApiUrlBuilder(baseUrl)[input.group]),
    send: (headers) =>
      Effect.flatMap(
        makeEnvironmentHttpApiGroupClient(input.prepared.httpBaseUrl, input.group),
        (client) => input.request({ client, headers }),
      ),
  });

const executeAuthorizedRequest = Effect.fnUntraced(function* <A, E, R>(
  input: EnvironmentRequestAuthorization & {
    readonly method: HttpMethod.HttpMethod;
    readonly requestUrlFor: (httpBaseUrl: string) => string;
    readonly timeoutMs: number;
    readonly requestInit?: RequestInit;
    readonly send: (
      headers: EnvironmentHttpAuthHeaders,
      requestUrl: string,
    ) => Effect.Effect<A, E, R>;
    readonly isUnauthorizedResponse?: (response: NoInfer<A>) => boolean;
  },
): Effect.fn.Return<A, RemoteEnvironmentRequestError, R> {
  const httpBaseUrl = input.prepared.httpBaseUrl;
  const requestUrlFor = input.requestUrlFor;
  return yield* Effect.gen(function* () {
    let rejectedAccessToken: string | undefined;
    for (;;) {
      let authorization = input.prepared.httpAuthorization;
      if (authorization?._tag === "Dpop") {
        const remote = input.remoteAuthorization;
        if (remote === undefined || Option.isNone(remote)) {
          return yield* new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(
              msg("No authorization service is available for the environment request."),
            ),
            cause: input.prepared.target._tag,
          });
        }
        const authFetchError = (cause: unknown) =>
          new RemoteEnvironmentAuthFetchError({
            ...translatableMessage(msg("Could not authorize the environment request.")),
            cause,
          });
        authorization = yield* remote.value
          .authorizeDirectDpopHttp(authorization.directConnection, rejectedAccessToken)
          .pipe(Effect.mapError(authFetchError));
      }

      const requestUrl = requestUrlFor(httpBaseUrl);
      const headers = yield* buildEnvironmentAuthHeaders(
        authorization,
        input.method,
        requestUrl,
        input.signer,
      );
      const result = yield* executeEnvironmentHttpRequest(
        requestUrl,
        input.timeoutMs,
        withEnvironmentRequestInit(
          authorization,
          input.requestInit,
          input.send(headers, requestUrl),
        ),
      ).pipe(Effect.result);

      if (Result.isFailure(result)) {
        if (
          authorization?._tag === "Dpop" &&
          rejectedAccessToken === undefined &&
          result.failure._tag === "EnvironmentAuthInvalidError" &&
          result.failure.reason === "invalid_credential"
        ) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* result.failure;
      }

      if (
        authorization?._tag === "Dpop" &&
        input.isUnauthorizedResponse?.(result.success) === true
      ) {
        if (rejectedAccessToken === undefined) {
          rejectedAccessToken = authorization.accessToken;
          continue;
        }
        return yield* new RemoteEnvironmentAuthFetchError({
          ...translatableMessage(
            msg("The environment rejected the renewed session authorization."),
          ),
          cause: result.success,
        });
      }
      return result.success;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: input.timeoutMs,
      orElse: () =>
        Effect.fail(
          new RemoteEnvironmentAuthTimeoutError({
            requestUrl: requestUrlFor(httpBaseUrl),
            timeoutMs: input.timeoutMs,
          }),
        ),
    }),
  );
});
