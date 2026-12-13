import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeAcpAdapterV2 } from "@t3tools/provider-acp/server/adapter";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeAntigravityAcpRuntime } from "../../provider/acp/AntigravityAcpSupport.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { OrchestratorV2ProviderReplayHarness } from "../testkit/ProviderReplayHarness.ts";
import {
  type AcpReplayTranscript,
  AcpReplayTranscriptDecodeError,
  decodeAcpReplayTranscript,
  holdGatedReplayLines,
  makeAcpReplayCompletenessAssertion,
} from "./AcpAdapterV2.testkit.ts";
import { makeAntigravityAcpAdapterFlavor } from "./AntigravityAdapterV2.ts";

const ANTIGRAVITY_PROVIDER = ProviderDriverKind.make("antigravity");
const ANTIGRAVITY_INSTANCE_ID = ProviderInstanceId.make("antigravity");
const encodeTranscriptJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/**
 * Replays an ACP transcript through Antigravity's own runtime setup (eager sign-in, resume,
 * client info, stdout and update normalization) with the replay agent in place of `agy acp`.
 */
function layerAntigravityProviderAdapterRegistryReplay(
  transcript: AcpReplayTranscript,
  options: { readonly replayGate?: ProviderReplayGate } = {},
) {
  const layerHost = TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const host = yield* ProviderHost.ProviderHost;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const replayGate = options.replayGate;
      // makeAntigravityAcpRuntime owns transformStdout, so the gate holds the agent's stdout
      // before Antigravity's own transform reads it.
      const childProcessSpawner =
        replayGate === undefined
          ? spawner
          : ChildProcessSpawner.make((command) =>
              spawner.spawn(command).pipe(
                Effect.map((handle) =>
                  ChildProcessSpawner.makeHandle({
                    ...handle,
                    stdout: holdGatedReplayLines(transcript, replayGate)(handle.stdout),
                  }),
                ),
              ),
            );
      const replayDir = yield* fileSystem
        .makeTempDirectoryScoped({
          prefix: `t3-orchestration-v2-antigravity-replay-${transcript.scenario}-`,
        })
        .pipe(Effect.orDie);
      const statusPath = path.join(replayDir, "status.json");
      // Transcripts exceed the kernel's 128 KiB per-environment-variable limit.
      const transcriptPath = path.join(replayDir, "transcript.json");
      yield* fileSystem
        .writeFileString(transcriptPath, encodeTranscriptJson(transcript))
        .pipe(Effect.orDie);
      const scriptPath = yield* path
        .fromFileUrl(new URL("../../../scripts/acp-replay-agent.ts", import.meta.url))
        .pipe(Effect.orDie);
      const flavor = makeAntigravityAcpAdapterFlavor({
        instanceId: ANTIGRAVITY_INSTANCE_ID,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (runtimeInput) =>
          makeAntigravityAcpRuntime({
            ...runtimeInput,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: ["--experimental-strip-types", scriptPath],
              cwd: runtimeInput.cwd,
              env: {
                ...process.env,
                T3_ACP_REPLAY_TRANSCRIPT_PATH: transcriptPath,
                T3_ACP_REPLAY_STATUS_PATH: statusPath,
                T3_ACP_REPLAY_WORKSPACE: runtimeInput.cwd,
              },
            },
          }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        random,
        fileSystem,
        path,
        host,
      });
      const adapter = yield* makeAcpAdapterV2({
        instanceId: ANTIGRAVITY_INSTANCE_ID,
        selfInvocation: yield* resolveSelfInvocation(),
        flavor: {
          ...flavor,
          assertComplete: makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript),
        },
        ...(replayGate === undefined
          ? {}
          : {
              testHooks: {
                onDeferredFinalizeScheduled: (debounce) =>
                  Effect.sync(() => replayGate.recordFinishArmed(debounce)),
              },
            }),
      });
      return [adapter];
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(layerHost, NodeServices.layer, NodeCrypto.layer, IdAllocator.layer),
    ),
    // Held inbound lines must not outlive the scenario and wedge teardown.
    Layer.merge(
      Layer.effectDiscard(
        Effect.addFinalizer(() => Effect.sync(() => options.replayGate?.releaseAll())),
      ),
    ),
  );
}

export const AntigravityOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  AcpReplayTranscript,
  AcpReplayTranscriptDecodeError
> = {
  driver: ANTIGRAVITY_PROVIDER,
  decodeTranscript: (transcript) => decodeAcpReplayTranscript(transcript, ANTIGRAVITY_PROVIDER),
  makeProviderAdapterRegistryLayer: layerAntigravityProviderAdapterRegistryReplay,
};
