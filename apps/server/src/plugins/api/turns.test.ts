import { assert, it } from "@effect/vitest";
import { PluginId, ThreadId } from "@t3tools/contracts";
import type { PluginRuntimeRequest, PluginStoredEvent } from "@ciel/plugin-sdk/server";
import type { JsonValue } from "@ciel/plugin-sdk/shared";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { makePluginActivation, markStarted, type PluginPublication } from "../PluginApi.ts";
import * as PluginHooks from "../PluginHooks.ts";
import { makeFacadeContext } from "./facade.ts";
import type { RuntimeRequestHook } from "./runtimeRequests.ts";
import { makeSlashCommandsApi } from "./slashCommands.ts";
import { makeTextGenerationApi } from "./textGeneration.ts";
import { makeTurnsApi } from "./turns.ts";

// None of these messages replays an accepted command.
const notAccepted = Effect.succeed(false);
const unusedRunEvents = () => {
  throw new Error("run events are not used here");
};
const inProject = Effect.succeed({ projectId: "project:hooks", providerInstanceId: "codex" });
const orchestrator = {
  getThreadRecords: () => Effect.succeed({ thread: { projectId: "project:hooks" } }),
} as unknown as Parameters<typeof makeTurnsApi>[1]["orchestrator"];
const eventStore = { latestAgentSequence: () => Effect.succeed(9) };
/** Plugin storage kept in `saved`, for one plugin. */
const storageIn = (saved: Map<string, JsonValue>) => ({
  get: (_pluginId: string, key: string) => Effect.succeed(Option.fromUndefinedOr(saved.get(key))),
  set: (_pluginId: string, key: string, value: JsonValue) =>
    Effect.sync(() => void saved.set(key, value)),
});
const unusedStorage = storageIn(new Map());
const unusedRuntimeRequests = {
  add: () => {
    throw new Error("runtime requests are not used here");
  },
};

/** Counts the abort listeners attached to `signal` from now on and not yet removed. */
const countAbortListeners = (signal: AbortSignal) => {
  const attached = new Set<unknown>();
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  Object.assign(signal, {
    addEventListener: (...args: Parameters<AbortSignal["addEventListener"]>) => {
      if (args[0] === "abort") attached.add(args[1]);
      add(...args);
    },
    removeEventListener: (...args: Parameters<AbortSignal["removeEventListener"]>) => {
      if (args[0] === "abort") attached.delete(args[1]);
      remove(...args);
    },
  });
  return () => attached.size;
};

