# Upstream sync

What Ciel did to T3 Code's code after copying it at the pin in `docs/orchestrator.md`: what it left out, which upstream changes it took since, and where it behaves differently on purpose.

## Porting and syncing

- Cherry-pick an upstream fix with `-x` and take its web part too. Add it under "Fixes ported after the pin", and name any part left out in the commit message.
- Move the pin only when a sync takes all of upstream up to a commit.
- Before each sync, check every entry marked "open upstream". Drop Ciel's copy when upstream merged it or a different fix.
- Ciel's migration `118_RuntimeRecoveryIndexes` (#49016) is upstream's migration 130, and its `CREATE INDEX` statements have no `IF NOT EXISTS`. A sync that brings 130 must keep it from creating the indexes again on a database that ran 118.
- A behavior difference from upstream gets one line under "Intended differences" in the change that makes it, naming the file and the reason.

## Left out

- T3 Connect: `apps/server/src/relay/`, the Connect files in `apps/server/src/cloud/`, `infra/relay/`, and the Clerk sign-in, with guest links, mobile push, and offline webhook delivery. Copied orchestrator code still names the guest link and feedback commands, the relay auth scopes, and the Connect columns migrations create. Nothing triggers them. `apps/server/src/cloud/` still holds the service launcher and self-update code, and `/api/voice/cloud/*` is speech.
- Tailscale integration: `packages/tailscale/`, Serve and status in the desktop app, and the HTTPS setting. The desktop still skips 100.64.0.0/10 addresses when it picks the network address to show.
- `apps/mobile`, `apps/marketing`, and serving the UI to browsers. The server serves no UI, so `/` answers 503. A pairing link opened in a browser shows a notice to paste it into the desktop app, and `/connect-agent` says this build has no approval page, so an outside MCP client cannot sign in through the browser.
- The native process monitor, `native/resource-monitor`. `CIEL_RESOURCE_MONITOR_PATH` names a monitor binary to use instead.
- `native/kde-snap-shot` and `native/hyprland-snap-shot`, so snapshot capture cannot install its helper on KDE and Hyprland.
- T3 Code's harnesses outside the 6 that `docs/harnesses.md` lists from it.
- Telemetry that leaves the machine: PostHog analytics and the feedback upload to `ingest.t3.codes`, with the `t3_feedback` tool. Local metrics, tracing, OTLP export to a user's endpoint, and Codex's own `/feedback` stay.
- Source control hosts other than GitHub, GitLab, Bitbucket, and GitCafe.
- The Linear issue tracker. The tracker registry and `issueTrackers.*` RPC methods stay for GitHub and GitLab, and a data folder with Linear bindings still starts.
- What only T3's organization used: triage, `app.t3.codes` and `t3.codes` links, T3's GitHub App install link, npm publish, T3's release workflows, npm launcher and install scripts, and the prompt to star T3's repository. Checkpoint commits are authored as `Ciel <noreply@ciel.invalid>`.
- `patches/@cursor__sdk@1.5.0.patch` and `t3.json` at the pin's root.

The V1 importer in `orchestration-v2/legacy/` stays and never runs, because a Ciel data folder has no V1 data. Removing it would edit 2 orchestrator files.

The update code stays and reads Ciel's release feed (`docs/releasing.md`). `UpdateChannelConfigured` in `apps/server/src/ciel/updateChannel.ts` and in `apps/desktop/src/ciel/updateChannel.ts` turn it on. `server.getNpmRelease` keeps its name. The feed has no migration numbers, so a switch between Stable and Nightly is refused until Ciel publishes them.

## Upstream pull requests applied

Ash asked for these. Each was open upstream on 2026-12-08.

