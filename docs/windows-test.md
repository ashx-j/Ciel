# Testing Ciel on Windows

This is the task for an agent session on a Windows PC. Everything below passes on Linux. `docs/open-questions.md` records what earlier runs on Windows found. Your job is to find what breaks on Windows and report it. Do not fix code.

Read `AGENTS.md` and `docs/building.md` first. `docs/building.md` has a section "Testing a feature live" that shows how to drive a server from the command line.

## Rules

- T3 Code may be installed on this PC. Never touch it: its data folder `%USERPROFILE%\.t3`, port 3773, its service or scheduled task, and its `t3` command.
- Never use Ciel's live data folder `%USERPROFILE%\.ciel` or its default port 4773. A command without `--base-dir` uses the live folder, so every command in this task carries `--base-dir`, and every server gets a port from 4951 to 4969.
- Section 5 runs the desktop app through the dev runner. The runner takes `--home-dir`, not `--base-dir`, and picks its own ports from the scratch folder's path. It refuses `%USERPROFILE%\.ciel` and `%USERPROFILE%\.t3`, and its ports are never 3773 or 4773.
- Never run the `service`, `install`, `uninstall` or `up` commands, and never run anything as administrator.
- Stop only processes you started. Find a server by its port (`Get-NetTCPConnection -LocalPort <port>` gives the owning process ID), check its command line, then stop that process ID. Never stop processes by name.
- Do not edit files in the repo, do not commit, and do not push. Write only in the scratch folder.
- GitHub is read-only: no pushes, comments, or pull request changes.
- Agent turns cost money. Use the model `claude-haiku-5-5` for every agent turn in a test, and keep test prompts short.
- If a step fails, record the exact command and output, try at most 2 other ways, then move on.

## Names used below

- `<S>` is a new scratch folder outside the repo, for example `C:\ciel-test`. Use its full path. The path must contain no space, because the commands below do not quote it.
- `<H>` is `<S>\home`, the data folder of your test server.
- `<P>` is `<S>\project`, the first test project.
- `<L>` is the SSH name of the Linux laptop that section 4 links to, and `<C>` is the full path of the Ciel checkout on it. Whoever starts the run gives both. Without them, mark section 4 NOT TESTED.
- `ciel <command>` means `node src/bin.ts <command>` run from `apps\server` in the clone, with the Node version from the setup. No `ciel` command is installed.

Run every command in PowerShell. The commands are written for it. Git Bash rewrites backslash paths and expands `$` inside double quotes, so if your shell tool is Git Bash, put each command in a `.ps1` file under `<S>`, end the file with `exit $LASTEXITCODE`, and run it with `powershell -NoProfile -ExecutionPolicy Bypass -File '<file>'`. Keep the single quotes. `node` in every command means the Node 26.13.1 binary from the setup.

Every `ciel` command below is written with `--base-dir <H>`. If you write a command of your own, add it.

## 1. Setup

1. Check the tools: `git --version`, `node --version`, `claude --version`, `gh auth status`. Ciel needs Node 26.13.1. If another version is installed, install 26.13.1 next to it without changing the system default (for example with `fnm` or `nvm-windows`, or the zip from nodejs.org unpacked into `<S>`) and use it for every command below. Claude Code must be signed in. `gh` must be signed in. If it is not, ask Ash to sign in. Without it the clone and the pull request check cannot run.
2. Get the code with `gh repo clone ashx-j/Ciel <S>\project-2`, or fetch if that clone exists, and check out `main`, or the branch Ash names for the run. Record `git rev-parse HEAD`.
3. Install pnpm 12.14.0 for that Node (`npm install --global pnpm@12.14.0`, or `corepack` if the Node build has it) and run `pnpm install` in the repo root. Record every warning about a native module that failed to build or download: `node-pty`, `@napi-rs/keyring`, `ffi-rs`, `@ff-labs/fff-node`, `transcribe-cpp`.
4. Make the first test project, a git repository with 1 commit:

   ```
   git init <P>
   git -C <P> commit --allow-empty -m init
   ```

   If git has no user name on this PC, add `-c user.name=test -c user.email=test@example.invalid` after `git` in the commit command. Do not change the global git config.

