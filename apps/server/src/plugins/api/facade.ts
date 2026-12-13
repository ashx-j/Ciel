// @effect-diagnostics nodeBuiltinImport:off - AsyncLocalStorage has no Effect counterpart, and it
// must follow plugin code through Node's own callbacks.
import * as NodeAsyncHooks from "node:async_hooks";

import { CommandId, type PluginId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { PluginActivation } from "../PluginApi.ts";
import { PluginSendOrigin } from "../PluginHooks.ts";

const MAX_ERROR_CHARS = 500;

export const isJson = Schema.is(Schema.Json);
export const isJsonObject = Schema.is(Schema.JsonObject);
export const asJsonObject = (value: unknown): Schema.JsonObject =>
  isJsonObject(value) ? value : {};

/** A plugin error's text for logs, states and replies, bounded. */
export const errorText = (cause: unknown) => {
  let text = "Unknown error";
  try {
    text =
      cause instanceof Error && typeof cause.message === "string" ? cause.message : String(cause);
  } catch {
    // Plugin code can throw values whose conversion to a string throws again.
  }
  return text.slice(0, MAX_ERROR_CHARS);
};

/** Plugin code threw or rejected. Its message is the plugin's own. */
export class PluginCodeError extends Schema.TaggedError<PluginCodeError>()("PluginCodeError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return errorText(this.cause);
  }
}

/** Plugin code that missed its deadline; its signal aborted. */
export class PluginCodeTimeoutError extends Schema.TaggedError<PluginCodeTimeoutError>()(
  "PluginCodeTimeoutError",
  { seconds: Schema.Number },
) {
  override get message(): string {
    return `It did not answer within ${this.seconds} seconds.`;
  }
}

/** The plugin turned off while its code ran. */
export class PluginStoppedError extends Schema.TaggedError<PluginStoppedError>()(
  "PluginStoppedError",
  {},
) {}

/** Whose code runs: the plugin, and the activation once there is one. */
interface PluginCodeOwner {
  readonly pluginId: PluginId;
  readonly activation?: PluginActivation;
}

/**
 * The plugin whose code is running, carried through every timer, promise and Node callback that
 * code starts, so a failure whose stack shows only Node's internals is still the plugin's.
 */
export const pluginCodeScope = new NodeAsyncHooks.AsyncLocalStorage<PluginCodeOwner>();

/** What every facade group needs from the activation it belongs to. */
export interface FacadeContext {
  readonly pluginId: PluginId;
  readonly activation: PluginActivation;
  readonly context: Context.Context<never>;
  /** Runs the plugin's own code, such as a handler, in its scope. */
  readonly asPlugin: <A>(run: () => A) => A;
  /** Records a failure of a plugin callback that only T3 waits on, such as a schedule handler. */
  readonly reportFailure: (error: unknown) => void;
  /** Refuses a registration once the plugin is turning off. */
  readonly assertActive: () => void;
  /** Runs `stop` when the plugin turns off, at once if it has; the returned function cancels that. */
  readonly onStop: (stop: () => void) => () => void;
  /**
   * Runs plugin code only T3 waits on, such as a hook, with `runPluginCode`. A failure of the code
   * is reported, and it, a missed deadline or a stop gives `undefined`, so T3 goes on without it.
   */
  readonly runOrSkip: <A>(
    run: (signal: AbortSignal) => A | PromiseLike<A>,
    deadline?: Duration.Duration,
  ) => Effect.Effect<A | undefined>;
  /**
   * Runs `add`, which registers something and returns its removal, and removes it when the plugin
   * turns off. A plugin turned off meanwhile interrupts `add`, which takes back what it opened.
   */
  readonly addUntilStop: <E>(
    add: Effect.Effect<Effect.Effect<void>, E>,
    removed: Effect.Effect<void>,
  ) => Promise<void>;
  /**
   * Runs an effect as a Promise that rejects with an `Error` carrying the failure's `_tag` as `code`.
   * Map results inside the effect: a `.then` on the Promise is a new one that nothing handles.
   */
  readonly call: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  /** Runs an effect in the background for the plugin; failures are logged, not thrown. */
  readonly fork: <A, E>(effect: Effect.Effect<A, E>) => void;
  /** Exposes a stream as an iterable that ends when the plugin deactivates or `signal` aborts. */
  readonly iterate: <A, E>(stream: Stream.Stream<A, E>, signal?: AbortSignal) => AsyncIterable<A>;
}

