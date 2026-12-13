import { CIEL_PRODUCT_NAME } from "@t3tools/shared/cielIdentity";

import { cn } from "~/lib/utils";
import { T3AppIcon } from "./T3AppIcon";

/** Ciel's logo at 16 px followed by the name in the surrounding text style. */
export function T3Wordmark(props: { readonly className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", props.className)}>
      <T3AppIcon size={16} className="shrink-0" />
      <span className="truncate">{CIEL_PRODUCT_NAME}</span>
    </span>
  );
}
