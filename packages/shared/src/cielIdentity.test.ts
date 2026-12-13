import { describe, expect, it } from "vite-plus/test";

import { removeAgentMcpEnv, removeProjectScriptEnv, removeT3CodeEnv } from "./cielIdentity.ts";

describe("removeT3CodeEnv", () => {
  it("removes T3 Code's variables and keeps the T3_* names Ciel sets", () => {
    const env = {
      T3CODE_HOME: "/home/user/.t3",
      T3CODE_THREAD_ID: "thread-1",
      T3_BOOT_SERVICE_UNIT: "t3code.service",
      T3_SERVICE_LAUNCHER_CONTEXT: "{}",
      T3_MCP_URL: "http://127.0.0.1:4773/mcp",
      CIEL_THREAD_ID: "thread-2",
    };

    removeT3CodeEnv(env);

    expect(env).toEqual({ T3_MCP_URL: "http://127.0.0.1:4773/mcp", CIEL_THREAD_ID: "thread-2" });
  });
});

describe("removeProjectScriptEnv", () => {
  it("removes the variables an outer Ciel set for a project script and keeps Ciel's settings", () => {
    const env = {
      CIEL_PROJECT_ROOT: "/repo",
      CIEL_WORKTREE_PATH: "/worktrees/repo-1",
      CIEL_WORKTREE_BRANCH: "ciel/abcd1234",
      CIEL_HOME: "/home/user/.ciel",
      CIEL_PORT: "4773",
    };

    removeProjectScriptEnv(env);

    expect(env).toEqual({ CIEL_HOME: "/home/user/.ciel", CIEL_PORT: "4773" });
  });
});

describe("removeAgentMcpEnv", () => {
  it("removes the inherited MCP endpoint and token names and keeps the rest", () => {
    const env = {
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:3773/mcp",
      T3_ACP_MCP_AUTHORIZATION: "Bearer t3-token",
      t3_acp_mcp_node: "/usr/bin/node",
      T3_MCP_URL: "http://127.0.0.1:3773/mcp",
      T3_MCP_BEARER_TOKEN: "t3-token",
      T3_PROJECT_ROOT: "/repo",
      CIEL_THREAD_ID: "thread-2",
    };

    removeAgentMcpEnv(env);

    expect(env).toEqual({ T3_PROJECT_ROOT: "/repo", CIEL_THREAD_ID: "thread-2" });
  });
});