const PLUGIN_COMMAND_PREFIX = "command:plugin:";

/** A fresh id for a command a plugin causes, which names the plugin. */
export const newCommandId = (pluginId: string, crypto: SecureRandom.SecureRandom["Service"]) =>
  crypto.uuidV4().pipe(
    Effect.orDie,
    Effect.map((id) => CommandId.make(`${PLUGIN_COMMAND_PREFIX}${pluginId}:${id}`)),
  );

/**
 * Hands a plugin a promise whose failure only the plugin sees: one it never awaits must not be an
 * unhandled rejection, which stops the server.
 */
const forPlugin = <A>(promise: Promise<A>): Promise<A> => {
  promise.catch(() => undefined);
  return promise;
};

/** A plugin API call refused before it ran, such as one with a bad argument. */
export const refused = (error: Error): Promise<never> => forPlugin(Promise.reject(error));

/** Carries its plugin, so a failure no plugin code handles is still the plugin's. */
// @effect-diagnostics-next-line extendsNativeError:off - plugins are plain JavaScript and get plain errors.
export class PluginApiCallError extends Error {
  readonly code: string;
  readonly pluginId: PluginId;
  constructor(pluginId: PluginId, code: string, message: string) {
    super(message);
    this.name = "PluginApiError";
    this.code = code;
    this.pluginId = pluginId;
  }
}

/** Completes when `signal` aborts, at once if it already has. */
export const abortEffect = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const onAbort = () => resume(Effect.void);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

/**
 * Runs plugin code in its scope. Its signal aborts at `deadline`, when the plugin turns off, and
 * when the caller stops waiting. A plugin turned off mid-call lets go at once, even if its code
 * ignores the signal, and what it answers after that no longer counts.
 */
export const runPluginCode = Effect.fnUntraced(function* <A>(
  owner: { readonly pluginId: PluginId; readonly activation: PluginActivation },
  run: (signal: AbortSignal) => A | PromiseLike<A>,
  options: {
    readonly deadline?: Duration.Duration | undefined;
    /** For cleanups, which run once the plugin has turned off. */
    readonly afterStop?: boolean;
  } = {},
) {
  const { pluginId, activation } = owner;
  const { deadline, afterStop = false } = options;
  const stopped = activation.controller.signal;
  if (!afterStop && stopped.aborted) return yield* new PluginStoppedError();
  const called = Effect.tryPromise({
    try: (signal) =>
      pluginCodeScope.run({ pluginId, activation }, () =>
        Promise.resolve().then(() => run(afterStop ? signal : AbortSignal.any([signal, stopped]))),
      ),
    catch: (cause) => new PluginCodeError({ cause }),
  });
  const bounded =
    deadline === undefined
      ? called
      : called.pipe(
          Effect.timeoutOrElse({
            duration: deadline,
            orElse: () =>
              Effect.fail(new PluginCodeTimeoutError({ seconds: Duration.toSeconds(deadline) })),
          }),
        );
  if (afterStop) return yield* bounded;
  const answer = yield* Effect.raceFirst(
    bounded,
    abortEffect(stopped).pipe(Effect.andThen(Effect.fail(new PluginStoppedError()))),
  );
  if (stopped.aborted) return yield* new PluginStoppedError();
  return answer;
});

