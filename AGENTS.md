# Ciel

Ciel is Ash's server and desktop app for running coding agents across machines with the user's own subscriptions. It replaces T3 Code for Ash and keeps the behavior of T3 Code's orchestrator V2. The GitHub repository is `ashx-j/Ciel`. Checkouts made before the rename still sit in folders named `project-2`, after the first codename.

The code is a copy of T3 Code `v0.1.12`: its server, cut down to what Ciel keeps, and its desktop app (`apps/desktop`, the Electron shell, and `apps/web`, the UI it shows), named and branded Ciel. Decisions live in `docs/`. Read only the file your task needs.

## Docs

- `docs/vision.md`: goals, what differs from T3 Code, what is in and out of scope. Read before proposing a feature or UI.
- `docs/stack.md`: the chosen stack and the reason for each choice. Read before adding a package, dependency, or tool.
- `docs/orchestrator.md`: the T3 Code pin and its reference checkout, how the orchestrator works, and the license duties. Read before changing orchestration, persistence, or MCP tools.
- `docs/upstream-sync.md`: what Ciel left out of T3 Code, the upstream fixes it ported, and its intended differences from upstream. Read before porting from or syncing with upstream, and when Ciel's behavior differs from upstream's.
- `docs/harnesses.md`: the 6 supported harnesses, how each adapter talks to its harness, and the build order. Read before working on a provider adapter.
- `docs/building.md`: how work lands, how each change gets tested, and how Ciel runs next to a live T3 Code. Read before starting implementation work, running a server, or calling a feature done.
- `docs/upstream-agents.md`: T3 Code's own agent instructions for this code, copied unchanged. Its conventions for Effect services, tests, and comments apply to copied code. Its sections on web, mobile, T3 Connect, and pull requests do not apply. `vp run check:changed`, `vp run scenarios:prove`, the "Replay (dev)" provider, and the development runbook it mentions do not exist here. `docs/building.md` replaces the runbook. Read before editing copied code.
- `docs/internals/`: T3 Code's internal docs, copied unchanged. The table in `docs/upstream-agents.md` says which one covers which area. Read the matching one before changing that area.
- `docs/user/`: T3 Code's user docs for the features Ciel keeps. They describe how each feature behaves. They still say `t3`, `~/.t3`, `T3CODE_`, `T3_PROJECT_ROOT`, `T3_WORKTREE_*`, `t3_` tool names, and `t3.json` where Ciel has `ciel`, `~/.ciel`, `CIEL_`, `CIEL_PROJECT_ROOT`, `CIEL_WORKTREE_*`, `ciel_`, and `ciel.json`, and they describe a UI Ciel does not have yet. Never run a `t3` command from them: it acts on Ash's live T3 Code. Read before testing a feature.
- `docs/releasing.md`: how releases are built and published, what a release holds, and where each machine reads it from. Read before changing packaging or the update feed, or cutting a release.
- `docs/windows-test.md`: the task for the session that tests Ciel on a Windows PC. Read only when running or updating that test.
- `docs/windows-release-test.md`: the task for the session that tests the Windows installer and its updates on a Windows PC. Read only when running or updating that test.
- `docs/brand.md`: the logo, its files, and how to regenerate them. Read before changing the logo or making an icon.
- `docs/open-questions.md`: undecided items with the current recommendation. Read before making a choice the other docs leave open.
- `docs/todo.md`: work Ash has decided on that is not done yet. Read before planning what to build next, and delete an item in the change that does it.

## Rules

- Orchestration behaves the same as T3 Code's orchestrator V2. A behavior difference is a bug unless `docs/upstream-sync.md` records it as intended.
- Every file copied from T3 Code stays covered by T3's MIT notice. See `docs/orchestrator.md`.
- Copied orchestrator and adapter files keep their upstream relative paths, so T3 Code's fixes port as diffs. Put new code outside them.
- Each fact lives in one doc. When a decision changes, update the doc that owns it in the same change.
- The repository is public. Keep machine names, network addresses, home folder paths, account names and private repositories out of code, docs, commit messages, pull requests and screenshots.
- An item in `docs/open-questions.md` is Ash's decision. Ask Ash, then move the answer into the doc that owns it and delete the item.
