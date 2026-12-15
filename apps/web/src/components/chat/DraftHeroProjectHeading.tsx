import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";

import { PickerHint, usePickerHint } from "./PickerHint";

const PROJECT_SLOT = "\uE000";
const MACHINE_SLOT = "\uE001";

export interface DraftHeroMachine {
  readonly name: string;
  readonly balanced: boolean;
  readonly picker: ReactNode;
}

export function DraftHeroProjectHeading({
  children,
  projectName,
  machine,
}: {
  children: ReactNode;
  projectName: string;
  machine?: DraftHeroMachine | undefined;
}) {
  const gt = useGT();
  const projectHint = usePickerHint("project");
  const machineHint = usePickerHint("machine");
  // One sentence for translators; the layout places each picker at its placeholder.
  // The flex gap stands in for the space before the project; the suffix keeps its own spaces.
  const slots = { project: PROJECT_SLOT, machine: MACHINE_SLOT };
  const sentence =
    machine === undefined
      ? gt("Starting a thread in {project}", slots)
      : machine.balanced
        ? gt("Starting a thread in {project} with {machine}", slots)
        : gt("Starting a thread in {project} on {machine}", slots);
  const [before = "", after = ""] = sentence.split(PROJECT_SLOT);
  const [beforeMachine = "", afterMachine = ""] = after.trimEnd().split(MACHINE_SLOT);
  const startingIn = before.trim();
  const suffix = (
    <>
      {beforeMachine}
      {machine === undefined ? null : (
        <>
          <HintedPicker hint={machineHint} reach="far" note={gt("Click to switch machines")}>
            {machine.picker}
          </HintedPicker>
          {afterMachine}
        </>
      )}
    </>
  );
  const measuredSuffix = (
    <>
      {beforeMachine}
      {machine === undefined ? null : (
        <>
          <span className="font-medium">{machine.name}</span>
          {afterMachine}
        </>
      )}
    </>
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const inlineRef = useRef<HTMLSpanElement>(null);
  const [fitsInline, setFitsInline] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the heading against its container via ResizeObserver to choose inline or stacked layout
  useLayoutEffect(() => {
    const container = containerRef.current;
    const inline = inlineRef.current;
    if (!container || !inline) return;

    // Measure the full inline heading independently of its current layout, so
    // moving the name below it cannot make the fit check oscillate.
    const update = () =>
      setFitsInline(
        inline.getBoundingClientRect().width <= container.getBoundingClientRect().width,
      );
    update();
    return observeResize([container, inline], update);
  }, []);

  return (
    <div ref={containerRef} className="group/draft-hero relative w-full" data-inline={fitsInline}>
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <span
          ref={inlineRef}
          className="flex w-max items-baseline gap-2 whitespace-nowrap font-normal text-3xl tracking-tight"
        >
          <span>{startingIn}</span>
          <span>
            <span className="font-medium">{projectName}</span>
            {measuredSuffix}
          </span>
        </span>
      </span>
      <h1 className="flex w-full flex-col items-center justify-center gap-2 text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl lg:group-data-[inline=true]/draft-hero:flex-row">
        <span className="max-w-full lg:group-data-[inline=true]/draft-hero:shrink-0 [@media(max-height:28rem)]:sr-only">
          {startingIn}
        </span>
        <span className="flex min-w-0 max-w-full items-baseline justify-center text-base tracking-normal lg:group-data-[inline=true]/draft-hero:text-3xl lg:group-data-[inline=true]/draft-hero:tracking-tight">
          <HintedPicker hint={projectHint} reach="near" note={gt("Click to switch projects")}>
            {children}
          </HintedPicker>
          <span className="flex min-w-0 items-baseline whitespace-pre">{suffix}</span>
        </span>
      </h1>
    </div>
  );
}

// The hint stays over a picker until the user opens that picker once. It shows only while the
// heading is on one line, where the space above the names is free.
function HintedPicker({
  hint,
  reach,
  note,
  children,
}: {
  readonly hint: ReturnType<typeof usePickerHint>;
  readonly reach: "near" | "far";
  readonly note: string;
  readonly children: ReactNode;
}) {
  return (
    <span
      data-hinted-picker
      className="relative min-w-0"
      // A click is what opens a picker, from the pointer, the keyboard or the app's shortcut.
      onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) hint.dismiss();
      }}
    >
      {children}
      {hint.visible ? (
        <span className="hidden lg:group-data-[inline=true]/draft-hero:contents">
          <PickerHint reach={reach}>{note}</PickerHint>
        </span>
      ) : null}
    </span>
  );
}
