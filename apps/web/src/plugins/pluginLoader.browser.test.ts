import { EnvironmentId, PluginId, type PluginState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import helloWebSource from "../../../../packages/plugin-sdk/fixtures/hello-web/web.js?raw";

const { files, aborted, reportWebFailure } = vi.hoisted(() => ({
  // What each plugin's web.js request answers: bundle text, an HTTP status, or "hang".
  files: new Map<string, string | number>(),
  aborted: [] as string[],
  reportWebFailure: vi.fn(),
}));

vi.mock(import("../state/plugins"), () => ({
  pluginEnvironment: {
    pluginFile: {
      label: "plugin-file",
      run: (_registry: unknown, input: { readonly input: { readonly pluginId: string } }) => {
        const answer = files.get(input.input.pluginId) ?? 404;
        if (answer === "hang") {
          return Effect.promise(
            (signal) =>
              new Promise<never>(() =>
                signal.addEventListener("abort", () => aborted.push(input.input.pluginId)),
              ),
          );
        }
        return typeof answer === "number"
          ? Effect.fail({ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: answer })
          : Effect.succeed({ bytes: new TextEncoder().encode(answer), contentType: "" });
      },
    },
    reportPluginWebFailure: {
      label: "plugin-web-failure",
      run: (_registry: unknown, input: unknown) => Effect.sync(() => reportWebFailure(input)),
    },
  } as never,
}));

import { appAtomRegistry } from "../rpc/atomRegistry";
import { createPluginLoader } from "./pluginLoader";
import {
  pluginCommandsAtom,
  pluginContributionKey,
  pluginRightPanelAtom,
  pluginRightPanelKey,
  pluginUiAtom,
  pluginWebFailureAtom,
  setPluginWebFailure,
} from "./pluginRegistry";

const webPlugin = (id: string, revision?: number): PluginState => ({
  id: PluginId.make(id),
  name: id,
  version: "0.1.0",
  permissions: [],
  source: "dev",
  enabled: true,
  status: "active",
  hasServer: false,
  hasWeb: true,
  ...(revision === undefined ? {} : { revision }),
});

const failureOf = (environmentId: EnvironmentId, pluginId: string) =>
  appAtomRegistry.get(pluginWebFailureAtom(pluginContributionKey(environmentId, pluginId)));

describe("createPluginLoader", () => {
  it("loads a web plugin's contributions and undoes them when it leaves the list", async () => {
    files.set("hello-web", helloWebSource);
    const environmentId = EnvironmentId.make("environment:plugin-loader");
    const loader = createPluginLoader(environmentId, vi.fn());
    using _loader = { [Symbol.dispose]: loader.stop };
    const helloPanel = pluginRightPanelAtom(
      pluginRightPanelKey(environmentId, "hello-web", "hello"),
    );

    await Promise.all(loader.reconcile([webPlugin("hello-web")]));
    expect(appAtomRegistry.get(helloPanel)?.title).toBe("Hello panel");
    expect(appAtomRegistry.get(pluginCommandsAtom(environmentId))[0]?.command).toBe(
      "plugin.hello-web.open-settings",
    );
    expect(appAtomRegistry.get(pluginUiAtom).slots["thread.header"]).toHaveLength(1);
    expect(document.querySelectorAll('style[data-plugin="hello-web"]')).toHaveLength(1);
    // As `PluginRenderBoundary` records a part that threw while drawing.
    setPluginWebFailure(environmentId, "hello-web", "Its panel stopped with an error: boom");

    loader.reconcile([]);
    expect(failureOf(environmentId, "hello-web")).toBeUndefined();
    expect(appAtomRegistry.get(helloPanel)).toBeUndefined();
    expect(appAtomRegistry.get(pluginUiAtom).slots["thread.header"]).toEqual([]);
    expect(document.querySelectorAll('style[data-plugin="hello-web"]')).toHaveLength(0);
  });

  it("aborts a download when the plugin leaves, and a hung one when the loader stops", async () => {
    files.set("hung-a", "hang");
    files.set("hung-b", "hang");
    const environmentId = EnvironmentId.make("environment:plugin-loader-abort");
    const loader = createPluginLoader(environmentId, vi.fn());

    const loads = loader.reconcile([webPlugin("hung-a"), webPlugin("hung-b")]);
    loader.reconcile([webPlugin("hung-b")]);
    await vi.waitFor(() => expect(aborted).toEqual(["hung-a"]));
    loader.stop();
    await Promise.all(loads);
    expect(aborted).toEqual(["hung-a", "hung-b"]);
    expect(failureOf(environmentId, "hung-a")).toBeUndefined();
    expect(failureOf(environmentId, "hung-b")).toBeUndefined();
  });

  it("refuses a plugin drawing shell code blocks, so they keep their Run button", async () => {
    files.set(
      "shell-blocks",
      'export default { activate(api) { api.markdown.registerCodeBlock({ language: "bash", component: () => null }); } };',
    );
    const environmentId = EnvironmentId.make("environment:plugin-loader-shell");
    const loader = createPluginLoader(environmentId, vi.fn());
    using _loader = { [Symbol.dispose]: loader.stop };

    await Promise.all(loader.reconcile([webPlugin("shell-blocks")]));
    expect(failureOf(environmentId, "shell-blocks")).toContain(
      '"bash" is not a language plugins can draw.',
    );
    expect(appAtomRegistry.get(pluginUiAtom).codeBlocks.size).toBe(0);
  });

  it("records a failure until the plugin is removed or the loader stops", async () => {
    files.set("broken-web", 500);
    files.set("no-activate-web", "export default {};");
    const environmentId = EnvironmentId.make("environment:plugin-loader-failures");
    const loader = createPluginLoader(environmentId, vi.fn());

    await Promise.all(
      loader.reconcile([webPlugin("broken-web", 3), webPlugin("no-activate-web", 4)]),
    );
    expect(failureOf(environmentId, "broken-web")).toBe("The request for /web.js failed with 500.");
    // Only the plugin's own failures reach agents; a failed download is this client's network.
    expect(reportWebFailure).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        pluginId: "no-activate-web",
        revision: 4,
        message: "The web bundle does not export a plugin with an activate function.",
      },
    });

    loader.reconcile([webPlugin("no-activate-web", 4)]);
    expect(failureOf(environmentId, "broken-web")).toBeUndefined();
    expect(failureOf(environmentId, "no-activate-web")).toBeDefined();
    loader.stop();
    expect(failureOf(environmentId, "no-activate-web")).toBeUndefined();
  });
});
