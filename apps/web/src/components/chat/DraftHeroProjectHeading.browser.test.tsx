import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";
import { USED_PICKERS_KEY } from "./PickerHint";

// The first-use hints add their own text to the page, so a test says whether they show.
function pickersUsed(used: boolean): Disposable {
  localStorage.setItem(USED_PICKERS_KEY, JSON.stringify({ project: used, machine: used }));
  return { [Symbol.dispose]: () => localStorage.removeItem(USED_PICKERS_KEY) };
}

it.each([
  [undefined, "Starting a thread in alpha"],
  [{ name: "desk", balanced: false }, "Starting a thread in alpha on desk"],
  [{ name: "auto balance", balanced: true }, "Starting a thread in alpha with auto balance"],
] as const)("the heading reads as one sentence with machine %j", async (machine, sentence) => {
  using _hints = pickersUsed(true);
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

it("points at each picker until the user has opened that picker once", async () => {
  using _hints = pickersUsed(false);
  const heading = (
    <DraftHeroProjectHeading
      projectName="alpha"
      machine={{ name: "desk", balanced: false, picker: <button type="button">desk</button> }}
    >
      <button type="button">alpha</button>
    </DraftHeroProjectHeading>
  );
  {
    await using screen = await render(heading);
    await expect.element(screen.getByText("Click to switch projects")).toBeInTheDocument();
    await expect.element(screen.getByText("Click to switch machines")).toBeInTheDocument();

    await screen.getByRole("button", { name: "alpha" }).click();
    await expect.element(screen.getByText("Click to switch projects")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Click to switch machines")).toBeInTheDocument();

    await screen.getByRole("button", { name: "desk" }).click();
    await expect.element(screen.getByText("Click to switch machines")).not.toBeInTheDocument();
  }
  // Opened once, they stay gone the next time the heading shows.
  await using screen = await render(heading);
  await expect.element(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  await expect.element(screen.getByText("Click to switch projects")).not.toBeInTheDocument();
});
