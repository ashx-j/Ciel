// @effect-diagnostics nodeBuiltinImport:off -- Drives the stub's real stdio through child processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  fillWireValue,
  folderStore,
  isJsonObject,
  type Json,
  type JsonObject,
  matchWireValue,
  memoryStore,
  parseWire,
  type Side,
  splitSegments,
  statusDocument,
  WireMismatch,
  WirePlayer,
  wireIdentity,
} from "./cielr-stub-agent.ts";

// Copies of cielR's `reference/wire/` files, at the wire version in `cielr-wire/VERSION`.
// CIELR_STUB_TEST_WIRE_DIR plays every file of another folder instead, such as cielR's own.
const WIRE_DIR =
  process.env.CIELR_STUB_TEST_WIRE_DIR ||
  NodeURL.fileURLToPath(new URL("./cielr-wire/", import.meta.url));
const WIRE_CASES = NodeFS.readdirSync(WIRE_DIR)
  .filter((file) => file.endsWith(".ndjson"))
  .map((file) => file.slice(0, -".ndjson".length));
const LAUNCHER = NodeURL.fileURLToPath(new URL("./cielr-stub", import.meta.url));
const STUB = NodeURL.fileURLToPath(new URL("./cielr-stub-agent.ts", import.meta.url));

const matches = (expected: Json, actual: Json, bindings: ReadonlyMap<string, string> = new Map()) =>
  matchWireValue(expected, actual, bindings);

describe("matchWireValue", () => {
  it("anchors <any> inside a string at both ends", () => {
    expect(matches("<any>/README.md", "/work/README.md")).toHaveProperty("bindings");
    expect(matches("<any>/README.md", "/work/README.md.bak")).toHaveProperty("mismatch");
    expect(matches("<runtime_info><any>", "x<runtime_info>y")).toHaveProperty("mismatch");
    expect(matches("<any>", { any: ["value"] })).toHaveProperty("bindings");
  });

  it("binds a named placeholder at its first occurrence and holds it after", () => {
    const first = matches({ a: "<session:main>", b: "<session:main>" }, { a: "s1", b: "s1" });
    expect(first).toEqual({ bindings: new Map([["session:main", "s1"]]) });
    expect(
      matches({ a: "<session:main>", b: "<session:main>" }, { a: "s1", b: "s2" }),
    ).toHaveProperty("mismatch");
    expect(matches("<session:main>", "s2", new Map([["session:main", "s1"]]))).toHaveProperty(
      "mismatch",
    );
  });

  it("keeps 2 labels of one kind apart, and labels of other kinds free", () => {
    expect(matches(["<session:src>", "<session:fork>"], ["s1", "s1"])).toHaveProperty("mismatch");
    expect(matches(["<session:src>", "<turn:1>"], ["s1", "s1"])).toHaveProperty("bindings");
  });

  it("binds <text:label> inside a string and compares it after", () => {
    const first = matches("a\n<text:notes>\nb", "a\nhello\nb");
    expect(first).toEqual({ bindings: new Map([["text:notes", "hello"]]) });
    expect(matches("<text:notes>!", "hello!", new Map([["text:notes", "hello"]]))).toHaveProperty(
      "bindings",
    );
    expect(matches("<text:notes>!", "other!", new Map([["text:notes", "hello"]]))).toHaveProperty(
      "mismatch",
    );
  });

  it("keeps 2 empty texts apart, and refuses 2 unbound texts in one string", () => {
    expect(matches(["<text:a>", "<text:b>"], ["", ""])).toHaveProperty("mismatch");
    expect(matches("<text:a>|<text:b>", "x|y", new Map([["text:a", "x"]]))).toHaveProperty(
      "bindings",
    );
    expect(() => matches("<text:a>|<text:b>", "x|y")).toThrow(/more than 1 unbound text/);
  });

  it("binds a placeholder to a string only", () => {
    expect(matches("<session:main>", 5)).toHaveProperty("mismatch");
    expect(matches("<text:n>", { n: 5 })).toHaveProperty("mismatch");
  });

  it("treats only the wire files' placeholder kinds as placeholders", () => {
    expect(matches("<note:a>", "other")).toHaveProperty("mismatch");
    expect(matches("<note:a>", "<note:a>")).toHaveProperty("bindings");
    expect(matches("<compaction:auto>", "c1")).toHaveProperty("bindings");
  });

  it("requires exact key sets, and tells null from a missing key", () => {
    expect(matches({ a: 1 }, { a: 1, b: 2 })).toHaveProperty("mismatch");
    expect(matches({ a: 1, b: null }, { a: 1 })).toHaveProperty("mismatch");
    expect(matches({ a: null }, { a: null })).toHaveProperty("bindings");
    expect(matches({ a: "<any>" }, {})).toHaveProperty("mismatch");
  });
});