Run tools from the repo as `pnpm exec vp <command>`.

## 2. Static checks and unit tests

Run each and record the result. A failure here is a finding, not a blocker.

1. `pnpm exec vp run -r typecheck`
2. `pnpm exec vp lint`
3. Tests, one package at a time, with `HOME`, `USERPROFILE`, `TEMP` and `TMP` set to empty folders under `<S>` for the test process, so nothing writes to your real profile or temp folder. The full path of the `TEMP` folder must be 44 characters or shorter, for example `<S>\temp`. A test in `packages\source-control-github` commits files with 180-character names in a folder under `TEMP`. Git refuses a path of 260 characters or more, so with a 45-character `TEMP` 4 of its tests fail. In each of `packages\*`, `scripts`, `oxlint-plugin-t3code` and `apps\server` that has a `test` script, run that script. On Linux every suite passes except 3 tests in `apps\server\src\provider\CodexInstallation.test.ts` that need a C compiler. The server suite takes 35 minutes on a 2-core Linux machine, and about 65 minutes on Ash's PC.

   The preview browser tests need Playwright's headless Chromium. Set `PLAYWRIGHT_BROWSERS_PATH` to `<S>\ms-playwright` for the test process too, and install it there once from `apps\server`: `pnpm exec playwright-core install chromium-headless-shell`.

4. These tests cover the links Ciel makes where Windows refuses a symlink. They must pass also without Developer Mode. Run them with the same 4 variables set, from `apps\server`:

   ```
   pnpm exec vp test run src/fileLinks.test.ts
   pnpm exec vp test run src/workspace/TaskFolders.test.ts -t "Windows refuses|Windows cannot link|fails on Windows"
   pnpm exec vp test run src/provider/Drivers/CodexHomeLayout.test.ts -t "Developer Mode"
   ```

   Record whether Developer Mode is on: `(Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense` prints 1 when it is.

On Windows without Developer Mode every suite passes. Any failure is a finding.

For each failing test record the file, the test name and the first error. Group failures by cause: path separators, drive letters, line endings, file locking, signals and process trees, symlinks, shell differences, missing Unix tools.

## 3. Live tests

Start a server on the scratch data folder and drive it through the command line. On Linux all of these pass. For each check record PASS, FAIL with the output, or NOT TESTED with the reason.

Start the server in the background and keep it running for this section:

```
ciel serve --base-dir <H> --port 4951 --host 127.0.0.1 <P>
```

For example, from `apps\server`, with the output in a log file you can read:

```
$server = Start-Process node -ArgumentList 'src/bin.ts','serve','--base-dir','<H>','--port','4951','--host','127.0.0.1','<P>' -RedirectStandardOutput <S>\serve.log -RedirectStandardError <S>\serve.err.log -WindowStyle Hidden -PassThru
$server.Id
```

Then register the project:

```
ciel project add --base-dir <H> <P>
```

A thread command looks like this. `<project>` is the project's folder:

```
ciel thread start --base-dir <H> --provider claudeAgent --model claude-haiku-5-5 --wait --json <project> "<message>"
ciel thread send --base-dir <H> --wait <thread id> "<message>"
ciel thread show --base-dir <H> <thread id>
```

Some checks ask an agent to call a tool. Start a thread and tell the agent the exact tool and arguments, and to reply with the raw result. Then check the effect yourself: files on disk, `thread list`, `thread show`. When a tool starts another agent (`delegate_task`, `ciel_thread_launch`), tell the agent to pass the provider `claudeAgent` and the model `claude-haiku-5-5`. A test project has no default model, so `ciel_thread_launch` without `modelSelection` is refused.

**Core flow**

