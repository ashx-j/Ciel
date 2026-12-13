import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PluginId, SecretProviderId, SecretProviderKind } from "@t3tools/contracts";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import {
  makePluginActivation,
  makePluginApi,
  type PluginApiServices,
  type PluginPublication,
} from "./PluginApi.ts";
import * as PluginSettingsStore from "./PluginSettingsStore.ts";

const hello = PluginId.make("hello");

const settingsSchema: Schema.JsonObject = {
  type: "object",
  properties: {
    count: { type: "integer", minimum: 0 },
    name: { type: "string" },
    token: { type: "string", format: "ciel-secret" },
  },
  additionalProperties: false,
};

const vault = SecretProviderId.make("vault");
const VAULT_KIND = SecretProviderKind.make("vault");

// Reads `vault://<value>` as `<value>`, and has no `vault://missing`.
const layerVault = SecretResolver.layer({
  drivers: [
    defineSecretProviderDriver({
      kind: VAULT_KIND,
      definition: defineSecretProvider({
        kind: VAULT_KIND,
        label: "Vault",
        configSchema: Schema.Struct({}),
        isReference: (value) => value.startsWith("vault://"),
        referencePlaceholder: "vault://item",
        invalidReferenceMessage: "Use vault://item.",
      }),
      read: (_config, references) =>
        Effect.succeed(
          references.map((reference) =>
            reference === "vault://missing" ? undefined : reference.slice("vault://".length),
          ),
        ),
    }),
  ],
  secretProviders: Effect.succeed({
    [vault]: { kind: VAULT_KIND, label: "Work vault", config: {} },
  }),
});

const layerTest = () =>
  Layer.mergeAll(PluginSettingsStore.layer, ServerSettings.layer).pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(layerVault),
    Layer.provideMerge(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3code-plugin-settings-test-" }),
      ),
    ),
  );

// The real secret store, except that `set` fails when `refuse` says so.
const layerRefusingSecrets = (refuse: (name: string, value: string) => boolean) =>
  Layer.effect(
    ServerSecretStore.ServerSecretStore,
    Effect.map(ServerSecretStore.make, (store) =>
      ServerSecretStore.ServerSecretStore.of({
        ...store,
        set: (name, value) =>
          refuse(name, new TextDecoder().decode(value))
            ? Effect.fail(
                new ServerSecretStore.SecretStorePersistError({ resource: name, cause: "refused" }),
              )
            : store.set(name, value),
      }),
    ),
  );

const layerTestRefusing = (refuse: (name: string, value: string) => boolean) =>
  Layer.mergeAll(PluginSettingsStore.layer, ServerSettings.layer).pipe(
    Layer.provideMerge(layerRefusingSecrets(refuse)),
    Layer.provideMerge(layerVault),
    Layer.provideMerge(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3code-plugin-settings-test-" }),
      ),
    ),
  );

const twoSecrets: Schema.JsonObject = {
  type: "object",
  properties: {
    first: { type: "string", format: "ciel-secret" },
    second: { type: "string", format: "ciel-secret" },
  },
};

