import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";

it.each([
  [undefined, "Starting a thread in alpha"],
  [{ name: "desk", balanced: false }, "Starting a thread in alpha on desk"],
  [{ name: "auto balance", balanced: true }, "Starting a thread in alpha with auto balance"],
] as const)("the heading reads as one sentence with machine %j", async (machine, sentence) => {
  await using screen = await render(
    <DraftHeroProjectHeading
      projectName="alpha"
      machine={machine && { ...machine, picker: <button type="button">{machine.name}</button> }}
    >
      <button type="button">alpha</button>
    </DraftHeroProjectHeading>,
  );

  const heading = screen.getByRole("heading", { level: 1 });
  await expect.element(heading).toBeInTheDocument();
  // A flex gap, not a text space, separates the opening words from the project picker.
  expect(heading.element().textContent).toBe(sentence.replace("in alpha", "inalpha"));
});