1. The `serve` log shows a connection string, a token and a `ciel://` pairing link. `%USERPROFILE%\.ciel` is not created.
2. `project add`, `project rename` and `project remove` work on a second new git repository under `<S>`. Repeat `project add` with a path that contains a space. Each takes `--base-dir <H>`.
3. `thread start` with the message "Reply with exactly the word: pong" returns the reply `pong`.
4. Ask the agent to create a file in the project. The file exists with the right content and line endings.
5. `thread send --wait` to the same thread: the agent remembers the earlier turn. `thread show` and `ciel thread list --base-dir <H> --project <P>` show the thread.
6. Stop the server, start it again with the same command, and check the thread and its messages are still there and the agent still has its context.
7. `ciel auth session issue --base-dir <H> --token-only`, `ciel auth pairing create --base-dir <H>`, `ciel auth pairing list --base-dir <H>`, `ciel auth pairing revoke --base-dir <H> <id>`.
8. `ciel update --base-dir <H>` looks for the newest Stable release of `ashx-j/Ciel`, because the clone's version in `apps\server\package.json` is a Stable one, without `-nightly` or `-preview`. Run `gh release list -R ashx-j/Ciel` first. While every release there is a Pre-release, `ciel update` prints the error `No published stable release was found.` and exits with code 1. If a Stable release newer than the clone exists, it downloads that release into `<H>\runtime\versions\<version>`, prints `Installed Ciel <version>` and a line that the server on port 4951 still runs the old version, and exits with code 0. Either way the clone does not change.
9. Ask an agent to print the names of its environment variables that start with `CIEL_`, `T3CODE_` or `T3_`. No name may start with `T3CODE_`.

**Refusing T3 Code's data folder**

Ciel must refuse to use a folder that belongs to T3 Code. Test this with a fake home only. Never name the real `%USERPROFILE%\.t3` in a command.

Make `<S>\fakehome\.t3\userdata` with a file `marker.txt` in it, and `<S>\fakehome\.t3\projects\repo\.ciel`. For every command in checks 10 to 12, set the environment variables `USERPROFILE` and `HOME` to `<S>\fakehome` for that command only, and put them back afterwards. A changed `USERPROFILE` that stays set would hide the Claude sign-in from later commands. In PowerShell:

```
$old = $env:USERPROFILE, $env:HOME, $env:CIEL_HOME
$env:USERPROFILE = "<S>\fakehome"; $env:HOME = "<S>\fakehome"
try { node src/bin.ts auth pairing list --base-dir <folder>; "exit $LASTEXITCODE" } finally { $env:USERPROFILE, $env:HOME, $env:CIEL_HOME = $old }
```

For the `CIEL_HOME` variant of check 10, also set `$env:CIEL_HOME` on the second line and leave `--base-dir` out.

No server is needed. List the files under `<S>\fakehome\.t3` with sizes and times before and after each command.

10. `ciel auth pairing list --base-dir <S>\fakehome\.t3` fails with exit code 1 and the sentence "Ciel will not use <path> because it belongs to T3 Code." It prints no stack trace, and nothing under `<S>\fakehome\.t3` changes. Repeat with `--base-dir <S>\fakehome\.t3\userdata`, with the same path in other letter case, and with the environment variable `CIEL_HOME` set to `<S>\fakehome\.t3` and no `--base-dir`.
11. Make a directory junction that points at the fake T3 Code folder: `New-Item -ItemType Junction -Path <S>\fakehome\link -Target <S>\fakehome\.t3`. `ciel auth pairing list --base-dir <S>\fakehome\link` is refused the same way.
12. `ciel auth pairing list --base-dir <S>\fakehome\.t3\projects\repo\.ciel` is not refused. It creates files only under that `.ciel` folder.

**Starting without a client**

13. Start a second server with the bare command, in the background: `ciel --base-dir <S>\bare\home --port 4953 --host 127.0.0.1 <S>\bare\project`, where `<S>\bare\project` is a new git repository with 1 commit. No browser window opens. The log prints a connection string, a token and a pairing URL. `ciel thread list --base-dir <S>\bare\home --project <S>\bare\project` works, which shows the project was registered. Stop this server by its port.

**Worktrees and several repositories**

