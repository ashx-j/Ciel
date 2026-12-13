import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { linkPath } from "../fileLinks.ts";
import { checkPluginFolder } from "./pluginCheck.ts";

const SERVER_VERSION = "0.1.7";

/** A plugin folder in a temporary directory, from relative paths to contents. */
const writeFolder = Effect.fn(function* (files: Readonly<Record<string, string>>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-plugin-check-" });
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(folder, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, contents);
  }
  return folder;
});

/**
 * Links a file with a symlink, or does nothing where Windows refuses one for lack of privilege:
 * the hard link Ciel makes there instead is a second name of the file, not a link out.
 */
const symlinkFile = Effect.fn(function* (target: string, link: string) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  return yield* fs.symlink(target, link).pipe(
    Effect.as(true),
    Effect.catchIf(
      (refused) => platform === "win32" && refused.reason._tag === "PermissionDenied",
      () => Effect.succeed(false),
    ),
  );
});

const manifest = (fields: object) =>
  JSON.stringify({
    id: "checked",
    name: "Checked",
    version: "0.1.0",
    engines: { ciel: ">=0.1.0" },
    ...fields,
  });

const codesOf = (folder: string) =>
  checkPluginFolder(folder, SERVER_VERSION).pipe(
    Effect.map((report) => report.findings.map((finding) => [finding.code, finding.file])),
  );

it.layer(NodeServices.layer)("checkPluginFolder", (it) => {
  it.effect("reports a server entry that is not CommonJS and entries that were not built", () =>
    Effect.gen(function* () {
      const folder = yield* writeFolder({
        "ciel-plugin.json": manifest({ server: "./server.js", web: "dist/web.js" }),
      });
      assert.deepStrictEqual(yield* codesOf(folder), [
        ["manifest-invalid", "ciel-plugin.json"],
        ["server-not-cjs", "ciel-plugin.json"],
        ["entry-missing", "ciel-plugin.json"],
        ["entry-missing", "ciel-plugin.json"],
      ]);
    }),
  );

  it.effect("warns about bare imports and markup or colors tied to Ciel's current look", () =>
    Effect.gen(function* () {
      const folder = yield* writeFolder({
        "ciel-plugin.json": manifest({
          engines: { ciel: ">=99.0.0" },
          web: "dist/web.js",
          settingsSchema: {
            type: "object",
            properties: {
              interval: { type: "integer", minimum: 1, default: 0 },
              // Only top-level string secrets reach the secret store.
              auth: {
                type: "object",
                properties: { "api/token": { type: "string", format: "ciel-secret" } },
              },
            },
          },
        }),
        "dist/web.js": [
          'import{jsx as e}from"react/jsx-runtime";',
          "const css = `",
          ":root { --accent: #ff00aa; }",
          '[aria-label="Send message"] { color: #ff0000; }',
          '[data-slot="sidebar-rail"] { padding: 0; }',
          ".composer:has(.lucide-send) { margin: 0; }",
          "`;",
        ].join("\n"),
        "dist/extra.css": 'div[class*="titlebar"] { padding-right: env(titlebar-area-width); }',
      });
      const report = yield* checkPluginFolder(folder, SERVER_VERSION);
      assert.deepStrictEqual(
        report.findings.map((finding) => [finding.code, finding.file]),
        [
          ["engine-range", "ciel-plugin.json"],
          ["settings-default-invalid", "ciel-plugin.json"],
          ["secret-not-stored", "ciel-plugin.json"],
          ["bundle-imports", "dist/web.js"],
          ["aria-label-selector", "dist/web.js"],
          ["data-slot-selector", "dist/web.js"],
          ["has-selector", "dist/web.js"],
          ["icon-class-selector", "dist/web.js"],
          ["fixed-color", "dist/web.js"],
          // Vite writes an imported stylesheet beside the bundle, where T3 never loads it.
          ["css-not-loaded", "dist/extra.css"],
          ["class-attribute-selector", "dist/extra.css"],
          ["window-controls", "dist/extra.css"],
        ],
      );
      assert.include(
        report.findings.find((finding) => finding.code === "bundle-imports")?.problem,
        '"react/jsx-runtime"',
      );
      assert.include(
        report.findings.find((finding) => finding.code === "secret-not-stored")?.problem,
        "/properties/auth/properties/api~1token",
      );
    }),
  );

  it.effect("finds nothing in a plugin built with the preset that uses theme variables", () =>
    Effect.gen(function* () {
      const folder = yield* writeFolder({
        "ciel-plugin.json": manifest({
          server: "dist/server.cjs",
          web: "dist/web.js",
          // A required field with no default is the user's to fill, not a broken default.
          settingsSchema: {
            type: "object",
            required: ["token"],
            properties: {
              token: { type: "string", format: "ciel-secret" },
              interval: { type: "integer", minimum: 1, default: 5 },
            },
          },
        }),
        "dist/server.cjs": "module.exports = { activate() {} };",
        "dist/web.js": [
          "const host = globalThis.__cielPluginHost.react;",
          'const style = { color: "var(--foreground)" };',
          // Selectors from THEME_CSS_HOOKS, which Ciel keeps stable.
          'const css = "[data-slot=\\"sidebar\\"] { opacity: 1; }";',
        ].join("\n"),
        "theme.css": [
          ":root { --accent: #ff00aa; }",
          "[data-slot='button'], [data-slot=dialog-popup] { border-radius: 0; }",
        ].join("\n"),
      });
      // A link out of the folder is not the plugin's to quote.
      const elsewhere = yield* writeFolder({ "private.css": ".lucide-key { color: #ff0000; }" });
      yield* symlinkFile(`${elsewhere}/private.css`, `${folder}/linked.css`);
      const report = yield* checkPluginFolder(folder, SERVER_VERSION);
      assert.deepStrictEqual(report, { folder, pluginId: "checked", findings: [] });
    }),
  );

  it.effect("reads no bundle outside the plugin through a linked folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // A bundle that, read, would get a bare-import warning.
      const outside = yield* writeFolder({ "web.js": 'import{jsx as e}from"react/jsx-runtime";' });
      const folder = yield* writeFolder({ "ciel-plugin.json": manifest({ web: "dist/web.js" }) });
      // A junction where Windows refuses a symlink, as Ciel links a folder there.
      yield* linkPath(fs, yield* HostProcess.Platform, outside, `${folder}/dist`);
      assert.deepStrictEqual(yield* codesOf(folder), [["entry-missing", "ciel-plugin.json"]]);
    }),
  );

  it.effect("says nothing about the size of a manifest a link leads outside the plugin", () =>
    Effect.gen(function* () {
      const outside = yield* writeFolder({ "big.json": "x".repeat(70 * 1024) });
      const folder = yield* writeFolder({});
      if (!(yield* symlinkFile(`${outside}/big.json`, `${folder}/ciel-plugin.json`))) return;
      const report = yield* checkPluginFolder(folder, SERVER_VERSION);
      assert.deepStrictEqual(
        report.findings.map((finding) => finding.problem),
        ["ciel-plugin.json links to a file outside the plugin folder."],
      );
    }),
  );

  it.effect("reports a settings schema T3 cannot read with the importer's reason", () =>
    Effect.gen(function* () {
      const folder = yield* writeFolder({
        "ciel-plugin.json": manifest({
          settingsSchema: { type: "object", properties: { mode: { $ref: "#/$defs/missing" } } },
        }),
      });
      const [finding] = (yield* checkPluginFolder(folder, SERVER_VERSION)).findings;
      assert.strictEqual(finding?.code, "settings-schema-unreadable");
      assert.include(finding?.problem, 'Missing definition "missing"');
    }),
  );
});
