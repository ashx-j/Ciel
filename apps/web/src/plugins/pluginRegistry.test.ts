import { EnvironmentId } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  capPluginMentionText,
  EMPTY_PLUGIN_UI,
  PLUGIN_CONTEXT_KIND,
  pluginBannersAtom,
  pluginCommandsAtom,
  pluginMentionContextId,
  pluginMentionContextRecords,
  pluginMentionItemsAtom,
  pluginSlashCommandsAtom,
  pluginUiAtom,
  registerPluginBanner,
  registerPluginCommand,
  registerPluginReplacement,
  registerPluginSlashCommand,
  registerPluginSlot,
  setPluginMentionItems,
  setPluginThreadBadge,
  type PluginSlotName,
  type PluginPartName,
} from "./pluginRegistry";

const environmentId = EnvironmentId.make("environment:plugin-registry");
const owner = (pluginId: string) => ({ environmentId, pluginId, pluginName: pluginId });
const disposable = (dispose: () => void) => ({ [Symbol.dispose]: dispose });

const command = (pluginId: string) => ({
  environmentId,
  pluginId,
  pluginName: pluginId,
  command: `plugin.${pluginId}.open` as const,
  title: "Open",
  keywords: [],
  run: () => undefined,
});

const slashCommand = (pluginId: string) => ({
  environmentId,
  pluginId,
  pluginName: pluginId,
  name: "notes",
  description: pluginId,
  run: () => undefined,
});

