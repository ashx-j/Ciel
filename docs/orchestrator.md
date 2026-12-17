# Orchestrator

Ciel copies T3 Code's orchestrator V2 instead of rewriting it. Copying is the only way to get the same behavior with certainty.

The copy is in the repo. `apps/server`, `packages`, `scripts`, `oxlint-plugin-t3code`, `docs/internals`, `docs/user`, `docs/operations`, and the root workspace config came from the pin byte for byte. Pages under `docs/user` and `docs/operations` now start with a notice that they describe T3 Code, and the runbooks of removed features are deleted. To see what Ciel changed in a path, diff it against the same path at the pin.

`apps/desktop` (the Electron shell) and `apps/web` (the UI it displays) came later, also byte for byte from the pin, with what they need from the pin's root: `native/libghostty-vt` (the terminal's headers), `native/browser-secret` and `native/apple-speech` (compiled by the desktop's start script), 3 files in `scripts/lib`, 4 pnpm patches (`@legendapp/list`, `app-builder-lib`, `dbus-next`, `electron-updater`), and the web and desktop parts of the root `vite.config.ts` and `knip.jsonc`. Their dependencies resolve at the pin's versions. Ciel then cut the UI of every feature under "Left out", gave the desktop Ciel's identity, and replaced T3's name and marks. `docs/vision.md` says how the UI changes from there. `native/kde-snap-shot` and `native/hyprland-snap-shot` were not copied, so snapshot capture cannot install its helper on KDE and Hyprland. GNOME's helper ships with the desktop app.

Besides the 2 snapshot helpers, 2 things at the pin's root were not copied: `patches/@cursor__sdk@1.5.0.patch` and `t3.json`. Ciel has since deleted the scripts that needed them. `third-party-licenses.config.json` and `third-party-licenses/spdx` came later with the web app, whose build reads them. With the SPDX templates on disk, the license manifest is generated offline. T3's release workflows, npm launcher and install scripts are deleted too. Ciel ports `scripts/build-desktop-artifact.ts` and `scripts/build-cli-archive.ts` from the pin, cut down to the Windows installer and the Linux server archive. `docs/releasing.md` lists what they left out.

## Reference

- Upstream: `https://github.com/pingdotgg/t3code`
- Pinned version: tag `v0.1.12`, commit `ca81b7b97a1c4b91e5ac25768d0f6629f37732fd`, released 2026-11-25. It is the first stable release with multi-repo projects.
- License: MIT, `Copyright (c) 2026 T3 Tools Inc.`
- Reference checkout: a local clone of upstream. Its `main` branch is not the pin, so read files with `git show v0.1.12:<path>` or check out the tag in a worktree. On a machine without a clone, clone upstream at the tag.

All sizes below were measured at the pin and are approximate.

## What gets copied

| Part                   | Upstream path                                                                                                     | Size                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Orchestrator           | `apps/server/src/orchestration-v2/`                                                                               | 333 non-test files, 117k lines                                          |
| Its tests              | same directory                                                                                                    | 129 test files, 208k lines, plus 416 replay fixture files in `testkit/` |
| Contracts              | `packages/contracts/src/orchestrationV2.ts`                                                                       | 4.9k lines                                                              |
| Adapter interface      | `packages/provider-core/`                                                                                         | 9.4k lines                                                              |
| Adapters               | see `docs/harnesses.md`                                                                                           |                                                                         |
| Orchestrator MCP tools | `apps/server/src/mcp/toolkits/orchestrator/tools.ts`, handlers in `apps/server/src/mcp/OrchestratorMcpService.ts` | 20 tools, including `delegate_task`, `task_status`, `task_cancel`       |
| Database schema        | `apps/server/src/persistence/Migrations/055_OrchestrationV2.ts` and `Migrations/OrchestrationV2/`                 | 12 files                                                                |
| Client runtime         | `packages/client-runtime/`                                                                                        | the desktop app's connection, thread state sync, and history paging     |

The MCP tools are part of orchestration behavior. Agents call them to delegate work, so their inputs and results must match upstream.

## Copy plan

The copy is wide. Copy most of T3's server along with the orchestrator, get the replay tests passing, then delete and replace what Ciel does not need. A passing test suite from the start catches every later mistake. The new work is what gets built around the orchestrator. The T3 features listed under "Kept from T3 Code" in `docs/vision.md` survive the deletion.

The orchestrator and adapters stay syncable with upstream. Their files keep their upstream relative paths and stay in their own packages, and new code lives outside them. Harnesses ship breaking changes often, and this lets a T3 Code fix port as a diff. The rest of the copied server code can be restructured, replaced, or deleted freely.

The desktop app talks to the server through T3's wire protocol and `packages/client-runtime`. Replace parts of the protocol only when the multi-machine design needs something it cannot express.

When porting an upstream fix, cherry-pick it with `-x` and list it under "Fixes ported after the pin". Move the pin only when a sync takes all of upstream up to a commit.

## How it works

- A command is decided into domain events with no I/O. `Orchestrator.ts` does this.
- The store commits events with a sequence number. A pure reducer, `applyToProjection` in `ProjectionStore.ts`, updates SQLite projection tables.
- `EventSink.ts` writes events, projections, the receipt, and the outbox in one transaction.
- `EffectOutbox.ts` and `EffectWorker.ts` run side effects after the commit.
- Projections are the source of truth. The server prunes the event log to about a day, so projections cannot be rebuilt from it.
- `ProviderSessionManager.ts` owns harness sessions. `RunExecutionService.ts` routes harness events into commands.
- `CommandPolicy.ts` picks how a new message is dispatched: `defer_start`, `steer_active`, `restart_active`, `queue_after_active`, or `start_immediately`.

T3's own description is in `docs/internals/01_architecture.md`, with terms in `docs/internals/00_glossary.md`. Where a doc and the code disagree, the code wins.

## Multi-repo projects

A project can cover several repositories, so one thread reads and changes all of them. T3 Code added this in PR #35925 (commit `60863edc416`). The pin includes it, so the server side comes with the copy. That PR changed 43 orchestrator files plus contracts, `client-runtime`, `workspace`, and `checkpointing`.

Upstream's user doc is `docs/user/multi-repo-projects.md`. The behavior Ciel inherits:

- A project covers every repository inside its folder. The server scans 1 level down, and 1 level further inside folders that are not repositories. The project folder does not have to be a repository.
- A folder outside the project has to be added by the user. Added folders are per machine, with a limit of 128 per project.
- `ignoreRepositories` in the project's `ciel.json` leaves a repository out on every machine.
- A worktree thread gets a folder laid out like the project, with a worktree per chosen repository, all on the thread's branch.
- Git actions and the diff sources work on 1 repository at a time. A turn's diff covers every repository it changed, grouped by repository.
- A pull request is linked to the thread under the repository it was opened in.

The UI for these came with the desktop app: the repository list in project settings, the repository picker on diffs, per-repository Git actions, and the repository choice for worktree threads.

## Upstream pull requests

Ash asked for fixes of these upstream bugs that are still open. The first 2 were open at the pin, and each had exactly 1 open pull request on 2026-11-26. #48981 came after the pin, and its pull request was open on 2026-12-08.

| Bug                                                                                   | Pull request                      | Head commit   | Size                 | In Ciel                        |
| ------------------------------------------------------------------------------------- | --------------------------------- | ------------- | -------------------- | ------------------------------ |
| #40350: PR review guides fail for pull requests in a project's tracked repositories   | #40363 by a T3 maintainer         | `9e1238d6768` | 4 files, +100 -20    | Applied unchanged.             |
| #30329: `delegate_task` cannot start a child in another local project                 | #28859 by a community contributor | `c74d6b84a3b` | 18 files, +1017 -262 | Applied with fixes. See below. |
| #48981: startup waits minutes on recovery reads of a large database from a cold cache | #49016 by a T3 maintainer         | `72e248aa75b` | 7 files, +103 -22    | Applied. See below.            |

Ash also asked for #50144 by a community contributor, open on 2026-12-08 at head `adc4f8d29a4`. Idle SQLite reader and checkpoint workers shut down after 30 seconds and start again on the next read or commit. The writer stays up and shrinks its SQLite cache when idle. The checkpoint worker wakes only after a commit, which the writer detects through `PRAGMA data_version` on a second read-only connection. Applied with 1 fix. Upstream's client could finish closing while a reader that retired just before shutdown still held the database open, so the WAL file stayed behind and an exclusive lock right after close failed. Ciel's client waits for retired readers to exit before it closes, as upstream already does for the checkpoint worker. On an idle server with an empty data folder, the main process drops from 17 to 13 threads within 45 seconds, measured in 3 paired runs. Upstream reports 21 to 28 MB less memory. Ciel's runs could not confirm it, because garbage collection moves memory by up to 160 MB within one run. The first read after 30 seconds idle waits about 16 ms for a reader to start. Drop the local copy when upstream merges it or a different change.

The #28859 patch is on the branch `upstream/28859-cross-project-delegation`. It applies to `v0.1.12` without conflicts.

#28859 lets `delegate_task` start a child in another local project with `target.projectId`. The child gets no branch, worktree or pull request from its parent. A worktree child starts like a worktree thread a user starts in that project: from its current branch, with its start-from-origin setting, and with a fetch when that setting asks for one. A shared child runs in the project's root. A link caller below full access cannot delegate to another project.

The patch also stops a thread's delegated work when the thread or its project is deleted. Its description does not say so, and Ciel's review found ways it lost children or blocked startup. Ciel's fixes:

- Each project has an admission lock. Creating, forking or importing a thread and delegating into the project wait only for a deletion of that project, and a waiting caller that goes away commits nothing. Lock order: project admission, then the deletion lock, then thread locks.
- A child whose owner or project is deleted refuses new work. At startup, recovery cancels the never-accepted runs of every thread the fence refuses, so a deletion cannot stop the server from starting.
- Deleting an owner cancels its children's queued runs. A child still running 2 seconds after the interrupt timeout is force-stopped. A user's Stop keeps upstream's behavior.
- Deleting a thread stops its own agent first, then its children, and cancels a child stop an earlier Stop left queued.
- A failed child stop is retried with new command ids, and a restart gives it 1 last attempt that force-stops what commands could not stop.
- A deleted owner stays in the database until nothing under it runs and every stop it owes a linked machine is done or given up. The maintenance pass then purges it, every 6 hours and 1 minute after start.
- A retried `delegate_task` in the same project is validated as before the patch. A retried cross-project request answers from the accepted child.

#50826 at `b7587dfe748`, open upstream on 2026-12-08, is also in Ciel. The server loads the Claude Agent SDK and the Codex app-server protocol when a Claude or Codex probe or session first needs them, not at boot. Its hunks moved to where Ciel's copies of the same functions sit, and nothing else changed.

#49016 adds its partial indexes in migration 118, `118_RuntimeRecoveryIndexes`, because Ciel's migrations end at 117. Upstream numbers it 130. Its `CREATE INDEX` statements have no `IF NOT EXISTS`, so a sync that brings upstream's 130 must keep it from creating the indexes again on a database that ran 118.

Before each upstream sync, check whether upstream merged these or a different fix. Drop the local copy when upstream has one.

## Coupling

The orchestrator is not a self-contained directory. This coupling is why the copy is wide.

- 349 of its 462 TypeScript files import Effect.
- Its non-test files import from about 40 sibling directories and files in `apps/server/src/`. The largest are `provider` (55 imports), `project` (22), `workspace` (18), `serverSettings` (18), `vcs` (16), `sourceControl` (15), `config` (12), and `persistence` (11).
- It imports `@t3tools/contracts` (240 imports), `@t3tools/provider-core` (124), and `@t3tools/shared` (124).
- The rest of T3's server imports it from the MCP toolkits, `ws.ts`, `server.ts`, and about 15 other files.

## Left out

- T3 Connect: `apps/server/src/relay/`, the Connect files in `apps/server/src/cloud/`, `infra/relay/`, and the Clerk sign-in. Three features need the relay and go with it: guest links, mobile push, and webhook delivery while the server is offline.
- Tailscale integration: `packages/tailscale/`, Tailscale Serve and Tailscale status in the desktop app, and the Tailscale HTTPS setting in the web app. The desktop still skips 100.64.0.0/10 addresses when it picks the local network address to show, so a machine whose only address is a tailnet address cannot turn on network access.
- `apps/mobile` and `apps/marketing`, and hosting the UI for browsers. Ciel ships the desktop app only, which loads the UI from its own bundle. The server serves no UI, so 2 browser pages stay gone. The desktop build puts the UI in `apps/server/dist/client` inside the app's bundle, and the server does not serve it, even when it finds that folder beside itself (`resolveServerConfig` in `apps/server/src/cli/config.ts` sets no static folder outside a dev run). So `/` answers 503, and the SSH launcher and tunnel check readiness at `/.well-known/t3/environment` instead of `/`:
  - The page a browser opens at start. Bare `ciel` opens no browser and prints the pairing details that `serve` prints. A pairing link opened in a browser, `<server>/pair#token=…`, gets a notice that says to paste the link into "Add environment" in Ciel's desktop app. A `ciel://` pairing link is a design question for later.
  - The page where a user approves an outside MCP client. The OAuth endpoints stay as upstream has them. `/connect-agent` answers with a notice that this build has no approval page, so an outside MCP client cannot sign in through the browser. Linking 2 servers does not use the page and works. The desktop app needs neither page.
- The native process monitor, `native/resource-monitor` upstream. Process snapshots and their resource figures are unavailable, and the diagnostics say so. `CIEL_RESOURCE_MONITOR_PATH` names a monitor binary to use instead. Server metrics and tracing are separate and work.
- Harnesses outside the 6 in `docs/harnesses.md`.
- Telemetry that leaves the machine: the PostHog analytics and the feedback upload, both sent to `ingest.t3.codes`. Local metrics and tracing stay, and so does OTLP export to an endpoint the user configures. The feedback feature and its `t3_feedback` MCP tool went too, because feedback uploads to the same host. The web and desktop apps drop their side: the feedback card and its setting, the analytics device id, the usage-data notice and privacy policy link, and the `CIEL_TELEMETRY_ENABLED` and `DO_NOT_TRACK` variables the desktop app passed to a server that does not read them. Codex's own `/feedback`, which the Codex CLI uploads to OpenAI, stays. The desktop app's host telemetry goes only to its local server and stays.
- Source control hosts other than GitHub, GitLab, Bitbucket, and GitCafe. That removes `source-control-azure-devops`, `source-control-forgejo`, `source-control-cursor-origin`, and `source-control-tanstack-source`. Gitea goes with Forgejo, because the Forgejo package serves both.
- The Linear issue tracker in `packages/issue-tracker-linear/`, and the Linear link parsing in `packages/client-runtime/src/issueLinks.ts`. It comes back if users ask. The code for a tracker that is not the project's git host stays with no such tracker registered. Issues come from GitHub and GitLab, the 2 kept hosts with an issue driver. Their issue code reads the tracker registry and project bindings, and the `issueTrackers.*` RPC methods stay with them. A data folder with Linear bindings or a saved Linear key still starts. The issue list skips those bindings, and nothing reads the key.
- What only T3's own organization used: the triage feature, which made an agent act as T3 Code's support engineer and file issues on T3's repository, links to the hosted app at `app.t3.codes`, T3's GitHub App install link, and the npm publish command. In the web and desktop apps that also removes the triage command and the page that offered it, the hosted app's default URL with its prompt-link landing page, Vercel config and mobile app link files, the `t3.codes` download and install links, the mobile store links, and the prompt to star T3's repository. Pairing links built for an HTTPS server open the server itself unless a build names a hosted app. Commands shown to users name `ciel`, and a server run from npm or npx gets no update command, because Ciel publishes no npm package. Startup recovery and the boot error page offer no download or bug report link. Links to T3's user docs and releases point at Ciel's repository. Checkpoint commits are authored as `Ciel <noreply@ciel.invalid>`, and stack rebases are committed under that identity.

Some names from the removed features remain in copied code, because orchestrator files use them: the guest link and feedback commands with their contracts, the relay auth scopes, and the Connect columns that migrations create. Nothing can trigger them. Text that still says "T3 Connect" to a user falls under the trademark duty below.

The update code from T3 Code stays, because the service launcher in `apps/server/src/cloud/` owns it. It reads Ciel's release feed, the GitHub releases of `ashx-j/Ciel`, instead of T3's npm package, GitHub releases and install scripts. It downloads from the same public release URLs as upstream, with Ciel's repository in place of T3's, and `docs/releasing.md` describes the feed. The lookup behind `server.getNpmRelease` keeps its name and reads the feed, which has no database migration numbers, so a switch between Stable and Nightly is refused until Ciel publishes them.

The switch `UpdateChannelConfigured` in `apps/server/src/ciel/updateChannel.ts` turns all of it on and is on. Its tests cover a build without a channel. The desktop app has its own switch, `UpdateChannelConfigured` in `apps/desktop/src/ciel/updateChannel.ts`, also on. Its updater and the SSH remote installer in `packages/ssh/src/tunnel.ts` read the same feed.

One thing stays in the code and is switched off instead:

- The V1 importer in `orchestration-v2/legacy/`. A new Ciel data folder has no V1 data, so it never runs. Removing it would edit 4 files, 2 of them in the orchestrator, and make upstream fixes harder to port.

`apps/server/src/cloud/` is mixed. It also holds the service launcher and self-update code, which stay. `/api/voice/cloud/*` is speech and has nothing to do with T3 Connect.

## Tests

The replay tests in `testkit/` record real harness transcripts and assert the orchestrator's output. They are the definition of "same behavior". They must pass after the copy and keep passing after every change.

## License duties

MIT requires T3's copyright notice and permission text to stay with every copy. `THIRD_PARTY_NOTICES.md` holds them and names the pin. Update the pin there when it moves.

T3's MIT license covers source code only. Its trademark policy requires a fork to remove the names T3 Code, T3 Connect, and T3 Tools, the T3 wordmark, logos, and icons, and to say plainly that it is unofficial. Ciel therefore copies no brand assets, and anything a user sees must carry Ciel's name before anyone outside Ash gets a build.

`CIEL_UNOFFICIAL_NOTICE` in `packages/shared/src/cielIdentity.ts` is the sentence that says so. The desktop About panel and Settings → About show it, and the Linux metainfo repeats it.

## Fixes ported after the pin

These upstream commits are in Ciel on top of `v0.1.12`. The ports made before the first public commit are part of that commit, and this section is their only list. A later port names its upstream commit in its message, and says which part it left out if it left one out. `git log --grep "cherry picked from"` lists those. Nobody could test Antigravity, Pi, Muse Code or Grok Build live, so these ports rely on upstream's tests.

Open upstream pull requests, not merged upstream on 2026-12-08. Before each upstream sync, check whether upstream merged them or a different fix, and drop the local copy when it has:

- #50525 at `41520bc34aa`: the desktop Electron bundles are minified with ASCII output and kept names, which cuts `dist-electron` from 7.8 MB to 4.1 MB and keeps every chunk in V8's 1-byte string storage. Its change to `BrowserSession.ts` is left out, since Ciel writes that message as a plain string the ASCII output escapes.
- #46362 at `46dda4786d1`: replaying stored events reads one 256-event page at a time, so memory no longer grows with the length of the replay.

Pi, Muse Code and Grok Build:

- `4c8e6a00221` (#42666), `2fbb071e0c0` (#42670), `a05a8518f90` (#42678), `d41f231a1f6` (#42662), `12fda73203e` (#43440), `affe0cdf9d6` (#44121) and `9b85186ca9c` (#47855): Pi fixes.
- `314f59d1e72` (#43676): Grok usage pricing per model call. The usage scan cache moves to v18, so Grok transcripts are parsed again once.
- `9d1f3629b7f` (#44902): images go out with the media type of their bytes. Only the Pi, Muse and `packages/shared` parts.
- `feecca53e4d` (#42687) and `c8b4a49b2bc` (#42693): npm version checks for every harness keep a killed `npm view` out of the user's npm cache, and 1 caller's cancel no longer stops a shared lookup.
- `34846ca8d66` (#43868) and its test `002594adbe6` (#43897): context handoff budgets read the token cap as tokens, not bytes.
- `7b0d949173c` (#46581) and `358cc548f7d` (#47972): the usage scanner parses a replaced transcript again, and skips a timestamp past the largest valid date instead of failing the daily summary.

Provider sessions:

- `5f435d14570` (#44020): an idle unload detaches an app thread from a shared provider session once none of its native threads are loaded, so later session updates are no longer written for it. Its handoff test is left out, since Ciel lacks the code it covers.
- `a36b40bdb0e` (#49083): a runtime that can restore its session after a restart, such as an ACP agent that supports `session/load` or `session/resume`, or Pi, is released after 2 minutes idle instead of 30.
- `8e77ecedef` (#47123): a Codex app-server's systemd scope is stopped when the app-server exits, so daemons its thread started end with it.
- `ed2fccbf22d` (#52705): on Windows each agent runs in a job object, and ending its session ends the job, so background work whose launching shell has exited, such as a dev server, ends too. Claude, Codex, Pi, Muse and ACP agents are held. The Cursor and OpenCode parts are left out.
- `528bc2d11d9` (#50554): the Codex probe no longer spawns `pgrep` on Windows, which has none. It counts Codex as not busy there, as the failed spawn did.
- `36816d26be2` (#43558): a finished subagent or delegated child settles once its own run has ended and its parent holds its result, so a pinned or long-lived parent no longer keeps its finished children and their worktrees. Ciel keeps more of these children than upstream does. See "Intended differences from upstream".

Antigravity and the shared ACP code, 65 commits. Most fix Antigravity's turns, questions, MCP tools, usage limits, skills and installs. Those that reach further:

- `4f431b96d86` (#42626): "Starting" shows only while a provider starts. It also changes the Claude adapter and `ProviderSessionManager`.
- `a88fe7e5e08` (#46108), `afd9ee2014a`, `d01ce6da1da` and `bdb00689773`: questions keep distinct ids across restarts, a reconfigured provider instance releases its cached sessions, and a turn whose native session is gone recovers.
- `9fe31507992`: only a caller with Full access can choose an agent's own mode through `delegate_task`. Ciel's cross-project delegation keeps its own target resolution.
- `9d1f3629b7f` (#44902): the Antigravity, ACP, Claude and Codex parts.
- `2674f6dcaae` (#47750): Antigravity needs agy 1.5.1 or later, and 1.5.22 is recommended. Its usage limits come from `agy usage`.
- `@napi-rs/keyring` is gone, since no ported code uses it.

Antigravity and the shared ACP code, a second batch of 36 commits up to #53188 on 2026-12-10. They fix subagent tracking, steers, restarts, approvals, forms, MCP startup, skills and usage rows. Those that reach further:

- `c074aca3ca7` (#45978), a Claude fix: the ingestor and position store keep a first answer above a steer read late. `e389f8cbcc9` (#49057) needs it to order Antigravity's mid-reply steers.
- `75a1642c411` (#46928): only its shared `steerPromptMeta` hook and generic test, which #49057 uses. Its fx parts are left out.
- `cbc465cadcf` (#51292): a rollback in the same thread opens a new session on the running agent process instead of starting a new process, so the agent's dev servers keep running.
- `2325ccf6ae4` (#39930): Antigravity reopens a session with `session/resume` instead of `session/load`.
- `af6f625d28b` (#49833): approval prompts name the file or command. Its mobile cards and Kiro parts are left out.

Not ported from that range: `82a879acd97` (#47244), a feature that prefers a PATH `agy` over the managed runtime, and the fixes that need it or other missing code: #48754, #48039, #51147, #51757, #48745, #48546 and #53053. #47463 and #47724 fix an HTTP MCP filter that came with per-thread MCP servers. #48076, #51499 and the ACP session import fixes are for the ACP registry. `aa8113c37b1` (#38587) adds Auto to Muse Code, a feature. `926a41f7f00` (#49438) and `645ab08c532` (#50037) keep an idle session open while its background work or an agent's dev server runs. They would remove the 4-hour bound on an unreleased dev server under "Intended differences from upstream", so they wait for Ash's decision.

Idle memory:

- `ca82379a01` (#50119): the server bundle is minified with ASCII output, so V8 keeps less module source in memory. The desktop artifact's inlined-package scan reads the server bundle's source maps, since minifying drops the region comments it read before.

Pull requests:

- `d7a0bf6323` (#46233): `pull_request_create` takes `head`, a branch checked out in another worktree of the thread's repository, and pushes and opens the PR from that worktree. The result names the head branch. Ciel lacks upstream's push hook approval, so the port leaves out its parts of the conflicting hunks, and it leaves out the eval cases, because Ciel has no `evals/`.

Thread handoff, which Ash asked for:

- `36ca39c516` (#44773), `3f63afc1f8` (#44774) and `571203911c` (#44775): a thread moves to a linked environment with its conversation and its git work, meaning unpushed commits, uncommitted edits and new files. An agent asks with `ciel_thread_handoff` and the user accepts in a card, or the user picks "Continue on another machine…" in the thread's menu. The receiving server takes it through `ciel_thread_import`, which only a linked environment may call. Not ported: the mobile parts, the evals, and the guest share and feedback code next to the handoff code.
- `25caf625e5` (#48498): a fork of a moved thread no longer inherits the move, so it takes messages.
- `102d382c00` (#46293): at startup, thread moves follow only turns that end from then on. They replayed every turn the server had ever ended.
- `ae0e6bd5db` (#46332): a turn that ends reads its thread's runs and messages only when a move is pending.

Test flakes:

- `4c329750ba2` (#46820) and `3fa429150c7` (#48020): each browser test file starts with empty storage, so drafts another file saved no longer show in the sidebar tests.
- `531ec4b5a4b` (#44445) and its test `17b5c1a29c6` (#43707): a stop signal right after the AppImage CLI starts no longer unmounts the AppImage under it.

Idle wakeups:

- `bc3d093280` (#49935): the terminal monitor and the trace sinks sleep until there is work, the directory watch probe uses 1 `lstat` for a plain folder, the desktop main bundle drops unused contract and client-runtime modules, preload caches the local environment flag, a focused composer stops blinking its caret after 15 s of rest, and an unmounted timeline can be freed. Its layout shift fixes, startup ordering changes and shared `--git-common-dir` lookup are left out.

Web:

- `f875d2ab53` (#39122): the snooze menu ends with "Indefinitely", which snoozes until `9999-12-31T23:59:59.000Z` and shows "∞" as its wake label. The server stores it like any wake time. Without its mobile parts.

Background waits:

- `29426f3f6a0` (#51045): a thread shows Input when its agent waits on background work only the user can end, such as a sign-in. The agent marks that wait with `ciel_background_wait` and `needsUserAction: true`. The wake stays automatic, and a delegated child's wait shows on its parent as a question only the user can answer. The ACP adapter keeps its turn open while it waits, so it refuses the mark. Ciel's `waiting=false` release clears the mark too, and the delegated child's instructions name it as well. Left out: the relay, the evals, the Cursor and OpenCode adapters, and the side chat query of the relay's awareness read, which Ciel lacks. The tool keeps Ciel's description, and an unmatched id stays `invalid_request`.

Left out on purpose: fixes for harnesses and the ACP registry Ciel removed, mobile parts, new features such as per-thread MCP servers (`5f6bbfe579b`), and the Effect 4.2.0 upgrade (`42dbf4debc8`). The web parts of 7 of these commits came later, when the desktop app arrived: `147028a2659`, `4f431b96d86`, `96423cb5e26`, `9c67c7da9b7`, `c89933c0f53`, `d5d5c17ecb1` and `f9ed85a8971`. A port of a fix now takes its web part too. A review accepted 4 behaviors upstream has too: a title job can start global agy MCP servers, parallel delegates on 1 instance share the MCP readiness folder, screenshot cache eviction by count can drop the first of 2 results for 1 input, and 1 Claude startup test checks less than its name says.

Git status:

- `9865bccaa4` (#49875) and its follow-up `92b5cd9e248` (#49958): each status read refreshes a private copy of the index and, when the refresh only updated stat data and nothing else wrote the index meanwhile, swaps it in. A stat-stale index then stops making later reads re-hash the files Git cannot trust by their stat data. Ciel runs the refresh with different Git settings, see "Intended differences from upstream".

Not ported: `2576936451f` (#46363), which replaces the Grok adapter that runs over ACP with Grok Build on the Cursor SDK, after Cursor became Grok Build. It rewrites orchestrator files and nobody can test Grok. `c4d445b8c25` (#39361) and `316095659c9` (#41726), which change how provider updates and usage limits refresh.

Server stalls:

- `f3e5eaed8c8` (#48831): only 2 `ciel_thread_list`, `ciel_thread_read` or `ciel_thread_search` calls run at once, so a burst of agents reading history leaves 2 of the 4 SQLite readers free for the app.
- `de4328bfb54` (#44341): pull request sweeps find active threads with linked pull requests through `active_shell_idx`, instead of scanning and sorting the threads table.
- `aaad3eb474f` (#45857): a turn start after a Stop reads each attempt once, so it no longer takes time that grows with the square of the thread's length.
- `3d45d1d1ea9` (#43549): turn-item reads filtered only by status find their rows through `turn_items_thread_type_idx`, instead of reading every turn item of the thread.
- `8f3d067d13d` (#46196): accepting a delegated completion reads only the rows it needs, instead of the thread's full projection.
- `b7e85befe35` (#50583): the 5 s ownership lock check reads the lock file without blocking the server, so a slow disk no longer freezes it. Upstream added no test. Ciel still has upstream's older lock check tests, and 1 of them now waits for each background check to finish.

Performance, aimed at typing lag while agents stream, the wait for a new message's first words, and desktop startup:

- `ab091dfeddf` (#47544): starting queued messages reads only the active runs, the latest executed run and the queued prompts.
- `02fe7262e01` (#47115) and `e1b810e48f8` (#48089): a command reads only the live, latest and named runs whether or not the thread was compacted, and a plain send on the same provider skips completed runs that a shown prompt already covers. #47115 is the base #48089 builds on.
- `93f85f48fb4` (#44833) and `17a92a4adf4` (#48244): typing, scrolling, streaming and thread switches re-render fewer web components. Their host pressure, render metrics and settings preview parts are left out, since Ciel removed those.
- `2f3d2946f5e` (#49791): streaming text compares prefixes faster, Claude turns read their settings files in parallel and skip skill discovery for a plain prompt, the server probes its host label in the background, the desktop app skips its recovery worker when no record is pending, and composer typing and sidebar timers re-render less. Its mobile parts and its change to steer skill handling, an upstream feature Ciel does not have, are left out.

Thread groups, which Ash asked for, from `v0.1.16`:

- `60e30d5237` (#51000), `f2d77d5507` (#52439), `238be88a4f` (#52544) and `106a59ce7d` (#51402): a thread can belong to a group, named and shared by id across projects and machines. `thread.group.set` joins and leaves one, and `ciel_thread_group` lets an agent do it. A thread an agent launches joins its parent's group, or both join a new one named after the parent, and a fork joins its source's group the same way. A thread added to a group whose open threads are all snoozed is snoozed with them. Labs → Thread groups (`threadGroupsEnabled`) turns all of it on per machine. Off hides groups from clients and agents and keeps them stored. The snooze check keeps Ciel's rule for queued scheduled-task runs, since upstream changed it in a separate commit. Not ported: the mobile parts and starting a thread in a group from the composer.
- Web, adapted to Ciel's sidebar: a heading above each group's threads in Pinned, Active, Snoozed and Settled, from `60e30d5237`, `076b92f616` (#51169), `9449e1443b` (#51376), `e974ff50ba` (#51400), `0684d4f470` (#52187), `63be812bd6` (#53459) and `54bf99c63c` (#51377). The rows under a heading are Ciel's full thread rows, not upstream's compact group rows, so the row layout fixes for those rows do not apply. The heading has no ⋯ button, so `080eef3a5f` (#53548) does not apply either: right-click opens its menu. Dragging threads into, out of and between groups is not ported yet. See `docs/todo.md`. Two upstream gaps stay as upstream has them: a linked launch retried after Thread groups was turned on can group the thread it already launched, and an agent's `ciel_thread_group` ungroup sends no `expectedGroup`, so it can undo a move the user made a moment earlier.

## Intended differences from upstream

Record each one here with the reason when it lands.

Applied:

- Upstream pull requests #40363 and #49016, under "Upstream pull requests". Ash asked for them.
- Upstream pull request #50144, under "Upstream pull requests". Ash asked for it.

- Ciel has its own machine-wide names, so a Ciel install and a T3 Code install on one machine share nothing. `packages/shared/src/cielIdentity.ts` holds them. The data folder is `~/.ciel`, the default port is 4773, the command is `ciel`, environment variables start with `CIEL_`, the service is `ciel.service`, and the URL scheme is `ciel://`. Ciel takes no setting from T3 Code's names. Two things are shared on purpose:
  - The lock folder `$TMPDIR/t3code-provider-updates`. It serializes updates of harness binaries that are global to the machine, such as the Claude Code CLI, and both products update the same binaries.
  - Ciel knows the folder name `~/.t3` and T3 Code's environment variable names, so that it can refuse them. It never opens T3 Code's data. Every command and the server refuse a data folder that is T3 Code's, whether it comes from a flag, `CIEL_HOME`, the desktop bootstrap or a symlink. T3 Code's data is `~/.t3` and everything inside it except what lies inside `projects/` and `worktrees/`, by real path. Any folder named `.t3` that directly contains `userdata` counts as a T3 Code home too, found on the checked path as given and by real path. That finds another account's home under `sudo`, where the known home is root's, and a `.t3` that is a symlink. The refusal also covers the folders, files and database files Ciel derives from the data folder or writes in it when they link into T3 Code's, such as the runtime folder `ciel uninstall` would remove, `service.env`, `scratch`, `projects`, and the plugin folders and files (`plugins`, `plugin-staging`, `plugin-data`, `plugin-agents`, `plugin-starting`, `plugins.json` and `plugins.sqlite`). It covers the working-directory argument, `CIEL_TRACE_FILE`, and the rotated trace files `ciel trace summary` reads. `ciel uninstall` checks the runtime folder again right before it removes it, and `ciel browser setup` checks the Chrome it is about to run. The service launcher checks its log file, its runtime folder and the database a pending update restores. A path whose symlinks the check cannot follow to the end is refused with its own message, because it may lead into T3 Code's data. The dev tools count such a path as live. The refusal comes before anything is created or opened. The desktop app runs the same check at startup on its data folder, the state entries it opens before its server starts, and its Electron profile, which must not lead into one of T3 Code's. The SSH launcher refuses a remote `~/.ciel` that leads into a T3 Code home. `project add` does not refuse: a project is a folder the user picks. At startup Ciel drops T3 Code's variables from its own environment, so its agents do not inherit them. The dev tools refuse T3 Code's data folder and database, and Ciel's own live ones. The session importer skips sessions that ran inside T3 Code's own folders, and in any folder it never offers a Claude Code or Codex session that T3 Code or Ciel started. A Claude session's origin is the entrypoint `t3-code` on its first record that is not copied from a forked parent. A Codex thread's origin is the originator `T3 Code` on its first rollout. Both are the values T3 Code and Ciel send, so a user who overrides Claude's entrypoint in their settings gets their sessions offered. A fork made by another program is offered with the history it inherits. If the scan's read limit ends before the deciding record, the session is offered. Pi sessions carry no such mark, so they are offered as before outside T3 Code's folders.
- On Windows, where a symlink fails without elevation or Developer Mode, Ciel links a task folder's entries with a junction for a folder and a hard link for a file. T3 Code fails there. `apps/server/src/fileLinks.ts` holds the fallback. Cleanup treats a file that is the same file as its project source as a link, unless the project's path is a symlink. A file that is no longer the same file, for example after the project's file was replaced by a rename, stays, and the task folder stays with it. On Windows the kept folder's reason is "has files that are not links to the project's current files", because such a file is the project's older version. A file that cannot be hard-linked, such as one on another drive, is left out of the task folder with a warning in the server log. A hard link also differs from a symlink for a client's file save: the save changes the project's file, where a symlink is refused as a path outside the workspace. A Codex shadow home still needs symlinks. When Windows refuses one, its error says to turn on Developer Mode or use an elevated account. Ash decided to keep it that way.
- The index refresh beside each Git status read runs with Ciel's own settings. It follows the repository's fsmonitor setting, as Ciel's status read does, where upstream passes `core.fsmonitor=false`. Git before 2.36, such as the 2.34 in Ubuntu 22.04, reads `false` as a hook named `false` and writes an fsmonitor extension, so the refreshed index grows and the swap never happens. It also passes `core.hooksPath=/dev/null`, so a `post-index-change` hook cannot stage into the copy that gets swapped in, and `core.splitIndex=false`, so it never swaps in an index that names a shared index another Git may expire. It refreshes only an index found by its absolute path, and never one that is a symbolic link. A review found each of these cases.
- A moved thread carries the conversation its timeline shows. A fork brings what it inherited from the thread it forked, and a rewound thread leaves out the runs it rolled back. Upstream sends only the thread's own messages, so a fork arrives with none of its inherited history and a rewind brings back what it discarded. `ThreadHandoff.ts` reads the conversation with the readers `ContextHandoffService.ts` uses for provider handoffs. Upstream main at `ec4afc4a9d` still has both bugs.
- A moved thread whose project is a folder inside its repository works in that folder of its new checkout. Upstream sets it to the checkout's root. `HandoffGit.ts` returns the project's path in the checkout. Upstream main at `ec4afc4a9d` still has this bug.
- The thread shell carries `latestRunWorkStartedAt`: when the work of the latest run began, where a wake run keeps the start of the work it continues. Upstream sends that time only while a run is active, as `activityRunStartedAt`, so its sidebar timer restarts from the end of the last run each time a thread waits on background work. Ash wants 1 timer per piece of work that keeps counting through waits. `ProjectionStore.ts` fills the field in both shell paths, and `resolveWaitingStartedAt` in `apps/web/src/components/Sidebar.logic.ts` reads it.
- On Windows the desktop app asks the server it started to stop by writing a line to a pipe, `desktopStopFd` in the bootstrap, and waits up to 5 seconds for it to exit before it ends the process. The server then runs the shutdown SIGTERM gives it on Linux: it stops provider sessions and removes `server-runtime.json`. Upstream ends the server on Windows at once with `taskkill /T /F`, so a running turn is cut off and the file stays behind. Linux and macOS still get SIGTERM. A server that exits on its own this way is not tree-killed afterwards, because Effect's spawner runs `taskkill /T` only while the server still runs, so a process the server started and did not stop outlives it. The background service's stop message on Windows has the same gap. `awaitDesktopStop` in `apps/server/src/launcherWatch.ts` reads the pipe.
- The SSH launcher waits for a host's server at `/.well-known/t3/environment`, where upstream asks `/`. A Ciel server serves no UI, so `/` answers 503.
- A preview desktop build follows prereleases. Upstream gives a preview build no update feed. Ciel's test builds are previews published as prereleases, so a test build updates to the next one.
- The `schedule_task` tool description says this server returns no `webhookUrl`. Upstream's text pointed at T3 Connect.
- Thread links always use the thread URL scheme. Upstream gave MCP clients other than its own app a link to its hosted web app, which Ciel does not have.
- On Windows, adding a repository below a linked folder of a task folder accepts a link whose target differs from the project path only in letter case, when both name the same folder on disk. Upstream compares them as text, so it refuses a repository whose tracked path differs from the disk's spelling in letter case.
- When an error stops the cleanup of a task folder's links, for example a file another program holds open, the kept folder's reason is that error. Upstream reports that the folder has files that exist only in it.
- A delegated child's background commands and monitors hold the parent's completion message until they end, whether or not the child marked them with `ciel_background_wait`. Upstream holds it only for marked work, so an unmarked command wakes the parent once when the child's turn ends and again when the command exits. Ash chose 1 wake. A child releases work it leaves running, such as a dev server, with `ciel_background_wait` `waiting=false`. An unreleased dev server holds the message until the harness session goes idle, at most 4 hours. The same rule decides the child's own status, `task_status`, the linked follower's wait, and both auto and manual settle, so the server never settles a child whose work its parent waits for. A failed result reaches the parent at once, and only marked work holds it. On a restart or a provider exit, held work counts as lost awaited work. A command whose exit notification opens no new turn within 2 minutes stops holding. A follow-up answers once the work of its own runs settles. Top-level threads keep upstream's rule. Only the Claude adapter reports background commands to the parent, so a Codex child never holds its parent. `packages/shared/src/orchestrationV2PendingBackgroundWork.ts` holds the rule. A child can also settle before its parent, once its run has ended and its parent holds its result, as upstream #43558 allows. Ciel allows that only while nothing the child started is still listed as running and no usage-limit resume is armed. Upstream settles such a child anyway, which ends a dev server the child released for its parent, or a native child's shell between its turns. The check is in `getSettlementCandidates`.
- A failed resource history read logs a warning only when the monitor is running or restarting. Upstream warns on every failed read. A read during the monitor's first start, which has no history yet, and a read of a monitor that gave up, which the returned health already reports, log nothing. The response reports the monitor's health after the read, so a crash during the read shows.
- The shared ACP adapter has 3 optional fields for cielR. No flavor sets them yet, cielR's flavor will. `promptKept` records Ciel's instructions and app context as delivered when the agent says it kept the prompt, whatever the stop reason and also for a failed prompt, and as not delivered when it says it did not. With `isTurnEndUpdate`, a run the agent woke settles on the `usage_update` the field marks as the turn's end, or after 2 minutes of silence with no tool call, permission request or question open. A tool call the agent released with `awaited: false` does not hold it, and a run held open fails when the agent's process exits. The runtime option `turnIdOf` is used with `cancelBehavior: "wait-for-prompt"`. After a drained cancel, and after a cancel of a turn the agent started by itself, it drops only the cancelled turn's assistant text and text with no turn id, so a turn the agent starts by itself after the cancel shows. Text of the stopped turn read before the cancel's drain can still show, as upstream. The drain when a session starts works the same way with the last turn id seen before it: text of any other turn shows before the first prompt, where upstream drops all of it. A flavor without them behaves as upstream.
- The Pi adapter retries the rename that puts the T3 MCP extension file in place up to 10 times, 50 ms apart, because Windows refuses the rename while another process has the old file open. Upstream retries 3 times without a pause, so on Windows 2 Pi launches at the same moment can fail with `EPERM`.
- On Windows the Claude adapter streams a running Bash command's output live. Claude Code's Windows build writes it below `claude` in its temp folder, where its other builds use `claude-<uid>`. Upstream looks for no file on Windows, so the output shows only when the command ends.
- `ciel pair` on a dev server that recorded no web URL prints no note asking to restart it so pairing goes through the web origin, and its hint for reaching the server from other machines leaves out the dev client. Upstream prints both. Ciel has no web client, so pairing uses the server's own URL.
- When `ciel thread show`, `send`, or the `--wait` of `start` or `send` reads a thread this server does not have, and linked environments are on, its error ends with a hint to read the thread on the machine of the linked environment that has it. Upstream's CLI prints the agents' hint, which names an MCP tool a CLI user cannot call. `cli/thread.ts` swaps that trailing sentence, and `mcp/threadAccess.ts` exports it as `linkedThreadHint` so a test catches a changed wording.
- `ciel update` leaves a background service running when it is already on the target version and differs only in the shell's `CIEL_INSTALL_BIN_DIR`. Upstream restarts it to write the new folder into the unit, which interrupts its agent turns. The service status reports that case as `installBinDirChanged`, and `ciel service install` still writes the folder into a systemd unit or launch agent. Upstream main at `115af84fd9` still restarts.
- Text that users and agents see names Ciel where upstream names T3 Code. That covers CLI output and help, server logs and errors, MCP tool descriptions and results, agent instructions and message notes, the pages the server serves, policy templates, and the messages in `packages/client-runtime`. T3's name stays in these places:
  - The `@t3tools/*` scope, code names, and comments.
  - Names another program reads or matches. The Codex originator and client name `T3 Code` stay, because the session importer skips sessions with that originator. The client title sent to Antigravity and Muse Code and the `agent_name_hint` sent to ChatGPT sign-in stay, because those services read them. The label prefix `T3 Code · ` stays, because a server matches it on the sessions that linked servers created. The workflow API name `T3.workflow` stays, because workflow scripts call it. The `T3-Mode-Limit` header stays, because clients send it, and so does the old WebSocket error text that `packages/client-runtime` matches.
  - Text about T3 itself: the refusal of T3 Code's data folder, the name of T3's GitHub App "T3 Code for GitHub", the `t3.codes` links, and the removed feedback feature, which sent reports to the T3 team.
  - Test fixtures that hold recorded or sample data.
  - The desktop app's update messages in `packages/client-runtime` and `apps/web/src/components/ServerUpdateAction.tsx`, which say `t3@<version>`. Their translations in `apps/web` are keyed by a hash of the English text, so changing one regenerates them. The CLI and server name a version `ciel <version>`.
- Ciel replaced the T3 names below with its own and starts fresh: it reads only its own names and has no code that reads or migrates T3's, so what T3 Code wrote under the old names, such as a repository's `t3.json` or `t3/` branches, is ignored.
- The MCP server name `t3-code` and the `t3_` prefix on its thread tools were replaced with `ciel` and `ciel_`, for example `ciel_thread_launch`, and Ciel reads only the new names, with no migration from T3's. Codex's direct-only server is `ciel-direct`. Orchestrator tools such as `delegate_task` have no prefix and keep their names.
- The Pi extension registers each tool once, as `mcp__ciel__<tool>`, so a Pi model must load a deferred tool with `tool_search` before it calls it. Otherwise the call fails with "Tool not found". Upstream registers each tool twice: as `mcp__t3-code__<tool>`, and as a hidden alias in Pi's own form of the server name, `mcp__t3_code__<tool>`. The alias stays active while the public tool is deferred, so a Pi model can call a deferred tool by that name before `tool_search` loads it. For `ciel` both forms are `mcp__ciel__<tool>`, and Pi keeps only the first registration of a name. Pi's extension API has no way to keep one registration callable while it is deferred: a model can call only active tools, and `tool_search` loads only tools that are not active yet.
- Thread links that Ciel writes, in MCP tool results and copied thread chips, use `ciel-thread://` where upstream writes `t3-thread://`. Unlike the other names here, Ciel still reads `t3-thread://` links, because its own stored messages hold them, and they render as thread chips and resolve as before. `packages/shared/src/threadLinks.ts` holds both schemes.
- The per-project config file `t3.json` was replaced with Ciel's `ciel.json`, and Ciel reads only `ciel.json`, with no migration from `t3.json`.
- The variables passed to project scripts and the worktree layout command were replaced with Ciel's names, and Ciel sets only the new names, with no fallback to T3's. `T3CODE_PROJECT_ROOT` and `T3_PROJECT_ROOT` became `CIEL_PROJECT_ROOT`, `T3CODE_WORKTREE_PATH` became `CIEL_WORKTREE_PATH`, and each `T3_WORKTREE_*` became `CIEL_WORKTREE_*`.
- The folders, temporary files, and data files Ciel creates outside users' repositories were renamed from `t3` and `t3code` to `ciel`, for example `ciel-html-preview-*` temp folders, the `.ciel-wsl-runtime-ready` marker, the `ciel-acp-*` cgroups, the `persist:ciel-preview-*` browser partitions in Electron's userData, and the `ciel-certificate-approvals.json` and `ciel-runtime-modes.json` data files. Ciel creates and sweeps only the new names, with no migration from T3's. The lock folder `t3code-provider-updates` in the system temp folder keeps T3's name, because T3 Code shares it on purpose to serialize updates of the same harness binaries.
- Ciel's terminals get `TERM_PROGRAM=ciel` where upstream sets `t3code`. Nothing reads the value.
- Plugins use Ciel's names, and Ciel reads only these, with no fallback to T3's: the manifest file `ciel-plugin.json`, its `engines.ciel` range, the settings format `ciel-secret`, the SDK package `@ciel/plugin-sdk`, the web host global `__cielPluginHost`, and the `ciel.` prefix Ciel reserves in a plugin's storage. The SDK leaves the `@t3tools/*` scope, which the rest of the repository keeps, because plugin authors import it and copied T3 files do not.
- These names that Ciel writes into a user's repositories replaced T3's, and Ciel reads only the new names, with no migration from T3's:
  - Worktree thread branches `ciel/<hex>`, or `ciel-<hex>` when a `ciel` branch blocks nested refs, and the default static branch prefix `ciel`.
  - Fork pull request branches `ciel-pr/<n>/<head>`, or `ciel-pr-<n>-<head>` when that name is blocked.
  - The ref `refs/ciel-internal/pre-refresh`.
  - The config file `.ciel/vcs.json`.
  - The git config keys `branch.<name>.ciel-merge-base` and `branch.<name>.ciel-merge-base-ref`.
  - Checkpoint refs under `refs/ciel-internal/orchestration-v2/checkpoints/`, review guide refs under `refs/ciel-internal/review-guide/`, and thread handoff refs under `refs/ciel-internal/handoff/`.
  - Checkpoint commit messages `ciel checkpoint ref=<ref>` and `ciel checkpoint turn start ref=<ref>`, and their trailer `Ciel-Head-Moved-At`. A thread handoff's snapshot commit message `Ciel handoff <id>`, authored as Ciel.
  - The git config key `branch.<name>.ciel-pull-request`.
  - In the Git directory, the checkpoint index files `ciel-checkpoint-index-<uuid>`, the handoff index file `ciel-handoff-index-<id>`, the folder `ciel-checkpoint-indexes/`, the object folders `objects/tmp_objdir-ciel-checkpoint-*`, and the index copies `index.ciel-refresh` and `index.ciel-<uuid>`.
  - The worktree lock reason `ciel-create-<uuid>`, the temporary Nushell setup script `.ciel-setup-*` in a worktree, and the `.ciel-replaced-*` folder that a checkpoint rollback sets beside a worktree it recreates.

  Ciel writes no other T3 name into a repository. T3 Code writes `refs/t3/` refs and `t3-` names in repositories both apps use, and Ciel never deletes, changes or packs them. Storage cleanup's check for unpushed commits in a submodule skips Ciel's checkpoint and review guide refs, where upstream skips all of `refs/t3/`. T3 Code's checkpoint refs in a submodule now count as unpushed commits, so Ciel keeps that worktree. `refs/ciel-internal/pre-refresh` still counts, as `refs/t3code/pre-refresh` does upstream.

- Plugins, from Ash's T3 Code fork, reach into 9 orchestrator files. Each change is the fork's, adapted to the pin:
  - `Orchestrator.ts` records a plugin's thread note (`thread.notification.record`) and a plugin slash command's reply (`thread.command-reply.record`) as internal commands. A reply to a new thread's first message rides on `thread.create` as `initialMessage.reply` and commits with the thread. A reply is a finished run marked `commandReply`, which handoff sources, title generation, merge-back, Stop and restart continuation pass over. When a send's planning read left older runs out, title generation reads every run to find the replies.
  - `ProjectionStore.ts` leaves reply runs out of the thread shell's latest run, the latest executed run that a delegated follow-up binds to, the latest completed run below which a plain send's planning read omits older completed runs, and their SQL twins.
  - `ThreadManagementService.ts` sends every dispatch through the plugin send hooks (`pluginSendHooks.ts`), which pass a command straight through while no hook or plugin command is registered, and its `latestRun` passes over a reply sent while a turn runs.
  - `ThreadLaunchService.ts` prepares a new thread's workspace as for a launch without a message when a plugin answered the first message.
  - `ThreadForkService.ts` refuses a reply run as a fork source.
  - `RestartContinuation.ts` does not count a reply run as the run that replaced a cut one.
  - `RunExecutionService.ts` hands each provider turn the active plugins' instructions and skill folders.
  - `Adapters/ClaudeAdapterV2.ts` appends plugin instructions to the system prompt and loads plugin skill folders as Claude plugins.
  - `Adapters/CodexAdapterV2.ts` sends plugin instructions as application context and plugin skill folders through `skills/extraRoots/set`, before it reads the thread's config.
- The UI asks no host for a favicon, because each request tells that host which page the user sees. A link in an agent's reply shows its source control icon or a globe, a preview tab without a captured icon shows a globe, and a tool row without its own icon shows the generic icon for that kind of tool. Upstream asks Google's favicon service for links and preview tabs, and a website's `/favicon.ico` or GitHub's asset host for website tool rows. A tool's own logo or favicon from the provider still shows, except a Google favicon service URL, which Claude Code hands out for an MCP server without a logo. `packages/shared/src/favicon.ts` holds the check. Ash decided this on 2026-12-09.

Every other T3 name stays, including the `@t3tools/*` package scope. Copied files import it, so renaming it would change most files and end syncability.
