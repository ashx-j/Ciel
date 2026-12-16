import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  isReasoningControl,
  replaceDescriptorCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, RuntimeMode } from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionCurrentLabel,
} from "@t3tools/shared/model";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon, WorkflowIcon, ZapIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef, useState } from "react";

import { m, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ComposerControlSize } from "./ComposerControl";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { composerFloatingLayerProps, focusCheckedPermission } from "./composerEventScope";
import { EffortGlyph, FastBolt, resolveEffortGlyph } from "./EffortGlyph";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

/** Service tiers and Claude's Fast mode are a bolt on each model's row, Ultracode an icon. */
function splitSpeed(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;
  return {
    speedSelect,
    fastToggle,
    ultracodeToggle,
    columnSelects: selects.filter((descriptor) => descriptor !== speedSelect),
    columnToggles: toggles.filter(
      (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
    ),
  };
}

type ColumnControl =
  | { kind: "select"; descriptor: SelectDescriptor }
  | { kind: "boolean"; descriptor: BooleanDescriptor };

/**
 * A model's levels popup lists its reasoning levels. Other options, such as an agent's session
 * mode, sit under the model list as one row each.
 */
function columnControls(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const { columnSelects, columnToggles } = splitSpeed(selects, toggles);
  const controls: ReadonlyArray<ColumnControl> = [
    ...columnSelects.map((descriptor) => ({ kind: "select" as const, descriptor })),
    ...columnToggles.map((descriptor) => ({ kind: "boolean" as const, descriptor })),
  ];
  const effort = controls.find((control) => isReasoningControl(control.descriptor)) ?? null;
  return { effort, others: controls.filter((control) => control !== effort) };
}

/** The model's reasoning control and the name of its current level. */
function resolveReasoning(traits: TraitsSelectionInput, resolve: MessageResolver) {
  const visibility = getTraitsSectionVisibility({ ...traits, resolve });
  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const primary = visibility.primarySelectDescriptor;
  // The same reasoning control the levels popup lists, wherever the agent put it among its options.
  const reasoning =
    columnControls(visibility.selectDescriptors, visibility.booleanDescriptors).effort
      ?.descriptor ?? null;
  const ultrathink = visibility.ultrathinkPromptControlled && reasoning === primary;
  const glyph =
    reasoning?.type === "select"
      ? resolveEffortGlyph(
          reasoning,
          ultrathink
            ? "ultrathink"
            : getDescriptorStringValue(reasoning, modelSelection, traits.reportedModelSelection),
        )
      : null;
  const label = glyph
    ? glyph.label
    : !reasoning
      ? null
      : reasoning.type === "boolean"
        ? reasoning.currentValue === true
          ? resolve(msg("{option} On", { option: reasoning.label }))
          : resolve(msg("{option} Off", { option: reasoning.label }))
        : ultrathink
          ? "Ultrathink"
          : (getProviderOptionCurrentLabel(
              reasoning,
              modelSelection,
              traits.reportedModelSelection,
            ) ?? (reasoning.id === "thinking" ? reasoning.label : null));
  return { visibility, modelSelection, primary, reasoning, glyph, label };
}

/**
 * What the model trigger shows after the model name: the effort word (or bars, per the
 * Appearance setting), a bolt for Fast, a workflow icon for Ultracode, and other traits such as a
 * context window.
 */
export function describeComposerEffort(
  traits: TraitsSelectionInput | null,
  effortDisplay: EffortDisplay,
  size: ComposerControlSize,
  resolve: MessageResolver = m,
): { suffix: ReactNode; detail: string | null } {
  if (!traits) return { suffix: null, detail: null };
  const { visibility, modelSelection, primary, glyph, label } = resolveReasoning(traits, resolve);
  if (!visibility.hasAnyControls) return { suffix: null, detail: null };
  const display = buildTraitsTriggerDisplay(
    {
      descriptors: visibility.descriptors,
      primarySelectDescriptorId: primary?.id ?? null,
      ultrathinkPromptControlled: visibility.ultrathinkPromptControlled,
      modelSelection,
      reportedModelSelection: traits.reportedModelSelection,
    },
    resolve,
  );
  // Workflow levels such as Ultracode always show their name; the setting names every level.
  const word = glyph ? (glyph.special ?? (effortDisplay === "label" ? glyph.label : null)) : label;
  const fast = display.speedLabel === "Fast" || display.speedLabel === "Ultrafast";
  // Agent options such as modes live in the picker; the trigger adds only the context window.
  const contextWindow =
    visibility.contextWindowDescriptor &&
    getProviderOptionCurrentLabel(
      visibility.contextWindowDescriptor,
      modelSelection,
      traits.reportedModelSelection,
    );
  if (!word && !glyph && !fast && !display.ultracode && !contextWindow)
    return { suffix: null, detail: display.label };
  return {
    detail: display.label,
    suffix: (
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover/model-trigger:text-foreground group-data-pressed/model-trigger:text-foreground group-data-popup-open/model-trigger:text-foreground",
          // A word space after the model name: the regular trigger's gap is wider than one.
          size === "sm" && "-ms-0.5",
        )}
      >
        {word ? (
          <span data-composer-control-label className="max-w-24 truncate">
            {word}
          </span>
        ) : glyph ? (
          <EffortGlyph count={glyph.count} filled={glyph.filled} size={size} />
        ) : null}
        {fast ? <FastBolt ultra={display.speedLabel === "Ultrafast"} /> : null}
        {display.ultracode ? (
          <WorkflowIcon aria-hidden="true" data-composer-control-icon className="size-3" />
        ) : null}
        {contextWindow ? (
          <span
            // A label, so icon-only footers drop it; compacted rows drop it before the model.
            data-composer-control-label
            data-composer-secondary-trait
            className="max-w-24 truncate text-xs"
          >
            {contextWindow}
          </span>
        ) : null}
      </span>
    ),
  };
}

