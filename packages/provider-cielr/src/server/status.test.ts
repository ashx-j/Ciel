// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { CielrChatgptSettings, CielrClaudeSettings } from "../settings.ts";
import {
  CIELR_FAILED_REFRESH_RETRY_MS,
  CIELR_SIGNED_OUT_REFRESH_INTERVAL_MS,
  cielrNeedsRefresh,
  cielrStatusReading,
  makeCielrStatusChecker,
} from "./status.ts";
import { cielrWireMismatch } from "./wireCheck.ts";

// The status document from reference/contract.md, "Commands".
const contractExample = {
  name: "cielr",
  version: "0.1.0",
  wireVersion: 1,
  route: "claude",
  label: "Claude subscription",
  state: "ready",
  detail: "",
  checkedAt: "2026-12-01T12:00:00Z",
  models: [
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      default: true,
      contextWindow: 200000,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      images: true,
    },
  ],
  usageLimits: {
    checkedAt: "2026-12-01T11:58:00Z",
    windows: [
      {
        id: "session",
        kind: "session",
        label: "5 hour limit",
        usedPercent: 41,
        resetsAt: "2026-12-01T15:00:00Z",
      },
    ],
  },
} as const;

const settings = Schema.decodeSync(CielrClaudeSettings)({ enabled: true });
const defaultSettings = Schema.decodeSync(CielrChatgptSettings)({});
const chatgptSettings = { ...defaultSettings, enabled: true };
const environment = { PATH: process.env.PATH };
const bundled = { command: "/opt/ciel/cielr/linux-x64/cielr", source: "bundled" } as const;
const read = (
  document: unknown,
  binary: Parameters<typeof cielrStatusReading>[0]["binary"] = bundled,
) =>
  cielrStatusReading({
    route: "claude",
    stdout: typeof document === "string" ? document : JSON.stringify(document),
    binary,
    settings,
    checkedAt: "2026-12-01T12:00:01.000Z",
  });

