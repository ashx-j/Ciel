// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off extendsNativeError:off - a plugin's server half, plain Node.
const { execFile } = require("node:child_process");

/** @typedef {"reply" | "changes-requested"} WakeCondition */
/** @typedef {{ owner: string; name: string; number: number; url: string }} PullRequest */
/** @typedef {{ latestAt: string | null; ids: Array<string> }} Baseline */
/** @typedef {{ id: string; at: string; author: string | null; url: string; text: string; changesRequested: boolean }} Activity */
/** @typedef {{ viewer: string; activity: Array<Activity> }} Conversation */
/** @typedef {{ login: string } | null} Author */
/** @typedef {{ id: string; createdAt: string; url: string; bodyText: string; author: Author }} CommentNode */
/** @typedef {{ id: string; state: string; submittedAt: string | null; url: string; bodyText: string; author: Author; comments: { nodes: Array<{ bodyText: string; url: string }> } }} ReviewNode */
/** @typedef {{ comments: { nodes: Array<CommentNode> }; reviews: { nodes: Array<ReviewNode> } }} PullRequestNode */
/** @typedef {{ data?: { viewer: { login: string }; repository: { pullRequest: PullRequestNode | null } | null } | null; errors?: Array<{ type?: string; message: string }> }} GraphQlAnswer */

// A reply to a review comment is a review of its own, so comments and reviews cover the whole
// conversation. Reviews are ordered by when they were started, and submittedAt dates them.
const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 100) { nodes { id createdAt url bodyText author { login } } }
      reviews(last: 100) {
        nodes {
          id state submittedAt url bodyText author { login }
          comments(first: 1) { nodes { bodyText url } }
        }
      }
    }
  }
}`;

class GitHubError extends Error {
  /**
   * @param {string} message
   * @param {number | null} retryAt When GitHub's rate limit lets requests through again, in epoch
   *   milliseconds; null for every other failure.
   */
  constructor(message, retryAt = null) {
    super(message);
    this.retryAt = retryAt;
  }
}

/** @param {unknown} value @param {string} key */
const field = (value, key) =>
  typeof value === "object" && value !== null && key in value
    ? /** @type {Record<string, unknown>} */ (value)[key]
    : undefined;

/**
 * The thread's linked github.com pull requests. `openOnly` leaves out closed and merged ones, and
 * ones Ciel has not read yet.
 * @type {(links: unknown, openOnly: boolean) => Array<PullRequest>}
 */
const linkedPullRequests = (links, openOnly) => {
  /** @type {Map<string, PullRequest>} */
  const found = new Map();
  for (const link of Array.isArray(links) ? links : []) {
    const host = field(link, "host");
    const repository = field(link, "repository");
    const number = field(link, "number");
    const url = field(link, "url");
    if (typeof host !== "string" || host.toLowerCase() !== "github.com") continue;
    if (field(link, "source") === "stack-dismissed") continue;
    if (typeof repository !== "string" || typeof number !== "number" || typeof url !== "string") {
      continue;
    }
    if (openOnly && field(field(link, "snapshot"), "state") !== "open") continue;
    // Ciel keeps `repository` lowercased; the link keeps the name as GitHub writes it.
    const fromUrl = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(url)?.[1];
    const [owner, name, ...rest] = (fromUrl ?? repository).split("/");
    if (!owner || !name || rest.length > 0) continue;
    found.set(`${repository.toLowerCase()}#${number}`, { owner, name, number, url });
  }
  return [...found.values()];
};

/**
 * Reads the sign-in to use: the token from the settings, or else the GitHub CLI's.
 * @param {string} configured
 * @returns {Promise<string>}
 */
const resolveToken = (configured) =>
  configured.trim() !== ""
    ? Promise.resolve(configured.trim())
    : new Promise((resolve, reject) => {
        execFile(
          "gh",
          ["auth", "token", "--hostname", "github.com"],
          { timeout: 10_000, env: { ...process.env, GH_PROMPT_DISABLED: "1" } },
          (error, stdout) => {
            const token = String(stdout).trim();
            if (error === null && token !== "") resolve(token);
            else {
              reject(
                new GitHubError(
                  "No GitHub sign-in on this machine. Run `gh auth login`, or add a token in the plugin's settings.",
                ),
              );
            }
          },
        );
      });

// GitHub's secondary limits answer 403 or 429 with quota left; its docs say to wait a minute
// when no retry-after comes with them.
/** @param {Response} response */
const rateLimitEnd = (response) => {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (retryAfter > 0) return Date.now() + retryAfter * 1000;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return response.headers.get("x-ratelimit-remaining") === "0" && reset > 0
    ? reset * 1000
    : Date.now() + 60_000;
};

