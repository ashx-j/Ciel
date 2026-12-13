import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthSessionId,
  AuthSettingsWriteScope,
  PLUGIN_UPLOAD_MAX_FILES,
  PLUGIN_UPLOAD_PATH,
  PluginId,
  type PluginUploadFile,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PluginHost from "./PluginHost.ts";
import * as PluginUploadRoute from "./PluginUploadRoute.ts";

const scopesByToken: Record<string, ReadonlyArray<AuthEnvironmentScope>> = {
  "Bearer settings": [AuthSettingsWriteScope],
  "Bearer both": [AuthSettingsWriteScope, AuthOrchestrationOperateScope],
};
const layerAuth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
  authenticateHttpRequest: (request) => {
    const scopes = scopesByToken[request.headers.authorization ?? ""];
    return scopes === undefined
      ? Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError())
      : Effect.succeed({
          sessionId: AuthSessionId.make("session"),
          subject: "test",
          method: "bearer-access-token",
          scopes,
        });
  },
});

const serve = Effect.fn(function* () {
  const installed: Array<ReadonlyArray<PluginUploadFile>> = [];
  const states = yield* SubscriptionRef.make<PluginHost.PluginStates>({
    plugins: [],
    agentTools: false,
  });
  const layerHost = Layer.mock(PluginHost.PluginHost)({
    states,
    installFiles: (files) =>
      files.some((file) => file.path === "fail.txt")
        ? Effect.fail(new PluginHost.PluginInstallError({ reason: "No manifest." }))
        : Effect.sync(() => {
            installed.push(files);
            return {
              id: PluginId.make("uploaded"),
              name: "Uploaded",
              permissions: [],
              source: "installed" as const,
              enabled: true,
              status: "active" as const,
              hasServer: false,
              hasWeb: true,
            };
          }),
  });
  const services = yield* Layer.build(
    HttpRouter.serve(PluginUploadRoute.layerRoute, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provideMerge(layerHost),
      Layer.provideMerge(layerAuth),
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );
  const client = Context.get(services, HttpClient.HttpClient);
  const upload = Effect.fn(function* (
    token: string,
    files: ReadonlyArray<{ readonly path: string; readonly text: string; readonly type?: string }>,
    paths: ReadonlyArray<string> = files.map((file) => file.path),
  ) {
    const form = new FormData();
    form.append("paths", JSON.stringify(paths));
    for (const file of files) {
      form.append("file", new Blob([file.text], { type: file.type ?? "" }), "file");
    }
    const response = yield* client.execute(
      HttpClientRequest.post(PLUGIN_UPLOAD_PATH).pipe(
        HttpClientRequest.setHeader("authorization", token),
        HttpClientRequest.bodyFormData(form),
      ),
    );
    return { status: response.status, body: yield* response.text };
  });
  return { installed, upload };
});

it.effect("installs an uploaded folder by its relative paths, JSON files included", () =>
  Effect.gen(function* () {
    const { installed, upload } = yield* serve();
    const result = yield* upload("Bearer both", [
      { path: "ciel-plugin.json", text: "{}", type: "application/json" },
      { path: "dist/web.js", text: "export default {}" },
    ]);
    assert.strictEqual(result.status, 200);
    assert.strictEqual(JSON.parse(result.body).plugin.id, "uploaded");
    assert.deepStrictEqual(
      installed[0]?.map((file) => [file.path, new TextDecoder().decode(file.contents)]),
      [
        ["ciel-plugin.json", "{}"],
        ["dist/web.js", "export default {}"],
      ],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("needs both settings write and orchestration operate", () =>
  Effect.gen(function* () {
    const { installed, upload } = yield* serve();
    const files = [{ path: "ciel-plugin.json", text: "{}" }];
    assert.strictEqual((yield* upload("Bearer settings", files)).status, 403);
    assert.strictEqual((yield* upload("Bearer nobody", files)).status, 401);
    assert.strictEqual(installed.length, 0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("refuses paths outside the folder, too many files and mismatched paths", () =>
  Effect.gen(function* () {
    const { installed, upload } = yield* serve();
    assert.strictEqual((yield* upload("Bearer both", [{ path: "../x.js", text: "" }])).status, 400);
    assert.strictEqual((yield* upload("Bearer both", [{ path: "/x.js", text: "" }])).status, 400);
    assert.strictEqual(
      (yield* upload("Bearer both", [{ path: "a.js", text: "" }], ["a.js", "b.js"])).status,
      400,
    );
    const many = Array.from({ length: PLUGIN_UPLOAD_MAX_FILES + 1 }, (_, index) => ({
      path: `f${index}.txt`,
      text: "",
    }));
    assert.strictEqual((yield* upload("Bearer both", many)).status, 413);
    const failed = yield* upload("Bearer both", [{ path: "fail.txt", text: "" }]);
    assert.deepStrictEqual(
      [failed.status, JSON.parse(failed.body)],
      [422, { error: "No manifest." }],
    );
    assert.strictEqual(installed.length, 0);
  }).pipe(Effect.provide(NodeServices.layer)),
);
