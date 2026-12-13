#!/usr/bin/env bash
# The laptop side of the linking checks in docs/windows-test.md: a Ciel test server on loopback
# port 4960 with scratch data, started and removed over SSH from the PC.
#   start   make a scratch folder, start the server, register its project, save a pairing code
#   code    print the pairing code alone, for a command to capture without showing it
#   files   list the test project's files with their contents
#   stop    stop the server this script started and remove its scratch folder
set -euo pipefail

PORT=4960
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
NODE=${CIEL_TEST_NODE:-$HOME/.local/share/vite-plus/js_runtime/node/26.13.1/bin/node}
# Scratch data and the state file live in the user's own folder on disk. /tmp is small, is wiped
# at boot, and anyone can plant a file there.
BASE=${XDG_CACHE_HOME:-$HOME/.cache}/ciel-link-test
# Remembers the scratch folder and the server's process ID between calls, so `stop` touches only
# what `start` made.
STATE=$BASE/state

ciel() {
  (cd "$REPO/apps/server" && "$NODE" src/bin.ts "$@")
}

port_in_use() {
  [[ -n $(ss -Hltn "sport = :$PORT") ]]
}

# Sets `dir` and `pid` from the state file, and refuses a folder this script could not have made.
read_state() {
  [[ -f $STATE && -O $STATE ]] || { echo "No test server was started here." >&2; exit 1; }
  { read -r dir || dir=; read -r pid || pid=; } < "$STATE"
  # A `start` that died before it made its folder left only the claim.
  [[ -n $dir ]] || { rm -f -- "$STATE"; echo "No test server was started here." >&2; exit 1; }
  [[ $dir =~ ^"$BASE"/run\.[A-Za-z0-9]{6}$ ]] || {
    echo "The recorded scratch folder '$dir' is not one this script made. Nothing was changed." >&2
    exit 1
  }
  # The folder is gone, for example removed by hand: drop the record, and the server if it runs.
  if [[ ! -e $dir && ! -L $dir ]]; then
    stop_server || { echo "The server (pid $pid) did not stop. The record is kept. Run stop again." >&2; exit 1; }
    rm -f -- "$STATE"
    echo "The scratch folder $dir no longer exists. The record of it is removed." >&2
    exit 1
  fi
  [[ -d $dir && ! -L $dir && -O $dir ]] || {
    echo "The recorded scratch folder '$dir' is not one this script made. Nothing was changed." >&2
    exit 1
  }
}

# Stops this run's server: asks it to exit, waits, then forces it. Fails if it is still alive.
stop_server() {
  server_alive || return 0
  kill "$pid" || true
  for _ in $(seq 30); do
    server_alive || return 0
    sleep 1
  done
  server_alive || return 0
  kill -KILL "$pid" || true
  sleep 1
  ! server_alive
}

# Whether `pid` is still the server that `start` put on this run's data folder.
server_alive() {
  [[ $pid =~ ^[0-9]+$ && -r /proc/$pid/cmdline ]] &&
    tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qF -- "--base-dir $dir/home"
}

case ${1:-} in
  start)
    [[ -x $NODE ]] || { echo "Node 26.13.1 was not found at $NODE. Set CIEL_TEST_NODE." >&2; exit 1; }
    if port_in_use; then
      echo "Port $PORT is in use. If an earlier run was not stopped, run: $0 stop" >&2
      exit 1
    fi
    mkdir -p "$BASE"
    # noclobber makes the claim atomic, so 2 runs at once cannot both start.
    (set -C && : > "$STATE") 2> /dev/null || {
      echo "An earlier run was not stopped. Run: $0 stop" >&2
      exit 1
    }
    dir=$(mktemp -d "$BASE/run.XXXXXX")
    echo "$dir" > "$STATE"
    # The server's log holds its startup pairing code and QR, so only its error lines are shown.
    fail() {
      echo "$1 Run: $0 stop" >&2
      echo "Error lines of $dir/serve.log, without lines about tokens or pairing:" >&2
      grep -iE 'error|fail|refus' "$dir/serve.log" | grep -viE 'token|pair' | tail -n 20 >&2 || true
      exit 1
    }
    mkdir -p "$dir/home/userdata" "$dir/project"
    git -C "$dir/project" init -q
    git -C "$dir/project" -c user.name=test -c user.email=test@example.invalid \
      -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q --allow-empty -m init
    echo '{ "linkedEnvironmentsEnabled": true }' > "$dir/home/userdata/settings.json"
    # Detached, with no handle on this script's output, so the SSH command that started it returns.
    # `exec` keeps the process ID, which `stop` uses.
    (cd "$REPO/apps/server" && exec setsid nohup "$NODE" src/bin.ts serve --base-dir "$dir/home" \
      --port "$PORT" --host 127.0.0.1 "$dir/project") > "$dir/serve.log" 2>&1 < /dev/null &
    pid=$!
    printf '%s\n%s\n' "$dir" "$pid" > "$STATE"
    for _ in $(seq 90); do
      port_in_use && break
      kill -0 "$pid" 2> /dev/null || fail "The server exited before it listened."
      sleep 2
    done
    port_in_use || fail "The server did not listen within 180 seconds."
    ciel project add --base-dir "$dir/home" "$dir/project" || fail "project add failed."
    # The code stays out of this output, which ends up in the caller's transcript.
    (umask 077 && ciel auth pairing create --base-dir "$dir/home" --ttl 30m --json > "$dir/pairing.json") ||
      fail "auth pairing create failed."
    # A parse error would echo the input, code included, so it gets a fixed message instead.
    (umask 077 && "$NODE" -e 'const fs = require("fs");
      let code;
      try { code = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).credential; } catch {}
      if (typeof code !== "string" || code === "") { console.error("No pairing code in the output."); process.exit(1); }
      fs.writeFileSync(process.argv[2], code);' \
      "$dir/pairing.json" "$dir/pairing-code") || fail "Reading the pairing code failed."
    rm -f -- "$dir/pairing.json"
    echo "Pairing code saved. It is good for 30 minutes and 1 link. Print it with: $0 code"
    echo "Scratch folder: $dir"
    echo "Project folder: $dir/project"
    ;;
  code)
    # Only reads: read_state would drop the claim of a start still in progress.
    [[ -f $STATE && -O $STATE ]] || { echo "No test server was started here." >&2; exit 1; }
    { read -r dir || dir=; } < "$STATE"
    [[ $dir =~ ^"$BASE"/run\.[A-Za-z0-9]{6}$ && -f $dir/pairing-code && ! -L $dir/pairing-code ]] || {
      echo "No pairing code is saved yet. Wait for start to finish." >&2
      exit 1
    }
    cat -- "$dir/pairing-code"
    ;;
  files)
    read_state
    for file in "$dir/project"/*; do
      if [[ -f $file ]]; then echo "$file: $(< "$file")"; fi
    done
    ;;
  stop)
    read_state
    stop_server || { echo "The server (pid $pid) did not stop. Nothing was removed." >&2; exit 1; }
    rm -rf -- "$dir"
    rm -f -- "$STATE"
    echo "Stopped the test server and removed $dir."
    ;;
  *)
    echo "Usage: $0 start|code|files|stop" >&2
    exit 2
    ;;
esac
