import plugin from "tailwindcss/plugin";

// Tailwind's own `group-has-*` emits `.cls:is(:where(.group):has(ARG) *)`. Chrome then restyles
// every descendant of each element it checks `:has()` on, the whole app after any DOM change.
// Naming the element's own class instead keeps the restyle to the elements that use the variant.
// A named value this plugin doesn't list still falls back to Tailwind's version.
export default plugin(({ matchVariant }) => {
  const group = (modifier: string | null) =>
    modifier === null ? ":where(.group)" : `:where(.group\\/${modifier})`;
  matchVariant("group-has", (value, { modifier }) => `${group(modifier)}:has(${value}) &`, {
    values: { checked: ":checked" },
  });
  matchVariant(
    "group-has-data",
    (value, { modifier }) => `${group(modifier)}:has([data-${value}]) &`,
  );
  matchVariant(
    "group-not-has",
    (value, { modifier }) => `${group(modifier)}:not(:has(${value})) &`,
  );
});
