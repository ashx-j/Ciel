import type { WebPluginParts, WebPluginSlots } from "@ciel/plugin-sdk/web";
import type {
  ComposerContextId,
  ContextMenuItem,
  EnvironmentId,
  PLUGIN_COMMAND_PATTERN,
  UnknownContextRecord,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import type { ComponentType } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";

/** The plugin that registered a contribution, so its failures show on that plugin's row. */
export interface PluginOwner {
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly pluginName: string;
  /** Passes a failure on to the server, where agents' plugin tools see it. */
  readonly report?: (message: string) => void;
}

/**
 * One kind of contribution: values by key, with its own version, so a change to one kind wakes
 * only the atoms that read that kind.
 */
function keyed<Value>() {
  const entries = new Map<string, Value>();
  const version = Atom.make(0).pipe(Atom.keepAlive);
  return {
    entries,
    /** Reads the entries inside an atom, which then recomputes when they change. */
    read: (get: Atom.AtomContext) => {
      get(version);
      return entries;
    },
    set: (key: string, value: Value | undefined) => {
      if (value === undefined) entries.delete(key);
      else entries.set(key, value);
      appAtomRegistry.set(version, appAtomRegistry.get(version) + 1);
    },
  };
}

type Keyed<Value> = ReturnType<typeof keyed<Value>>;

/** Adds an entry a key can hold only once; returns the function that removes it. */
function addUnique<Entry>(kind: Keyed<Entry>, key: string, entry: Entry, what: string) {
  if (kind.entries.has(key)) throw new Error(`${what} is already registered.`);
  kind.set(key, entry);
  return () => {
    if (kind.entries.get(key) === entry) kind.set(key, undefined);
  };
}

/** Sets an entry over whatever the key held; removing it clears the key only while it is current. */
function addLatest<Entry>(kind: Keyed<Entry>, key: string, entry: Entry) {
  kind.set(key, entry);
  return () => {
    if (kind.entries.get(key) === entry) kind.set(key, undefined);
  };
}

/**
 * Adds one of several entries for a key, kept in the order they came; returns the function that
 * removes it, which brings back whichever entry the reader picks next. `pluginIdOf` refuses a
 * plugin claiming the key twice, a mistake in that plugin.
 */
function addClaim<Entry>(
  kind: Keyed<ReadonlyArray<Entry>>,
  key: string,
  entry: Entry,
  what: string,
  pluginIdOf?: (entry: Entry) => string,
) {
  const claims = kind.entries.get(key) ?? [];
  if (pluginIdOf !== undefined && claims.some((other) => pluginIdOf(other) === pluginIdOf(entry))) {
    throw new TypeError(`This plugin already registered ${what}.`);
  }
  kind.set(key, [...claims, entry]);
  return () => {
    const current = kind.entries.get(key) ?? [];
    if (!current.includes(entry)) return;
    const rest = current.filter((other) => other !== entry);
    kind.set(key, rest.length === 0 ? undefined : rest);
  };
}

/**
 * When plugins claim the same name, the one whose id sorts first gets it whatever order they
 * started in, as on the server; within one plugin, its newest claim wins.
 */
const firstById = <Entry>(claims: ReadonlyArray<Entry>, pluginIdOf: (entry: Entry) => string) =>
  claims.reduce<Entry | undefined>(
    (winner, claim) =>
      winner === undefined || pluginIdOf(claim) <= pluginIdOf(winner) ? claim : winner,
    undefined,
  );

/**
 * Hands back the previous list while it holds the same entries, so a change that doesn't touch a
 * reader's list doesn't re-render the reader.
 */
const stableList = <Entry>() => {
  let previous: ReadonlyArray<Entry> = [];
  return (next: ReadonlyArray<Entry>) => {
    if (next.length === previous.length && next.every((entry, i) => entry === previous[i])) {
      return previous;
    }
    previous = next;
    return next;
  };
};

const environmentList = <Entry extends { readonly environmentId: EnvironmentId }>(
  label: string,
  kind: Keyed<Entry>,
) =>
  Atom.family((environmentId: string) => {
    const stable = stableList<Entry>();
    return Atom.make((get) =>
      stable([...kind.read(get).values()].filter((entry) => entry.environmentId === environmentId)),
    ).pipe(Atom.withLabel(label));
  });

export const pluginContributionKey = (environmentId: EnvironmentId, pluginId: string) =>
  `${environmentId}\u0000${pluginId}`;

export interface PluginRightPanelEntry {
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly name: string;
  readonly title: string;
  readonly component: ComponentType<{ readonly threadId: string }>;
  readonly owner: PluginOwner;
}

const rightPanels = keyed<PluginRightPanelEntry>();

export const pluginRightPanelKey = (environmentId: EnvironmentId, pluginId: string, name: string) =>
  `${pluginContributionKey(environmentId, pluginId)}\u0000${name}`;

export const registerPluginRightPanel = (entry: PluginRightPanelEntry) =>
  addUnique(
    rightPanels,
    pluginRightPanelKey(entry.environmentId, entry.pluginId, entry.name),
    entry,
    `Right panel "${entry.name}"`,
  );

export const pluginRightPanelAtom = Atom.family((key: string) =>
  Atom.make((get) => rightPanels.read(get).get(key)),
);

export const pluginRightPanelsAtom = environmentList("web-plugin-right-panels", rightPanels);

export interface PluginSettingsPanelEntry {
  readonly component: ComponentType;
  readonly owner: PluginOwner;
}

const settingsPanels = keyed<PluginSettingsPanelEntry>();

/** The plugin's own settings panel, keyed by `pluginContributionKey`. */
export const pluginSettingsPanelAtom = Atom.family((key: string) =>
  Atom.make((get) => settingsPanels.read(get).get(key)),
);

/** Replaces a plugin's generated settings form; returns the function that removes it. */
export const registerPluginSettingsPanel = (entry: PluginSettingsPanelEntry) =>
  addLatest(
    settingsPanels,
    pluginContributionKey(entry.owner.environmentId, entry.owner.pluginId),
    entry,
  );

const webFailures = keyed<string>();

/** Records why a plugin's web half failed in this client; `undefined` clears it. */
export function setPluginWebFailure(
  environmentId: EnvironmentId,
  pluginId: string,
  message: string | undefined,
) {
  const key = pluginContributionKey(environmentId, pluginId);
  if (webFailures.entries.get(key) !== message) webFailures.set(key, message);
}

/** Why the plugin's web half failed in this client, keyed by `pluginContributionKey`. */
export const pluginWebFailureAtom = Atom.family((key: string) =>
  Atom.make((get) => webFailures.read(get).get(key)),
);

export interface PluginCommandEntry {
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly command: typeof PLUGIN_COMMAND_PATTERN.Type;
  readonly title: string;
  readonly keywords: ReadonlyArray<string>;
  readonly run: () => void;
}

const commands = keyed<PluginCommandEntry>();

/** Adds a command to the command palette and keybindings; returns the function that removes it. */
export const registerPluginCommand = (entry: PluginCommandEntry) =>
  addUnique(
    commands,
    `${entry.environmentId}\u0000${entry.command}`,
    entry,
    `Command "${entry.command}"`,
  );

export const pluginCommandsAtom = environmentList("web-plugin-commands", commands);

/** A plugin command's name for people, such as in Keybindings settings. */
export const pluginCommandLabel = (entry: PluginCommandEntry) =>
  `${entry.pluginName}: ${entry.title}`;

export interface PluginSlashCommandEntry {
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly name: string;
  readonly description: string;
  readonly run: (context: PluginThreadContext) => void;
}

const slashCommands = keyed<ReadonlyArray<PluginSlashCommandEntry>>();

/** Adds a command to the composer's `/` menu; returns the function that removes it. */
export const registerPluginSlashCommand = (entry: PluginSlashCommandEntry) =>
  addClaim(
    slashCommands,
    `${entry.environmentId}\u0000${entry.name}`,
    entry,
    `the slash command /${entry.name}`,
    (claim) => claim.pluginId,
  );

/** The environment's slash commands, each name given to the plugin whose id sorts first. */
export const pluginSlashCommandsAtom = Atom.family((environmentId: string) => {
  const stable = stableList<PluginSlashCommandEntry>();
  return Atom.make((get) =>
    stable(
      [...slashCommands.read(get).values()].flatMap((claims) => {
        const winner = firstById(claims, (claim) => claim.pluginId);
        return winner?.environmentId === environmentId ? [winner] : [];
      }),
    ),
  ).pipe(Atom.withLabel("web-plugin-slash-commands"));
});

export interface PluginBannerEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly pluginId: string;
  readonly variant: "info" | "success" | "warning" | "error";
  readonly title: string;
  readonly description?: string;
  readonly dismiss: () => void;
}