/** The same traits with the reasoning select at `level`, where the model offers that level. */
export function withReasoningLevel(
  traits: TraitsSelectionInput,
  level: string,
  resolve: MessageResolver = m,
): TraitsSelectionInput {
  const { visibility, reasoning } = resolveReasoning(traits, resolve);
  if (
    reasoning?.type !== "select" ||
    visibility.modelIsUnavailable ||
    !selectableProviderOptionChoices(reasoning).some((choice) => choice.id === level)
  ) {
    return traits;
  }
  return {
    ...traits,
    modelOptions: buildProviderOptionSelectionsFromDescriptors(
      replaceDescriptorCurrentValue(visibility.descriptors, reasoning.id, level),
    ),
  };
}

/** What a model's row in the picker shows: its level's name, and whether it has levels to list. */
export function describeModelRowEffort(
  traits: TraitsSelectionInput,
  resolve: MessageResolver = m,
): { detail: string | null; hasLevels: boolean } {
  const { visibility, reasoning, label } = resolveReasoning(traits, resolve);
  return { detail: label, hasLevels: reasoning !== null && !visibility.modelIsUnavailable };
}

const OPTION_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";

function LevelRow(props: {
  label: string;
  /** Shown on hover; a level is one line. */
  description?: string | undefined;
  selected: boolean;
  /** The menu's one tab stop: the selected level, else the first when none shows as selected. */
  tabStop: boolean;
  disabled?: boolean;
  onPick: () => void;
}) {
  const rowProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    // Focus lands on a level after a model pick, and a typed letter finds one by its label.
    "data-effort-level": props.label,
    // Up and Down move between rows.
    tabIndex: props.tabStop ? 0 : -1,
    className: OPTION_ROW,
    onClick: (event: MouseEvent) => {
      // The second click of the double click that opened the menu picks only the level placed
      // under it. Near a window edge the menu moves, and another level lands there instead.
      if (event.detail > 1 && !props.tabStop) return;
      props.onPick();
    },
  } as const;
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.selected ? <CheckIcon aria-hidden="true" className="size-3.5" /> : null}
    </>
  );
  if (!props.description) return <button {...rowProps}>{content}</button>;
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...rowProps} />}>{content}</TooltipTrigger>
      <TooltipPopup side="right" className="max-w-56">
        {props.description}
      </TooltipPopup>
    </Tooltip>
  );
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's side menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

type TraitsSelection = ReturnType<typeof useTraitsSelection>;

/**
 * The levels of a model's reasoning control, which the picker shows over the model's row. The
 * checked level, the model's last used one, lands on the row itself, so a second click in place
 * keeps it. A pick on a model the composer does not show also picks that model.
 */
