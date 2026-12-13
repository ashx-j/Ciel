// @effect-diagnostics nodeBuiltinImport:off - Builds real homes and links on disk, as the startup check sees them.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { isolateFromT3Code } from "./t3CodeIsolation.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

/** A scratch machine: a user home with a live T3 Code home, and an app data folder. */
const scratch = () => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-desktop-isolation-")),
  );
  roots.push(root);
  const home = NodePath.join(root, "home");
  const t3Home = NodePath.join(home, ".t3");
  const config = NodePath.join(root, "config");
  NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(config);
  const isolate = (env: NodeJS.ProcessEnv) => {
    env.XDG_CONFIG_HOME ??= config;
    isolateFromT3Code({ env, platform: "linux", homeDirectory: home });
  };
  return { root, home, t3Home, config, isolate };
};

describe("isolateFromT3Code", () => {
  it("drops T3 Code's variables and keeps Ciel's", () => {
    const { home, t3Home } = scratch();
    const env: NodeJS.ProcessEnv = { T3CODE_HOME: t3Home, T3CODE_PORT: "3773", CIEL_PORT: "4773" };
    isolateFromT3Code({ env, platform: "linux", homeDirectory: home });
    expect(env).toEqual({ CIEL_PORT: "4773" });
  });

  it("refuses a CIEL_HOME that is T3 Code's data", () => {
    const { t3Home, isolate } = scratch();
    expect(() => isolate({ CIEL_HOME: t3Home })).toThrow("belongs to T3 Code");
    expect(() => isolate({ CIEL_HOME: NodePath.join(t3Home, "userdata") })).toThrow(
      "belongs to T3 Code",
    );
  });

  it("resolves CIEL_HOME through links and `..` once, and writes back what it checked", () => {
    const { root, home, isolate } = scratch();
    // `link/..` is `other` by real path, but `home` once the string is collapsed, as NodePath.join does.
    NodeFS.mkdirSync(NodePath.join(root, "other", "target"), { recursive: true });
    NodeFS.symlinkSync(NodePath.join(root, "other", "target"), NodePath.join(home, "link"));
    const env: NodeJS.ProcessEnv = { CIEL_HOME: `${home}/link/../.t3` };
    isolate(env);
    expect(env.CIEL_HOME).toBe(NodePath.join(root, "other", ".t3"));

    const intoT3 = NodePath.join(root, "into-t3");
    NodeFS.symlinkSync(home, intoT3);
    expect(() => isolate({ CIEL_HOME: NodePath.join(intoT3, ".t3") })).toThrow(
      "belongs to T3 Code",
    );
  });

  it("refuses a safe home whose state folder or a file in it links into T3 Code's data", () => {
    const { home, t3Home, isolate } = scratch();
    const state = NodePath.join(home, ".ciel", "userdata");
    NodeFS.mkdirSync(NodePath.dirname(state), { recursive: true });
    NodeFS.symlinkSync(NodePath.join(t3Home, "userdata"), state);
    expect(() => isolate({})).toThrow("belongs to T3 Code");

    NodeFS.rmSync(state);
    NodeFS.mkdirSync(state);
    NodeFS.writeFileSync(NodePath.join(t3Home, "userdata", "settings.json"), "{}");
    NodeFS.symlinkSync(
      NodePath.join(t3Home, "userdata", "settings.json"),
      NodePath.join(state, "settings.json"),
    );
    expect(() => isolate({})).toThrow("belongs to T3 Code");
  });

  it("refuses an Electron profile folder that links into T3 Code's profile", () => {
    const { config, isolate } = scratch();
    expect(() => isolate({})).not.toThrow();
    NodeFS.mkdirSync(NodePath.join(config, "t3code-v2"));
    NodeFS.symlinkSync(NodePath.join(config, "t3code-v2"), NodePath.join(config, "ciel"));
    expect(() => isolate({})).toThrow(
      `Ciel will not use ${NodePath.join(config, "ciel")} because it belongs to T3 Code.`,
    );
  });
});