const banners = keyed<PluginBannerEntry>();

/** Shows a banner above the composer; returns the function that removes it. */
export const registerPluginBanner = (entry: PluginBannerEntry) =>
  addLatest(banners, `${entry.environmentId}\u0000${entry.key}`, entry);

export const pluginBannersAtom = environmentList("web-plugin-banners", banners);

export interface PluginToolRendererProps {
  readonly input: unknown;
  readonly output: string | null;
  readonly status: string;
}

export interface PluginToolRendererEntry {
  readonly environmentId: EnvironmentId;
  /** The MCP tool name agents see: `plg_<pluginId>_<tool>`. */
  readonly toolName: string;
  readonly component: ComponentType<PluginToolRendererProps>;
  readonly owner: PluginOwner;
}

const toolRenderers = keyed<PluginToolRendererEntry>();

export const pluginToolRendererKey = (environmentId: EnvironmentId, toolName: string) =>
  `${environmentId}\u0000${toolName}`;

export const registerPluginToolRenderer = (entry: PluginToolRendererEntry) =>
  addUnique(
    toolRenderers,
    pluginToolRendererKey(entry.environmentId, entry.toolName),
    entry,
    `A renderer for "${entry.toolName}"`,
  );

/**
 * The `plg_<pluginId>_<tool>` name inside a reported tool name: Codex reports it bare, Claude as
 * `mcp__<server>__plg_…` and ACP agents as `<server>.plg_…`. Undefined for other tools.
 */
