# To do

Work Ash has decided on that is not done yet. Delete an item in the change that does it.

## Finish the thread groups port

The server, agent tools, Labs setting, sidebar headings and group menus came from upstream `v0.1.16`. `docs/upstream-sync.md` lists the commits. Still missing from upstream's feature:

- New thread in group: the heading's menu opens a draft that joins the group when sent (`60e30d5237`, with `67ca94f82d`, `6080771663` and `7970cede13` for its drafts).
- Drag and drop: dropping a thread on a heading or between a group's rows adds it, dragging it out removes it, and dragging a heading moves the group (`60e30d5237`, with `08573b2f7b`, `8e85b3e2ad`, `95685cb268`, `29abc8e4bd` and `2434b2bd39`). Today a drag acts on the thread alone, and the group gathers its rows again after the drop.
- Stable order: a group keeps its place in Active while its threads run, and new threads join below the others (`fa678e8788`). Today a group lists at the place of its highest thread.

## Pick the domain of Ciel's bundle id before the first macOS install

`CIEL_BUNDLE_ID` in `packages/shared/src/cielIdentity.ts` is `app.ciel`. launchd and the macOS policy domain use it. It is the reverse of `ciel.app`, a domain Ciel does not own, so another product's names could match.

macOS uses the id as the name of the background service and of the settings domain. After the first install, a change means migrating both on every Mac that has Ciel. Ciel has no domain yet. Pick one Ash controls before the first macOS install.

## Turn the plugin agent tools on and off without a client

Settings → Plugins turns the `ciel_plugins_*` agent tools (`agentTools` in `plugins.json`) on and off. A server without a client, such as a headless one, has no way to do it yet.

## Install the server with one short command

The machines page of the welcome flow shows a command that installs the server on a Linux machine the app cannot reach over SSH. `linuxServerInstallCommand` in `apps/web/src/onboarding/serverInstallCommand.ts` builds it. Ciel has no install script, so the command is the steps of `docs/releasing.md` joined with `&&`, followed by `ciel up --lan` and a loop that retries `ciel pair` for about a minute while the service starts. It is long, it covers 64-bit Linux only, and nobody has run it from start to end.

Ash wants one short command there. Once Ciel has an install script, or another short way to install, show it on the welcome page and in `docs/releasing.md`.
