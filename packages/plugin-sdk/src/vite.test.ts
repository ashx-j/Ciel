// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { build } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

import { cielPluginWeb } from "./vite.ts";

const fixtureRoot = NodePath.join(import.meta.dirname, "../fixtures/hello-web");
const examplesRoot = NodePath.join(import.meta.dirname, "../examples");

const buildOutputs = async (root: string) => {
  const output = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [cielPluginWeb()],
    build: { write: false, minify: false },
  });
  return (Array.isArray(output) ? output : [output]).flatMap((result) =>
    "output" in result ? result.output : [],
  );
};

const tempPlugin = async (files: Readonly<Record<string, string>>) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ciel-plugin-web-"));
  for (const [name, contents] of Object.entries(files)) {
    await NodeFSP.writeFile(NodePath.join(root, name), contents);
  }
  return { root, [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true }) };
};

describe("cielPluginWeb", () => {
  it("bundles a web plugin without React and reads shared modules from the host", async () => {
    const chunks = (await buildOutputs(fixtureRoot)).filter((item) => item.type === "chunk");

    expect(chunks.map((chunk) => chunk.fileName)).toEqual(["web.js"]);
    const [chunk] = chunks;
    expect(chunk?.moduleIds.filter((id) => id.includes("node_modules"))).toEqual([]);
    expect(chunk?.code).not.toMatch(/^import /m);
    for (const key of ["react", "jsxRuntime", "ui"]) {
      expect(chunk?.code).toContain(`globalThis.__cielPluginHost.${key}`);
    }
  });

  it("keeps a lazily imported module inside web.js, since Ciel loads no other file", async () => {
    await using plugin = await tempPlugin({
      "later.ts": 'export const later = "later";\n',
      "web.tsx": 'export default { activate: () => import("./later.ts") };\n',
    });
    expect((await buildOutputs(plugin.root)).map((item) => item.fileName)).toEqual(["web.js"]);
  });

  it("refuses a stylesheet Ciel would never load", async () => {
    await using plugin = await tempPlugin({
      "web.css": "p { color: red; }",
      "web.tsx": 'import "./web.css";\nexport default {};\n',
    });
    await expect(buildOutputs(plugin.root)).rejects.toThrow("which Ciel never loads");
  });

  it("builds every example's web half into one web.js", async () => {
    const examples = (await NodeFSP.readdir(examplesRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => NodePath.join(examplesRoot, entry.name));
    const webExamples = [];
    for (const root of examples) {
      if (await NodeFSP.stat(NodePath.join(root, "web.tsx")).catch(() => null)) {
        webExamples.push(root);
      }
    }
    expect(webExamples.length).toBeGreaterThan(0);
    for (const root of webExamples) {
      const chunks = (await buildOutputs(root)).filter((item) => item.type === "chunk");
      expect(
        chunks.map((chunk) => chunk.fileName),
        root,
      ).toEqual(["web.js"]);
    }
  });
});
