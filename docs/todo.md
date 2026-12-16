# To do

Work Ash has decided on that is not done yet. Delete an item in the change that does it.

## Finish the thread groups port

The server, agent tools, Labs setting, sidebar headings and group menus came from upstream `v0.1.16`. `docs/orchestrator.md` lists the commits. Still missing from upstream's feature:

- New thread in group: the heading's menu opens a draft that joins the group when sent (`60e30d5237`, with `67ca94f82d`, `6080771663` and `7970cede13` for its drafts).
- Drag and drop: dropping a thread on a heading or between a group's rows adds it, dragging it out removes it, and dragging a heading moves the group (`60e30d5237`, with `08573b2f7b`, `8e85b3e2ad`, `95685cb268`, `29abc8e4bd` and `2434b2bd39`). Today a drag acts on the thread alone, and the group gathers its rows again after the drop.
- Stable order: a group keeps its place in Active while its threads run, and new threads join below the others (`fa678e8788`). Today a group lists at the place of its highest thread.

## Pick the domain of Ciel's bundle id before the first macOS install

`CIEL_BUNDLE_ID` in `packages/shared/src/cielIdentity.ts` is `app.ciel`. launchd and the macOS policy domain use it. It is the reverse of `ciel.app`, a domain Ciel does not own, so another product's names could match.

macOS uses the id as the name of the background service and of the settings domain. After the first install, a change means migrating both on every Mac that has Ciel. Ciel has no domain yet. Pick one Ash controls before the first macOS install.

## Turn the plugin agent tools on and off without a client

Settings → Plugins turns the `ciel_plugins_*` agent tools (`agentTools` in `plugins.json`) on and off. A server without a client, such as a headless one, has no way to do it yet.

## Find Ciel servers on the local network for machines without SSH

Adding a machine over SSH needs an SSH server on that machine. Most Windows PCs have none, so there the user installs the server by hand and pastes a pairing link into Add environment.

Ash wants a button in Add environment that lists the Ciel servers on the same network, so that case needs no pasted link. A server would announce itself over mDNS while Local network access is on, and the app would confirm each answer through the public descriptor at `/.well-known/t3/environment`. Finding a server grants nothing, so the user still proves ownership once per machine. How they prove it is not decided yet. It covers app to server connections only, not links between servers, and it is not part of onboarding.

## Install the server with one short command

The machines page of the welcome flow shows a command that installs the server on a Linux machine the app cannot reach over SSH. `linuxServerInstallCommand` in `apps/web/src/onboarding/serverInstallCommand.ts` builds it. Ciel has no install script, so the command is the steps of `docs/releasing.md` joined with `&&`, followed by `ciel up --lan` and a loop that runs `ciel pair` once the service is ready, for up to about a minute. It is long, it covers 64-bit Linux only, and nobody has run it from start to end.

Ash wants one short command there. Once Ciel has an install script, or another short way to install, show it on the welcome page and in `docs/releasing.md`.
