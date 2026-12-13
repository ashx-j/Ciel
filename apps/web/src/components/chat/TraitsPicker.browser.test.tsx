import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerHandleContext } from "../../composerHandleContext";
import { TraitsPicker } from "./TraitsPicker";

const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "opus",
    name: "Opus",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
      ],
    }),
  },
];

function SettingsPicker() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  return (
    <TraitsPicker
      provider={ProviderDriverKind.make("claudeAgent")}
      instanceId={ProviderInstanceId.make("claudeAgent")}
      models={models}
      model="opus"
      modelOptions={options}
      onModelOptionsChange={(next) => setOptions(next ?? [])}
    />
  );
}

it("returns focus to its trigger in Settings, though the app provides a composer handle", async () => {
  await using screen = await render(
    <ComposerHandleContext value={{ current: null }}>
      <SettingsPicker />
    </ComposerHandleContext>,
    { router: false }, // no routes involved
  );
  const trigger = screen.getByRole("button", { name: /Medium/ });
  await userEvent.click(trigger);
  await userEvent.click(page.getByRole("menuitemradio", { name: "High" }));

  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /High/ })).toHaveFocus();
});
