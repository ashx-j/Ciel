# Harnesses

Ciel supports 7 harnesses. T3 Code has an adapter for the first 6, and their paths are relative to the T3 Code checkout at the pin in `docs/orchestrator.md`. cielR is Ciel's own, and its path is in this repo. Line counts exclude tests and are approximate.

| Harness     | Adapter                                                                                                                                                                               | How it talks to the harness                | Size                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------- |
| Claude Code | `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`, `apps/server/src/provider/ClaudeProvider.ts`, `apps/server/src/provider/Drivers/ClaudeDriver.ts`                      | `@anthropic-ai/claude-agent-sdk`           | 17k lines                                   |
| Codex       | `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`, `apps/server/src/provider/CodexProvider.ts`, `packages/effect-codex-app-server/`                                       | JSON-RPC to `codex app-server`             | 11k lines, plus a 61k line protocol package |
| Antigravity | `apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts`, `apps/server/src/provider/acp/AntigravityAcpSupport.ts`, `apps/server/src/provider/Drivers/AntigravityDriver.ts` | ACP through `agy acp`                      | 1.6k lines on top of the shared ACP code    |
| Grok Build  | `packages/provider-grok/`                                                                                                                                                             | ACP through `grok agent stdio`             | 4.1k lines on top of the shared ACP code    |
| Pi          | `packages/provider-pi/`                                                                                                                                                               | spawns `pi --mode rpc` and exchanges JSONL | 7.9k lines                                  |
| Muse Code   | `packages/provider-muse/`                                                                                                                                                             | `@muse-code/sdk`                           | 4.7k lines                                  |
| cielR       | `packages/provider-cielr/`                                                                                                                                                            | ACP through `cielr acp --route <route>`    | 1.8k lines on top of the shared ACP code    |

Antigravity, Grok Build, and cielR need the shared ACP code: `packages/provider-acp/` (18k lines) and `packages/effect-acp/`.

cielR is a Rust harness that runs threads on a Claude or ChatGPT subscription. `reference/contract.md` in its repository is the interface. Each route is its own provider in Ciel, `cielrClaude` and `cielrChatgpt`. cielR and Ciel must speak the same wire version, `CIELR_WIRE_VERSION` in `packages/provider-cielr/src/wire.ts`. The provider's status and every session start check it, and a cielR with another version starts no session and says what to update. A session reads the version from cielR's answer to `initialize`, and asks `cielr status` only when that names none.

## Removed harnesses

Ciel removed T3 Code's Cursor, OpenCode, Kiro, and FX adapters, and the ACP registry driver that runs any agent from the ACP registry. Three things went with the registry driver:

- The "Replay (dev)" provider, which gave UI work a provider that costs nothing. Bringing it back needs a generic ACP driver.
- The registry's own replay fixtures. The ones that cover shared ACP code now run on a kept harness: elicitation on Grok Build, and `message_steering` and the model-write failures on Antigravity. Their transcripts were converted from the registry's format. They test the shared ACP code, and they are not recordings of the real harness.
- The `stop_background_work_after_failed_turn` and `stop_background_work_after_release` scenarios. Upstream ran them only on the registry driver. See "Unverified" for what they showed when converted to Grok Build.

Cursor and Kiro remain as code editors in the "open in editor" feature.

## Adapter interface

`packages/provider-core/src/server/ProviderAdapter.ts` defines it.

- `ProviderAdapterV2` has `getCapabilities`, `planSelectionTransition`, and `openSession`.
- `openSession` returns a `ProviderAdapterV2SessionRuntime`. It must implement `ensureThread`, `resumeThread`, `startTurn`, `steerTurn`, `interruptTurn`, `respondToRuntimeRequest`, `readThreadSnapshot`, `rollbackThread`, `forkThread`, and an `events` stream.
- Optional methods include `compactThread`, `stopTask`, `stopSubagent`, `injectHistory`, `awaitBackgroundTasks`, and `unloadThread`.
- T3 registers adapters in `apps/server/src/provider/builtInDrivers.ts`.

The method lists were read at commit `dd2678d6e8`, 2,630 commits before the pin. Check them against the pin before relying on them.

## Unverified

- Muse Code's transport. The adapter calls `spawnMspConnection`, and nobody has traced what that spawns.
- `packages/provider-pi` imports `@earendil-works/pi-coding-agent`, which no `package.json` in T3 Code declared at commit `dd2678d6e8`. How it resolves is unknown.
- Whether all 6 T3 Code adapters are enabled in a default T3 Code build. The list above comes from `builtInDrivers.ts` and the exported drivers.

- Whether Grok Build stops a background shell after a failed turn. A replay built by hand, not recorded from Grok, starts a background shell (a tool call whose `rawOutput` is `BackgroundTaskStarted` with a `task_id`) and then fails the prompt. Stop never clears the shell, so the thread keeps waiting on it and the provider session is never released. From reading the code, the shared ACP adapter has no `stopTask`, and its `interruptTurn` does nothing when no turn is active. Upstream has no test for this on Grok. Check it with a real Grok session.

- Whether Ciel's Grok Build adapter still works with the current `grok` CLI. Upstream replaced it in #46363 with Grok Build on the Cursor SDK, after Cursor became Grok Build. Upstream did not say the CLI stopped working over ACP. `docs/upstream-sync.md` lists that commit as not ported.

## Build order

1. Claude Code and Codex. They are the 2 largest adapters and share no code with the others.
2. Antigravity and Grok Build. They share the ACP adapter.
3. Pi and Muse Code.
4. cielR. It uses the ACP adapter, with 1 driver per route.
