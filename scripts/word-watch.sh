#!/usr/bin/env bash
# GRETTA — lightweight macOS Microsoft Word process lifecycle watcher (`scripts/word-watch.sh`).
#
# Invoked by `~/Library/LaunchAgents/com.gretta.local.plist`. Runs with zero
# Node.js processes while Microsoft Word is closed (~1 MB bash RSS), starts
# `scripts/serve-local.mjs` (:3000 + :11435 + :11436) automatically as soon as
# Word opens, and terminates it cleanly once Word stays closed past the grace
# window.
#
# Usage:
#   /bin/bash scripts/word-watch.sh [<nodePath>] [<serveScript>] [serveArgs...]
#
# Environment overrides (useful for fast deterministic tests):
#   GRETTA_WATCH_POLL_SEC          Poll interval in seconds (default: 2)
#   GRETTA_WATCH_STOP_GRACE_SEC    Seconds Word must stay closed before shutdown (default: 6)
#   GRETTA_WATCH_KILL_TIMEOUT_SEC  Seconds to wait after SIGTERM before SIGKILL (default: 5)
#   GRETTA_WORD_PROCESS_NAME       Exact process name for `pgrep -x` (default: "Microsoft Word")
#   GRETTA_STATE_DIR               Directory for watcher.pid & daemon.pid (default: "$HOME/.gretta")

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

NODE_BIN="${1:-}"
if [ "$#" -gt 0 ]; then
  shift
fi
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node 2>/dev/null || true)"
fi

SERVE_SCRIPT="${1:-}"
if [ "$#" -gt 0 ]; then
  shift
fi
if [ -z "$SERVE_SCRIPT" ]; then
  SERVE_SCRIPT="${SCRIPT_DIR}/serve-local.mjs"
fi

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  printf '%s [ERROR] [watcher] Node binary not found or not executable: %s\n' \
    "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "${NODE_BIN:-<empty>}" >&2
  exit 1
fi

if [ ! -f "$SERVE_SCRIPT" ]; then
  printf '%s [ERROR] [watcher] Serve script not found: %s\n' \
    "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$SERVE_SCRIPT" >&2
  exit 1
fi

POLL_SEC="${GRETTA_WATCH_POLL_SEC:-2}"
STOP_GRACE_SEC="${GRETTA_WATCH_STOP_GRACE_SEC:-6}"
KILL_TIMEOUT_SEC="${GRETTA_WATCH_KILL_TIMEOUT_SEC:-5}"
WORD_PROCESS_NAME="${GRETTA_WORD_PROCESS_NAME:-Microsoft Word}"
STATE_DIR="${GRETTA_STATE_DIR:-${HOME}/.gretta}"
export GRETTA_STATE_DIR="$STATE_DIR"

mkdir -p "$STATE_DIR"

WATCHER_PID_FILE="${STATE_DIR}/watcher.pid"
DAEMON_PID_FILE="${STATE_DIR}/daemon.pid"

# Converts a non-negative decimal second value (e.g. "2", "0.1", "0.25") to
# integer milliseconds using pure Bash 3.2 string slicing + base-10 arithmetic.
sec_to_ms() {
  local raw="$1"
  local fallback_ms="$2"
  case "$raw" in
    ""|"."|*[!0-9.]*|*.*.*)
      printf '%s' "$fallback_ms"
      return
      ;;
  esac
  local whole="${raw%%.*}"
  local frac=""
  if [ "$whole" != "$raw" ]; then
    frac="${raw#*.}"
  fi
  [ -z "$whole" ] && whole="0"
  frac="${frac}000"
  frac="${frac:0:3}"
  printf '%s' "$(( 10#$whole * 1000 + 10#$frac ))"
}

POLL_MS="$(sec_to_ms "$POLL_SEC" 2000)"
if [ "$POLL_MS" -le 0 ]; then
  POLL_MS=100
  POLL_SEC="0.1"
fi
GRACE_MS="$(sec_to_ms "$STOP_GRACE_SEC" 6000)"
KILL_TIMEOUT_MS="$(sec_to_ms "$KILL_TIMEOUT_SEC" 5000)"
if [ "$KILL_TIMEOUT_MS" -le 0 ]; then
  KILL_TIMEOUT_MS=100
fi

log_info() {
  printf '%s [INFO] [watcher] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$1"
}

log_warn() {
  printf '%s [WARN] [watcher] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$1" >&2
}

DAEMON_PID=""
SLEEP_PID=""
SHUTTING_DOWN=0
WORD_WAS_CLOSED=0
CLOSED_ELAPSED_MS=0

remove_own_watcher_pid() {
  if [ -f "$WATCHER_PID_FILE" ]; then
    local recorded=""
    recorded="$(cat "$WATCHER_PID_FILE" 2>/dev/null || true)"
    if [ -z "$recorded" ] || [ "$recorded" = "$$" ]; then
      rm -f "$WATCHER_PID_FILE"
    fi
  fi
}