it.effect(
  "runs beforeDispatch hooks in order, skipping one that throws or misses its deadline",
  () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.PluginHooks;
      const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
      activation.started.value = true;
      const turns = makeTurnsApi(
        makeFacadeContext({
          pluginId: PluginId.make("hooked"),
          activation,
          context: yield* Effect.context<never>(),
        }),
        {
          hooks,
          orchestrator,
          eventStore,
          storage: unusedStorage,
          runtimeRequests: unusedRuntimeRequests,
        },
        { runEvents: unusedRunEvents, pluginName: "Hooked" },
      );
      turns.beforeDispatch(() => ({ appendText: "first" }));
      turns.beforeDispatch(() => {
        throw new Error("broken hook");
      });
      turns.beforeDispatch(() => new Promise(() => undefined));
      turns.beforeDispatch((message) => ({ text: message.text.toUpperCase() }));
      turns.beforeDispatch(async () => ({ appendText: "last" }));
      turns.beforeDispatch((message) =>
        message.text.startsWith("HALT") ? { block: " " } : undefined,
      );
      const send = (text: string) =>
        hooks
          .beforeDispatch(
            {
              threadId: ThreadId.make("thread:hooks"),
              messageId: "message:hooks",
              text,
              createdBy: "user",
              creationSource: "web",
              attachments: [],
            },
            notAccepted,
            inProject,
          )
          .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));

      const sending = yield* send("Go");
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* Fiber.join(sending), Exit.succeed("GO\n\nFIRST\n\nlast"));

      const halting = yield* send("halt");
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(
        yield* Fiber.join(halting),
        Exit.fail(
          new PluginHooks.PluginMessageBlockedError({
            pluginName: "Hooked",
            reason: "Blocked this message.",
          }),
        ),
      );

      // A queued edit knows its run's provider, so only a name in a command list is a command,
      // which skips the hooks.
      yield* hooks.setProviderSlashCommands(() => Effect.succeed(["review"]));
      const rewrite = (text: string) =>
        hooks
          .beforeRewrite(
            text,
            Effect.succeed({
              threadId: ThreadId.make("thread:hooks"),
              projectId: "project:hooks",
              messageId: "message:queued",
              text: "Go",
              createdBy: "user" as const,
              creationSource: "web" as const,
              attachments: [],
              model: { instanceId: "codex", model: "gpt-5" },
            }),
            notAccepted,
          )
          .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
      const notCommand = yield* rewrite("/please go");
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(
        yield* Fiber.join(notCommand),
        Exit.succeed("/PLEASE GO\n\nFIRST\n\nlast"),
      );
      const command = yield* rewrite("/review go");
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* Fiber.join(command), Exit.succeed("/review go"));
    }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect("delivers each ended run once and resumes after the last one it handled", () =>
  Effect.gen(function* () {
    const saved = new Map<string, JsonValue>();
    const requests: Array<number> = [];
    const runUpdate = (sequence: number, status: string): PluginStoredEvent => ({
      sequence,
      type: "run.updated",
      event: { type: "run.updated", payload: { id: `run:${sequence}`, threadId: "t", status } },
    });
    const runUpdateOf = (sequence: number, runId: string, status: string): PluginStoredEvent => ({
      sequence,
      type: "run.updated",
      event: { type: "run.updated", payload: { id: runId, threadId: "t", status } },
    });
    // Activates a plugin over `stored` and resolves once it has handled every event.
    const activate = (stored: ReadonlyArray<PluginStoredEvent>) =>
      Effect.gen(function* () {
        const hooks = yield* PluginHooks.PluginHooks;
        const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
        activation.started.value = true;
        const facade = makeFacadeContext({
          pluginId: PluginId.make("runs"),
          activation,
          context: yield* Effect.context<never>(),
        });
        const drained = Promise.withResolvers<void>();
        const runEvents = (afterSequence: number) => {
          requests.push(afterSequence);
          return Stream.fromIterable(stored).pipe(
            Stream.ensuring(Effect.sync(() => drained.resolve())),
          );
        };
        const seen: Array<string> = [];
        makeTurnsApi(
          facade,
          {
            hooks,
            orchestrator,
            eventStore,
            storage: storageIn(saved),
            runtimeRequests: unusedRuntimeRequests,
          },
          { runEvents, pluginName: "Runs" },
        ).afterRunCompleted((run) => {
          seen.push(`${run.runId}:${run.status}`);
        });
        yield* Effect.promise(() => drained.promise);
        return seen;
      });

    // Turned off before any run ended: the runs that end meanwhile still arrive on the next start.
    assert.deepStrictEqual(yield* activate([]), []);
    assert.deepStrictEqual(
      yield* activate([
        runUpdate(10, "completed"),
        runUpdate(11, "running"),
        runUpdate(12, "failed"),
      ]),
      ["run:10:completed", "run:12:failed"],
    );
    // A checkpoint landing on an ended run updates it again, after a restart too.
    assert.deepStrictEqual(
      yield* activate([runUpdate(13, "interrupted"), runUpdateOf(14, "run:13", "interrupted")]),
      ["run:13:interrupted"],
    );
    assert.deepStrictEqual(yield* activate([runUpdateOf(15, "run:12", "failed")]), []);
    // A retry starts the failed run again, and it ends a second time.
    assert.deepStrictEqual(
      yield* activate([
        runUpdateOf(16, "run:12", "preparing"),
        runUpdateOf(17, "run:12", "completed"),
      ]),
      ["run:12:completed"],
    );
    // A revert rolls back a run that already ended, which is delivered once more.
    assert.deepStrictEqual(
      yield* activate([
        runUpdateOf(18, "run:12", "rolled_back"),
        runUpdateOf(19, "run:12", "rolled_back"),
      ]),
      ["run:12:rolled_back"],
    );
    assert.deepStrictEqual(requests, [9, 9, 12, 13, 13, 17]);
  }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect(
  "moves past a run handler that never settles once its deadline passes, and tells it",
  () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.PluginHooks;
      const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
      const abortListeners = countAbortListeners(activation.controller.signal);
      activation.started.value = true;
      const facade = makeFacadeContext({
        pluginId: PluginId.make("runs"),
        activation,
        context: yield* Effect.context<never>(),
      });
      const ended = (sequence: number): PluginStoredEvent => ({
        sequence,
        type: "run.updated",
        event: {
          type: "run.updated",
          payload: { id: `run:${sequence}`, threadId: "t", status: "completed" },
        },
      });
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const seen: Array<string> = [];
      const signals: Array<AbortSignal> = [];
      makeTurnsApi(
        facade,
        {
          hooks,
          orchestrator,
          eventStore,
          storage: storageIn(new Map()),
          runtimeRequests: unusedRuntimeRequests,
        },
        { runEvents: () => Stream.make(ended(10), ended(11)), pluginName: "Runs" },
      ).afterRunCompleted((run, { signal }) => {
        seen.push(run.runId);
        signals.push(signal);
        (run.runId === "run:10" ? first : second).resolve();
        // The first run's handler hangs.
        return run.runId === "run:10" ? new Promise(() => {}) : undefined;
      });
      yield* Effect.promise(() => first.promise);
      const listening = abortListeners();
      yield* TestClock.adjust("61 seconds");
      yield* Effect.promise(() => second.promise);
      assert.deepStrictEqual(seen, ["run:10", "run:11"]);
      assert.deepStrictEqual(
        signals.map((signal) => signal.aborted),
        [true, false],
      );
      // Each run's race stopped listening when it ended.
      assert.isBelow(abortListeners(), listening);
      activation.controller.abort();
    }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect(
  "leaves no listener on the plugin's signal once a runtime request is answered or times out",
  () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.PluginHooks;
      const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
      const abortListeners = countAbortListeners(activation.controller.signal);
      activation.started.value = true;
      let runtimeRequestHook: RuntimeRequestHook | undefined;
      let hang = false;
      const hanging = Promise.withResolvers<void>();
      makeTurnsApi(
        makeFacadeContext({
          pluginId: PluginId.make("answering"),
          activation,
          context: yield* Effect.context<never>(),
        }),
        {
          hooks,
          orchestrator,
          eventStore,
          storage: unusedStorage,
          runtimeRequests: {
            add: (hook) => {
              runtimeRequestHook = hook;
              return () => undefined;
            },
          },
        },
        { runEvents: unusedRunEvents, pluginName: "Answering" },
      ).onRuntimeRequest(() => {
        if (!hang) return { decision: "accept" };
        hanging.resolve();
        return new Promise(() => {});
      });
      const listening = abortListeners();
      for (let answered = 0; answered < 3; answered += 1) {
        assert.deepStrictEqual(
          yield* Effect.promise(() =>
            runtimeRequestHook!.answer({} as PluginRuntimeRequest, new AbortController().signal),
          ),
          { decision: "accept" },
        );
      }
      assert.strictEqual(abortListeners(), listening);

      // The registry aborts its signal when the request's deadline passes.
      hang = true;
      // @effect-diagnostics-next-line abortControllerInEffect:off - stands in for the registry's deadline signal.
      const deadline = new AbortController();
      const timedOut = runtimeRequestHook!.answer({} as PluginRuntimeRequest, deadline.signal);
      yield* Effect.promise(() => hanging.promise);
      deadline.abort();
      yield* Effect.promise(() => timedOut.then(String, String));
      assert.strictEqual(abortListeners(), listening);
    }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect("offers a slash command only once activate succeeded", () =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.PluginHooks;
    const registering = Effect.fnUntraced(function* (name: string) {
      const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
      const facade = makeFacadeContext({
        pluginId: PluginId.make(name),
        activation,
        context: yield* Effect.context<never>(),
      });
      makeSlashCommandsApi(facade, { hooks }, name).register({ name }, () => ({
        reply: "Handled.",
      }));
      return activation;
    });
    const offered = SubscriptionRef.get(hooks.catalog).pipe(
      Effect.map(({ commands }) => commands.map((command) => command.name)),
    );

    const failing = yield* registering("failing");
    assert.deepStrictEqual(yield* offered, []);
    // activate failed, so the host tears the activation down without starting it.
    failing.controller.abort();
    failing.ended.abort();
    assert.deepStrictEqual(yield* offered, []);
    assert.isFalse(hooks.handlesMessages());

    const starting = yield* registering("starting");
    assert.deepStrictEqual(yield* offered, []);
    markStarted(starting);
    assert.deepStrictEqual(yield* offered, ["starting"]);
    assert.isTrue(hooks.handlesMessages());
  }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect("runs hooks without a project when the message's thread cannot be read", () =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.PluginHooks;
    const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
    activation.started.value = true;
    const projects: Array<string | null> = [];
    makeTurnsApi(
      makeFacadeContext({
        pluginId: PluginId.make("guard"),
        activation,
        context: yield* Effect.context<never>(),
      }),
      {
        hooks,
        orchestrator,
        eventStore,
        storage: unusedStorage,
        runtimeRequests: unusedRuntimeRequests,
      },
      { runEvents: unusedRunEvents, pluginName: "Guard" },
    ).beforeDispatch((message) => {
      projects.push(message.projectId);
      return { block: "Not here." };
    });
    const send = (text: string) =>
      hooks
        .beforeDispatch(
          {
            threadId: ThreadId.make("thread:unreadable"),
            messageId: "message:unreadable",
            text,
            createdBy: "user",
            creationSource: "web",
            attachments: [],
          },
          notAccepted,
          Effect.undefined,
        )
        .pipe(Effect.exit);
    const blocked = Exit.fail(
      new PluginHooks.PluginMessageBlockedError({ pluginName: "Guard", reason: "Not here." }),
    );

    assert.deepStrictEqual(yield* send("Ship it"), blocked);
    // Without the thread's provider, no list says `/ship` is a command, so it is text.
    assert.deepStrictEqual(yield* send("/ship it"), blocked);
    assert.deepStrictEqual(projects, [null, null]);
  }).pipe(Effect.provide(PluginHooks.layer)),
);

