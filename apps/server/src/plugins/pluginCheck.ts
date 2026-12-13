import { PluginManifest } from "@t3tools/contracts";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import { THEME_CSS_HOOKS } from "@t3tools/shared/themeCss";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { readPluginManifestFile } from "./pluginDiscovery.ts";
import { secretsOutsideStore, settingsSchemaProblem } from "./PluginSettingsStore.ts";

const MANIFEST_FILE = "ciel-plugin.json";
// Bounds what one check reads, so a folder full of build output cannot stall the server.
const MAX_SCANNED_BYTES = 10 * 1024 * 1024;
const MAX_CSS_FILES = 20;
const MAX_EXAMPLE_CHARS = 60;
const MAX_REASON_CHARS = 500;
const VITE_PRESET_FIX =
  "Build the web half with cielPluginWeb from @ciel/plugin-sdk/vite, which reads React and the UI kit from Ciel and bundles everything else into one file.";

// Types rather than interfaces, so a report is JSON as MCP tools return it.
export type PluginCheckFinding = {
  /** Stable name of the check, such as `entry-missing`. */
  readonly code: string;
  /** `error` stops the plugin from loading; `warning` is likely to break or look wrong. */
  readonly severity: "error" | "warning";
  /** Relative to the plugin folder. */
  readonly file: string | null;
  readonly problem: string;
  readonly fix: string;
};

export type PluginCheckReport = {
  readonly folder: string;
  /** Null when the manifest does not decode. */
  readonly pluginId: string | null;
  readonly findings: ReadonlyArray<PluginCheckFinding>;
};

// Ciel keeps these slot names for themes, so selecting them is safe.
const STABLE_SLOTS = THEME_CSS_HOOKS.flatMap(
  ({ selector }) => /^\[data-slot="([\w-]+)"\]$/.exec(selector)?.[1] ?? [],
);

/**
 * Patterns in a plugin's web bundle or CSS that tie it to Ciel's markup or colors, which change
 * between releases. Add a row to catch another one.
 */
