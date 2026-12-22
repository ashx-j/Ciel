import { useSyncExternalStore } from "react";

import { useClientSettings, useEnvironmentIdentificationMode } from "../hooks/useSettings";
import { useRenderedAppearance } from "../hooks/useTheme";
import {
  backgroundImageCss,
  backgroundPositionCss,
  getChatBackgroundImages,
  shownChatBackground,
  shownSidebarCorner,
  subscribeChatBackgroundImages,
  type ChatBackgroundImages,
} from "./chatBackgroundImages";

/** Each mode's own image. */
export function useChatBackgroundImages(): ChatBackgroundImages {
  return useSyncExternalStore(subscribeChatBackgroundImages, getChatBackgroundImages);
}

function useShownChatBackground() {
  return shownChatBackground(useChatBackgroundImages(), useRenderedAppearance());
}

/** Whether the sidebar shows the chat background, which replaces its own sky artwork. */
export function useChatBackdropBehindSidebar(): boolean {
  const behindSidebar = useClientSettings((settings) => settings.chatBackgroundBehindSidebar);
  return useShownChatBackground() !== null && behindSidebar;
}

export function useSidebarCorner() {
  return shownSidebarCorner({
    mode: useEnvironmentIdentificationMode(),
    backgroundShown: useShownChatBackground() !== null,
    behindSidebar: useClientSettings((settings) => settings.chatBackgroundBehindSidebar),
  });
}

/**
 * Attributes for the sidebar wrapper while the chat background shows. `index.css` makes the chat's
 * surfaces and the sidebar translucent under them.
 */
export function useChatBackdropAttributes() {
  const image = useShownChatBackground();
  const behindSidebar = useClientSettings((settings) => settings.chatBackgroundBehindSidebar);
  const centerBlur = useClientSettings(
    (settings) => settings.chatBackgroundCenterBlur && settings.chatBackgroundBlurPx > 0,
  );
  if (image === null) return {};
  return {
    "data-chat-backdrop": behindSidebar ? "sidebar" : "chat",
    "data-center-blur": centerBlur ? "" : undefined,
  };
}

/** The chat background image, fixed behind the whole app shell. */
export function ChatBackdrop() {
  const image = useShownChatBackground();
  if (image === null) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <ChatBackdropImage />
    </div>
  );
}

/** The chat background image at the Blur setting, covering its parent. */
export function ChatBackdropImage() {
  const image = useShownChatBackground();
  if (image === null) return null;
  return (
    <div
      className="absolute -inset-[calc(var(--chat-backdrop-blur)*2)] bg-cover blur-(--chat-backdrop-blur)"
      style={{
        backgroundImage: backgroundImageCss(image),
        backgroundPosition: backgroundPositionCss(image.position),
      }}
    />
  );
}
