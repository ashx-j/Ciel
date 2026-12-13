import { EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { createPluginHostEnvironmentIdAtom } from "./pluginHost";

const local = EnvironmentId.make("environment:local");
const remote = EnvironmentId.make("environment:remote");

const serving = (plugins: boolean) =>
  ({ environment: { capabilities: { plugins } } }) as unknown as ServerConfig;

// web.js runs with the whole page, its storage and the desktop bridge, so only the app's own
// machine may supply it, whatever a remote environment advertises.
it("runs web plugins only from the app's own machine", () => {
  const registry = AtomRegistry.make();
  const localEnvironmentIdAtom = Atom.make<EnvironmentId | null>(null);
  const configs = new Map([
    [local, Atom.make<ServerConfig | null>(serving(false))],
    [remote, Atom.make<ServerConfig | null>(serving(true))],
  ]);
  const host = createPluginHostEnvironmentIdAtom({
    localEnvironmentIdAtom,
    configAtom: (environmentId) => configs.get(environmentId)!,
  });

  expect(registry.get(host)).toBeNull();
  registry.set(localEnvironmentIdAtom, local);
  expect(registry.get(host)).toBeNull();
  registry.set(configs.get(local)!, serving(true));
  expect(registry.get(host)).toBe(local);
});
