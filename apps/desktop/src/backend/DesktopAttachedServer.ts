import { AuthAdministrativeClientScopes } from "@t3tools/contracts";
import { waitForHttpReady } from "@t3tools/shared/httpReadiness";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendManager from "./DesktopBackendManager.ts";
import * as DesktopHomeOwner from "./DesktopHomeOwner.ts";

/** A Ciel server this app did not start, such as the background service, that owns the app's Ciel home. */
export interface AttachedServer {
  readonly httpBaseUrl: URL;
  readonly pid: number;
}

export class DesktopAttachedServerError extends Schema.TaggedError<DesktopAttachedServerError>()(
  "DesktopAttachedServerError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not issue a session on the Ciel server that owns this Ciel home.";
  }
}

const SEARCH_TIMEOUT = Duration.minutes(3);
const SEARCH_POLL_INTERVAL = Duration.millis(500);
const PROBE_TIMEOUT = Duration.seconds(1);
const ISSUE_SESSION_TIMEOUT = Duration.seconds(30);

export type HomeServerSearch =
  | { readonly _tag: "Found"; readonly owner: DesktopHomeOwner.HomeOwner }
  | { readonly _tag: "Released" }
  | { readonly _tag: "Quitting" }
  | { readonly _tag: "NotFound"; readonly owner: Option.Option<DesktopHomeOwner.HomeOwner> };

const decodeEnvironmentId = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ environmentId: Schema.String })),
);

// A dead server's record can name a port another process owns now. Only this home's server answers with its environment id.
const answersAsHome = Effect.fn("desktop.attachedServer.answersAsHome")(
  function* (owner: DesktopHomeOwner.HomeOwner) {
    if (!URL.canParse(owner.origin)) return false;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const expectedId = yield* (yield* FileSystem.FileSystem)
      .readFileString(environment.path.join(environment.stateDir, "environment-id"))
      .pipe(Effect.map((raw) => raw.trim()));
    return yield* waitForHttpReady({
      baseUrl: owner.origin,
      path: DesktopBackendManager.BACKEND_READINESS_PATH,
      timeoutMs: Duration.toMillis(PROBE_TIMEOUT),
      intervalMs: 250,
      accept: (body) =>
        Effect.succeed(
          Option.exists(
            decodeEnvironmentId(body),
            (descriptor) => descriptor.environmentId === expectedId,
          ),
        ),
      makeError: ({ cause }) => new DesktopAttachedServerError({ cause }),
    }).pipe(Effect.as(true));
  },
  Effect.orElseSucceed(() => false),
);

/**
 * Waits for the server holding the home's lock to answer as this home's server. It takes the
 * lock before its migrations and records its port only once it serves. Call once the lock is known held.
 */
export const findHomeServer = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  // Checked before each probe, after a successful one, and when time runs out.
  const ended = Effect.gen(function* () {
    if (yield* Ref.get(state.quitting)) return { _tag: "Quitting" } as const;
    if (!(yield* DesktopHomeOwner.isHomeOwnershipLocked())) return { _tag: "Released" } as const;
    return undefined;
  });
  let lastOwner = Option.none<DesktopHomeOwner.HomeOwner>();
  return yield* Effect.gen(function* () {
    while (true) {
      const end = yield* ended;
      if (end !== undefined) return end;
      lastOwner = yield* DesktopHomeOwner.readLiveHomeOwner();
      if (Option.isSome(lastOwner) && (yield* answersAsHome(lastOwner.value))) {
        return (yield* ended) ?? ({ _tag: "Found", owner: lastOwner.value } as const);
      }
      yield* Effect.sleep(SEARCH_POLL_INTERVAL);
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: SEARCH_TIMEOUT,
      orElse: () =>
        ended.pipe(
          Effect.map((end): HomeServerSearch => end ?? { _tag: "NotFound", owner: lastOwner }),
        ),
    }),
  );
}).pipe(Effect.withSpan("desktop.attachedServer.findHomeServer"));

/** Issues this app a bearer session through the bundled CLI, which writes it into the home's database as `ciel auth session issue` does. */
export const issueSession = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [stdout, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            environment.backendEntryPath,
            "auth",
            "session",
            "issue",
            "--token-only",
            "--base-dir",
            environment.baseDir,
            "--label",
            "Ciel Desktop",
            ...AuthAdministrativeClientScopes.flatMap((scope) => ["--scope", scope]),
          ],
          {
            cwd: environment.backendCwd,
            env: { ELECTRON_RUN_AS_NODE: "1" },
            extendEnv: true,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
          },
        ),
      );
      return yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode], {
        concurrency: 2,
      });
    }),
  ).pipe(
    Effect.timeout(ISSUE_SESSION_TIMEOUT),
    Effect.mapError((cause) => new DesktopAttachedServerError({ cause })),
  );
  const token = stdout.trim();
  if (exitCode !== 0 || token.length === 0 || /\s/.test(token)) {
    return yield* new DesktopAttachedServerError({ cause: { exitCode } });
  }
  return token;
});

// The app never spawns this config. Its readers take httpBaseUrl, and find no bootstrap credential.
const attachedStartConfig = (
  httpBaseUrl: URL,
): DesktopBackendManager.DesktopBackendStartConfig => ({
  executablePath: "",
  entryPath: "",
  cwd: "",
  args: [],
  env: {},
  extendEnv: false,
  bootstrap: {
    mode: "desktop",
    noBrowser: true,
    port: Number(httpBaseUrl.port),
    host: httpBaseUrl.hostname,
    desktopBootstrapToken: "",
  },
  bootstrapDelivery: "fd3",
  httpBaseUrl,
  captureOutput: false,
  preflightFailure: Option.none(),
});

/** A backend instance for a server that runs on its own: start and stop leave its process alone. */
export const makeInstance = Effect.fn("desktop.attachedServer.makeInstance")(function* (input: {
  readonly id: DesktopBackendManager.BackendInstanceId;
  readonly label: Effect.Effect<string>;
  readonly server: AttachedServer;
  readonly onReady: Effect.Effect<void>;
}) {
  const desiredRunning = yield* Ref.make(false);
  const config = Option.some(attachedStartConfig(input.server.httpBaseUrl));
  return {
    id: input.id,
    label: input.label,
    start: Ref.set(desiredRunning, true).pipe(Effect.andThen(input.onReady)),
    stop: () => Ref.set(desiredRunning, false),
    currentConfig: Effect.succeed(config),
    snapshot: Ref.get(desiredRunning).pipe(
      Effect.map((running) => ({
        desiredRunning: running,
        ready: true,
        activePid: Option.some(input.server.pid),
        restartAttempt: 0,
        restartScheduled: false,
      })),
    ),
    waitForReady: () => Effect.succeed(true),
  } satisfies DesktopBackendManager.DesktopBackendInstance;
});
