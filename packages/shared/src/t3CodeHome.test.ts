// @effect-diagnostics nodeBuiltinImport:off - builds a fake home on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "vite-plus/test";

import * as HostProcess from "./HostProcess.ts";
import { symlinksSupported } from "./testing/symlinks.ts";
import { assertNotT3CodeData } from "./t3CodeHome.ts";

const roots: Array<string> = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

/** A temporary user home holding a fake `.t3` with its `userdata`. */
const makeUserHome = () => {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-t3-")));
  roots.push(root);
  const user = NodePath.join(root, "home");
  NodeFS.mkdirSync(NodePath.join(user, ".t3", "userdata"), { recursive: true });
  return { root, user, live: NodePath.join(user, ".t3") };
};

const refusal = (path: string) => `Ciel will not use ${path} because it belongs to T3 Code.`;
const unresolved = (path: string) =>
  `Ciel will not use ${path} because it goes through more symlinks than Ciel follows, so Ciel cannot tell where it ends.`;

describe("assertNotT3CodeData", () => {
  it("refuses T3 Code's home and what is inside it, except checkouts", () => {
    const { root, user, live } = makeUserHome();
    for (const baseDir of [
      live,
      NodePath.join(live, "userdata", "new"),
      NodePath.join(live, "projects"),
    ]) {
      assert.throws(() => assertNotT3CodeData(baseDir, { homes: [user] }), refusal(baseDir));
    }
    for (const baseDir of [
      NodePath.join(live, "projects", "project-2", ".ciel"),
      NodePath.join(live, "worktrees", "project-2", "wt", ".ciel"),
      NodePath.join(root, "scratch"),
    ]) {
      assertNotT3CodeData(baseDir, { homes: [user] });
    }
  });

  it("folds case off Linux, also for the checkout folders", () => {
    const { user, live } = makeUserHome();
    const checkout = NodePath.join(live, "Projects", "project-2", ".ciel");
    // The Linux calls need a case-sensitive file system, and NTFS reads `.T3` as `.t3`.
    const caseSensitiveHost = HostProcess.Platform.defaultValue() !== "win32";
    if (caseSensitiveHost) {
      assert.throws(() => assertNotT3CodeData(checkout, { homes: [user], platform: "linux" }));
    }
    assertNotT3CodeData(checkout, { homes: [user], platform: "darwin" });
    const home = NodePath.join(user, ".T3");
    if (caseSensitiveHost) assertNotT3CodeData(home, { homes: [user], platform: "linux" });
    assert.throws(() => assertNotT3CodeData(home, { homes: [user], platform: "darwin" }));
  });

  it.skipIf(!symlinksSupported)("refuses a base folder that links into T3 Code's home", () => {
    const { root, user, live } = makeUserHome();
    const linked = NodePath.join(root, "linked");
    NodeFS.symlinkSync(NodePath.join(live, "userdata"), linked);
    assert.throws(() => assertNotT3CodeData(linked, { homes: [user] }), refusal(linked));
    // Dangling: what the launcher would create through it is T3 Code's.
    const dangling = NodePath.join(root, "dangling");
    NodeFS.symlinkSync(NodePath.join(live, "missing"), dangling);
    assert.throws(() => assertNotT3CodeData(dangling, { homes: [user] }), refusal(dangling));
  });

  it.skipIf(!symlinksSupported)("refuses a chain of symlinks it cannot follow to the end", () => {
    const { root, user } = makeUserHome();
    const link = (index: number) => NodePath.join(root, `link-${index}`);
    // A dangling end outside T3 Code's home: only the length of the chain refuses it.
    NodeFS.symlinkSync(NodePath.join(root, "missing"), link(41));
    for (let index = 40; index >= 1; index -= 1) NodeFS.symlinkSync(link(index + 1), link(index));
    assertNotT3CodeData(link(2), { homes: [user] });
    assert.throws(() => assertNotT3CodeData(link(1), { homes: [user] }), unresolved(link(1)));
  });

  it("finds a .t3 that holds userdata on the path, also when the known home is root's", () => {
    const { root } = makeUserHome();
    const rootUser = NodePath.join(root, "root");
    const alice = NodePath.join(root, "alice", ".t3");
    NodeFS.mkdirSync(NodePath.join(alice, "userdata"), { recursive: true });
    const userdata = NodePath.join(alice, "userdata");
    assert.throws(() => assertNotT3CodeData(userdata, { homes: [rootUser] }), refusal(userdata));
    // A repository's own `.t3` holds no userdata.
    const checkout = NodePath.join(alice, "projects", "repo", ".t3", "scratch", ".ciel");
    NodeFS.mkdirSync(checkout, { recursive: true });
    assertNotT3CodeData(checkout, { homes: [rootUser] });
  });

  it.skipIf(!symlinksSupported)("finds a .t3 that is a symlink to a folder of another name", () => {
    const { root } = makeUserHome();
    const data = NodePath.join(root, "t3-data");
    NodeFS.mkdirSync(NodePath.join(data, "userdata"), { recursive: true });
    const alice = NodePath.join(root, "alice");
    NodeFS.mkdirSync(alice);
    NodeFS.symlinkSync(data, NodePath.join(alice, ".t3"));
    const userdata = NodePath.join(alice, ".t3", "userdata");
    assert.throws(() => assertNotT3CodeData(userdata, { homes: [] }), refusal(userdata));
  });

  it.skipIf(!symlinksSupported)("applies .. to where the links before it lead", () => {
    const { root, user, live } = makeUserHome();
    NodeFS.mkdirSync(NodePath.join(live, "userdata", "sub"));
    NodeFS.symlinkSync(NodePath.join(live, "userdata", "sub"), NodePath.join(root, "hop"));
    const env = `${NodePath.join(root, "hop")}${NodePath.sep}..${NodePath.sep}service.env`;
    assert.throws(() => assertNotT3CodeData(env, { homes: [user] }), refusal(env));
  });
});
