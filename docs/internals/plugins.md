# Plugins

A plugin is a directory with a `ciel-plugin.json` manifest
([schema](../../packages/contracts/src/plugins.ts)), an optional CommonJS server entry, and an
optional ESM web bundle, typed with [`@ciel/plugin-sdk`](../../packages/plugin-sdk). The server
side is [`PluginHost`](../../apps/server/src/plugins/PluginHost.ts).

## Trust and failure

Plugins are code the user installed on purpose. Server entries run in the server process with no
sandbox; manifest `permissions` are shown, not enforced. Do not shape the API around a future
sandbox. The host isolates failure instead: a plugin that throws or hangs while loading or
activating is marked failed, one that throws in a handler fails that call, a handler that never
answers fails at a deadline (30 seconds for methods and HTTP routes, 5 minutes for agent tools, 60
seconds for a run handler), hung cleanups are abandoned after a deadline, and none of them stops
the server. Node exits on a rejection nobody handles, so every promise the API hands a plugin goes
through `forPlugin` in `facade.ts`, and only a plugin that awaits it sees the failure. Plugin code
can still fail where nothing T3 runs is waiting, so from the first server plugin load the host
watches for unhandled rejections and uncaught exceptions (`pluginFailureGuard.ts`). The host runs
module load, `activate`, cleanups and every plugin callback in an `AsyncLocalStorage` scope naming
the plugin; `call` and `fork` in `facade.ts` leave it, so T3's work for an API call is not the
plugin's. The guard ties a failure to a plugin by that scope, by a plugin API error, or by a stack
frame in the plugin's folder. It reads only the frame lines: the message line can name a plugin's
file in a failure of T3's own.

A plugin's unhandled rejection is recorded as its `serverFailure` and kept from the other
listeners, which the guard wraps, so T3's own rejections still reach them and still stop the server.
An uncaught exception is different: Node calls resuming after one unsafe, so the guard only listens
on `uncaughtExceptionMonitor`, which adds no listener, and records the crash in `plugins.json`
synchronously before Node exits. The next start lists that plugin as failed with its switch off.
The host also leaves an empty file per plugin in `<stateDir>/plugin-starting` while its code loads
and activates; one still there at the next start means the server ended in a way the guard can't
see, such as `process.exit`, and that plugin is turned off the same way. A file, not a key in
`plugins.json`, so a start costs no rewrite of that file. A plugin stuck in synchronous code
freezes the server, which has no worker boundary by design; `--no-plugins` starts the server with
every plugin listed but none of their code run, so the user can turn the plugin off. Clients get a
plugin's first failure at once and its latest at most every 5 seconds, and a failure of a stopped
activation is dropped so it never lands on the plugin's next start.

Agent tools, send hooks, runtime request hooks, slash commands, agent instructions and text
generators an activation registers are added only once `activate` succeeded (`whenStarted` in `PluginApi.ts`), and a server plugin's web files are served
only from then. Routes answer only from then too (`isServing`), and the web routes go away when
loading or activating fails. Turning a plugin off interrupts a source control or provider driver it
registered that is still starting, which closes what that start opened. Enable, disable, reload and install run in the host's scope, so a client that
disconnects mid-change never leaves a plugin half torn down.

## The plugin API is plain JavaScript

The server bundle inlines `effect`, so plugins never share the host's Effect runtime or `Schema`
instances. They get Promises, `AsyncIterable` streams and `AbortSignal` cancellation, never Effect,
except for provider drivers (below).

## Server entries are CommonJS

The packaged server is a Node single executable, which cannot `import()` a file from disk. A
`require` made with `module.createRequire(process.execPath)` loads files in both the executable and
plain Node, so the host uses that one path, and the manifest accepts only `.cjs` entries. Reload
drops the plugin's entries from `require.cache`; Node keeps the old module instances in memory until
the server restarts.

## State lives beside T3's

`<stateDir>/plugins.json` holds one record per plugin (enabled flag, install source, crash) and
the dev paths. Settings go in `<stateDir>/plugin-data/<id>/settings.json`, storage in
`<stateDir>/plugins.sqlite`, opened on first use. Not in `settings.json`, whose writer re-encodes its decoded struct and drops unknown keys. Not a
migration in `statev2.sqlite`, whose numbered list refuses to start when a fork migration id
collides with an upstream one. Settings stay out of `plugins/<id>/` so replacing a plugin's files
cannot lose them and a dev plugin's settings never look like an installed plugin.

