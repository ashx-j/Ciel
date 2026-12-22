import {
  type ModelCapabilities,
  type RuntimeMode,
  type ServerProviderAuth,
  type ServerProviderModel,
  ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  buildSelectOptionDescriptor,
  buildServerProvider,
  isCommandMissingCause,
  providerModelsFromSettings,
  providerProbeEnvironment,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { CIELR_ROUTES, type CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";
import { CIELR_WIRE_VERSION } from "../wire.ts";
import {
  CIELR_PATH_ENV,
  type CielrBinary,
  cielrEnvironment,
  describeCielrBinary,
  describeMissingCielrOverrides,
  resolveCielrBinary,
  runCielrCommand,
} from "./binary.ts";

const CIELR_SUPPORTED_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const satisfies ReadonlyArray<RuntimeMode>;

const CIELR_STATUS_TIMEOUT_MS = 5_000;
const CIELR_REFRESH_TIMEOUT_MS = 60_000;
export const CIELR_SIGNED_OUT_REFRESH_INTERVAL_MS = 30 * 60_000;
export const CIELR_FAILED_REFRESH_RETRY_MS = 5 * 60_000;

const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const CielrStatusModel = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  default: Schema.optional(Schema.Boolean),
  contextWindow: Schema.optional(Schema.Number),
  efforts: Schema.optional(Schema.Array(Schema.String)),
  defaultEffort: Schema.optional(Schema.String),
});

/** The fields of `cielr status --json` Ciel reads. Unknown fields are ignored. */
const CielrStatusDocument = Schema.Struct({
  name: Schema.String,
  version: Schema.optional(Schema.String),
  wireVersion: Schema.optional(Schema.Number),
  label: Schema.optional(Schema.String),
  state: Schema.String,
  detail: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(CielrStatusModel)),
  // Decoded on its own, so a usage block Ciel cannot read leaves only usage unknown.
  usageLimits: Schema.optional(Schema.Unknown),
});
type CielrStatusDocument = typeof CielrStatusDocument.Type;

/** `usageLimits` is Ciel's own shape; `externalUsage` is set on the ChatGPT route only. */
const usageFields = ServerProviderUsageLimits.fields;
const CielrUsageLimits = Schema.Struct({
  checkedAt: usageFields.checkedAt,
  windows: usageFields.windows,
  externalUsage: usageFields.externalUsage,
});

const decodeName = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
);
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(CielrStatusDocument));
const decodeUsageLimits = Schema.decodeUnknownOption(CielrUsageLimits);

export type CielrState = "ready" | "uninitialized" | "signed_out" | "unavailable";

/** One reading of cielR's status, as Ciel shows it. */
export interface CielrStatusReading {
  readonly snapshot: ServerProviderDraft;
  /** cielR's state for the route; undefined when no status document was read. */
  readonly state: CielrState | undefined;
  readonly contextWindows: ReadonlyMap<string, number>;
  /** What went wrong when the check failed, without the sentence on which cielr runs. */
  readonly failure?: string;
}

