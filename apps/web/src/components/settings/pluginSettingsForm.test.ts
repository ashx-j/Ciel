import { SecretProviderId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { nextProviderConfigWithFieldValue } from "./ProviderSettingsForm";
import { pluginSettingsForm, pluginSettingsPatch } from "./pluginSettingsForm";

const SCHEMA = {
  type: "object",
  properties: {
    token: { type: "string", format: "ciel-secret", enum: ["a"] },
    mode: { type: "string", enum: ["fast", "slow"], default: "slow" },
    level: { enum: [1, "1", 2] },
    retries: { type: "integer", minimum: 0, maximum: 5, default: 2 },
    hosts: { type: "array", items: { type: "string" } },
    verbose: { type: "boolean", default: true },
    name: { type: "string", title: "Name", maxLength: 3 },
  },
};

const fieldsOf = (schema: typeof SCHEMA) => {
  const form = pluginSettingsForm(schema);
  if (form.kind !== "fields") throw new Error(`expected fields, got ${form.kind}`);
  return new Map(form.fields.map((field) => [field.key, field]));
};

describe("pluginSettingsForm", () => {
  it("maps each property onto a field, a secret before its enum", () => {
    const fields = fieldsOf(SCHEMA);
    expect(
      [...fields.values()].map(({ key, control, label, secret, acceptsSecretReference }) => [
        key,
        control,
        label,
        secret === true,
        acceptsSecretReference === true,
      ]),
    ).toEqual([
      ["token", "password", "token", true, true],
      ["mode", "select", "mode", false, false],
      ["level", "select", "level", false, false],
      ["retries", "number", "retries", false, false],
      ["hosts", "list", "hosts", false, false],
      ["verbose", "switch", "verbose", false, false],
      ["name", "text", "Name", false, false],
    ]);
    expect(fields.get("mode")?.options?.map((option) => option.value)).toEqual([
      '"slow"',
      '"fast"',
    ]);
    expect(fields.get("verbose")?.defaultBooleanValue).toBe(true);
  });

  it("falls back to JSON for a schema the rows cannot draw", () => {
    expect(pluginSettingsForm(undefined).kind).toBe("none");
    expect(pluginSettingsForm({ type: "object", properties: {} }).kind).toBe("none");
    expect(pluginSettingsForm({ type: "array" }).kind).toBe("json");
    expect(
      pluginSettingsForm({ type: "object", properties: { nested: { type: "object" } } }).kind,
    ).toBe("json");
  });

  it("saves typed values: numbers, lists and select values apart from their text", () => {
    const fields = fieldsOf(SCHEMA);
    const level = fields.get("level")!;
    const retries = fields.get("retries")!;
    expect(nextProviderConfigWithFieldValue({}, level, "1")).toEqual({ level: 1 });
    expect(nextProviderConfigWithFieldValue({}, level, '"1"')).toEqual({ level: "1" });
    expect(nextProviderConfigWithFieldValue({ level: 2 }, level, "")).toBeUndefined();
    expect(nextProviderConfigWithFieldValue({}, retries, "3")).toEqual({ retries: 3 });
    // Out of range or not whole: refused, so the saved value stays.
    expect(nextProviderConfigWithFieldValue({ retries: 1 }, retries, "9")).toEqual({ retries: 1 });
    expect(nextProviderConfigWithFieldValue({ retries: 1 }, retries, "1.5")).toEqual({
      retries: 1,
    });
    expect(nextProviderConfigWithFieldValue({}, fields.get("hosts")!, " a \n\nb ")).toEqual({
      hosts: ["a", "b"],
    });
  });

  it("keeps a secret reference as the field's value", () => {
    const token = fieldsOf(SCHEMA).get("token")!;
    const reference = {
      provider: SecretProviderId.make("op"),
      reference: "vault/item/field",
    };
    expect(nextProviderConfigWithFieldValue({ token: "<redacted>" }, token, reference)).toEqual({
      token: reference,
    });
  });
});

describe("pluginSettingsPatch", () => {
  const saved = { token: "<redacted>", mode: "fast", hosts: ["a"] };

  it("sends only the changed keys, never the redaction marker", () => {
    expect(pluginSettingsPatch(saved, { ...saved, mode: "slow" })).toEqual({ mode: "slow" });
    expect(pluginSettingsPatch(saved, { ...saved, hosts: ["a"] })).toEqual({});
  });

  it("sends null for each removed key, so a reset goes back to the default", () => {
    expect(pluginSettingsPatch(saved, { token: "<redacted>", hosts: ["a"] })).toEqual({
      mode: null,
    });
    expect(pluginSettingsPatch(saved, undefined)).toEqual({ token: null, mode: null, hosts: null });
  });
});
