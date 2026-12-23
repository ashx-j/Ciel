import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type CustomModelSetting,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailureClass,
  type RuntimeMode,
  ProviderSetupError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@t3tools/provider-acp/server/adapter";
import { acpPermissionDisposition } from "@t3tools/provider-acp/server/clientPolicy";
import {
  findModelConfigOption,
  type AcpToolCallState,
} from "@t3tools/provider-acp/server/runtimeModel";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CIELR_ROUTES, type CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";
import { cielrEnvironment, resolveCielrBinary, resolveCielrLaunchArgs } from "./binary.ts";
import { type CielrTurnTracker, makeCielrTurnTracker } from "./turnTracker.ts";
import { requireCielrWireVersion } from "./wireCheck.ts";

const CIELR_REASONING_EFFORT_OPTION_ID = "reasoningEffort";

const CielrProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    // The `mode` option takes effect at cielR's next tool call.
    supportsRuntimeModeSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilitiesV2.threads,
    // Ciel picks a native fork before a session negotiates one, and hands over text without these.
    canForkThread: true,
    canForkFromTurn: true,
    // A fork reads the source's last finished turn from cielR's store.
    canForkWhileSourceRunning: true,
  },
  turns: {
    ...AcpProviderCapabilitiesV2.turns,
    // `session/resume` restores the thread without replaying it.
    supportsNativeResume: true,
    activeSteeringAcceptsAttachments: true,
  },
  planning: {
    ...AcpProviderCapabilitiesV2.planning,
    // `propose_plan` sends a markdown `plan_update`.
    emitsProposedPlan: true,
  },
  tools: {
    ...AcpProviderCapabilitiesV2.tools,
    // The ACP path can answer a wait only while a turn is held open, and cielR's commands are not.
    supportsBackgroundWait: false,
  },
} satisfies OrchestrationV2ProviderCapabilities;

const CielrErrorData = Schema.Struct({
  class: Schema.String,
  message: Schema.optional(Schema.String),
  retryable: Schema.optional(Schema.Boolean),
  resetAt: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  kept: Schema.optional(Schema.Boolean),
});

const CielrMeta = Schema.Struct({
  cielr: Schema.Struct({
    turnId: Schema.optional(Schema.String),
    turnEnd: Schema.optional(Schema.Boolean),
    kept: Schema.optional(Schema.Boolean),
    error: Schema.optional(CielrErrorData),
    wireVersion: Schema.optional(Schema.Number),
  }),
});
const decodeCielrMeta = Schema.decodeUnknownOption(CielrMeta);

/** `_meta.cielr` on an update's params, or on the result of a prompt or `initialize`. */
function cielrMeta(meta: unknown) {
  return Option.getOrUndefined(decodeCielrMeta(meta))?.cielr;
}

const cielrUpdateTurnId = (notification: EffectAcpSchema.SessionNotification) =>
  cielrMeta(notification._meta)?.turnId;

/** cielR's Auto reviewer takes only the text of a `user` request for the user's words. */
function cielrRequestMeta(author: ProviderAdapter.ProviderAdapterV2TurnMessage["author"]) {
  const { from, text } = author ?? { from: "other" };
  return { cielr: { request: text === undefined ? { from } : { from, text } } };
}

/** cielR's mode for a policy: plan mode, else the runtime mode as a permission level. */
export function cielrSessionMode(
  policy: Pick<ProviderAdapter.ProviderAdapterV2RuntimePolicy, "runtimeMode" | "interactionMode">,
): "ask" | "auto" | "full" | "plan" {
  if (policy.interactionMode === "plan") return "plan";
  switch (policy.runtimeMode) {
    case "full-access":
      return "full";
    case "auto":
      return "auto";
    case "approval-required":
    case "auto-accept-edits":
      return "ask";
  }
}

/** The runtime mode a cielR mode grants, so a mode picked beside Ciel's stays within the thread's. */
function cielrRuntimeModeForSessionMode(modeId: string): RuntimeMode | undefined {
  switch (modeId) {
    case "full":
      return "full-access";
    case "auto":
      return "auto";
    case "ask":
    case "plan":
      return "approval-required";
    default:
      return undefined;
  }
}