export const pluginToolNameOf = (toolName: string | null | undefined) =>
  toolName?.match(/(?:^|__|\.)(plg_[a-z][a-z0-9-]*_[A-Za-z0-9_-]+)$/)?.[1];

/** The renderer for a plugin tool, keyed by `pluginToolRendererKey`. */
export const pluginToolRendererAtom = Atom.family((key: string) =>
  Atom.make((get) => toolRenderers.read(get).get(key)),
);

export interface PluginCodeBlockEntry {
  readonly component: ComponentType<{ readonly code: string }>;
  readonly owner: PluginOwner;
}

const codeBlocks = keyed<ReadonlyArray<PluginCodeBlockEntry>>();

/** Draws fenced code of `language` in chat messages; returns the function that removes it. */
export const registerPluginCodeBlock = (language: string, entry: PluginCodeBlockEntry) =>
  addClaim(
    codeBlocks,
    language,
    entry,
    `code blocks in ${language}`,
    (claim) => claim.owner.pluginId,
  );

const EMPTY_CODE_BLOCKS: ReadonlyMap<string, PluginCodeBlockEntry> = new Map();

const pluginCodeBlocksAtom = Atom.make((get): ReadonlyMap<string, PluginCodeBlockEntry> => {
  const claims = codeBlocks.read(get);
  if (claims.size === 0) return EMPTY_CODE_BLOCKS;
  return new Map(
    Array.from(claims, ([language, entries]) => [
      language,
      firstById(entries, (entry) => entry.owner.pluginId)!,
    ]),
  );
});

export type PluginPartName = keyof WebPluginParts;

