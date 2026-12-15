import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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
  // Wide enough for the heading to fit on one line, which is where the hints show.
  await page.viewport(1280, 800);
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
    await expect.element(screen.getByText("Click to switch projects")).toBeVisible();
    await expect.element(screen.getByText("Click to switch machines")).toBeVisible();

    // A right click opens nothing, so the hint stays.
    await screen.getByRole("button", { name: "alpha" }).click({ button: "right" });
    await expect.element(screen.getByText("Click to switch projects")).toBeVisible();

    await screen.getByRole("button", { name: "alpha" }).click();
    await expect.element(screen.getByText("Click to switch projects")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Click to switch machines")).toBeVisible();

    // The app's shortcut opens the machine picker with a scripted click.
    const machine = screen.getByRole("button", { name: "desk" }).element();
    if (machine instanceof HTMLElement) machine.click();
    await expect.element(screen.getByText("Click to switch machines")).not.toBeInTheDocument();
  }
  // Opened once, they stay gone the next time the heading shows.
  await using screen = await render(heading);
  await expect.element(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  await expect.element(screen.getByText("Click to switch projects")).not.toBeInTheDocument();
});

it("leaves a name that is not a picker without a hint, and a press on it uses nothing up", async () => {
  using _hints = pickersUsed(false);
  await page.viewport(1280, 800);
  await using screen = await render(
    <DraftHeroProjectHeading
      projectName="alpha"
      machine={{ name: "desk", balanced: false, picker: <span>desk</span> }}
    >
      <button type="button">alpha</button>
    </DraftHeroProjectHeading>,
  );
  await expect.element(screen.getByText("Click to switch projects")).toBeVisible();
  await expect.element(screen.getByText("Click to switch machines")).not.toBeVisible();
  await screen.getByRole("heading", { level: 1 }).getByText("desk").click();
  expect(localStorage.getItem(USED_PICKERS_KEY)).toBe(
    JSON.stringify({ project: false, machine: false }),
  );
});
