/**
 * The names Ciel shares with nothing else on the machine. T3 Code runs beside Ciel on the same
 * machines, so none of these may equal T3 Code's (`~/.t3`, port 3773, `t3`, `t3code.service`).
 */

/** The default home folder in the user's home directory, and a linked worktree's dev home. */
export const CIEL_HOME_DIRECTORY = ".ciel";

export const CIEL_DEFAULT_PORT = 4773;

/** The command on PATH, and the executable inside a runtime version folder. */
export const CIEL_COMMAND = "ciel";

/** The systemd unit and slice names, the Windows task name, and per-user folders outside the home. */
export const CIEL_SERVICE_NAME = "ciel";

/**
 * Reverse-DNS id for the macOS launchd label and managed preferences domain, and the desktop app's
 * id: its bundle id, Windows AppUserModelID and Linux desktop entry.
 */
export const CIEL_BUNDLE_ID = "app.ciel";

/**
 * The desktop app's name as Electron and the OS key on it: Electron's app name, which names the
 * app's keychain and keyring entries.
 */
export const CIEL_PRODUCT_NAME = "Ciel";

/**
 * T3's trademark policy asks a fork to say plainly that it is unofficial. The desktop About panel,
 * the Linux metainfo and Settings → About show this sentence. It stays in English in every language.
 */
export const CIEL_UNOFFICIAL_NOTICE =
  "Ciel is an unofficial fork of T3 Code and is not affiliated with T3 Tools Inc.";

export const CIEL_URL_SCHEME = "ciel";

/**
 * The private GitHub repository whose releases are Ciel's update feed. Every download from it goes
 * through GitHub's API with the machine's release token.
 */
export const CIEL_RELEASE_REPOSITORY = { owner: "ashx-j", repo: "Ciel" } as const;

/**
 * The secret store entry that holds the machine's read-only token for the release feed, at
 * `<data folder>/userdata/secrets/release-feed-token.bin`. `ciel release-token set` writes it.
 */
export const CIEL_RELEASE_TOKEN_SECRET = "release-feed-token";

/**
 * The identity on the commits Ciel makes itself: author and committer of checkpoints, and committer
 * of stack rebases, which keep each commit's author.
 */
export const CIEL_GIT_IDENTITY = { name: "Ciel", email: "noreply@ciel.invalid" } as const;

/**
 * T3 Code's home folder name, the one name here that belongs to T3 Code. Ciel runs beside it and
 * is developed from its agent shells, so Ciel skips T3 Code's agent sessions and its dev
 * database scripts refuse T3 Code's live data. Ciel compares paths against this folder and may
 * list its own project folders under it, but never opens T3 Code's data.
 */
export const T3_CODE_HOME_DIRECTORY = ".t3";

const T3_CODE_SERVICE_ENV_NAMES = new Set(["T3_BOOT_SERVICE_UNIT", "T3_SERVICE_LAUNCHER_CONTEXT"]);

/**
 * T3 Code's environment variables, which a Ciel started from a T3 Code agent shell inherits.
 * T3 Code finds dev servers by `T3CODE_THREAD_ID`, and a tool that honors `T3CODE_HOME` works on
 * T3 Code's data, so no process Ciel starts may carry them. Ciel's own `T3_*` names stay.
 */
export function isT3CodeEnvName(name: string): boolean {
  const normalized = name.toUpperCase();
  return normalized.startsWith("T3CODE_") || T3_CODE_SERVICE_ENV_NAMES.has(normalized);
}

/** Deletes T3 Code's variables from `env`. The CLI entry runs it on its own environment first. */
export function removeT3CodeEnv(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (isT3CodeEnvName(name)) delete env[name];
  }
}

/**
 * Deletes the variables Ciel sets for a project's scripts and worktree layout command. A Ciel
 * started from one of those scripts would otherwise hand the outer thread's folders to its own.
 */
export function removeProjectScriptEnv(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    const normalized = name.toUpperCase();
    if (normalized === "CIEL_PROJECT_ROOT" || normalized.startsWith("CIEL_WORKTREE_")) {
      delete env[name];
    }
  }
}
/**
 * The names under which Ciel hands its MCP endpoint and token to an agent. T3 Code uses the same
 * names, so a server started from a T3 Code agent shell deletes them before it starts any agent.
 * The CLI entry keeps them: `acp-mcp-call` and `acp-mcp-bridge` read them.
 */
function isAgentMcpEnvName(name: string): boolean {
  const normalized = name.toUpperCase();
  return (
    normalized.startsWith("T3_ACP_MCP_") ||
    normalized === "T3_MCP_URL" ||
    normalized === "T3_MCP_BEARER_TOKEN"
  );
}

/** Deletes inherited agent MCP variables from `env`. The server commands run it first. */
export function removeAgentMcpEnv(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (isAgentMcpEnvName(name)) delete env[name];
  }
}

export const CIEL_DEV_URL_SCHEME = "ciel-dev";