/**
 * Ciel's shared policy, with 2 more requests shown to the user. In Auto, cielR asks only about
 * an action its reviewer refused. In plan mode, a shell command could still write files, so it is
 * shown also under full access.
 */
export const cielrPermissionDisposition: NonNullable<
  AcpAdapterV2Flavor["permissionDisposition"]
> = (policy, request) =>
  policy.runtimeMode === "auto" ||
  (policy.interactionMode === "plan" && request.toolCall.kind === "execute")
    ? "ask"
    : acpPermissionDisposition(policy, request);

/**
 * Why cielR asks, which it puts behind the call's own title in ` (…)` parts. The card shows only
 * the command or the path, and an allow can also accept a file's content. A title this cannot
 * split shows whole, so that nothing cielR says gets lost.
 */
function cielrApprovalReason(
  { toolCall }: EffectAcpSchema.RequestPermissionRequest,
  prompt: string | undefined,
): string | undefined {
  const { title, rawInput } = toolCall;
  if (title == null || title === prompt) return undefined;
  const { command, path } = isRecord(rawInput) ? rawInput : {};
  const ownTitle = [command, `Write ${path}`, `Edit ${path}`].find(
    (candidate): candidate is string =>
      typeof candidate === "string" && title.startsWith(candidate),
  );
  if (title === ownTitle) return undefined;
  const parts = /^ \((.*)\)$/s.exec(title.slice(ownTitle?.length ?? 0))?.[1];
  return ownTitle === undefined || parts === undefined
    ? title
    : parts
        .split(/\) \((?=an allow also accepts |not approved by the reviewer: )/)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(". ");
}

const decodeCielrErrorData = Schema.decodeUnknownOption(CielrErrorData);
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const CIELR_FAILURE_CLASSES: Readonly<Record<string, OrchestrationV2ProviderFailureClass>> = {
  usage_limit: "usage_limit",
  auth: "permission_error",
  rate_limit: "provider_error",
  overloaded: "provider_error",
  context_overflow: "validation_error",
  session_busy: "transport_error",
  claude_unavailable: "transport_error",
  internal: "unknown",
};

