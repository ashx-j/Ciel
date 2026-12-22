# Testing the Windows installer and its updates

This is the task for an agent session on a Windows PC. It builds the desktop installer, installs it, pairs the app with a test server, publishes a newer test version, and watches the installed app update itself. Then it removes everything it made. Your job is to find what breaks and report it. Do not fix code.

Read `AGENTS.md`, `docs/releasing.md` and the "Rules" of `docs/windows-test.md` first. Unit tests on Linux cover the Linux side of the release feed: a server installs from the feed as a service, updates itself to a newer release, and installs over SSH. Every download in this test goes to the public repository without a token.

## Rules

- T3 Code may be installed on this PC. Never touch it: its data folder `%USERPROFILE%\.t3`, port 3773, its service or scheduled task, and its `t3` command.
- The test install uses a scratch data folder, `<H>`, never Ciel's live data folder `%USERPROFILE%\.ciel`, and port 4952, never 4773. The user environment variables `CIEL_HOME` and `CIEL_PORT` point the installed app at them for the length of the test, and cleanup puts back whatever values they had before.
- If Ciel's desktop app is already installed on this PC, stop and report: the test install would replace it.
- Stop only processes you started. Find a process by its port (`Get-NetTCPConnection -LocalPort <port>` gives the owning process ID) or by the ID you noted when you started it, check its command line, then stop that ID. Never stop processes by name.
- Do not edit files in the repo, do not commit, and do not push. Write only in the scratch folder.
- On GitHub, create only the 2 test releases below. At the end delete the releases and tags this run created, and no other release or tag.
- If a step fails, record the exact command and output, try at most 2 other ways, then move on.
- Run every command in PowerShell, as in `docs/windows-test.md`.

## Names used below

- `<S>` is a new scratch folder outside the repo, for example `C:\ciel-release-test`, with no space in its path.
- `<H>` is `<S>\home`, the installed app's data folder.
- `<R>` is the clone, `<S>\repo`.
- `<V1>` and `<V2>` are the 2 test versions, `0.0.1-preview.<date>.1` and `0.0.1-preview.<date>.2`, with today's date as `YYYYMMDD`. Before you publish anything, check both versions: `gh release view v<version> -R ashx-j/Ciel` must find no release and `git ls-remote --tags origin v<version>` no tag. If either exists, someone else left it: raise the last number of both versions until neither version has a release or a tag, and leave theirs alone. Record which releases this run creates; cleanup deletes only those.
- `<I>` is the folder the installer puts the app in. Read it from the registry after the install (step 5).

## Steps

Record PASS, FAIL with the output, or NOT TESTED with the reason for each step.

1. Setup. Check `git --version`, `node --version` (26.13.1, as in `docs/windows-test.md`), `gh auth status`, and that the signed-in account can write to the repository: `gh api repos/ashx-j/Ciel --jq .permissions.push` prints `true`. Clone with `gh repo clone ashx-j/Ciel <R>`, check out `main`, record `git rev-parse HEAD`, and run `pnpm install` in `<R>`.
2. Before anything changes, record: whether `%USERPROFILE%\.ciel` exists and the newest write time of anything in it, whether the app's Electron profile `%APPDATA%\ciel` exists, the user values of `CIEL_HOME`, `CIEL_PORT` and `Path` (`[Environment]::GetEnvironmentVariable('CIEL_HOME', 'User')`, the same for the others), whether `%LOCALAPPDATA%\ciel-updater` exists, and what listens on ports 3773, 4773 and 4952. If `%APPDATA%\ciel` exists or 4952 is taken, stop and report: the test would use or disturb them. Check that no Ciel app is installed: `Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*, HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* | Where-Object DisplayName -like 'Ciel*'` prints nothing.
3. Build the first installer, from `<R>`, and record how long it takes:

   ```
   pnpm exec vp run dist:desktop:win --build-version <V1>
   ```

   `<R>\release` then holds `Ciel-<V1>-x64.exe`, `Ciel-<V1>-x64.exe.blockmap` and `latest.yml`. `latest.yml` names version `<V1>` and the `.exe`. `git status` in `<R>` shows no changed file: the build puts the package versions back.

4. Publish it as a prerelease:

   ```
   pnpm exec vp run release:publish --version <V1> --prerelease --publish release\Ciel-<V1>-x64.exe release\Ciel-<V1>-x64.exe.blockmap release\latest.yml
   ```

   `gh release view v<V1> -R ashx-j/Ciel --json isDraft,isPrerelease,assets` shows a published prerelease with those 3 files and `model-manifest.json`.

   The installed app takes the first preview in the release feed (see "Publish" in `docs/releasing.md`), so `v<V1>` must be the first tag with `-preview.` in `(Invoke-WebRequest https://github.com/ashx-j/Ciel/releases.atom).Content`. If another preview comes first, it was built from a commit at least as new as yours, and the app would be offered it instead of `<V2>`. Record the feed's order, mark steps 5 to 10 NOT TESTED, and go to cleanup.