/** A replaceable part's pieces. `original` is Ciel's own drawing, also drawn when the plugin's throws. */
export type PluginPartProps<Part extends PluginPartName> = WebPluginParts[Part];

export interface PluginReplacementEntry<Part extends PluginPartName> {
  readonly component: ComponentType<PluginPartProps<Part>>;
  readonly owner: PluginOwner;
}

// Each part keeps every replacement, so unloading the newest brings back the one before it.
const replacements: {
  readonly [Part in PluginPartName]: Keyed<ReadonlyArray<PluginReplacementEntry<Part>>>;
} = {
  "composer.controls": keyed(),
  "message.assistant": keyed(),
  "message.user": keyed(),
  "timeline.item": keyed(),
  "diff.view": keyed(),
  "app.pageFrame": keyed(),
  "app.sidebar": keyed(),
};

/** Draws `part` with a plugin's component; returns the function that removes it. */
export function registerPluginReplacement<Part extends PluginPartName>(
  part: Part,
  component: ComponentType<PluginPartProps<Part>>,
  owner: PluginOwner,
): () => void {
  if (!Object.hasOwn(replacements, part)) {
    throw new TypeError(`"${part}" is not a part plugins can replace.`);
  }
  return addClaim(replacements[part], part, { component, owner }, `a replacement for ${part}`);
}

export type PluginReplacements = {
  readonly [Part in PluginPartName]: PluginReplacementEntry<Part> | undefined;
};

const EMPTY_REPLACEMENTS: PluginReplacements = {
  "composer.controls": undefined,
  "message.assistant": undefined,
  "message.user": undefined,
  "timeline.item": undefined,
  "diff.view": undefined,
  "app.pageFrame": undefined,
  "app.sidebar": undefined,
};

// The plugin whose id sorts first wins, as for slash commands, so parallel loading can't change
// which one draws a part.
const pluginReplacementsAtom = Atom.make((get): PluginReplacements => {
  const winner = <Part extends PluginPartName>(part: Part) =>
    firstById(replacements[part].read(get).get(part) ?? [], (entry) => entry.owner.pluginId);
  const parts: PluginReplacements = {
    "composer.controls": winner("composer.controls"),
    "message.assistant": winner("message.assistant"),
    "message.user": winner("message.user"),
    "timeline.item": winner("timeline.item"),
    "diff.view": winner("diff.view"),
    "app.pageFrame": winner("app.pageFrame"),
    "app.sidebar": winner("app.sidebar"),
  };
  return Object.values(parts).every((entry) => entry === undefined) ? EMPTY_REPLACEMENTS : parts;
});

export type PluginSlotName = keyof WebPluginSlots;
export type PluginSlotProps<Slot extends PluginSlotName> = WebPluginSlots[Slot];

export interface PluginSlotEntry<Slot extends PluginSlotName> {
  /** Unique per slot. */
  readonly key: string;
  readonly component: ComponentType<PluginSlotProps<Slot>>;
  readonly owner: PluginOwner;
  /** Names the contribution for people when it fails, such as "Its button Wave". */
  readonly what: string;
}

// Each slot is one list under its own name, in the order plugins added to it.
const slots: {
  readonly [Slot in PluginSlotName]: Keyed<ReadonlyArray<PluginSlotEntry<Slot>>>;
} = {
  "thread.header": keyed(),
  "composer.buttons": keyed(),
  "message.actions": keyed(),
  "sidebar.sections": keyed(),
};

/** Draws a component in a slot; returns the function that removes it. */
export function registerPluginSlot<Slot extends PluginSlotName>(
  slot: Slot,
  entry: PluginSlotEntry<Slot>,
): () => void {
  if (!Object.hasOwn(slots, slot)) {
    throw new TypeError(`"${slot}" is not a place plugins can add to.`);
  }
  if (slots[slot].entries.get(slot)?.some((other) => other.key === entry.key)) {
    throw new Error(`"${entry.key}" is already in ${slot}.`);
  }
  return addClaim(slots[slot], slot, entry, `${entry.key} in ${slot}`);
}