## Ids and manifests

Ids are lowercase because installs name directories after them on case-insensitive filesystems, and have no
underscores so the `plg_<id>_` prefix on plugin MCP tool names belongs to one plugin. Entry paths are
checked lexically; code that reads or serves them must still resolve symlinks. `contributes` rejects
unknown keys, so a plugin written for a newer T3 fails with a reason instead of losing one silently.
Settings are validated by Effect's JSON Schema 2020-12 importer; a schema it cannot import rejects
saves with the importer's reason. Saves are validated over the defaults, so a default its own field
rejects refuses every save; `ciel_plugins_check` reports both before anyone saves. Plugins read top-level `default`s for fields nobody saved, while
clients get only what is saved, so a form can tell a default from a choice. A save first drops
stored keys a schema with `additionalProperties: false` no longer lists: the form cannot remove a
key it does not show, and validating it would refuse every save.

A `ciel-secret` field holds a typed value, which the secret store keeps, or a `SecretReference`,
such as a 1Password item, which `settings.json` keeps because it is not itself a secret. The
server resolves a reference through `SecretResolver` whenever the plugin reads its settings, so an
unreadable reference fails the plugin's read rather than passing for an unset secret.
`SecretResolver` keeps each answer, failures included. A save asks the provider again for every
reference its patch sets, before it takes any lock, so saving the same reference retries one that
failed. A save that leaves a reference alone, by omitting the field or sending the redaction
marker, does not need it to be readable: the schema's checks skip that field's value, and the
plugin's `settings.changes()` skips that save, so the plugin never gets the marker as its secret.
Its next `settings.get()` fails until the reference reads again. The Settings
refresh forgets every reference plugin settings read, so the plugin's next read asks again; until
then a rotated secret keeps its old value. Clients see a typed value or a reference as the
redaction marker. A client sends a reference as the field's value in `plugins.settings.update`,
which then also needs `providers:manage`, as a reference in server settings does. The
`ciel_plugins_settings` tool refuses references, so an agent cannot hand a stored secret to a
plugin. A schema that still says `format: "t3-secret"` is refused at install and flagged by the
check, because the field would otherwise be saved as plain text.

## Clients

The server keeps what a client needs: `plugins.subscribeStates`, the `plugins.*` methods, and the
HTTP route that serves a plugin's web files. That route authenticates
like every other raw HTTP route of the server (`authenticateRawRouteWithScope` in `http.ts`), so
a bearer token, a cookie or a DPoP proof all work, and the plugin's handler never sees those headers.
Clients without the settings write scope get the plugin list without server folder paths.
`ciel_plugins_check` by plugin id follows the same rule and returns only a linked plugin's folder.
The methods that can run plugin code (`setEnabled`, `reload`, `install`, `installFiles`, `rescan`
and `update`) need `orchestration:operate` on top of `settings:write`, as saving a project script
does.

The web app runs web halves only from its own machine (`localEnvironmentIdAtom`), never from a
remote environment: `web.js` runs in the app's page with its storage and the desktop bridge. One
follower (`apps/web/src/plugins/pluginHost.ts`) opens the plugin list once the app is idle and
imports the loader only when a plugin with a web half is active, so the app with no web plugins
loads none of it. The loader fetches `web.js` and assets through `executeConnectedEnvironmentRawGet`,
which renews a direct DPoP token as the HTTP API does, and aborts both when the plugin unloads.
It imports `web.js` and serves assets from object URLs, so the packaged desktop app's content
security policy (`ElectronProtocol.ts`) allows `blob:` for scripts and fonts.

