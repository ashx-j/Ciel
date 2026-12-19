import { expect, it } from "vite-plus/test";
import appCss from "~/index.css?inline";

it("dims the Windows resize strip at the right edge like the rest of the chat", () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  document.documentElement.classList.add("electron-windows");
  document.documentElement.style.setProperty("--chat-backdrop-dim", "40%");
  const wrapper = document.createElement("div");
  wrapper.dataset.slot = "sidebar-wrapper";
  wrapper.dataset.chatBackdrop = "chat";
  wrapper.innerHTML = '<main data-chat-backdrop-surface="veil"></main>';
  document.body.append(wrapper);
  using _cleanup = {
    [Symbol.dispose]: () => {
      wrapper.remove();
      style.remove();
      document.documentElement.classList.remove("electron-windows");
      document.documentElement.style.removeProperty("--chat-backdrop-dim");
    },
  };

  const strip = getComputedStyle(wrapper, "::after");
  const veil = getComputedStyle(wrapper.querySelector("main")!);
  expect(strip.width).toBe("6px");
  expect(strip.right).toBe("0px");
  expect(strip.backgroundColor).toBe(veil.backgroundColor);
});