export type PluginSlots = {
  readonly [Slot in PluginSlotName]: ReadonlyArray<PluginSlotEntry<Slot>>;
};

const EMPTY_SLOTS: PluginSlots = {
  "thread.header": [],
  "composer.buttons": [],
  "message.actions": [],
  "sidebar.sections": [],
};

const pluginSlotsAtom = Atom.make((get): PluginSlots => {
  // Each slot's list is the stored array itself, which changes only when that slot changes.
  const list = <Slot extends PluginSlotName>(slot: Slot) =>
    slots[slot].read(get).get(slot) ?? EMPTY_SLOTS[slot];
  const added: PluginSlots = {
    "thread.header": list("thread.header"),
    "composer.buttons": list("composer.buttons"),
    "message.actions": list("message.actions"),
    "sidebar.sections": list("sidebar.sections"),
  };
  return Object.values(added).every((entries) => entries.length === 0) ? EMPTY_SLOTS : added;
});

/** What a plugin action or command gets about where the user acted. */
export interface PluginThreadContext {
  readonly threadId: string | null;
  readonly projectId: string | null;
}

export interface PluginThreadMenuEntry {
  /** Unique per environment; the menu item's id. */
  readonly key: `plugin:${string}`;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly run: (context: { readonly threadId: string; readonly projectId: string | null }) => void;
  readonly owner: PluginOwner;
}

const threadMenuItems = keyed<PluginThreadMenuEntry>();

export const registerPluginThreadMenuItem = (entry: PluginThreadMenuEntry) =>
  addUnique(
    threadMenuItems,
    `${entry.environmentId}\u0000${entry.key}`,
    entry,
    `Menu item "${entry.key}"`,
  );

const pluginThreadMenuItemsAtom = environmentList("web-plugin-thread-menu-items", threadMenuItems);

/**
 * A thread menu with the items plugins of the thread's environment added, after Ciel's own. Read
 * when the menu opens, as the menu reads the thread.
 */
export function withPluginThreadMenuItems<Id extends string>(
  items: ReadonlyArray<ContextMenuItem<Id>>,
  environmentId: EnvironmentId,
): ReadonlyArray<ContextMenuItem<Id | `plugin:${string}`>> {
  const entries = appAtomRegistry.get(pluginThreadMenuItemsAtom(environmentId));
  if (entries.length === 0) return items;
  return [
    ...items,
    ...entries.map((entry, index) => ({
      id: entry.key,
      label: entry.title,
      ...(index === 0 ? { separatorBefore: true } : {}),
    })),
  ];
}

/** Runs the plugin item a thread menu returned; false when `menuId` is not a plugin item. */
export function runPluginThreadMenuItem(
  menuId: string,
  environmentId: EnvironmentId,
  context: { readonly threadId: string; readonly projectId: string | null },
): boolean {
  if (!menuId.startsWith("plugin:")) return false;
  threadMenuItems.entries.get(`${environmentId}\u0000${menuId}`)?.run(context);
  return true;
}

export interface PluginThreadBadge {
  readonly pluginId: string;
  readonly label: string;
  readonly tone: "info" | "success" | "warning" | "error";
}

const EMPTY_BADGES: ReadonlyArray<PluginThreadBadge> = [];
// Keyed by scoped thread key. A thread's array is replaced only when its own badges change, so
// sidebar rows of other threads keep the same value and do not re-render.
const threadBadges = keyed<ReadonlyArray<PluginThreadBadge>>();
// Flips only when the first badge appears or the last goes, since every row reads it.
const pluginBadgesShownAtom = Atom.make(false).pipe(Atom.keepAlive);

