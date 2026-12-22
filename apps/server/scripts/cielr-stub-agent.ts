#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off globalTimers:off - A standalone Node script with no Effect runtime.
// A fake `cielr` for tests: it answers the commands in cielR's contract ("Commands"), and `acp`
// plays cielR's side of the wire file named by CIELR_STUB_WIRE. Run it through the `cielr-stub`
// launcher beside it. `USAGE` below lists the environment variables that steer it.
//
// Processes: each `initialize` in a wire file starts a segment, and each `acp` process plays one.
// - A file with 1 segment replays in full for every process, with bindings of its own. Several
//   threads on one scratch server can each start `acp` on the same file.
// - A file with more segments plays them in order across processes: each process claims the next
//   one, and all share their bindings through the state folder. The state records the wire file's
//   path and content hash and starts over when either changes. Once every segment has played,
//   another process fails and names the folder to delete to play the file again.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";

import { isEntrypoint } from "../src/entrypoint.ts";

export type Json = null | boolean | number | string | ReadonlyArray<Json> | JsonObject;
export type JsonObject = { readonly [key: string]: Json };

export type Side = "client" | "agent";

export interface WireLine {
  readonly from: Side;
  readonly message: JsonObject;
  /** 1-based line number in the wire file, for diffs. */
  readonly line: number;
}

const ROUTES = ["claude", "chatgpt", "anthropic", "openai"] as const;
type Route = (typeof ROUTES)[number];

const STUB_VERSION = "0.1.0";
const WIRE_VERSION = 1;

export const isJsonObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A client line or agent line that does not match the wire file. */
export class WireMismatch extends Error {}

/** Parses a wire file into its lines. */
export function parseWire(text: string): ReadonlyArray<WireLine> {
  const lines: WireLine[] = [];
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;
    const entry: Json = JSON.parse(raw);
    if (
      !isJsonObject(entry) ||
      (entry.from !== "client" && entry.from !== "agent") ||
      !isJsonObject(entry.message)
    ) {
      throw new Error(`wire line ${index + 1} is not {"from", "message"}`);
    }
    lines.push({ from: entry.from, message: entry.message, line: index + 1 });
  });
  return lines;
}

/** Splits a wire file at each client `initialize`: one segment per cielR process. */
export function splitSegments(
  lines: ReadonlyArray<WireLine>,
): ReadonlyArray<ReadonlyArray<WireLine>> {
  const segments: WireLine[][] = [];
  for (const line of lines) {
    if (line.from === "client" && line.message.method === "initialize") segments.push([]);
    const current = segments.at(-1);
    if (current === undefined)
      throw new Error(`wire line ${line.line} comes before any initialize`);
    current.push(line);
  }
  return segments;
}

/**
 * `"<kind:label>"` as a whole value, for the kinds the wire files use. Any other `<word:...>`
 * string is a literal.
 */
const NAMED_PLACEHOLDER = /^<(session|turn|tool|task|compaction|text):([^<>]+)>$/;
/** `<any>` and `<text:label>` inside a longer string. */
const STRING_TOKEN = /<any>|<text:([^<>]+)>/g;

const kindOf = (key: string) => key.slice(0, key.indexOf(":"));

/** Placeholder bindings: `kind:label` to the string it stands for. */
export type Bindings = Map<string, string>;

/**
 * Binds `key` to `value`. A key binds once, and 2 labels of one kind never share a value.
 * Returns a reason when the binding breaks either rule.
 */
