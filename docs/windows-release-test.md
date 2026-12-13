# Testing the Windows installer and its updates

This is the task for an agent session on a Windows PC. It builds the desktop installer, installs it, pairs the app with a test server, publishes a newer test version, and watches the installed app update itself. Then it removes everything it made. Your job is to find what breaks and report it. Do not fix code.

Read `AGENTS.md`, `docs/releasing.md` and the "Rules" of `docs/windows-test.md` first. The Linux side of the release feed was tested on a Linux machine: a server built from this branch installs from the feed as a service, updates itself to a newer release, and installs over SSH.

## Rules

- T3 Code may be installed on this PC. Never touch it: its data folder `%USERPROFILE%\.t3`, port 3773, its service or scheduled task, and its `t3` command.
- The test install uses a scratch data folder, `<H>`, never Ciel's live data folder `%USERPROFILE%\.ciel`. Never use port 4773. The user environment variable `CIEL_HOME` points the installed app at `<H>` for the length of the test, and cleanup removes it.
- If Ciel's desktop app is already installed on this PC, stop and report: the test install would replace it.
- Stop only processes you started. Find a process by its port (`Get-NetTCPConnection -LocalPort <port>` gives the owning process ID) or by the ID you noted when you started it, check its command line, then stop that ID. Never stop processes by name.
- Do not edit files in the repo, do not commit, and do not push. Write only in the scratch folder.
- On GitHub, create only the 2 test releases below, and delete those 2 with their tags at the end. Delete no other release or tag.
- The release token is a credential. Never print it, never put it on a command line, and never write it outside `<H>`. Pass it with a pipe.
- If a step fails, record the exact command and output, try at most 2 other ways, then move on.
- Run every command in PowerShell, as in `docs/windows-test.md`.

## Names used below

- `<S>` is a new scratch folder outside the repo, for example `C:\ciel-release-test`, with no space in its path.
- `<H>` is `<S>\home`, the installed app's data folder.
- `<R>` is the clone, `<S>\repo`.
- `<V1>` and `<V2>` are the 2 test versions, `0.0.1-preview.<date>.1` and `0.0.1-preview.<date>.2`, with today's date as `YYYYMMDD`. If `gh release view v<V1> -R ashx-j/Ciel` finds a release, someone else's test left it: raise the last number of both versions until neither exists, and leave that release alone.
- `<I>` is the folder the installer puts the app in. Read it from the registry after the install (step 5).

## Steps

Record PASS, FAIL with the output, or NOT TESTED with the reason for each step.

1. Setup. Check `git --version`, `node --version` (26.13.1, as in `docs/windows-test.md`), `gh auth status`, and that the signed-in account can write to the repository: `gh api repos/ashx-j/Ciel --jq .permissions.push` prints `true`. Clone with `gh repo clone ashx-j/Ciel <R>`, check out `feat/release-feed-desktop`, record `git rev-parse HEAD`, and run `pnpm install` in `<R>`.
2. Before anything changes, record: whether `%USERPROFILE%\.ciel` exists and the newest write time of anything in it, whether `%APPDATA%\Ciel (Beta)` exists, and what listens on ports 3773 and 4773. Check that no Ciel app is installed: `Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*, HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* | Where-Object DisplayName -like 'Ciel*'` prints nothing.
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

5. Point Ciel at the scratch data folder, then install:

   ```
   [Environment]::SetEnvironmentVariable('CIEL_HOME', '<H>', 'User')
   $env:CIEL_HOME = '<H>'
   Start-Process -Wait -FilePath '<R>\release\Ciel-<V1>-x64.exe' -ArgumentList '/S'
   ```

   Read `<I>` from the `InstallLocation` of the uninstall entry whose `DisplayName` starts with `Ciel` (the command in step 2). Record `<I>`, the name of the `.exe` in it, and any SmartScreen or antivirus prompt. The installer is unsigned.

