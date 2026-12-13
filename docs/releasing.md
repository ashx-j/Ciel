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

It writes `release/ciel-<version>-linux-x64.tar.gz`. The archive holds `ciel` and the native packages it loads, and no UI.

On the PC, from the repository root in PowerShell:

```
vp run dist:desktop:win --build-version <version>
```

It writes `release/Ciel-<version>-x64.exe`, `release/Ciel-<version>-x64.exe.blockmap` and `release/latest.yml`. The installer carries the server and the UI, which the app loads from its own bundle.

`vp run dist:desktop:linux --build-version <version>` builds an AppImage. Ciel ships no Linux desktop app, and the target exists only so the packaging script can run on Linux. It needs `pkg-config` and `libsecret-1-dev`.

## Publish

Each machine uploads its own files to the same release with `gh`, signed in to an account that can write to the repository. Push the commit you built first: the first upload creates release `v<version>` as a draft at the current commit.

```
vp run release:publish --version <version> release/ciel-<version>-linux-x64.tar.gz
vp run release:publish --version <version> release/Ciel-<version>-x64.exe release/Ciel-<version>-x64.exe.blockmap release/latest.yml
```

Every upload adds its server archives to `SHA256SUMS` and uploads the commit's `apps/server/src/provider/model-manifest.json`. Add `--prerelease` for a preview. Add `--publish` to the last upload, since installs see only published releases. Pass flags straight after `vp run release:publish`, without `--`.

## Left out of the ported scripts

- macOS packaging, signing and notarization. Ciel ships no macOS build.
- Code signing on Windows. The installer is unsigned for now, so SmartScreen warns on first run.
- The `.deb` package, the KDE and Hyprland capture helpers, and the WSL runtime archive.
- The resource monitor, the Cursor SDK, the Clerk natives and the relay config, which Ciel removed.
- The mock update server and the web brand swap, whose scripts were not copied.

To ship a new model list without a release, upload it to the newest published release:

```
gh release upload v<version> apps/server/src/provider/model-manifest.json --clobber -R ashx-j/Ciel
```

## The release token

The repository is private, so every machine downloads with its own GitHub token. Make it a fine-grained personal access token with:

- Resource owner `ashx-j`.
- Repository access "Only select repositories", with `ashx-j/Ciel` alone.
- Repository permission Contents: Read-only. GitHub adds Metadata: Read-only. Nothing else.

Make 1 token per machine, so a lost machine's token can be revoked alone.

A machine keeps its token in its Ciel data folder's secret store, `<data folder>/userdata/secrets/release-feed-token.bin`, readable only by its user. The data folder is `~/.ciel` on Linux and `%USERPROFILE%\.ciel` on Windows. Save it with:

```
ciel release-token set
```

It asks for the token, or reads it from standard input when one is piped in, so the token never appears on a command line. It saves the token only after GitHub shows that the token can list the repository's releases. `ciel release-token remove` deletes it. On the PC, install the `ciel` command first from Settings in the desktop app.

`ciel update`, `ciel service install`, a server's own update and the model list fetch read the token of their data folder on each request. A download without a token fails with a message that names `ciel release-token set`.

## Install the server on Linux

Without Ciel on the machine yet, fetch the archive once with `gh` into a new private folder, check it, then let the archive's `ciel` install itself from the feed:

```
dir=$(mktemp -d)
gh release download v<version> -R ashx-j/Ciel -p 'ciel-<version>-linux-x64.tar.gz' -p SHA256SUMS -D "$dir"
(cd "$dir" && sha256sum -c --ignore-missing SHA256SUMS)
tar -xzf "$dir"/ciel-<version>-linux-x64.tar.gz -C "$dir"
"$dir"/ciel-<version>-linux-x64/ciel release-token set
"$dir"/ciel-<version>-linux-x64/ciel service install
```

`ciel service install` downloads its own version from the feed into `~/.ciel/runtime/versions/<version>` and installs the user service `ciel.service`, which runs that copy. Run `~/.ciel/runtime/versions/<version>/ciel install` to put `ciel` on the PATH, then delete the folder.

A service updates when a client asks it to, as the desktop app does for a server older than itself, or when `ciel update` runs on the machine. Either way the machine downloads the newer release, checks it, and restarts the service on it.
