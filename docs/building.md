# Building

## How work lands

Every change lands through a pull request on `ashx-j/Ciel`. Ash reviews and merges.

`.github/workflows/ci.yml` runs on every pull request: format, lint, unused code, generated GraphQL operations, typecheck, and every test suite. The `apps/server` suite runs in its own job beside the other checks. No check is required before a merge, so CI only reports.

## Working with subagents

- Keep work going without long pauses. Claude keeps the prompt cache for 1 hour, and an agent resumed after that costs much more.
- A subagent does its own work and starts no subagents, unless its brief says to.
- A subagent that needs several heavy commands runs them as 1 background script and sends 1 final report. Every turn a subagent ends wakes the orchestrator, so a background command per package costs a wake per package.

## Heavy commands

On a machine that has `agent-build`, heavy commands go through it. Across all agents on the machine, it lets 1 build run at a time, or 2 test runs. On a machine without it, run heavy commands one at a time.

- Run a command that only runs tests as `agent-build --tests COMMAND`. It shares the machine with 1 other test run, never runs next to a build, and is capped at 4 GiB of memory.
- Run every type check and build as `agent-build COMMAND`, and every command that mixes one of them with tests. It runs alone.
- The full `apps/server` suite takes 40 to 50 minutes on a 2-core machine, and about 20% longer next to another test run. While working, run the type check and the test files the change touches. CI runs every suite on each pull request.
- The `apps/server` suite needs the pinned Node (see `docs/stack.md`) and a C compiler as `cc` on the PATH. 3 tests in `CodexInstallation.test.ts` compile small launcher programs with it.

## Done means tested

- Test each feature before calling it done.
- Live harness tests use Claude Code and Codex. Verify the other 4 harnesses through the replay tests and leave them alone otherwise.
- The Linux tests do not cover Windows. `docs/windows-test.md` and `docs/windows-release-test.md` are tasks for sessions that Ash runs on a Windows PC. Keep them in step with what the Linux tests check.

## Testing a feature live

A live test drives a server through its own command line, or through the UI in the preview browser (see "The dev runner" below; pair it with a code from `auth pairing create`).

- Start a server from source on a new data folder and a free port. `<scratch>` below is a new entry under `~/.ciel-samples` when the test runs agent turns (see "Kept test threads"), and a scratch folder otherwise. Run the server in the background and note its process ID:
  `cd apps/server && vp env exec --node 26.13.1 node src/bin.ts serve --base-dir <scratch>/home --port <port> --host 127.0.0.1 <project folder>`
- Drive it with the same entry point and the same `--base-dir`: `project add <folder>`, `thread start --provider claudeAgent --model claude-haiku-5-5 --wait --json <folder> "<message>"`, `thread send --wait <thread id> "<message>"`, `thread show <thread id>`, `thread list`. Every command has `--help`.
- An agent in a thread has Ciel's MCP tools, so features without a command, such as delegation, scheduled tasks, and the preview browser, are tested by asking the agent to use the tool and report what it returned.
- `auth session issue --token-only --base-dir <scratch>/home` prints a bearer token for a script that talks to the websocket API. `scripts/server-metrics.ts` shows how to connect.
- Use `claude-haiku-5-5` for agent turns in tests.
- To pair a client or link a second server: `auth pairing create --base-dir <scratch>/home --base-url http://<address>:<port>` prints a pairing code and link. A second server links with `environment link --base-dir <its home> http://<address>:<port> --pairing-code <code> --access full-access`. Linking needs `"linkedEnvironmentsEnabled": true` in `userdata/settings.json` of both data folders. Without `--access full-access` the link is `approval-required`, and a remote agent that writes then waits for an approval only a client UI can give. A link over plain http works only to loopback or a Tailscale address, so link across machines through an SSH port forward. `scripts/link-test-server.sh` starts and removes the far side's test server. It saves the pairing code in the test server's scratch folder, and `link-test-server.sh code` prints it alone, so a caller can pass it on without showing it.
- Stop the server by the process ID that listens on its port. Check its command line first.
- `docs/user/` says how each feature should behave. Its pages describe T3 Code, so never run a `t3` command from them.

## Timing the chat background

`apps/web/scripts/bench-chat-background.ts` times how long the chat background image takes to reach the screen when the built web client loads, and how long the app itself takes. Run it before and after a change to startup or to the chat background, on the same machine.

- Build the web client with `vp run --filter @t3tools/web build`, and start a server on a scratch folder as in "Testing a feature live".
- Serve the build next to that server, from `apps/web`: `CIEL_PORT=<server port> vp preview --port <web port> --host 127.0.0.1 --strictPort`.
- Make a pairing link for the web port with `auth pairing create --base-dir <scratch>/home --base-url http://127.0.0.1:<web port>`.
- From `apps/web`: `node scripts/bench-chat-background.ts --url http://127.0.0.1:<web port>/ --pair-url <link> --out <folder> --label <name>`.

Each run starts a new Chromium process on a warm profile, opens a new thread and records every frame. The script reports when the splash, the app and the image first showed, with no image, with 2 sizes of JPEG and with a PNG. `<folder>/<name>.json` holds the times, and `<folder>/<name>-<scenario>-frames` holds the frames of the median run.