14. `ciel thread start --base-dir <H> --worktree <default branch> --branch test/wt-one ...` in `<P>`: the agent works in a worktree under `<H>\worktrees`, on that branch, and a file it creates is in the worktree and not in the project folder. `<default branch>` is what `git -C <P> branch --show-current` prints.
15. Make a folder `<S>\multi` that is not a repository and contains 2 repositories, each made like `<P>` with 1 commit. `project add` works, an agent asked to call `ciel_project_read` lists both, an agent can edit a file in each, and a worktree thread gets a folder with a worktree per repository on the thread's branch. Start it like check 14, with the default branch of the 2 repositories. The thread's folder is `<H>\worktrees\multi\<branch>-<hash>`, with `/` in the branch name written as `-`. Then put a file `AGENTS.md` with 1 line of text and a folder `notes` with 1 file into `<S>\multi`, next to the 2 repositories, and start a second worktree thread on a new branch. The thread starts, and its folder under `<H>\worktrees` holds `AGENTS.md` with the same text and `notes` with its file. Record what each of the 2 is with `(Get-Item <path>).LinkType`. Where Windows refuses symlinks, which is without Developer Mode in a shell that is not elevated, it prints `HardLink` for the file and `Junction` for the folder. Otherwise it prints `SymbolicLink` for both. Then remove that thread's folder. Wait 2 minutes after the thread's last turn first, because its agent process keeps the folder as its working directory until the session goes idle, and Windows does not remove a folder a process works in. With a websocket client like the one in check 22, call the method `vcs.removeWorktree` with the input `{ "cwd": "<S>\\multi", "path": "<the thread's folder>", "force": false }`. In a JavaScript string every backslash of a path is doubled, for example `"C:\\ciel-test\\multi"`. If the answer says the folder was kept, wait 2 more minutes and call the method once more. The thread's folder is gone, and `<S>\multi\AGENTS.md` and the file in `<S>\multi\notes` still exist with their text.

**Orchestration tools**

16. Ask an agent to call `delegate_task` with a task that creates a file, target model `claude-haiku-5-5`. The file appears, and `task_status` reports the task completed.
17. Ask an agent to delegate a task that runs `python -c "import time; time.sleep(100)"` (or `powershell -Command "Start-Sleep 100"`), then to call `task_cancel`. The child stops, and the sleeping process is gone within 30 seconds. On Windows this checks that Ciel kills the whole process tree.
18. Ask an agent to call `ciel_thread_launch`, `ciel_thread_send` to another thread, `ciel_thread_list` and `ciel_thread_read`.
19. Ask an agent to call `schedule_task` with a one-time schedule 90 seconds ahead, bound to its thread. The thread gets a new run at that time.

**Preview browser, renders, terminals**

20. Serve a small HTML page from `<S>` on a local port. Ask an agent to call `preview_open` on it and `preview_snapshot`, and to report the page title from the tool result. The first call downloads a headless Chrome into `<H>\tools`. Record how long it takes and any SmartScreen, antivirus or firewall prompt.
21. Ask an agent to call `html_preview` and `html_render` with a small HTML document.
22. Terminals: write a small Node script in `<S>`, modelled on the websocket client in `scripts\server-metrics.ts`. A script under `<S>` cannot import the repo's packages, and it needs none: Node 26 has `fetch` and `WebSocket` built in. It gets a ticket from `POST /api/auth/websocket-ticket` with the bearer token from `ciel auth session issue --base-dir <H> --token-only`, connects to `ws://127.0.0.1:4951/ws?orchestrationProtocol=2&wsTicket=<ticket>`, and uses the `terminal.open`, `terminal.attach`, `terminal.write` and `terminal.close` methods. Open a terminal in the project folder, write `echo terminal-ok`, and read the output back. Record which shell Windows gave it. Each request is 1 JSON text frame, `{ "_tag": "Request", "id": "1", "tag": "<method>", "payload": { <the input> }, "headers": [] }`, and a call that returns once answers `{ "_tag": "Exit", "requestId": "1", "exit": { "_tag": "Success", "value": ... } }`.

**Source control**

23. Needs the `gh` sign-in from the setup. With the clone of `ashx-j/Ciel` as a project (`ciel project add --base-dir <H> <clone>`), ask an agent to call `link_pull_request` with the URL of pull request 3, then `list_thread_pull_requests`. The list shows the pull request with its state and title. Linking stores a reference in Ciel and changes nothing on GitHub.

