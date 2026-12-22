import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import { providerProbeEnvironment } from "@t3tools/provider-core/server/snapshotProbe";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";
import { CIELR_WIRE_VERSION } from "../wire.ts";
import {
  CIELR_PATH_ENV,
  cielrEnvironment,
  type CielrBinary,
  type CielrBinarySource,
  describeCielrBinary,
  runCielrCommand,
} from "./binary.ts";

const CIELR_WIRE_CHECK_TIMEOUT = "5 seconds";

const decodeWireVersion = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.Literal("cielr"),
      wireVersion: Schema.optional(Schema.Number),
    }),
  ),
);

const USE_BUNDLED = {
  setting: "clear the provider's binary path setting to use the cielr bundled with Ciel",
  environment: `unset ${CIELR_PATH_ENV} to use the cielr bundled with Ciel`,
};

function remedy(tooNew: boolean, source: CielrBinarySource): string {
  const update = tooNew ? "Update Ciel" : "Update this cielr";
  switch (source) {
    case "bundled":
      return "Reinstall Ciel.";
    case "path":
      return `${update}.`;
    case "setting":
    case "environment":
      return `${update}, or ${USE_BUNDLED[source]}.`;
  }
}

/**
 * Why this Ciel cannot run a cielr with this wire version, and what the user can do. `undefined`
 * when both speak the same version. A cielr that names no version is older than the field.
 */
export function cielrWireMismatch(
  wireVersion: number | undefined,
  source: CielrBinarySource,
): string | undefined {
  if (wireVersion === CIELR_WIRE_VERSION) return undefined;
  const tooNew = wireVersion !== undefined && wireVersion > CIELR_WIRE_VERSION;
  const speaks =
    wireVersion === undefined
      ? "It does not name its wire version"
      : `It speaks wire version ${wireVersion}`;
  return `This cielr is too ${tooNew ? "new" : "old"} for this Ciel. ${speaks}, and Ciel speaks version ${CIELR_WIRE_VERSION}. ${remedy(tooNew, source)}`;
}

/**
 * Fails when the binary speaks another wire version. A session checks this itself, because the
 * binary can change after the provider's last status check. `named` is the version `initialize`
 * answered with. Without one this asks `cielr status`, and a status that cannot be read passes.
 */
export const requireCielrWireVersion = Effect.fn("requireCielrWireVersion")(function* (input: {
  readonly route: CielrRoute;
  readonly instanceId: ProviderInstanceId;
  readonly settings: CielrSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly binary: CielrBinary;
  readonly named: number | undefined;
}) {
  const version =
    input.named === undefined
      ? yield* runCielrCommand({
          binary: input.binary,
          route: input.route,
          args: ["status", "--json"],
          environment: cielrEnvironment(
            input.settings,
            providerProbeEnvironment(input.environment),
          ),
        }).pipe(
          Effect.timeoutOption(CIELR_WIRE_CHECK_TIMEOUT),
          Effect.map(Option.flatMap(({ stdout }) => decodeWireVersion(stdout))),
          Effect.map(Option.map(({ wireVersion }) => wireVersion)),
          Effect.orElseSucceed(() => Option.none()),
        )
      : Option.some(input.named);
  const mismatch = Option.isNone(version)
    ? undefined
    : cielrWireMismatch(version.value, input.binary.source);
  if (mismatch !== undefined) {
    return yield* new ProviderSetupError({
      instanceId: input.instanceId,
      operation: "start",
      detail: `${mismatch} ${describeCielrBinary(input.binary)}`,
    });
  }
});
