import type { PluginApi } from "@ciel/plugin-sdk/server";
import type { JsonObject, JsonValue } from "@ciel/plugin-sdk/shared";
import { afterEach, expect, it, vi } from "vite-plus/test";

import plugin from "./server.cjs";

const INDEFINITE = "9999-12-31T23:59:59.000Z";

type RpcHandler = (input: JsonValue | undefined, context: { signal: AbortSignal }) => unknown;

const conversation = (comments: ReadonlyArray<JsonObject>) =>
  new Response(
    JSON.stringify({
      data: {
        viewer: { login: "ash" },
        repository: { pullRequest: { comments: { nodes: comments }, reviews: { nodes: [] } } },
      },
    }),
  );

// The parts of the API the plugin uses, kept in memory.
const fakeApi = () => {
  const thread: Record<string, JsonValue> = {
    id: "thread-1",
    archivedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    settledAt: null,
    settledOverride: null,
    pullRequests: [
      {
        host: "github.com",
        repository: "ashx-j/ciel",
        number: 7,
        url: "https://github.com/ashx-j/Ciel/pull/7",
        source: "agent",
        snapshot: { state: "open" },
      },
    ],
  };
  const stored = new Map<string, JsonValue>();
  const rpc = new Map<string, RpcHandler>();
  const notes: Array<string> = [];
  let sweep = async () => {};
  let failSnooze = false;
  let snoozes = 0;
  const snooze = async (_threadId: string, until: Date | string) => {
    if (failSnooze) throw new Error("snooze failed");
    thread.snoozedUntil = typeof until === "string" ? until : until.toISOString();
    snoozes += 1;
    thread.snoozedAt = `2026-12-01T10:00:0${snoozes}.000Z`;
  };
  const api = {
    log: { debug() {}, info() {}, warn() {}, error() {} },
    settings: { get: async () => ({ token: "token" }) },
    storage: {
      get: async (key: string) => stored.get(key),
      set: async (key: string, value: JsonValue) => void stored.set(key, value),
    },
    rpc: {
      register: (method: string, handler: RpcHandler) => void rpc.set(method, handler),
      publish() {},
    },
    schedule: {
      every: (_ms: number, handler: () => Promise<void>) => {
        sweep = handler;
        return () => {};
      },
    },
    events: { stored: async function* () {} },
    threads: {
      read: async () => structuredClone(thread),
      notify: async (input: { summary: string }) => void notes.push(input.summary),
      snooze,
      unsnooze: async () => {
        if (failSnooze) throw new Error("unsnooze failed");
        thread.snoozedUntil = null;
      },
      unsettle: async () => {},
    },
  };
  return {
    api: api as unknown as PluginApi,
    thread,
    notes,
    sweep: () => sweep(),
    snoozeThread: () =>
      rpc.get("snooze")?.(
        { threadId: "thread-1", condition: "reply" },
        {
          signal: new AbortController().signal,
        },
      ),
    setFailSnooze: (value: boolean) => {
      failSnooze = value;
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("retries a failed wake without adding the note again", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-01T10:00:00Z") });
  const fake = fakeApi();
  await plugin.activate(fake.api);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => conversation([])),
  );
  await fake.snoozeThread();
  expect(fake.thread.snoozedUntil).toBe(INDEFINITE);

  const reply = {
    id: "c1",
    createdAt: "2026-12-01T10:01:00Z",
    url: "https://github.com/c1",
    bodyText: "Please rebase.",
    author: { login: "maintainer" },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => conversation([reply])),
  );
  fake.setFailSnooze(true);
  await fake.sweep();
  expect(fake.notes).toEqual(["@maintainer replied on ashx-j/Ciel#7"]);
  expect(fake.thread.snoozedUntil).toBe(INDEFINITE);

  fake.setFailSnooze(false);
  await fake.sweep();
  expect(fake.notes).toHaveLength(1);
  expect(Date.parse(String(fake.thread.snoozedUntil))).toBeLessThan(Date.parse(INDEFINITE));
});