**Stopping and waiting**

24. Start a thread without `--wait` that runs the 100-second sleep command. From a second thread, ask its agent to call `ciel_thread_interrupt` on the first. The first thread stops and the sleeping process is gone.
25. Start a thread with `--wait` whose message tells the agent to ask a question with its question tool. The command exits with code 2 and `thread show` says the thread waits for an answer.
26. Start a thread with `--wait` whose message tells the agent to run 1 PowerShell command, `$p = Start-Process -WindowStyle Hidden node -ArgumentList '-e','setInterval(()=>{},1000)' -PassThru; $p.Id`, leave that process running, and reply with its process ID. The shell that started it exits at once, so the process has no parent. Leave the server running and send the thread nothing more. Within 4 minutes of the turn's end the session goes idle, Ciel ends it, and that `node` process is gone: `Get-Process -Id <pid>` finds nothing. Record the time it disappeared. If it still runs after 5 minutes, record that and stop it by its process ID.

## 4. Linking the PC to the laptop

This is the real cross-machine path: a Ciel server on the PC links to a Ciel server on a Linux laptop, `<L>`, and agents on the PC work there.

Ciel refuses to link over plain http unless the address is this machine's loopback or a Tailscale address. So the PC reaches the laptop's test server through an SSH port forward, and the laptop's server listens on loopback only.

### Rules for the laptop

- The laptop may run a live T3 Code. On the laptop, run only the commands written in this section. Run nothing else there.
- `ssh <L>` must work without a prompt. If it asks for a password or fails, mark this section NOT TESTED and say why.
- The laptop's checkout must be the commit you test. `ssh <L> git -C <C> rev-parse HEAD` must print the same commit as your clone. If it differs, mark this section NOT TESTED. Do not change the laptop's checkout.

### Start the laptop's test server

First check that port 4960 on the PC is free: `Get-NetTCPConnection -LocalPort 4960 -ErrorAction SilentlyContinue` must print nothing. If it prints a connection, mark this section NOT TESTED.

`scripts/link-test-server.sh` in the repo does the laptop's part. It makes a new scratch folder under `~/.cache/ciel-link-test` on the laptop, starts a server on `127.0.0.1:4960`, registers a test project, and saves a pairing code in that folder without printing it:

```
ssh <L> bash -l <C>/scripts/link-test-server.sh start
```

If `start` fails, it prints the end of the server's log and tells you to run `stop`. Run the `stop` command from "Cleanup", report both outputs, and mark this section NOT TESTED.

The pairing code carries every standard scope, and the PC chooses the access level when it links. It is a credential, so never print it. The link commands below read it with `(ssh <L> bash -l <C>/scripts/link-test-server.sh code)` inside the same command.

Then open the port forward on the PC, in the background, and note its process ID. With `ExitOnForwardFailure`, ssh exits when it cannot open the forward. Check that the process is still running after 5 seconds. If it has exited, run the `stop` command from "Cleanup", report, and mark this section NOT TESTED:

```
$forward = Start-Process ssh -ArgumentList '-N','-o','ExitOnForwardFailure=yes','-L','4960:127.0.0.1:4960','<L>' -WindowStyle Hidden -PassThru
$forward.Id
```

`http://127.0.0.1:4960` on the PC is now the laptop's test server.

### On the PC

The PC's test server from section 3 must be running. Add `"linkedEnvironmentsEnabled": true` to `<H>\userdata\settings.json`. The file must be UTF-8, and Windows PowerShell's `>` writes UTF-16, so use Node. On Linux the server picks the setting up without a restart:

```
node -e "const fs=require('fs');const f=process.argv[1];let j={};try{j=JSON.parse(fs.readFileSync(f,'utf8'))}catch{};j.linkedEnvironmentsEnabled=true;fs.writeFileSync(f,JSON.stringify(j,null,2))" <H>\userdata\settings.json
```

