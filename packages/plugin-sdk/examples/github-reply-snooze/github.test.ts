import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import github from "./github.cjs";

const pullRequest = {
  owner: "ashx-j",
  name: "Ciel",
  number: 7,
  url: "https://github.com/ashx-j/Ciel/pull/7",
};

const activity = (id: string, at: string, author: string | null, changesRequested = false) => ({
  id,
  at,
  author,
  url: `https://github.com/x/${id}`,
  text: id,
  changesRequested,
});

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("findReply", () => {
  const before = [
    activity("a", "2026-12-01T10:00:00Z", "maintainer"),
    activity("b", "2026-12-01T10:05:00Z", "maintainer"),
  ];
  const baseline = github.baselineOf(before);

  it("wakes on someone else's new activity, including one in the same second as the start", () => {
    expect(github.findReply(before, baseline, "reply", "ash")).toBeNull();
    const own = activity("c", "2026-12-01T10:06:00Z", "Ash");
    expect(github.findReply([...before, own], baseline, "reply", "ash")).toBeNull();
    const sameSecond = activity("d", "2026-12-01T10:05:00Z", "maintainer");
    const later = activity("e", "2026-12-01T10:07:00Z", "reviewer");
    expect(
      github.findReply([...before, own, later, sameSecond], baseline, "reply", "ash")?.id,
    ).toBe("d");
  });

  it("waits for a review that requests changes when asked to", () => {
    const comment = activity("c", "2026-12-01T10:06:00Z", "maintainer");
    expect(github.findReply([...before, comment], baseline, "changes-requested", "ash")).toBeNull();
    const review = activity("d", "2026-12-01T10:07:00Z", "maintainer", true);
    expect(
      github.findReply([...before, comment, review], baseline, "changes-requested", "ash")?.id,
    ).toBe("d");
  });
});

describe("linkedPullRequests", () => {
  const link = (number: number, overrides: Record<string, unknown> = {}) => ({
    host: "github.com",
    repository: "ashx-j/Ciel",
    number,
    url: `https://github.com/ashx-j/Ciel/pull/${number}`,
    source: "agent",
    snapshot: { state: "open" },
    ...overrides,
  });

  it("keeps github.com links the thread shows, and only open ones when asked", () => {
    const links = [
      link(1),
      link(1),
      link(2, { snapshot: { state: "merged" } }),
      link(3, { snapshot: null }),
      link(4, { source: "stack-dismissed" }),
      link(5, { host: "gitlab.com" }),
    ];
    expect(github.linkedPullRequests(links, false).map((pull) => pull.number)).toEqual([1, 2, 3]);
    expect(github.linkedPullRequests(links, true).map((pull) => pull.number)).toEqual([1]);
  });
});

describe("readConversation", () => {
  it("reads comments and submitted reviews, with a review thread reply's own text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer(200, {
          data: {
            viewer: { login: "ash" },
            repository: {
              pullRequest: {
                comments: {
                  nodes: [
                    {
                      id: "c1",
                      createdAt: "2026-12-01T10:00:00Z",
                      url: "https://github.com/c1",
                      bodyText: "Looks good",
                      author: { login: "maintainer" },
                    },
                  ],
                },
                reviews: {
                  nodes: [
                    {
                      id: "r1",
                      state: "COMMENTED",
                      submittedAt: "2026-12-01T10:01:00Z",
                      url: "https://github.com/r1",
                      bodyText: "",
                      author: { login: "maintainer" },
                      comments: {
                        nodes: [{ bodyText: "Rename this", url: "https://github.com/rc1" }],
                      },
                    },
                    {
                      id: "r2",
                      state: "PENDING",
                      submittedAt: null,
                      url: "https://github.com/r2",
                      bodyText: "draft",
                      author: { login: "maintainer" },
                      comments: { nodes: [] },
                    },
                  ],
                },
              },
            },
          },
        }),
      ),
    );
    const conversation = await github.readConversation("token", pullRequest);
    expect(conversation.viewer).toBe("ash");
    expect(conversation.activity.map(({ id, text, url }) => ({ id, text, url }))).toEqual([
      { id: "c1", text: "Looks good", url: "https://github.com/c1" },
      { id: "r1", text: "Rename this", url: "https://github.com/rc1" },
    ]);
  });

  it("reports when GitHub's rate limit ends, for the primary and the secondary limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer(
          403,
          { message: "rate limited" },
          { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" },
        ),
      ),
    );
    await expect(github.readConversation("token", pullRequest)).rejects.toMatchObject({
      retryAt: 1_800_000_000_000,
    });
    vi.useFakeTimers({ now: Date.parse("2026-12-01T10:00:00Z") });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer(
          403,
          { message: "You have exceeded a secondary rate limit." },
          { "x-ratelimit-remaining": "4000", "retry-after": "30" },
        ),
      ),
    );
    await expect(github.readConversation("token", pullRequest)).rejects.toMatchObject({
      retryAt: Date.parse("2026-12-01T10:00:30Z"),
    });
  });
});