describe("cielrStatusReading", () => {
  it("maps a ready route: version, models with efforts, default, usage and all runtime modes", () => {
    const { snapshot, state, contextWindows } = read(contractExample);
    assert.strictEqual(state, "ready");
    assert.deepEqual(
      {
        status: snapshot.status,
        version: snapshot.version,
        auth: snapshot.auth,
        message: snapshot.message,
        supportedRuntimeModes: snapshot.supportedRuntimeModes,
      },
      {
        status: "ready",
        version: "0.1.0",
        auth: { status: "authenticated", label: "Claude subscription" },
        message: "Runs /opt/ciel/cielr/linux-x64/cielr, from the cielr bundled with Ciel.",
        supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      },
    );
    assert.deepEqual(snapshot.models, [
      {
        slug: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        isCustom: false,
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium" },
                { id: "high", label: "High", isDefault: true },
                { id: "xhigh", label: "Extra high" },
                { id: "max", label: "Max" },
              ],
              currentValue: "high",
            },
          ],
        },
      },
    ]);
    assert.deepEqual(snapshot.usageLimits, contractExample.usageLimits);
    assert.deepEqual([...contextWindows], [["claude-sonnet-5-5", 200000]]);
  });

  it("maps the ChatGPT route's link to its usage page as it is", () => {
    const usageLimits = {
      checkedAt: "2026-12-01T11:58:00Z",
      windows: [],
      externalUsage: { label: "Manage usage", url: "https://chatgpt.com/settings/usage" },
    };
    const { snapshot } = read({ ...contractExample, route: "chatgpt", usageLimits });
    assert.deepEqual(snapshot.usageLimits, usageLimits);
  });

  it("leaves a field cielR left out unknown", () => {
    const { snapshot, contextWindows } = read({
      name: "cielr",
      wireVersion: 1,
      state: "ready",
      models: [{ id: "claude-opus-5-5", default: true }],
    });
    assert.strictEqual(snapshot.version, null);
    assert.isUndefined(snapshot.usageLimits);
    assert.deepEqual(snapshot.models, [
      {
        slug: "claude-opus-5-5",
        name: "claude-opus-5-5",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [] },
      },
    ]);
    assert.strictEqual(contextWindows.size, 0);
  });

  it("offers no models for new threads in the 3 other states", () => {
    const cases = [
      ["uninitialized", "", "warning", "unknown", "cielR has not checked this route yet."],
      [
        "signed_out",
        "Run `cielr login claude` to sign in.",
        "error",
        "unauthenticated",
        "Run `cielr login claude` to sign in.",
      ],
      [
        "unavailable",
        "Claude Code 2.0.1 is older than 2.1.0.",
        "error",
        "unknown",
        "Claude Code 2.0.1 is older than 2.1.0.",
      ],
    ] as const;
    for (const [cielrState, detail, status, auth, message] of cases) {
      const { snapshot, state } = read({ ...contractExample, state: cielrState, detail });
      assert.strictEqual(state, cielrState);
      assert.deepEqual(
        {
          status: snapshot.status,
          auth: snapshot.auth.status,
          models: snapshot.models,
          message: snapshot.message,
        },
        {
          status,
          auth,
          models: [],
          message: `${message} Runs /opt/ciel/cielr/linux-x64/cielr, from the cielr bundled with Ciel.`,
        },
      );
    }
  });

  it("refuses a program that is not cielR, when its document names another program", () => {
    for (const stdout of [{ ...contractExample, name: "cielr-proxy" }, { name: "cielr-proxy" }]) {
      const { snapshot, state } = read(stdout, { command: "cielr", source: "path" });
      assert.isUndefined(state);
      assert.strictEqual(snapshot.status, "error");
      assert.deepEqual(snapshot.models, []);
      assert.strictEqual(
        snapshot.message,
        "Another program named cielr was found on PATH. It is not cielR, so Ciel does not run it.",
      );
    }
  });

  it("says it could not read output that has no name", () => {
    for (const stdout of ["cielr 0.1.0\n", { version: "0.1.0" }]) {
      const { snapshot } = read(stdout, { command: "cielr", source: "path" });
      assert.strictEqual(snapshot.status, "error");
      assert.strictEqual(
        snapshot.message,
        "Ciel could not read cielR's status document. Runs cielr from PATH.",
      );
    }
  });

  it("names an override path that does not exist", () => {
    const { snapshot } = read(contractExample, {
      ...bundled,
      missingOverrides: [{ source: "setting", path: "/home/ada/bin/cielr" }],
    });
    assert.strictEqual(
      snapshot.message,
      "The binary path setting names /home/ada/bin/cielr, which does not exist. Runs /opt/ciel/cielr/linux-x64/cielr, from the cielr bundled with Ciel.",
    );
  });

  it("refuses another wire version, names both and says what to do", () => {
    const { snapshot } = read({ ...contractExample, wireVersion: 2 });
    assert.strictEqual(snapshot.status, "error");
    assert.strictEqual(snapshot.version, "0.1.0");
    assert.deepEqual(snapshot.models, []);
    assert.strictEqual(
      snapshot.message,
      "This cielr is too new for this Ciel. It speaks wire version 2, and Ciel speaks version 1. Reinstall Ciel. Runs /opt/ciel/cielr/linux-x64/cielr, from the cielr bundled with Ciel.",
    );
  });

  it("tells a cielr that is too old from one that is too new, by where it came from", () => {
    assert.strictEqual(
      cielrWireMismatch(0, "setting"),
      "This cielr is too old for this Ciel. It speaks wire version 0, and Ciel speaks version 1. Update this cielr, or clear the provider's binary path setting to use the cielr bundled with Ciel.",
    );
    assert.strictEqual(
      cielrWireMismatch(2, "environment"),
      "This cielr is too new for this Ciel. It speaks wire version 2, and Ciel speaks version 1. Update Ciel, or unset CIEL_CIELR_PATH to use the cielr bundled with Ciel.",
    );
    assert.strictEqual(
      cielrWireMismatch(undefined, "path"),
      "This cielr is too old for this Ciel. It does not name its wire version, and Ciel speaks version 1. Update this cielr.",
    );
  });
});

describe("cielrNeedsRefresh", () => {
  const fresh = {
    refreshedUninitialized: false,
    lastRefreshAt: undefined,
    lastRefreshFailure: undefined,
  };
  it("refreshes an uninitialized cache once, then every 5 minutes while the refresh fails", () => {
    const refreshed = { ...fresh, refreshedUninitialized: true, lastRefreshAt: 0 };
    const failed = { ...refreshed, lastRefreshFailure: "refresh failed" };
    assert.isTrue(cielrNeedsRefresh("uninitialized", fresh, 0));
    assert.isFalse(cielrNeedsRefresh("uninitialized", refreshed, CIELR_FAILED_REFRESH_RETRY_MS));
    assert.isFalse(cielrNeedsRefresh("uninitialized", failed, CIELR_FAILED_REFRESH_RETRY_MS - 1));
    assert.isTrue(cielrNeedsRefresh("uninitialized", failed, CIELR_FAILED_REFRESH_RETRY_MS));
  });
  it("refreshes a signed-out route at most every 30 minutes", () => {
    const refreshedAt = 1_000;
    const memory = { ...fresh, lastRefreshAt: refreshedAt };
    assert.isTrue(cielrNeedsRefresh("signed_out", fresh, refreshedAt));
    assert.isFalse(
      cielrNeedsRefresh(
        "signed_out",
        memory,
        refreshedAt + CIELR_SIGNED_OUT_REFRESH_INTERVAL_MS - 1,
      ),
    );
    assert.isTrue(
      cielrNeedsRefresh("signed_out", memory, refreshedAt + CIELR_SIGNED_OUT_REFRESH_INTERVAL_MS),
    );
  });
  it("never refreshes a ready or unavailable route on the timer", () => {
    assert.isFalse(cielrNeedsRefresh("ready", fresh, 0));
    assert.isFalse(cielrNeedsRefresh("unavailable", fresh, 0));
    assert.isFalse(cielrNeedsRefresh(undefined, fresh, 0));
  });
});