/**
 * Reads a pull request's comments and submitted reviews as the token's account sees them.
 * @type {(token: string, pullRequest: PullRequest, signal?: AbortSignal) => Promise<Conversation>}
 */
const readConversation = async (token, pullRequest, signal) => {
  const name = `${pullRequest.owner}/${pullRequest.name}#${pullRequest.number}`;
  /** @type {Response} */
  let response;
  try {
    response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        authorization: `bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "ciel-github-reply-snooze",
      },
      body: JSON.stringify({
        query: QUERY,
        variables: { owner: pullRequest.owner, name: pullRequest.name, number: pullRequest.number },
      }),
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    });
  } catch (error) {
    throw new GitHubError(
      `Could not reach GitHub: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.status === 401) throw new GitHubError("GitHub refused the sign-in.");
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after") ||
        /rate limit/i.test(await response.clone().text())))
  ) {
    throw new GitHubError("GitHub's rate limit is reached.", rateLimitEnd(response));
  }
  if (!response.ok) throw new GitHubError(`GitHub answered ${response.status} for ${name}.`);
  const answer = /** @type {GraphQlAnswer} */ (await response.json());
  const errors = answer.errors ?? [];
  if (errors.some((error) => error.type === "RATE_LIMITED")) {
    throw new GitHubError("GitHub's rate limit is reached.", rateLimitEnd(response));
  }
  const pull = answer.data?.repository?.pullRequest;
  if (!answer.data || !pull) {
    throw new GitHubError(
      errors.some((error) => error.type === "NOT_FOUND") || errors.length === 0
        ? `GitHub has no pull request ${name} this account can see.`
        : `GitHub could not read ${name}: ${errors.map((error) => error.message).join(" ")}`,
    );
  }
  /** @type {Array<Activity>} */
  const activity = pull.comments.nodes.map((comment) => ({
    id: comment.id,
    at: comment.createdAt,
    author: comment.author?.login ?? null,
    url: comment.url,
    text: comment.bodyText,
    changesRequested: false,
  }));
  for (const review of pull.reviews.nodes) {
    if (review.submittedAt === null || review.state === "PENDING") continue;
    // A reply in a review thread is a review with no text of its own.
    const comment = review.bodyText.trim() === "" ? review.comments.nodes[0] : undefined;
    activity.push({
      id: review.id,
      at: review.submittedAt,
      author: review.author?.login ?? null,
      url: comment?.url ?? review.url,
      text: comment?.bodyText ?? review.bodyText,
      changesRequested: review.state === "CHANGES_REQUESTED",
    });
  }
  return { viewer: answer.data.viewer.login, activity };
};

/**
 * What already happened when the wait started: GitHub's newest time and every id at that time, so
 * the server's clock never decides what is new.
 * @param {ReadonlyArray<Activity>} activity
 * @returns {Baseline}
 */
const baselineOf = (activity) => {
  let latest = -Infinity;
  /** @type {Baseline} */
  let baseline = { latestAt: null, ids: [] };
  for (const item of activity) {
    const at = Date.parse(item.at);
    if (at > latest) {
      latest = at;
      baseline = { latestAt: item.at, ids: [item.id] };
    } else if (at === latest) {
      baseline.ids.push(item.id);
    }
  }
  return baseline;
};

/**
 * The earliest activity after `baseline` that wakes the thread: from anyone but `viewer`, and for
 * `changes-requested` only a review that requests changes.
 * @type {(activity: ReadonlyArray<Activity>, baseline: Baseline, condition: WakeCondition, viewer: string) => Activity | null}
 */
const findReply = (activity, baseline, condition, viewer) => {
  const latest = baseline.latestAt === null ? -Infinity : Date.parse(baseline.latestAt);
  const replies = activity.filter((item) => {
    const at = Date.parse(item.at);
    const isNew = at > latest || (at === latest && !baseline.ids.includes(item.id));
    return (
      isNew &&
      item.author !== null &&
      item.author.toLowerCase() !== viewer.toLowerCase() &&
      (condition === "reply" || item.changesRequested)
    );
  });
  return replies.reduce(
    /** @param {Activity | null} earliest */
    (earliest, item) =>
      earliest === null || Date.parse(item.at) < Date.parse(earliest.at) ? item : earliest,
    null,
  );
};

module.exports = {
  GitHubError,
  baselineOf,
  findReply,
  linkedPullRequests,
  readConversation,
  resolveToken,
};
