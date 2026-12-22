import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { TextGenerationError } from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import type { CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";
import { cielrEnvironment, resolveCielrBinary, runCielrCommand } from "./binary.ts";

const CIELR_RUN_TIMEOUT_MS = 180_000;

const isTextGenerationError = Schema.is(TextGenerationError);

/**
 * Text generation through `cielr run --print`: the prompt goes on stdin and the answer comes back
 * on stdout. A review guide investigates the checkout with cielR's read-only tools.
 */
export const makeCielrTextGeneration = Effect.fn("makeCielrTextGeneration")(function* (input: {
  readonly route: CielrRoute;
  readonly settings: CielrSettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = cielrEnvironment(input.settings, input.environment);

  const runCielr: TextGenerationOperations.Runner = Effect.fn("CielrTextGeneration.run")(
    function* (request) {
      const { operation, cwd, prompt, modelSelection, investigate } = request;
      const effort = getModelSelectionStringOptionValue(modelSelection, "reasoningEffort");
      const binary = yield* resolveCielrBinary({
        binaryPath: input.settings.binaryPath,
        environment: input.environment,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      const timeoutMs = investigate?.timeoutMs ?? CIELR_RUN_TIMEOUT_MS;
      const result = yield* runCielrCommand({
        binary,
        route: input.route,
        args: [
          "run",
          "--print",
          "--model",
          modelSelection.model,
          ...(effort === undefined ? [] : ["--effort", effort]),
          ...(investigate === undefined ? [] : ["--read-only", "--cwd", cwd]),
        ],
        environment,
        cwd,
        stdin: prompt,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeoutOption(timeoutMs),
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "cielr run could not be started.",
              cause,
            }),
        ),
      );
      if (Option.isNone(result)) {
        return yield* new TextGenerationError({
          operation,
          detail: `cielr run did not answer within ${timeoutMs / 1_000} s.`,
        });
      }
      const { code, stdout, stderr } = result.value;
      if (code !== 0) {
        const reason = stderr
          .split(/\r?\n/)
          .find((line) => line.trim().length > 0)
          ?.trim();
        return yield* new TextGenerationError({
          operation,
          detail: reason ?? `cielr run exited with code ${code}.`,
        });
      }
      const text = stdout.trim();
      if (!text) {
        return yield* new TextGenerationError({
          operation,
          detail: "cielR returned empty output.",
        });
      }
      return yield* TextGenerationOperations.decodeJsonReply(request, "cielR", text);
    },
    (effect, request) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation: request.operation,
                detail: "cielR text generation failed.",
                cause,
              }),
        ),
      ),
  );

  return TextGenerationOperations.fromRunner("CielrTextGeneration", runCielr);
});
