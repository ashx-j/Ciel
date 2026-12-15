import * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";

import "./pickerHint.css";

const UsedPickers = Schema.Struct({ project: Schema.Boolean, machine: Schema.Boolean });
export const USED_PICKERS_KEY = "ciel:new-thread-pickers-used";
const NO_PICKER_USED = { project: false, machine: false };

/** Whether the user has yet to open one of the new thread heading's pickers on this device. */
export function usePickerHint(picker: keyof typeof NO_PICKER_USED) {
  const [used, setUsed] = useLocalStorage(USED_PICKERS_KEY, NO_PICKER_USED, UsedPickers);
  return {
    visible: !used[picker],
    dismiss: () => {
      if (!used[picker]) setUsed((current) => ({ ...current, [picker]: true }));
    },
  };
}

/**
 * A hand-drawn arrow with a note, pointing down at the picker it is placed over. The parent is
 * the positioned box around that picker. The note sits up and to the left. With `reach` "far"
 * it sits a row higher, so the hints of 2 neighbouring pickers step up like stairs and never
 * cover each other.
 */
export function PickerHint({
  reach,
  children,
}: {
  readonly reach: "near" | "far";
  readonly children: ReactNode;
}) {
  return (
    // The pickers are buttons with names of their own, and the note must stay out of the
    // heading's text.
    <span
      data-picker-hint={reach}
      aria-hidden
      className="pointer-events-none absolute right-1/2 bottom-full z-10 mb-1.5 flex items-start gap-1 text-sm font-medium tracking-normal whitespace-nowrap text-primary select-none"
    >
      <span data-picker-hint-note>{children}</span>
      <svg
        data-picker-hint-arrow
        aria-hidden
        viewBox={reach === "near" ? "0 0 44 46" : "0 0 44 80"}
        className={cn("mt-2 w-11 shrink-0 overflow-visible", reach === "near" ? "h-11.5" : "h-20")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {reach === "near" ? (
          <>
            <path pathLength={1} d="M3 6c17-3 33 8 37 35" />
            <path pathLength={1} d="M30.5 31.5 40.5 42l4.5-13.5" />
          </>
        ) : (
          <>
            <path pathLength={1} d="M3 6c24-4 39 24 37.5 69" />
            <path pathLength={1} d="M31 64.5 40.5 76l6-13" />
          </>
        )}
      </svg>
    </span>
  );
}
