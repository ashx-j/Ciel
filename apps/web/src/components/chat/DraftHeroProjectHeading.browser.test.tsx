import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";

it("the heading reads as one sentence", async () => {
  await using screen = await render(
    <DraftHeroProjectHeading projectName="alpha">
      <button type="button">alpha</button>
    </DraftHeroProjectHeading>,
  );

  const heading = screen.getByRole("heading", { level: 1 });
  await expect.element(heading).toBeInTheDocument();
  // A flex gap, not a text space, separates the opening words from the project picker.
  expect(heading.element().textContent).toBe("Starting a thread inalpha");
});
