import {
  DEFAULT_CLIENT_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

function readyEntries(instanceId: ProviderInstanceId, driver: string) {
  return deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
}

it("shows a model's levels over its row and picks the checked one on a double click", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const entries = readyEntries(instanceId, "codex");
  const options = new Map([
    [
      instanceId,
      [
        { slug: "original", name: "Original model" },
        { slug: "second", name: "Second model" },
        { slug: "plain", name: "Plain model" },
      ],
    ],
  ]);
  // The last level is the selected one; "plain" has no effort to pick.
  const levels: Record<string, ReadonlyArray<string>> = {
    original: ["Low", "High"],
    second: ["Medium"],
    plain: [],
  };
  const picked = vi.fn();
  const onInstanceModelChange = vi.fn();

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="original"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onInstanceModelChange}
      renderOptions={() => null}
      rowOptions={({ slug }) => {
        const all = levels[slug] ?? [];
        return {
          detail: all.at(-1) ?? null,
          menu:
            all.length > 0
              ? (close) =>
                  all.map((level, index) => (
                    <button
                      key={level}
                      type="button"
                      role="radio"
                      aria-checked={index === all.length - 1}
                      data-effort-row
                      data-effort-level
                      onClick={() => {
                        picked(slug, level);
                        close();
                      }}
                    >
                      {level}
                    </button>
                  ))
              : null,
        };
      }}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();
  // Each row names the level its model would run at.
  await expect.element(page.getByText("Medium", { exact: true })).toBeVisible();

  // Nothing is highlighted yet, so Right opens the active model's levels on its checked one.
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(search).toHaveFocus();
  await expect.element(page.getByRole("radio")).not.toBeInTheDocument();

  // A click on a model with levels asks for the level, with the checked one focused.
  const second = page.getByRole("option", { name: /Second model/ });
  const row = second.element().getBoundingClientRect();
  await second.click();
  const level = page.getByRole("radio", { name: "Medium" });
  await expect.element(level).toHaveFocus();
  expect(onInstanceModelChange).not.toHaveBeenCalled();

  // The checked level lands on the clicked row, so a second click in place picks it.
  await vi.waitFor(() => {
    const box = level.element().getBoundingClientRect();
    expect(Math.abs(box.top + box.height / 2 - (row.top + row.height / 2))).toBeLessThan(1.5);
  });
  await level.click();
  expect(picked).toHaveBeenCalledWith("second", "Medium");
  await expect.element(search).not.toBeInTheDocument();
});

it("closes after a model pick", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const onInstanceModelChange = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="original"
      lockedProvider={null}
      instanceEntries={readyEntries(instanceId, "codex")}
      modelOptionsByInstance={
        new Map([
          [
            instanceId,
            [
              { slug: "original", name: "Original model" },
              { slug: "second", name: "Second model" },
            ],
          ],
        ])
      }
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onInstanceModelChange}
      renderOptions={() => null}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("option", { name: /Second model/ }).click();
  expect(onInstanceModelChange).toHaveBeenCalledWith(instanceId, "second");
  await expect.element(page.getByRole("option")).not.toBeInTheDocument();
});

it("lists a model reported twice by one provider once, with contiguous jump shortcuts", async () => {
  const instanceId = ProviderInstanceId.make("claude");
  const options = new Map([
    [
      instanceId,
      ["a", "b", "c", "c", "d", "d"].map((slug) => ({
        slug,
        name: `Model ${slug.toUpperCase()}`,
      })),
    ],
  ]);
  const keybindings = compileResolvedKeybindingsConfig(
    ([1, 2, 3, 4, 5, 6] as const).map((index) => ({
      key: `mod+${index}`,
      command: `modelPicker.jump.${index}` as const,
      when: "modelPickerOpen",
    })),
  );
  const onInstanceModelChange = vi.fn();

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="a"
      lockedProvider={null}
      instanceEntries={readyEntries(instanceId, "claudeAgent")}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onInstanceModelChange}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Model A/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => row.textContent?.match(/Model [A-Z]/)?.[0]),
    ).toEqual(["Model A", "Model B", "Model C", "Model D"]),
  );
  await userEvent.keyboard("{Control>}4{/Control}");
  expect(onInstanceModelChange).toHaveBeenCalledWith(instanceId, "d");
});

