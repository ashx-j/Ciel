# Releasing

Ciel's update feed is the GitHub releases of `ashx-j/Ciel`. Releases are built on the machines, not in GitHub Actions: the Windows installer on a Windows PC, the Linux server archive on a Linux machine. Builds are unsigned. Ash picks each version number and publishes the release.

The scripts are T3 Code's at the pin (`docs/orchestrator.md`), cut down to what Ciel ships: `scripts/build-desktop-artifact.ts`, `scripts/build-cli-archive.ts`, and Ciel's own `scripts/publish-release.ts`.

## What a release holds

Release `v<version>` holds:

- `Ciel-<version>-x64.exe`, its `.blockmap`, and `latest.yml`: the Windows desktop app with its local server. The desktop updater reads `latest.yml`.
- `ciel-<version>-linux-x64.tar.gz`: the server for Linux.
- `SHA256SUMS`: the checksums of the server archives. An install refuses an archive that does not match.
- `model-manifest.json`: the model list. Servers fetch it from the newest published Stable release about once an hour, so new models reach them without a server release.

A version like `0.2.0-preview.20261213.1` is a preview, a test build. Publish it as a prerelease. A Stable install never sees it.

## Build

Each build takes the version as a flag. Without it, it uses the version in `apps/server/package.json`.

On a Linux machine, from the repository root, with `patchelf` on the PATH:

```
vp run dist:server --version <version>
```

It writes `release/ciel-<version>-linux-x64.tar.gz`. The archive holds `ciel` and the native packages it loads, and no UI. It also holds the pinned cielR binary when that is synced. Set `CIELR_RELEASE_DIR` for a release that must have it (`docs/building.md`).

On the PC, from the repository root in PowerShell:

```
vp run dist:desktop:win --build-version <version>
```

It writes `release/Ciel-<version>-x64.exe`, `release/Ciel-<version>-x64.exe.blockmap` and `release/latest.yml`. The installer carries the server and the UI, which the app loads from its own bundle. It carries the pinned `cielr.exe` under the same rule as the Linux archive, so run `vp run sync:cielr` on the PC first.

`vp run dist:desktop:linux --build-version <version>` builds an AppImage. Ciel ships no Linux desktop app, and the target exists only so the packaging script can run on Linux. It needs `pkg-config` and `libsecret-1-dev`.

## Publish

Each machine uploads its own files to the same release with `gh`, signed in to an account that can write to the repository. Push the commit you built first: the first upload creates release `v<version>` as a draft at the current commit.

```
vp run release:publish --version <version> release/ciel-<version>-linux-x64.tar.gz
vp run release:publish --version <version> release/Ciel-<version>-x64.exe release/Ciel-<version>-x64.exe.blockmap release/latest.yml
```

Every upload adds its server archives to `SHA256SUMS` and uploads the commit's `apps/server/src/provider/model-manifest.json`. Add `--prerelease` for a preview. Add `--publish` to the last upload, since installs see only published releases. Pass flags straight after `vp run release:publish`, without `--`.

A published release always holds the desktop files. `--publish` refuses a release that has no `latest.yml`, so publish with the PC's upload or after it. An installed app picks 1 release and reads `latest.yml` from it alone. If that file is missing, the check fails and the app never tries an older release, so every install on that track stops updating. A preview build picks the first release whose tag holds `-preview.` in `https://github.com/ashx-j/Ciel/releases.atom`. A Stable build picks the release GitHub marks as latest. GitHub orders the feed by the date of the commit each release's tag points at, not by when the release was published, and orders releases of the same commit by version. A preview built from an older commit than another published preview is never offered. Publishing from GitHub's web page or with `gh release edit` skips the check.

## Left out of the ported scripts

- macOS packaging, signing and notarization. Ciel ships no macOS build.
- Code signing on Windows. The installer is unsigned for now, so SmartScreen warns on first run.
- The `.deb` package, the KDE and Hyprland capture helpers, and the WSL runtime archive.
- The resource monitor, the Cursor SDK, the Clerk natives and the relay config, which Ciel removed.
- The mock update server and the web brand swap, whose scripts were not copied.

To ship a new model list without a release, upload it to the newest published Stable release:

```
gh release upload v<version> apps/server/src/provider/model-manifest.json --clobber -R ashx-j/Ciel
```

## Downloads

The repository is public, so no machine needs a token. `ciel update`, `ciel service install`, a server's own update and the model list fetch download from the release URLs on `github.com`. `ciel update`, and a server that tells its clients which version is newest, list releases through GitHub's API without signing in. GitHub allows 60 such requests an hour per network address.

## Install the server on Linux

Without Ciel on the machine yet, download the archive once into a new folder, check it, then let the archive's `ciel` install itself from the feed:

```
cd "$(mktemp -d)"
curl -fLO https://github.com/ashx-j/Ciel/releases/download/v<version>/ciel-<version>-linux-x64.tar.gz
curl -fLO https://github.com/ashx-j/Ciel/releases/download/v<version>/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
tar -xzf ciel-<version>-linux-x64.tar.gz
./ciel-<version>-linux-x64/ciel service install
```

`ciel service install` downloads its own version from the feed into `~/.ciel/runtime/versions/<version>` and installs the user service `ciel.service`, which runs that copy. Run `~/.ciel/runtime/versions/<version>/ciel install` to put `ciel` on the PATH, then delete the folder.

A service updates when a client asks it to, as the desktop app does for a server older than itself, or when `ciel update` runs on the machine. Either way the machine downloads the newer release, checks it, and restarts the service on it.

## The desktop app and SSH hosts

The desktop app reads the feed from the `app-update.yml` the build puts in its resources, without a token. A Stable build follows published releases, and a preview build follows prereleases. A preview build's window title, `.exe`, shortcuts and uninstall entry read `Ciel (Preview)`, and its update track in Settings > About reads Preview and cannot be switched.

Uninstalling the app removes the user PATH entry that Install added, and electron-updater's download cache `%LOCALAPPDATA%\ciel-updater`. It leaves the data folder.

On the PC, Install in the desktop app's Settings > About puts the `ciel` command on the PATH. It adds `<data folder>\bin` to the user PATH, and the app never adds it on its own. Run `ciel` from a new terminal. The app's own `.exe` is a Windows GUI program, so PowerShell shows the output of a direct call to it only when that output is piped, for example to `Out-String`.

When the app connects to an SSH host that has no `ciel` at the app's version, the host downloads it from the release of that version, checks it against `SHA256SUMS`, and installs it. The host needs `curl` or `wget`, `tar` and `gzip`.

`docs/windows-release-test.md` is the task for a session on the PC that tests the installer and its updates.