const readSettingsFile = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(
    path.join(stateDir, "plugin-data", hello, "settings.json"),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("PluginSettingsStore", (it) => {
  it.effect("rejects values outside the schema without writing them", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      yield* store.update(hello, settingsSchema, { count: 1 });

      const error = yield* Effect.flip(
        store.update(hello, settingsSchema, { count: -1, extra: true }),
      );
      assert.strictEqual(error._tag, "PluginSettingsValidationError");
      assert.include(error.message, 'at ["count"]: Expected a value greater than or equal to 0');
      assert.include(error.message, 'at ["extra"]: Expected no excess property');
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), { count: 1 });

      const unreadable = yield* Effect.flip(
        store.update(hello, { type: "object", properties: { count: { $ref: "#/$defs/no" } } }, {}),
      );
      assert.strictEqual(unreadable._tag, "PluginSettingsSchemaError");
      assert.include(unreadable.message, 'Missing definition "no"');
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("drops keys a newer schema no longer has instead of refusing every save", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const withFoo: Schema.JsonObject = {
        ...settingsSchema,
        properties: {
          ...(settingsSchema.properties as Schema.JsonObject),
          foo: { type: "string" },
        },
      };
      yield* store.update(hello, withFoo, { foo: "old", count: 1 });

      assert.deepStrictEqual(yield* store.update(hello, settingsSchema, { count: 2 }), {
        count: 2,
      });
      assert.deepStrictEqual(JSON.parse(yield* readSettingsFile), { count: 2 });
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("gives the plugin its schema's defaults and clients only what is saved", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const withDefaults: Schema.JsonObject = {
        type: "object",
        properties: {
          enabled: { type: "boolean", default: true },
          name: { type: "string", default: "T3" },
          token: { type: "string", format: "ciel-secret", default: "not-a-secret" },
        },
        // A required field with a default must not block a save that leaves it unsaved.
        required: ["enabled"],
      };
      const next = yield* store
        .changes(hello)
        .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
      assert.deepStrictEqual(yield* store.get(hello, withDefaults), { enabled: true, name: "T3" });

      yield* store.update(hello, withDefaults, { name: "Mine" });
      assert.deepStrictEqual(yield* store.get(hello, withDefaults), {
        enabled: true,
        name: "Mine",
      });
      assert.deepStrictEqual(yield* Fiber.join(next), Option.some({ enabled: true, name: "Mine" }));
      assert.deepStrictEqual(yield* store.getForClient(hello, withDefaults), { name: "Mine" });
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("tells clients the saved settings, then each save, with secrets redacted", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      yield* store.update(hello, settingsSchema, { count: 1 });
      const next = yield* store
        .clientChanges(hello, settingsSchema)
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild({ startImmediately: true }));

      yield* store.update(hello, settingsSchema, { name: "a", token: "s3cret" });
      assert.deepStrictEqual(yield* Fiber.join(next), [
        { count: 1 },
        { count: 1, name: "a", token: SECRET_REDACTED },
      ]);
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("keeps secrets out of settings.json and redacts them for clients", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const { secretsDir } = yield* ServerConfig.ServerConfig;

      assert.deepStrictEqual(
        yield* store.update(hello, settingsSchema, { name: "a", token: "s3cret" }),
        { name: "a", token: SECRET_REDACTED },
      );
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), {
        name: "a",
        token: "s3cret",
      });
      assert.deepStrictEqual(JSON.parse(yield* readSettingsFile), { name: "a" });

      yield* store.update(hello, settingsSchema, { name: "b", token: SECRET_REDACTED });
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), {
        name: "b",
        token: "s3cret",
      });

      yield* store.update(hello, settingsSchema, { token: null });
      assert.deepStrictEqual(yield* store.getForClient(hello, settingsSchema), { name: "b" });
      const secretNames = yield* FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.readDirectory(secretsDir),
      );
      assert.isFalse(secretNames.some((name) => name.startsWith(`plugin-${hello}.`)));
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("reads a secret field that names a stored secret, and redacts it for clients", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const reference = { provider: vault, reference: "vault://from-vault" };
      yield* store.update(hello, settingsSchema, { token: "typed" });

      assert.deepStrictEqual(yield* store.update(hello, settingsSchema, { token: reference }), {
        token: SECRET_REDACTED,
      });
      assert.deepStrictEqual(JSON.parse(yield* readSettingsFile), { token: reference });
      yield* store.forget(hello);
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), { token: "from-vault" });
      assert.deepStrictEqual(yield* store.getForClient(hello, settingsSchema), {
        token: SECRET_REDACTED,
      });

      const unreadable = yield* Effect.flip(
        store.update(hello, settingsSchema, {
          token: { provider: vault, reference: "vault://missing" },
        }),
      );
      assert.strictEqual(unreadable._tag, "PluginSettingsValidationError");
      assert.include(unreadable.message, "Work vault");
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), { token: "from-vault" });

      yield* store.update(hello, settingsSchema, { token: "typed again" });
      assert.deepStrictEqual(JSON.parse(yield* readSettingsFile), {});
      yield* store.forget(hello);
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), { token: "typed again" });
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("asks the vault again when a reference is saved again, or after a refresh", () => {
    let locked = true;
    const layerLockedVault = SecretResolver.layer({
      drivers: [
        defineSecretProviderDriver({
          kind: VAULT_KIND,
          definition: defineSecretProvider({
            kind: VAULT_KIND,
            label: "Vault",
            configSchema: Schema.Struct({}),
            isReference: (value) => value.startsWith("vault://"),
            referencePlaceholder: "vault://item",
            invalidReferenceMessage: "Use vault://item.",
          }),
          read: (_config, references) =>
            Effect.sync(() =>
              references.map((reference) =>
                locked ? undefined : reference.slice("vault://".length),
              ),
            ),
        }),
      ],
      secretProviders: Effect.succeed({
        [vault]: { kind: VAULT_KIND, label: "Work vault", config: {} },
      }),
    });
    const layer = Layer.mergeAll(PluginSettingsStore.layer, ServerSettings.layer).pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(layerLockedVault),
      Layer.provideMerge(ManagedPolicy.layerTest()),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-plugin-settings-test-" }),
        ),
      ),
    );
    const patterned: Schema.JsonObject = {
      ...settingsSchema,
      properties: {
        name: { type: "string" },
        token: { type: "string", format: "ciel-secret", pattern: "^unlocked$" },
      },
      required: ["token"],
    };
    return Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const token = { provider: vault, reference: "vault://unlocked" };
      yield* Effect.flip(store.update(hello, patterned, { token }));

      locked = false;
      yield* store.update(hello, patterned, { token });
      assert.deepStrictEqual(yield* store.get(hello, patterned), { token: "unlocked" });

      // A locked vault fails the plugin's read, but not a save that leaves the reference alone,
      // and the plugin hears nothing of that save rather than the redaction marker.
      locked = true;
      yield* store.invalidateSecrets;
      yield* Effect.flip(store.get(hello, patterned));
      const pluginView = yield* store
        .changes(hello)
        .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
      const clientView = yield* store
        .clientChanges(hello, patterned)
        .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
      yield* store.update(hello, patterned, { name: "kept" });
      yield* store.update(hello, patterned, { name: "echoed", token: SECRET_REDACTED });
      assert.deepStrictEqual(yield* Fiber.join(clientView), [
        { token: SECRET_REDACTED },
        { name: "kept", token: SECRET_REDACTED },
        { name: "echoed", token: SECRET_REDACTED },
      ]);

      locked = false;
      yield* store.invalidateSecrets;
      yield* store.update(hello, patterned, { name: "unlocked" });
      assert.deepStrictEqual(
        yield* Fiber.join(pluginView),
        Option.some({ name: "unlocked", token: "unlocked" }),
      );
    }).pipe(Effect.provide(layer));
  });

  it("refuses a schema that still marks a secret with T3's format", () => {
    assert.strictEqual(
      PluginSettingsStore.settingsSchemaProblem({
        type: "object",
        properties: { token: { type: "string", format: "t3-secret" } },
      })?.kind,
      "unreadable",
    );
  });

  it.effect("keeps the saved secret when the settings file cannot be written", () => {
    let refuseSave = false;
    // Refuses to move the written settings into place. Windows ignores a folder's mode, so a
    // read-only folder would not make the save fail there.
    const layerRefusedSave = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const settingsFile = (yield* Path.Path).join(hello, "settings.json");
        return {
          ...fileSystem,
          rename: (from: string, to: string) =>
            refuseSave && to.endsWith(settingsFile)
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    description: "settings.json is read-only.",
                  }),
                )
              : fileSystem.rename(from, to),
        };
      }),
    );
    return Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      yield* store.update(hello, settingsSchema, { name: "a", token: "old-secret" });
      refuseSave = true;
      const failed = yield* Effect.flip(
        store.update(hello, settingsSchema, { token: "new-secret" }),
      );
      refuseSave = false;
      // The secrets are written before the file, so the new one was saved and put back.
      assert.instanceOf(failed, PluginSettingsStore.PluginSettingsPersistenceError);
      assert.strictEqual(failed.operation, "write");
      assert.strictEqual((yield* store.get(hello, settingsSchema)).token, "old-secret");
    }).pipe(Effect.provide(layerTest().pipe(Layer.provide(layerRefusedSave))));
  });

  it.effect("puts back every secret of a save that failed partway", () => {
    const secondName = `plugin-${hello}.${Buffer.from("second").toString("base64url")}`;
    let refuse = (_name: string, _value: string) => false;
    return Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      yield* store.update(hello, twoSecrets, { first: "old-1", second: "old-2" });

      refuse = (name) => name === secondName;
      const failed = yield* Effect.flip(
        store.update(hello, twoSecrets, { first: "new-1", second: "new-2" }),
      );
      assert.strictEqual(failed._tag, "PluginSettingsPersistenceError");
      assert.deepStrictEqual(yield* store.get(hello, twoSecrets), {
        first: "old-1",
        second: "old-2",
      });

      // When putting the first secret back fails too, the caller hears that, not the first error.
      refuse = (name, value) => name === secondName || value === "old-1";
      const unrestored = yield* Effect.flip(
        store.update(hello, twoSecrets, { first: "new-1", second: "new-2" }),
      );
      assert.strictEqual(
        unrestored._tag === "PluginSettingsPersistenceError" ? unrestored.operation : undefined,
        "rollbackSecret",
      );
    }).pipe(Effect.provide(layerTestRefusing((name, value) => refuse(name, value))));
  });

  it.effect("clears secrets of fields a plugin renamed, and only its own", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const { secretsDir } = yield* ServerConfig.ServerConfig;
      const renamed: Schema.JsonObject = {
        type: "object",
        properties: { apiKey: { type: "string", format: "ciel-secret" } },
      };
      const longerId = PluginId.make("hello-world");
      yield* store.update(hello, settingsSchema, { token: "old-secret" });
      yield* store.update(hello, renamed, { apiKey: "new-secret" });
      yield* store.update(longerId, settingsSchema, { token: "other-secret" });

      yield* store.clear(hello, renamed);

      const secretNames = yield* FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.readDirectory(secretsDir),
      );
      assert.isFalse(secretNames.some((name) => name.startsWith(`plugin-${hello}.`)));
      assert.deepStrictEqual(yield* store.get(longerId, settingsSchema), { token: "other-secret" });
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("refuses a save that waited behind a clear of the plugin", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const clearing = yield* store
        .clear(hello, settingsSchema)
        .pipe(Effect.forkChild({ startImmediately: true }));

      const refused = yield* Effect.flip(store.update(hello, settingsSchema, { token: "late" }));
      yield* Fiber.join(clearing);

      assert.strictEqual(refused._tag, "PluginSettingsPersistenceError");
      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), {});
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("reads the file again when it is forgotten while a read was loading it", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const reading = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let hold = true;
      // Holds the first read of the plugin's settings after it read the file.
      const layerHeldRead = Layer.effect(
        FileSystem.FileSystem,
        FileSystem.FileSystem.use((fileSystem) =>
          Effect.succeed({
            ...fileSystem,
            readFileString: (file: string, encoding?: string) =>
              fileSystem.readFileString(file, encoding).pipe(
                Effect.tap(() => {
                  if (!hold || !file.endsWith(path.join(hello, "settings.json")))
                    return Effect.void;
                  hold = false;
                  return Deferred.succeed(reading, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                  );
                }),
              ),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const store = yield* PluginSettingsStore.PluginSettingsStore;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const file = `${stateDir}/plugin-data/${hello}/settings.json`;
        yield* fileSystem.makeDirectory(`${stateDir}/plugin-data/${hello}`, { recursive: true });
        yield* fileSystem.writeFileString(file, '{ "name": "before" }');
        const loading = yield* store
          .get(hello, undefined)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(reading);
        yield* fileSystem.writeFileString(file, '{ "name": "after" }');
        const forgetting = yield* store
          .forget(hello)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(loading);
        yield* Fiber.join(forgetting);
        assert.deepStrictEqual(yield* store.get(hello, undefined), { name: "after" });
      }).pipe(Effect.provide(layerTest().pipe(Layer.provide(layerHeldRead))));
    }),
  );

  it.effect("lets a plugin save its settings, secrets included, through its API", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const api = makePluginApi({
        id: hello,
        name: "Hello",
        rootDir: "",
        settingsSchema,
        activation: makePluginActivation(yield* PubSub.sliding<PluginPublication>(1)),
        context: yield* Effect.context<never>(),
        // The settings store is all a settings call reaches; the rest is built but not called.
        services: {
          settings: store,
          crypto: yield* SecureRandom.SecureRandom,
        } as unknown as PluginApiServices,
        onFailure: () => undefined,
      });

      yield* Effect.promise(() => api.settings.update({ name: "a", token: "from-oauth" }));
      yield* Effect.promise(() => api.settings.update({ name: null }));
      const refused = yield* Effect.promise(() =>
        api.settings.update({ count: -1 }).then(
          () => "",
          (error: Error) => error.message,
        ),
      );

      assert.deepStrictEqual(yield* Effect.promise(() => api.settings.get()), {
        token: "from-oauth",
      });
      assert.deepStrictEqual(yield* store.getForClient(hello, settingsSchema), {
        token: SECRET_REDACTED,
      });
      assert.include(refused, "greater than or equal to 0");
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("keeps plugin settings when the server saves its own settings", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      yield* store.update(hello, settingsSchema, { count: 2, token: "s3cret" });

      yield* serverSettings.updateSettings({ addProjectBaseDirectory: "~/next" });

      assert.deepStrictEqual(yield* store.get(hello, settingsSchema), {
        count: 2,
        token: "s3cret",
      });
    }).pipe(Effect.provide(layerTest())),
  );

  it.effect("emits the plugin view after an update of that plugin", () =>
    Effect.gen(function* () {
      const store = yield* PluginSettingsStore.PluginSettingsStore;
      const next = yield* store
        .changes(hello)
        .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));

      yield* store.update(PluginId.make("other"), undefined, { count: 9 });
      yield* store.update(hello, settingsSchema, { count: 3, token: "s3cret" });

      assert.deepStrictEqual(yield* Fiber.join(next), Option.some({ count: 3, token: "s3cret" }));
    }).pipe(Effect.provide(layerTest())),
  );
});