function presentation(route: CielrRoute) {
  return {
    displayName: CIELR_ROUTES[route].label,
    showInteractionModeToggle: true,
    reportsContextWindow: true,
    supportsConversationRollback: true,
    supportedRuntimeModes: CIELR_SUPPORTED_RUNTIME_MODES,
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function sentences(...parts: ReadonlyArray<string | undefined>): string {
  return parts.flatMap((part) => (part ? [part.trim()] : [])).join(" ");
}

function modelFromStatus(model: typeof CielrStatusModel.Type): ServerProviderModel {
  const efforts = model.efforts ?? [];
  return {
    slug: model.id,
    name: nonEmpty(model.label) ?? model.id,
    isCustom: false,
    ...(model.default === true ? { isDefault: true } : {}),
    capabilities:
      efforts.length === 0
        ? EMPTY_CAPABILITIES
        : createModelCapabilities({
            optionDescriptors: [
              buildSelectOptionDescriptor({
                id: "reasoningEffort",
                label: "Reasoning",
                options: efforts.map((effort) => ({
                  value: effort,
                  label: EFFORT_LABELS[effort] ?? effort,
                  ...(effort === model.defaultEffort ? { isDefault: true } : {}),
                })),
              }),
            ],
          }),
  };
}

function usageLimitsFromStatus(value: unknown): ServerProviderUsageLimits | undefined {
  return Option.getOrUndefined(decodeUsageLimits(value));
}

function knownState(state: string): CielrState {
  return state === "ready" || state === "uninitialized" || state === "signed_out"
    ? state
    : "unavailable";
}

function stateProbe(
  route: CielrRoute,
  document: CielrStatusDocument,
  binarySentence: string,
): Pick<ProviderProbeResult, "status" | "auth" | "message"> {
  const detail = nonEmpty(document.detail);
  const label = nonEmpty(document.label);
  switch (knownState(document.state)) {
    case "ready":
      return {
        status: "ready",
        auth: { status: "authenticated", ...(label ? { label } : {}) } satisfies ServerProviderAuth,
        message: binarySentence,
      };
    case "uninitialized":
      return {
        status: "warning",
        auth: { status: "unknown" },
        message: sentences(detail ?? "cielR has not checked this route yet.", binarySentence),
      };
    case "signed_out":
      return {
        status: "error",
        auth: { status: "unauthenticated" },
        message: sentences(detail ?? `Signed out. Run \`cielr login ${route}\`.`, binarySentence),
      };
    case "unavailable":
      return {
        status: "error",
        auth: { status: "unknown" },
        message: sentences(
          detail ?? `cielR reports the ${route} route as unavailable.`,
          binarySentence,
        ),
      };
  }
}

/** Maps the output of a `cielr status --json` that exited 0. Pure, for tests. */
export function cielrStatusReading(input: {
  readonly route: CielrRoute;
  readonly stdout: string;
  readonly binary: CielrBinary;
  readonly settings: Pick<CielrSettings, "enabled" | "customModels">;
  readonly checkedAt: string;
}): CielrStatusReading {
  const { route, binary, settings, checkedAt } = input;
  const binarySentence = describeCielrBinary(binary);
  const failed = (
    failure: string,
    where: string | undefined,
    version: string | null = null,
  ): CielrStatusReading => ({
    snapshot: buildServerProvider({
      presentation: presentation(route),
      enabled: settings.enabled,
      checkedAt,
      models: [],
      probe: {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: sentences(failure, where),
      },
    }),
    state: undefined,
    contextWindows: new Map(),
    failure,
  });

  const unreadable = () => failed("Ciel could not read cielR's status document.", binarySentence);
  // Only a document whose `name` reads as another program's is a foreign cielr.
  const name = decodeName(input.stdout);
  if (Option.isNone(name)) return unreadable();
  if (name.value.name !== "cielr") {
    const where = binary.source === "path" ? "on PATH" : `at ${binary.command}`;
    return failed(
      `Another program named cielr was found ${where}. It is not cielR, so Ciel does not run it.`,
      describeMissingCielrOverrides(binary),
    );
  }
  const decoded = decodeDocument(input.stdout);
  if (Option.isNone(decoded)) return unreadable();
  const document = decoded.value;
  const version = nonEmpty(document.version) ?? null;
  if (document.wireVersion !== CIELR_WIRE_VERSION) {
    const found =
      document.wireVersion === undefined
        ? "does not name its wire version"
        : `speaks wire version ${document.wireVersion}`;
    return failed(
      `This cielr ${found}, and this Ciel build speaks version ${CIELR_WIRE_VERSION}.`,
      binarySentence,
      version,
    );
  }

  const state = knownState(document.state);
  const statusModels = state === "ready" ? (document.models ?? []) : [];
  const usageLimits = usageLimitsFromStatus(document.usageLimits);
  return {
    snapshot: buildServerProvider({
      presentation: presentation(route),
      enabled: settings.enabled,
      checkedAt,
      // A route that is not ready offers no models for new threads, not even custom ones.
      models:
        state === "ready"
          ? providerModelsFromSettings(
              statusModels.map(modelFromStatus),
              settings.customModels,
              EMPTY_CAPABILITIES,
            )
          : [],
      probe: {
        installed: true,
        version,
        ...stateProbe(route, document, binarySentence),
        ...(usageLimits === undefined ? {} : { usageLimits }),
      },
    }),
    state,
    contextWindows: new Map(
      statusModels.flatMap((model) =>
        model.contextWindow !== undefined &&
        Number.isSafeInteger(model.contextWindow) &&
        model.contextWindow > 0
          ? [[model.id, model.contextWindow] as const]
          : [],
      ),
    ),
  };
}

/** What the status checker remembers between checks, for the `--refresh` rules. */
export interface CielrRefreshMemory {
  /** True once a refresh ran, whatever its result; cleared when a state other than `uninitialized` is read. */
  readonly refreshedUninitialized: boolean;
  readonly lastRefreshAt: number | undefined;
  /** Why the last refresh failed; cleared by a refresh that works or a read of another state. */
  readonly lastRefreshFailure: string | undefined;
}

/**
 * Whether a timer check that read `state` from the cache runs `--refresh`. For `uninitialized`:
 * once, then at most every 5 minutes while the refresh fails. For `signed_out`: at most every 30
 * minutes, since the user may sign in with Claude Code's own command. Every other refresh comes
 * from the `refreshModels` hook.
 */
export function cielrNeedsRefresh(
  state: CielrState | undefined,
  memory: CielrRefreshMemory,
  now: number,
): boolean {
  const refreshedWithin = (interval: number) =>
    memory.lastRefreshAt !== undefined && now - memory.lastRefreshAt < interval;
  switch (state) {
    case "uninitialized":
      return (
        !memory.refreshedUninitialized ||
        (memory.lastRefreshFailure !== undefined && !refreshedWithin(CIELR_FAILED_REFRESH_RETRY_MS))
      );
    case "signed_out":
      return !refreshedWithin(CIELR_SIGNED_OUT_REFRESH_INTERVAL_MS);
    default:
      return false;
  }
}

export function initialCielrSnapshot(
  route: CielrRoute,
  settings: Pick<CielrSettings, "enabled">,
  checkedAt: string,
): ServerProviderDraft {
  return buildServerProvider({
    presentation: presentation(route),
    enabled: settings.enabled,
    checkedAt,
    models: [],
    probe: {
      installed: true,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? "Checking cielR..."
        : `${CIELR_ROUTES[route].label} is disabled in Ciel settings.`,
    },
  });
}

/** Runs `cielr status --json` once, with `--refresh` when asked, and maps the result. */
const readCielrStatus = Effect.fn("readCielrStatus")(function* (input: {
  readonly route: CielrRoute;
  readonly settings: CielrSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly refresh: boolean;
  readonly bundledCandidates?: ReadonlyArray<string>;
}) {
  const { route, settings } = input;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    const disabled: CielrStatusReading = {
      snapshot: initialCielrSnapshot(route, settings, checkedAt),
      state: undefined,
      contextWindows: new Map(),
    };
    return disabled;
  }
  const binary = yield* resolveCielrBinary({
    binaryPath: settings.binaryPath,
    environment: input.environment,
    ...(input.bundledCandidates === undefined
      ? {}
      : { bundledCandidates: input.bundledCandidates }),
  });
  const timeoutMs = input.refresh ? CIELR_REFRESH_TIMEOUT_MS : CIELR_STATUS_TIMEOUT_MS;
  const result = yield* runCielrCommand({
    binary,
    route,
    args: ["status", "--json", ...(input.refresh ? ["--refresh"] : [])],
    environment: cielrEnvironment(settings, providerProbeEnvironment(input.environment)),
  }).pipe(Effect.timeoutOption(timeoutMs), Effect.result);

  const failed = (
    installed: boolean,
    failure: string,
    where: string | undefined,
  ): CielrStatusReading => ({
    snapshot: buildServerProvider({
      presentation: presentation(route),
      enabled: true,
      checkedAt,
      models: [],
      probe: {
        installed,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: sentences(failure, where),
      },
    }),
    state: undefined,
    contextWindows: new Map(),
    failure,
  });
  const command = `cielr status${input.refresh ? " --refresh" : ""}`;
  if (Result.isFailure(result)) {
    if (isCommandMissingCause(result.failure)) {
      return binary.source === "path"
        ? failed(
            false,
            `cielr was not found. Ciel looked at the binary path setting, ${CIELR_PATH_ENV}, the bundled binary, and PATH.`,
            describeMissingCielrOverrides(binary),
          )
        : failed(false, `${binary.command} could not be started.`, undefined);
    }
    yield* Effect.logWarning("cielR status check failed.", { errorTag: result.failure._tag });
    return failed(true, `\`${command}\` could not be run.`, describeCielrBinary(binary));
  }
  if (Option.isNone(result.success)) {
    return failed(
      true,
      `\`${command}\` did not answer within ${timeoutMs / 1_000} s.`,
      describeCielrBinary(binary),
    );
  }
  const output = result.success.value;
  if (output.code !== 0) {
    const reason = nonEmpty(output.stderr.split(/\r?\n/).find((line) => line.trim().length > 0));
    return failed(
      true,
      `\`${command}\` exited with code ${output.code}${reason ? `: ${reason}` : "."}`,
      describeCielrBinary(binary),
    );
  }
  return cielrStatusReading({ route, stdout: output.stdout, binary, settings, checkedAt });
});

/**
 * The status check one provider instance runs. `check` is the timer's: it reads the cache and
 * refreshes only by `cielrNeedsRefresh`. `refresh` is the `refreshModels` hook.
 */
export const makeCielrStatusChecker = Effect.fn("makeCielrStatusChecker")(function* (input: {
  readonly route: CielrRoute;
  readonly settings: CielrSettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const memory = yield* Ref.make<CielrRefreshMemory>({
    refreshedUninitialized: false,
    lastRefreshAt: undefined,
    lastRefreshFailure: undefined,
  });
  // Read synchronously by the adapter's context window hook.
  let contextWindows: ReadonlyMap<string, number> = new Map();
  const read = Effect.fn("CielrStatus.read")(function* (refresh: boolean) {
    if (refresh) {
      const now = yield* Clock.currentTimeMillis;
      yield* Ref.update(memory, (current) => ({ ...current, lastRefreshAt: now }));
    }
    const reading = yield* readCielrStatus({ ...input, refresh });
    // Any state other than `uninitialized` read back resets both, so the next `uninitialized`
    // gets its own first refresh. A failure is shown with an `uninitialized` cache until then.
    const otherState = reading.state !== undefined && reading.state !== "uninitialized";
    yield* Ref.update(memory, (current) => ({
      ...current,
      refreshedUninitialized: otherState ? false : refresh || current.refreshedUninitialized,
      lastRefreshFailure: refresh
        ? reading.failure
        : otherState
          ? undefined
          : current.lastRefreshFailure,
    }));
    if (reading.state === "ready") {
      yield* Effect.sync(() => {
        contextWindows = reading.contextWindows;
      });
    }
    return reading;
  });
  const check = Effect.gen(function* () {
    const reading = yield* read(false);
    const now = yield* Clock.currentTimeMillis;
    if (cielrNeedsRefresh(reading.state, yield* Ref.get(memory), now)) {
      return (yield* read(true)).snapshot;
    }
    const failure = (yield* Ref.get(memory)).lastRefreshFailure;
    return reading.state === "uninitialized" && failure !== undefined
      ? {
          ...reading.snapshot,
          message: sentences(reading.snapshot.message, `The last refresh failed. ${failure}`),
        }
      : reading.snapshot;
  });
  return {
    check,
    refresh: read(true).pipe(Effect.asVoid),
    /** The context window cielR reported for a model, from the last ready reading. */
    contextWindow: (modelId: string): number | undefined => contextWindows.get(modelId),
  };
});