describe("fillWireValue", () => {
  it("fills bound values, binds fresh distinct ones, and keeps them for later lines", () => {
    const bindings = new Map([["session:main", "s1"]]);
    const filled = fillWireValue(
      { session: "<session:main>", turn: "<turn:1>", other: "<turn:2>", path: "<any>/a.txt" },
      bindings,
      () => "/work",
    );
    expect(filled).toMatchObject({ session: "s1", path: "/work/a.txt" });
    expect(bindings.get("turn:1")).toMatch(/^[0-9a-f-]{36}$/);
    expect(bindings.get("turn:1")).not.toEqual(bindings.get("turn:2"));
    expect(fillWireValue("<turn:1>", bindings, () => "")).toEqual(bindings.get("turn:1"));
  });
});

const wireLines = (...lines: ReadonlyArray<readonly [Side, JsonObject]>) =>
  parseWire(lines.map(([from, message]) => JSON.stringify({ from, message })).join("\n"));

describe("WirePlayer", () => {
  const permission = { jsonrpc: "2.0", id: 0, method: "session/request_permission", params: {} };
  const cancelled = { jsonrpc: "2.0", id: 0, result: { outcome: { outcome: "cancelled" } } };
  const cancel = { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s" } };

  const prompt = { jsonrpc: "2.0", id: 2, method: "session/prompt", params: {} };
  const update = { jsonrpc: "2.0", method: "session/update", params: {} };

  it("takes a response after later client lines, and holds back the agent lines after it", () => {
    const segment = wireLines(
      ["agent", permission],
      ["client", cancelled],
      ["agent", update],
      ["client", cancel],
    );
    const agent = new WirePlayer(segment, "agent", memoryStore(), "late");
    expect(agent.takeOutbound()).toEqual([permission]);
    agent.receive(cancel);
    expect(agent.takeOutbound()).toEqual([]);
    agent.receive(cancelled);
    expect(agent.takeOutbound()).toEqual([update]);
    expect(agent.done).toBe(true);
  });

  it("takes a response before its place in the file once its request went out", () => {
    const segment = wireLines(["agent", permission], ["client", prompt], ["client", cancelled]);
    const agent = new WirePlayer(segment, "agent", memoryStore(), "early");
    agent.takeOutbound();
    agent.receive(cancelled);
    expect(agent.done).toBe(false);
    agent.receive(prompt);
    expect(agent.done).toBe(true);
  });

  it("takes 2 outstanding answers in reverse order, and refuses an answer sent twice", () => {
    const second = { ...permission, id: 1 };
    const secondCancelled = { ...cancelled, id: 1 };
    const segment = wireLines(
      ["agent", permission],
      ["agent", second],
      ["client", cancelled],
      ["client", secondCancelled],
      ["agent", update],
    );
    const agent = new WirePlayer(segment, "agent", memoryStore(), "reverse");
    expect(agent.takeOutbound()).toEqual([permission, second]);
    agent.receive(secondCancelled);
    expect(agent.takeOutbound()).toEqual([]);
    expect(() => agent.receive(secondCancelled)).toThrow(/request id 1 arrived twice/);
    agent.receive(cancelled);
    expect(agent.takeOutbound()).toEqual([update]);
  });

  it("refuses a response before its request went out", () => {
    const segment = wireLines(["client", prompt], ["agent", permission], ["client", cancelled]);
    const agent = new WirePlayer(segment, "agent", memoryStore(), "too-early");
    expect(agent.takeOutbound()).toEqual([]);
    expect(() => agent.receive(cancelled)).toThrow(/before this side sent it on wire line 2/);
  });

  // Stop during a question: the form's `cancel` and `session/cancel` may come in either order.
  it.each([
    ["file order", (batch: ReadonlyArray<JsonObject>) => batch],
    ["session/cancel first", (batch: ReadonlyArray<JsonObject>) => batch.toReversed()],
  ])("plays question-stop with the client's lines in %s", (_order, reorder) => {
    const wire = NodePath.join(WIRE_DIR, "question-stop.ndjson");
    const [segment = []] = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const agent = new WirePlayer(segment, "agent", memoryStore(), "question-stop");
    const client = new WirePlayer(segment, "client", memoryStore(), "question-stop");
    while (!agent.done || !client.done) {
      const fromAgent = agent.takeOutbound();
      for (const message of fromAgent) client.receive(message);
      const fromClient = reorder(client.takeOutbound());
      for (const message of fromClient) agent.receive(message);
      if (fromAgent.length === 0 && fromClient.length === 0) throw new Error("the play stalled");
    }
  });

  it("keeps a notification after the request before it", () => {
    const agent = new WirePlayer(
      wireLines(["client", prompt], ["client", cancel]),
      "agent",
      memoryStore(),
      "prompt-then-cancel",
    );
    expect(() => agent.receive(cancel)).toThrow(WireMismatch);
    agent.receive(prompt);
    agent.receive(cancel);
    expect(agent.done).toBe(true);
  });

  it("keeps a run's requests in file order", () => {
    const first = { jsonrpc: "2.0", id: 1, method: "session/new", params: {} };
    const second = { jsonrpc: "2.0", id: 2, method: "session/prompt", params: {} };
    const agent = new WirePlayer(
      wireLines(["client", first], ["client", second]),
      "agent",
      memoryStore(),
      "requests",
    );
    expect(() => agent.receive(second)).toThrow(WireMismatch);
    agent.receive(first);
    agent.receive(second);
    expect(agent.done).toBe(true);
  });
});

describe("statusDocument", () => {
  const document = (env: NodeJS.ProcessEnv, route: "chatgpt" | "openai" = "chatgpt") =>
    statusDocument(route, env, false);

  it.each([
    [{}, { state: "ready", detail: "" }],
    [{ CIELR_STUB_STATUS_STATE: "uninitialized" }, { state: "uninitialized", models: [] }],
    [
      { CIELR_STUB_STATUS_STATE: "signed_out" },
      { state: "signed_out", detail: expect.stringContaining("cielr login chatgpt") },
    ],
    [
      { CIELR_STUB_STATUS_STATE: "unavailable" },
      { state: "unavailable", detail: "The account has no plan use." },
    ],
    [{ CIELR_STUB_STATUS_NAME: "other" }, { name: "other", state: "ready" }],
    [{ CIELR_STUB_WIRE_VERSION: "7" }, { wireVersion: 7 }],
  ])("builds the document for %o", (env, expected) => {
    expect(document(env)).toMatchObject({
      name: "cielr",
      wireVersion: 1,
      route: "chatgpt",
      ...expected,
    });
  });

  it("lists plan limits on a subscription route only, and the usage link on chatgpt only", () => {
    expect(document({})).toMatchObject({
      usageLimits: {
        windows: [{ id: "session" }],
        externalUsage: { label: "Manage usage", url: "https://chatgpt.com/settings/usage" },
      },
    });
    expect(document({}, "openai")).toEqual(
      expect.objectContaining({ usageLimits: { checkedAt: expect.any(String), windows: [] } }),
    );
  });

  it("throws on an environment value it cannot use", () => {
    expect(() => document({ CIELR_STUB_STATUS_STATE: "gone" })).toThrow(/STATUS_STATE/);
    expect(() => document({ CIELR_STUB_WIRE_VERSION: "0" })).toThrow(/WIRE_VERSION/);
  });
});

/** Runs the stub to its end with `args` and returns its exit code and output. */
function runStub(args: ReadonlyArray<string>, env: Record<string, string>) {
  const result = NodeChildProcess.spawnSync(LAUNCHER, args, {
    env: { ...process.env, CIELR_STUB_NODE: process.execPath, ...env },
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A `cielr-stub acp` process with its stdout read line by line. */
function spawnStub(env: Record<string, string>) {
  const child = NodeChildProcess.spawn(LAUNCHER, ["acp", "--route", "chatgpt"], {
    env: { ...process.env, CIELR_STUB_NODE: process.execPath, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<{ code: number | null; stderr: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, stderr })),
  );
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    send: (message: JsonObject) => child.stdin.write(`${JSON.stringify(message)}\n`),
    next: async (): Promise<Json> => {
      const line = await lines.next();
      if (line.done === true) throw new Error(`the stub closed stdout: ${stderr}`);
      return JSON.parse(line.value);
    },
    /** Resolves when the process exits on its own. */
    exited,
    close: async () => {
      child.stdin.end();
      return exited;
    },
  };
}

/** Ciel's real ids may differ from the file's; the stub must answer with the real ones. */
const ID_OFFSET = 1000;
const shiftRequestId = (message: JsonObject, by: number): JsonObject =>
  "method" in message && typeof message.id === "number"
    ? { ...message, id: message.id + by }
    : message;

/** Plays the client side of one segment against a stub process, to the segment's end. */
async function playClient(stub: ReturnType<typeof spawnStub>, player: WirePlayer) {
  for (;;) {
    for (const message of player.takeOutbound()) stub.send(shiftRequestId(message, ID_OFFSET));
    if (player.done) return;
    const message = await stub.next();
    if (
      isJsonObject(message) &&
      !("method" in message) &&
      typeof message.id === "number" &&
      message.id >= ID_OFFSET
    ) {
      player.receive({ ...message, id: message.id - ID_OFFSET });
    } else {
      player.receive(message);
    }
  }
}

describe("cielr-stub acp", () => {
  const stateDirs: string[] = [];
  const freshState = () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cielr-stub-state-"));
    stateDirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of stateDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  it.each(WIRE_CASES)("plays %s end to end, 1 process per initialize", async (name) => {
    const wire = NodePath.join(WIRE_DIR, `${name}.ndjson`);
    const segments = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const env = { CIELR_STUB_WIRE: wire, CIELR_STUB_STATE: freshState() };
    // The client keeps its own bindings across processes, as Ciel does.
    const clientStore = memoryStore();
    const stubs = [];
    // Each earlier process stays open while the next one plays, as a fork's source does.
    for (const segment of segments) {
      const stub = spawnStub(env);
      stubs.push(stub);
      await playClient(stub, new WirePlayer(segment, "client", clientStore, name));
    }
    for (const stub of stubs) expect(await stub.close()).toEqual({ code: 0, stderr: "" });
  });

  it("fails with a diff on a client line that does not match", async () => {
    const wire = NodePath.join(WIRE_DIR, "new-and-prompt.ndjson");
    const [segment] = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const stub = spawnStub({ CIELR_STUB_WIRE: wire, CIELR_STUB_STATE: freshState() });
    const player = new WirePlayer(segment ?? [], "client", memoryStore(), "new-and-prompt");
    const [initialize] = player.takeOutbound();
    stub.send({ ...initialize, params: { protocolVersion: 2 } });
    const { code, stderr } = await stub.close();
    expect(code).toBe(1);
    expect(stderr).toContain(
      "new-and-prompt.ndjson segment 1/1 (state: none), line 1 (client) does not match",
    );
    expect(stderr).toContain("at $.params");
  });

  it("refuses a line after its segment ended", () => {
    const [segment] = splitSegments(
      parseWire(NodeFS.readFileSync(NodePath.join(WIRE_DIR, "new-and-prompt.ndjson"), "utf8")),
    );
    const store = memoryStore();
    const agent = new WirePlayer(segment?.slice(0, 2) ?? [], "agent", store, "cut");
    const client = new WirePlayer(segment?.slice(0, 2) ?? [], "client", memoryStore(), "cut");
    const [initialize] = client.takeOutbound();
    agent.receive(initialize ?? null);
    agent.takeOutbound();
    expect(agent.done).toBe(true);
    expect(() => agent.receive(initialize ?? null)).toThrow(WireMismatch);
  });

  it("reads the uninitialized status as ready once --refresh ran", () => {
    const env = { CIELR_STUB_STATE: freshState(), CIELR_STUB_STATUS_STATE: "uninitialized" };
    const status = (...extra: string[]) =>
      JSON.parse(runStub(["status", "--json", "--route", "claude", ...extra], env).stdout);
    expect(status()).toMatchObject({ state: "uninitialized" });
    expect(status("--refresh")).toMatchObject({ state: "ready" });
    expect(status()).toMatchObject({ state: "ready" });
  });

  it("gives 2 processes on 1 state folder the 2 segments, then names the folder to delete", async () => {
    const wire = NodePath.join(WIRE_DIR, "fork-from-turn.ndjson");
    const segments = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const state = freshState();
    const env = { CIELR_STUB_WIRE: wire, CIELR_STUB_STATE: state };
    const results = await Promise.all([spawnStub(env), spawnStub(env)].map((stub) => stub.close()));
    // Each closed before its initialize, so each names the first line of its own segment.
    const waitedFor = results.map(({ stderr }) => Number(/wire line (\d+)/.exec(stderr)?.[1]));
    expect(waitedFor.toSorted((a, b) => a - b)).toEqual(
      segments.map((segment) => segment[0]?.line),
    );
    const third = await spawnStub(env).close();
    expect(third.code).toBe(1);
    expect(third.stderr).toContain(`all of them have played; delete ${state}`);
  });

  it("starts over when the wire file changes, and replays a 1-segment file per process", async () => {
    const state = freshState();
    const wire = NodePath.join(state, "case.ndjson");
    NodeFS.copyFileSync(NodePath.join(WIRE_DIR, "fork-from-turn.ndjson"), wire);
    const store = () => folderStore(state, wireIdentity(wire, NodeFS.readFileSync(wire, "utf8")));
    expect([store().claimSegment(), store().claimSegment()]).toEqual([0, 1]);
    NodeFS.appendFileSync(wire, "\n");
    expect(store().claimSegment()).toBe(0);

    const single = NodePath.join(WIRE_DIR, "new-and-prompt.ndjson");
    const [segment] = splitSegments(parseWire(NodeFS.readFileSync(single, "utf8")));
    for (let run = 0; run < 2; run++) {
      const stub = spawnStub({ CIELR_STUB_WIRE: single, CIELR_STUB_STATE: state });
      await playClient(stub, new WirePlayer(segment ?? [], "client", memoryStore(), "single"));
      expect(await stub.close()).toEqual({ code: 0, stderr: "" });
    }
  });

  it("breaks a lock whose process died, once, with 4 processes waiting on it", async () => {
    const state = freshState();
    const dead = NodeChildProcess.spawnSync(process.execPath, ["-e", "process.pid"]).pid;
    NodeFS.writeFileSync(NodePath.join(state, "wire-state.lock"), String(dead));
    const claim = `import(${JSON.stringify(STUB)}).then((stub) => console.log(stub.folderStore(${JSON.stringify(state)}, stub.wireIdentity("case", "")).claimSegment()))`;
    const claims = await Promise.all(
      Array.from(
        { length: 4 },
        () =>
          new Promise<number>((resolve, reject) =>
            NodeChildProcess.execFile(process.execPath, ["-e", claim], (error, stdout) =>
              error === null ? resolve(Number(stdout)) : reject(error),
            ),
          ),
      ),
    );
    expect(claims.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });

  it("runs through a symlink to the launcher", () => {
    const link = NodePath.join(freshState(), "cielr");
    NodeFS.symlinkSync(LAUNCHER, link);
    const result = NodeChildProcess.spawnSync(link, ["--version"], {
      env: { ...process.env, CIELR_STUB_NODE: process.execPath },
      encoding: "utf8",
    });
    expect(result.stdout).toBe("cielr 0.1.0\n");
  });

  it("fails after the idle timeout only while a line is due", async () => {
    const wire = NodePath.join(WIRE_DIR, "new-and-prompt.ndjson");
    const env = { CIELR_STUB_WIRE: wire, CIELR_STUB_IDLE_TIMEOUT_MS: "300" };
    const [segment] = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const finished = spawnStub(env);
    await playClient(finished, new WirePlayer(segment ?? [], "client", memoryStore(), "idle"));
    // The stalled process starts its timer after the finished one ended, so its exit comes later
    // than the finished one's would.
    const stalled = spawnStub(env);
    const { code, stderr } = await stalled.exited;
    expect(code).toBe(1);
    expect(stderr).toContain("waiting for wire line 1:");
    expect(await finished.close()).toEqual({ code: 0, stderr: "" });
  });
});