5. Point Ciel at the scratch data folder, then install:

   ```
   [Environment]::SetEnvironmentVariable('CIEL_HOME', '<H>', 'User')
   [Environment]::SetEnvironmentVariable('CIEL_PORT', '4952', 'User')
   $env:CIEL_HOME = '<H>'
   $env:CIEL_PORT = '4952'
   Start-Process -Wait -FilePath '<R>\release\Ciel-<V1>-x64.exe' -ArgumentList '/S'
   ```

   Read `<I>` from the `InstallLocation` of the uninstall entry whose `DisplayName` starts with `Ciel` (the command in step 2). Record `<I>`, the name of the `.exe` in it, and any SmartScreen or antivirus prompt. The installer is unsigned.

6. Start the app from the same PowerShell, so it inherits `CIEL_HOME` and `CIEL_PORT`, and note its process ID: `$app = Start-Process '<I>\<app exe>' -PassThru`. A window opens. Settings > About shows `<V1>`. `<H>\userdata` has files written in the last minute, nothing in `%USERPROFILE%\.ciel` is newer than in step 2, its server listens on 4952, and nothing new listens on 3773 or 4773. The window title reads `Ciel (Preview)`, and Settings > About shows no update error and the update track Preview, which cannot be switched. Record what it says about updates. The `ciel` row in Settings > About says "Run Ciel's CLI as `ciel` from any terminal." with an Install button, and the user `Path` is still the value step 2 recorded. Click Install. The row then says "Installed at `<H>\bin\ciel.cmd`. Open a new terminal to use it.", and the user `Path` is the step 2 value with `;<H>\bin` at the end.
7. Pair the app with a test server on the laptop. Follow "Rules for the laptop" and "Start the laptop's test server" in section 4 of `docs/windows-test.md`, including the port forward, but do not require the laptop's checkout to match your commit: record its commit instead. Then put the pairing link on the clipboard without printing it:

   ```
   ssh <L> bash -l <C>/scripts/link-test-server.sh code | ForEach-Object { "http://127.0.0.1:4960/pair#token=$_" } | Set-Clipboard
   ```

   In the app, add an environment and paste the link. The laptop shows as connected, with its test project. Then clear the clipboard with `Set-Clipboard -Value $null`.

8. Build and publish the second version, as in steps 3 and 4 with `<V2>`. `v<V2>` is then the feed's first preview. Both versions point at the same commit, so GitHub lists the higher version first.
9. Watch the installed app update. In the app, check for updates (Settings > About, or the app menu). It finds `<V2>`, downloads it, and offers to restart. Restart through the app. The app comes back, and Settings > About shows `<V2>`. `(Get-Item '<I>\<app exe>').VersionInfo.ProductVersion` is `<V2>`. The app still uses `<H>` and port 4952, as in step 6, and nothing in `%USERPROFILE%\.ciel` changed. The laptop is still listed. Record how long each part took and every prompt you saw. If the app finds no update, record what Settings > About says and the lines that mention updates in the logs under `<H>\userdata\logs`.
10. Run the `ciel` command that step 6 installed: `& '<H>\bin\ciel.cmd' --version`. It prints `<V2>`.

## Cleanup

Do all of it, even after a failure:

1. Close the app. If its process from step 6 or 9 still runs, stop it by its ID after checking its path is under `<I>`.
2. Uninstall silently with the uninstaller in `<I>` (`Uninstall <app name>.exe /S`), and check that the uninstall entry from step 2 is gone, that the user `Path` is the value step 2 recorded, and that `%LOCALAPPDATA%\ciel-updater` is gone. If step 2 found `ciel-updater`, report it instead: an earlier install left it.
3. Put `CIEL_HOME` and `CIEL_PORT` back to the user values step 2 recorded, or remove them with `[Environment]::SetEnvironmentVariable('<name>', $null, 'User')` if they had none, then `Remove-Item Env:CIEL_HOME, Env:CIEL_PORT`.
4. If this run started the laptop's test server, run the laptop's `stop` command and stop the port forward, as in "Cleanup" of section 4 of `docs/windows-test.md`. If its `start` failed, run nothing on the laptop.
5. Delete each release this run created, with its tag: `gh release delete v<version> --cleanup-tag --yes -R ashx-j/Ciel`. `gh release list -R ashx-j/Ciel` and `git ls-remote --tags origin` no longer list them.
6. If step 2 found `%APPDATA%\ciel` missing, this run made it: delete it. Otherwise leave it. Then delete `<S>`.
7. Check that nothing listens on the ports your processes used, and that `%USERPROFILE%\.ciel` is as step 2 found it.

## Report

Write the report as your final message:

1. A table of steps 1 to 10 and the cleanup, each with PASS, FAIL or NOT TESTED.
2. For each FAIL: the exact command, the output, and whether it is a Windows-only problem.
3. `<I>`, the app's `.exe` name, the build times, the installer size, and every prompt Windows showed.
4. Anything left behind outside `<S>`.