export function ModelLevelsMenu(props: {
  traits: TraitsSelectionInput;
  /** Runs after a pick, with the level's id where the control is a list of levels. */
  onPicked: (level: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const traits = useTraitsSelection(props.traits);
  const { effort } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  if (!effort || traits.modelIsUnavailable) return null;
  const rowsClassName = "flex w-full flex-col gap-0.5 p-1";
  if (effort.kind === "boolean") {
    const { descriptor } = effort;
    return (
      <div
        role="radiogroup"
        aria-label={descriptor.label}
        className={rowsClassName}
        onKeyDownCapture={moveBetweenRows}
      >
        {([true, false] as const).map((value) => (
          <LevelRow
            key={String(value)}
            label={
              value
                ? gt("On", { $context: "option state" })
                : gt("Off", { $context: "option state" })
            }
            selected={(descriptor.currentValue === true) === value}
            tabStop={(descriptor.currentValue === true) === value}
            onPick={() => {
              traits.changeBoolean(descriptor.id, value);
              props.onPicked(null);
            }}
          />
        ))}
      </div>
    );
  }
  const { descriptor } = effort;
  // Ultrathink in the prompt sets the level, so the menu cannot.
  const locked =
    descriptor.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;
  const value = traits.selectValue(descriptor);
  const choices = selectableProviderOptionChoices(descriptor);
  // An "Ultrathink:" prefix selects a level the menu does not offer.
  const shown = choices.some((option) => option.id === value);
  return (
    <div
      role="radiogroup"
      aria-label={descriptor.label}
      className={rowsClassName}
      onKeyDownCapture={moveBetweenRows}
    >
      {locked ? (
        <div className="px-2 py-1.5 text-muted-foreground/80 text-xs">
          {messages(ULTRATHINK_IN_BODY_NOTE)}
        </div>
      ) : null}
      {choices.map((option, index) => (
        <LevelRow
          key={option.id}
          label={option.label}
          selected={option.id === value}
          tabStop={shown ? option.id === value : index === 0}
          description={option.description}
          disabled={locked}
          onPick={() => {
            traits.changeSelect(descriptor, option.id);
            props.onPicked(option.id);
          }}
        />
      ))}
    </div>
  );
}

/**
 * One select besides reasoning, such as an agent's session mode. It names the current choice and
 * opens the rest beside the picker.
 */
function OptionMenuRow(props: { descriptor: SelectDescriptor; traits: TraitsSelection }) {
  const gt = useGT();
  const { descriptor, traits } = props;
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(descriptor);
  const value = traits.selectValue(descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? "";
  return (
    <Menu
      open={open}
      // A modal menu would cover the picker, so the next click there would only close it.
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      {/* No hover opening: an opened menu takes focus, which would steal typing from search. */}
      <MenuTrigger
        render={
          <button
            type="button"
            data-effort-row
            data-effort-level={descriptor.label}
            aria-label={`${descriptor.label}: ${current}`}
            className={cn(OPTION_ROW, "data-popup-open:bg-foreground/[0.09]")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
          />
        }
      >
        <span className="min-w-0 flex-1 truncate">{descriptor.label}</span>
        <span className="min-w-0 truncate text-muted-foreground">{current}</span>
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        sideOffset={10}
        // A full-width picker on phones leaves no room beside it, so fall below or above.
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        className="max-w-72"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <MenuRadioGroup
          aria-label={descriptor.label}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{choice.label}</span>
                  {choice.description ? (
                    <span className="line-clamp-2 text-muted-foreground text-xs">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                {choice.isDefault ? (
                  <span className="text-muted-foreground/70 text-xs">
                    {gt("Default", { $context: "marks the default option" })}
                  </span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** A two-state option toggles in place; a menu would add a click for nothing. */
function OptionSwitchRow(props: {
  label: string;
  description?: string | undefined;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const row = (
    <label className={cn(OPTION_ROW, "has-focus-visible:bg-foreground/[0.09]")}>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <Switch
        size="sm"
        checked={props.checked}
        onCheckedChange={props.onChange}
        aria-label={props.label}
        data-effort-row
        data-effort-level={props.label}
      />
    </label>
  );
  if (!props.description) return row;
  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="right" className="max-w-56">
        {props.description}
      </TooltipPopup>
    </Tooltip>
  );
}

type SpeedTier = { id: string; label: string; icon: "fast" | "ultrafast" | null };

function speedTierIcon(label: string): SpeedTier["icon"] {
  return label === "Ultrafast" ? "ultrafast" : label === "Fast" ? "fast" : null;
}

/** "Standard" also names other options' choices, such as Codex's Cyber Access, so speed says "Normal". */
function speedTierLabel(label: string, gt: ReturnType<typeof useGT>) {
  return label === "Standard" ? gt("Normal", { $context: "model speed" }) : label;
}

/**
 * A model's speed as a bolt on its picker row: dim at normal speed, filled when fast. A click
 * steps to the next tier, so a model with Fast and Ultrafast cycles through all three.
 */
function ModelRowSpeed(props: { traits: TraitsSelectionInput }) {
  const gt = useGT();
  const traits = useTraitsSelection(props.traits);
  if (traits.modelIsUnavailable) return null;
  const { speedSelect, fastToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  const speedChoices = speedSelect ? selectableProviderOptionChoices(speedSelect) : [];
  // A longer list of tiers keeps its menu under the model list.
  const tiers: ReadonlyArray<SpeedTier> =
    speedSelect && speedChoices.length <= 3
      ? speedChoices.map((choice) => ({
          id: choice.id,
          label: speedTierLabel(choice.label, gt),
          icon: speedTierIcon(choice.label),
        }))
      : !speedSelect && fastToggle
        ? [
            { id: "standard", label: gt("Normal", { $context: "model speed" }), icon: null },
            { id: "fast", label: gt("Fast", { $context: "speed tier" }), icon: "fast" },
          ]
        : [];
  if (tiers.length < 2) return null;
  const value = speedSelect
    ? traits.selectValue(speedSelect)
    : fastToggle?.currentValue === true
      ? "fast"
      : "standard";
  const index = Math.max(
    0,
    tiers.findIndex((tier) => tier.id === value),
  );
  const current = tiers[index]!;
  const next = tiers[(index + 1) % tiers.length]!;
  const label = gt("Speed: {speed}. Switch to {next}", {
    speed: current.label,
    next: next.label,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-model-row-speed={current.icon ?? "normal"}
            className={cn(
              "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:bg-foreground/[0.09]",
              current.icon ? "text-foreground" : "text-muted-foreground/45",
            )}
            // The row picks the model on click and on Enter; the bolt only sets its speed.
            onClick={(event) => {
              event.stopPropagation();
              if (speedSelect) traits.changeSelect(speedSelect, next.id);
              else if (fastToggle) traits.changeBoolean(fastToggle.id, next.id === "fast");
            }}
            onKeyDown={(event) => event.stopPropagation()}
          />
        }
      >
        {current.icon ? (
          <FastBolt ultra={current.icon === "ultrafast"} />
        ) : (
          <ZapIcon aria-hidden="true" className="size-3" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">{gt("Fast mode")}</TooltipPopup>
    </Tooltip>
  );
}

/** The bolt for a model row, or nothing for a model without a speed to switch. */
export function ModelRowSpeedToggle(props: { traits: TraitsSelectionInput | null }) {
  return props.traits ? <ModelRowSpeed traits={props.traits} /> : null;
}

/** The selected model's options besides its reasoning level, one row each. */
function ModelOptionRows(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  if (traits.modelIsUnavailable) {
    return (
      <>
        {traits.descriptors.map((descriptor) => {
          const value = traits.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id} className="flex h-8 shrink-0 items-center gap-2 px-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{descriptor.label}</span>
              <span className="min-w-0 truncate text-muted-foreground">{value}</span>
            </div>
          ) : null;
        })}
      </>
    );
  }
  const { speedSelect } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  const { others } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  const speedChoices = speedSelect ? selectableProviderOptionChoices(speedSelect) : [];
  return (
    <>
      {/* Up to 3 tiers are a bolt on the model's row; a longer list opens a menu here. */}
      {speedSelect && speedChoices.length > 3 ? (
        <OptionMenuRow descriptor={speedSelect} traits={traits} />
      ) : null}
      {others.map((control) =>
        control.kind === "boolean" ? (
          <OptionSwitchRow
            key={control.descriptor.id}
            label={control.descriptor.label}
            checked={control.descriptor.currentValue === true}
            onChange={(checked) => traits.changeBoolean(control.descriptor.id, checked)}
          />
        ) : (
          <OptionMenuRow
            key={control.descriptor.id}
            descriptor={control.descriptor}
            traits={traits}
          />
        ),
      )}
    </>
  );
}

function UltracodeToggle(props: { traits: TraitsSelectionInput }) {
  const gt = useGT();
  const traits = useTraitsSelection(props.traits);
  const { ultracodeToggle } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable || !ultracodeToggle) return null;
  const on = ultracodeToggle.currentValue === true;
  return (
    <>
      {/* Sets it apart from the provider tabs beside it. */}
      <div className="mx-1 h-4 border-l border-border/70" aria-hidden="true" />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-pressed={on}
              aria-label={ultracodeToggle.label}
              className="flex h-8 min-w-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs outline-none transition-colors hover:bg-foreground/[0.09] hover:text-foreground focus-visible:bg-foreground/[0.09] focus-visible:text-foreground aria-pressed:bg-primary/15 aria-pressed:text-primary"
              onClick={() => traits.changeBoolean(ultracodeToggle.id, !on)}
            />
          }
        >
          <WorkflowIcon aria-hidden="true" className="size-4 shrink-0" />
          {/* Named while on, since it costs more than a plain turn. */}
          {on ? <span aria-hidden="true">{ultracodeToggle.label}</span> : null}
        </TooltipTrigger>
        <TooltipPopup side="top" sideOffset={6}>
          {on
            ? gt("{option} On", { option: ultracodeToggle.label })
            : gt("{option} Off", { option: ultracodeToggle.label })}
        </TooltipPopup>
      </Tooltip>
    </>
  );
}

/** Ultracode is rarely changed, so it is one icon at the end of the picker's provider row. */
export function ComposerUltracodeToggle(props: { traits: TraitsSelectionInput | null }) {
  return props.traits ? <UltracodeToggle traits={props.traits} /> : null;
}

// Offsets ignore transforms, so the menu's open animation can't skew the measurement.
function modeButtonsCenter(popup: HTMLElement | null) {
  const buttons = popup?.querySelector<HTMLElement>('[role="group"]');
  if (!popup || !buttons) return 0;
  return popup.clientTop + buttons.offsetTop + buttons.offsetHeight / 2;
}

/** Permissions change rarely, so the row names the mode and nests the choice in a menu. */
function PermissionsRow(props: {
  runtimeMode: RuntimeMode;
  options: ReadonlyArray<RuntimeModeOption>;
  onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const current = props.options.find((option) => option.mode === props.runtimeMode);
  if (!current) return null;
  const CurrentIcon = current.icon;
  return (
    <Menu
      onOpenChangeComplete={(open) => {
        if (open) focusCheckedPermission(triggerRef.current);
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-effort-row
            data-effort-level={gt("Permissions")}
            data-composer-permissions-trigger
            aria-label={gt("Permissions: {mode}", { mode: current.label })}
            className={cn(OPTION_ROW, "data-popup-open:bg-foreground/[0.09]")}
          />
        }
      >
        <span className="min-w-0 flex-1 truncate">{gt("Permissions")}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <CurrentIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{current.label}</span>
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        // Level with this row, so the pointer moves straight across to a mode.
        alignOffset={({ side, anchor }) =>
          side === "right" || side === "left"
            ? anchor.height / 2 - modeButtonsCenter(popupRef.current)
            : 0
        }
        sideOffset={10}
        // A full-width picker on phones leaves no room beside it, so fall below or above.
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        {...composerFloatingLayerProps}
      >
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.options}
          onRuntimeModeChange={props.onChange}
        />
      </MenuPopup>
    </Menu>
  );
}

/**
 * The rows under the picker's model list: the selected model's options besides its level and
 * speed, then permissions.
 */
export function ComposerPickerOptions(props: {
  traits: TraitsSelectionInput | null;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  return (
    <div
      data-model-picker-options
      // Shrinks with the list in a short window, and scrolls there.
      className="flex min-h-0 shrink flex-col gap-0.5 overflow-y-auto overscroll-contain border-t border-border/70 p-1.5"
      // Capture, so Up and Down on an option row move rows instead of opening its menu.
      onKeyDownCapture={moveBetweenRows}
    >
      {props.traits ? <ModelOptionRows traits={props.traits} /> : null}
      <PermissionsRow
        runtimeMode={props.runtimeMode}
        options={props.runtimeModeOptions}
        onChange={props.onRuntimeModeChange}
      />
    </div>
  );
}