- #40363 at `9e1238d6768`, for #40350: PR review guides work for pull requests in a project's tracked repositories. Unchanged.
- #28859 at `c74d6b84a3b`, for #30329: `delegate_task` starts a child in another local project with `target.projectId`. The original patch is on the branch `upstream/28859-cross-project-delegation`. Ciel rewrote how it stops delegated work when a thread or project is deleted. Lock order is project admission, then the deletion lock, then thread locks. A deleted owner stays in the database until nothing under it runs, and maintenance purges it every 6 hours.
- #49016 at `72e248aa75b`, for #48981: partial indexes for startup recovery reads, as migration 118.
- #50144 at `adc4f8d29a4`: idle SQLite reader and checkpoint workers stop after 30 seconds. Ciel's fix makes the client wait for retired readers before it closes, so the WAL file goes away.
- #50826 at `b7587dfe748`: the Claude Agent SDK and Codex app-server protocol load on first use, not at boot.
- #50525 at `41520bc34aa`: desktop Electron bundles are minified with ASCII output. Its `BrowserSession.ts` change is left out.
- #46362 at `46dda4786d1`: replaying stored events reads one 256-event page at a time.

## Fixes ported after the pin

These upstream commits are in Ciel on top of `v0.1.12`. Nobody could test Antigravity, Pi, Muse Code or Grok Build live, so their ports rely on upstream's tests.