it.effect("drops what a plugin answers after it is turned off", () =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.PluginHooks;
    const activation = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
    activation.started.value = true;
    const facade = makeFacadeContext({
      pluginId: PluginId.make("late"),
      activation,
      context: yield* Effect.context<never>(),
    });
    let runtimeRequestHook: RuntimeRequestHook | undefined;
    const turns = makeTurnsApi(
      facade,
      {
        hooks,
        orchestrator,
        eventStore,
        storage: unusedStorage,
        runtimeRequests: {
          add: (hook) => {
            runtimeRequestHook = hook;
            return () => undefined;
          },
        },
      },
      { runEvents: unusedRunEvents, pluginName: "Late" },
    );
    // Every handler answers only after the plugin has been turned off.
    const turnedOff = Promise.withResolvers<void>();
    let started = 0;
    const allStarted = Promise.withResolvers<void>();
    const later = <A>(answer: A) => {
      started += 1;
      if (started === 4) allStarted.resolve();
      return turnedOff.promise.then(() => answer);
    };
    turns.onRuntimeRequest(() => later({ decision: "accept" as const }));
    turns.beforeDispatch(() => later({ text: "Changed after the plugin stopped." }));
    makeSlashCommandsApi(facade, { hooks }, "Late").register({ name: "late" }, () =>
      later({ text: "Sent after the plugin stopped." }),
    );
    makeTextGenerationApi(facade, { hooks }).register("threadTitle", () =>
      later({ title: "Titled after the plugin stopped." }),
    );
    const message = (text: string) => ({
      threadId: ThreadId.make("thread:late"),
      messageId: "message:late",
      text,
      createdBy: "user" as const,
      creationSource: "web" as const,
      attachments: [],
    });
    const [generate] = yield* hooks.textGenerators("threadTitle");
    const answering = yield* Effect.promise(() =>
      runtimeRequestHook!.answer({} as PluginRuntimeRequest, new AbortController().signal),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const sending = yield* hooks
      .beforeDispatch(message("Ship it"), notAccepted, inProject)
      .pipe(Effect.forkChild({ startImmediately: true }));
    const commanding = yield* hooks
      .beforeDispatch(message("/late now"), notAccepted, inProject)
      .pipe(Effect.exit, Effect.forkChild({ startImmediately: true }));
    const titling = yield* generate!({ message: "Ship it" }).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.promise(() => allStarted.promise);
    activation.controller.abort();
    turnedOff.resolve();

    assert.isUndefined(yield* Fiber.join(answering));
    assert.strictEqual(yield* Fiber.join(sending), "Ship it");
    assert.deepStrictEqual(
      yield* Fiber.join(commanding),
      Exit.fail(
        new PluginHooks.PluginMessageBlockedError({
          pluginName: "Late",
          reason: "/late stopped because the plugin was turned off.",
        }),
      ),
    );
    assert.isUndefined(yield* Fiber.join(titling));
  }).pipe(Effect.provide(PluginHooks.layer)),
);
