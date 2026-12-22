import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopSshHostKeyPromptRequest,
  DesktopSshPasswordPromptRequest,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import type * as Electron from "electron";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  SSH_HOST_KEY_PROMPT_CHANNEL,
  SSH_HOST_KEY_PROMPT_SETTLED_CHANNEL,
  SSH_PASSWORD_PROMPT_CHANNEL,
  SSH_PASSWORD_PROMPT_SETTLED_CHANNEL,
} from "../ipc/channels.ts";
import * as DesktopSshPasswordPrompts from "./DesktopSshPasswordPrompts.ts";

interface SentMessage {
  readonly channel: string;
  readonly args: readonly unknown[];
}

function makeTestWindow(
  options: {
    readonly isDestroyedError?: unknown;
    readonly isMinimizedError?: unknown;
    readonly sendError?: unknown;
  } = {},
) {
  const listeners = new Map<string, Set<() => void>>();
  const sentMessages: SentMessage[] = [];
  let destroyed = false;
  let minimized = true;
  let restored = false;
  let focused = false;

  const window = {
    isDestroyed: () => {
      if (options.isDestroyedError !== undefined) {
        throw options.isDestroyedError;
      }
      return destroyed;
    },
    isMinimized: () => {
      if (options.isMinimizedError !== undefined) {
        throw options.isMinimizedError;
      }
      return minimized;
    },
    restore: () => {
      restored = true;
      minimized = false;
    },
    focus: () => {
      focused = true;
    },
    once: (eventName: string, listener: () => void) => {
      const eventListeners = listeners.get(eventName) ?? new Set<() => void>();
      eventListeners.add(listener);
      listeners.set(eventName, eventListeners);
    },
    removeListener: (eventName: string, listener: () => void) => {
      listeners.get(eventName)?.delete(listener);
    },
    webContents: {
      send: (channel: string, ...args: readonly unknown[]) => {
        const message = { channel, args };
        sentMessages.push(message);
        if (options.sendError !== undefined) {
          throw options.sendError;
        }
      },
    },
  };

  return {
    window,
    sentMessages,
    isRestored: () => restored,
    isFocused: () => focused,
    closedListenerCount: () => listeners.get("closed")?.size ?? 0,
    close: () => {
      destroyed = true;
      const closedListeners = [...(listeners.get("closed") ?? [])];
      listeners.delete("closed");
      for (const listener of closedListeners) {
        listener();
      }
    },
  };
}

function layerElectronWindow(window: ReturnType<typeof makeTestWindow>["window"]) {
  return Layer.succeed(
    ElectronWindow.ElectronWindow,
    ElectronWindow.ElectronWindow.of({
      create: () => Effect.die("unexpected BrowserWindow creation"),
      main: Effect.succeedSome(window as Electron.BrowserWindow),
      currentMainOrFirst: Effect.succeedSome(window as Electron.BrowserWindow),
      focusedMainOrFirst: Effect.succeedSome(window as Electron.BrowserWindow),
      setMain: () => Effect.void,
      clearMain: () => Effect.void,
      prepareReveal: () => Effect.succeed(false),
      reveal: () => Effect.void,
      sendAll: () => Effect.void,
      destroyAll: Effect.void,
      syncAllAppearance: () => Effect.void,
    }),
  );
}

