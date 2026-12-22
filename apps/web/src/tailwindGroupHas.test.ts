import { compile } from "tailwindcss";
import { expect, it } from "vite-plus/test";

import groupHas from "./tailwindGroupHas";

async function selectorFor(candidate: string) {
  const compiler = await compile(
    '@plugin "group-has"; @theme reference { --spacing: 0.25rem; } @tailwind utilities;',
    {
      loadModule: async () => ({ path: "", base: "", module: groupHas }),
    },
  );
  const css = compiler.build([candidate]);
  const rule = /^\s*([^@\s/][^{]*?) \{/m.exec(css);
  return rule?.[1]?.replace(/\.(?:\\.|[^\s\\])+$/, ".C") ?? null;
}

// Tailwind scans this file, so candidates are classes the app uses or are split to stay unseen.
it("ends each group-has form the app uses in the element's own class", async () => {
  expect(await selectorFor("group-has-checked:opacity-100")).toBe(
    ":where(.group):has(:checked) .C",
  );
  expect(
    await selectorFor("group-has-[[data-row-actions]_:focus-visible]/sidebar-title-line:opacity-0"),
  ).toBe(":where(.group\\/sidebar-title-line):has([data-row-actions] :focus-visible) .C");
  expect(
    await selectorFor(
      "group-has-data-[composer-banner-surface=attached]/composer-surface:shadow-none",
    ),
  ).toBe(':where(.group\\/composer-surface):has([data-composer-banner-surface="attached"]) .C');
  expect(
    await selectorFor(
      "group-not-has-[>[data-slot=composer-banner-icon],>[data-slot=composer-banner-actions]]/banner-row:pe-2",
    ),
  ).toBe(
    ":where(.group\\/banner-row):not(:has( > [data-slot=composer-banner-icon],  > [data-slot=composer-banner-actions])) .C",
  );
  expect(await selectorFor(["group-has-[.a_", "&", "]:flex"].join(""))).toBe(
    ":where(.group):has(.a *) .C",
  );
});
