import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  PLUGIN_UPLOAD_MAX_BYTES,
  PLUGIN_UPLOAD_MAX_FILES,
  PLUGIN_UPLOAD_PATH,
  PluginInstallFilesInput,
  type PluginUploadResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  Multipart,
} from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";
import * as PluginHost from "./PluginHost.ts";

// The `paths` field holds up to 1,000 paths of up to 1,024 characters each, JSON-quoted.
const MAX_PATHS_FIELD_BYTES = 2 * 1024 * 1024;

const decodePaths = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeFiles = Schema.decodeUnknownEffect(Schema.toType(PluginInstallFilesInput));
// `PluginState` is plain JSON, so the result needs no encoding.
const respond = (result: PluginUploadResult, status: number) =>
  HttpServerResponse.jsonUnsafe(result, { status });
const refuse = (error: string, status = 400) => respond({ error }, status);
const tooLarge = refuse(
  `A plugin folder can have up to ${PLUGIN_UPLOAD_MAX_FILES} files and ${PLUGIN_UPLOAD_MAX_BYTES / 1024 / 1024} MB.`,
  413,
);

/**
 * Reads the whole body before installing, so a client that cancels during the upload leaves
 * nothing behind. Once `installFiles` starts it runs in the host's scope and finishes.
 */
const readFolder = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  let paths: ReadonlyArray<string> | undefined;
  const contents: Array<Uint8Array> = [];
  yield* request.multipartStream.pipe(
    Stream.runForEach((part) => {
      if (Multipart.isField(part) && part.key === "paths") {
        paths = Option.getOrUndefined(decodePaths(part.value));
        return Effect.void;
      }
      if (Multipart.isFile(part) && part.key === "file") {
        return Effect.map(part.contentEffect, (bytes) => {
          contents.push(bytes);
        });
      }
      return Effect.void;
    }),
    Effect.provideContext(
      Multipart.limitsServices({
        maxParts: PLUGIN_UPLOAD_MAX_FILES + 1,
        maxFieldSize: MAX_PATHS_FIELD_BYTES,
        maxFileSize: PLUGIN_UPLOAD_MAX_BYTES,
        maxTotalSize: PLUGIN_UPLOAD_MAX_BYTES + MAX_PATHS_FIELD_BYTES,
        // By default a part sent as `application/json` arrives as a field, so `ciel-plugin.json` would.
        fieldMimeTypes: [],
      }),
    ),
  );
  return { paths, contents };
});

/** `POST PLUGIN_UPLOAD_PATH`: installs a folder as `plugins.installFiles` does, with its scopes. */
export const layerRoute = HttpRouter.add(
  "POST",
  PLUGIN_UPLOAD_PATH,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthSettingsWriteScope, AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (
      Number(request.headers["content-length"] ?? "0") >
      PLUGIN_UPLOAD_MAX_BYTES + MAX_PATHS_FIELD_BYTES
    ) {
      return tooLarge;
    }
    const folder = yield* readFolder(request).pipe(Effect.result);
    if (folder._tag === "Failure") {
      const { reason } = folder.failure;
      return reason._tag === "Parse" || reason._tag === "InternalError"
        ? refuse("The upload is not a valid multipart form.")
        : tooLarge;
    }
    const { paths, contents } = folder.success;
    if (paths === undefined || paths.length !== contents.length) {
      return refuse("Send a paths field with one path for each file.");
    }
    const input = yield* decodeFiles({
      files: paths.map((path, index) => ({ path, contents: contents[index]! })),
    }).pipe(Effect.result);
    if (input._tag === "Failure") return refuse(input.failure.message);
    const pluginHost = yield* PluginHost.PluginHost;
    const installed = yield* pluginHost.installFiles(input.success.files).pipe(Effect.result);
    return installed._tag === "Success"
      ? respond({ plugin: installed.success }, 200)
      : refuse(installed.failure.message, 422);
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    }),
  ),
);