/** Sets or, with `null`, removes a plugin's badge on a thread. */
export function setPluginThreadBadge(
  threadKey: string,
  pluginId: string,
  badge: Omit<PluginThreadBadge, "pluginId"> | null,
) {
  const current = threadBadges.entries.get(threadKey) ?? EMPTY_BADGES;
  const existing = current.find((entry) => entry.pluginId === pluginId);
  // A plugin that refreshes the same badge on a timer must not re-render the row each time.
  if (
    badge === null
      ? existing === undefined
      : existing?.label === badge.label && existing.tone === badge.tone
  ) {
    return;
  }
  const next =
    badge === null
      ? current.filter((entry) => entry.pluginId !== pluginId)
      : existing === undefined
        ? [...current, { pluginId, ...badge }]
        : current.map((entry) => (entry === existing ? { pluginId, ...badge } : entry));
  threadBadges.set(threadKey, next.length === 0 ? undefined : next);
  const shown = threadBadges.entries.size > 0;
  if (appAtomRegistry.get(pluginBadgesShownAtom) !== shown) {
    appAtomRegistry.set(pluginBadgesShownAtom, shown);
  }
}

export const pluginThreadBadgesAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => threadBadges.read(get).get(threadKey) ?? EMPTY_BADGES),
);

export interface PluginPageEntry {
  readonly title: string;
  readonly component: ComponentType;
  readonly owner: PluginOwner;
}

// A stack per plugin id and page name, so the same plugin loaded twice keeps a page while one of
// them still has it.
const pages = keyed<ReadonlyArray<PluginPageEntry>>();

export const pluginPageKey = (pluginId: string, name: string) => `${pluginId}\u0000${name}`;

export const registerPluginPage = (key: string, entry: PluginPageEntry) =>
  addClaim(pages, key, entry, `the page ${key}`);

export const pluginPageAtom = Atom.family((key: string) =>
  Atom.make((get) => pages.read(get).get(key)?.at(-1)),
);

export interface PluginMentionItem {
  readonly key: string;
  /** Picking the item inserts a chip that refers to it by this id. */
  readonly contextId: ComposerContextId;
  readonly pluginName: string;
  readonly label: string;
  readonly description: string;
  readonly text: string;
}

/** The most `@` items one plugin offers; the rest are left out. */
export const PLUGIN_MENTION_ITEMS_MAX = 500;

// Keyed by environment and plugin; each plugin replaces its whole list at once.
const mentionItems = keyed<ReadonlyArray<PluginMentionItem>>();
// Rebuilt on each list change, so sending a message finds a chip's item without a scan.
let mentionItemsByContextId = new Map<string, PluginMentionItem>();

const sameMentionItems = (
  left: ReadonlyArray<PluginMentionItem>,
  right: ReadonlyArray<PluginMentionItem>,
) =>
  left.length === right.length &&
  left.every((item, i) => {
    const other = right[i]!;
    return (
      item.key === other.key &&
      item.label === other.label &&
      item.description === other.description &&
      item.text === other.text
    );
  });

/** Replaces a plugin's items in the composer's `@` menu; an empty list removes them. */
export function setPluginMentionItems(
  environmentId: EnvironmentId,
  pluginId: string,
  items: ReadonlyArray<PluginMentionItem>,
) {
  const key = pluginContributionKey(environmentId, pluginId);
  const current = mentionItems.entries.get(key);
  const kept = items.slice(0, PLUGIN_MENTION_ITEMS_MAX);
  // A plugin that offers the same items again leaves the composer alone.
  if (kept.length === 0 ? current === undefined : current && sameMentionItems(current, kept)) {
    return;
  }
  mentionItems.set(key, kept.length === 0 ? undefined : kept);
  mentionItemsByContextId = new Map(
    [...mentionItems.entries.values()].flat().map((item) => [item.contextId, item]),
  );
}

export const pluginMentionItemsAtom = Atom.family((environmentId: string) => {
  const stable = stableList<PluginMentionItem>();
  return Atom.make((get) =>
    stable(
      [...mentionItems.read(get).entries()]
        .filter(([key]) => key.startsWith(`${environmentId}\u0000`))
        .flatMap(([, items]) => items),
    ),
  ).pipe(Atom.withLabel("web-plugin-mention-items"));
});

/** The item a chip refers to, or undefined once its plugin removed it or unloaded. */
export const pluginMentionItemAtom = Atom.family((contextId: string) =>
  Atom.make((get) => {
    mentionItems.read(get);
    return mentionItemsByContextId.get(contextId);
  }),
);

