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
  isJsonObject,
  type Json,
  type JsonObject,
  matchWireValue,
  memoryStore,
  parseWire,
  splitSegments,
  WireMismatch,
  WirePlayer,
} from "./cielr-stub-agent.ts";

// Copies of cielR's `reference/wire/` files, at the wire version in `cielr-wire/VERSION`.
const WIRE_DIR = NodeURL.fileURLToPath(new URL("./cielr-wire/", import.meta.url));
const LAUNCHER = NodeURL.fileURLToPath(new URL("./cielr-stub", import.meta.url));

const matches = (expected: Json, actual: Json, bindings: ReadonlyMap<string, Json> = new Map()) =>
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

  it("requires exact key sets, and tells null from a missing key", () => {
    expect(matches({ a: 1 }, { a: 1, b: 2 })).toHaveProperty("mismatch");
    expect(matches({ a: 1, b: null }, { a: 1 })).toHaveProperty("mismatch");
    expect(matches({ a: null }, { a: null })).toHaveProperty("bindings");
    expect(matches({ a: "<any>" }, {})).toHaveProperty("mismatch");
  });
});

describe("fillWireValue", () => {
  it("fills bound values, binds fresh distinct ones, and keeps them for later lines", () => {
    const bindings = new Map<string, Json>([["session:main", "s1"]]);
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

/** A `cielr-stub acp` process with its stdout read line by line. */
function spawnStub(env: Record<string, string>) {
  const child = NodeChildProcess.spawn(LAUNCHER, ["acp", "--route", "chatgpt"], {
    env: { ...process.env, CIELR_STUB_NODE: process.execPath, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    send: (message: JsonObject) => child.stdin.write(`${JSON.stringify(message)}\n`),
    next: async (): Promise<Json> => {
      const line = await lines.next();
      if (line.done === true) throw new Error(`the stub closed stdout: ${stderr}`);
      return JSON.parse(line.value);
    },
    close: async () => {
      child.stdin.end();
      return { code: await exited, stderr };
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

  it.each(["new-and-prompt", "permission-granted", "fork-from-turn"])(
    "plays %s end to end, 1 process per initialize",
    async (name) => {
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
    },
  );

  it("fails with a diff on a client line that does not match", async () => {
    const wire = NodePath.join(WIRE_DIR, "new-and-prompt.ndjson");
    const [segment] = splitSegments(parseWire(NodeFS.readFileSync(wire, "utf8")));
    const stub = spawnStub({ CIELR_STUB_WIRE: wire, CIELR_STUB_STATE: freshState() });
    const player = new WirePlayer(segment ?? [], "client", memoryStore(), "new-and-prompt");
    const [initialize] = player.takeOutbound();
    stub.send({ ...initialize, params: { protocolVersion: 2 } });
    const { code, stderr } = await stub.close();
    expect(code).toBe(1);
    expect(stderr).toContain("new-and-prompt.ndjson:1 (client) does not match");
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
});
