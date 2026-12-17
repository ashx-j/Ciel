import { expect, it } from "vite-plus/test";

import appCss from "~/index.css?inline";

import { render } from "../../../test/render";
import { SidebarBackgroundCorner } from "./SidebarSky";

it("dims the sidebar corner's image like the chat beside it", async () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  document.documentElement.style.setProperty("--chat-backdrop-dim", "40%");
  using _cleanup = {
    [Symbol.dispose]: () => {
      style.remove();
      document.documentElement.style.removeProperty("--chat-backdrop-dim");
    },
  };

  await using screen = await render(
    <div data-slot="sidebar-wrapper">
      <div data-chat-backdrop="chat" />
      <SidebarBackgroundCorner />
      <main data-chat-backdrop-surface="veil" />
    </div>,
    { router: false },
  );

  const chatVeil = getComputedStyle(screen.container.querySelector("main")!).backgroundColor;
  const cornerVeil = screen.container.querySelector("div[data-chat-backdrop-surface='veil']");
  expect(cornerVeil).not.toBeNull();
  expect(getComputedStyle(cornerVeil!).backgroundColor).toBe(chatVeil);
});
