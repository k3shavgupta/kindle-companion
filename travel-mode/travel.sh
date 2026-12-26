#!/bin/sh
# Tailscale on the Kindle while KOReader is open. Setup: docs/6-away-from-home.md
# Run on Kindle. Only the local reader can reach this single-destination relay.
set -eu
umask 077
base=/mnt/us/aviato
run=/tmp/aviato-reader
state=/var/local/aviato-reader
export GOMAXPROCS=1 GOMEMLIMIT=52MiB GOGC=50
export HOME="$run"
cd "$base"
mkdir -p "$run" "$state"
chmod 700 "$run" "$state"
socket="$run/tailscaled.sock"
cli="$base/bin/tailscale"
daemon="$base/bin/tailscaled"
alive() {
    [ -s "$run/$1.pid" ] || return 1
    p=$(cat "$run/$1.pid")
    case "$p" in ''|*[!0-9]*) return 1;; esac
    [ -f "/proc/$p/cmdline" ] && tr '\000' '\n' < "/proc/$p/cmdline" 2>/dev/null | grep -Fqx "$2"
}
# True while this is still the newest start. A later start or a stop takes over.
current() { [ "$(cat "$run/starter" 2>/dev/null)" = "$$" ]; }
# A stopped process needs a few seconds to shut down. Wait for it (force it after 20 s),
# so a quick KOReader restart doesn't mistake the dying one for a running one.
wait_old() {
    n=0
    while alive "$1.old" "$2"; do
        current || exit 0
        if [ "$n" -eq 20 ]; then kill -9 "$(cat "$run/$1.old.pid")" 2>/dev/null || true; fi
        [ "$n" -lt 25 ] || exit 1
        sleep 1; n=$((n+1))
    done
    rm -f "$run/$1.old.pid"
}
# Tell a process to stop and remember it as "old" for the next start.
retire() {
    if alive "$1" "$2"; then
        mv "$run/$1.pid" "$run/$1.old.pid"
        kill "$(cat "$run/$1.old.pid")" 2>/dev/null || true
    fi
}
start() {
    echo $$ > "$run/starter"
    wait_old relay "$cli"
    wait_old daemon "$daemon"
    current || exit 0
    if ! alive daemon "$daemon"; then
        rm -f "$socket"
        nohup "$daemon" --tun=userspace-networking --socket="$socket" --state="$state/state" \
            --statedir="$run" --no-logs-no-support </dev/null >/dev/null 2>&1 &
        echo $! > "$run/daemon.pid"
    fi
    i=0
    while [ ! -S "$socket" ] && [ "$i" -lt 15 ]; do sleep 1; i=$((i+1)); done
    [ -S "$socket" ] || exit 1
    current || exit 0
    if ! alive relay "$cli"; then
        host=$(cat "$base/host")
        case "$host" in 100.*) ;; *) exit 1;; esac
        nohup busybox tcpsvd -E -c 3 127.0.0.1 18787 "$cli" --socket="$socket" nc "$host" 8787 </dev/null >/dev/null 2>&1 &
        echo $! > "$run/relay.pid"
    fi
}
case "${1:-start}" in
    start) start ;;
    login)
        start
        exec "$cli" --socket="$socket" up --hostname=kindle --shields-up \
            --accept-dns=false --accept-routes=false --ssh=false --netfilter-mode=off --timeout=10m
        ;;
    stop)
        rm -f "$run/starter"
        retire relay "$cli"
        retire daemon "$daemon"
        ;;
    status) exec "$cli" --socket="$socket" status --json ;;
    *) exit 2 ;;
esac
