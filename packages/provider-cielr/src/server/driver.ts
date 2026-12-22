import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";

import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { CIELR_ROUTES, type CielrRoute } from "../routes.ts";
import { CielrChatgptSettings, CielrClaudeSettings, type CielrSettings } from "../settings.ts";
import { makeCielrAdapterV2 } from "./adapter.ts";
import { discoverCielrWorkspaceCatalog } from "./skills.ts";
import { initialCielrSnapshot, makeCielrStatusChecker } from "./status.ts";
import { makeCielrTextGeneration } from "./textGeneration.ts";

export type CielrDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

/**
 * One driver per cielR route. Each passes its route to every cielR command, so a thread stays on
 * its route, and a change of route is Ciel's handoff between drivers.
 */
function makeCielrDriver<Settings extends CielrSettings>(
  route: CielrRoute,
  settingsSchema: Schema.Codec<Settings, unknown>,
): ProviderDriver<Settings, CielrDriverEnv> {
  const { driverKind, label } = CIELR_ROUTES[route];
  const decodeSettings = Schema.decodeSync(settingsSchema);
  return {
    driverKind,
    metadata: { displayName: label, supportsMultipleInstances: true },
    configSchema: settingsSchema,
    defaultConfig: () => decodeSettings({}),
    create: Effect.fn("CielrDriver.create")(function* ({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }) {
      const instanceScope = yield* Scope.Scope;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processEnv = yield* mergeProviderInstanceEnvironment(
        environment,
        yield* HostProcess.Environment,
      );
      const home = yield* HostProcess.HomeDirectory;
      // cielR gets these paths through its environment, where no shell expands a leading `~`.
      const settings: Settings = {
        ...config,
        enabled,
        ...(config.claudePath === undefined
          ? {}
          : { claudePath: expandHomePath(config.claudePath, home) }),
        ...(config.claudeConfigDir === undefined
          ? {}
          : { claudeConfigDir: expandHomePath(config.claudeConfigDir, home) }),
      };
      const continuationIdentity = defaultProviderContinuationIdentity({ driverKind, instanceId });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        driverKind,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const withServices = <A, E>(
        effect: Effect.Effect<
          A,
          E,
          ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
        >,
      ) =>
        effect.pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );

      const status = yield* makeCielrStatusChecker({ route, settings, environment: processEnv });
      // cielR ships with Ciel, so it is never updated on its own.
      const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: driverKind,
            packageName: null,
          }),
        ),
      );
      const snapshotSettings = yield* makeProviderSnapshotSettingsSource(settings);
      const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<Settings>>({
        resolveMaintenance,
        getSettings: snapshotSettings.getSettings,
        streamSettings: snapshotSettings.streamSettings,
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: (current) =>
          DateTime.now.pipe(
            Effect.map((now) =>
              stampIdentity(initialCielrSnapshot(route, current.provider, DateTime.formatIso(now))),
            ),
          ),
        checkProvider: withServices(status.check).pipe(Effect.map(stampIdentity)),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: driverKind,
              instanceId,
              detail: `Failed to build the ${label} snapshot.`,
              cause,
            }),
        ),
      );

      // A prompt that fails with `auth` means the route lost its sign-in. cielR's cache still says
      // ready, so rebuild it, then read it again so the provider shows signed out.
      const recheckSignIn = withServices(status.refresh).pipe(
        Effect.andThen(snapshot.refresh),
        Effect.ignoreCause({ log: true }),
      );
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const orchestrationAdapter = yield* makeCielrAdapterV2({
        route,
        instanceId,
        settings,
        environment: processEnv,
        selfInvocation: yield* resolveSelfInvocation(),
        contextWindow: status.contextWindow,
        onAuthFailure: Effect.forkIn(recheckSignIn, instanceScope).pipe(Effect.asVoid),
        // Without it, the continuation flag does nothing and wake requests are dropped.
        continuationRequests: yield* ProviderContinuationRequests.ProviderContinuationRequests,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: driverKind,
            threadId,
          }),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: driverKind,
              instanceId,
              detail: `Failed to build the ${label} orchestration adapter.`,
              cause,
            }),
        ),
      );
      const textGeneration = yield* makeCielrTextGeneration({
        route,
        settings,
        environment: processEnv,
      });

      return {
        instanceId,
        driverKind,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        snapshotForCwd: (workspaceCwd) =>
          !settings.enabled
            ? snapshot.getSnapshot
            : Effect.all([
                snapshot.getSnapshot,
                withServices(
                  discoverCielrWorkspaceCatalog({
                    route,
                    settings,
                    environment: processEnv,
                    cwd: workspaceCwd,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ProviderDriverError({
                        driver: driverKind,
                        instanceId,
                        detail: `Failed to discover cielR skills for '${workspaceCwd}'.`,
                        cause,
                      }),
                  ),
                ),
              ]).pipe(
                Effect.map(([machineSnapshot, catalog]) => ({
                  ...machineSnapshot,
                  skills: [...catalog.skills],
                  slashCommands: [...catalog.slashCommands],
                })),
              ),
        // The explicit refresh: rebuilds cielR's cache. Ciel reads it with its next probe.
        refreshModels: () => withServices(status.refresh),
        orchestrationAdapter,
        textGeneration,
      } satisfies ProviderInstance;
    }),
  };
}

export const CielrClaudeDriver = makeCielrDriver("claude", CielrClaudeSettings);
export const CielrChatgptDriver = makeCielrDriver("chatgpt", CielrChatgptSettings);