In the desktop app, plugin commands that ask for a menu item, a tray item or a global shortcut cross
to the main process (`apps/desktop/src/ipc/methods/pluginCommands.ts`) as one list that replaces
the previous one, and only the main window's page may send it. Since web halves run only from the
app's own machine, a remote environment's plugin never adds a tray item or a shortcut. The main
process outlives the page, so a new page holds its list back until its first round of plugin loads
ends (`desktopPluginCommands.ts`), then sends it even when it is empty; a page with no web plugins
sends an empty list once (`pluginHost.ts`). A reload keeps the tray icon and shortcuts in between,
and an unloaded plugin never leaves stale items. Clicks and shortcuts come back through the
existing menu-action channel as the `plugin.<pluginId>.<commandId>` command, and one that arrives
before its plugin has registered waits up to 30 seconds in the dispatcher. A shortcut is refused
when it is taken, held by SnapShot, invalid, has no modifier and would take a typing key, or the
session is Wayland. Off macOS a shortcut with Command or Super counts as invalid, because Chromium
registers it without that modifier and crashes on the key's first press. The page shows each
refusal once, remembered in localStorage across reloads and launches. On Windows and Linux, Ciel quits when its last window closes
(`DesktopLifecycle.ts`), so the tray icon and shortcuts end with it.

Chat rows, the composer and code blocks read plugins from one React context (`PluginUiProvider`),
not an atom each: with nothing replaced or added, its value is a constant and `PluginReplaceable`
calls no `pieces`. Each contribution kind has its own version atom, so a banner or `@` item change
does not wake the readers of other kinds. Where plugins claim the same name, as for slash commands,
code fences and replaceable parts, the plugin whose id sorts first wins whatever order they loaded
in, as on the server. `api.settings.changes` follows `plugins.settings.subscribe`, which sends the
client view, secrets redacted: the current settings first, then each save. The server subscribes
to saves before it reads the current settings, so no save falls between the two. Each iterator
starts with the latest value it holds, so the web `changes()` yields the current settings first,
unlike the server half's.

Settings → Plugins shows every machine in the settings scope that runs plugins, without the
project axis. It reads each machine's permissions per action from the command's
`permissionAtom`, so a bulk change goes to the machines whose session allows that action and the
row names the rest. The settings rows map the JSON Schema onto the provider form's field model
(`pluginSettingsForm.ts`): `ciel-secret` before `enum`, as the server decides, so a secret field
gets the secret picker and can hold a reference; select values are JSON text, so `1` and `"1"`
stay apart. Each change sends only the keys it changed, with `null` for a removed key, so the
redaction marker never goes back, and an editor's saves run one after another.

Rows mount a reader of their own only when plugins added something for them: a message's action
row reads its thread's project, and a sidebar row its badges, once the context says some exist.
The composer reads `@` items only while its `@` menu is open and keeps the best 8 with
`insertRankedSearchResult`, so typing costs no sort of every item. A plugin `@` item becomes a chip
of kind `plugin`, which the server hands to agents as its JSON payload; the draft holds only the
reference, and sending a message, a queued edit or an answer (`answerContextRecords`) looks the
item up and attaches its record. Thread menu items join `readMenu` in `useThreadActionMenu.ts`,
which the header menu and the command palette both build from, and the sidebar's own menu adds
them through the same `withPluginThreadMenuItems`. `ui.replace` call sites keep Ciel's own drawing
as children at its upstream position and pass a `pieces` function, so copied files change little
and nothing is built while no plugin replaces the part. `app.pageFrame`'s `page` piece draws the
page as a `SidebarInset` after the thread's, which `index.css` hides while it shows, and
`app.sidebar` turns off the header and footer `Sidebar.tsx` draws itself (`chrome={false}`) so a
plugin can place them.

## Themes

A plugin's `themes` folder holds theme files like the environment's own `themes` folder.
`EnvironmentThemeService` reads the environment's folder first, then each enabled plugin's folder
that has not failed, and the first theme with an id wins. All folders share one limit of 32 files
and 2 MB, because clients cache every served theme in localStorage. Each plugin theme carries its
`pluginId`, and `ciel_theme_read` shows it. Publishing under a plugin theme's id is refused, since
the copy would hide the plugin's version and its updates, so agents publish an edited copy under a
new id. Plugin themes get no background image, and set the corner radius and status colors through
`--radius`, `--control-radius`, `--success` and `--info` in their `css`. A theme's `sidebarArtwork`
survives the startup cache for published themes only, and a saved theme with the same id decides,
as it does for colors. Importing a plugin theme's file saves a copy under a new id
(`asImportedThemeCopy`), so the cache keeps `pluginId` too. The renderer sends the desktop app the canvas it paints while the native
theme is light and while it is dark (`setWindowBackground`), and the desktop keeps both in its
settings for new windows and the WSL splash. `ciel theme set` runs without the server, so it reads
`plugins.json` and the plugin folders itself and accepts themes of plugins that are on and have not
crashed. The plugin check accepts `data-slot` selectors from `THEME_CSS_HOOKS`, which Ciel keeps
stable, and warns about other slot names.