2 sessions on the same build can differ by 40 ms in the app's time. Run each build several times in alternation before reading a smaller difference as real.

## Kept test threads

A test generates the threads it needs with `claude-haiku-5-5`, and those threads are kept. UI work then has real threads to show, since no machine has a live `~/.ciel` to seed a dev database from.

- Each machine keeps them in `~/.ciel-samples`. A test that runs agent turns makes 1 entry there, `~/.ciel-samples/<date>-<what it shows>`, with the server's data folder in `home` and the test project in `project`. Threads store their project's path, so the project stays with them.
- When the test ends, stop the server, leave the entry, and add a row to `~/.ciel-samples/README.md`: the entry, the commit it ran on, and what its threads show, such as "a thread waiting on an approval".
- Before generating threads, read that README and use an entry that already shows what the test needs.
- Never start a server on an existing entry. A server migrates the database it opens, so a branch with a new migration would change the entry for every other branch. Copy it instead, from `apps/server`:
  `vp env exec --node 26.13.1 -- node scripts/migrate-dev-db.ts --base-dir <new data folder> --source ~/.ciel-samples/<entry>/home/userdata/statev2.sqlite`
  The copy takes the 5 most recently updated projects and 10 stopped threads from each, and `--projects` and `--threads-per-project` raise that. For the dev runner, `<new data folder>` is the worktree's `.ciel`, and the copy runs before the first `vp run dev`.
- Do not make an entry from a branch that adds a migration until the branch is merged.
- Nothing prunes `~/.ciel-samples`. Never delete an entry. Tell Ash when the folder passes 1 GB.
- A test that needs an empty server, or that runs no agent turns, uses a scratch folder and removes it.

## The dev runner

The dev runner starts the apps from source:

- `vp run dev` starts the server and the web dev server. Open `http://localhost:<webPort>/`, with the `webPort` the `[dev-runner]` line prints. Vite proxies the server's paths to the server's port.
- `vp run dev:server` starts only the server, and `vp run dev:web` only the web dev server.
- `vp run dev:desktop` starts the web dev server and the desktop app, which starts its own server. It builds the server first and, on Linux, needs `pkg-config` and `libsecret-1-dev` for the browser import helper.

- Web ports start at 9733 and server ports at 24773. T3 Code's dev runner starts at 5733 and 13773, and its worktree offsets reach 3000 higher, so a Ciel dev UI never shares a browser origin or its storage with a T3 Code dev UI and never proxies to a T3 Code dev server.
- The data folder is the worktree's own `.ciel`, or the checkout's `.ciel` outside a worktree. `--home-dir <folder>` picks another one. The runner ignores an inherited `CIEL_HOME`.
- The first start in a worktree seeds its empty database from `~/.ciel`, read-only, when that database is at most 500 MiB. `--no-seed` or `CIEL_DEV_SEED=0` skips it.
- Inside a worktree, both ports move by an offset hashed from the worktree's path. The `[dev-runner]` line prints them. `--port` sets the server port and `--dev-url` the web URL.

## The bundled cielR binary

`build-exe` ships the cielR binary that `apps/server/cielr.lock.json` pins for the build's platform, in `cielr/<platform>-<arch>/` beside `dist-exe/ciel`. The desktop build puts it in `resources/apps/server/cielr/<platform>-<arch>/` of the installed app. When `apps/server/cielr/` holds none of the pinned binaries, the builds and the Linux archive leave cielR out and print a line that says so. When it holds some of them, a missing one, or one whose SHA-256 differs from the lock, stops the build. With `CIELR_RELEASE_DIR` set the builds ask for cielR and fail without it.

- Copy the pinned binaries into `apps/server/cielr/`: set `CIELR_RELEASE_DIR` to a cielR release folder and run `vp run sync:cielr` in `apps/server`.
- Take a new cielR release: run `vp run sync:cielr --update` with the same variable. It checks each binary against the release's `manifest.json`, copies them, and rewrites the lock with the release's version, wire version, commit and hashes. A platform the manifest lists becomes a platform the build can ship.
- `apps/server/cielr/` is not committed.

## Running next to T3 Code

A build machine may also run a live T3 Code, as `t3code.service` on loopback port 3773 with its data under `~/.t3`. Killing it kills its sessions.

- Ciel's default port is 4773 and its data folder is `~/.ciel`. For a test server, pass `--port` and `--base-dir` with a scratch folder anyway.
- Ciel puts its agents in its own systemd slices and caps them the way T3 Code caps its own: 25% of the user's task limit, and memory up to 4 GB below the machine's total. The caps do not add up across the 2 products, so heavy agent work in both at once can exceed what either allows alone.
- Leave T3 Code's process, service, and data untouched. Every `ciel` command refuses `~/.t3` as its data folder and exits with code 1. The dev runner and the dev database scripts refuse both live data folders, `~/.ciel` and `~/.t3`, and their databases, by real path. Two reads of Ciel's own live database are allowed: seeding a dev database from it, and `t3-sqlite-state query`.
- Ciel imports T3 Code's projects on the welcome page, and never its threads. `docs/upstream-sync.md` says how it reads them.