function bind(bindings: Bindings, key: string, value: string): string | undefined {
  const bound = bindings.get(key);
  if (bound !== undefined) {
    return bound === value ? undefined : `${key} is bound to ${JSON.stringify(bound)}`;
  }
  for (const [other, otherValue] of bindings) {
    if (kindOf(other) === kindOf(key) && otherValue === value) {
      return `${other} is already bound to this value, and ${key} must differ`;
    }
  }
  bindings.set(key, value);
  return undefined;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches a string holding `<any>` or `<text:label>`, anchored at both ends. At most 1 text label
 * may be unbound, since 2 could split the string more than one way.
 */
function matchStringPattern(
  pattern: string,
  actual: string,
  bindings: Bindings,
): string | undefined {
  const unbound = new Set(
    Array.from(pattern.matchAll(STRING_TOKEN), (token) => token[1])
      .filter((label) => label !== undefined)
      .map((label) => `text:${label}`)
      .filter((key) => !bindings.has(key)),
  );
  if (unbound.size > 1) {
    throw new Error(
      `the stub does not support a string with more than 1 unbound text placeholder (${[...unbound].join(", ")}): ${JSON.stringify(pattern)}`,
    );
  }
  let source = "";
  let last = 0;
  let captured = false;
  for (const token of pattern.matchAll(STRING_TOKEN)) {
    source += escapeRegExp(pattern.slice(last, token.index));
    last = token.index + token[0].length;
    const label = token[1];
    const bound = label === undefined ? undefined : bindings.get(`text:${label}`);
    if (label === undefined) source += "[\\s\\S]*";
    else if (bound !== undefined) source += escapeRegExp(bound);
    else if (captured) source += "\\k<text>";
    else {
      captured = true;
      source += "(?<text>[\\s\\S]*)";
    }
  }
  source += escapeRegExp(pattern.slice(last));
  const match = new RegExp(`^${source}$`).exec(actual);
  if (match === null) return "the string does not match the pattern";
  const [key] = unbound;
  return key === undefined ? undefined : bind(bindings, key, match.groups?.text ?? "");
}

interface Mismatch {
  readonly path: string;
  readonly expected: Json | undefined;
  readonly actual: Json | undefined;
  readonly reason: string;
}

function matchInto(
  expected: Json,
  actual: Json | undefined,
  bindings: Bindings,
  path: string,
): Mismatch | undefined {
  const fail = (reason: string): Mismatch => ({ path, expected, actual, reason });
  if (actual === undefined) return fail("the key is missing");
  if (typeof expected === "string") {
    if (expected === "<any>") return undefined;
    const named = NAMED_PLACEHOLDER.exec(expected);
    if (named !== null) {
      if (typeof actual !== "string") return fail("a placeholder stands for a string");
      const reason = bind(bindings, `${named[1]}:${named[2]}`, actual);
      return reason === undefined ? undefined : fail(reason);
    }
    if (expected.search(STRING_TOKEN) !== -1) {
      if (typeof actual !== "string") return fail("expected a string");
      const reason = matchStringPattern(expected, actual, bindings);
      return reason === undefined ? undefined : fail(reason);
    }
    return expected === actual ? undefined : fail("the values differ");
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return fail("expected an array");
    if (expected.length !== actual.length) {
      return fail(`expected ${expected.length} items, got ${actual.length}`);
    }
    for (const [index, item] of expected.entries()) {
      const mismatch = matchInto(item, actual[index], bindings, `${path}[${index}]`);
      if (mismatch !== undefined) return mismatch;
    }
    return undefined;
  }
  if (isJsonObject(expected)) {
    if (!isJsonObject(actual)) return fail("expected an object");
    const extra = Object.keys(actual).filter((key) => !Object.hasOwn(expected, key));
    if (extra.length > 0) return fail(`unexpected keys: ${extra.join(", ")}`);
    for (const [key, value] of Object.entries(expected)) {
      const mismatch = matchInto(value, actual[key], bindings, `${path}.${key}`);
      if (mismatch !== undefined) return mismatch;
    }
    return undefined;
  }
  return expected === actual ? undefined : fail("the values differ");
}

/**
 * Matches a received value against a wire value with the contract's rules ("Wire fixtures").
 * On success it returns the bindings with any new ones added; `bindings` itself is not changed.
 */
export function matchWireValue(
  expected: Json,
  actual: Json,
  bindings: ReadonlyMap<string, string>,
): { readonly bindings: Bindings } | { readonly mismatch: Mismatch } {
  const next = new Map(bindings);
  const mismatch = matchInto(expected, actual, next, "$");
  return mismatch === undefined ? { bindings: next } : { mismatch };
}

const freshValue = (kind: string): string => {
  const hex = NodeCrypto.randomBytes(8).toString("hex");
  switch (kind) {
    case "tool":
      return `call_${hex}`;
    case "task":
    case "compaction":
    case "text":
      return `${kind}_${hex}`;
    default:
      return NodeCrypto.randomUUID();
  }
};

/**
 * Fills a wire value to send it: a bound placeholder takes its value, an unbound one a fresh
 * value that it binds, and `<any>` the text `anyText` gives for the string holding it.
 */
export function fillWireValue(
  template: Json,
  bindings: Bindings,
  anyText: (template: string) => string,
): Json {
  if (typeof template === "string") {
    if (template === "<any>") return anyText(template);
    const named = NAMED_PLACEHOLDER.exec(template);
    if (named !== null) {
      const key = `${named[1]}:${named[2]}`;
      if (!bindings.has(key)) bind(bindings, key, freshValue(named[1] ?? ""));
      return bindings.get(key) ?? "";
    }
    return template.replace(STRING_TOKEN, (_token, label: string | undefined) => {
      if (label === undefined) return anyText(template);
      const key = `text:${label}`;
      if (!bindings.has(key)) bind(bindings, key, freshValue("text"));
      return bindings.get(key) ?? "";
    });
  }
  if (Array.isArray(template))
    return template.map((item) => fillWireValue(item, bindings, anyText));
  if (isJsonObject(template)) {
    return Object.fromEntries(
      Object.entries(template).map(([key, value]) => [
        key,
        fillWireValue(value, bindings, anyText),
      ]),
    );
  }
  return template;
}

/** Placeholder bindings and the next segment, shared by every process playing one wire file. */
export interface WireStore {
  claimSegment(): number;
  /** Runs `change` on the current bindings and keeps what it leaves in the map. */
  withBindings<A>(change: (bindings: Bindings) => A): A;
}

export function memoryStore(): WireStore {
  let next = 0;
  const bindings: Bindings = new Map();
  return {
    claimSegment: () => next++,
    withBindings: (change) => change(bindings),
  };
}

/** The wire file a folder store belongs to: its absolute path and the sha256 of its text. */
export interface WireIdentity {
  readonly path: string;
  readonly hash: string;
}

export const wireIdentity = (path: string, text: string): WireIdentity => ({
  path: NodePath.resolve(path),
  hash: NodeCrypto.createHash("sha256").update(text).digest("hex"),
});

interface StoredState {
  readonly wire: WireIdentity;
  readonly nextSegment: number;
  readonly bindings: Readonly<Record<string, string>>;
}

const LOCK_TIMEOUT_MS = 10_000;

const errorCode = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

/**
 * A store in a folder, for 1 wire file. A lock file holding its owner's pid serializes processes,
 * and a lock whose owner died is broken. Each write is a rename. State left by another wire file,
 * or by an earlier version of this one, is dropped.
 */
export function folderStore(dir: string, wire: WireIdentity): WireStore {
  NodeFS.mkdirSync(dir, { recursive: true });
  const statePath = NodePath.join(dir, "wire-state.json");
  const lockPath = NodePath.join(dir, "wire-state.lock");
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const breakPath = `${lockPath}.break`;
  /**
   * Removes the lock when the pid in it is dead. Breakers take turns through a second lock file,
   * so none removes a lock that a live process took after another breaker removed the stale one.
   */
  const breakStaleLock = () => {
    try {
      NodeFS.writeFileSync(breakPath, String(process.pid), { flag: "wx" });
    } catch (error) {
      if (errorCode(error) === "EEXIST") return;
      throw error;
    }
    try {
      // A lock is created whole, so its text is always its owner's full pid.
      const pid = Number(NodeFS.readFileSync(lockPath, "utf8"));
      if (Number.isInteger(pid) && pid > 0 && !isAlive(pid)) NodeFS.rmSync(lockPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    } finally {
      NodeFS.rmSync(breakPath, { force: true });
    }
  };
  const acquire = () => {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    // The lock appears with the pid already in it: a hard link is created whole or not at all.
    const mine = `${lockPath}.${process.pid}`;
    NodeFS.writeFileSync(mine, String(process.pid));
    try {
      for (;;) {
        try {
          NodeFS.linkSync(mine, lockPath);
          return;
        } catch (error) {
          if (errorCode(error) !== "EEXIST") throw error;
          breakStaleLock();
          if (Date.now() > deadline) {
            throw new Error(
              `the stub state lock ${lockPath} is stuck; delete it, and ${breakPath} if it exists`,
              { cause: error },
            );
          }
          Atomics.wait(sleeper, 0, 0, 5);
        }
      }
    } finally {
      NodeFS.rmSync(mine, { force: true });
    }
  };
  const read = (): StoredState => {
    const fresh: StoredState = { wire, nextSegment: 0, bindings: {} };
    if (!NodeFS.existsSync(statePath)) return fresh;
    const stored: Json = JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
    if (
      !isJsonObject(stored) ||
      !isJsonObject(stored.wire) ||
      stored.wire.path !== wire.path ||
      stored.wire.hash !== wire.hash ||
      typeof stored.nextSegment !== "number" ||
      !isJsonObject(stored.bindings)
    ) {
      return fresh;
    }
    const bindings: Record<string, string> = {};
    for (const [key, value] of Object.entries(stored.bindings)) {
      if (typeof value !== "string") return fresh;
      bindings[key] = value;
    }
    return { wire, nextSegment: stored.nextSegment, bindings };
  };
  const locked = <A>(work: (state: StoredState) => [StoredState, A]): A => {
    acquire();
    try {
      const [nextState, result] = work(read());
      const temporary = `${statePath}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temporary, JSON.stringify(nextState));
      NodeFS.renameSync(temporary, statePath);
      return result;
    } finally {
      NodeFS.rmSync(lockPath, { force: true });
    }
  };
  return {
    claimSegment: () =>
      locked((state) => [{ ...state, nextSegment: state.nextSegment + 1 }, state.nextSegment]),
    withBindings: (change) =>
      locked((state) => {
        const bindings = new Map(Object.entries(state.bindings));
        const result = change(bindings);
        return [{ ...state, bindings: Object.fromEntries(bindings) }, result];
      }),
  };
}

const withoutId = (message: JsonObject): JsonObject =>
  Object.fromEntries(Object.entries(message).filter(([key]) => key !== "id"));

const isRequest = (message: JsonObject) => "method" in message && "id" in message;
const isResponse = (message: JsonObject) => !("method" in message) && "id" in message;

/**
 * Plays one side of a wire segment in the order "Wire fixtures" allows. Own lines go out in file
 * order, each once every earlier line of the other side arrived. A client response may arrive
 * anywhere after the request it answers went out; the stub still plays its lines as written.
 * `source` names the segment in every error: `<file> segment <n>/<count> (state: <folder>)`.
 */
export class WirePlayer {
  readonly #segment: ReadonlyArray<WireLine>;
  readonly #side: Side;
  readonly #store: WireStore;
  readonly #source: string;
  /** File id of each request from the other side, to the id it really carried. */
  readonly #requestIds = new Map<string, Json>();
  /** Index of each client response line, to the index of the agent request it answers. */
  readonly #answers = new Map<number, number>();
  /** Lines of the other side that arrived ahead of an earlier line. */
  readonly #arrived = new Set<number>();
  /** The first line that has not been sent or received. */
  #cursor = 0;
  #cwd: string | undefined;

  constructor(segment: ReadonlyArray<WireLine>, side: Side, store: WireStore, source: string) {
    this.#segment = segment;
    this.#side = side;
    this.#store = store;
    this.#source = source;
    segment.forEach((line, index) => {
      if (line.from !== "client" || !isResponse(line.message)) return;
      const request = segment.findLastIndex(
        (other, otherIndex) =>
          otherIndex < index &&
          other.from === "agent" &&
          isRequest(other.message) &&
          other.message.id === line.message.id,
      );
      if (request === -1) {
        throw new Error(
          `${source}, line ${line.line}: answers id ${JSON.stringify(line.message.id)}, which no earlier agent line requested`,
        );
      }
      this.#answers.set(index, request);
    });
  }

  get done(): boolean {
    return this.#cursor >= this.#segment.length;
  }

  /** The next line this side waits for, if any. */
  get waitingFor(): WireLine | undefined {
    return this.#segment[this.#cursor];
  }

  /** Every line this side sends now: its lines up to the next line of the other side not yet here. */
  takeOutbound(): ReadonlyArray<JsonObject> {
    const out: JsonObject[] = [];
    for (;;) {
      this.#skipArrived();
      const line = this.#segment[this.#cursor];
      if (line?.from !== this.#side) return out;
      out.push(this.#fill(line));
      this.#cursor++;
    }
  }

  /** Matches a message from the other side against a line the file lets it send now. */
  receive(message: Json): void {
    const first = this.#segment[this.#cursor];
    if (first === undefined) {
      throw new WireMismatch(
        `${this.#source}: unexpected line after this process's last wire line\n  got: ${JSON.stringify(message)}`,
      );
    }
    if (first.from === this.#side) {
      throw new WireMismatch(
        `${this.#source}, line ${first.line}: received a line while this side had to send`,
      );
    }
    if (!isJsonObject(message)) throw this.#mismatch(first, message, "not a JSON object");
    const candidates = this.#candidates();
    const failures: Array<readonly [WireLine, WireMismatch]> = [];
    const index = this.#store.withBindings((bindings) => {
      for (const candidate of candidates) {
        const line = this.#segment[candidate];
        if (line === undefined) continue;
        const outcome = this.#match(line, message, bindings);
        if (outcome instanceof WireMismatch) {
          failures.push([line, outcome]);
          continue;
        }
        for (const [key, value] of outcome) bindings.set(key, value);
        return candidate;
      }
      return undefined;
    });
    if (index === undefined) throw this.#noFit(message, failures);
    const params = message.params;
    if (isJsonObject(params) && typeof params.cwd === "string") this.#cwd = params.cwd;
    this.#arrived.add(index);
    this.#skipArrived();
  }

  #skipArrived(): void {
    while (this.#arrived.delete(this.#cursor)) this.#cursor++;
  }

  /**
   * The lines a received message may match, in file order. Agent lines: the next one only. Client
   * lines: every response whose request went out, and the next request or notification. While a
   * response is late, the stub still plays its own lines as written, so the turn ids it sends in
   * such an order can differ from a real cielR's (the contract allows this).
   */
  #candidates(): ReadonlyArray<number> {
    if (this.#side === "client") return [this.#cursor];
    const candidates: number[] = [];
    let nextRequest = false;
    for (let index = this.#cursor; index < this.#segment.length; index++) {
      const line = this.#segment[index];
      if (line === undefined || line.from === this.#side || this.#arrived.has(index)) continue;
      const request = this.#answers.get(index);
      if (request === undefined) {
        if (nextRequest) continue;
        nextRequest = true;
        candidates.push(index);
      } else if (request < this.#cursor) {
        candidates.push(index);
      }
    }
    return candidates;
  }

  /** The error for a message no candidate fits, naming the line of its own kind when one exists. */
  #noFit(
    message: JsonObject,
    failures: ReadonlyArray<readonly [WireLine, WireMismatch]>,
  ): WireMismatch {
    if (isResponse(message)) {
      const answered = this.#segment.findIndex(
        (line, index) =>
          (index < this.#cursor || this.#arrived.has(index)) &&
          line.from !== this.#side &&
          isResponse(line.message) &&
          line.message.id === message.id,
      );
      const answer = this.#segment[answered];
      if (answer !== undefined) {
        return new WireMismatch(
          `${this.#source}: the answer to request id ${JSON.stringify(message.id)} arrived twice (wire line ${answer.line})\n` +
            `  got: ${JSON.stringify(message)}`,
        );
      }
      const unsent = this.#segment.findIndex(
        (line, index) =>
          index >= this.#cursor &&
          line.from === this.#side &&
          isRequest(line.message) &&
          line.message.id === message.id,
      );
      const line = this.#segment[unsent];
      if (line !== undefined) {
        return new WireMismatch(
          `${this.#source}: received an answer to request id ${JSON.stringify(message.id)} before this side sent it on wire line ${line.line}\n` +
            `  got: ${JSON.stringify(message)}`,
        );
      }
    }
    const sameKind = failures.find(([line]) => isResponse(line.message) === isResponse(message));
    const fallback = this.#segment[this.#cursor];
    return (
      (sameKind ?? failures[0])?.[1] ??
      new WireMismatch(
        `${this.#source}, line ${fallback?.line ?? "?"}: no line fits\n  got: ${JSON.stringify(message)}`,
      )
    );
  }

  #mismatch(line: WireLine, message: Json, reason: string, detail = ""): WireMismatch {
    return new WireMismatch(
      `${this.#source}, line ${line.line} (${line.from}) does not match: ${reason}${detail}\n` +
        `  expected: ${JSON.stringify(line.message)}\n` +
        `  got:      ${JSON.stringify(message)}`,
    );
  }

  /** Matches `message` against `line`, and returns the bindings with any new ones added. */
  #match(
    line: WireLine,
    message: JsonObject,
    bindings: ReadonlyMap<string, string>,
  ): Bindings | WireMismatch {
    let expected: JsonObject = line.message;
    let actual: JsonObject = message;
    let requestId: readonly [string, Json] | undefined;
    if (isRequest(line.message)) {
      const fileId = JSON.stringify(line.message.id);
      const realId = message.id;
      if (typeof realId !== "number" && typeof realId !== "string") {
        return this.#mismatch(line, message, "the request has no number or string id");
      }
      const mapped = this.#requestIds.get(fileId);
      if (mapped !== undefined && mapped !== realId) {
        return this.#mismatch(
          line,
          message,
          `file id ${fileId} was already sent as ${JSON.stringify(mapped)}`,
        );
      }
      for (const [otherFileId, otherId] of this.#requestIds) {
        if (otherFileId !== fileId && otherId === realId) {
          return this.#mismatch(
            line,
            message,
            `id ${JSON.stringify(realId)} was already used for file id ${otherFileId}`,
          );
        }
      }
      expected = withoutId(line.message);
      actual = withoutId(message);
      requestId = [fileId, realId];
    }
    const result = matchWireValue(expected, actual, bindings);
    if ("mismatch" in result) {
      const { path, reason } = result.mismatch;
      return this.#mismatch(
        line,
        message,
        reason,
        `\n  at ${path}: expected ${JSON.stringify(result.mismatch.expected)}, got ${JSON.stringify(result.mismatch.actual)}`,
      );
    }
    if (requestId !== undefined) this.#requestIds.set(...requestId);
    return result.bindings;
  }

  #fill(line: WireLine): JsonObject {
    const filled = this.#store.withBindings((bindings) =>
      fillWireValue(line.message, bindings, (template) =>
        // A path such as `<any>/README.md` lands in the session's folder.
        template.startsWith("<any>/") ? (this.#cwd ?? "/stub") : "stub",
      ),
    );
    if (!isJsonObject(filled)) throw new Error(`wire line ${line.line} is not an object`);
    if (!isResponse(line.message)) return filled;
    const realId = this.#requestIds.get(JSON.stringify(line.message.id));
    if (realId === undefined) {
      throw new WireMismatch(
        `${this.#source}, line ${line.line}: answers request id ${JSON.stringify(line.message.id)}, which never arrived`,
      );
    }
    return { ...filled, id: realId };
  }
}

