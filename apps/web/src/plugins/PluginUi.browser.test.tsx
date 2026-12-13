import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const { readsThread } = vi.hoisted(() => ({ readsThread: vi.fn() }));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: ((ref: unknown) => {
    readsThread(ref);
    return null;
  }) as never,
}));

import { render } from "../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import {
  pluginContributionKey,
  pluginWebFailureAtom,
  registerPluginReplacement,
  registerPluginSlot,
} from "./pluginRegistry";
import { PluginMessageActions, PluginReplaceable, PluginSlot, PluginUiProvider } from "./PluginUi";

const environmentId = EnvironmentId.make("environment:plugin-ui");
const owner = { environmentId, pluginId: "restyle", pluginName: "Restyle" };
const disposable = (dispose: () => void) => ({ [Symbol.dispose]: dispose });

const message = (pieces: () => void) => (
  <AppAtomRegistryProvider>
    <PluginUiProvider>
      <PluginReplaceable
        part="message.user"
        pieces={(original) => {
          pieces();
          return { original, text: "hello", messageId: "m-1", threadId: "t-1" };
        }}
      >
        <p>Ciel message</p>
      </PluginReplaceable>
      <PluginSlot
        name="message.actions"
        environmentId={environmentId}
        ctx={{
          threadId: "t-1",
          projectId: null,
          messageId: "m-1",
          role: "user",
          text: "hello",
        }}
      />
    </PluginUiProvider>
  </AppAtomRegistryProvider>
);

describe("plugin UI in Ciel's rows", () => {
  it("draws Ciel's own part and builds no pieces while no plugin replaces it", async () => {
    const pieces = vi.fn();
    await using _screen = await render(message(pieces));

    await expect.element(page.getByText("Ciel message")).toBeVisible();
    expect(pieces).not.toHaveBeenCalled();
  });

  it("draws Ciel's own part where the replacement throws, and says so on the plugin's row", async () => {
    using _replacement = disposable(
      registerPluginReplacement(
        "message.user",
        () => {
          throw new Error("boom");
        },
        owner,
      ),
    );
    await using _screen = await render(message(() => undefined));

    await expect.element(page.getByText("Ciel message")).toBeVisible();
    expect(
      appAtomRegistry.get(pluginWebFailureAtom(pluginContributionKey(environmentId, "restyle"))),
    ).toContain("Its version of message.user stopped with an error: boom");
  });

  it("draws what plugins added to a slot with the slot's props", async () => {
    using _added = disposable(
      registerPluginSlot("message.actions", {
        key: "restyle:quote",
        component: (props) => <button type="button">Quote {props.messageId}</button>,
        owner,
        what: "Its button Quote",
      }),
    );
    await using _screen = await render(message(() => undefined));

    await expect.element(page.getByRole("button", { name: "Quote m-1" })).toBeVisible();
  });

  it("reads a message's thread only once a plugin adds a message action", async () => {
    readsThread.mockClear();
    const actions = (
      <AppAtomRegistryProvider>
        <PluginUiProvider>
          <PluginMessageActions
            threadRef={{ environmentId, threadId: ThreadId.make("t-1") }}
            messageId="m-1"
            role="assistant"
            text="hello"
          />
        </PluginUiProvider>
      </AppAtomRegistryProvider>
    );
    await using screen = await render(actions);
    expect(readsThread).not.toHaveBeenCalled();

    using _added = disposable(
      registerPluginSlot("message.actions", {
        key: "restyle:quote",
        component: (props) => <button type="button">Quote {props.role}</button>,
        owner,
        what: "Its button Quote",
      }),
    );
    await expect.element(screen.getByRole("button", { name: "Quote assistant" })).toBeVisible();
    expect(readsThread).toHaveBeenCalled();
  });
});