/** The first ACP request error in a cause chain, where cielR's error data lives. */
function findAcpRequestError(cause: unknown): EffectAcpErrors.AcpRequestError | undefined {
  let current = cause;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth++) {
    if (isAcpRequestError(current)) return current;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** cielR's error data on a failed request: its class, and on a prompt its turn and `kept`. */
function cielrErrorData(cause: unknown) {
  const error = findAcpRequestError(cause);
  return error === undefined ? undefined : Option.getOrUndefined(decodeCielrErrorData(error.data));
}

/** Maps a failed prompt, keeping cielR's error class as the failure's stable code. */
export function cielrPromptFailure(cause: unknown) {
  const error = findAcpRequestError(cause);
  if (error === undefined) return makeProviderFailure({ cause, class: "provider_error" });
  const data = Option.getOrUndefined(decodeCielrErrorData(error.data));
  if (data === undefined) {
    return makeProviderFailure({
      cause,
      message: error.errorMessage,
      code: String(error.code),
      class: "provider_error",
    });
  }
  return cielrFailure({ ...data, message: data.message ?? error.errorMessage }, cause);
}

function cielrFailure(data: typeof CielrErrorData.Type, cause?: unknown) {
  return makeProviderFailure({
    cause,
    message: data.message,
    code: data.class,
    class: CIELR_FAILURE_CLASSES[data.class] ?? "unknown",
    ...(data.retryable === undefined ? {} : { retryable: data.retryable }),
    ...(data.resetAt === undefined ? {} : { resetAt: data.resetAt }),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rawOutput(toolCall: AcpToolCallState): Record<string, unknown> | undefined {
  const value = toolCall.data.rawOutput;
  return isRecord(value) ? value : undefined;
}

function backgroundTaskId(
  toolCall: AcpToolCallState,
  type: "background_started" | "background_exited",
): string | undefined {
  const output = rawOutput(toolCall);
  return output?.type === type && typeof output.taskId === "string" && output.taskId.length > 0
    ? output.taskId
    : undefined;
}

function customModelSlugs(customModels: ReadonlyArray<CustomModelSetting>): ReadonlyArray<string> {
  return customModels.map((model) => (typeof model === "string" ? model : model.slug).trim());
}

/**
 * Sets the model through the session's `model` option, then the effort on the new model. A
 * custom model id the user configured goes to cielR unchecked, and cielR refuses one it does not
 * offer with `-32602`, which Ciel reads as a clean refusal.
 */
const makeApplyCielrModelSelection = (
  customModels: ReadonlyArray<string>,
): NonNullable<AcpAdapterV2Flavor["applyModelSelection"]> =>
  Effect.fn("CielrAdapter.applyModelSelection")(function* ({
    runtime,
    startResult,
    modelSelection,
  }) {
    const requestedModel = modelSelection.model.trim();
    const modelOption = findModelConfigOption(yield* runtime.getConfigOptions);
    if (modelOption !== undefined && requestedModel.length > 0) {
      yield* runtime.setConfigOption(modelOption.id, requestedModel, {
        allowUnlistedValue: customModels.includes(requestedModel),
      });
    }
    const effort = getModelSelectionStringOptionValue(
      modelSelection,
      CIELR_REASONING_EFFORT_OPTION_ID,
    );
    if (effort !== undefined) {
      const skipEffort = (detail: string) =>
        Effect.logWarning("cielR session skipped the requested reasoning effort", {
          sessionId: startResult.sessionId,
          reasoningEffort: effort,
          detail,
        });
      // Read after the model switch: the efforts belong to the new model.
      const effortOption = (yield* runtime.getConfigOptions).find(
        (option) => option.type === "select" && option.category === "thought_level",
      );
      yield* effortOption === undefined
        ? skipEffort("the session has no reasoning effort option")
        : runtime
            // cielR itself judges the level: it runs a stored `ultra`, which it never lists, as `max`.
            .setConfigOption(effortOption.id, effort, { allowUnlistedValue: true })
            .pipe(Effect.catchTags({ AcpRequestError: (error) => skipEffort(error.message) }));
    }
    return modelOption === undefined || requestedModel.length === 0 ? undefined : requestedModel;
  });

export interface CielrAdapterV2Options {
  readonly route: CielrRoute;
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: CielrSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  /** The context window cielR's status reported for a model id. */
  readonly contextWindow?: (modelId: string) => number | undefined;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
  readonly continuationRequests?: Parameters<typeof makeAcpAdapterV2>[0]["continuationRequests"];
  readonly testHooks?: Parameters<typeof makeAcpAdapterV2>[0]["testHooks"];
  /** Replaces the `cielr acp` process, for tests. */
  readonly spawn?: (input: AcpAdapterV2RuntimeInput) => AcpSessionRuntime.AcpSpawnInput;
  /**
   * Runs when a turn fails with class `auth`, so the provider can recheck its sign-in. It must
   * not block: the turn's failure waits for it.
   */
  readonly onAuthFailure?: Effect.Effect<void>;
}

/** Starts `cielr acp --route <id>` with the instance's launch arguments. */
const makeCielrAcpRuntime = Effect.fn("makeCielrAcpRuntime")(function* (
  options: CielrAdapterV2Options,
  input: AcpAdapterV2RuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  // Not every caller asks whether the provider is on: a rewind just opens the thread's session.
  if (!options.settings.enabled) {
    const cause = new ProviderSetupError({
      instanceId: options.instanceId,
      operation: "start",
      detail: `${CIELR_ROUTES[options.route].label} is turned off. Turn it on in the provider settings.`,
    });
    return yield* new EffectAcpErrors.AcpTransportError({ detail: cause.message, cause });
  }
  const { runtimePolicy: _runtimePolicy, processEnvironment, ...runtimeInput } = input;
  const launchArgs = yield* resolveCielrLaunchArgs(options.settings.launchArgs).pipe(
    Effect.mapError(
      (cause) => new EffectAcpErrors.AcpTransportError({ detail: cause.message, cause }),
    ),
  );
  const binary = yield* resolveCielrBinary({
    binaryPath: options.settings.binaryPath,
    environment: options.environment,
  }).pipe(Effect.provide(NodeServices.layer));
  const processGroupPlatform = yield* HostProcess.Platform;
  const acpContext = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeInput,
      spawn: options.spawn?.(input) ?? {
        command: binary.command,
        args: ["acp", "--route", options.route, ...launchArgs],
        cwd: input.cwd,
        // Thread variables (CIEL_THREAD_ID, T3_ACP_MCP_*) reach the commands cielR runs.
        env: cielrEnvironment(options.settings, { ...options.environment, ...processEnvironment }),
      },
      // Same containment as Grok, whose agent also runs detached tool process groups.
      ownDescendantProcessGroups: processGroupPlatform === "linux",
      ownDetachedProcessGroup: true,
      processGroupPlatform,
      turnIdOf: cielrUpdateTurnId,
    }),
  );
  const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(acpContext),
  );
  const requireWireVersion = (named: number | undefined) =>
    requireCielrWireVersion({ ...options, binary, named }).pipe(
      Effect.mapError(
        (cause) => new EffectAcpErrors.AcpTransportError({ detail: cause.message, cause }),
      ),
    );
  yield* runtime.initialize().pipe(
    // A cielR of another version can fail here already, and its status still tells the version.
    Effect.tapError(() => requireWireVersion(undefined)),
    Effect.flatMap((initialized) => requireWireVersion(cielrMeta(initialized._meta)?.wireVersion)),
  );
  return runtime;
});