const fail = (message: string, code = 1): never => {
  process.stderr.write(`cielr-stub: ${message}\n`);
  process.exit(code);
};

function stateDir(): string | undefined {
  const explicit = process.env.CIELR_STUB_STATE;
  if (explicit !== undefined && explicit !== "") return explicit;
  const home = process.env.CIELR_HOME;
  return home === undefined || home === "" ? undefined : NodePath.join(home, "stub-state");
}

/** A whole number of milliseconds from the environment, or `fallback` when unset. */
function millisFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return fail(`${name} must be a whole number of milliseconds`, 2);
  return Number(raw);
}

async function runAcp(): Promise<void> {
  const wirePath = process.env.CIELR_STUB_WIRE;
  if (wirePath === undefined || wirePath === "") return fail("acp needs CIELR_STUB_WIRE");
  // A live check may wait on a person for minutes, so the stub waits forever unless told not to.
  const idleMs = millisFromEnv("CIELR_STUB_IDLE_TIMEOUT_MS", 0);
  const text = NodeFS.readFileSync(wirePath, "utf8");
  const segments = splitSegments(parseWire(text));
  const dir = stateDir();
  if (dir === undefined && segments.length > 1) {
    return fail(`${wirePath} has ${segments.length} processes; set CIELR_STUB_STATE`);
  }
  // A 1-segment file replays for every process, so its bindings stay in the process.
  const sharedDir = segments.length === 1 ? undefined : dir;
  const store =
    sharedDir === undefined ? memoryStore() : folderStore(sharedDir, wireIdentity(wirePath, text));
  const index = store.claimSegment();
  const segment = segments[index];
  if (segment === undefined) {
    return fail(
      `${wirePath} has ${segments.length} processes and all of them have played; delete ${dir} to play it again`,
    );
  }
  // Names the state folder, so a mismatch caused by state a dead run left behind shows where it is.
  const source = `${NodePath.basename(wirePath)} segment ${index + 1}/${segments.length} (state: ${sharedDir ?? "none"})`;
  const player = new WirePlayer(segment, "agent", store, source);
  // Fails when the client sends nothing for `idleMs` while the segment still expects a line.
  let idle: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    for (const message of player.takeOutbound())
      process.stdout.write(`${JSON.stringify(message)}\n`);
    clearTimeout(idle);
    const waiting = player.waitingFor;
    if (waiting === undefined || idleMs === 0) return;
    idle = setTimeout(
      () =>
        fail(
          `${source}: waiting for wire line ${waiting.line}: ${JSON.stringify(waiting.message)}`,
        ),
      idleMs,
    );
  };
  try {
    send();
    for await (const raw of NodeReadline.createInterface({ input: process.stdin })) {
      if (raw.trim() === "") continue;
      let message: Json;
      try {
        message = JSON.parse(raw);
      } catch (cause) {
        throw new WireMismatch(`${source}: received a line that is not JSON: ${raw}`, { cause });
      }
      player.receive(message);
      send();
    }
  } catch (error) {
    if (error instanceof WireMismatch) return fail(error.message);
    return fail(`${source}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(idle);
  }
  const waiting = player.waitingFor;
  if (waiting !== undefined) {
    fail(
      `${source}: stdin closed while waiting for wire line ${waiting.line}: ${JSON.stringify(waiting.message)}`,
    );
  }
}

const STATUS_STATES = ["ready", "uninitialized", "signed_out", "unavailable"] as const;
type StatusState = (typeof STATUS_STATES)[number];

/** The models each route lists: Ciel's Codex defaults on the OpenAI routes, Claude ids else. */
const ROUTE_MODELS: Record<"claude" | "chatgpt", ReadonlyArray<JsonObject>> = {
  chatgpt: [
    {
      id: "gpt-6-astra",
      label: "GPT-6 Astra",
      default: true,
      contextWindow: 272000,
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
      images: true,
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      default: false,
      contextWindow: 272000,
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
      images: true,
    },
  ],
  claude: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      default: true,
      contextWindow: 200000,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      images: true,
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      default: false,
      contextWindow: 200000,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      images: true,
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      default: false,
      contextWindow: 200000,
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      images: true,
    },
  ],
};

const ROUTE_LABELS: Record<Route, string> = {
  claude: "Claude subscription",
  chatgpt: "ChatGPT subscription",
  anthropic: "Anthropic API key",
  openai: "OpenAI API key",
};

const STATUS_DETAILS: Record<StatusState, (route: Route) => string> = {
  ready: () => "",
  uninitialized: () => "",
  signed_out: (route) => `Run \`cielr login ${route}\` to sign in.`,
  unavailable: (route) =>
    route === "claude" ? "Claude Code is not installed." : "The account has no plan use.",
};

/**
 * Builds the status document the contract defines, in the state the environment selects. Throws
 * on an environment value it cannot use.
 */
export function statusDocument(
  route: Route,
  env: NodeJS.ProcessEnv,
  refreshed: boolean,
): JsonObject {
  const selected = env.CIELR_STUB_STATUS_STATE ?? "ready";
  const requested = STATUS_STATES.find((state) => state === selected);
  if (requested === undefined) {
    throw new Error(`CIELR_STUB_STATUS_STATE must be one of ${STATUS_STATES.join(", ")}`);
  }
  const state: StatusState = requested === "uninitialized" && refreshed ? "ready" : requested;
  const wireVersionText = env.CIELR_STUB_WIRE_VERSION ?? String(WIRE_VERSION);
  if (!/^[1-9]\d*$/.test(wireVersionText)) {
    throw new Error("CIELR_STUB_WIRE_VERSION must be a whole number from 1");
  }
  const wireVersion = Number(wireVersionText);
  const now = new Date().toISOString();
  const openAiRoute = route === "chatgpt" || route === "openai";
  return {
    name: env.CIELR_STUB_STATUS_NAME ?? "cielr",
    version: STUB_VERSION,
    wireVersion,
    route,
    label: ROUTE_LABELS[route],
    state,
    detail: STATUS_DETAILS[state](route),
    checkedAt: now,
    // An uninitialized cache has no last good model list.
    models: state === "uninitialized" ? [] : ROUTE_MODELS[openAiRoute ? "chatgpt" : "claude"],
    usageLimits: {
      checkedAt: now,
      // A key route has no plan limits.
      windows:
        route === "claude" || route === "chatgpt"
          ? [
              {
                id: "session",
                kind: "session",
                label: "5 hour limit",
                usedPercent: 41,
                resetsAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
              },
            ]
          : [],
      ...(route === "chatgpt"
        ? { externalUsage: { label: "Manage usage", url: "https://chatgpt.com/settings/usage" } }
        : {}),
    },
  };
}

function runStatus(route: Route, refresh: boolean): void {
  // `--refresh` fills the cache, so later reads without it see `ready` too.
  const dir = stateDir();
  const marker = dir === undefined ? undefined : NodePath.join(dir, "status-refreshed");
  if (refresh && marker !== undefined) {
    NodeFS.mkdirSync(NodePath.dirname(marker), { recursive: true });
    NodeFS.writeFileSync(marker, "");
  }
  const refreshed = refresh || (marker !== undefined && NodeFS.existsSync(marker));
  let document: JsonObject;
  try {
    document = statusDocument(route, process.env, refreshed);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), 2);
  }
  process.stdout.write(`${JSON.stringify(document)}\n`);
}

