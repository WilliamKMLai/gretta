#!/usr/bin/env bash
# Finder-clickable macOS launcher for GRETTA (`Install GRETTA.command`).
# Double-click in Finder (or run from Terminal) to bootstrap GRETTA end-to-end.

set -euo pipefail

HAS_YES=0
for arg in "$@"; do
  case "$arg" in
    -y|--yes)
      HAS_YES=1
      ;;
  esac
done

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO_DIR"

set +e
bash "./scripts/install-mac.sh" ${1+"$@"}
STATUS=$?
set -e

if [ "$STATUS" -ne 0 ]; then
  printf '\n\033[1;31mGRETTA installation stopped with exit code %d.\033[0m\n' "$STATUS" >&2
  printf 'Scroll up in this window to read the error details above.\n' >&2
  if [ "$HAS_YES" -eq 0 ] && [ -t 0 ] && [ -t 1 ]; then
    printf '\nPress Return to close this installer...' >&2
    read -r _ || true
  fi
  exit "$STATUS"
fi
