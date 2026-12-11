// @effect-diagnostics nodeBuiltinImport:off globalDate:off - a plugin's server half, plain Node.
const github = require("./github.cjs");

/** @typedef {import("./github.cjs").WakeCondition} WakeCondition */
/** @typedef {import("./github.cjs").PullRequest} PullRequest */
/** @typedef {import("./github.cjs").Baseline} Baseline */
/** @typedef {import("./github.cjs").Activity} Activity */
/** @typedef {import("@ciel/plugin-sdk/shared").JsonObject} JsonObject */
/** @typedef {{ pullRequest: PullRequest; baseline: Baseline }} WatchedPullRequest */
/** @typedef {{ threadId: string; condition: WakeCondition; viewer: string; pullRequests: Array<WatchedPullRequest>; failures: number }} Watch */

// Ciel's own wake time for "until I wake it", which the sidebar shows as ∞.
const INDEFINITE = "9999-12-31T23:59:59.000Z";
const CHECK_EVERY_MS = 2 * 60_000;
const FAILURES_BEFORE_GIVING_UP = 3;
// Each of these can end a snooze, or start another one in its place.
const THREAD_EVENTS = [
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.settled",
  "thread.archived",
  "thread.deleted",
  "thread.metadata-updated",
];

/** @param {unknown} value @param {string} key */
const field = (value, key) =>
  typeof value === "object" && value !== null && key in value
    ? /** @type {Record<string, unknown>} */ (value)[key]
    : undefined;

/** @param {PullRequest} pullRequest */
const pullRequestName = (pullRequest) =>
  `${pullRequest.owner}/${pullRequest.name}#${pullRequest.number}`;