describe("the plugin registry", () => {
  it("builds nothing for rows while no plugin draws into them", () => {
    using _command = disposable(registerPluginCommand(command("notes")));
    using _banner = disposable(
      registerPluginBanner({
        key: "notes:1",
        environmentId,
        pluginId: "notes",
        variant: "info",
        title: "Saved",
        dismiss: () => undefined,
      }),
    );
    expect(appAtomRegistry.get(pluginUiAtom)).toBe(EMPTY_PLUGIN_UI);
  });

  it("refuses a command a plugin registers twice", () => {
    using _first = disposable(registerPluginCommand(command("notes")));
    expect(() => registerPluginCommand(command("notes"))).toThrow("already registered");
  });

  it("keeps each kind's readers asleep when another kind changes", () => {
    using _command = disposable(registerPluginCommand(command("notes")));
    const commands = appAtomRegistry.get(pluginCommandsAtom(environmentId));
    const slashCommands = appAtomRegistry.get(pluginSlashCommandsAtom(environmentId));
    const hideBanner = registerPluginBanner({
      key: "notes:1",
      environmentId,
      pluginId: "notes",
      variant: "info",
      title: "Saved",
      dismiss: () => undefined,
    });
    setPluginMentionItems(environmentId, "notes", [
      {
        key: "plugin-mention:notes:1",
        contextId: pluginMentionContextId(environmentId, "notes", "1"),
        pluginName: "notes",
        label: "First",
        description: "",
        text: "first",
      },
    ]);

    expect(appAtomRegistry.get(pluginBannersAtom(environmentId))).toHaveLength(1);
    expect(appAtomRegistry.get(pluginCommandsAtom(environmentId))).toBe(commands);
    expect(appAtomRegistry.get(pluginSlashCommandsAtom(environmentId))).toBe(slashCommands);
    hideBanner();
    setPluginMentionItems(environmentId, "notes", []);
  });

  it("leaves the composer alone when a plugin offers its over-long `@` list again", () => {
    const items = () =>
      Array.from({ length: 501 }, (_, index) => ({
        key: `plugin-mention:notes:${index}`,
        contextId: pluginMentionContextId(environmentId, "notes", String(index)),
        pluginName: "notes",
        label: `Note ${index}`,
        description: "",
        text: "text",
      }));
    using _items = disposable(() => setPluginMentionItems(environmentId, "notes", []));
    setPluginMentionItems(environmentId, "notes", items());
    const shown = appAtomRegistry.get(pluginMentionItemsAtom(environmentId));
    expect(shown).toHaveLength(500);

    setPluginMentionItems(environmentId, "notes", items());
    expect(appAtomRegistry.get(pluginMentionItemsAtom(environmentId))).toBe(shown);
  });

  it("gives a slash command to the plugin whose id sorts first, and back when it leaves", () => {
    using _second = disposable(registerPluginSlashCommand(slashCommand("second")));
    const removeFirst = registerPluginSlashCommand(slashCommand("first"));
    const owners = () =>
      appAtomRegistry.get(pluginSlashCommandsAtom(environmentId)).map((entry) => entry.pluginId);

    expect(owners()).toEqual(["first"]);
    expect(() => registerPluginSlashCommand(slashCommand("first"))).toThrow("already registered");
    removeFirst();
    expect(owners()).toEqual(["second"]);
  });

  it("brings back the replacement before one that unloads", () => {
    const first = () => null;
    const second = () => null;
    using _first = disposable(registerPluginReplacement("message.user", first, owner("restyle")));
    const removeSecond = registerPluginReplacement("message.user", second, owner("restyle"));
    using _later = disposable(
      registerPluginReplacement("message.user", () => null, owner("zz-later")),
    );
    const drawn = () => appAtomRegistry.get(pluginUiAtom).parts["message.user"]?.component;

    expect(drawn()).toBe(second);
    removeSecond();
    expect(drawn()).toBe(first);
  });

  it("lists what plugins add to a slot and refuses one key twice", () => {
    const entry = { key: "notes:wave", component: () => null, owner: owner("notes"), what: "x" };
    using _added = disposable(registerPluginSlot("thread.header", entry));

    expect(appAtomRegistry.get(pluginUiAtom).slots["thread.header"]).toEqual([entry]);
    expect(appAtomRegistry.get(pluginUiAtom).slots["message.actions"]).toEqual([]);
    expect(() => registerPluginSlot("thread.header", entry)).toThrow("already in thread.header");
  });

  it("names slots apart from replaceable parts", () => {
    const slots = Object.keys(EMPTY_PLUGIN_UI.slots) as ReadonlyArray<PluginSlotName>;
    const parts = Object.keys(EMPTY_PLUGIN_UI.parts) as ReadonlyArray<PluginPartName>;
    expect(slots.filter((slot) => (parts as ReadonlyArray<string>).includes(slot))).toEqual([]);
  });

  it("tells rows about badges only when the first appears and the last goes", () => {
    setPluginThreadBadge("thread-a", "flags", { label: "Review", tone: "warning" });
    const withBadge = appAtomRegistry.get(pluginUiAtom);
    setPluginThreadBadge("thread-b", "flags", { label: "Done", tone: "success" });

    expect(withBadge.hasBadges).toBe(true);
    expect(appAtomRegistry.get(pluginUiAtom)).toBe(withBadge);
    setPluginThreadBadge("thread-a", "flags", null);
    setPluginThreadBadge("thread-b", "flags", null);
    expect(appAtomRegistry.get(pluginUiAtom)).toBe(EMPTY_PLUGIN_UI);
  });

  it("sends each chip with its item's current text and leaves out chips whose item is gone", () => {
    const contextId = pluginMentionContextId(environmentId, "notes", "1");
    const chip = formatComposerContextReference({
      kind: PLUGIN_CONTEXT_KIND,
      contextId,
      label: "First note",
    });
    const goneChip = formatComposerContextReference({
      kind: PLUGIN_CONTEXT_KIND,
      contextId: pluginMentionContextId(environmentId, "notes", "gone"),
      label: "Gone",
    });
    const item = {
      key: "plugin-mention:notes:1",
      contextId,
      pluginName: "Notes",
      label: "First note",
      description: "",
      text: "old text",
    };
    setPluginMentionItems(environmentId, "notes", [item]);
    setPluginMentionItems(environmentId, "notes", [{ ...item, text: "new text" }]);

    expect(pluginMentionContextRecords(`see ${chip} and ${chip}, ${goneChip}`)).toEqual([
      {
        version: 1,
        kind: PLUGIN_CONTEXT_KIND,
        contextId,
        label: "First note",
        payload: { plugin: "Notes", text: "new text" },
      },
    ]);
    setPluginMentionItems(environmentId, "notes", []);
    expect(pluginMentionContextRecords(chip)).toEqual([]);
    // Control characters grow sixfold as JSON, so text within the character cap can overflow it.
    const codes = capPluginMentionText("\u0001".repeat(30_000));
    expect(JSON.stringify({ plugin: "Notes", text: codes }).length).toBeLessThanOrEqual(64_000);
  });
});
