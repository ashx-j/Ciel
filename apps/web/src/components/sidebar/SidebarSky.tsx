import { CIEL_PRODUCT_NAME } from "@t3tools/shared/cielIdentity";

import skyUrl from "../../../../../assets/logo/sidebar-sky.jpg";
import { ChatBackdropImage } from "~/chatBackground/ChatBackdrop";
import { cn } from "~/lib/utils";

import { CielSunIcon } from "../CielSunIcon";

// Mask stops that start fully opaque at `from`% and ease in and out to clear, so the fade shows no
// line where it starts or ends.
function fadeStops(from: number): string {
  return Array.from({ length: 9 }, (_, step) => {
    const t = step / 8;
    const alpha = 1 - t * t * (3 - 2 * t);
    return `rgb(0 0 0 / ${alpha.toFixed(3)}) ${from + t * (100 - from)}%`;
  }).join(", ");
}

const SKY_MASK = `linear-gradient(to bottom, ${fadeStops(35)})`;

/** The sunset sky behind the sidebar header. It fades out downward. */
export function SidebarSky() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 z-0 h-24 select-none bg-cover bg-left"
      style={{ backgroundImage: `url("${skyUrl}")`, maskImage: SKY_MASK }}
    />
  );
}

/**
 * The chat background behind the sidebar header, lined up with the backdrop behind the window and
 * dimmed by the same veil as the chat, so the top of the sidebar looks see-through. It fades out
 * downward like the sky. The narrow-window sheet pads its content by the safe-area insets, so the
 * image moves back by them there.
 */
export function SidebarBackgroundCorner() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 z-0 h-24 select-none overflow-hidden"
      style={{ maskImage: SKY_MASK }}
    >
      <div className="absolute top-0 left-0 h-dvh w-screen in-data-[mobile=true]:-top-[env(safe-area-inset-top)] in-data-[mobile=true]:-left-[env(safe-area-inset-left)]">
        <ChatBackdropImage />
      </div>
      <div className="absolute inset-0" data-chat-backdrop-surface="veil" />
    </div>
  );
}

/** The pixel sun in the surrounding text color, followed by the name in the same style. */
export function CielSunWordmark(props: { readonly className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", props.className)}>
      <CielSunIcon size={19} className="bg-current" />
      <span className="truncate">{CIEL_PRODUCT_NAME}</span>
    </span>
  );
}
