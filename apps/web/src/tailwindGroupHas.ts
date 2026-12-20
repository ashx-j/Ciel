import plugin from "tailwindcss/plugin";

// The static variants Tailwind 4.3.3's own `has-*` accepts, each with the selector it puts inside
// `:has()`. `group-has-hover` also needs a media query, so it is registered on its own below.
const hasSelectors: Record<string, string> = {
  first: ":first-child",
  last: ":last-child",
  only: ":only-child",
  odd: ":nth-child(odd)",
  even: ":nth-child(even)",
  "first-of-type": ":first-of-type",
  "last-of-type": ":last-of-type",
  "only-of-type": ":only-of-type",
  visited: ":visited",
  target: ":target",
  open: ":is([open], :popover-open, :open)",
  default: ":default",
  checked: ":checked",
  indeterminate: ":indeterminate",
  "placeholder-shown": ":placeholder-shown",
  autofill: ":autofill",
  optional: ":optional",
  required: ":required",
  valid: ":valid",
  invalid: ":invalid",
  "user-valid": ":user-valid",
  "user-invalid": ":user-invalid",
  "in-range": ":in-range",
  "out-of-range": ":out-of-range",
  "read-only": ":read-only",
  empty: ":empty",
  "focus-within": ":focus-within",
  focus: ":focus",
  "focus-visible": ":focus-visible",
  active: ":active",
  enabled: ":enabled",
  disabled: ":disabled",
  inert: ":is([inert], [inert] *)",
  ltr: ':where(:dir(ltr), [dir="ltr"], [dir="ltr"] *)',
  rtl: ':where(:dir(rtl), [dir="rtl"], [dir="rtl"] *)',
};

// Quotes the value as Tailwind's `data-*` variant does, keeping an `i` or `s` flag outside the
// quotes. `a=b c` is not a valid selector, `a="b c"` is.
function quoteAttributeValue(attribute: string) {
  const equals = attribute.indexOf("=");
  if (equals === -1) return attribute;
  const name = attribute.slice(0, equals);
  const value = attribute.slice(equals + 1).trim();
  if (value.startsWith('"') || value.startsWith("'")) return attribute;
  const flag = /^(.+) ([iIsS])$/.exec(value);
  return flag === null ? `${name}="${value}"` : `${name}="${flag[1]}" ${flag[2]}`;
}

// Tailwind's `group-has-*` ends in `*`, so Chrome restyles every descendant of a `:has()` group
// after any DOM change. These name the element's own class. A named value not in `hasSelectors`
// generates nothing, and data attributes need `group-has-data-[name]`. These sort after every core
// variant, so on a specificity tie they beat `hover:` or `dark:`, which Tailwind's own would not.
export default plugin(({ matchVariant }) => {
  const group = (modifier: string | null) =>
    modifier === null ? ":where(.group)" : `:where(.group\\/${modifier})`;
  // Inside the value, `&` stands for any element, as in Tailwind's own `has-*`.
  const groupHas = (selector: string, modifier: string | null) =>
    `${group(modifier)}:has(${selector.replaceAll("&", "*")}) &`;
  const groupNotHas = (selector: string, modifier: string | null) =>
    `${group(modifier)}:not(:has(${selector.replaceAll("&", "*")})) &`;

  matchVariant("group-has", (value, { modifier }) => groupHas(value, modifier), {
    values: hasSelectors,
  });
  matchVariant("group-has-data", (value, { modifier }) =>
    groupHas(`[data-${quoteAttributeValue(value)}]`, modifier),
  );
  matchVariant("group-not-has", (value, { modifier }) => groupNotHas(value, modifier), {
    values: hasSelectors,
  });
  // Registered last so the variants above keep their order in the built CSS. Tailwind generates
  // nothing for `group-not-has-hover`, so this plugin doesn't register it.
  matchVariant(
    "group-has-hover",
    (value, { modifier }) => `@media (hover: hover) { ${groupHas(value, modifier)} }`,
    { values: { DEFAULT: ":hover" } },
  );
});