27. Link with full access. Without `--access full-access` the link is `approval-required`, and a remote agent that writes a file then waits for an approval that only a client UI can give:

    ```
    ciel environment link --base-dir <H> http://127.0.0.1:4960 --pairing-code (ssh <L> bash -l <C>/scripts/link-test-server.sh code) --access full-access
    ```

    It prints a line that starts with `Linked <laptop's name> (<environment ID>) with full-access access`.

28. `ciel environment list --base-dir <H>` shows the laptop as reachable with access `full-access`. An agent on the PC asked to call `ciel_environment_links` sees it, with its environment ID.
29. An agent on the PC calls `ciel_project_list` with the laptop's environment ID and gets the laptop's project.
30. An agent on the PC calls `ciel_thread_launch` with the laptop's environment ID, the laptop's project ID, `modelSelection` for `claudeAgent` and `claude-haiku-5-5`, and the message "Create a file remote.txt containing from-pc and reply done." Then `ssh <L> bash -l <C>/scripts/link-test-server.sh files` lists `remote.txt` with the content `from-pc`. If the remote thread waits for an approval instead, record the PC thread's `thread show` output and the output of `environment list`.
31. An agent on the PC calls `delegate_task` with `target.environmentId` and `target.projectId` of the laptop, the model `claude-haiku-5-5`, and a task that creates a second file, then `task_status`. The task completes, its child thread lives on the laptop, and the `files` command lists the second file.
32. `ciel environment unlink --base-dir <H> <laptop environment ID>` prints that it forgot the environment. Then the same `ciel_project_list` call is refused.
33. Plain http to a network address is refused: `ciel environment link --base-dir <H> http://192.0.2.10:4960 --pairing-code (ssh <L> bash -l <C>/scripts/link-test-server.sh code) --access full-access` fails with a sentence that says the address is plain http. Nothing listens there, and the refusal comes before any connection.

### Cleanup

Stop the laptop's test server and remove its scratch folder, then stop the port forward by its process ID:

```
ssh <L> bash -l <C>/scripts/link-test-server.sh stop
```

It prints "Stopped the test server and removed" with the folder. If it prints anything else, report the output and do not try another way on the laptop.

## 5. The desktop app

The desktop app runs from the clone in development mode. It starts the web dev server and its own Ciel server, on folders and ports that are Ciel's, never T3 Code's. Its Electron profile is the folder `ciel-dev` in the folder that the environment variable `APPDATA` names. This test sets `APPDATA` to `<S>\appdata` for the dev runner only, so the app starts with a new profile and leaves `%APPDATA%\ciel-dev` alone. `<S>\appdata` must not exist before step 34. If an earlier run left it, use a new folder name in its place everywhere below.

34. First save the time and the names at the top 2 levels of T3 Code's and Ciel's live folders to a file. Step 35 reads them back, so it can run in another shell:

    ```
    $live = "$env:USERPROFILE\.t3", "$env:USERPROFILE\.t3\userdata", "$env:USERPROFILE\.ciel", "$env:USERPROFILE\.ciel\userdata"
    $startFiles = 'server-runtime.json', 'server-owner.sqlite-journal', 'shell-environment-cache.json'
    $names = @(Get-ChildItem $live -Force -ErrorAction SilentlyContinue | Where-Object Name -notin $startFiles | ForEach-Object FullName)
    @{ t0 = Get-Date; live = $live; startFiles = $startFiles; names = $names } | Export-Clixml <S>\step34.xml
    ```

    Then, from the repo root, start the app on a scratch data folder and a new Electron profile, and leave it running. Run the 2 lines below as 1 command, in a PowerShell process that runs nothing else. Other tools, such as `gh`, keep their sign-in under the real `APPDATA`.

    ```
    $env:APPDATA = "<S>\appdata"
    pnpm exec node scripts/dev-runner.ts dev:desktop --home-dir <S>\desktop-home
    ```

    It builds the server first. The `[dev-runner]` line prints the ports. A window whose title starts with Ciel opens with Ciel's logo in the sidebar. If no window opens, record the output.

