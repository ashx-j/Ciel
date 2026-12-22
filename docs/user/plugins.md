# Plugins

> **This page is T3 Code's and is not rewritten for Ciel yet.** Do not run a `t3` command from it. On a machine with T3 Code installed, that command acts on the live T3 Code. Ciel's command is `ciel`, its data folder is `~/.ciel`, and its variables start with `CIEL_`. This build has no client app, no T3 Connect, no update channel and no background service install. [Building](../building.md) lists the commands that work.

Plugins add features to T3 Code: panels, commands, themes, agent tools and more. A plugin
belongs to one environment and runs inside that environment's T3 Code server, with the same
access to your files, threads and credentials as T3 Code itself. Install only plugins you trust.

## Add a plugin

Open **Settings → Plugins** and drag a plugin's folder onto the page. **Add plugin** also lets you
choose the folder in a file window, or install from a git repository: a repository URL, with an
optional branch or tag.

T3 Code copies a plugin folder into the environment's `plugins` folder, so later changes to your
copy do not affect the installed plugin. To update it, add the new version's folder the same way.
The plugin is enabled and started once it is installed. If installing over an existing version
fails, or the new version fails to start, the previous version is put back and keeps running.
Turning the plugin off, reloading it or removing it while the new version starts stops that start
and puts the previous version back, then turns off, reloads or removes that version. Installing
the plugin again meanwhile waits until the first install finishes.

In the desktop app, a folder installs from where it is on your computer when it goes to the
desktop app's own server, with no size limit. Everywhere else the app uploads the folder, without
its `.git` and `node_modules` folders, and a folder can have up to 1,000 files and 25 MB.
**Cancel** in **Add plugin** stops an upload before anything is installed.

Plugin folders you copy into the `plugins` folder yourself show up, turned off, the next time you
open **Settings → Plugins**. That folder is `~/.t3/userdata/plugins` on the environment's machine
by default.

**Settings → Plugins** shows the plugins of the machines picked at the top of the page. It has no
project picker, because plugins belong to a machine, not a project. With **All environments**
selected, a plugin is installed on every connected environment that can run plugins. A plugin with
no server code or agent skills only changes the app, so it goes to the app's own machine only. The
list then shows each plugin once, and turning it on or off, changing its settings, updating or
removing it applies to every environment that has it.

A change goes only to the machines where you may make it, and a row names the machines it skips.
Installing, updating, reloading and turning a plugin on or off need permission to change settings
and to run agents on that machine. Removing a plugin and changing its settings need permission to
change settings.

With **Plugin tools for agents** on in **Settings → Plugins**, agents can also install, remove,
turn on and off, call and change the settings of plugins when you ask them to. Only an agent in a
thread set to **Full access**, and not in Plan mode, can do this, or an outside agent you approved
with **Full access**. Agents from linked environments can't. Any agent can read a plugin's
settings, with secrets hidden. T3 Code checks the thread's permission mode, not whether the person
who started the thread may change Settings. The switch is off until you turn it on.

## Update a plugin

Plugins installed from a git repository, or by an agent from a folder, have **Update** on their
row. It installs the plugin again from the same place, and keeps the current version running if
that fails. Plugins added by dropping or choosing a folder update the same way they were added.

T3 Code checks plugins added from a git repository once a day and marks the ones with a
newer version as **Update available**. **Check for updates** on the Plugins page checks now, and
**Update all** updates every marked plugin. The update button at the bottom of the sidebar also
updates the plugins of the app's own machine along with T3 Code and your providers. Plugins installed
before this check existed show updates only after their next update.

## Turn a plugin on or off

Use the switch on the plugin's row. A plugin that fails to start shows the reason on its row, for
example when it needs a newer version of T3 Code. So does a plugin that stopped the server or was
not started because plugins were off, and a web part that failed in this app or in another one. **Reload** restarts a plugin with its current
files.

A plugin's server code runs inside the server. A promise of the plugin's that fails where nothing
catches it shows on the plugin's row, and the server keeps running. An exception the plugin throws
where nothing catches it stops the server, and the server starts again with that plugin turned off
and the reason on its row. The same happens to a plugin that was still starting when the server
stopped, such as one that called `process.exit`. A plugin stuck in a loop that never ends freezes the server until it is stopped.
Start the server with `--no-plugins` to run no plugin code at all, turn the plugin off, then start
it again without the flag.

## Plugin settings

If a plugin has settings, open them with the settings button on its row. Each setting saves as soon
as you change it or leave its field, and an empty field shows the default the plugin uses. Settings
that don't fit a form show as JSON, which saves only when you choose **Save**. Secret fields are
stored in the environment's secret store and are never shown again after you save them; the clear
button next to one removes it. A secret field can also name a secret from a secret provider, such
as a 1Password item, instead of holding the value. Naming one needs permission to manage providers
on that machine.

A plugin can also save its own settings, such as a token it gets when you sign in through it. They
show in the form like any value you entered, with secrets hidden. The server keeps settings in
memory, so a hand edit to a plugin's `settings.json` takes effect after the plugin reloads.