## Reaching into orchestration

The orchestrator stays pure: `turns.beforeDispatch` hooks run in `ThreadManagementService.dispatch`,
before the command reaches it, with a 2-second deadline each and fail-open, and skip notifications
and guest messages. The logic lives in `pluginSendHooks.ts` behind one call, because that file is
one of upstream's busiest. While any hook or plugin command is registered, a thread's messages and
queued edits pass hooks and dispatch one at a time in arrival order, or a 10-second command would
let the message sent after it reach the agent first. A message still in line keeps the next one
behind it after the last hook or command is removed. Other threads never wait, and a plugin's own
sends skip the line, so a command handler that sends to its thread cannot wait on itself. Queued edits and delegated task prompts reach agents without a new
message, so they run the hooks there too, or a redaction plugin could be bypassed by editing a
queued message. A message whose id is already recorded passed the hooks when it was first sent: a
steer that misses its turn sends it again under a new command id, and hooks would apply twice. A
block fails the dispatch with `OrchestratorCommandRejectedError` caused by
the plugin's reason: every caller already handles that error and releases claimed attachments, and
clients show the deepest error message, so the sender sees the reason and keeps the draft. The hook registry is a `PluginHooks` reference with an inert default, so
orchestration code and its tests need no plugin wiring; the server provides one registry to the
dispatch path and the host. `events.stored` for one type lets the event sink filter before anything is
decoded for the plugin; several types share one stream so events stay in sequence order. Events
stored before the call are read from the database page by page as the plugin asks, so resuming
from an old `sequence` gets every one; after that a sliding buffer means a slow plugin loses old
events rather than stalling the server. `turns.afterRunCompleted` reads the same events through a stream that waits instead of
dropping, because a dropped run would be lost for good once the saved position moves past it. It
saves the sequence in the plugin's storage, under the `ciel.` prefix that the plugin's own `list`
skips and its writes refuse, when the plugin first subscribes and after each run,
with the last 256 ended runs: runs that end while a plugin is off arrive when it starts, even
before it has handled one, and a run updated again after it ended (a checkpoint landing on an
interrupted run) is not delivered twice, while a retry, which sets the failed run back to
`preparing`, makes it deliverable again, and a revert delivers a run once more as `rolled_back`. Command replies are recorded with `run.created` alone, so
one arrives only when a revert rolls it back. In Ciel, a new thread's first message rides on its
`thread.create` command. While any hook or plugin command is registered, the send path runs the
hooks on that message before it commits the command, so a blocked message creates no thread. A
message the hooks accept stays on `thread.create` and commits with it in 1 write. A command reply to
the first message rides on `thread.create` too and commits with the thread as a finished run.
A plugin's own send skips that plugin's hooks, so a hook that forwards a message runs once. The
server knows a send is the plugin's from the context its API call runs in (`PluginSendOrigin` in
`PluginHooks.ts`), never from the command id, which a client chooses. Run
handlers get each ended run at least once: a run that ends while a handler is stuck, or while the
plugin restarts, can arrive again. A slash command, a name in T3's, the provider's or a plugin's list, skips the hooks,
because changed text would change what the command does and a block would keep T3, the agent or a
plugin from doing its job; other text that starts with `/`, such as a path, gets every hook. A
queued edit reads its run's provider; a delegated task that names no model is checked without one,
so any `/name` there skips them. Hooks see the message's `creationSource`, because text the
server writes, such as the usage-limit resume, is sent as the user.

`turns.onRuntimeRequest` reacts to stored events too and answers through the same
`runtime-request.respond` command a client sends, so every adapter that raises approvals or
questions (Claude, Codex, ACP agents such as Grok and Antigravity, OpenCode, Pi) is covered, and
Cursor raises none. Adapters record a request and its turn item in either order, so the reactor
watches both event types and asks plugins once both exist. Requests that cannot be answered
(`not_resumable`) are skipped, and plugins choose only from the decisions the request offers,
because adapters map the rest differently (`acceptAlways` is a deny in Claude). The user sees the
request while plugins decide: holding it back would need a change at every adapter. The reactor
follows events only while a hook is registered, so when it starts, such as after the only hooked
plugin reloads, it also reads the pending requests of threads that may be live.

