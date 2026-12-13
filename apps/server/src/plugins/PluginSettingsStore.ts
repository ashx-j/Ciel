import {
  isSecretReference,
  PluginId,
  type SecretReference,
  SettingsSecretUnresolvedError,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as JsonSchema from "effect/JsonSchema";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import { asJsonObject, isJson } from "./api/facade.ts";

// The Settings page shows the summary, so it stays readable when a patch breaks many fields.
const MAX_VALIDATION_SUMMARY_LENGTH = 1000;
const MAX_SCHEMA_REASON_LENGTH = 500;

const persistenceOperations = {
  read: "read the settings",
  write: "save the settings",
  readSecret: "read a secret setting",
  writeSecret: "save a secret setting",
  rollbackSecret: "restore the secret settings after a failed save",
} as const;

export class PluginSettingsPersistenceError extends Schema.TaggedError<PluginSettingsPersistenceError>()(
  "PluginSettingsPersistenceError",
  {
    pluginId: PluginId,
    operation: Schema.Literals(["read", "write", "readSecret", "writeSecret", "rollbackSecret"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${persistenceOperations[this.operation]} of plugin ${this.pluginId}.`;
  }
}

export class PluginSettingsSchemaError extends Schema.TaggedError<PluginSettingsSchemaError>()(
  "PluginSettingsSchemaError",
  {
    pluginId: PluginId,
    /** The importer's reason, which comes from the plugin's own manifest. */
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Plugin ${this.pluginId} has a settings schema Ciel cannot validate: ${this.reason}`;
  }
}

export class PluginSettingsValidationError extends Schema.TaggedError<PluginSettingsValidationError>()(
  "PluginSettingsValidationError",
  {
    pluginId: PluginId,
    summary: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid settings for plugin ${this.pluginId}: ${this.summary}`;
  }
}

export class PluginSettingsStore extends Context.Service<
  PluginSettingsStore,
  {
    /** Stored settings with secret values, over the schema's top-level defaults, for the plugin. */
    readonly get: (
      pluginId: PluginId,
      settingsSchema: Schema.JsonObject | undefined,
    ) => Effect.Effect<Schema.JsonObject, PluginSettingsPersistenceError>;
    /**
     * Stored settings for clients, without defaults. A secret that has a value reads as
     * `SECRET_REDACTED`.
     */
    readonly getForClient: (
      pluginId: PluginId,
      settingsSchema: Schema.JsonObject | undefined,
    ) => Effect.Effect<Schema.JsonObject, PluginSettingsPersistenceError>;
    /**
     * Merges `patch` over the stored settings at the top level, where `null` removes a key and
     * `SECRET_REDACTED` keeps a secret, validates the result, saves it and returns the client view.
     * Stored keys a schema with `additionalProperties: false` no longer lists are dropped first.
     * A save that a `clear` of the plugin overtakes fails instead of writing.
     */
    readonly update: (
      pluginId: PluginId,
      settingsSchema: Schema.JsonObject | undefined,
      patch: Schema.JsonObject,
      patchSecrets?: PatchSecrets,
    ) => Effect.Effect<
      Schema.JsonObject,
      PluginSettingsPersistenceError | PluginSettingsSchemaError | PluginSettingsValidationError
    >;
    /**
     * Asks the secret providers again for the references `patch` sets, so a save retries one that
     * failed before. `update` does this itself unless it is given the result, which lets a caller
     * read before taking a lock that a slow unlock prompt would hold.
     */
    readonly readPatchSecrets: (
      settingsSchema: Schema.JsonObject | undefined,
      patch: Schema.JsonObject,
    ) => Effect.Effect<PatchSecrets>;
    /** Forgets every secret reference read for plugin settings, so the next read asks again. */
    readonly invalidateSecrets: Effect.Effect<void>;
    /**
     * The plugin view after each successful `update` of that plugin, except one that leaves a
     * secret reference it cannot read now in place.
     */
    readonly changes: (pluginId: PluginId) => Stream.Stream<Schema.JsonObject>;
    /** The client view, as `getForClient` reads it, now and after each successful `update`. */
    readonly clientChanges: (
      pluginId: PluginId,
      settingsSchema: Schema.JsonObject | undefined,
    ) => Stream.Stream<Schema.JsonObject, PluginSettingsPersistenceError>;
    /** Drops what was read for the plugin, so its next read sees edits made by hand. */
    readonly forget: (pluginId: PluginId) => Effect.Effect<void>;
    /** Deletes the plugin's settings file and every secret it saved, under any field name. */
    readonly clear: (
      pluginId: PluginId,
      settingsSchema: Schema.JsonObject | undefined,
    ) => Effect.Effect<void, PluginSettingsPersistenceError>;
  }
>()("t3/plugins/PluginSettingsStore") {}

interface StoredSettings {
  readonly values: Schema.JsonObject;
  // A secret reference is not itself a secret, so it is saved in settings.json under its field.
  readonly secrets: Readonly<Record<string, SettingsSecretValue>>;
}

/** What the secret providers answered for each secret field a patch points at a reference. */
export type PatchSecrets = ReadonlyMap<string, string | undefined>;

interface SettingsChange {
  readonly pluginId: PluginId;
  // Unset when a secret could not be read, so the plugin never gets the redaction marker as one.
  readonly settings: Schema.JsonObject | undefined;
  readonly clientSettings: Schema.JsonObject;
}

const SettingsJson = fromJsonStringPretty(Schema.JsonObject);
const decodeSettingsJson = Schema.decodeUnknownEffect(SettingsJson);
const encodeSettingsJson = Schema.encodeEffect(SettingsJson);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Typed values of top-level string fields with `format: "ciel-secret"` live in ServerSecretStore,
// never settings.json.
const secretFields = (settingsSchema: Schema.JsonObject | undefined): ReadonlySet<string> => {
  const properties = settingsSchema?.properties;
  if (!Predicate.isObject(properties)) return new Set();
  return new Set(
    Object.entries(properties).flatMap(([field, property]) =>
      Predicate.isObject(property) &&
      property.type === "string" &&
      property.format === "ciel-secret"
        ? [field]
        : [],
    ),
  );
};

/**
 * JSON Pointers to the places a schema marks `ciel-secret` other than top-level string fields, whose
 * values are saved in plain text with the rest.
 */
export const secretsOutsideStore = (settingsSchema: Schema.JsonObject): ReadonlyArray<string> => {
  const properties = settingsSchema.properties;
  const stored = new Set(
    [...secretFields(settingsSchema)].map((field) =>
      Predicate.isObject(properties) ? properties[field] : undefined,
    ),
  );
  const found: Array<string> = [];
  const visit = (value: unknown, pointer: string) => {
    if (typeof value !== "object" || value === null) return;
    if ("format" in value && value.format === "ciel-secret" && !stored.has(value)) {
      found.push(pointer === "" ? "/" : pointer);
    }
    for (const [key, child] of Object.entries(value)) {
      visit(child, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    }
  };
  visit(settingsSchema, "");
  return found;
};

// Top-level `default`s, which the plugin reads for fields nobody saved. Secrets have none.
const defaultsOf = (settingsSchema: Schema.JsonObject | undefined): Schema.JsonObject => {
  const properties = settingsSchema?.properties;
  if (!Predicate.isObject(properties)) return {};
  const secrets = secretFields(settingsSchema);
  return Object.fromEntries(
    Object.entries(properties).flatMap(([field, property]) =>
      Predicate.isObject(property) && !secrets.has(field) && isJson(property.default)
        ? [[field, property.default]]
        : [],
    ),
  );
};

// Keys saved under an older schema that a closed schema no longer lists. Validating them would
// refuse every save, and the form cannot remove a key it does not show.
const keysOutside = (settingsSchema: Schema.JsonObject | undefined, values: Schema.JsonObject) => {
  const properties = settingsSchema?.properties;
  if (settingsSchema?.additionalProperties !== false || !Predicate.isObject(properties)) return [];
  return Object.keys(values).filter((key) => !Object.hasOwn(properties, key));
};

// Secret names become file names, so the field is base64url encoded. Neither that nor a plugin id
// has a dot, so the prefix names exactly one plugin's secrets.
const secretPrefix = (pluginId: PluginId) => `plugin-${pluginId}.`;
const secretName = (pluginId: PluginId, field: string) =>
  `${secretPrefix(pluginId)}${Buffer.from(field, "utf8").toString("base64url")}`;

const formatPathSegment = (segment: PropertyKey | { readonly key: PropertyKey }) => {
  const key = Predicate.isObject(segment) ? segment.key : segment;
  return typeof key === "number" ? `[${key}]` : `["${String(key)}"]`;
};

// Issues never carry input values because decoding does not set `reportInput`.
const summarizeIssue = (issue: SchemaIssue.Issue) => {
  const summary = SchemaIssue.makeFormatterStandardSchemaV1()(issue)
    .issues.map(({ path, message }) =>
      path === undefined || path.length === 0
        ? message
        : `at ${path.map(formatPathSegment).join("")}: ${message}`,
    )
    .join("; ");
  return summary.length > MAX_VALIDATION_SUMMARY_LENGTH
    ? `${summary.slice(0, MAX_VALIDATION_SUMMARY_LENGTH - 1)}…`
    : summary;
};

const compileSettingsSchema = (settingsSchema: Schema.JsonObject) =>
  Result.try(() =>
    Schema.decodeUnknownResult(
      // Imported JSON Schemas need no decoding services, which `Schema.Top` cannot express.
      Schema.make<Schema.Decoder<unknown>>(
        SchemaRepresentation.fromJsonSchemaDocument(
          JsonSchema.fromSchemaDraft2020_12(settingsSchema),
          // Plugins are trusted code, so their patterns are applied rather than rejected.
          { patterns: "apply" },
        ).ast,
      ),
      { onExcessProperty: "error", errors: "all" },
    ),
  );

const importerReason = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).slice(0, MAX_SCHEMA_REASON_LENGTH);

const hasFormat = (value: unknown, format: string): boolean =>
  typeof value === "object" &&
  value !== null &&
  (("format" in value && value.format === format) ||
    Object.values(value).some((child) => hasFormat(child, format)));

/**
 * What would make saving a plugin's settings fail whatever the user enters: a schema the importer
 * cannot read, or a top-level default its own field rejects. Fields with no default are the
 * user's to fill, so `required` is left out when checking the defaults.
 */
export const settingsSchemaProblem = (settingsSchema: Schema.JsonObject) => {
  if (hasFormat(settingsSchema, "t3-secret")) {
    return {
      kind: "unreadable",
      reason:
        'format "t3-secret" is now "ciel-secret". Without the rename the field is saved as plain text.',
    } as const;
  }
  const { required: _required, ...withoutRequired } = settingsSchema;
  const validator = compileSettingsSchema(withoutRequired);
  if (Result.isFailure(validator)) {
    return { kind: "unreadable", reason: importerReason(validator.failure) } as const;
  }
  const validation = validator.success(defaultsOf(settingsSchema));
  return Result.isFailure(validation)
    ? ({ kind: "default", reason: summarizeIssue(validation.failure.issue) } as const)
    : undefined;
};

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const secretResolver = yield* SecretResolver.SecretResolver;
  // Saves and clears of one plugin take turns; other plugins' saves run alongside.
  const locks = yield* KeyedLock.make<PluginId>();
  // Counts each plugin's clears, so a save that waited behind one knows its plugin was removed.
  const clears = new Map<PluginId, number>();
  // What the files hold, kept until the plugin's next save, clear or `forget`.
  // The schema decides which secrets were read, so a different one reads again.
  const cache = new Map<
    PluginId,
    { readonly settingsSchema: Schema.JsonObject | undefined; readonly stored: StoredSettings }
  >();
  // Sliding, so a subscriber that stops pulling drops old changes instead of blocking `update`.
  const changesPubSub = yield* PubSub.sliding<SettingsChange>(64);
  // Keyed by schema identity: a reloaded plugin brings a new manifest object.
  const validators = new WeakMap<Schema.JsonObject, ReturnType<typeof compileSettingsSchema>>();

  const settingsPath = (pluginId: PluginId) =>
    path.join(stateDir, "plugin-data", pluginId, "settings.json");

  const compiled = (settingsSchema: Schema.JsonObject) => {
    let validator = validators.get(settingsSchema);
    if (validator === undefined) {
      validator = compileSettingsSchema(settingsSchema);
      validators.set(settingsSchema, validator);
    }
    return validator;
  };

  // `anyValue` fields accept every value but stay present for `required`.
  const validatorFor = (
    pluginId: PluginId,
    settingsSchema: Schema.JsonObject,
    anyValue: ReadonlyArray<string> = [],
  ) => {
    const validator =
      anyValue.length === 0
        ? compiled(settingsSchema)
        : compileSettingsSchema({
            ...settingsSchema,
            properties: {
              ...asJsonObject(settingsSchema.properties),
              ...Object.fromEntries(anyValue.map((field) => [field, {}])),
            },
          });
    return Result.isSuccess(validator)
      ? Effect.succeed(validator.success)
      : Effect.fail(
          new PluginSettingsSchemaError({
            pluginId,
            reason: importerReason(validator.failure),
            cause: validator.failure,
          }),
        );
  };

  // Shares the span of the public operation that reads.
  const load = Effect.fnUntraced(
    function* (pluginId: PluginId, fields: ReadonlySet<string>) {
      const raw = yield* fileSystem.readFileString(settingsPath(pluginId)).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeedNone,
        ),
      );
      const stored = Option.isSome(raw) ? yield* decodeSettingsJson(raw.value) : {};
      const values = Object.fromEntries(Object.entries(stored).filter(([key]) => !fields.has(key)));
      const references = Object.entries(stored).flatMap(([field, value]) =>
        fields.has(field) && isSecretReference(value) ? [[field, value] as const] : [],
      );
      const referenced = new Set(references.map(([field]) => field));
      const literals = yield* Effect.forEach(
        [...fields].filter((field) => !referenced.has(field)),
        (field) =>
          secretStore.get(secretName(pluginId, field)).pipe(
            Effect.mapError(
              (cause) =>
                new PluginSettingsPersistenceError({ pluginId, operation: "readSecret", cause }),
            ),
            Effect.map(Option.map((bytes) => [field, textDecoder.decode(bytes)] as const)),
          ),
        { concurrency: "unbounded" },
      );
      return {
        values,
        secrets: Object.fromEntries([
          ...literals.flatMap((secret) => Option.toArray(secret)),
          ...references,
        ]),
      } satisfies StoredSettings;
    },
    (effect, pluginId) =>
      effect.pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            Effect.fail(new PluginSettingsPersistenceError({ pluginId, operation: "read", cause })),
          SchemaError: (cause) =>
            Effect.fail(new PluginSettingsPersistenceError({ pluginId, operation: "read", cause })),
        }),
      ),
  );

  const cached = (pluginId: PluginId, settingsSchema: Schema.JsonObject | undefined) => {
    const entry = cache.get(pluginId);
    return entry !== undefined && entry.settingsSchema === settingsSchema
      ? entry.stored
      : undefined;
  };

  // A miss reads under the lock, so a read that a save overtakes cannot cache what it replaced.
  const read = (pluginId: PluginId, settingsSchema: Schema.JsonObject | undefined) =>
    Effect.suspend(() => {
      const hit = cached(pluginId, settingsSchema);
      if (hit !== undefined) return Effect.succeed(hit);
      return locks.withLock(
        pluginId,
        Effect.suspend(() => {
          const filled = cached(pluginId, settingsSchema);
          if (filled !== undefined) return Effect.succeed(filled);
          return load(pluginId, secretFields(settingsSchema)).pipe(
            Effect.tap((stored) =>
              Effect.sync(() => cache.set(pluginId, { settingsSchema, stored })),
            ),
          );
        }),
      );
    });

  const clientView = ({ values, secrets }: StoredSettings): Schema.JsonObject => ({
    ...values,
    ...Object.fromEntries(Object.keys(secrets).map((field) => [field, SECRET_REDACTED])),
  });

  // Every reference read for a plugin, so `invalidateSecrets` forgets only plugin settings' ones.
  const readReferences = new Map<string, SecretReference>();
  const readSecrets = (
    references: ReadonlyArray<SecretReference>,
    options?: { readonly fresh?: boolean },
  ) => {
    for (const reference of references) {
      readReferences.set(`${reference.provider}\u0000${reference.reference}`, reference);
    }
    return secretResolver.read(references, options);
  };

  const referencesIn = (secrets: Readonly<Record<string, unknown>>) =>
    Object.entries(secrets).flatMap(([field, value]) =>
      isSecretReference(value) ? [[field, value] as const] : [],
    );

  // One read for every reference. `known` holds answers already read, such as a patch's fresh
  // ones. A reference in `lenient` that cannot be read is left out; any other fails, so a plugin
  // never mistakes it for an unset secret.
  const resolveSecrets = Effect.fnUntraced(function* (
    secrets: StoredSettings["secrets"],
    known: PatchSecrets = new Map(),
    lenient: ReadonlySet<string> = new Set(),
  ) {
    const unread = referencesIn(secrets).filter(([field]) => !known.has(field));
    const answers = yield* readSecrets(unread.map(([, reference]) => reference));
    const read = new Map([
      ...known,
      ...unread.map(([field], index) => [field, answers[index]] as const),
    ]);
    const resolved: Record<string, string> = {};
    for (const [field, value] of Object.entries(secrets)) {
      if (!isSecretReference(value)) {
        resolved[field] = value;
        continue;
      }
      const secret = read.get(field);
      if (secret !== undefined && secret.trim() !== "") resolved[field] = secret;
      else if (!lenient.has(field)) {
        return yield* new SettingsSecretUnresolvedError({
          provider: yield* secretResolver.label(value.provider),
        });
      }
    }
    return resolved;
  });

  const readPatchSecrets = Effect.fn("PluginSettingsStore.readPatchSecrets")(function* (
    settingsSchema: Schema.JsonObject | undefined,
    patch: Schema.JsonObject,
  ) {
    const fields = secretFields(settingsSchema);
    const references = referencesIn(patch).filter(([field]) => fields.has(field));
    if (references.length === 0) return new Map() satisfies PatchSecrets;
    const answers = yield* readSecrets(
      references.map(([, reference]) => reference),
      { fresh: true },
    );
    return new Map(
      references.map(([field], index) => [field, answers[index]]),
    ) satisfies PatchSecrets;
  });

  const get = Effect.fn("PluginSettingsStore.get")(function* (
    pluginId: PluginId,
    settingsSchema: Schema.JsonObject | undefined,
  ) {
    const { values, secrets } = yield* read(pluginId, settingsSchema);
    const resolved = yield* resolveSecrets(secrets).pipe(
      Effect.mapError(
        (cause) => new PluginSettingsPersistenceError({ pluginId, operation: "readSecret", cause }),
      ),
    );
    return { ...defaultsOf(settingsSchema), ...values, ...resolved } satisfies Schema.JsonObject;
  });

  const getForClient = Effect.fn("PluginSettingsStore.getForClient")(function* (
    pluginId: PluginId,
    settingsSchema: Schema.JsonObject | undefined,
  ) {
    return clientView(yield* read(pluginId, settingsSchema));
  });

  const update = Effect.fn("PluginSettingsStore.update")(function* (
    pluginId: PluginId,
    settingsSchema: Schema.JsonObject | undefined,
    patch: Schema.JsonObject,
    patchSecrets?: PatchSecrets,
  ) {
    const fields = secretFields(settingsSchema);
    const fresh = patchSecrets ?? (yield* readPatchSecrets(settingsSchema, patch));
    // Fails early on a schema the importer cannot read.
    if (settingsSchema !== undefined) yield* validatorFor(pluginId, settingsSchema);
    const clearsBefore = clears.get(pluginId) ?? 0;
    return yield* locks.withLock(
      pluginId,
      Effect.gen(function* () {
        if ((clears.get(pluginId) ?? 0) !== clearsBefore) {
          return yield* new PluginSettingsPersistenceError({
            pluginId,
            operation: "write",
            cause: new Error("The plugin's settings were deleted before this save ran."),
          });
        }
        const current = yield* load(pluginId, fields);
        const stale = keysOutside(settingsSchema, current.values);
        if (stale.length > 0) {
          yield* Effect.logWarning("dropping plugin settings its schema no longer has", {
            pluginId,
            keys: stale,
          });
        }
        const merged: Record<string, Schema.Json> = { ...current.values, ...current.secrets };
        for (const key of stale) delete merged[key];
        for (const [key, value] of Object.entries(patch)) {
          if (fields.has(key) && value === SECRET_REDACTED) continue;
          if (value === null) delete merged[key];
          else merged[key] = value;
        }

        const next: StoredSettings = {
          values: Object.fromEntries(Object.entries(merged).filter(([key]) => !fields.has(key))),
          secrets: Object.fromEntries(
            Object.entries(merged).filter(
              (entry): entry is [string, SettingsSecretValue] =>
                fields.has(entry[0]) &&
                (typeof entry[1] === "string" || isSecretReference(entry[1])),
            ),
          ),
        };
        // A reference this patch leaves alone, by omitting it or sending the redaction marker, was
        // checked when it was saved, so one that cannot be read now does not stop a save of other
        // fields.
        const untouched = new Set(
          Object.keys(next.secrets).filter(
            (field) => !Object.hasOwn(patch, field) || patch[field] === SECRET_REDACTED,
          ),
        );
        const resolved = yield* resolveSecrets(next.secrets, fresh, untouched).pipe(
          Effect.mapError(
            (cause) => new PluginSettingsValidationError({ pluginId, summary: cause.message }),
          ),
        );
        const unreadable = Object.keys(next.secrets).filter(
          (field) => !Object.hasOwn(resolved, field),
        );

        // Checked as the plugin reads them: over the schema's defaults, and with secrets' real
        // values, so a required field that has a default or a secret passes. Defaults aren't saved.
        const validate =
          settingsSchema === undefined
            ? undefined
            : yield* validatorFor(pluginId, settingsSchema, unreadable);
        const validation = validate?.({ ...defaultsOf(settingsSchema), ...merged, ...resolved });
        if (validation !== undefined && Result.isFailure(validation)) {
          return yield* new PluginSettingsValidationError({
            pluginId,
            summary: summarizeIssue(validation.failure.issue),
          });
        }

        // The secret store keeps only typed values.
        const writeSecret = (field: string, value: SettingsSecretValue | undefined) => {
          const name = secretName(pluginId, field);
          return typeof value === "string"
            ? secretStore.set(name, textEncoder.encode(value))
            : secretStore.remove(name);
        };
        const references = Object.entries(next.secrets).filter(([, value]) =>
          isSecretReference(value),
        );
        const changed = Array.from(fields).filter(
          (field) => next.secrets[field] !== current.secrets[field],
        );
        const save = Effect.gen(function* () {
          for (const field of changed) {
            yield* writeSecret(field, next.secrets[field]).pipe(
              Effect.mapError(
                (cause) =>
                  new PluginSettingsPersistenceError({
                    pluginId,
                    operation: "writeSecret",
                    cause,
                  }),
              ),
            );
          }
          yield* encodeSettingsJson({ ...next.values, ...Object.fromEntries(references) }).pipe(
            Effect.flatMap((contents) =>
              writeFileStringAtomically({ filePath: settingsPath(pluginId), contents }),
            ),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.mapError(
              (cause) =>
                new PluginSettingsPersistenceError({ pluginId, operation: "write", cause }),
            ),
          );
        });
        // A save that failed changes nothing, secrets included. Every changed secret is put
        // back, also after one of them fails to, and a failed restore is what the caller hears.
        const rollback = Effect.forEach(changed, (field) =>
          Effect.exit(writeSecret(field, current.secrets[field])),
        ).pipe(
          Effect.flatMap((exits) => {
            const failed = exits.find(Exit.isFailure);
            return failed === undefined
              ? Effect.void
              : Effect.fail(
                  new PluginSettingsPersistenceError({
                    pluginId,
                    operation: "rollbackSecret",
                    cause: Cause.squash(failed.cause),
                  }),
                );
          }),
        );
        cache.delete(pluginId);
        // Cancelling a save halfway would leave the same mix of old and new secrets.
        yield* save.pipe(
          // A failed rollback replaces the save's error.
          Effect.tapError((error) =>
            rollback.pipe(
              Effect.tapError(() =>
                Effect.logError("plugin settings save failed and its secrets were not restored", {
                  pluginId,
                  failure: error.message,
                }),
              ),
            ),
          ),
          Effect.uninterruptible,
        );
        cache.set(pluginId, { settingsSchema, stored: next });

        const clientSettings = clientView(next);
        yield* PubSub.publish(changesPubSub, {
          pluginId,
          settings:
            unreadable.length === 0
              ? { ...defaultsOf(settingsSchema), ...next.values, ...resolved }
              : undefined,
          clientSettings,
        });
        return clientSettings;
      }),
    );
  });

  const changesOf = (pluginId: PluginId) =>
    Stream.fromPubSub(changesPubSub).pipe(Stream.filter((change) => change.pluginId === pluginId));
  const changes = (pluginId: PluginId) =>
    changesOf(pluginId).pipe(
      Stream.filterMap((change) =>
        change.settings === undefined ? Result.failVoid : Result.succeed(change.settings),
      ),
    );
  // Subscribes before it reads, so a save between the read and the first change is not lost.
  const clientChanges = (pluginId: PluginId, settingsSchema: Schema.JsonObject | undefined) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changesPubSub);
        const current = yield* getForClient(pluginId, settingsSchema);
        return Stream.fromSubscription(subscription).pipe(
          Stream.filter((change) => change.pluginId === pluginId),
          Stream.map((change) => change.clientSettings),
          Stream.prepend([current]),
        );
      }),
    );

  const clear: PluginSettingsStore["Service"]["clear"] = Effect.fn("PluginSettingsStore.clear")(
    function* (pluginId, settingsSchema) {
      const removeAll = Effect.gen(function* () {
        const prefix = secretPrefix(pluginId);
        const names =
          secretStore.directory === undefined
            ? Array.from(secretFields(settingsSchema), (field) => secretName(pluginId, field))
            : // Also secrets of fields the plugin has since renamed or removed.
              (yield* fileSystem.readDirectory(secretStore.directory).pipe(
                Effect.mapError(
                  (cause) =>
                    new PluginSettingsPersistenceError({
                      pluginId,
                      operation: "readSecret",
                      cause,
                    }),
                ),
              )).flatMap((file) =>
                file.startsWith(prefix) && file.endsWith(".bin")
                  ? [file.slice(0, -".bin".length)]
                  : [],
              );
        for (const name of names) {
          yield* secretStore
            .remove(name)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new PluginSettingsPersistenceError({ pluginId, operation: "writeSecret", cause }),
              ),
            );
        }
        yield* fileSystem
          .remove(path.dirname(settingsPath(pluginId)), { recursive: true, force: true })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PluginSettingsPersistenceError({ pluginId, operation: "write", cause }),
            ),
          );
      });
      yield* locks.withLock(
        pluginId,
        removeAll.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              cache.delete(pluginId);
              clears.set(pluginId, (clears.get(pluginId) ?? 0) + 1);
            }),
          ),
        ),
      );
    },
  );

  // Under the lock, so a read already loading cannot cache what the file held before.
  const forget = (pluginId: PluginId) =>
    locks.withLock(
      pluginId,
      Effect.sync(() => {
        cache.delete(pluginId);
      }),
    );

  const invalidateSecrets = Effect.suspend(() => {
    const references = [...readReferences.values()];
    readReferences.clear();
    return secretResolver.invalidate(references);
  });

  return PluginSettingsStore.of({
    get,
    getForClient,
    update,
    readPatchSecrets,
    invalidateSecrets,
    changes,
    clientChanges,
    forget,
    clear,
  });
});

export const layer = Layer.effect(PluginSettingsStore, make);