function runSkills(cwd: string): void {
  const skills = {
    skills: [
      {
        name: "stub-skill",
        description: "A skill the cielR stub lists.",
        path: NodePath.join(cwd, ".cielr", "skills", "stub-skill", "SKILL.md"),
      },
    ],
    commands: [
      {
        name: "compact",
        description: "Compact the conversation, with optional instructions for the summary",
      },
    ],
  };
  process.stdout.write(`${JSON.stringify(skills)}\n`);
}

async function runPrint(): Promise<void> {
  for await (const _chunk of process.stdin) {
    // The prompt is read to its end and dropped, as cielR reads it before answering.
  }
  const error = process.env.CIELR_STUB_RUN_ERROR;
  if (error !== undefined && error !== "") return fail(error);
  process.stdout.write(process.env.CIELR_STUB_RUN_ANSWER ?? "Stub answer.");
}

const USAGE = `usage: cielr --version
       cielr acp --route <id>
       cielr status --json --route <id> [--refresh]
       cielr skills --json --route <id> --cwd <dir>
       cielr run --print --route <id> --model <id> [--effort <level>] [--read-only --cwd <dir>]

The stub reads:
  CIELR_STUB_WIRE          acp: the wire file to play. A file with 1 initialize replays for every
                           process; with more, each process plays the next one.
  CIELR_STUB_STATE         a folder for bindings shared across processes; default $CIELR_HOME/stub-state
  CIELR_STUB_IDLE_TIMEOUT_MS  acp: fail when the client sends nothing this long while a line is
                           due; default 0, which waits forever
  CIELR_STUB_STATUS_STATE  status: ready (default), uninitialized, signed_out or unavailable
  CIELR_STUB_STATUS_NAME   status: the document's name, to fake a foreign cielr
  CIELR_STUB_WIRE_VERSION  status: the wire version, default ${WIRE_VERSION}
  CIELR_STUB_RUN_ANSWER    run: the answer to print
  CIELR_STUB_RUN_ERROR     run: fail with this line on stderr`;

