import { CIEL_SERVICE_NAME } from "@t3tools/shared/cielIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * T3 Code's Electron profiles, which sit beside Ciel's in the app data folder. Ciel never reads or
 * copies them, and startup refuses a profile folder that leads into one.
 */
export const T3_CODE_PROFILE_NAMES: ReadonlyArray<string> = [
  "t3code-v2",
  "t3code-dev",
  "t3code",
  "T3 Code (Alpha)",
  "T3 Code (Beta)",
  "T3 Code (Nightly)",
  "T3 Code (Dev)",
];

export const userDataDirectoryName = (isDevelopment: boolean): string =>
  isDevelopment ? `${CIEL_SERVICE_NAME}-dev` : CIEL_SERVICE_NAME;

/** The Electron profile folder in the app data folder. */
export const resolveUserDataPath = Effect.fn("desktop.userData.resolveUserDataPath")(
  function* (input: { readonly appDataDirectory: string; readonly isDevelopment: boolean }) {
    const path = yield* Path.Path;
    return path.join(input.appDataDirectory, userDataDirectoryName(input.isDevelopment));
  },
);

const GPU_CACHE_DIRECTORIES = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

// Keyed on Electron, not Chromium: Electron patches ship Chromium backports under the same Chrome version.
export const clearStaleGpuCaches = Effect.fn("desktop.userData.clearStaleGpuCaches")(
  function* (input: { readonly userDataPath: string; readonly electronVersion: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const markerPath = path.join(input.userDataPath, "gpu-cache-electron-version");
    const cachedVersion = yield* fs.readFileString(markerPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (cachedVersion?.trim() === input.electronVersion) return;
    for (const name of GPU_CACHE_DIRECTORIES) {
      yield* fs.remove(path.join(input.userDataPath, name), { recursive: true, force: true });
    }
    yield* fs.makeDirectory(input.userDataPath, { recursive: true });
    yield* fs.writeFileString(markerPath, input.electronVersion);
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not clear stale GPU caches", {
          userDataPath: input.userDataPath,
          electronVersion: input.electronVersion,
          error: error.message,
        }),
      ),
    ),
);