/** @param {JsonObject} thread */
const stillWaiting = (thread) =>
  thread.archivedAt == null &&
  typeof thread.snoozedUntil === "string" &&
  Date.parse(thread.snoozedUntil) >= Date.parse(INDEFINITE);

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @type {import("@ciel/plugin-sdk/server").PluginDefinition} */
module.exports = {
  async activate(api) {
    /** @type {Map<string, Watch>} */
    const watches = new Map();
    const saved = await api.storage.get("watches");
    for (const watch of Array.isArray(saved) ? /** @type {Array<Watch>} */ (saved) : []) {
      watches.set(watch.threadId, watch);
    }
    // GitHub's rate limit pauses every check, not just the one that hit it.
    let pausedUntil = 0;

    const summary = () =>
      [...watches.values()].map(({ threadId, condition }) => ({ threadId, condition }));
    // Each write waits for the one before it, so the last change is the one kept.
    let saving = Promise.resolve();
    const save = () => {
      api.rpc.publish("watches", summary());
      const list = [...watches.values()];
      saving = saving
        .then(() => api.storage.set("watches", list))
        .catch((error) => api.log.warn("could not save the watches", { reason: messageOf(error) }));
      return saving;
    };
    /** @param {Watch} watch */
    const drop = (watch) => {
      if (watches.get(watch.threadId) !== watch) return;
      watches.delete(watch.threadId);
      void save();
    };

    const token = async () => {
      const configured = (await api.settings.get()).token;
      return github.resolveToken(typeof configured === "string" ? configured : "");
    };

    /** @param {string} threadId @returns {Promise<JsonObject | null>} */
    const readThread = (threadId) =>
      api.threads.read(threadId).catch((error) => {
        if (field(error, "code") === "PluginThreadNotFoundError") return null;
        throw error;
      });

    /**
     * Ends the wait with a note in the thread, and wakes it.
     * @param {Watch} watch
     * @param {{ summary: string; detail: string; outcome: "updated" | "failed" }} note
     */
    const finish = async (watch, note) => {
      drop(watch);
      await api.threads
        .notify({ threadId: watch.threadId, ...note })
        .catch((error) => api.log.warn("could not add the note", { reason: messageOf(error) }));
      // A timed snooze that runs out shows the thread as woken and unseen, which unsnoozing does not.
      await api.threads
        .snooze(watch.threadId, new Date(Date.now() + 5_000))
        .catch(() => api.threads.unsnooze(watch.threadId))
        .catch((error) => api.log.warn("could not wake the thread", { reason: messageOf(error) }));
    };

    /** @param {PullRequest} pullRequest @param {Activity} reply @param {WakeCondition} condition */
    const replyNote = (pullRequest, reply, condition) => {
      const who = `@${reply.author}`;
      const text = reply.text.trim();
      return {
        summary:
          condition === "changes-requested" || reply.changesRequested
            ? `${who} requested changes on ${pullRequestName(pullRequest)}`
            : `${who} replied on ${pullRequestName(pullRequest)}`,
        detail: `${text === "" ? "" : `${text.slice(0, 4_000)}\n\n`}${reply.url}`,
        outcome: /** @type {const} */ ("updated"),
      };
    };

    /** @param {Watch} watch */
    const check = async (watch) => {
      const thread = await readThread(watch.threadId);
      if (watches.get(watch.threadId) !== watch) return;
      if (thread === null || !stillWaiting(thread)) return drop(watch);
      /** @type {Array<{ pullRequest: PullRequest; conversation: import("./github.cjs").Conversation; baseline: Baseline }>} */
      const read = [];
      try {
        const auth = await token();
        for (const { pullRequest, baseline } of watch.pullRequests) {
          read.push({
            pullRequest,
            baseline,
            conversation: await github.readConversation(auth, pullRequest),
          });
        }
      } catch (error) {
        if (watches.get(watch.threadId) !== watch) return;
        if (error instanceof github.GitHubError && error.retryAt !== null) {
          pausedUntil = Math.max(pausedUntil, error.retryAt);
          return;
        }
        const failures = watch.failures + 1;
        if (failures < FAILURES_BEFORE_GIVING_UP) {
          watches.set(watch.threadId, { ...watch, failures });
          return void save();
        }
        return finish(watch, {
          summary: "Stopped waiting for GitHub",
          detail: `GitHub could not be read ${failures} times in a row. The last error: ${messageOf(error)}`,
          outcome: "failed",
        });
      }
      if (watches.get(watch.threadId) !== watch) return;
      const viewer = read[0]?.conversation.viewer ?? watch.viewer;
      if (viewer.toLowerCase() !== watch.viewer.toLowerCase()) {
        return finish(watch, {
          summary: "Stopped waiting for GitHub",
          detail: `GitHub now signs in as @${viewer}, not @${watch.viewer}, so replies can't be told apart from your own.`,
          outcome: "failed",
        });
      }
      for (const { pullRequest, conversation, baseline } of read) {
        const reply = github.findReply(conversation.activity, baseline, watch.condition, viewer);
        if (reply !== null) return finish(watch, replyNote(pullRequest, reply, watch.condition));
      }
      if (watch.failures > 0) {
        watches.set(watch.threadId, { ...watch, failures: 0 });
        void save();
      }
    };

    api.rpc.register("list", summary, { access: "read" });
    // A refusal the user can fix is an answer, so the client shows it without the host's failure prefix.
    api.rpc.register(
      "snooze",
      async (input) => {
        const threadId = field(input, "threadId");
        if (typeof threadId !== "string") throw new Error("No thread was given.");
        /** @type {WakeCondition} */
        const condition =
          field(input, "condition") === "changes-requested" ? "changes-requested" : "reply";
        const thread = await api.threads.read(threadId);
        const pullRequests = github.linkedPullRequests(
          thread.pullRequests,
          condition === "changes-requested",
        );
        if (pullRequests.length === 0) {
          return {
            refused:
              condition === "changes-requested"
                ? "Link an open GitHub pull request to this thread first."
                : "Link a GitHub pull request to this thread first.",
          };
        }
        /** @type {Array<import("./github.cjs").Conversation>} */
        let conversations;
        try {
          const auth = await token();
          conversations = await Promise.all(
            pullRequests.map((pullRequest) => github.readConversation(auth, pullRequest)),
          );
        } catch (error) {
          if (error instanceof github.GitHubError) return { refused: error.message };
          throw error;
        }
        await api.threads.snooze(threadId, INDEFINITE);
        watches.set(threadId, {
          threadId,
          condition,
          viewer: conversations[0]?.viewer ?? "",
          pullRequests: pullRequests.map((pullRequest, index) => ({
            pullRequest,
            baseline: github.baselineOf(conversations[index]?.activity ?? []),
          })),
          failures: 0,
        });
        await save();
        return { pullRequests: pullRequests.map(pullRequestName) };
      },
      { access: "write" },
    );

    api.schedule.every(CHECK_EVERY_MS, async () => {
      if (Date.now() < pausedUntil) return;
      // check can drop watches, so it walks a copy.
      for (const watch of Array.from(watches.values())) {
        await check(watch).catch((error) =>
          api.log.warn("could not check a thread", {
            threadId: watch.threadId,
            reason: messageOf(error),
          }),
        );
      }
    });

    // Waking, settling, archiving or another snooze ends the wait at once instead of at the next
    // check, so the badge goes away with the snooze.
    void (async () => {
      for await (const stored of api.events.stored({ types: THREAD_EVENTS })) {
        const watch = watches.get(String(stored.event.threadId));
        if (watch === undefined) continue;
        const thread = await readThread(watch.threadId).catch(() => undefined);
        if (thread === null || (thread !== undefined && !stillWaiting(thread))) drop(watch);
      }
    })().catch((error) =>
      api.log.warn("stopped following thread changes", { reason: messageOf(error) }),
    );
  },
};