A server plugin's slash commands are provider slash commands: the server adds them to every
provider's lists where it adds `/usage-limits`, so every client lists them with no plugin code, and
the `beforeDispatch` path runs the plugin's handler without the send hooks. A provider's own command
of the same name wins in that provider's lists and when a message goes to it, so a plugin cannot
take `/review` from an agent that has one. That includes the commands of the thread's folder
(its worktree, else its project root), which the composer lists from the provider's workspace
snapshot. T3's own names, shared with the composer, are refused at registration. Two plugins may
register one name: the one whose id sorts first handles it, so start order never picks the
winner, and the other keeps the rest of its commands. A handler's `reply` turns
the message into the internal `thread.command-reply.record` command under the message's command id,
so a retry replays it. The orchestrator records the sent message and an `assistant_message` reply
as a run that is already completed and marked `commandReply`, with no provider thread, attempt or
checkpoint: clients drop a
sent message once a user message with its id exists, and paged clients drop run-less items. A
reply takes the next ordinal even while a turn runs, so the thread shell leaves reply runs out
like idle compactions (`isSilentRunForShell` and its SQL twin), and `latestExecutedRun` and its
SQL twins skip them; otherwise a reply sent mid-turn would become the thread's status and hide
the turn's failure. For the same reason `ThreadManagementService.latestRun` passes over a reply
while a turn runs, so waiting on the thread waits for the turn. A reply carries the instance of the
thread's active provider thread rather than the message's model selection: the queued-run start
takes the latest finished run as the handoff source, and a reply filed under a provider the user
just picked would skip the context handoff its first turn needs. Web takes a message's revert target from
the previous run's checkpoint, so the first message after a reply has no revert button, while the
command itself still reverts to before it. `threadWorkflows.ts` in `packages/client-runtime` shows
no Fork button on a reply, which has no provider thread or node, and never picks a reply run for
merge-back, because the server refuses a reply as a fork source and passes over it in merge-back.
When a new
thread's first message gets a reply, `ThreadLaunchService` prepares the workspace as for a launch
without a message.

Text generation hooks wrap the `TextGeneration` router, which every caller goes through, so thread
titles, commit messages, pull request content, branch names and review guides all ask plugins
first, and plugin answers get the cleanup T3 gives model output. `textGeneration.generate` runs a
plugin's own prompt on the settings' text generation model through the router's `generateText`.
Drivers built with `fromRunner` get it from their JSON runner, with the answer in one `text` field;
it is optional on `ProviderTextGeneration`, so drivers that cannot run a prompt (Fx, the ACP
Registry driver, plugin ACP agents and Muse) need no change and the router fails with
`TextGenerationUnsupportedError`. It is optional on the router service too, so test fakes of the
router need not stub it. Drivers that pick a runtime per call, such as OpenCode's 1.x
and 2 servers, must forward it, or the router sees it missing. Like the tasks,
it moves to the fallback model when the selected one's usage limit is reached, skipping providers
without `generateText`.

Plugin instructions and skill folders ride on each adapter turn input, read once per turn in
`RunExecutionService`, so adapters never look up plugins. Claude appends the instructions to T3's
system prompt text, before the user's own launch text. Claude loads a plugin folder whole
(`--plugin-dir`), commands, agents, hooks and MCP servers included, so it gets a folder the host
generates under `<stateDir>/plugin-agents/<id>` with only a manifest and a copy of `skills/`,
written when the plugin starts and removed when it stops. Codex
gets the instructions as `application` context entries and the `skills` folders through
`skills/extraRoots/set`, sent only when they change. The ACP agents (Grok, Antigravity, Fx),
OpenCode, Cursor, Pi and Muse are not wired: each puts T3's own text in its own place, so each
needs its own change, and none takes a skill folder from T3. Claude reads them only when its
process starts, so they are part of the adapter's process reuse key: turning a plugin on or off, or
changing its instructions, starts a new process at the thread's next turn. A reload that only
edits skill files keeps the same folder, so those reach a thread when its process next restarts. The `$` picker reads
each provider's skill list, so the host reads the skills' frontmatter once each time a plugin starts and
the server adds them to the Claude and Codex lists where it adds plugin slash commands, under the
name each invokes: Claude namespaces a `--plugin-dir` folder's skills by its manifest name, and the
adapter's skill dispatch reads the turn's plugin folders so `$<id>:<skill>` becomes `/<id>:<skill>`.