35. While it runs: `Get-NetTCPConnection -State Listen` shows nothing new on 3773 or 4773, `<S>\desktop-home` has a `userdata` folder, and `<S>\appdata\ciel-dev` exists. The app also wrote nothing into `%USERPROFILE%\.t3` or `%USERPROFILE%\.ciel`. A running T3 Code or live Ciel writes into its folder all the time, so check names and 3 startup files instead of the time of every file. Both of these commands print nothing:

    ```
    $s = Import-Clixml <S>\step34.xml
    Compare-Object @($s.names) @(Get-ChildItem $s.live -Force -ErrorAction SilentlyContinue | Where-Object Name -notin $s.startFiles | ForEach-Object FullName)
    Get-ChildItem ($s.live -like '*\userdata') -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -in $s.startFiles -and $_.LastWriteTime -gt $s.t0 } | ForEach-Object FullName
    ```

    The first command shows a file or folder that appeared or went away at those 2 levels. It leaves out the 3 startup files, because a live server removes 2 of them when it stops. The second command shows a startup file that changed after step 34. A server writes `server-runtime.json` and `server-owner.sqlite-journal` when it starts. A desktop app writes `shell-environment-cache.json` when it starts. So a test app that used one of these folders changes at least 1 of them.

    If the second command prints a file, check whether T3 Code or the live Ciel started again after step 34:

    ```
    Get-Process 'T3 Code*', 'Ciel*' -ErrorAction SilentlyContinue | Where-Object StartTime -gt $s.t0 | Select-Object ProcessName, StartTime
    ```

    If it lists a process, that app wrote the file. Record it and mark this part NOT TESTED. If it lists nothing, the step fails. A live server that runs as a service has another process name. If one runs, compare its start time with `$s.t0` too.

36. The window opens on the Welcome flow. Its first page lists the agents and its sun turns bright once Claude shows Ready. Select Continue: the page slides out to the left and "Add your other machines" slides in, with a field for an SSH name. Select Skip for now, and on "Add your first project" select Add a project and add `<P>`. A new thread opens with the heading "Starting a thread in project". Then start a thread on Claude Haiku 5.5 with permissions set to Supervised, and send: "Call the orchestrator_capabilities tool once and tell me how many providers it lists. Then run the shell command: echo hello > hello.txt". An approval for the command appears. Approve it. The turn ends with an answer, and `<P>\hello.txt` exists.
37. Expand the turn's work log. The row "Got orchestration capabilities" shows Ciel's logo, not T3's.
38. Settings > About says "Ciel is an unofficial fork of T3 Code and is not affiliated with T3 Tools Inc.", and no page you open says "T3 Code" except that sentence. A linked environment's revoke button may say "T3 Code · …", the name the server gives link sessions. This test has none.
39. The taskbar icon and the window icon are Ciel's logo, sharp at the PC's display scaling.
40. Copy the folder `packages\plugin-sdk\fixtures\desktop-commands` from the clone to `<S>\desktop-home\userdata\plugins\desktop-commands`. Open Settings > Plugins and turn on "Desktop commands". Within 10 seconds Ciel's icon shows in the notification area, perhaps in the hidden icons behind the ^ arrow, and 2 warning toasts appear: "CmdOrCtrl+Shift+Y is taken", which names Desktop commands' "Ping" as the holder, and "F needs a modifier key". The app shows each of these toasts once per Electron profile, and records the ones it showed in the profile's local storage under the key `ciel:plugin-shortcut-refusals:v1`. A profile that showed them before shows nothing here, which is why step 34 starts a new profile.
41. Right-click the tray icon. The menu lists "Ping", "Ping again", a line, and "Show" with the app's name. Click "Ping": Ciel comes to the front and shows a "Pinged" toast. Then minimize Ciel and left-click the tray icon once. Record what the left click does. Nothing happening is the expected result.
42. Open Notepad beside Ciel so both show, click into Notepad and press Ctrl+Shift+Y. Ciel shows a "Pinged" toast, and Notepad keeps the focus. Type F in Notepad: the letter appears and Ciel does nothing.
43. Back in Ciel, reload the window with Ctrl+R. The tray icon stays through the reload, and the 2 toasts from step 40 do not show again. Ctrl+Shift+Y in Notepad still shows "Pinged".
44. In Settings > Plugins, turn "Desktop commands" off. The tray icon goes away within 5 seconds, and Ctrl+Shift+Y in Notepad no longer makes Ciel show a toast. Turn it on again: the tray icon comes back and no toast from step 40 shows again.
45. Before you close the window, record the server's process ID with `$server = (Get-NetTCPConnection -LocalPort <server port from step 34> -State Listen).OwningProcess`, and check that `<S>\desktop-home\userdata\server-runtime.json` exists. Close the window. Within 10 seconds the tray icon is gone, nothing listens on the server port, `Get-Process -Id $server` finds nothing, `Get-CimInstance Win32_Process -Filter "ParentProcessId=$server"` lists no process the server started, and `server-runtime.json` is gone. A file still there means the app ended the server without letting it run its shutdown. Then stop the dev runner with Ctrl+C and check that the web port is free too.
46. Start a server on the same data folder, in the background, from `apps\server`:

    ```
    $attached = Start-Process node -ArgumentList 'src/bin.ts','serve','--base-dir','<S>\desktop-home','--port','4954','--host','127.0.0.1' -RedirectStandardOutput <S>\attached.log -RedirectStandardError <S>\attached.err.log -WindowStyle Hidden -PassThru
    ```

    Closing the window in step 45 may leave `<S>\desktop-home\userdata\server-runtime.json` behind with the old server's process ID and port, so wait for the new server to answer instead:

    ```
    $deadline = (Get-Date).AddMinutes(2)
    do { Start-Sleep 1; $up = try { (Invoke-WebRequest http://127.0.0.1:4954/.well-known/t3/environment -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false } } until ($up -or (Get-Date) -gt $deadline)
    $up
    ```

    If it prints `False`, record `<S>\attached.err.log` and mark steps 46 and 47 FAIL. When it prints `True`, start the dev runner again with the 2 lines from step 34 that set `APPDATA` and run it. The window opens and shows the thread from step 36. Nothing listens on the dev runner's server port, and `<S>\desktop-home\userdata\logs\desktop.trace.ndjson` contains "bootstrap attached to the server owning the Ciel home".

