import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { HostPowerSnapshot } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import {
  commitCollectionControlUpdate,
  make as makeNativeTelemetryClient,
  synchronizeCollectionControlOnStart,
} from "./NativeTelemetryClient.ts";
import * as ResourceMonitorBinary from "./ResourceMonitorBinary.ts";

const basePower: HostPowerSnapshot = {
  source: "electron-main",
  idle: "false",
  idleSeconds: 0,
  locked: "false",
  suspended: false,
  onBattery: "false",
  lowPowerMode: "false",
  thermalState: "nominal",
  stale: false,
  updatedAt: DateTime.makeUnsafe("2026-06-17T12:00:00.000Z"),
};

describe("commitCollectionControlUpdate", () => {
  it.effect("retains desired demand and retries unapplied sidecar state", () =>
    Effect.gen(function* () {
      const initial = {
        hostPower: basePower,
        liveSubscriberCount: 0,
        sampleIntervalMs: 5_000,
      };
      const desired = yield* Ref.make(initial);
      const applied = yield* Ref.make(initial);
      const failure = new Error("sidecar write failed");
      const receivedStates: Array<readonly [number, number]> = [];

      const received = yield* commitCollectionControlUpdate(
        desired,
        applied,
        (current) => ({
          ...current,
          liveSubscriberCount: 1,
          sampleIntervalMs: 1_000,
        }),
        (previous, next) => {
          receivedStates.push([previous.sampleIntervalMs, next.sampleIntervalMs]);
          return Effect.fail(failure);
        },
      ).pipe(Effect.flip);

      expect(received).toBe(failure);
      expect(yield* Ref.get(desired)).toEqual({
        ...initial,
        liveSubscriberCount: 1,
        sampleIntervalMs: 1_000,
      });
      expect(yield* Ref.get(applied)).toEqual(initial);

      yield* commitCollectionControlUpdate(
        desired,
        applied,
        (current) => current,
        (previous, next) => {
          receivedStates.push([previous.sampleIntervalMs, next.sampleIntervalMs]);
          return Effect.void;
        },
      );
      expect(receivedStates).toEqual([
        [5_000, 1_000],
        [5_000, 1_000],
      ]);
      expect(yield* Ref.get(applied)).toEqual(yield* Ref.get(desired));
    }),
  );

  it.effect("serializes startup synchronization with runtime control updates", () =>
    Effect.gen(function* () {
      const initial = {
        hostPower: basePower,
        liveSubscriberCount: 0,
        sampleIntervalMs: 5_000,
      };
      const desired = yield* Ref.make(initial);
      const applied = yield* Ref.make(initial);
      const ready = yield* Ref.make(false);
      const mutex = yield* Semaphore.make(1);
      const startupApplying = yield* Deferred.make<void>();
      const releaseStartup = yield* Deferred.make<void>();
      const appliedIntervals: Array<number> = [];

      const startupFiber = yield* synchronizeCollectionControlOnStart(
        mutex,
        desired,
        applied,
        (control) =>
          Effect.sync(() => {
            appliedIntervals.push(control.sampleIntervalMs);
          }).pipe(
            Effect.andThen(Deferred.succeed(startupApplying, undefined)),
            Effect.andThen(Deferred.await(releaseStartup)),
            Effect.asVoid,
          ),
        Ref.set(ready, true),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(startupApplying);

      const updateFiber = yield* mutex
        .withPermits(1)(
          commitCollectionControlUpdate(
            desired,
            applied,
            (current) => ({
              ...current,
              liveSubscriberCount: 1,
              sampleIntervalMs: 1_000,
            }),
            (_previous, next) =>
              Effect.gen(function* () {
                expect(yield* Ref.get(ready)).toBe(true);
                appliedIntervals.push(next.sampleIntervalMs);
              }),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(yield* Ref.get(desired)).toEqual(initial);

      yield* Deferred.succeed(releaseStartup, undefined);
      yield* Fiber.join(startupFiber);
      yield* Fiber.join(updateFiber);

      expect(appliedIntervals).toEqual([5_000, 1_000]);
      expect(yield* Ref.get(applied)).toEqual(yield* Ref.get(desired));
    }),
  );
});

/** Says hello, then exits on the first command, as a monitor an update removed would. */
const FAKE_MONITOR_SCRIPT = `#!${process.execPath}
const capabilities = Object.fromEntries(
  ["cumulativeCpuTime", "currentCpuPercent", "residentMemory", "virtualMemory", "ioBytes", "processStartTime", "processTree"].map((key) => [key, true]),
);
process.stdout.write(JSON.stringify({ version: 3, type: "hello", sidecarVersion: "test", sidecarPid: process.pid, platform: "linux", arch: "x64", capabilities }) + "\\n");
process.stdin.once("data", () => process.exit(0));
`;

describe("NativeTelemetryClient without a monitor binary", () => {
  it.effect("reports process snapshots unavailable at once and says so once", () => {
    const messages: Array<string> = [];
    const logger = Logger.make(({ message }) => {
      messages.push(String(message));
    });
    const missing = ResourceMonitorBinary.ResourceMonitorBinary.of({
      resolve: Effect.fail(
        new ResourceMonitorBinary.ResourceMonitorBinaryNotFound({
          platform: "linux",
          architecture: "x64",
          candidates: [],
        }),
      ),
    });
    return Effect.gen(function* () {
      const client = yield* makeNativeTelemetryClient();
      const settled = Effect.fnUntraced(function* () {
        const { latest, changes } = yield* client.subscribeHealth;
        if (latest.status !== "starting") return latest;
        return Option.getOrThrow(
          yield* changes.pipe(
            Stream.filter((health) => health.status !== "starting"),
            Stream.runHead,
          ),
        );
      });

      const first = yield* settled();
      expect(first.status).toBe("unavailable");
      expect(Option.getOrUndefined(first.lastError)).toContain("ships no resource monitor");
      expect(Option.getOrUndefined(first.lastError)).toContain("CIEL_RESOURCE_MONITOR_PATH");

      const retried = yield* client.subscribeHealth;
      expect(yield* client.retry).toBe(true);
      const second = yield* retried.changes.pipe(
        Stream.filter((health) => health.status === "unavailable"),
        Stream.runHead,
      );
      expect(Option.map(second, (health) => health.status)).toEqual(Option.some("unavailable"));
      expect(
        messages.filter((message) => message.includes("ships no resource monitor")),
      ).toHaveLength(1);
    }).pipe(
      Effect.scoped,
      Effect.provideService(ResourceMonitorBinary.ResourceMonitorBinary, missing),
      Effect.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-native-telemetry-test-" }),
          NodeCrypto.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    );
  });

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "keeps retrying a binary that went missing after the monitor ran",
    () => {
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-telemetry-test-" });
        const monitor = `${dir}/monitor`;
        yield* fs.writeFileString(monitor, FAKE_MONITOR_SCRIPT, { mode: 0o755 });
        let resolved = 0;
        const disappearing = ResourceMonitorBinary.ResourceMonitorBinary.of({
          resolve: Effect.suspend(() =>
            resolved++ === 0
              ? Effect.succeed(monitor)
              : Effect.fail(
                  new ResourceMonitorBinary.ResourceMonitorBinaryNotFound({
                    platform: "linux",
                    architecture: "x64",
                    candidates: [],
                  }),
                ),
          ),
        });
        const client = yield* makeNativeTelemetryClient().pipe(
          Effect.provideService(ResourceMonitorBinary.ResourceMonitorBinary, disappearing),
        );
        const { latest, changes } = yield* client.subscribeHealth;
        const missing = (health: typeof latest) =>
          Option.getOrUndefined(health.lastError)?.includes("ships no resource monitor") === true;
        const afterMissing = missing(latest)
          ? latest
          : Option.getOrThrow(yield* changes.pipe(Stream.filter(missing), Stream.runHead));
        expect(afterMissing.status).toBe("degraded");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-native-telemetry-test-" }),
            NodeCrypto.layer,
          ).pipe(Layer.provideMerge(NodeServices.layer)),
        ),
      );
    },
  );
});