`threads.notify` and slash command replies are the plugin changes inside `Orchestrator.ts`, each
one internal command, because every `message.dispatch` starts a run. A note
(`thread.notification.record`) joins the thread's latest finished run. `TurnItemPositionStore`
sorts run-less items before every run, and clients drop them from paged threads, while a note inside
a running turn would split its live output.

`secrets.request` shows the same card as the `request_secret` MCP tool, through
`SecretRequests.request`, which the client's secret requests also use. The MCP tool has its own path
in `OrchestratorMcpService.requestSecret`. The card belongs to a run and the answer is refused once
that run ends, so it needs a turn in progress. It resolves with the value and takes it out of the
secret store, as `settings.get()` hands plugins their `ciel-secret` values: plugins are trusted code
in the server, so a one-use ref would only add a step. A plugin tool's handler gets the calling
thread's id, so a tool can ask in the thread whose turn is waiting on it.

MCP has no tool removal, so a deactivated plugin's tools stay listed in the sessions that already
listed them and answer there that the plugin is disabled. New lists leave them out. Turning the
plugin back on swaps the handlers in place. A call still running when the plugin
turns off ends with that answer, like `invoke`, even if its handler ignores the abort signal. Claude reads the tool list once per
session (checked with Haiku 5.5): a plugin turned on mid-thread gives its tools to threads started
after that, not to the running session.

The `ciel_plugins_*` management tools live in `PluginMcpTools`, but the host depends on that service,
so the host hands it its actions when it starts.

A web half fails in the browser, where agents cannot see it, so the web loader reports the failure
with `plugins.reportWebFailure` and the host adds it to the plugin's state, which the tools return.
The host keeps it in memory for the start whose `revision` the report names, so a restart clears it
and a late report about an earlier start is ignored. The call needs the settings write scope:
agents read the text, so a guest or read-only client must not write it.

## Provider drivers

Provider drivers are Effect code that the server runs inside its own runtime, so this is the one
place plugins use Effect. The server bundles its own copy of `effect`, and a copy a plugin
imports would only work while both are the same version. A driver is built with the modules in
`api.providers.runtime` instead, and its types come from `@ciel/plugin-sdk/server/providers`,
which re-exports T3's provider packages. Those change with every nightly, so a provider plugin
tracks one T3 version.

The instance registry keeps its drivers in a `Ref` seeded with the built-ins, read only by
reconcile and secret reloads, never per turn. Adding a driver rebuilds instances saved for its
kind, which stay as unavailable entries while no driver exists, and gives it a default instance
the way built-ins get one. That default starts off, because clients treat every unsaved default
but Codex's and Claude's as off; the settings page lists it from the snapshot. Removing a driver
leaves its saved instances unavailable. Adding or removing one rebuilds only its kind, so other
unavailable instances do not wait on a secret read again. Built-in kinds cannot be replaced.
Registration is a hydration service rather than a mutator method because only there is the
drivers' service type concrete, so plugin drivers get the services built-ins get. A defect stops
the reconcile that rebuilds every instance, so the registry catches defects while decoding a
config, the host turns defects in a plugin's `create` into driver errors, and a registration
whose rebuild still fails removes its driver so the kind stays free. Adding a driver builds its
instances without their secrets, as startup does: one that needs a secret shows "Reading secrets…"
until a read outside the lock finishes, so a vault prompt never holds other registry changes. The
registry also holds its lock while `create` runs, so the host fails each instance's `create` after
20 seconds. `registerDriver` builds the kind's saved instances one after another, so an `activate`
that awaits it outlasts its 30 seconds, and the plugin fails, once 2 of them hang.