export function makeCielrAcpAdapterFlavor(options: CielrAdapterV2Options): AcpAdapterV2Flavor {
  const route = CIELR_ROUTES[options.route];
  const customModels = customModelSlugs(options.settings.customModels);
  // Each session's turn tracker, from its `cielr acp` process, for `isProviderWakeNotification`.
  const turnsBySession = new Map<string, CielrTurnTracker>();

  const makeRuntime: AcpAdapterV2Flavor["makeRuntime"] = Effect.fn("CielrAdapter.makeRuntime")(
    function* (input) {
      const runtime = yield* makeCielrAcpRuntime(options, input);
      const turns = makeCielrTurnTracker();
      const sessions = new Set<string>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const sessionId of sessions) turnsBySession.delete(sessionId);
        }),
      );
      return {
        ...runtime,
        // Without a request cielR reads the user's words out of the prompt's text.
        prompt: (payload, promptOptions) =>
          runtime
            .prompt(
              { ...payload, _meta: { ...cielrRequestMeta(undefined), ...payload._meta } },
              promptOptions,
            )
            .pipe(
              Effect.tap((response) =>
                Effect.sync(() => turns.answered(cielrMeta(response._meta)?.turnId)),
              ),
              Effect.tapError((error) => {
                const data = cielrErrorData(error);
                turns.answered(data?.turnId);
                return data?.class === "auth" && options.onAuthFailure !== undefined
                  ? options.onAuthFailure
                  : Effect.void;
              }),
            ),
        handleSessionUpdate: (handler) =>
          runtime.handleSessionUpdate((notification) => {
            const recheckSignIn =
              cielrMeta(notification._meta)?.error?.class === "auth"
                ? options.onAuthFailure
                : undefined;
            if (cielrUpdateTurnId(notification) !== undefined) {
              sessions.add(notification.sessionId);
              turnsBySession.set(notification.sessionId, turns);
            }
            return recheckSignIn === undefined
              ? handler(notification)
              : Effect.andThen(recheckSignIn, handler(notification));
          }),
      } satisfies typeof runtime;
    },
  );

  return {
    driver: route.driverKind,
    runtimeHarness: "cielR",
    capabilities: CielrProviderCapabilitiesV2,
    makeRuntime,
    mcpOverHttp: true,
    deferMcpTools: route.deferMcpTools,
    supportsImagePrompts: true,
    supportsCompaction: true,
    // cielR answers a running prompt `end_turn` once a second prompt's message is kept.
    steersWithPrompt: () => true,
    promptMeta: (message) => cielrRequestMeta(message.author),
    formAnswerMeta: ({ answeredByUser }) => ({
      cielr: { answer: { from: answeredByUser ? "user" : "other" } },
    }),
    forkFromTurn: {
      supported: () => true,
      nativeTurnId: cielrUpdateTurnId,
      forkMeta: (turnId) => ({ cielr: { turnId } }),
      rollsBack: true,
    },
    customModels,
    applyModelSelection: makeApplyCielrModelSelection(customModels),
    ownedModelOptionIds: [CIELR_REASONING_EFFORT_OPTION_ID],
    getModelContextWindow: (selection) =>
      selection.instanceId === options.instanceId
        ? options.contextWindow?.(selection.model)
        : undefined,
    lockSessionModeToPolicy: true,
    sessionModeForPolicy: cielrSessionMode,
    runtimeModeForSessionMode: cielrRuntimeModeForSessionMode,
    permissionDisposition: cielrPermissionDisposition,
    approvalPresentation: (request, { detail }) => {
      const reason = cielrApprovalReason(request, detail);
      return reason === undefined ? undefined : { reason };
    },
    promptFailure: cielrPromptFailure,
    promptKept: (outcome) =>
      "result" in outcome
        ? cielrMeta(outcome.result._meta)?.kept
        : cielrErrorData(outcome.error)?.kept,
    // No `requiresSignIn`: the shared adapter reads it only when activation fails, and cielR's
    // activation fails only with `session_missing`. A signed-out route fails `session/prompt`
    // with `auth` instead, and `onAuthFailure` rechecks the provider's status then.
    replyEndsWithUsageUpdate: true,
    isTurnEndUpdate: (notification) => cielrMeta(notification._meta)?.turnEnd === true,
    turnEndFailure: (notification) => {
      const error = cielrMeta(notification._meta)?.error;
      return error === undefined ? undefined : cielrFailure(error);
    },
    reportsPerTurnPromptUsage: true,
    // A background command's tool call stays in progress while it runs and ends on a late update.
    isBackgroundCommandTool: (toolCall) =>
      backgroundTaskId(toolCall, "background_started") !== undefined ||
      backgroundTaskId(toolCall, "background_exited") !== undefined,
    backgroundCommandsOutliveCancel: true,
    stopBackgroundCommand: {
      // cielR got this request together with the version in its `initialize` answer.
      supported: (initialized) => cielrMeta(initialized._meta)?.wireVersion !== undefined,
      stop: (runtime, command) =>
        runtime.request("_cielr/background_stop", command).pipe(
          Effect.as("stopped" as const),
          Effect.catchIf(
            (error) => isAcpRequestError(error) && error.code === -32602,
            () => Effect.succeed("not-running" as const),
          ),
        ),
    },
    extractBackgroundTaskId: (toolCall) =>
      backgroundTaskId(toolCall, "background_started") ??
      backgroundTaskId(toolCall, "background_exited"),
    isProviderWakeNotification: (notification) => {
      const turnId = cielrUpdateTurnId(notification);
      const turns = turnsBySession.get(notification.sessionId);
      return turnId !== undefined && turns !== undefined && turns.isWake(turnId);
    },
    deferFinalizeForBackgroundWork: true,
    enablePostSettleContinuation: true,
    // A turn cielR started can ask for a permission before Ciel's continuation run exists.
    wakeOnDetachedRequest: true,
  };
}

export const makeCielrAdapterV2 = Effect.fn("makeCielrAdapterV2")(function* (
  options: CielrAdapterV2Options,
) {
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeCielrAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
    ...(options.testHooks === undefined ? {} : { testHooks: options.testHooks }),
  });
});