## Remove a plugin

Choose **Remove** on the plugin's row and confirm in the popup. Its settings and stored data are
kept unless you tick **Also delete its settings and stored data**, so reinstalling it later picks
up where it left off.

A plugin loaded from its own folder, such as one an agent is writing, shows **Unlink** instead.
Unlinking stops loading it and leaves the folder where it is.

## Plugins in your threads

A plugin can answer an agent's approval requests and questions for you, for example to allow
commands you always allow. The request still appears in the thread, and you can answer it yourself
while the plugin decides. If no plugin answers within a few seconds, it waits for you as usual.

A plugin can also change a message before it is sent, or stop it and say why. A stopped message
stays in the composer, so you can edit it and send it again. Slash commands are never changed or
stopped by plugins.

Plugins can add slash commands. They appear in the composer's `/` menu with the agent's own
commands. A command that runs on the server shows in every app, and one that runs in the app shows
in the web and desktop apps. A command can send the agent a message the plugin prepares, stop with
a reason, or answer you in the thread without asking the agent. The agent's own command wins over a
plugin's with the same name. Between plugins, a command that runs
on the server wins over one that runs in the app, and otherwise the plugin whose id comes first
alphabetically gets it.

A plugin can add to the app too: buttons under messages, in the thread header and beside the
composer's attach button, items in a thread's actions menu, which also show on right-click in the
sidebar and in the command palette, and badges on threads in the sidebar. It can draw code blocks
of a language it names and the calls of its own agent tools. Shell code blocks always keep their
Run button. A plugin can also rearrange the composer's row, draw messages, agent steps and diffs
its own way, or open Settings and Usage beside the sidebar instead of over the chat. When a
plugin's drawing fails, the app shows its own in its place and notes the failure on the plugin's
row.

A plugin can offer items in the composer's `@` menu. Picking one adds a chip to your message, and
the agent gets the item's text as it is when you send, also in an answer to an agent's question. A
chip whose plugin is off reaches the agent as unavailable.

A plugin knows which project a message, a slash command or a finished run belongs to, so it can
behave differently per project.

A plugin can give Claude and Codex agents extra instructions and skills, from their next turn or
session while the plugin is on. Its skills appear in the composer's `$` menu with the plugin's name
for those agents. Other agents don't get them yet.

A plugin can give agents new tools. Agents in threads started after you turn the plugin on see
them; a thread that is already running keeps the tools it started with. Tools that only read work
in any thread. Tools that change things work only in a thread set to **Full access** and not in
Plan mode, the same as the plugin management tools above.

A plugin can also write the text T3 Code usually generates with a model: thread titles, commit
messages, pull request titles and descriptions, branch names and review guides. When it has
nothing to offer, T3 Code generates the text as usual.

## Plugins that add agents

A plugin can add an agent provider. It appears in **Settings → Providers** while the plugin is on,
turned off at first like most providers; turn it on there to pick it in the composer. Turning the
plugin off removes the provider, except one you turned on or changed: that stays listed as
unavailable with its settings kept, and turning the plugin back on restores it. To run a second
copy with other settings, pick it in **Add provider**.

A plugin can also add a source control host. Its repositories are recognized like GitHub's or
GitLab's, and it appears under **Settings → Source control** with the name the plugin gives it.

## Where plugins live

Installed plugins are in the `plugins` folder of the environment's T3 Code data directory, one
folder per plugin. Their settings are in `plugin-data`, and `plugins.json` records which ones are
enabled and where each was installed from.

Plugins that draw web UI load in the web and desktop apps, from the app's main environment: the
desktop app's own server, or the server the web app was opened from. Plugins on other environments
you connect show in **Settings → Plugins**, but their UI doesn't load. Buttons, menu items, badges,
slash commands that run in the app, `@` items, banners, right panels and tool views show only in
the main environment's threads. Replaced parts of the app, code blocks, pages, sidebar sections and
command palette commands show wherever you are. The mobile app doesn't show plugin UI, settings
or themes, and a plugin page's `ciel://plugins/...` link opens only in the desktop and web apps.

Every plugin command is in the command palette and can have a keybinding. In the desktop app a
plugin can also add its commands to these places:

- A **Plugins** menu in the macOS menu bar. Windows and Linux don't show Ciel's app menu.
- A tray icon's menu, which shows only while a plugin uses it. Picking an item brings Ciel to the
  front.
- Global shortcuts, which run the command while you work in another app and leave you there,
  unless Ciel has no window open. They need Ctrl or Alt, or Command on macOS, except for keys such
  as F13 to F24 and media keys. Command and Super work only on macOS, and shortcuts don't work in
  Linux Wayland sessions. When a shortcut can't be set, because another app, another
  plugin or your SnapShot shortcut uses it, Ciel tells you once.

On Windows and Linux, closing Ciel's last window quits Ciel, and its tray icon and shortcuts go
with it.
