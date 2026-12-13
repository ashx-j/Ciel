// @effect-diagnostics nodeBuiltinImport:off - Frames name files as Node writes them, native paths and file URLs.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";
import { PluginId } from "@t3tools/contracts";

import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";

import { pluginCodeScope } from "./api/facade.ts";
import { makePluginActivation, type PluginPublication } from "./PluginApi.ts";
import { makePluginFailureGuard } from "./pluginFailureGuard.ts";

const leaky = PluginId.make("leaky");
// Native paths, as PluginHost watches a plugin's folder and Node names its files in frames.
const leakyRoot = `${NodePath.resolve("/plugins/leaky")}${NodePath.sep}`;
const leakyFile = (name: string) => `${leakyRoot}${name}`;

/** Takes the runner's crash listeners off, which would report the fake crashes below as real. */
const withoutRunnerListeners = () => {
  const exceptions = process.listeners("uncaughtException");
  const rejections = process.listeners("unhandledRejection");
  process.removeAllListeners("uncaughtException");
  process.removeAllListeners("unhandledRejection");
  return {
    [Symbol.dispose]: () => {
      process.removeAllListeners("uncaughtException");
      process.removeAllListeners("unhandledRejection");
      for (const listener of exceptions) process.on("uncaughtException", listener);
      for (const listener of rejections) process.on("unhandledRejection", listener);
    },
  };
};

/** A guard watching the `leaky` plugin, with what it recorded. */
const watchLeaky = () => {
  const rejected: Array<string> = [];
  const crashed: Array<string> = [];
  const guard = makePluginFailureGuard({
    onRejection: (pluginId) => rejected.push(pluginId),
    onCrash: (pluginId) => crashed.push(pluginId),
  });
  guard.watch(leakyRoot, leaky);
  return { rejected, crashed, uninstall: guard.uninstall, [Symbol.dispose]: guard.uninstall };
};

const pluginError = (message: string) => {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at ${leakyFile("server.cjs")}:1:1`;
  return error;
};

// As Node reports a rejection nobody handled.
const reject = (reason: Error) => process.emit("unhandledRejection", reason, Promise.resolve());
const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

it("records a plugin's uncaught exception and leaves the exit to Node", () => {
  using _runner = withoutRunnerListeners();
  using guard = watchLeaky();

  // Node tells the monitor before the listeners, or its own exit when there are none.
  process.emit("uncaughtExceptionMonitor", pluginError("thrown in a timer"));
  process.emit("uncaughtExceptionMonitor", new Error("T3 crashed"));

  assert.deepStrictEqual(guard.crashed, ["leaky"]);
  // It adds no listener, so Node, or a guard that exits only while it listens alone, still exits.
  assert.strictEqual(process.listenerCount("uncaughtException"), 0);
  guard.uninstall();
  assert.strictEqual(process.listenerCount("uncaughtExceptionMonitor"), 0);
});

it("hands T3's own rejections to a listener added after it, and only those", async () => {
  using _runner = withoutRunnerListeners();
  using guard = watchLeaky();
  const seen: Array<string> = [];
  // Such as a provider SDK's guard, when its layer builds after a plugin started.
  const late = (reason: unknown) => seen.push(messageOf(reason));
  process.on("unhandledRejection", late);
  await Promise.resolve();

  reject(pluginError("rejected in a timer"));
  reject(new Error("T3 rejected"));

  assert.deepStrictEqual(guard.rejected, ["leaky"]);
  assert.deepStrictEqual(seen, ["T3 rejected"]);
  // It listens alone, so a guard that acts only then still does.
  assert.strictEqual(process.listenerCount("unhandledRejection"), 1);
  guard.uninstall();
  assert.deepStrictEqual(process.listeners("unhandledRejection"), [late]);
});

it("calls a listener added with once for one rejection", () => {
  using _runner = withoutRunnerListeners();
  const seen: Array<string> = [];
  process.once("unhandledRejection", (reason) => seen.push(messageOf(reason)));
  using _guard = watchLeaky();

  reject(new Error("first"));
  // With nothing else listening, the second stops the server as Node would.
  assert.throws(() => reject(new Error("second")), "second");
  assert.deepStrictEqual(seen, ["first"]);
});

it("stops calling a listener its owner removes", () => {
  using _runner = withoutRunnerListeners();
  const seen: Array<string> = [];
  const listener = (reason: unknown) => seen.push(messageOf(reason));
  process.on("unhandledRejection", listener);
  using _guard = watchLeaky();

  process.off("unhandledRejection", listener);

  assert.throws(() => reject(new Error("T3 rejected")), "T3 rejected");
  assert.deepStrictEqual(seen, []);
});

it("stops calling a plugin's own listener once the plugin removes it on disable", async () => {
  using _runner = withoutRunnerListeners();
  using _guard = watchLeaky();
  const seen: Array<string> = [];
  const listener = (reason: unknown) => seen.push(messageOf(reason));
  // As the plugin's `activate`, then its `onDeactivate`.
  pluginCodeScope.run({ pluginId: leaky }, () => process.on("unhandledRejection", listener));
  await Promise.resolve();
  process.off("unhandledRejection", listener);

  assert.throws(() => reject(new Error("T3 rejected")), "T3 rejected");
  assert.deepStrictEqual(seen, []);
});

it("leaves T3's own rejection whose message names a plugin file to T3", () => {
  using _runner = withoutRunnerListeners();
  using guard = watchLeaky();
  // Node's file errors name the path in the message, which is the stack's first line.
  const error = new Error("ENOENT: no such file, open '/plugins/leaky/ciel-plugin.json'");
  error.stack = `Error: ${error.message}\n    at readManifest (/server/src/pluginDiscovery.ts:1:1)`;

  assert.throws(() => reject(error), "ENOENT");
  assert.deepStrictEqual(guard.rejected, []);
});

it("leaves T3's own rejection whose frames name a plugin file only as text to T3", () => {
  using _runner = withoutRunnerListeners();
  using guard = watchLeaky();
  const error = new Error("T3 failed");
  // A function name can carry a path, and a frame's own file is T3's.
  error.stack = `Error: T3 failed\n    at load [${leakyFile("server.cjs")}] (${NodePath.resolve("/server/src/PluginHost.ts")}:1:1)`;
  assert.throws(() => reject(error), "T3 failed");

  // A frame in the plugin's file, also as Node writes an ES module's.
  const fromPlugin = new Error("plugin failed");
  fromPlugin.stack = `Error: plugin failed\n    at async run (${NodeURL.pathToFileURL(leakyFile("web tools.js")).href}:2:3)`;
  reject(fromPlugin);
  assert.deepStrictEqual(guard.rejected, ["leaky"]);
});

it.effect("drops a rejection from an activation that has ended, and keeps it from T3", () =>
  Effect.gen(function* () {
    using _runner = withoutRunnerListeners();
    using guard = watchLeaky();
    const ended = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
    const running = makePluginActivation(yield* PubSub.sliding<PluginPublication>(1));
    ended.ended.abort();

    // With no other listener, a rejection that was not the plugin's would throw here.
    pluginCodeScope.run({ pluginId: leaky, activation: ended }, () =>
      reject(new Error("from the old activation")),
    );
    pluginCodeScope.run({ pluginId: leaky, activation: running }, () =>
      reject(new Error("from the running one")),
    );

    assert.deepStrictEqual(guard.rejected, ["leaky"]);
  }),
);