function layer(window: ReturnType<typeof makeTestWindow>["window"]) {
  return DesktopSshPasswordPrompts.layer({ passwordPromptTimeoutMs: 1_000 }).pipe(
    Layer.provide(layerElectronWindow(window)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(TestClock.layer()),
  );
}

describe("DesktopSshPasswordPrompts", () => {
  it.effect("sends renderer prompts and resolves them by request id", () => {
    const testWindow = makeTestWindow();

    return Effect.gen(function* () {
      const prompts = yield* DesktopSshPasswordPrompts.DesktopSshPasswordPrompts;
      const fiber = yield* prompts
        .request({
          destination: "devbox",
          username: "julius",
          prompt: "Enter the SSH password.",
          attempt: 1,
          canInstallAppKey: true,
          installAppKeyDefault: true,
        })
        .pipe(Effect.forkScoped);

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.equal(testWindow.sentMessages.length, 1);
      const sent = testWindow.sentMessages[0];
      assert.ok(sent);
      assert.equal(sent.channel, SSH_PASSWORD_PROMPT_CHANNEL);
      const request = sent.args[0] as DesktopSshPasswordPromptRequest;
      assert.equal(request.destination, "devbox");
      assert.equal(request.canInstallAppKey, true);
      assert.equal(testWindow.isRestored(), true);
      assert.equal(testWindow.isFocused(), true);

      yield* prompts.resolve({
        requestId: request.requestId,
        password: "secret",
        installAppKey: true,
      });
      assert.deepEqual(yield* Fiber.join(fiber), { secret: "secret", installAppKey: true });
    }).pipe(Effect.provide(layer(testWindow.window)));
  });

  it.effect.each(["answered", "cancelled", "timed out", "interrupted"] as const)(
    "tells the window a prompt ended when it is %s",
    (outcome) => {
      const testWindow = makeTestWindow();

      return Effect.gen(function* () {
        const prompts = yield* DesktopSshPasswordPrompts.DesktopSshPasswordPrompts;
        const fiber = yield* prompts
          .request({
            destination: "devbox",
            username: "julius",
            prompt: "Enter the SSH password.",
            attempt: 1,
            canInstallAppKey: true,
            installAppKeyDefault: true,
          })
          .pipe(Effect.exit, Effect.forkScoped);

        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const request = testWindow.sentMessages[0]?.args[0] as { readonly requestId: string };
        assert.ok(request);
        switch (outcome) {
          case "answered":
            yield* prompts.resolve({ requestId: request.requestId, password: "secret" });
            break;
          case "cancelled":
            yield* prompts.resolve({ requestId: request.requestId, password: null });
            break;
          case "timed out":
            yield* TestClock.adjust("1 second");
            break;
          case "interrupted":
            yield* Fiber.interrupt(fiber);
            break;
        }
        yield* Fiber.await(fiber);

        assert.deepEqual(
          testWindow.sentMessages
            .filter((message) => message.channel === SSH_PASSWORD_PROMPT_SETTLED_CHANNEL)
            .map((message) => message.args),
          [[request.requestId]],
        );
      }).pipe(Effect.provide(layer(testWindow.window)));
    },
  );

  it.effect("keeps a submitted password when a later presentation step fails", () => {
    const testWindow = makeTestWindow({
      isMinimizedError: new Error("failed to read minimized state"),
    });

    return Effect.gen(function* () {
      const prompts = yield* DesktopSshPasswordPrompts.DesktopSshPasswordPrompts;
      const requestFiber = yield* prompts
        .request({
          destination: "devbox",
          username: "julius",
          prompt: "Enter the SSH password.",
          attempt: 1,
          canInstallAppKey: true,
          installAppKeyDefault: true,
        })
        .pipe(Effect.forkScoped);

      yield* Effect.yieldNow;
      const sent = testWindow.sentMessages[0];
      assert.ok(sent);
      const request = sent.args[0] as { readonly requestId: string };
      yield* prompts.resolve({ requestId: request.requestId, password: "secret" });
      const answer = yield* Fiber.join(requestFiber);

      assert.deepEqual(answer, { secret: "secret", installAppKey: false });
      assert.equal(testWindow.isFocused(), false);
      assert.equal(testWindow.closedListenerCount(), 0);
    }).pipe(Effect.provide(layer(testWindow.window)));
  });

  it.effect.each([true, false])("asks the window to trust a host key (trusted: %s)", (trusted) => {
    const testWindow = makeTestWindow();

    return Effect.gen(function* () {
      const prompts = yield* DesktopSshPasswordPrompts.DesktopSshPasswordPrompts;
      const fiber = yield* prompts
        .requestHostKeyTrust({
          destination: "devbox",
          username: "julius",
          host: "jump",
          keyType: "ED25519",
          fingerprint: "SHA256:q5jt2x/7JcoB4411FSXeAa+moM0LfO6tyA236vA221o",
        })
        .pipe(Effect.exit, Effect.forkScoped);

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      const sent = testWindow.sentMessages[0];
      assert.ok(sent);
      assert.equal(sent.channel, SSH_HOST_KEY_PROMPT_CHANNEL);
      const request = sent.args[0] as DesktopSshHostKeyPromptRequest;
      assert.deepEqual(
        { ...request, requestId: "", expiresAt: "" },
        {
          requestId: "",
          destination: "devbox",
          username: "julius",
          host: "jump",
          keyType: "ED25519",
          fingerprint: "SHA256:q5jt2x/7JcoB4411FSXeAa+moM0LfO6tyA236vA221o",
          expiresAt: "",
        },
      );

      yield* prompts.resolveHostKey({ requestId: request.requestId, trusted });
      const exit = yield* Fiber.join(fiber);
      // A declined key ends the connect the way a cancelled password prompt does.
      assert.isTrue(
        trusted
          ? Exit.isSuccess(exit)
          : Exit.isFailure(exit) &&
              Option.exists(
                Cause.findErrorOption(exit.cause),
                DesktopSshPasswordPrompts.isDesktopSshPasswordPromptCancellation,
              ),
      );
      assert.deepEqual(
        testWindow.sentMessages
          .filter((message) => message.channel === SSH_HOST_KEY_PROMPT_SETTLED_CHANNEL)
          .map((message) => message.args),
        [[request.requestId]],
      );
    }).pipe(Effect.provide(layer(testWindow.window)));
  });
});