47. Close the window and stop the dev runner. The server from step 46 still runs, and `Invoke-WebRequest http://127.0.0.1:4954/.well-known/t3/environment` answers 200. Then stop it with `Stop-Process -Id $attached.Id`.

48. Start a server that accepts connections from the network, in the background, from `apps\server`. Record any Windows Firewall or antivirus prompt it causes, and allow private networks only:

    ```
    $lan = Start-Process node -ArgumentList 'src/bin.ts','serve','--base-dir','<S>\lan\home','--port','4955','--lan','<P>' -RedirectStandardOutput <S>\lan.log -RedirectStandardError <S>\lan.err.log -WindowStyle Hidden -PassThru
    ```

    Once `Invoke-WebRequest http://127.0.0.1:4955/.well-known/t3/environment` answers 200, start the dev runner again with the 2 lines from step 34. In Settings > Environments, open Add environment and select "Find servers on this network". Within 5 seconds it lists the PC's name with a LAN address and port 4955. Select it: the Host field fills with that address and the Pairing code field gets the focus. Run `ciel auth pairing create --base-dir <S>\lan\home`, type the code it prints, and select Add environment. The environment connects. Close the window, stop the dev runner, and stop the server with `Stop-Process -Id $lan.Id`.

If you cannot see the screen, take a screenshot after each step and describe it in the report.

## 6. Report

Write the report as your final message:

1. A table of checks 1 to 48 from sections 3, 4 and 5, each with PASS, FAIL or NOT TESTED.
2. For each FAIL: the exact command, the output, and whether it is a Windows-only problem. Say how you know.
3. The static check and unit test results from section 2, with failures grouped by cause.
4. Anything that surprised you: prompts from Windows, slow steps, text that still says "T3 Code" where a user or agent sees it, files left behind outside the scratch folder.
5. What you could not test and why.

Then stop every server you started and confirm none of your ports still listens.
