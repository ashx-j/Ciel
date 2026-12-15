import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  ComposerPickerOptions,
  describeComposerEffort,
  describeModelRowEffort,
  ModelLevelsMenu,
  ModelRowSpeedToggle,
  withReasoningLevel,
} from "./ComposerModelEffort";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like an agent over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("grok"),
    instanceId: ProviderInstanceId.make("grok"),
    models,
    model: "fusion",
    modelOptions,
    onModelOptionsChange,
  };
}

function Picker() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const [picks, setPicks] = useState(0);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <ModelLevelsMenu traits={traits} onPicked={() => setPicks((count) => count + 1)} />
      <ComposerPickerOptions
        traits={traits}
        runtimeMode="full-access"
        runtimeModeOptions={[resolveRuntimeModeOption("full-access")]}
        onRuntimeModeChange={() => {}}
      />
      <p role="status">{describeComposerEffort(traits, "bars", "sm").suffix}</p>
      <span data-testid="row">{`${describeModelRowEffort(traits).detail} ${picks}`}</span>
    </>
  );
}

it("draws an agent's reasoning as bars and keeps its mode out of the levels", async () => {
  await using screen = await render(<Picker />, { router: false }); // no routes involved
  const status = screen.getByRole("status");
  expect(status.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();
  await expect.element(status).toHaveTextContent("");

  const levels = screen.getByRole("radiogroup", { name: "Thinking" });
  await expect.element(levels.getByRole("radio")).toHaveLength(3);
  await expect.element(screen.getByRole("radio", { name: "Plan" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("radio", { name: "High" }));
  await expect.element(page.getByTestId("row")).toHaveTextContent("High 1");

  // Up and Down walk the option rows without opening their menus.
  const mode = screen.getByRole("button", { name: "Session Mode: Bypass Permissions" });
  const speed = screen.getByRole("button", { name: "Speed: Standard" });
  mode.element().focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(speed).toHaveFocus();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("menuitemradio", { name: "Standard" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(speed).toHaveFocus();

  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");

  await userEvent.click(mode);
  await userEvent.click(page.getByRole("menuitemradio", { name: "Plan" }));
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
});

it("lets a double click's second click pick only the level placed under it", async () => {
  await using screen = await render(<Picker />, { router: false }); // no routes involved
  const doubleClickEnd = new MouseEvent("click", { bubbles: true, detail: 2 });
  screen.getByRole("radio", { name: "Low" }).element().dispatchEvent(doubleClickEnd);
  await expect.element(page.getByTestId("row")).toHaveTextContent("Medium 0");
  screen
    .getByRole("radio", { name: "Medium" })
    .element()
    .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await expect.element(page.getByTestId("row")).toHaveTextContent("Medium 1");
});

it("focuses a reasoning level by its first letter without selecting it", async () => {
  await using screen = await render(<Picker />, { router: false }); // no routes involved
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("l");
  await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  await expect
    .element(screen.getByRole("radio", { name: "Medium" }))
    .toHaveAttribute("aria-checked", "true");
  for (const key of ["{Control>}h{/Control}", "{Meta>}h{/Meta}", "{Alt>}h{/Alt}", "{Delete}"]) {
    await userEvent.keyboard(key);
    await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  }
  await userEvent.keyboard("H");
  await expect.element(screen.getByRole("radio", { name: "High" })).toHaveFocus();
  // Wraps past the last level back to the first match.
  await userEvent.keyboard("m");
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("h{Enter}");
  await expect
    .element(screen.getByRole("radio", { name: "High" }))
    .toHaveAttribute("aria-checked", "true");
});

it("steps a model's bolt through its service tiers, Ultrafast included", async () => {
  const tiered: ReadonlyArray<ServerProviderModel> = [
    {
      slug: "tiered",
      name: "Tiered",
      isCustom: false,
      capabilities: createModelCapabilities({
        optionDescriptors: [
          {
            id: "serviceTier",
            label: "Service Tier",
            type: "select",
            currentValue: "default",
            options: [
              { id: "default", label: "Standard", isDefault: true },
              { id: "priority", label: "Fast" },
              { id: "ultrafast", label: "Ultrafast" },
            ],
          },
        ],
      }),
    },
  ];
  function Bolt() {
    const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
    return (
      <ModelRowSpeedToggle
        traits={{
          provider: ProviderDriverKind.make("codex"),
          instanceId: ProviderInstanceId.make("codex"),
          models: tiered,
          model: "tiered",
          modelOptions: options,
          onModelOptionsChange: (next) => setOptions(next ?? []),
        }}
      />
    );
  }
  // The bolt sits on a model's row, which picks the model on click.
  const rowClick = vi.fn();
  await using screen = await render(
    <div onClick={rowClick}>
      <Bolt />
    </div>,
    { router: false }, // no routes involved
  );
  await userEvent.hover(screen.getByRole("button", { name: "Speed: Normal. Switch to Fast" }));
  await expect.element(page.getByText("Fast mode", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Speed: Normal. Switch to Fast" }));
  await userEvent.click(screen.getByRole("button", { name: "Speed: Fast. Switch to Ultrafast" }));
  await userEvent.click(screen.getByRole("button", { name: "Speed: Ultrafast. Switch to Normal" }));
  await expect
    .element(screen.getByRole("button", { name: "Speed: Normal. Switch to Fast" }))
    .toBeInTheDocument();
  expect(rowClick).not.toHaveBeenCalled();
});

it("sets a model's reasoning level where the model offers it", () => {
  const traits = traitsInput([], () => {});
  expect(describeModelRowEffort(traits).detail).toBe("Medium");
  const high = withReasoningLevel(traits, "high");
  expect(describeModelRowEffort(high).detail).toBe("High");
  expect(high.modelOptions).toContainEqual({ id: "thought_level", value: "high" });
  // A level the model lacks leaves its own in place.
  expect(describeModelRowEffort(withReasoningLevel(traits, "max")).detail).toBe("Medium");
});