- Pi, Muse Code and Grok Build: `4c8e6a00221`, `2fbb071e0c0`, `a05a8518f90`, `d41f231a1f6`, `12fda73203e`, `affe0cdf9d6`, `9b85186ca9c` (Pi), `314f59d1e72` (Grok pricing, usage scan cache v18), `9d1f3629b7f` (image media types), `feecca53e4d`, `c8b4a49b2bc` (npm version checks), `34846ca8d66` and `002594adbe6` (handoff token budgets), `7b0d949173c`, `358cc548f7d` (usage scanner).
- Provider sessions: `5f435d14570` (handoff test left out), `a36b40bdb0e`, `8e77ecedef`, `528bc2d11d9`, `ed2fccbf22d` (Windows job objects, Cursor and OpenCode parts left out), `36816d26be2` (see "Intended differences").
- Antigravity and shared ACP code: 65 commits, plus 36 more up to #53188 on 2026-12-10. Those that reach further: `4f431b96d86`, `a88fe7e5e08`, `afd9ee2014a`, `d01ce6da1da`, `bdb00689773`, `9fe31507992` (cross-project delegation keeps its own target resolution), `2674f6dcaae` (agy 1.5.1 or later), `c074aca3ca7`, `75a1642c411` (only `steerPromptMeta` and its test), `cbc465cadcf`, `2325ccf6ae4`, `af6f625d28b` (mobile and Kiro parts left out). `@napi-rs/keyring` is gone.
- Idle memory and wakeups: `ca82379a01`, `bc3d093280` (layout shift fixes, startup ordering and the shared `--git-common-dir` lookup left out).
- Pull requests: `d7a0bf6323` (push hook approval parts and evals left out).
- Thread handoff: `36ca39c516`, `3f63afc1f8`, `571203911c` (mobile, evals, guest share and feedback code left out), `25caf625e5`, `102d382c00`, `ae0e6bd5db`.
- Test flakes: `4c329750ba2`, `3fa429150c7`, `531ec4b5a4b`, `17b5c1a29c6`.
- Web: `f875d2ab53` (mobile parts left out).
- Background waits: `29426f3f6a0` (relay, evals, Cursor and OpenCode adapters, and the relay's side chat query left out). The tool keeps Ciel's description, and an unmatched id stays `invalid_request`.
- Git status: `9865bccaa4`, `92b5cd9e248` (see "Intended differences").
- Server stalls: `f3e5eaed8c8`, `de4328bfb54`, `aaad3eb474f`, `3d45d1d1ea9`, `8f3d067d13d`, `b7e85befe35`.
- Performance: `ab091dfeddf`, `02fe7262e01`, `e1b810e48f8`, `93f85f48fb4`, `17a92a4adf4` (host pressure, render metrics and settings preview parts left out), `2f3d2946f5e` (mobile parts and steer skill handling left out).
- Thread groups, from `v0.1.16`: `60e30d5237`, `f2d77d5507`, `238be88a4f`, `106a59ce7d`, and the web commits `076b92f616`, `9449e1443b`, `e974ff50ba`, `0684d4f470`, `63be812bd6`, `54bf99c63c`, adapted to Ciel's sidebar. Group drag and drop includes `08573b2f7b`, `8e85b3e2ad`, `95685cb268`, `29abc8e4bd` and `2434b2bd39`. The rest is in `docs/todo.md`. The snooze check keeps Ciel's rule for queued scheduled-task runs.
- Background compaction, from `v0.1.17`: `b06748386b`, `62de746ee0`, `c9412447f0` and `add994eab1` (OpenCode parts left out), `f7188d9b74`, `1bcee2d791`, `3896b36e4f`, `59ab550ab7`, `6b1d75a1ac`, `37d6d9177e`, `f1e22739aa`, `c894ec5a49`, `1832f0b1e1`, `7d32ecfdeb`, `0cd112c376`. Upstream's Claude, Pi and idle compaction tests run on harnesses Ciel lacks (#55014), so Ciel's own tests take the same steps. The Codex adapter keeps its own record of each loaded thread's async compaction, because Ciel lacks upstream's MCP server pinning. The turn start restarts once after switching to a compacted session, because Ciel lacks upstream's cut-turn restart.
- Background compaction, from upstream `main` after `v0.1.17`: `97358d5485`, `684f367df3` (Polish catalog left out), `16af1964cb`.
- Web parts that came with the desktop app: `147028a2659`, `4f431b96d86`, `96423cb5e26`, `9c67c7da9b7`, `c89933c0f53`, `d5d5c17ecb1`, `f9ed85a8971`.

## Not ported

- `82a879acd97` (#47244), which prefers a PATH `agy` over the managed runtime, and the fixes that need it or other missing code: #48754, #48039, #51147, #51757, #48745, #48546, #53053.
- #47463 and #47724, for per-thread MCP servers (`5f6bbfe579b`), which Ciel lacks. #48076, #51499 and the ACP session import fixes, for the ACP registry.
- `aa8113c37b1` (#38587), Auto for Muse Code.
- `926a41f7f00` (#49438) and `645ab08c532` (#50037), which keep an idle session open while background work runs. They would remove the 4-hour bound on an unreleased dev server, so they wait for Ash's decision.
- `2576936451f` (#46363), which replaces the Grok adapter with Grok Build on the Cursor SDK. It rewrites orchestrator files and nobody can test Grok.
- `c4d445b8c25` (#39361) and `316095659c9` (#41726), which change how provider updates and usage limits refresh.
- The Effect 4.2.0 upgrade (`42dbf4debc8`), fixes for removed harnesses and the ACP registry, and mobile parts.

## Intended differences

- Ciel has its own machine-wide names in `packages/shared/src/cielIdentity.ts`: `~/.ciel`, port 4773, `ciel`, `CIEL_`, `ciel.service`, `ciel://`. It reads only its own names, with no migration from T3's, so a Ciel install never touches a T3 Code install. The lock folder `$TMPDIR/t3code-provider-updates` is shared on purpose, because both products update the same harness binaries.
- Every entry point refuses a data folder or derived path that leads into T3 Code's data, through `packages/shared/src/t3CodeHome.ts`. Ciel drops T3 Code's environment variables at startup, and the session importer skips sessions T3 Code, Ciel or cielR started (`AgentSessionScanner.ts`). The one read of T3 Code's data is the welcome page's project scan: `apps/server/src/ciel/t3CodeProjects.ts` selects the projects from `~/.t3/userdata/statev2.sqlite` over a read-only connection and closes it. SQLite still creates or updates the `-wal` and `-shm` files beside the database, as for any reader in WAL mode.
- On Windows a task folder links entries with junctions and hard links when symlinks fail, in `apps/server/src/fileLinks.ts`. A Codex shadow home still needs symlinks, and Ash decided to keep it that way.
- The index refresh beside each Git status read follows the repository's fsmonitor setting and passes `core.hooksPath=/dev/null` and `core.splitIndex=false`, in `apps/server/src/vcs/`. Upstream's `core.fsmonitor=false` breaks Git before 2.36.
- A moved thread carries the conversation its timeline shows, including a fork's inherited history and without rolled-back runs (`ThreadHandoff.ts`), and works in its project's subfolder of the new checkout (`HandoffGit.ts`). Both are upstream bugs.
- In `apps/web/src/components/Sidebar.logic.ts`, dropping a thread on another group's expanded heading from below joins the group too. This makes the heading a drop target in both directions.
- The thread shell carries `latestRunWorkStartedAt`, so the sidebar timer keeps counting through background waits. Ash wants 1 timer per piece of work. See `ProjectionStore.ts` and `resolveWaitingStartedAt` in `apps/web/src/components/Sidebar.logic.ts`.
- On Windows the desktop app stops its server through a pipe (`awaitDesktopStop` in `apps/server/src/launcherWatch.ts`), so the server shuts down cleanly and removes `server-runtime.json`. Upstream kills it with `taskkill /T /F`.
- Ciel advertises the server over mDNS when local network access is on. Add environment and the welcome flow's machines page in the desktop app look for servers. [Remote access](user/remote-access.md#find-a-ciel-server-on-the-local-network) describes pairing.
- The SSH launcher waits for a host's server at `/.well-known/t3/environment`, because `/` answers 503.
- A preview desktop build follows prereleases, so a test build updates to the next one.
- The `schedule_task` description says this server returns no `webhookUrl`, and thread links always use the thread URL scheme, because Ciel has no T3 Connect or hosted web app.
- On Windows, adding a repository below a linked folder accepts a link target that differs from the project path only in letter case.
- When an error stops a task folder's link cleanup, the kept folder's reason is that error.
- A delegated child's background commands and monitors hold the parent's completion message until they end, marked or not. Ash chose 1 wake. A child releases work it leaves running with `ciel_background_wait` `waiting=false`, and an unreleased dev server holds the message for at most 4 hours. A child settles before its parent only when nothing it started still runs. See `packages/shared/src/orchestrationV2PendingBackgroundWork.ts` and `getSettlementCandidates`.
- A failed resource history read logs a warning only while the monitor is running or restarting.
- The Codex adapter reloads a thread for a changed background compaction setting only at a turn start with no pending background work on that thread, in `startNativeTurn` of `CodexAdapterV2.ts`. Unloading the thread kills its background commands. Upstream reloads at the next turn start.
- The Pi adapter retries the rename of its MCP extension file 10 times, 50 ms apart, because Windows refuses it while another process holds the file.
- On Windows the Claude adapter streams a running Bash command's output from Claude Code's `claude` temp folder.
- `ciel pair` prints no note about a web URL or dev client, because Ciel has no web client.
- A CLI read of a thread on a linked machine ends with a CLI hint, not the agents' MCP hint. `linkedThreadHint` in `mcp/threadAccess.ts` holds the wording.
- `ciel update` leaves a background service on the target version running when only `CIEL_INSTALL_BIN_DIR` differs, reported as `installBinDirChanged`.
- Text users and agents see names Ciel. T3's name stays in the `@t3tools/*` scope, code names and comments, names other programs match (the Codex originator `T3 Code`, the label prefix `T3 Code · `, `T3.workflow`, `T3-Mode-Limit`, client titles sent to other services, the `T3 Code (background compaction)` title on Claude's compaction copies, which T3 Code's session list hides), text about T3 itself, test fixtures, and the desktop update messages that say `t3@<version>`.
- Ciel still reads `t3-thread://` links, because its stored messages hold them (`packages/shared/src/threadLinks.ts`).
- The Pi extension registers each tool once as `mcp__ciel__<tool>`, so a Pi model loads a deferred tool with `tool_search` before calling it. Upstream's hidden alias has the same name for `ciel`.
- Ciel never deletes, changes or packs T3 Code's `refs/t3/` refs in a shared repository. Storage cleanup counts T3's checkpoint refs in a submodule as unpushed.
- Plugins, from Ash's T3 Code fork, change 9 orchestrator files: `Orchestrator.ts`, `ProjectionStore.ts`, `ThreadManagementService.ts`, `ThreadLaunchService.ts`, `ThreadForkService.ts`, `RestartContinuation.ts`, `RunExecutionService.ts`, `Adapters/ClaudeAdapterV2.ts` and `Adapters/CodexAdapterV2.ts`. A plugin slash command's reply is a finished run marked `commandReply` that the other run readers pass over.
- The client also subscribes to a running command's output for the live activity row, after the command has run 1 s, to show its newest line (`LiveToolExtras.tsx` in `apps/web/src/components/chat/`). Upstream subscribes only while a command row is expanded. It reads the `CommandOutputHub` stream, so the event store still carries no output.
- Pending background work shows as a tab under the thread's one-row composer bar, with a list of the work, its details and Stop (`BackgroundWorkTab.tsx` in `apps/web/src/components/chat/`). Ash found upstream's line at the end of the timeline too wordy and too far from the composer. The line stays when the composer is not the bar.
- When an ACP agent's process exits during a turn, the background commands that turn left running end as failed (`endReleasedTools` in `packages/provider-acp/src/server/adapter.ts`). Upstream leaves them running.
- The UI asks no host for a favicon, because each request tells that host which page the user sees. `packages/shared/src/favicon.ts` holds the check. Ash decided this on 2026-12-09.
- Ciel tells cielR which words the user typed and which forms the user answered, because cielR's Auto reviewer lets those words authorize a command. The web client marks a message with `typedByUser` and an answer with `answeredByUser` only when the user typed it there. `composerOutsideText.ts` in `apps/web/src/` keeps text from links, handoffs and suggestions out of the mark. `Orchestrator.ts` drops the mark from every message the user did not send and stores it on the others. The mark is on the message only, not on its turn item, so a prompt recalled from history or put back by a rewind or an undo is not the user's until they clear it. `packages/shared/src/messageAuthor.ts` turns a stored message into its author, and a message without the mark is not the user's. The shared ACP adapter passes both on through the flavor fields `promptMeta` and `formAnswerMeta`, which only cielR sets. A new way to send a message or answer a form needs no change unless a person typed it. The mark says what the client reported, and Ciel cannot prove it: an agent with a shell can make its own client with `ciel auth session issue` or `ciel pair` and set the mark there. cielR's reviewer refuses those commands.
- The shared ACP adapter has 4 optional fields that only cielR's flavor sets. `promptKept` records Ciel's instructions and app context as delivered exactly when the agent says it kept the prompt. With `isTurnEndUpdate`, a run the agent woke settles on the `usage_update` the field marks as the turn's end. `turnEndFailure` reads from that update why the turn failed, and the run then fails with that reason, also when the turn showed nothing before. With the runtime option `turnIdOf`, assistant text of a turn the agent starts by itself after a cancel shows. An agent with `isTurnEndUpdate` names the turn of each update, so Ciel knows its wakes for certain. It opens a run at a wake's first update, also while other background commands run and after a Stop. For other agents Ciel guesses, waits for the background work to end, and shows nothing after a Stop until the next message. A flavor without the fields behaves as upstream. See `adapter.ts` and `AcpSessionRuntime.ts` in `packages/provider-acp/src/server/`.
- With the shared ACP adapter's `forkFromTurn.rollsBack`, which only cielR's flavor sets, a rollback forks the native session from the last kept turn, closes the old session and goes on in the fork. The provider thread's `rollbackForkNativeId` tells the next turn that the session holds the kept turns. A rollback of any other ACP agent starts a fresh session and hands the kept turns over as text, as upstream does. cielR's rollback does that too when the fork fails.
- A Stop during a cielR turn leaves its background commands running, so a dev server survives it, and Ciel keeps showing them as running. cielR's flavor sets `backgroundCommandsOutliveCancel`, its session runtime names the running ones in `runningBackgroundCommandItems`, and Stop's settling in `Orchestrator.ts` skips those. The stopped run keeps taking in their updates (`RunExecutionService.ts`). A Stop between turns, which "Stop all" in the background work tab sends, ends cielR's process and all of them. The Stop on a command's row ends only that command: `stopBackgroundCommand` in `ThreadManagementService.ts` reaches the session runtime, which sends `_cielr/background_stop`. The row has it only when the session's capabilities say `supportsBackgroundCommandStop`, which only cielR negotiates. For other ACP agents a Stop marks every command as interrupted, as upstream does.
- A revoked thread token may still end an MCP session with `DELETE /mcp`, and nothing else. As with a live token, that is any session whose id the caller holds (`resolveRevoked` in `apps/server/src/mcp/McpSessionRegistry.ts`). Upstream answers 401 and keeps the session in memory until the server restarts. Ciel does not end sessions at the moment it revokes, because that would interrupt tool calls still running on them.
