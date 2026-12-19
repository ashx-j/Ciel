# Vision

## What it is

A server that runs on each machine and a desktop app that connects to those servers. Together they let one person run coding agents on any of their machines, using their own harness subscriptions.

Ash is building it to have a tool worth putting their name on. T3 Code is the starting point for the idea, and Ash still likes its core. Ciel keeps that core and replaces the UI, the server around the orchestrator, and the overall experience.

## Kept from T3 Code

- Orchestrator V2, unchanged in behavior, including the harness adapters. Ash considers it the best orchestration system they have used.
- The model of working across your own machines with your own subscriptions.
- Worktrees, PR linking, scheduled tasks, the preview browser, terminals, and checkpoints. Ash uses and likes all of them.
- Multi-repo projects, where one project covers several repositories. See `docs/orchestrator.md`.
- Plugins, Ash's own addition from their T3 Code fork: a plugin folder adds server code, agent tools, hooks on sends and runs, slash commands, thread notes, providers and source control hosts without changing Ciel. The server part is in `apps/server/src/plugins/`; `docs/internals/plugins.md` explains it.
- The 1Password secrets provider in `packages/secret-provider-onepassword/`. A credential field in the settings can hold a reference such as `op://vault/item/field` in place of the credential, and the server reads the value with the 1Password CLI when it needs it.

## Different from T3 Code

These are the reasons the project exists, in priority order.

1. UI and interaction design. Own layout, visual identity, keyboard model, and thread view.
2. Multi-machine workflow. Machines, projects, and threads organized Ash's way.
3. Ownership. Ash controls what ships and when.

Performance is a requirement, not a selling point. The system must feel fast and light. It may use more resources than T3 Code only when there is a stated reason.

The quality bar for the whole project is cutting edge, smart, and flexible. Complex problems get the simplest solution that works.

## Scope

Now:

- The server, on Windows and Linux.
- The desktop app on Windows. A setting turns its local server on or off, so the app works both as a full local install and as a client to other machines. When a Ciel server already runs on the app's data folder, such as the background service or `ciel serve`, the app uses that server instead of starting its own. Agents then keep running after the app closes.

Later:

- The desktop app on Linux and macOS.
- A mobile app.

Not planned:

- A web app. Ash may revisit this much later.
- A hosted relay or user accounts. Machines connect over SSH and direct websocket.

## Design phase

The UI starts as T3 Code's desktop app, copied into `apps/desktop` and `apps/web` and branded Ciel, with the UI of left-out features removed. Ash changes it one item at a time from there. Make a UI change only when Ash asks for it, and keep T3's layout, look and behavior everywhere else. The multi-machine workflow has no design yet.

Requirements Ash has already set for the UI and the multi-machine workflow:

- The notification sound plays only when a thread needs Ash: it has a question or an approval waiting, or its work is finished. T3 Code plays it every time a subagent's turn ends, including turns that end while the subagent still has a background command running. Ciel stays silent for those.
- Threads under a thread group heading in the sidebar use the full Ciel thread row, with the group's guide line beside them. T3 Code shows them as smaller rows.
- A thread group heading has no ⋯ button. Right-click opens its menu, so the heading keeps its full width.
- `ciel environment link` keeps upstream's rule. It refuses a plain http address unless the address is loopback or a Tailscale address, because the pairing code and the link's token travel to it. `peerOrigin` in `apps/server/src/peer/PeerLinks.ts` holds the rule. Machines with neither link through an SSH port forward.
- Add environment finds Ciel servers on the same network, for machines without an SSH server, such as most Windows PCs. "Find servers on this network" lists each server that answers over mDNS and serves its descriptor at `/.well-known/t3/environment`. Finding a server grants nothing: the user picks it, gets a pairing code on that machine with `ciel pair`, and types the code. Ash chose the existing pairing code over a new approval step, so discovery adds no new way into a server. It covers app to server connections only, not links between servers, and it is not part of onboarding.
- The client's choice between a machine's saved routes stays as upstream has it. `connectOverRoutes` in `packages/client-runtime/src/connection/driver.ts` checks all routes at once and waits up to 2.5 s for a route that does not answer before it tries one that answered late. Ash decided not to change it.

## Open source and paid features

The code in this repository is open source under the MIT license. Ash plans paid features on a backend that stays closed source and lives outside this repository. None of it is planned work yet. The example so far is integrated disposable cloud VMs. Other ideas would be tools developers use daily.

## Visibility

The repository has been public since 2026-12-13 and is a work in progress. Its history before the first public commit stays in a private archive.
