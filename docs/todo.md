# To do

Work Ash has decided on that is not done yet. Delete an item in the change that does it.

## Finish the thread groups port

The server, agent tools, Labs setting, sidebar headings and group menus came from upstream `v0.1.16`. `docs/orchestrator.md` lists the commits. Still missing from upstream's feature:

- New thread in group: the heading's menu opens a draft that joins the group when sent (`60e30d5237`, with `67ca94f82d`, `6080771663` and `7970cede13` for its drafts).
- Drag and drop: dropping a thread on a heading or between a group's rows adds it, dragging it out removes it, and dragging a heading moves the group (`60e30d5237`, with `08573b2f7b`, `8e85b3e2ad`, `95685cb268`, `29abc8e4bd` and `2434b2bd39`). Today a drag acts on the thread alone, and the group gathers its rows again after the drop.
- Stable order: a group keeps its place in Active while its threads run, and new threads join below the others (`fa678e8788`). Today a group lists at the place of its highest thread.

## Serve the model list from Ciel's own release feed

`apps/server/src/provider/ModelManifest.ts` fetches `model-manifest.json` from T3 Code's GitHub repository about once an hour. It adds new models without a server release. The request tells GitHub the machine's address and nothing else. A copy of the file ships in the server as the fallback.

Ash keeps the fetch until Ciel has its own release feed. When the feed exists, serve the file from there and stop asking T3 Code's repository.

## Pick the domain of Ciel's bundle id before the first macOS install

`CIEL_BUNDLE_ID` in `packages/shared/src/cielIdentity.ts` is `app.ciel`. launchd and the macOS policy domain use it. It is the reverse of `ciel.app`, a domain Ciel does not own, so another product's names could match.

macOS uses the id as the name of the background service and of the settings domain. After the first install, a change means migrating both on every Mac that has Ciel. Ciel has no domain yet. Pick one Ash controls before the first macOS install.

## Turn the plugin agent tools on and off without a client

Settings → Plugins turns the `ciel_plugins_*` agent tools (`agentTools` in `plugins.json`) on and off. A server without a client, such as a headless one, has no way to do it yet.

## Plugin commands in the desktop menu, tray and global shortcuts

The fork let a plugin command appear in the macOS menu bar and a tray menu, and run from a global shortcut (`desktop` on a command, `apps/desktop/src/ipc/methods/pluginCommands.ts`, `apps/web/src/plugins/desktopPluginCommands.ts`). Ash moved it to its own pull request after the client port. In-app keybindings and the command palette already run plugin commands. The SDK does not offer `desktop` until then.

## Narrow the Windows test skips

An earlier change made the unit tests pass on Windows without Developer Mode by skipping whole tests that need a symlink or a POSIX fixture. A review found that some of those tests also check things that work on Windows, so Windows runs lose that coverage. Linux runs every test it ran before.

Do it in a session on the PC, since only a Windows run can prove each change. For each test below, skip only the symlink or POSIX part, or use a Windows fixture, and keep the other checks:

- `ThreadLaunchService.test.ts`, `TaskFolders.test.ts` and the worktree handoff `handlers.test.ts`: the Full access checks for linked callers, retries and agents asking for a thread with less access, and revoking an approval while a request waits.
- `threadSnapshotBody.test.ts`: the flat values and the chunk size limit.
- `TaskFolders.test.ts`: the repository checks in partial removal, adding and restoring, through the hard link fallback.
- `storageCleanup.test.ts`: the clean nested worktree and dirty sibling case, disabled cleanup, and the unreadable cleanup record. Inject the removal failure for the locked metadata case. Its git shell fixture also splits a path with spaces.
- `ReviewService.test.ts`, `AntigravityChildWork.test.ts`, `AntigravityTurnOutcome.test.ts` and `provider-acp` `clientPolicy.test.ts` (a junction works there without Developer Mode).
- `WorkspaceFolders.test.ts`, `AgentSessionScanner.test.ts` and `worktreeContainer.test.ts`: the cases where the symlink is 1 input of several.
- `CodexInstallation.test.ts`, `up.test.ts`, `ServerEnvironment.test.ts`, `update.test.ts`, `serviceLauncherClient.test.ts`, `ClaudeSkills.test.ts` and `nodeSqliteClient.test.ts`.
- `GitVcsDriverCore.test.ts`: 2 git shell fixtures split a path with spaces, and the negative SSH case can pass when git cannot start the fixture.
- `install.test.ts`: with Developer Mode on, the POSIX fixture gets drive paths it cannot parse.
