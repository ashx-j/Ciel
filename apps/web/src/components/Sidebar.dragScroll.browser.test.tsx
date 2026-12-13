import appCss from "../index.css?inline";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("adds no scroll range while dragging a thread in a list with room to spare", async () => {
  await page.viewport(1400, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const [first, second] = [threadWithHistory("first", 1), threadWithHistory("second", 1)];
  using _environment = installFakeEnvironment([first, second]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const title = page.getByText(second.title, { exact: true });
  await expect.element(title).toBeVisible();
  const row = title.element().closest<HTMLElement>("[data-thread-item]")!;
  const viewport = row.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  expect(viewport.scrollHeight).toBe(viewport.clientHeight);
  const bounds = row.getBoundingClientRect();
  const pointer = (type: string, y: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: bounds.x + 10,
      clientY: y,
    });
  using _cancel = {
    [Symbol.dispose]: () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true })),
  };
  await act(() => {
    row.dispatchEvent(pointer("pointerdown", bounds.y + 10));
    document.dispatchEvent(pointer("pointermove", bounds.y + 40));
  });
  await expect.poll(() => row.style.transform).not.toBe("");
  expect(viewport.scrollHeight).toBe(viewport.clientHeight);
});