/** Interrupts `effect` when the plugin deactivates or the plugin's own `signal` aborts. */
export const stopOnAbort =
  (activation: PluginActivation, signal: AbortSignal | undefined) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.raceFirst(
      effect,
      abortEffect(
        signal === undefined
          ? activation.controller.signal
          : AbortSignal.any([signal, activation.controller.signal]),
      ).pipe(Effect.andThen(Effect.interrupt)),
    );

export const makeFacadeContext = (input: {
  readonly pluginId: PluginId;
  readonly activation: PluginActivation;
  readonly context: Context.Context<never>;
  /** Where `reportFailure` sends failures; the host shows them on the plugin's row. */
  readonly onFailure?: (error: unknown) => void;
}): FacadeContext => {
  const { activation, context, pluginId } = input;
  const stopped = activation.controller.signal;
  // T3's work for a call is not the plugin's code, so it leaves the plugin's scope.
  const runExit = <A, E>(effect: Effect.Effect<A, E>) =>
    pluginCodeScope.exit(() =>
      Effect.runPromiseExitWith(context)(
        effect.pipe(Effect.provideService(PluginSendOrigin, pluginId)),
      ),
    );
  const reportFailure =
    input.onFailure ??
    ((error: unknown) =>
      Effect.runForkWith(context)(
        Effect.logWarning("plugin code failed", { pluginId, reason: errorText(error) }),
      ));
  const onStop = (stop: () => void) => {
    if (stopped.aborted) {
      stop();
      return () => undefined;
    }
    stopped.addEventListener("abort", stop, { once: true });
    return () => stopped.removeEventListener("abort", stop);
  };
  const fork = <A, E>(effect: Effect.Effect<A, E>) => {
    pluginCodeScope.exit(() =>
      Effect.runForkWith(context)(
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("plugin background work failed", {
              pluginId,
              cause: Cause.pretty(cause).slice(0, 500),
            }),
          ),
        ),
      ),
    );
  };
  // Cleanups may still save state; afterwards a disabled plugin's leftovers cannot act.
  const call = <A, E>(effect: Effect.Effect<A, E>) =>
    activation.ended.signal.aborted
      ? refused(
          new PluginApiCallError(
            pluginId,
            "PluginDeactivated",
            "This plugin activation has ended.",
          ),
        )
      : forPlugin(
          runExit(effect).then((exit) => {
            if (Exit.isSuccess(exit)) return exit.value;
            const error = Cause.squash(exit.cause);
            const code =
              typeof error === "object" &&
              error !== null &&
              "_tag" in error &&
              typeof error._tag === "string"
                ? error._tag
                : "PluginApiFailure";
            throw new PluginApiCallError(
              pluginId,
              code,
              error instanceof Error ? error.message : "The plugin API call failed.",
            );
          }),
        );
  return {
    pluginId,
    activation,
    context,
    asPlugin: (run) => pluginCodeScope.run({ pluginId, activation }, run),
    reportFailure,
    assertActive: () => {
      if (stopped.aborted) throw new Error("This plugin activation has ended.");
    },
    onStop,
    runOrSkip: (run, deadline) =>
      runPluginCode(input, run, { deadline }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (error._tag === "PluginCodeError") reportFailure(error);
            return undefined;
          }),
        ),
      ),
    addUntilStop: (add, removed) =>
      stopped.aborted
        ? refused(new Error("This plugin activation has ended."))
        : call(
            add.pipe(
              stopOnAbort(activation, undefined),
              Effect.map((remove) => {
                onStop(() => fork(remove.pipe(Effect.andThen(removed))));
              }),
            ),
          ),
    call,
    fork,
    iterate: (stream, signal) =>
      Stream.toAsyncIterableWith(
        stream.pipe(
          Stream.interruptWhen(abortEffect(stopped)),
          signal === undefined ? (self) => self : Stream.interruptWhen(abortEffect(signal)),
        ),
        context,
      ),
  };
};
