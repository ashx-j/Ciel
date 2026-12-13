import {
  type EnvironmentId,
  isSecretReference,
  type PluginFailureStage,
  type PluginState,
  type SecretProviderId,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** A machine whose plugins the page shows. */
export interface PluginTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** A plugin as one machine in view has it. */
export interface PluginCopy extends PluginTarget {
  readonly plugin: PluginState;
}

/** What the page does to plugins; each maps to the command whose scopes it needs. */
export const PLUGIN_ACTIONS = [
  "enable",
  "reload",
  "update",
  "install",
  "remove",
  "settings",
  "checkUpdates",
  "agentTools",
  "rescan",
] as const;
export type PluginAction = (typeof PLUGIN_ACTIONS)[number];

/** Per machine, the actions its session allows. A machine missing here allows none. */
export type PluginPermissions = ReadonlyMap<EnvironmentId, ReadonlySet<PluginAction>>;

/**
 * The copies whose machine allows `action`, and the ones it skips. Machines differ: a guest on one
 * can still be the owner on another, so a bulk change goes to the machines that allow it.
 */
export function pluginActionTargets<Copy extends PluginTarget>(
  copies: ReadonlyArray<Copy>,
  permissions: PluginPermissions,
  action: PluginAction,
): { readonly eligible: ReadonlyArray<Copy>; readonly refused: ReadonlyArray<Copy> } {
  const allows = (copy: Copy) => permissions.get(copy.environmentId)?.has(action) === true;
  return { eligible: copies.filter(allows), refused: copies.filter((copy) => !allows(copy)) };
}

/**
 * The copies whose machine has the secret provider of every reference `patch` sets, and the ones
 * it skips. A reference names a provider of the machine it was picked on.
 */
export function secretReferenceTargets<Copy extends PluginTarget>(
  copies: ReadonlyArray<Copy>,
  patch: Readonly<Record<string, unknown>>,
  hasProvider: (copy: Copy, provider: SecretProviderId) => boolean,
): { readonly eligible: ReadonlyArray<Copy>; readonly refused: ReadonlyArray<Copy> } {
  const providers = Object.values(patch).flatMap((value) =>
    isSecretReference(value) ? [value.provider] : [],
  );
  const reads = (copy: Copy) => providers.every((provider) => hasProvider(copy, provider));
  return { eligible: copies.filter(reads), refused: copies.filter((copy) => !reads(copy)) };
}

const FAILURE_LINES: Readonly<Record<PluginFailureStage, string>> = {
  discovery: msg("Not found: {reason}"),
  manifest: msg("Invalid manifest: {reason}"),
  compatibility: msg("Incompatible: {reason}"),
  load: msg("Failed to load: {reason}"),
  activate: msg("Failed to start: {reason}"),
  crash: msg("Turned off after it stopped the server: {reason}"),
  skipped: msg("Not started: {reason}"),
};

/**
 * Copies of a plugin on different machines share a row. A copy that failed discovery keeps its
 * own. One that another copy with its id shadows is `shadowed`: actions send only the id, so they
 * would reach the copy that is used instead.
 */
export function pluginRows<Copy extends PluginCopy>(copies: ReadonlyArray<Copy>) {
  const rows = new Map<
    string,
    { readonly first: Copy; readonly copies: Array<Copy>; readonly shadowed: boolean }
  >();
  copies.forEach((copy, index) => {
    const failedDiscovery = copy.plugin.failure?.stage === "discovery";
    const key = failedDiscovery
      ? `${copy.environmentId}:${index}`
      : `${copy.plugin.id}:${copy.plugin.source}`;
    const shadowed =
      failedDiscovery &&
      copies.some(
        (other) =>
          other !== copy &&
          other.environmentId === copy.environmentId &&
          other.plugin.id === copy.plugin.id,
      );
    const row = rows.get(key);
    if (row === undefined) rows.set(key, { first: copy, copies: [copy], shadowed });
    else row.copies.push(copy);
  });
  return Array.from(rows, ([key, row]) => ({ key, ...row }));
}

/**
 * What went wrong with a row's copies: each machine's failure, its server code's failure and the
 * web failure its clients reported, plus `localWebFailure`, this app's own, when it says more.
 */
export function pluginProblems(input: {
  readonly copies: ReadonlyArray<PluginCopy>;
  readonly labelled: boolean;
  readonly shadowed: boolean;
  readonly localWebFailure: string | undefined;
  readonly resolve?: MessageResolver;
}): ReadonlyArray<string> {
  const resolve = input.resolve ?? m;
  const on = (copy: PluginTarget, problem: string) =>
    input.labelled
      ? resolve(msg("{machine}: {problem}", { machine: copy.label, problem }))
      : problem;
  const serverWebFailures = new Set(input.copies.map((copy) => copy.plugin.webFailure));
  return [
    ...input.copies.flatMap((copy) => {
      const { failure, serverFailure, webFailure } = copy.plugin;
      return [
        ...(failure === undefined
          ? []
          : [
              on(
                copy,
                input.shadowed
                  ? resolve(msg("Not used: {reason}", { reason: failure.message }))
                  : resolve(FAILURE_LINES[failure.stage], { reason: failure.message }),
              ),
            ]),
        ...(serverFailure === undefined
          ? []
          : [on(copy, resolve(msg("Failed while running: {reason}", { reason: serverFailure })))]),
        ...(webFailure === undefined
          ? []
          : [on(copy, resolve(msg("Web part failed: {reason}", { reason: webFailure })))]),
      ];
    }),
    ...(input.localWebFailure === undefined || serverWebFailures.has(input.localWebFailure)
      ? []
      : [resolve(msg("Web part failed in this app: {reason}", { reason: input.localWebFailure }))]),
  ];
}

/** A git commit is shown short. */
export const updateLabel = (version: string) =>
  /^[0-9a-f]{40,64}$/.test(version) ? version.slice(0, 7) : version;