const FRAGILE_PATTERNS: ReadonlyArray<{
  readonly code: string;
  readonly pattern: RegExp;
  readonly problem: string;
  readonly fix: string;
}> = [
  {
    code: "aria-label-selector",
    pattern: /\[aria-label/g,
    problem: "selects Ciel's elements by aria-label",
    fix: "Labels change with wording. Replace the part with ui.replace, or style elements the plugin renders.",
  },
  {
    code: "data-slot-selector",
    // A stable name passes quoted, unquoted, or with escaped quotes inside a bundled JS string.
    pattern: new RegExp(
      String.raw`\[data-slot(?!\s*=\s*\\?["']?(?:${STABLE_SLOTS.join("|")})\\?["']?\s*\])`,
      "g",
    ),
    problem: "selects Ciel's elements by a data-slot outside the stable list",
    fix: "Other slot names belong to Ciel's components and change with them. Use the stable selectors ciel_theme_read lists (THEME_CSS_HOOKS in @t3tools/shared/themeCss), replace the part with ui.replace, or style elements the plugin renders.",
  },
  {
    code: "has-selector",
    pattern: /:has\(/g,
    problem: "uses :has() to reach into Ciel's markup",
    fix: "Replace the part with ui.replace instead of matching Ciel's element structure.",
  },
  {
    code: "class-attribute-selector",
    pattern: /\[class\s*[~*^$|]?=/g,
    problem: "matches Ciel's elements by their class attribute",
    fix: "Ciel's utility classes change between releases. Replace the part with ui.replace, or style elements the plugin renders.",
  },
  {
    code: "icon-class-selector",
    pattern: /\.lucide-[a-z]/g,
    problem: "selects Ciel's icons by their lucide-* class",
    fix: "Icons change when Ciel swaps them. Replace the part with ui.replace, or render the plugin's own icon.",
  },
  {
    code: "window-controls",
    pattern: /titlebar-area|window-controls/g,
    problem: "positions content against the title bar or window controls",
    fix: "Window controls differ by platform. Put controls inside a part Ciel lays out, so they never sit under the window buttons.",
  },
  {
    code: "fixed-color",
    // A declaration whose value has a literal color. Custom properties (`--name: #fff`) define
    // tokens, so they are skipped.
    pattern:
      /(?<![\w-])[a-zA-Z][\w-]*\s*:\s*["'`]?[^;{}"'`\n]*?(?:#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\()/g,
    problem: "uses fixed colors",
    fix: "Use Ciel's theme variables, such as var(--foreground) and var(--border), so the plugin follows light, dark and custom themes.",
  },
];

// Every static or dynamic import specifier, minified or not.
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])([^"'\n]+)\1/g;
// React's internals export, which only a bundled copy of React carries.
const BUNDLED_REACT = /__CLIENT_INTERNALS_DO_NOT_USE|__SECRET_INTERNALS_DO_NOT_USE/;

const parseJson = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Unknown));
const decodeManifest = Schema.decodeUnknownExit(PluginManifest);

const reasonOf = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).slice(0, MAX_REASON_CHARS);

const exampleAt = (text: string, index: number) =>
  text
    .slice(index, index + MAX_EXAMPLE_CHARS)
    .split("\n", 1)[0]
    ?.trim();

/** Fragile patterns in one file, one finding per pattern with a count and the first match. */
const scanForFragilePatterns = (file: string, text: string): ReadonlyArray<PluginCheckFinding> =>
  FRAGILE_PATTERNS.flatMap(({ code, pattern, problem, fix }): ReadonlyArray<PluginCheckFinding> => {
    const matches = Array.from(text.matchAll(pattern));
    const first = matches[0];
    if (first === undefined) return [];
    const places = matches.length === 1 ? "1 place" : `${matches.length} places`;
    return [
      {
        code,
        severity: "warning",
        file,
        problem: `${file} ${problem} (${places}), for example \`${exampleAt(text, first.index)}\`.`,
        fix,
      },
    ];
  });

/** Signs that a web bundle was not built with the SDK's Vite preset. */
const scanWebBundle = (file: string, text: string): ReadonlyArray<PluginCheckFinding> => {
  const findings: Array<PluginCheckFinding> = [];
  const specifiers = new Set(
    Array.from(text.matchAll(IMPORT_SPECIFIER), (match) => match[2] ?? "").filter(
      (specifier) => specifier !== "" && !/^(?:https?|data|blob):/.test(specifier),
    ),
  );
  if (specifiers.size > 0) {
    findings.push({
      code: "bundle-imports",
      severity: "warning",
      file,
      problem: `${file} imports ${Array.from(specifiers, (specifier) => `"${specifier}"`)
        .slice(0, 5)
        .join(", ")}. Ciel loads the bundle alone from a blob: URL, where those imports fail.`,
      fix: VITE_PRESET_FIX,
    });
  }
  if (BUNDLED_REACT.test(text)) {
    findings.push({
      code: "bundled-react",
      severity: "warning",
      file,
      problem: `${file} carries its own copy of React, so hooks in its components fail under Ciel's React.`,
      fix: VITE_PRESET_FIX,
    });
  }
  if (text.includes("jsxDEV")) {
    findings.push({
      code: "dev-jsx",
      severity: "warning",
      file,
      problem: `${file} uses the development JSX runtime (jsxDEV), which Ciel does not share.`,
      fix: VITE_PRESET_FIX,
    });
  }
  return findings;
};

/**
 * Reads a plugin folder the way the host would load it and lists what would stop it loading or
 * break it when Ciel updates. It never runs the plugin's code.
 */
export const checkPluginFolder = Effect.fn("PluginCheck.check")(function* (
  folder: string,
  serverVersion: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const findings: Array<PluginCheckFinding> = [];
  const report = (pluginId: string | null = null): PluginCheckReport => ({
    folder,
    pluginId,
    findings,
  });

  const info = yield* fs.stat(folder).pipe(Effect.option);
  if (info._tag === "None" || info.value.type !== "Directory") {
    findings.push({
      code: "folder-missing",
      severity: "error",
      file: null,
      problem: `${folder} is not a folder on the server.`,
      fix: "Pass the folder that holds ciel-plugin.json.",
    });
    return report();
  }
  const sizeOf = (file: string) =>
    fs
      .stat(file)
      .pipe(
        Effect.option,
        Effect.map(Option.flatMap((stat) => Option.liftPredicate(stat, (s) => s.type === "File"))),
        Effect.map(Option.map((stat) => Number(stat.size))),
      );
  // A link or a ".." in a field must not make the check read outside the plugin, which can be a
  // folder nobody trusts yet, or quote any file on the server. Each path is resolved to where it
  // really leads first.
  const root = yield* fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder));
  const inPlugin = Effect.fnUntraced(function* (relative: string) {
    const target = path.resolve(root, relative);
    const resolved = Option.getOrElse(yield* fs.realPath(target).pipe(Effect.option), () => target);
    return resolved === root || resolved.startsWith(`${root}${path.sep}`)
      ? Option.some(resolved)
      : Option.none<string>();
  });
  // Nothing for a file that is missing or larger than `limit`. `file` comes from `inPlugin`, so
  // the report says nothing about a file outside, not even its size.
  const readText = (file: string, limit: number) =>
    sizeOf(file).pipe(
      Effect.flatMap((size) =>
        Option.isSome(size) && size.value <= limit
          ? fs.readFileString(file).pipe(Effect.option)
          : Effect.succeedNone,
      ),
    );

  const manifestOutside = Option.isNone(yield* inPlugin(MANIFEST_FILE));
  // Discovery's reader, so the checker refuses what discovery refuses.
  const read = manifestOutside
    ? undefined
    : yield* readPluginManifestFile(folder).pipe(
        Effect.orElseSucceed(() => ({ _tag: "Missing" }) as const),
      );
  if (read === undefined || read._tag !== "Read") {
    findings.push({
      code: "manifest-missing",
      severity: "error",
      file: MANIFEST_FILE,
      problem:
        read === undefined
          ? `${MANIFEST_FILE} links to a file outside the plugin folder.`
          : read._tag === "TooLarge"
            ? `${MANIFEST_FILE} is larger than ${read.limit} bytes.`
            : `The folder has no ${MANIFEST_FILE}.`,
      fix: "Add the manifest at the plugin's root; the PluginManifest schema in @t3tools/contracts lists its fields.",
    });
    return report();
  }
  const parsed = parseJson(read.raw);
  if (parsed._tag === "Failure") {
    findings.push({
      code: "manifest-invalid",
      severity: "error",
      file: MANIFEST_FILE,
      problem: `${MANIFEST_FILE} is not valid JSON: ${reasonOf(Cause.squash(parsed.cause))}`,
      fix: "Fix the JSON syntax.",
    });
    return report();
  }
  const loose: Readonly<Record<string, unknown>> = Predicate.isObject(parsed.value)
    ? parsed.value
    : {};
  const decoded = decodeManifest(parsed.value);
  if (decoded._tag === "Failure") {
    findings.push({
      code: "manifest-invalid",
      severity: "error",
      file: MANIFEST_FILE,
      problem: `${MANIFEST_FILE} is not a valid manifest: ${reasonOf(Cause.squash(decoded.cause))}`,
      fix: "Fix the fields it names; the PluginManifest schema in @t3tools/contracts lists them.",
    });
  } else {
    if (!satisfiesSemverRange(serverVersion, decoded.value.engines.ciel)) {
      findings.push({
        code: "engine-range",
        severity: "error",
        file: MANIFEST_FILE,
        problem: `engines.ciel is "${decoded.value.engines.ciel}", which leaves out this server's version, ${serverVersion}.`,
        fix: `Widen engines.ciel to include ${serverVersion}, for example ">=${serverVersion.split("-")[0]}".`,
      });
    }
    const settingsProblem =
      decoded.value.settingsSchema === undefined
        ? undefined
        : settingsSchemaProblem(decoded.value.settingsSchema);
    if (settingsProblem?.kind === "unreadable") {
      findings.push({
        code: "settings-schema-unreadable",
        severity: "warning",
        file: MANIFEST_FILE,
        problem: `Ciel cannot read settingsSchema, so every settings save fails: ${settingsProblem.reason}`,
        fix: "Use JSON Schema 2020-12 keywords that describe plain JSON values.",
      });
    } else if (settingsProblem?.kind === "default") {
      findings.push({
        code: "settings-default-invalid",
        severity: "warning",
        file: MANIFEST_FILE,
        problem: `A default in settingsSchema breaks its own field, so every settings save fails: ${settingsProblem.reason}`,
        fix: "Change the default, or the rule it breaks, so the two agree.",
      });
    }
    const plainSecrets =
      decoded.value.settingsSchema === undefined
        ? []
        : secretsOutsideStore(decoded.value.settingsSchema);
    if (plainSecrets.length > 0) {
      findings.push({
        code: "secret-not-stored",
        severity: "warning",
        file: MANIFEST_FILE,
        problem: `settingsSchema marks ${plainSecrets.join(", ")} as ciel-secret, but only top-level string fields go to the secret store, so the rest are saved as plain text in settings.json.`,
        fix: 'Make each secret a top-level field with "type": "string".',
      });
    }
  }

  // Entry checks read the raw fields, so a manifest that fails to decode still gets them.
  const entry = (key: "server" | "web") => {
    const value = loose[key];
    return typeof value === "string" ? value.trim().replace(/^\.\//, "") : undefined;
  };
  const server = entry("server");
  if (server !== undefined && !server.endsWith(".cjs")) {
    findings.push({
      code: "server-not-cjs",
      severity: "error",
      file: MANIFEST_FILE,
      problem: `The server entry ${server} is not a .cjs file. Ciel's packaged server can only require() CommonJS.`,
      fix: "Bundle the server half as CommonJS and name it with .cjs, for example dist/server.cjs.",
    });
  }
  const web = entry("web");
  for (const [key, file] of [
    ["server", server],
    ["web", web],
  ] as const) {
    if (file === undefined) continue;
    const located = yield* inPlugin(file);
    if (Option.isSome(located) && Option.isSome(yield* sizeOf(located.value))) continue;
    findings.push({
      code: "entry-missing",
      severity: "error",
      file: MANIFEST_FILE,
      problem: `The ${key} entry ${file} does not exist inside the plugin folder.`,
      fix: `Build the plugin, or point ${key} at the built file.`,
    });
  }

  const webPath = web === undefined ? Option.none<string>() : yield* inPlugin(web);
  if (web !== undefined && Option.isSome(webPath)) {
    const bundle = yield* readText(webPath.value, MAX_SCANNED_BYTES);
    if (Option.isSome(bundle)) {
      findings.push(
        ...scanWebBundle(web, bundle.value),
        ...scanForFragilePatterns(web, bundle.value),
      );
    }
  }
  // CSS beside the manifest and the web bundle, which a plugin passes to injectStyles.
  const webFolder = web?.slice(0, Math.max(0, web.lastIndexOf("/"))) ?? "";
  const cssFiles: Array<string> = [];
  for (const within of new Set(["", webFolder])) {
    const directory = yield* inPlugin(within);
    if (Option.isNone(directory)) continue;
    const entries = yield* fs
      .readDirectory(directory.value)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const name of entries.toSorted()) {
      if (!name.endsWith(".css")) continue;
      const file = within === "" ? name : `${within}/${name}`;
      if (!cssFiles.includes(file)) cssFiles.push(file);
    }
  }
  // Vite's library mode writes an imported stylesheet beside the bundle, and Ciel loads only the
  // bundle. The root is left out: hand-written plugins keep source CSS there.
  const emittedCss =
    webFolder === "" ? [] : cssFiles.filter((file) => file.startsWith(`${webFolder}/`));
  if (emittedCss.length > 0) {
    findings.push({
      code: "css-not-loaded",
      severity: "warning",
      file: emittedCss[0] ?? null,
      problem: `${emittedCss.join(", ")} ${emittedCss.length === 1 ? "sits" : "sit"} beside the web bundle, and Ciel never loads CSS files.`,
      fix: 'Import the stylesheet with `import css from "./web.css?inline"` and pass it to `api.injectStyles(css)`.',
    });
  }
  for (const file of cssFiles.slice(0, MAX_CSS_FILES)) {
    const located = yield* inPlugin(file);
    if (Option.isNone(located)) continue;
    const css = yield* readText(located.value, MAX_SCANNED_BYTES);
    if (Option.isSome(css)) findings.push(...scanForFragilePatterns(file, css.value));
  }

  return report(decoded._tag === "Success" ? decoded.value.id : null);
});
