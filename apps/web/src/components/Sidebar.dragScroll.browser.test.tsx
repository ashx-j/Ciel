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
  dispatchedCommands,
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

it("keeps a short list in place while dragging a thread and moving a whole group", async () => {
  await page.viewport(1400, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const [first, second] = [threadWithHistory("first", 1), threadWithHistory("second", 1)];
  const group = { id: "feature", name: "Feature" };
  const sibling = threadWithHistory("third", 1);
  using _environment = installFakeEnvironment(
    [
      { ...first, group: { id: "other", name: "Other" } },
      { ...second, group },
      { ...sibling, group },
    ],
    { acceptCommands: true },
  );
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
  const heading = page.getByText(group.name, { exact: true }).element().closest("li")!;
  const shelf = page.getByTestId("sidebar-settled-header").element().closest("li")!;
  const bounds = row.getBoundingClientRect();
  const pointer = (type: string, y: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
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
  await act(() =>
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true })),
  );
  await expect.poll(() => row.style.transform).toBe("");
  const top = heading.getBoundingClientRect().top;
  const target = page.getByText("Other", { exact: true }).element().getBoundingClientRect();
  const layoutTop = shelf.offsetTop;
  const list = shelf.parentElement!;
  await act(() => {
    heading.dispatchEvent(pointer("pointerdown", top + 10));
    document.dispatchEvent(pointer("pointermove", top + 30));
  });
  await expect.poll(() => heading.style.transform).not.toBe("");
  await act(() => document.dispatchEvent(pointer("pointermove", target.y)));
  await vi.waitFor(() => {
    expect(row.getBoundingClientRect().top).toBeCloseTo(
      heading.getBoundingClientRect().bottom + 1,
      0,
    );
    expect(shelf.getBoundingClientRect().top - list.getBoundingClientRect().top).toBeCloseTo(
      layoutTop,
      0,
    );
  });
  expect(viewport.scrollHeight).toBe(viewport.clientHeight);
  await act(() => document.dispatchEvent(pointer("pointerup", target.y)));
  await vi.waitFor(() => {
    expect(
      dispatchedCommands()
        .filter((c) => c.type === "thread.active.reorder")
        .map((c) => c.threadId),
    ).toEqual([second.id, sibling.id]);
  });
});