stop_daemon() {
  local reason="$1"
  if [ -n "$DAEMON_PID" ]; then
    if kill -0 "$DAEMON_PID" 2>/dev/null; then
      log_info "${reason} (PID ${DAEMON_PID})..."
      kill -TERM "$DAEMON_PID" 2>/dev/null || true

      local waited_ms=0
      while kill -0 "$DAEMON_PID" 2>/dev/null && [ "$waited_ms" -lt "$KILL_TIMEOUT_MS" ]; do
        sleep 0.1
        waited_ms=$((waited_ms + 100))
      done

      if kill -0 "$DAEMON_PID" 2>/dev/null; then
        log_warn "Daemon PID ${DAEMON_PID} did not exit within ${KILL_TIMEOUT_SEC}s; sending SIGKILL."
        pkill -KILL -P "$DAEMON_PID" 2>/dev/null || true
        kill -KILL "$DAEMON_PID" 2>/dev/null || true
      fi
    fi
    wait "$DAEMON_PID" 2>/dev/null || true
    DAEMON_PID=""
    log_info "GRETTA local server stopped (0 Node processes running)."
  fi
  rm -f "$DAEMON_PID_FILE"
}

handle_signal() {
  if [ "$SHUTTING_DOWN" -eq 1 ]; then
    return
  fi
  SHUTTING_DOWN=1
  if [ -n "$SLEEP_PID" ]; then
    kill "$SLEEP_PID" 2>/dev/null || true
    wait "$SLEEP_PID" 2>/dev/null || true
    SLEEP_PID=""
  fi
  stop_daemon "Watcher received shutdown signal; stopping GRETTA local server"
  remove_own_watcher_pid
  exit 0
}

cleanup_on_exit() {
  if [ "$SHUTTING_DOWN" -eq 0 ]; then
    SHUTTING_DOWN=1
    if [ -n "$SLEEP_PID" ]; then
      kill "$SLEEP_PID" 2>/dev/null || true
      wait "$SLEEP_PID" 2>/dev/null || true
      SLEEP_PID=""
    fi
    stop_daemon "Watcher exiting; stopping GRETTA local server"
    remove_own_watcher_pid
  fi
}

trap handle_signal INT TERM HUP
trap cleanup_on_exit EXIT

printf '%s\n' "$$" > "$WATCHER_PID_FILE"
log_info "Watching for '${WORD_PROCESS_NAME}' (watcher PID $$, poll=${POLL_SEC}s, grace=${STOP_GRACE_SEC}s; Node server off until Word opens)."

while true; do
  if pgrep -x "$WORD_PROCESS_NAME" >/dev/null 2>&1; then
    WORD_WAS_CLOSED=0
    CLOSED_ELAPSED_MS=0

    if [ -n "$DAEMON_PID" ] && ! kill -0 "$DAEMON_PID" 2>/dev/null; then
      wait "$DAEMON_PID" 2>/dev/null || true
      DAEMON_PID=""
      rm -f "$DAEMON_PID_FILE"
    fi

    if [ -z "$DAEMON_PID" ]; then
      log_info "'${WORD_PROCESS_NAME}' is open — starting GRETTA local server (${NODE_BIN} ${SERVE_SCRIPT})..."
      "$NODE_BIN" "$SERVE_SCRIPT" ${1+"$@"} </dev/null &
      DAEMON_PID=$!
      log_info "GRETTA local server started (PID ${DAEMON_PID})."
    fi
  else
    if [ -n "$DAEMON_PID" ]; then
      if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
        wait "$DAEMON_PID" 2>/dev/null || true
        DAEMON_PID=""
        rm -f "$DAEMON_PID_FILE"
        WORD_WAS_CLOSED=0
        CLOSED_ELAPSED_MS=0
      else
        if [ "$WORD_WAS_CLOSED" -eq 0 ]; then
          WORD_WAS_CLOSED=1
          CLOSED_ELAPSED_MS=0
        else
          CLOSED_ELAPSED_MS=$((CLOSED_ELAPSED_MS + POLL_MS))
        fi

        if [ "$CLOSED_ELAPSED_MS" -ge "$GRACE_MS" ]; then
          stop_daemon "'${WORD_PROCESS_NAME}' closed for >= ${STOP_GRACE_SEC}s; stopping GRETTA local server"
          WORD_WAS_CLOSED=0
          CLOSED_ELAPSED_MS=0
        fi
      fi
    else
      WORD_WAS_CLOSED=0
      CLOSED_ELAPSED_MS=0
    fi
  fi

  sleep "$POLL_SEC" &
  SLEEP_PID=$!
  wait "$SLEEP_PID" 2>/dev/null || true
  SLEEP_PID=""
done
