// Types for plugins that add provider drivers. They come from Ciel's own provider packages,
// which change with every nightly: a provider plugin is built against one Ciel version.
import type { TextGenerationError } from "@t3tools/contracts";
import type * as ProviderDriverModule from "@t3tools/provider-core/server/driver";
import type { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import type { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import type { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type { buildServerProvider } from "@t3tools/provider-core/server/snapshotProbe";
import type { providerAuth } from "@t3tools/source-control-core/server/discovery";
import type * as SourceControlDriverModule from "@t3tools/source-control-core/server/driver";
import type { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@t3tools/source-control-core/shared/definition";
import type * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as DateTime from "effect/DateTime";
import type * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as PubSub from "effect/PubSub";
import type * as Queue from "effect/Queue";
import type * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { JsonObject } from "./shared.ts";

export type {
  ProviderDriverCreateInput,
  ProviderDriverMetadata,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
export type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
export type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
export type {
  ProviderAdapterV2Event,
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
export type {
  OrchestrationV2ProviderCapabilities,
  ServerProvider,
  ServerProviderModel,
  SourceControlProviderInfo,
} from "@t3tools/contracts";

/** The services a plugin's driver may use; the host provides them as it does for its own. */
export type PluginProviderDriverEnv =
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | SecureRandom.SecureRandom;

/**
 * A provider driver from a plugin. `usage` is left out: the Usage page reads history only from
 * Ciel's own drivers. Usage limits a driver reports in its snapshot do show.
 */
export type PluginProviderDriver<Config = unknown> = Omit<
  ProviderDriverModule.ProviderDriver<Config, PluginProviderDriverEnv>,
  "usage"
> & {
  /** What clients show for this driver, since they have no built-in definition for it. */
  readonly client?: {
    /**
     * JSON Schema of an instance's `config`, in the subset plugin settings use (an object of
     * strings, numbers, booleans, enums and string lists); clients draw the settings form from it.
     * The form saves into the instance's config, which clients receive, so `ciel-secret` fields are
     * refused: users put secrets in the instance's environment variables.
     */
    readonly settingsSchema?: JsonObject;
    /** An https or small data URL of at most 2,048 characters. */
    readonly iconUrl?: string;
  };
};

/**
 * A source control host: a definition clients and remote recognition read, and a driver the
 * server builds once. Build `make` with `api.providers.runtime`.
 */
export type PluginSourceControlDriver = SourceControlDriverModule.SourceControlDriver;

export type {
  SourceControlDriverInstance,
  SourceControlDriverServices,
} from "@t3tools/source-control-core/server/driver";
export type { SourceControlProviderDiscoverySpec } from "@t3tools/source-control-core/server/discovery";
export type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";
export type {
  GitRemoteHost,
  SourceControlDefinition,
} from "@t3tools/source-control-core/shared/definition";
export type {
  SourceControlProvider,
  SourceControlProviderContext,
} from "@t3tools/source-control-core/server/SourceControlProvider";

/** Plain helpers for source control definitions. */
export interface PluginSourceControlRuntime {
  /** Ciel's definition for an unknown host; spread it and override what your host does. */
  readonly unknownDefinition: typeof UNKNOWN_SOURCE_CONTROL_CLIENT;
  /** Builds the sign-in state a discovery spec's `probeAuth` reports. */
  readonly providerAuth: typeof providerAuth;
}

/** An ACP agent Ciel runs by its command, with the shared ACP adapter. */
export interface PluginAcpAgent {
  /**
   * The provider driver kind: a letter, then letters, digits, `_` or `-`, at most 64 characters,
   * unique among drivers.
   */
  readonly kind: string;
  readonly label: string;
  /** An executable on the server and its arguments; users can change both per instance. */
  readonly command: string;
  readonly args?: ReadonlyArray<string>;
  /** Added to the server's environment; an instance's own variables win. */
  readonly env?: Readonly<Record<string, string>>;
  /** The models to offer, the first as default; without them T3 offers the agent's default. */
  readonly models?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** An https or small data URL of at most 2,048 characters. */
  readonly iconUrl?: string;
}

/**
 * Ciel's own Effect and provider modules. The server bundles its own copy of `effect`, so a
 * driver builds its effects, schemas and services with these, never with an `effect` it imports.
 */
export interface PluginProviderRuntime {
  readonly Effect: typeof Effect;
  readonly Stream: typeof Stream;
  readonly Schema: typeof Schema;
  readonly Scope: typeof Scope;
  readonly Context: typeof Context;
  readonly Layer: typeof Layer;
  readonly Ref: typeof Ref;
  readonly PubSub: typeof PubSub;
  readonly Queue: typeof Queue;
  readonly Deferred: typeof Deferred;
  readonly Option: typeof Option;
  readonly Exit: typeof Exit;
  readonly Cause: typeof Cause;
  readonly Duration: typeof Duration;
  readonly DateTime: typeof DateTime;
  readonly Fiber: typeof Fiber;
  readonly FileSystem: typeof FileSystem.FileSystem;
  readonly Path: typeof Path.Path;
  readonly SecureRandom: typeof SecureRandom.SecureRandom;
  readonly ChildProcessSpawner: typeof ChildProcessSpawner.ChildProcessSpawner;
  readonly ProviderHost: typeof ProviderHost.ProviderHost;
  readonly ProviderAdapterV2: typeof ProviderAdapter.ProviderAdapterV2;
  readonly ProviderDriverError: typeof ProviderDriverError;
  readonly TextGenerationError: typeof TextGenerationError;
  readonly defaultProviderContinuationIdentity: typeof ProviderDriverModule.defaultProviderContinuationIdentity;
  readonly buildServerProvider: typeof buildServerProvider;
  readonly withInstanceIdentity: typeof withInstanceIdentity;
  readonly makeManagedServerProvider: typeof makeManagedServerProvider;
  readonly makeManualOnlyProviderMaintenanceCapabilities: typeof makeManualOnlyProviderMaintenanceCapabilities;
}