6. Save a release token in `<H>` with the CLI the app bundles. `gh`'s own token works for the test:

   ```
   $env:ELECTRON_RUN_AS_NODE = '1'
   gh auth token | & '<I>\<app exe>' '<I>\resources\server.asar\apps\server\dist\bin.mjs' release-token set --base-dir '<H>'
   Remove-Item Env:ELECTRON_RUN_AS_NODE
   ```

   It prints `Saved.` and `<H>\userdata\secrets\release-feed-token.bin` exists. If the command fails, record the output, then write the file with `gh auth token | Out-File -NoNewline -Encoding ascii '<H>\userdata\secrets\release-feed-token.bin'` (create the folder first) and go on.

7. Start the app from the same PowerShell, so it inherits `CIEL_HOME`, and note its process ID: `$app = Start-Process '<I>\<app exe>' -PassThru`. A window opens. Settings > About shows `<V1>`. `<H>\userdata` has files written in the last minute, nothing in `%USERPROFILE%\.ciel` is newer than in step 2, and nothing new listens on 3773 or 4773. Settings > About shows no update error. Record what it says about updates.
8. Pair the app with a test server on the laptop. Follow "Rules for the laptop" and "Start the laptop's test server" in section 4 of `docs/windows-test.md`, including the port forward, but do not require the laptop's checkout to match your commit: record its commit instead. Then put the pairing link on the clipboard without printing it:

   ```
   ssh <L> bash -l <C>/scripts/link-test-server.sh code | ForEach-Object { "http://127.0.0.1:4960/pair#token=$_" } | Set-Clipboard
   ```

   In the app, add an environment and paste the link. The laptop shows as connected, with its test project. Then clear the clipboard with `Set-Clipboard -Value $null`.

9. Build and publish the second version, as in steps 3 and 4 with `<V2>`.
10. Watch the installed app update. In the app, check for updates (Settings > About, or the app menu). It finds `<V2>`, downloads it, and offers to restart. Restart through the app. The app comes back, and Settings > About shows `<V2>`. `(Get-Item '<I>\<app exe>').VersionInfo.ProductVersion` is `<V2>`. The app still uses `<H>`, as in step 7, and nothing in `%USERPROFILE%\.ciel` changed. The laptop is still listed. Record how long each part took and every prompt you saw. If the app finds no update, record what Settings > About says and the lines that mention updates in the logs under `<H>\userdata\logs`.
11. The message without a token. Close the app, move `<H>\userdata\secrets\release-feed-token.bin` to `<S>`, and start the app again as in step 7. Settings > About says automatic updates need this computer's read-only token and names `ciel release-token set`. Close the app and delete the moved file.

## Cleanup

Do all of it, even after a failure:

1. Close the app. If its process from step 7 or 10 still runs, stop it by its ID after checking its path is under `<I>`.
2. Uninstall silently with the uninstaller in `<I>` (`Uninstall <app name>.exe /S`), and check that the uninstall entry from step 2 is gone.
3. Remove the variable: `[Environment]::SetEnvironmentVariable('CIEL_HOME', $null, 'User')` and `Remove-Item Env:CIEL_HOME`.
4. Run the laptop's `stop` command and stop the port forward, as in "Cleanup" of section 4 of `docs/windows-test.md`.
5. Delete the 2 test releases and their tags: `gh release delete v<V1> --cleanup-tag --yes -R ashx-j/Ciel`, then the same for `<V2>`. `gh release list -R ashx-j/Ciel` no longer lists them.
6. Delete `%APPDATA%\Ciel (Beta)` only if step 2 found no such folder. Then delete `<S>`.
7. Check that nothing listens on the ports your processes used, and that `%USERPROFILE%\.ciel` is as step 2 found it.

## Report

Write the report as your final message:

1. A table of steps 1 to 11 and the cleanup, each with PASS, FAIL or NOT TESTED.
2. For each FAIL: the exact command, the output, and whether it is a Windows-only problem.
3. `<I>`, the app's `.exe` name, the build times, the installer size, and every prompt Windows showed.
4. Anything left behind outside `<S>`.
