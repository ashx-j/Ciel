import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import type { ProviderSettingsFieldModel } from "./ProviderSettingsForm";

/**
 * The form for a JSON Schema settings object. `json` means the schema uses shapes the field rows
 * do not cover, so the settings are edited as JSON and the server validates them.
 */
export type PluginSettingsForm =
  | { readonly kind: "none" }
  | { readonly kind: "fields"; readonly fields: ReadonlyArray<ProviderSettingsFieldModel> }
  | { readonly kind: "json" };

const isRecord = (value: unknown): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOrUndefined = (value: unknown) => (typeof value === "string" ? value : undefined);
const numberOrUndefined = (value: unknown) => (typeof value === "number" ? value : undefined);
const isOption = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number";
const isJson = Schema.is(Schema.Json);

const defaultPlaceholder = (value: unknown, resolve: MessageResolver) =>
  isOption(value) ? resolve(msg("Default: {value}", { value: String(value) })) : undefined;

function acceptsNumber(property: Schema.JsonObject) {
  const minimum = numberOrUndefined(property.minimum);
  const maximum = numberOrUndefined(property.maximum);
  return (text: string) => {
    const value = Number(text.trim());
    return (
      text.trim() !== "" &&
      Number.isFinite(value) &&
      (property.type !== "integer" || Number.isInteger(value)) &&
      (minimum === undefined || value >= minimum) &&
      (maximum === undefined || value <= maximum)
    );
  };
}

function toField(
  key: string,
  property: Schema.Json,
  resolve: MessageResolver,
): ProviderSettingsFieldModel | undefined {
  if (!isRecord(property)) return undefined;
  const base = {
    key,
    label: stringOrUndefined(property.title) ?? key,
    description: stringOrUndefined(property.description),
    // An unsaved field is the plugin's default, so clearing one removes its key.
    clearWhenEmpty: "omit" as const,
  };
  // Before `enum`, as the server decides which fields its secret store keeps.
  if (property.type === "string" && property.format === "ciel-secret") {
    return { ...base, control: "password", secret: true, acceptsSecretReference: true };
  }
  if (Array.isArray(property.enum)) {
    const values = property.enum.filter(isOption);
    if (values.length === 0 || values.length !== property.enum.length) return undefined;
    const fallback = isOption(property.default) ? property.default : undefined;
    // The first option stands for an unsaved field: the default, or nothing when there is none.
    const first =
      fallback !== undefined && values.includes(fallback)
        ? {
            value: JSON.stringify(fallback),
            label: resolve(msg("{value} (default)", { value: String(fallback) })),
          }
        : { value: "", label: resolve(msg("Not set", { $context: "settings select option" })) };
    return {
      ...base,
      control: "select",
      jsonOptionValues: true,
      options: [
        first,
        ...values
          .filter((value) => value !== fallback)
          .map((value) => ({ value: JSON.stringify(value), label: String(value) })),
      ],
    };
  }
  switch (property.type) {
    case "string":
      return {
        ...base,
        control: "text",
        placeholder: defaultPlaceholder(property.default, resolve),
        accepts: (text) => {
          const maxLength = numberOrUndefined(property.maxLength);
          return maxLength === undefined || text.length <= maxLength;
        },
      };
    case "number":
    case "integer":
      return {
        ...base,
        control: "number",
        placeholder: defaultPlaceholder(property.default, resolve),
        accepts: acceptsNumber(property),
      };
    case "boolean":
      return {
        ...base,
        control: "switch",
        defaultBooleanValue: typeof property.default === "boolean" ? property.default : false,
      };
    case "array": {
      const items = property.items;
      if (!isRecord(items) || items.type !== "string" || items.enum !== undefined) return undefined;
      const fallback = Array.isArray(property.default)
        ? property.default.filter((value) => typeof value === "string")
        : [];
      return {
        ...base,
        control: "list",
        placeholder:
          fallback.length === 0
            ? resolve(msg("One value per line"))
            : resolve(
                msg("One value per line. Default: {values}", { values: fallback.join(", ") }),
              ),
      };
    }
    default:
      return undefined;
  }
}

/** Derives the settings rows from a plugin's or plugin driver's `settingsSchema`. */
export function pluginSettingsForm(
  schema: Schema.JsonObject | undefined,
  resolve: MessageResolver = m,
): PluginSettingsForm {
  if (schema === undefined) return { kind: "none" };
  if (schema.type !== "object" || !isRecord(schema.properties)) return { kind: "json" };
  const fields: Array<ProviderSettingsFieldModel> = [];
  for (const [key, property] of Object.entries(schema.properties)) {
    const field = toField(key, property, resolve);
    if (field === undefined) return { kind: "json" };
    fields.push(field);
  }
  return fields.length === 0 ? { kind: "none" } : { kind: "fields", fields };
}

/**
 * The keys `next` changed from `previous`, with `null` for each it removed. Unchanged keys stay
 * out, so a secret's redaction marker is never sent back and a save touches only its own field.
 */
export function pluginSettingsPatch(
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>> | undefined,
): Schema.JsonObject {
  const after = next ?? {};
  const patch: Record<string, Schema.Json> = {};
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(after, key)) patch[key] = null;
  }
  for (const [key, value] of Object.entries(after)) {
    if (isJson(value) && !Equal.equals(previous[key], value)) patch[key] = value;
  }
  return patch;
}