/**
 * A checker over a fake `cielr` that prints `cached` for a plain status and `refreshed` for
 * `--refresh`, and records each command line.
 */
const withFakeCielr = (
  // `refreshed: undefined` makes `--refresh` exit 1.
  documents: {
    readonly settings?: CielrChatgptSettings;
    readonly cached: unknown;
    readonly refreshed: unknown;
  },
  body: (input: {
    readonly checker: Effect.Success<ReturnType<typeof makeCielrStatusChecker>>;
    readonly commands: () => ReadonlyArray<string>;
  }) => Effect.Effect<
    void,
    never,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ciel-cielr-status-" });
    const log = path.join(directory, "commands.log");
    const binaryPath = path.join(directory, "cielr");
    yield* fileSystem.writeFileString(log, "");
    yield* fileSystem.writeFileString(
      path.join(directory, "cached.json"),
      JSON.stringify(documents.cached),
    );
    const refreshed =
      documents.refreshed === undefined
        ? "echo 'refresh failed' >&2; exit 1"
        : `cat '${directory}/refreshed.json'`;
    yield* fileSystem.writeFileString(
      path.join(directory, "refreshed.json"),
      JSON.stringify(documents.refreshed ?? null),
    );
    yield* fileSystem.writeFileString(
      binaryPath,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> '${log}'`,
        `case " $* " in *" --refresh "*) ${refreshed} ;; *) cat '${directory}/cached.json' ;; esac`,
        "",
      ].join("\n"),
    );
    yield* fileSystem.chmod(binaryPath, 0o755);
    const checker = yield* makeCielrStatusChecker({
      route: "chatgpt",
      settings: { ...(documents.settings ?? chatgptSettings), binaryPath },
      environment,
    });
    return yield* body({
      checker,
      commands: () => NodeFS.readFileSync(log, "utf8").split("\n").filter(Boolean),
    });
  }).pipe(Effect.scoped);

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("makeCielrStatusChecker", () => {
  const document = (state: string) => ({ ...contractExample, route: "chatgpt", state });
  const status = "status --json --route chatgpt";
  const refresh = "status --json --refresh --route chatgpt";

  it.effect("starts no cielR while the provider is off, as it is by default", () =>
    withFakeCielr(
      {
        settings: defaultSettings,
        cached: document("ready"),
        refreshed: document("ready"),
      },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          assert.strictEqual((yield* checker.check).status, "disabled");
          yield* checker.refresh;
          assert.deepEqual(commands(), []);
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads only the cache on the timer once the route is ready", () =>
    withFakeCielr(
      { cached: document("ready"), refreshed: document("ready") },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          const snapshot = yield* checker.check;
          yield* checker.check;
          assert.strictEqual(snapshot.status, "ready");
          assert.deepEqual(commands(), [status, status]);
          assert.strictEqual(checker.contextWindow("claude-sonnet-5-5"), 200000);
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes an uninitialized cache once and shows the refreshed reading", () =>
    withFakeCielr(
      { cached: document("uninitialized"), refreshed: document("uninitialized") },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          const first = yield* checker.check;
          yield* checker.check;
          assert.strictEqual(first.status, "warning");
          assert.deepEqual(commands(), [status, refresh, status]);
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("retries a failed refresh of an uninitialized cache every 5 minutes", () =>
    withFakeCielr(
      { cached: document("uninitialized"), refreshed: undefined },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          const first = yield* checker.check;
          const second = yield* checker.check;
          yield* TestClock.adjust("4 minutes");
          yield* checker.check;
          yield* TestClock.adjust("1 minute");
          yield* checker.check;
          assert.strictEqual(first.status, "error");
          assert.deepEqual(commands(), [status, refresh, status, status, status, refresh]);
          // The next timer check reads the cache again and still says why the refresh failed.
          assert.strictEqual(second.status, "warning");
          assert.include(
            second.message,
            "The last refresh failed. `cielr status --refresh` exited with code 1: refresh failed",
          );
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes a signed-out route at most every 30 minutes", () =>
    withFakeCielr(
      { cached: document("signed_out"), refreshed: document("signed_out") },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          yield* checker.check;
          yield* checker.check;
          yield* TestClock.adjust("29 minutes");
          yield* checker.check;
          yield* TestClock.adjust("1 minute");
          yield* checker.check;
          assert.deepEqual(commands(), [status, refresh, status, status, status, refresh]);
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("the refreshModels hook refreshes", () =>
    withFakeCielr(
      { cached: document("ready"), refreshed: document("ready") },
      ({ checker, commands }) =>
        Effect.gen(function* () {
          yield* checker.refresh;
          assert.deepEqual(commands(), [refresh]);
        }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
