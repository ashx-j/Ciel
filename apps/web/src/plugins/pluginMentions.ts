import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
  type RankedSearchResult,
} from "@t3tools/shared/searchRanking";
import { Atom } from "effect/reactivity";

import type { ComposerCommandItem } from "../components/chat/ComposerCommandMenu";
import { pluginMentionItemsAtom, type PluginMentionItem } from "./pluginRegistry";

type PluginMentionMenuItem = Extract<ComposerCommandItem, { type: "plugin-mention" }>;

/** As many as the `@` menu shows, so a search keeps 8 items, not a sorted copy of every item. */
const PLUGIN_MENTION_LIMIT = 8;

const NO_MATCHES = { named: [], rest: [] } as const;

const scoreOf = (item: PluginMentionItem, query: string) => {
  const scores = [
    scoreQueryMatch({
      value: item.label.toLowerCase(),
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
    }),
    scoreQueryMatch({
      value: item.description.toLowerCase(),
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score) => score !== null);
  return scores.length === 0 ? null : Math.min(...scores);
};

/**
 * Plugin `@` items for a typed query, best match first. `named` holds those whose label starts
 * with the query, which the menu puts before files; the rest go after them.
 */
export function matchPluginMentionItems(
  items: ReadonlyArray<PluginMentionItem>,
  query: string,
): {
  readonly named: ReadonlyArray<PluginMentionMenuItem>;
  readonly rest: ReadonlyArray<PluginMentionMenuItem>;
} {
  const needle = normalizeSearchQuery(query);
  if (needle === "") return NO_MATCHES;
  const ranked: RankedSearchResult<PluginMentionItem>[] = [];
  items.forEach((item, index) => {
    const score = scoreOf(item, needle);
    if (score === null) return;
    // Equal matches show the newest first, as a plugin adds new items at the end.
    const tieBreaker = String(items.length - index).padStart(8, "0");
    insertRankedSearchResult(ranked, { item, score, tieBreaker }, PLUGIN_MENTION_LIMIT);
  });
  const named: PluginMentionMenuItem[] = [];
  const rest: PluginMentionMenuItem[] = [];
  for (const { item } of ranked) {
    (item.label.toLowerCase().startsWith(needle) ? named : rest).push({
      id: item.key,
      type: "plugin-mention",
      contextId: item.contextId,
      label: item.label,
      description: item.description ? `${item.description} · ${item.pluginName}` : item.pluginName,
    });
  }
  return { named, rest };
}

const NO_PLUGIN_MENTION_ITEMS = Atom.make<ReadonlyArray<PluginMentionItem>>([]);

/**
 * The environment's plugin `@` items matching `query`, or none while `query` is null. Only an
 * open `@` menu subscribes, so typing elsewhere never wakes the composer for plugin items.
 */
export function usePluginMentionMenuItems(environmentId: EnvironmentId, query: string | null) {
  const items = useAtomValue(
    query === null ? NO_PLUGIN_MENTION_ITEMS : pluginMentionItemsAtom(environmentId),
  );
  return query === null ? NO_MATCHES : matchPluginMentionItems(items, query);
}
