#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off - A standalone Node script with no Effect runtime.
// A fake `cielr` for tests: it answers the commands in cielR's contract ("Commands"), and `acp`
// plays cielR's side of the wire file named by CIELR_STUB_WIRE. Run it through the `cielr-stub`
// launcher beside it. `USAGE` below lists the environment variables that steer it.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";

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

/** `"<kind:label>"` as a whole value. */
const NAMED_PLACEHOLDER = /^<([a-z]+):([^<>]+)>$/;
/** `<any>` and `<text:label>` inside a longer string. */
const STRING_TOKEN = /<any>|<text:([^<>]+)>/g;

function deepEqual(left: Json | undefined, right: Json | undefined): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (isJsonObject(left) || isJsonObject(right)) {
    return (
      isJsonObject(left) &&
      isJsonObject(right) &&
      Object.keys(left).length === Object.keys(right).length &&
      Object.keys(left).every(
        (key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]),
      )
    );
  }
  return left === right;
}

const kindOf = (key: string) => key.slice(0, key.indexOf(":"));

/**
 * Binds `key` to `value`. A key binds once, and 2 labels of one kind never share a value.
 * Returns a reason when the binding breaks either rule.
 */
function bind(bindings: Map<string, Json>, key: string, value: Json): string | undefined {
  if (bindings.has(key)) {
    return deepEqual(bindings.get(key), value)
      ? undefined
      : `${key} is bound to ${JSON.stringify(bindings.get(key))}`;
  }
  for (const [other, otherValue] of bindings) {
    if (other !== key && kindOf(other) === kindOf(key) && deepEqual(otherValue, value)) {
      return `${other} is already bound to this value, and ${key} must differ`;
    }
  }
  bindings.set(key, value);
  return undefined;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches a string holding `<any>` or `<text:label>`, anchored at both ends. */
function matchStringPattern(
  pattern: string,
  actual: string,
  bindings: Map<string, Json>,
): string | undefined {
  const groups = new Map<string, string>();
  let source = "";
  let last = 0;
  for (const token of pattern.matchAll(STRING_TOKEN)) {
    source += escapeRegExp(pattern.slice(last, token.index));
    last = token.index + token[0].length;
    const label = token[1];
    if (label === undefined) {
      source += "[\\s\\S]*";
      continue;
    }
    const key = `text:${label}`;
    const bound = bindings.get(key);
    const group = groups.get(key);
    if (typeof bound === "string") source += escapeRegExp(bound);
    else if (group !== undefined) source += `\\k<${group}>`;
    else {
      const name = `t${groups.size}`;
      groups.set(key, name);
      source += `(?<${name}>[\\s\\S]*)`;
    }
  }
  source += escapeRegExp(pattern.slice(last));
  const match = new RegExp(`^${source}$`).exec(actual);
  if (match === null) return "the string does not match the pattern";
  for (const [key, name] of groups) {
    const reason = bind(bindings, key, match.groups?.[name] ?? "");
    if (reason !== undefined) return reason;
  }
  return undefined;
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
  bindings: Map<string, Json>,
  path: string,
): Mismatch | undefined {
  const fail = (reason: string): Mismatch => ({ path, expected, actual, reason });
  if (actual === undefined) return fail("the key is missing");
  if (typeof expected === "string") {
    if (expected === "<any>") return undefined;
    const named = NAMED_PLACEHOLDER.exec(expected);
    if (named !== null) {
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
  bindings: ReadonlyMap<string, Json>,
): { readonly bindings: Map<string, Json> } | { readonly mismatch: Mismatch } {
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
  bindings: Map<string, Json>,
  anyText: (template: string) => string,
): Json {
  if (typeof template === "string") {
    if (template === "<any>") return anyText(template);
    const named = NAMED_PLACEHOLDER.exec(template);
    if (named !== null) {
      const key = `${named[1]}:${named[2]}`;
      if (!bindings.has(key)) bind(bindings, key, freshValue(named[1] ?? ""));
      return bindings.get(key) ?? null;
    }
    return template.replace(STRING_TOKEN, (_token, label: string | undefined) => {
      if (label === undefined) return anyText(template);
      const key = `text:${label}`;
      if (!bindings.has(key)) bind(bindings, key, freshValue("text"));
      const bound = bindings.get(key);
      return typeof bound === "string" ? bound : JSON.stringify(bound);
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
  withBindings<A>(change: (bindings: Map<string, Json>) => A): A;
}

export function memoryStore(): WireStore {
  let next = 0;
  const bindings = new Map<string, Json>();
  return {
    claimSegment: () => next++,
    withBindings: (change) => change(bindings),
  };
}

interface StoredState {
  readonly nextSegment: number;
  readonly bindings: JsonObject;
}

const LOCK_TIMEOUT_MS = 10_000;

/** A store in a folder. A lock folder serializes processes; each write is a rename. */
export function folderStore(dir: string): WireStore {
  NodeFS.mkdirSync(dir, { recursive: true });
  const statePath = NodePath.join(dir, "wire-state.json");
  const lockPath = NodePath.join(dir, "wire-state.lock");
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const locked = <A>(work: (state: StoredState) => [StoredState, A]): A => {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        NodeFS.mkdirSync(lockPath);
        break;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        if (Date.now() > deadline) {
          throw new Error(`the stub state lock ${lockPath} is stuck`, { cause: error });
        }
        Atomics.wait(sleeper, 0, 0, 5);
      }
    }
    try {
      const state: StoredState = NodeFS.existsSync(statePath)
        ? JSON.parse(NodeFS.readFileSync(statePath, "utf8"))
        : { nextSegment: 0, bindings: {} };
      const [nextState, result] = work(state);
      const temporary = `${statePath}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temporary, JSON.stringify(nextState));
      NodeFS.renameSync(temporary, statePath);
      return result;
    } finally {
      NodeFS.rmdirSync(lockPath);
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
 * Plays one side of a wire segment, which is one process's exchange. Own requests keep the
 * file's ids. A request from the other side may carry any id: the player maps the file's id to
 * the real one and answers with it, so the stub works when Ciel's id counter differs.
 */
export class WirePlayer {
  readonly #segment: ReadonlyArray<WireLine>;
  readonly #side: Side;
  readonly #store: WireStore;
  readonly #source: string;
  /** File id of each request from the other side, to the id it really carried. */
  readonly #requestIds = new Map<string, Json>();
  #cursor = 0;
  #cwd: string | undefined;

  constructor(segment: ReadonlyArray<WireLine>, side: Side, store: WireStore, source: string) {
    this.#segment = segment;
    this.#side = side;
    this.#store = store;
    this.#source = source;
  }

  get done(): boolean {
    return this.#cursor >= this.#segment.length;
  }

  /** The next line this side waits for, if any. */
  get waitingFor(): WireLine | undefined {
    return this.#segment[this.#cursor];
  }

  /** Every line this side sends now: its lines up to the next line of the other side. */
  takeOutbound(): ReadonlyArray<JsonObject> {
    const out: JsonObject[] = [];
    for (let line = this.#segment[this.#cursor]; line?.from === this.#side;) {
      out.push(this.#fill(line));
      this.#cursor++;
      line = this.#segment[this.#cursor];
    }
    return out;
  }

  /** Matches a message from the other side against the next line the file expects from it. */
  receive(message: Json): void {
    const line = this.#segment[this.#cursor];
    if (line === undefined) {
      throw new WireMismatch(
        `${this.#source}: unexpected line after this process's last wire line\n  got: ${JSON.stringify(message)}`,
      );
    }
    if (line.from === this.#side) {
      throw new WireMismatch(
        `${this.#source}:${line.line}: received a line while this side had to send`,
      );
    }
    const describe = (reason: string, detail = "") =>
      new WireMismatch(
        `${this.#source}:${line.line} (${line.from}) does not match: ${reason}${detail}\n` +
          `  expected: ${JSON.stringify(line.message)}\n` +
          `  got:      ${JSON.stringify(message)}`,
      );
    if (!isJsonObject(message)) throw describe("not a JSON object");
    let expected: JsonObject = line.message;
    let actual: JsonObject = message;
    if (isRequest(line.message)) {
      const fileId = JSON.stringify(line.message.id);
      const realId = message.id;
      if (typeof realId !== "number" && typeof realId !== "string") {
        throw describe("the request has no number or string id");
      }
      const mapped = this.#requestIds.get(fileId);
      if (mapped !== undefined && mapped !== realId) {
        throw describe(`file id ${fileId} was already sent as ${JSON.stringify(mapped)}`);
      }
      for (const [otherFileId, otherId] of this.#requestIds) {
        if (otherFileId !== fileId && otherId === realId) {
          throw describe(
            `id ${JSON.stringify(realId)} was already used for file id ${otherFileId}`,
          );
        }
      }
      expected = withoutId(line.message);
      actual = withoutId(message);
      this.#requestIds.set(fileId, realId);
    }
    this.#store.withBindings((bindings) => {
      const result = matchWireValue(expected, actual, bindings);
      if ("mismatch" in result) {
        const { path, reason } = result.mismatch;
        throw describe(
          reason,
          `\n  at ${path}: expected ${JSON.stringify(result.mismatch.expected)}, got ${JSON.stringify(result.mismatch.actual)}`,
        );
      }
      for (const [key, value] of result.bindings) bindings.set(key, value);
    });
    const params = message.params;
    if (isJsonObject(params) && typeof params.cwd === "string") this.#cwd = params.cwd;
    this.#cursor++;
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
        `${this.#source}:${line.line}: answers request id ${JSON.stringify(line.message.id)}, which never arrived`,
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

async function runAcp(): Promise<void> {
  const wirePath = process.env.CIELR_STUB_WIRE;
  if (wirePath === undefined || wirePath === "") return fail("acp needs CIELR_STUB_WIRE");
  const segments = splitSegments(parseWire(NodeFS.readFileSync(wirePath, "utf8")));
  const dir = stateDir();
  if (dir === undefined && segments.length > 1) {
    return fail(`${wirePath} has ${segments.length} processes; set CIELR_STUB_STATE`);
  }
  const store = dir === undefined ? memoryStore() : folderStore(dir);
  const index = store.claimSegment();
  const segment = segments[index];
  if (segment === undefined) {
    return fail(`${wirePath} has ${segments.length} processes and this is process ${index + 1}`);
  }
  const player = new WirePlayer(segment, "agent", store, NodePath.basename(wirePath));
  const send = () => {
    for (const message of player.takeOutbound())
      process.stdout.write(`${JSON.stringify(message)}\n`);
  };
  try {
    send();
    for await (const raw of NodeReadline.createInterface({ input: process.stdin })) {
      if (raw.trim() === "") continue;
      let message: Json;
      try {
        message = JSON.parse(raw);
      } catch (cause) {
        throw new WireMismatch(`received a line that is not JSON: ${raw}`, { cause });
      }
      player.receive(message);
      send();
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const waiting = player.waitingFor;
  if (waiting !== undefined) {
    fail(
      `stdin closed while waiting for wire line ${waiting.line}: ${JSON.stringify(waiting.message)}`,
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

/** Builds the status document the contract defines, in the state the environment selects. */
export function statusDocument(
  route: Route,
  env: NodeJS.ProcessEnv,
  refreshed: boolean,
): JsonObject {
  const selected = env.CIELR_STUB_STATUS_STATE ?? "ready";
  const requested = STATUS_STATES.find((state) => state === selected);
  if (requested === undefined) {
    return fail(`CIELR_STUB_STATUS_STATE must be one of ${STATUS_STATES.join(", ")}`, 2);
  }
  const state: StatusState = requested === "uninitialized" && refreshed ? "ready" : requested;
  const wireVersion = Number(env.CIELR_STUB_WIRE_VERSION ?? WIRE_VERSION);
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
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5 hour limit",
          usedPercent: 41,
          resetsAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
        },
      ],
      ...(route === "chatgpt" ? { manageUrl: "https://chatgpt.com/settings/usage" } : {}),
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
  process.stdout.write(`${JSON.stringify(statusDocument(route, process.env, refreshed))}\n`);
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
  CIELR_STUB_WIRE          acp: the wire file to play. Each acp process plays its next initialize.
  CIELR_STUB_STATE         a folder for bindings shared across processes; default $CIELR_HOME/stub-state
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

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error), 2),
  );
}
