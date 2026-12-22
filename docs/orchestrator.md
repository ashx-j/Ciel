# Orchestrator

Ciel copies T3 Code's orchestrator V2 instead of rewriting it, because copying is the only way to get the same behavior with certainty. Most of the repository came from the pin byte for byte: `apps/server`, `apps/desktop`, `apps/web`, `packages`, `scripts`, `oxlint-plugin-t3code`, `docs/internals`, `docs/user`, `docs/operations`, and the root workspace config. To see what Ciel changed in a path, diff it against the same path at the pin.

## Reference

- Upstream: `https://github.com/pingdotgg/t3code`
- Pinned version: tag `v0.1.12`, commit `ca81b7b97a1c4b91e5ac25768d0f6629f37732fd`, released 2026-11-25.
- License: MIT, `Copyright (c) 2026 T3 Tools Inc.`
- Reference checkout: a local clone of upstream. Its `main` branch is not the pin, so read files with `git show v0.1.12:<path>` or check out the tag in a worktree. On a machine without a clone, clone upstream at the tag.

## How it works

- A command is decided into domain events with no I/O. `Orchestrator.ts` does this.
- The store commits events with a sequence number. A pure reducer, `applyToProjection` in `ProjectionStore.ts`, updates SQLite projection tables.
- `EventSink.ts` writes events, projections, the receipt, and the outbox in one transaction.
- `EffectOutbox.ts` and `EffectWorker.ts` run side effects after the commit.
- Projections are the source of truth. The server prunes the event log to about a day, so projections cannot be rebuilt from it.
- `ProviderSessionManager.ts` owns harness sessions. `RunExecutionService.ts` routes harness events into commands.
- `CommandPolicy.ts` picks how a new message is dispatched: `defer_start`, `steer_active`, `restart_active`, `queue_after_active`, or `start_immediately`.
- The MCP tools in `apps/server/src/mcp/toolkits/orchestrator/tools.ts`, such as `delegate_task`, are part of orchestration behavior. Agents call them to delegate work, so their inputs and results match upstream.

T3's own description is in `docs/internals/01_architecture.md`, with terms in `docs/internals/00_glossary.md`. Where a doc and the code disagree, the code wins. A project can cover several repositories. `docs/user/multi-repo-projects.md` describes that behavior.

The desktop app talks to the server through T3's wire protocol and `packages/client-runtime`. Replace parts of the protocol only when the multi-machine design needs something it cannot express.

## Tests

The replay tests in `apps/server/src/orchestration-v2/testkit/` record real harness transcripts and assert the orchestrator's output. They are the definition of "same behavior", and they keep passing after every change.

## Changing copied code

The orchestrator and adapters stay syncable with upstream, because harnesses ship breaking changes often and a T3 Code fix should port as a diff. The rest of the copied server code can be restructured, replaced, or deleted freely.

Read `docs/upstream-sync.md` before porting an upstream fix, syncing with upstream, or making Ciel behave differently from upstream. It lists what Ciel left out, what it ported after the pin, and every intended difference.

## License duties

MIT requires T3's copyright notice and permission text to stay with every copy. `THIRD_PARTY_NOTICES.md` holds them and names the pin. Update the pin there when it moves.

T3's MIT license covers source code only. Its trademark policy requires a fork to remove the names T3 Code, T3 Connect, and T3 Tools, the T3 wordmark, logos, and icons, and to say plainly that it is unofficial. Ciel copies no brand assets, and anything a user sees carries Ciel's name. The one exception, Ash's choice, is T3 Code's app icon beside the T3 Code import on the welcome page (`T3CodeIcon` in `apps/web/src/components/Icons.tsx`).

`CIEL_UNOFFICIAL_NOTICE` in `packages/shared/src/cielIdentity.ts` is the sentence that says Ciel is unofficial. The desktop About panel and Settings → About show it, and the Linux metainfo repeats it.
