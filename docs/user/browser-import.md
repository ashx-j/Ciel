# Import browser sessions

> **This page is T3 Code's and is not rewritten for Ciel yet.** Do not run a `t3` command from it. On a machine with T3 Code installed, that command acts on the live T3 Code. Ciel's command is `ciel`, its data folder is `~/.ciel`, and its variables start with `CIEL_`. This build has no client app, no T3 Connect, no update channel and no background service install. [Building](../building.md) lists the commands that work.

The desktop app can import cookies from another browser so you can reuse its signed-in sessions
in the preview browser.

Open **Settings → Browser → Browser profiles → Add profile**, then choose a browser under
**Import from**. Close the source browser before importing, and allow an operating-system keyring
unlock prompt if one appears.

This is a one-time copy. Later login changes stay separate between the two browsers, and some
sites may still require you to sign in again.

On macOS, Safari imports need Full Disk Access. Choose **Allow**, drag T3 Code into the
System Settings permission list, and turn access on. **Continue** becomes available when access
is detected. macOS may require you to quit and reopen T3 Code before the grant applies; reopen
the import wizard afterward. You can revoke Full Disk Access once the import is done.

On Windows, import supports Firefox, Zen, and Helium profiles that use standard profile encryption.
Other Chromium-based browsers use app-bound encryption and cannot be imported. Partitioned cookies
are skipped on all platforms.