async function main(argv: ReadonlyArray<string>): Promise<void> {
  const { values, positionals } = NodeUtil.parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      version: { type: "boolean" },
      route: { type: "string" },
      json: { type: "boolean" },
      refresh: { type: "boolean" },
      cwd: { type: "string" },
      print: { type: "boolean" },
      model: { type: "string" },
      effort: { type: "string" },
      "read-only": { type: "boolean" },
    },
  });
  if (values.version === true) {
    process.stdout.write(`cielr ${STUB_VERSION}\n`);
    return;
  }
  const [command, ...rest] = positionals;
  if (command === undefined || rest.length > 0) return fail(USAGE, 2);
  const route = ROUTES.find((candidate) => candidate === values.route);
  if (route === undefined) return fail(`--route must be one of ${ROUTES.join(", ")}\n${USAGE}`, 2);
  switch (command) {
    case "acp":
      return runAcp();
    case "status":
      if (values.json !== true) return fail(USAGE, 2);
      return runStatus(route, values.refresh === true);
    case "skills":
      if (values.json !== true || values.cwd === undefined) return fail(USAGE, 2);
      return runSkills(values.cwd);
    case "run":
      if (values.print !== true || values.model === undefined) return fail(USAGE, 2);
      if (values["read-only"] === true && values.cwd === undefined) return fail(USAGE, 2);
      return runPrint();
    default:
      return fail(USAGE, 2);
  }
}

// Node before 24.2 has no import.meta.main; without the fallback the stub would exit silently.
if (
  isEntrypoint({
    moduleUrl: import.meta.url,
    entryPath: process.argv[1],
    runtimeMain: import.meta.main,
  })
) {
  main(process.argv.slice(2)).catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error), 2),
  );
}