it("opens on the active provider when every favorite belongs to a disabled provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: name === "Codex",
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex, claude] = entries;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: claude!.instanceId, model: "claude" }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Codex model/ })).toBeVisible();
});

it("keeps the touch keyboard down while choosing a provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex] = entries;
  const matchMedia = window.matchMedia.bind(window);
  using _touch = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(pointer: coarse)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : matchMedia(query),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  const popup = search.element().closest('[data-slot="popover-popup"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(popup));

  await page.getByRole("button", { name: /^Claude/ }).click();
  await expect.element(page.getByRole("option", { name: /Claude model/ })).toBeVisible();
  await expect.element(search).not.toHaveFocus();
});

const currentAndOlderModels = [
  ...["One", "Two", "Three", "Four"].map((name) => ({ slug: name.toLowerCase(), name })),
  ...Array.from({ length: 10 }, (_, index) => ({
    slug: `older-${index}`,
    name: `Older ${index}`,
    isLegacy: true,
  })),
];

it("opens with older models collapsed, even when one is selected", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="older-3"
      lockedProvider={null}
      instanceEntries={readyEntries(instanceId, "codex")}
      modelOptionsByInstance={new Map([[instanceId, currentAndOlderModels]])}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: "Show more" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Older 3/ })).not.toBeInTheDocument();
});

it("keeps the docked picker inside the window when older models expand", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  await using screen = await render(
    <div style={{ position: "fixed", top: 300, right: 40 }}>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model="one"
        lockedProvider={null}
        instanceEntries={readyEntries(instanceId, "codex")}
        modelOptionsByInstance={new Map([[instanceId, currentAndOlderModels]])}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={() => {}}
        renderOptions={() => null}
      />
    </div>,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("option", { name: "Show more" }).click();
  await expect.element(page.getByRole("option", { name: /Older 9/ })).toBeInTheDocument();
  const popup = page
    .getByPlaceholder("Search models...")
    .element()
    .closest("[data-slot=popover-popup]")!;
  await vi.waitFor(() => expect(popup.getBoundingClientRect().top).toBeGreaterThanOrEqual(0));
});

it("keeps a model's levels inside the window when they open on a row near its top", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const levels = ["Low", "Medium", "High", "Extra High", "Max"];
  await using screen = await render(
    <div style={{ position: "fixed", top: 300, right: 40 }}>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model="one"
        lockedProvider={null}
        instanceEntries={readyEntries(instanceId, "codex")}
        modelOptionsByInstance={new Map([[instanceId, currentAndOlderModels]])}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={() => {}}
        renderOptions={() => null}
        rowOptions={() => ({
          detail: "Max",
          // The checked level is the last, so the levels grow upward from the row.
          menu: () =>
            levels.map((level, index) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={index === levels.length - 1}
                data-effort-row
                data-effort-level
              >
                {level}
              </button>
            )),
        })}
      />
    </div>,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  // Expanded, the picker reaches the top of the window, and so does its first row.
  await page.getByRole("option", { name: "Show more" }).click();
  await expect.element(page.getByRole("option", { name: /Older 9/ })).toBeInTheDocument();
  await page.getByRole("option", { name: /One/ }).click();
  const low = page.getByRole("radio", { name: "Low" });
  await expect.element(low).toBeVisible();
  await vi.waitFor(() =>
    expect(low.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(0),
  );
});

it("gives the empty Favorites tab room for its note", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="one"
      lockedProvider={null}
      instanceEntries={readyEntries(instanceId, "codex")}
      modelOptionsByInstance={new Map([[instanceId, currentAndOlderModels]])}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
      renderOptions={() => null}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "Favorites" }).click();
  const note = page.getByText("No favorites yet").element() as HTMLElement;
  await vi.waitFor(() => expect(note.clientHeight).toBeGreaterThanOrEqual(note.scrollHeight));
});