Clients pick a provider's card, icon and form from static definitions, so a plugin's driver
declares `client.settingsSchema` (the JSON Schema subset plugin settings use) and
`client.iconUrl`. They travel in the driver's metadata, so its unavailable instances keep the
form and a config that fails to decode can be fixed, and the host stamps them onto live
snapshots. Web draws the plugin settings form from the schema where it has no definition for the
driver. Web shows a remote machine's driver icon only when it is a `data:image` URL, so the app
never fetches an address a plugin on another machine chose; its own machine's may be any URL.
The form saves into the instance's config, which every client receives, so the host
refuses `ciel-secret` fields. An Effect `configSchema` is not
converted, because its JSON Schema uses `anyOf` for optional fields, which that form cannot draw.
Mobile has no provider settings form for any driver.

`registerAcpAgent` builds a whole driver from plain data, so most agent plugins need no Effect
code. It uses the shared ACP adapter with the base ACP capabilities, like the `fx` driver, not
the ACP Registry driver: that driver's instances carry its own kind, so clients would show the
registry's card, and its status check opens a session, which background checks must not do. An
ACP agent's snapshot is therefore "ready" with unknown sign-in until a turn runs. It writes no
text for T3 and says so with `supportsTextGeneration: false`, which keeps it out of the text
generation pickers and the usage-limit fallback: the router switches providers only on a usage
limit, so a selected provider that cannot write fails every title and commit message.

## Source control hosts

Source control drivers are built once in a layer, and remote recognition reads a definitions
registry that clients share. A plugin's host goes into a plugin driver list beside the built-in
one, which the provider and pull request registries read after their own map, and its definition
is registered into the shared registry after the built-ins, so a plugin cannot take a built-in
host's remotes. The driver runs in its own scope with the host services and rate limit built-ins
share, and leaves both when the plugin turns off. Discovery items already carry the spec's label,
so the settings page names a plugin host without a client definition; elsewhere clients show the
generic host presentation. Plugin hosts get no app sign-in, media proxy or repository identity
refinement, which read the built-in list.

## Installing

`plugins.install` fetches into `<stateDir>/plugin-staging/<uuid>`, outside `plugins/`, so discovery
never sees a half-written plugin. Downloads run side by side. From the swap (old version aside, new
version in, by rename) until the new version started or the old one is back, the install holds that
plugin's lock, which reload, enable, removal and other installs also take, always before the
lifecycle lock, so no other change to the plugin's files or record lands in between. Only the
install waits for a start while it holds the lock, so turning the plugin off, reloading or removing
it counts as a waiting stop from when it asks until it has the lock, if it will stop the copy in
use. An install that sees a waiting stop, before or during the new version's start, ends that
start and puts the old version back as for a failed start, without starting it: the waiting change
acts on it next. Waiting stops are counted, not signalled, so the install also sees one asked
before it looked. A second install waits for the first, which it never stops. Settings saves take the lifecycle
lock instead, because `activate` may wait on one, so a save during the new version's start is
checked against that version's schema; if the old version comes back and marks other fields
`ciel-secret`, such a field's saved value is in the store the old version does not read. Between the
swap and the install's restart, a rescan leaves the plugin as it is, so it never starts the new
version first. Before the old version moves aside, the swap writes
its `plugins.json` record (`replaced.json`) and the folder it came from (`target`) into the staging
folder. If the swap, the restart or the new version's start fails, one rollback, the same one startup runs,
moves the old version back, puts its record back, and only then deletes the staging folder; a
staging folder that holds the only copy or the record is never deleted. Once the new version
started, the swap deletes `target` first, so a crash during the cleanup does not roll back a
version that works. At startup, a staging folder with `target` rolls back from wherever it
stopped, and one without it is deleted. Recovery moves nothing to a `target` outside the plugins
folder. A plugin it rolls back keeps the restored record even when its start mark is still there,
because the mark is the new version's. A rollback that fails while the server runs keeps its staging
folder, and the next swap of that plugin finishes it first and refuses to swap while it still
fails, or the next start would undo that swap. The swap finds it by the plugin's folder or by the
id in its journal, because the failed rollback may have emptied that folder. Removing the plugin
deletes that staging folder, or the next start would bring the plugin back. Each swap and removal of a plugin raises its installation generation. An update is bound
to the installation it started from, generation included, and refuses to swap if that one was
removed or replaced while it downloaded. An update check drops what it found for a plugin whose
generation changed while it ran. Before anything
stops or moves, an install refuses a version whose `engines.ciel` this server does not satisfy or
whose `settingsSchema` T3 cannot read, and a new install or link that discovery's 64-folder limit
would leave unlisted. A link checks that limit, and which copies exist, under the lifecycle lock. Manifests are read with discovery's reader, which takes only a regular file of at
most 64 KiB, and a folder source is recorded as an absolute path.