/** The context kind of a plugin `@` item's chip. Clients without plugins treat it as unknown. */
export const PLUGIN_CONTEXT_KIND = "plugin";

const MENTION_TEXT_MAX_CHARS = 30_000;
// A chip's record holds at most 64,000 characters of JSON, and the rest of it is short.
const MENTION_TEXT_MAX_JSON_CHARS = 60_000;

/** Cuts an `@` item's text to fit its chip's record, where escapes such as ANSI codes grow. */
export function capPluginMentionText(text: string): string {
  let capped = text.slice(0, MENTION_TEXT_MAX_CHARS);
  // No character takes more than 6 when escaped, so most text needs no measuring.
  if (capped.length * 6 + 2 <= MENTION_TEXT_MAX_JSON_CHARS) return capped;
  for (let encoded = JSON.stringify(capped).length; encoded > MENTION_TEXT_MAX_JSON_CHARS;) {
    capped = capped.slice(
      0,
      Math.floor((capped.length * MENTION_TEXT_MAX_JSON_CHARS) / encoded) - 1,
    );
    encoded = JSON.stringify(capped).length;
  }
  return capped;
}

export const pluginMentionContextId = (
  environmentId: EnvironmentId,
  pluginId: string,
  itemId: string,
): ComposerContextId =>
  toKindScopedComposerContextId(PLUGIN_CONTEXT_KIND, `${environmentId}:${pluginId}:${itemId}`);

/**
 * Records for the plugin chips in a message or an answer, read when it is sent so the agent gets
 * each item's current text. A chip whose item is gone has no record and reaches the agent as
 * unavailable.
 */
export function pluginMentionContextRecords(prompt: string): UnknownContextRecord[] {
  if (mentionItemsByContextId.size === 0) return [];
  const records = new Map<string, UnknownContextRecord>();
  for (const reference of collectComposerContextReferences(prompt)) {
    if (reference.kind !== PLUGIN_CONTEXT_KIND || records.has(reference.contextId)) continue;
    const item = mentionItemsByContextId.get(reference.contextId);
    if (item === undefined) continue;
    records.set(reference.contextId, {
      version: 1,
      kind: PLUGIN_CONTEXT_KIND,
      contextId: item.contextId,
      label: reference.label,
      payload: { plugin: item.pluginName, text: item.text },
    });
  }
  return [...records.values()];
}

/**
 * What chat rows, the composer and code blocks read about plugins, through `PluginUiProvider`.
 * Each field keeps its identity until its own kind changes, and with no plugin loaded the whole
 * value is `EMPTY_PLUGIN_UI`, so a row costs a context read and builds nothing.
 */
export interface PluginUi {
  readonly parts: PluginReplacements;
  readonly slots: PluginSlots;
  readonly codeBlocks: ReadonlyMap<string, PluginCodeBlockEntry>;
  /** Whether any thread has a badge, so rows mount their badge reader only then. */
  readonly hasBadges: boolean;
}

export const EMPTY_PLUGIN_UI: PluginUi = {
  parts: EMPTY_REPLACEMENTS,
  slots: EMPTY_SLOTS,
  codeBlocks: EMPTY_CODE_BLOCKS,
  hasBadges: false,
};

export const pluginUiAtom = Atom.make((get): PluginUi => {
  const next: PluginUi = {
    parts: get(pluginReplacementsAtom),
    slots: get(pluginSlotsAtom),
    codeBlocks: get(pluginCodeBlocksAtom),
    hasBadges: get(pluginBadgesShownAtom),
  };
  return next.parts === EMPTY_PLUGIN_UI.parts &&
    next.slots === EMPTY_PLUGIN_UI.slots &&
    next.codeBlocks === EMPTY_PLUGIN_UI.codeBlocks &&
    !next.hasBadges
    ? EMPTY_PLUGIN_UI
    : next;
}).pipe(Atom.keepAlive, Atom.withLabel("web-plugin-ui"));