Uninstall reads the plugin and deletes its settings and storage under the lifecycle lock, before it
deletes the folder, so a reinstall that finished meanwhile keeps its data, and a cleanup that fails
leaves the plugin listed, restarted if it was on, for the next removal to finish. It deletes the
entry in `plugins/`, never the plugin's resolved `rootDir`, which for a symlinked plugin is the
author's own folder. Unlinking decides which copy is linked under the same lock as the removal. A
server or web entry must be a regular file, so a folder never loads through Node's package
resolution. A server entry whose real path, or the real path of the module Node resolves for it,
leads outside the plugin's folder is refused. `ciel_plugins_check` resolves every path it reads the
same way, before it looks at the file's size. Git clone and update check errors hide a source URL's
user info, query and fragment. Git clones and update checks run with T3's
background git environment, which turns off every credential prompt, and `GIT_ALLOW_PROTOCOL` set,
which blocks transports such as `ext::` that run commands.

An agent writing a plugin installs its folder with `link`, which adds it to `devPaths` rather than
copying it, so edits plus a reload are the whole loop; removing it only takes it out of
`devPaths`. Symlinks into `plugins/` would do the same but need extra rights on Windows. A folder
inside `plugins/` cannot be linked: discovery lists it as installed and that copy wins, so removing
the plugin would delete the folder. A link shadowed by another copy with its id never starts, and
Settings removes it by its folder, which leaves the copy in use alone. Settings never take a typed
folder path; linking is for agents through MCP. `ciel_plugins_check` reads a
plugin's files and never loads its code, so it can check a folder before anyone trusts it. A
`path` needs write access, because it can name any folder on the server.

Discovery takes a plugin's id from its manifest, not its folder name, because people copy plugin
folders in by hand. A folder named after its id wins over other copies, and installs replace a
plugin in the folder it was found in. There is no watcher on `plugins/`: the server reads it at
startup, on reload and when Settings → Plugins asks with `plugins.rescan`, so an idle server pays
nothing for it. A rescan that changes nothing publishes nothing, so each visit to Settings does not
resend the list to every client and make provider streams rebuild their skill lists.

`plugins.installFiles` takes a folder the client read from a drop or a folder picker, in one
message, within the limits in the contract. Settings sends a folder as `multipart/form-data` to
`POST /api/plugin-uploads` (`PluginUploadRoute.ts`) instead, so a browser does not hold it
base64-encoded in one websocket message. The route checks the same limits, paths and scopes and
signs in like the plugin file route, and it reads the whole body before it installs, so a client
that cancels the upload leaves nothing behind. The desktop app installs a folder on its own
server's disk with `plugins.install` and the folder's path, a copy with no size limit; a path
means nothing to another machine, so every other target gets the upload. Sent files record no
source, so they may replace only a plugin that has none, and a git plugin cannot be taken over by
dropping a folder with its id. Settings installs on several environments starting with the app's
own machine: plugin UI loads only from there, so a plugin without server code or agent skills goes
nowhere else.

Install records the git commit it fetched in `plugins.json`. Update checks compare it with
`git ls-remote` and keep what they found there with the time of the check, so a restart before the
next check is due starts no network request. Checks run one at a time, a source that can't be reached keeps what the last check found, and
`git ls-remote` is asked for a tag's peeled ref, the commit an annotated tag points at.

## What runs with nothing installed

Startup still reads the plugins folder and `plugins.json`, recovers interrupted installs, and wires
the plugin services into the server, also with `--no-plugins`. No plugin code runs. Plugins activate
after the server is listening, each in its own fiber. Clients show plugin UI only
when the environment advertises `plugins`. Plugin MCP tools are registered only when a plugin adds
them, and the `ciel_plugins_*` management tools follow the Settings switch (`agentTools` in
`plugins.json`), which is off until the user turns it on, because every agent turn pays for the
advertised tool list. `ciel plugin agent-tools on|off` sets it on a server without a client. It
goes through `POST /api/plugins/agent-tools` when the server runs, and writes `plugins.json`
otherwise. MCP has no tool removal, so a session that listed a tool keeps it,
and a withdrawn one refuses every call.
