#!/usr/bin/env bash
# GRETTA — one-command stock-Mac bootstrapper (`scripts/install-mac.sh`).
#
# Takes a brand-new macOS machine (even without Node.js, pnpm, Xcode CLI tools,
# Homebrew, or Ollama pre-installed) from zero to a running GRETTA background
# LaunchAgent + trusted localhost certificate + sideloaded Word add-in.
#
# Usage:
#   ./scripts/install-mac.sh [options]
#
# Options:
#   -y, --yes          Auto-confirm interactive prompts (Ollama & starter models)
#   --skip-models      Skip checking/pulling starter Ollama models
#   --no-service       Run setup only; do not install/start the LaunchAgent daemon
#   --dry-run          Print every planned step without modifying the system
#   -h, --help         Show this help message and exit

set -euo pipefail

ASSUME_YES=0
SKIP_MODELS=0
NO_SERVICE=0
DRY_RUN=0

print_help() {
  cat <<'EOF'
GRETTA macOS Bootstrapper

Usage:
  ./scripts/install-mac.sh [options]
  open "Install GRETTA.command"

Options:
  -y, --yes          Non-interactive mode: auto-accept Ollama & starter model downloads
  --skip-models      Skip starter model checks/downloads (llama3.1:8b & nomic-embed-text)
  --no-service       Skip installing/starting the ~/Library/LaunchAgents login daemon
  --dry-run          Show what would be installed and configured without making changes
  -h, --help         Display this help message and exit

What this script does:
  1. Verifies Node.js >= 22.14 (or downloads & SHA-256-verifies portable Node into ~/.gretta/node)
  2. Enables pnpm via Corepack in ~/.gretta/bin (zero sudo) and installs dependencies
  3. Installs & starts Ollama (via Homebrew or https://ollama.com/download/Ollama-darwin.zip)
  4. Offers starter local models: llama3.1:8b (~4.7 GB) and nomic-embed-text (~274 MB)
  5. Provisions the 365-day localhost HTTPS dev certificate & sideloads the Word manifest
  6. Installs the com.gretta.local Word-process watcher (0 Node processes while Word is closed; starts :3000 & :11436 automatically when Word opens)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -y|--yes)
      ASSUME_YES=1
      ;;
    --skip-models)
      SKIP_MODELS=1
      ;;
    --no-service)
      NO_SERVICE=1
      ;;
    --dry-run)
      DRY_RUN=1
      ;;
    -h|--help)
      print_help
      exit 0
      ;;
    *)
      printf 'Error: Unknown option "%s". Run ./scripts/install-mac.sh --help for usage.\n' "$1" >&2
      exit 2
      ;;
  esac
  shift
done

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  BOLD=$'\033[1m'
  DIM=$'\033[2m'
  GREEN=$'\033[32m'
  YELLOW=$'\033[33m'
  RED=$'\033[31m'
  CYAN=$'\033[36m'
  RESET=$'\033[0m'
else
  BOLD=""
  DIM=""
  GREEN=""
  YELLOW=""
  RED=""
  CYAN=""
  RESET=""
fi

step() {
  printf '\n%s%s%s\n' "$BOLD" "$1" "$RESET"
}

ok() {
  printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"
}

info() {
  printf '  %s›%s %s\n' "$CYAN" "$RESET" "$1"
}

warn() {
  printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$1"
}

fail() {
  printf '\n  %s✗%s %s\n' "$RED" "$RESET" "$1" >&2
  exit 1
}

dry() {
  printf '  %s[dry-run]%s %s\n' "$DIM" "$RESET" "$1"
}

CLEANUP_DIRS=()
cleanup() {
  if [ "${#CLEANUP_DIRS[@]}" -gt 0 ]; then
    local dir
    for dir in "${CLEANUP_DIRS[@]}"; do
      if [ -n "$dir" ] && [ -d "$dir" ]; then
        rm -rf "$dir"
      fi
    done
  fi
}
trap cleanup EXIT

make_temp_dir() {
  local prefix="$1"
  local tmp_base="${TMPDIR:-/tmp}"
  tmp_base="${tmp_base%/}"
  local created
  created="$(mktemp -d "${tmp_base}/${prefix}.XXXXXX")"
  CLEANUP_DIRS+=("$created")
  printf '%s' "$created"
}

confirm_prompt() {
  local message="$1"
  if [ "$ASSUME_YES" -eq 1 ]; then
    info "${message} (--yes)"
    return 0
  fi
  if [ ! -t 0 ]; then
    warn "Non-interactive session without --yes; declining prompt: ${message}"
    return 1
  fi
  local answer=""
  printf '  %s?%s %s [Y/n] ' "$CYAN" "$RESET" "$message"
  read -r answer || true
  case "$answer" in
    ""|[Yy]|[Yy][Ee][Ss])
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

path_has_dir() {
  local target="$1"
  case ":${PATH}:" in
    *":${target}:"*) return 0 ;;
    *) return 1 ;;
  esac
}

append_path_if_dir() {
  local dir="$1"
  if [ -n "$dir" ] && [ -d "$dir" ] && ! path_has_dir "$dir"; then
    PATH="${PATH}:${dir}"
    export PATH
  fi
}

prepend_path_dir() {
  local dir="$1"
  if [ -n "$dir" ]; then
    local cleaned=":${PATH}:"
    cleaned="${cleaned//:${dir}:/:}"
    cleaned="${cleaned#:}"
    cleaned="${cleaned%:}"
    if [ -n "$cleaned" ]; then
      PATH="${dir}:${cleaned}"
    else
      PATH="${dir}"
    fi
    export PATH
  fi
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${GRETTA_REPO_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

OS_RAW="${GRETTA_TEST_UNAME_S:-$(uname -s)}"
OS_LOWER="$(printf '%s' "$OS_RAW" | tr '[:upper:]' '[:lower:]')"
if [ "$OS_LOWER" != "darwin" ]; then
  fail "scripts/install-mac.sh only supports macOS (darwin); detected '${OS_RAW}'. On Windows or Linux, run 'node scripts/setup.mjs' and 'pnpm start'."
fi

GRETTA_DIR="${HOME}/.gretta"
PORTABLE_NODE_DIR="${GRETTA_DIR}/node"
PORTABLE_BIN_DIR="${GRETTA_DIR}/bin"
SYSTEM_BIN_DIRS="${GRETTA_SYSTEM_BIN_DIRS-/opt/homebrew/bin:/usr/local/bin}"
SYSTEM_APPS_DIR="${GRETTA_SYSTEM_APPS_DIR-/Applications}"
NODE_DIST_URL="${GRETTA_NODE_DIST_URL:-https://nodejs.org/dist/latest-v22.x}"
OLLAMA_DOWNLOAD_URL="${GRETTA_OLLAMA_DOWNLOAD_URL:-https://ollama.com/download/Ollama-darwin.zip}"
OLLAMA_API_URL="${GRETTA_OLLAMA_API_URL:-http://127.0.0.1:11434}"
TASKPANE_HEALTH_URL="${GRETTA_TASKPANE_URL:-https://127.0.0.1:3000/taskpane.html}"
KB_HEALTH_URL="${GRETTA_KB_HEALTH_URL:-https://127.0.0.1:11436/health}"
POLL_INTERVAL_SEC="${GRETTA_POLL_INTERVAL_SEC:-1}"

# Ensure Homebrew / local bin directories are visible even when launched from Finder.
OLD_IFS="$IFS"
IFS=":"
for sys_bin in $SYSTEM_BIN_DIRS; do
  IFS="$OLD_IFS"
  append_path_if_dir "$sys_bin"
done
IFS="$OLD_IFS"

if [ -d "${SYSTEM_APPS_DIR}/Ollama.app/Contents/Resources" ]; then
  append_path_if_dir "${SYSTEM_APPS_DIR}/Ollama.app/Contents/Resources"
fi
if [ -d "${HOME}/Applications/Ollama.app/Contents/Resources" ]; then
  append_path_if_dir "${HOME}/Applications/Ollama.app/Contents/Resources"
fi

printf '\n%sGRETTA macOS Installer%s\n' "$BOLD" "$RESET"
printf '%sLocal-first AI writing assistant for Microsoft Word.%s\n' "$DIM" "$RESET"
if [ "$DRY_RUN" -eq 1 ]; then
  info "Running in --dry-run mode (no files or services will be modified)."
fi

# ── 1. Node.js >= 22.14 ──────────────────────────────────────────────────────
step "1. Node.js runtime (>= 22.14)"

node_meets_minimum() {
  local candidate="$1"
  if [ -z "$candidate" ] || [ ! -x "$candidate" ]; then
    return 1
  fi
  local raw_ver=""
  raw_ver="$("$candidate" --version 2>/dev/null || true)"
  raw_ver="${raw_ver#v}"
  if [ -z "$raw_ver" ]; then
    return 1
  fi
  local major="${raw_ver%%.*}"
  local rest="${raw_ver#*.}"
  local minor="${rest%%.*}"
  case "${major}.${minor}" in
    ""|.*|*.|*[!0-9.]*)
      return 1
      ;;
  esac
  if [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 14 ]; }; then
    return 0
  fi
  return 1
}

find_supported_node() {
  local path_node=""
  path_node="$(command -v node 2>/dev/null || true)"
  if node_meets_minimum "$path_node"; then
    printf '%s' "$path_node"
    return 0
  fi

  local saved_ifs="$IFS"
  IFS=":"
  local bin_dir
  for bin_dir in $SYSTEM_BIN_DIRS; do
    IFS="$saved_ifs"
    if [ -n "$bin_dir" ] && node_meets_minimum "${bin_dir}/node"; then
      printf '%s' "${bin_dir}/node"
      return 0
    fi
  done
  IFS="$saved_ifs"

  if node_meets_minimum "${PORTABLE_NODE_DIR}/bin/node"; then
    printf '%s' "${PORTABLE_NODE_DIR}/bin/node"
    return 0
  fi

  return 1
}

NODE_BIN=""
if NODE_BIN="$(find_supported_node)"; then
  NODE_VER="$("$NODE_BIN" --version 2>/dev/null || true)"
  ok "Using Node ${NODE_VER} (${NODE_BIN})"
else
  ARCH_RAW="${GRETTA_TEST_UNAME_M:-$(uname -m)}"
  case "$ARCH_RAW" in
    arm64)
      NODE_PLATFORM="darwin-arm64"
      ;;
    x86_64)
      NODE_PLATFORM="darwin-x64"
      ;;
    *)
      fail "Unsupported macOS CPU architecture '${ARCH_RAW}' (expected arm64 or x86_64)."
      ;;
  esac

  if [ "$DRY_RUN" -eq 1 ]; then
    dry "No Node >= 22.14 found; would fetch ${NODE_DIST_URL}/SHASUMS256.txt over TLS 1.2+"
    dry "Would download matching node-v22.*-${NODE_PLATFORM}.tar.gz, verify SHA-256 via 'shasum -a 256', and extract into ${PORTABLE_NODE_DIR}"
    NODE_BIN="${PORTABLE_NODE_DIR}/bin/node"
  else
    info "Node.js >= 22.14 not found — bootstrapping portable Node v22 (${NODE_PLATFORM}) into ${PORTABLE_NODE_DIR}..."
    TMP_NODE_DIR="$(make_temp_dir "gretta-node")"
    SHASUMS_FILE="${TMP_NODE_DIR}/SHASUMS256.txt"

    curl --proto '=https' --tlsv1.2 -fsSL "${NODE_DIST_URL}/SHASUMS256.txt" -o "$SHASUMS_FILE"

    MATCH_ENTRY="$(
      awk -v plat="$NODE_PLATFORM" '
        {
          fname = $2
          sub(/^\*/, "", fname)
          if (fname ~ ("^node-v22\\.[0-9]+\\.[0-9]+-" plat "\\.tar\\.gz$")) {
            print $1 " " fname
            exit
          }
        }
      ' "$SHASUMS_FILE"
    )"

    if [ -z "$MATCH_ENTRY" ]; then
      fail "Could not find a node-v22.*-${NODE_PLATFORM}.tar.gz entry in ${NODE_DIST_URL}/SHASUMS256.txt."
    fi

    EXPECTED_SHA="${MATCH_ENTRY%% *}"
    TARBALL_NAME="${MATCH_ENTRY#* }"

    if ! printf '%s\n' "$EXPECTED_SHA" | grep -Eq '^[0-9a-fA-F]{64}$'; then
      fail "Invalid SHA-256 digest in SHASUMS256.txt for ${TARBALL_NAME}: '${EXPECTED_SHA}'."
    fi
    if ! printf '%s\n' "$TARBALL_NAME" | grep -Eq "^node-v22\\.[0-9]+\\.[0-9]+-${NODE_PLATFORM}\\.tar\\.gz$"; then
      fail "Unexpected Node archive filename in SHASUMS256.txt: '${TARBALL_NAME}'."
    fi

    TARBALL_PATH="${TMP_NODE_DIR}/${TARBALL_NAME}"
    info "Downloading ${TARBALL_NAME} from nodejs.org..."
    curl --proto '=https' --tlsv1.2 -fsSL "${NODE_DIST_URL}/${TARBALL_NAME}" -o "$TARBALL_PATH"

    info "Verifying SHA-256 checksum against SHASUMS256.txt..."
    SHASUM_OUTPUT="$(shasum -a 256 "$TARBALL_PATH")"
    ACTUAL_SHA="$(printf '%s\n' "$SHASUM_OUTPUT" | awk '{print $1}')"
    EXPECTED_SHA_LC="$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')"
    ACTUAL_SHA_LC="$(printf '%s' "$ACTUAL_SHA" | tr '[:upper:]' '[:lower:]')"

    if [ -z "$ACTUAL_SHA_LC" ] || [ "$ACTUAL_SHA_LC" != "$EXPECTED_SHA_LC" ]; then
      fail "SHA-256 checksum verification FAILED for ${TARBALL_NAME} (expected ${EXPECTED_SHA_LC}, got ${ACTUAL_SHA_LC:-empty}). Aborting before extraction."
    fi
    ok "SHA-256 verified (${ACTUAL_SHA_LC})"

    mkdir -p "$GRETTA_DIR"
    STAGING_NODE_DIR="${PORTABLE_NODE_DIR}.staging.$$"
    rm -rf "$STAGING_NODE_DIR"
    mkdir -p "$STAGING_NODE_DIR"
    tar -xzf "$TARBALL_PATH" -C "$STAGING_NODE_DIR" --strip-components=1
    rm -rf "$PORTABLE_NODE_DIR"
    mv "$STAGING_NODE_DIR" "$PORTABLE_NODE_DIR"

    NODE_BIN="${PORTABLE_NODE_DIR}/bin/node"
    if ! node_meets_minimum "$NODE_BIN"; then
      fail "Extracted portable Node at ${NODE_BIN} failed version verification."
    fi
    ok "Installed portable Node $("$NODE_BIN" --version) in ${PORTABLE_NODE_DIR}"
  fi
fi

if [ "$DRY_RUN" -eq 0 ]; then
  mkdir -p "$PORTABLE_BIN_DIR"
fi
prepend_path_dir "$(dirname "$NODE_BIN")"
prepend_path_dir "${PORTABLE_NODE_DIR}/bin"
prepend_path_dir "$PORTABLE_BIN_DIR"

# ── 2. Zero-sudo pnpm & Workspace Dependencies ──────────────────────────────
step "2. Package manager (pnpm) & dependencies"

PINNED_PNPM="$(
  awk -F'"' '/"packageManager"[[:space:]]*:/ { print $4; exit }' "${REPO_ROOT}/package.json" 2>/dev/null || true
)"
case "$PINNED_PNPM" in
  pnpm@*) ;;
  *) PINNED_PNPM="pnpm@11.13.1" ;;
esac

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

if command -v pnpm >/dev/null 2>&1 && pnpm --version >/dev/null 2>&1; then
  ok "pnpm $(pnpm --version) ($(command -v pnpm))"
else
  if [ "$DRY_RUN" -eq 1 ]; then
    dry "pnpm not found; would run 'corepack enable --install-directory \"${PORTABLE_BIN_DIR}\"' and 'corepack prepare ${PINNED_PNPM} --activate'"
  else
    info "Bootstrapping ${PINNED_PNPM} into ${PORTABLE_BIN_DIR} via Corepack (no sudo required)..."
    COREPACK_BIN=""
    if [ -x "$(dirname "$NODE_BIN")/corepack" ]; then
      COREPACK_BIN="$(dirname "$NODE_BIN")/corepack"
    elif command -v corepack >/dev/null 2>&1; then
      COREPACK_BIN="$(command -v corepack)"
    else
      fail "Corepack was not found alongside Node (${NODE_BIN}). Install pnpm manually or re-run with portable Node."
    fi

    mkdir -p "$PORTABLE_BIN_DIR"
    "$COREPACK_BIN" enable --install-directory "$PORTABLE_BIN_DIR"
    "$COREPACK_BIN" prepare "$PINNED_PNPM" --activate

    if ! command -v pnpm >/dev/null 2>&1; then
      fail "Corepack finished, but 'pnpm' is still not on PATH (${PORTABLE_BIN_DIR})."
    fi
    ok "Activated pnpm $(pnpm --version) in ${PORTABLE_BIN_DIR}"
  fi
fi

if [ "$DRY_RUN" -eq 1 ]; then
  dry "Would run 'pnpm install' in ${REPO_ROOT} (falling back to 'xcode-select --install' if native build tools are missing)"
else
  info "Installing project dependencies with pnpm..."
  if ! (cd "$REPO_ROOT" && pnpm install); then
    if ! xcode-select -p >/dev/null 2>&1; then
      warn "pnpm install failed and Apple Command Line Tools are missing (needed for native SQLite builds)."
      info "Launching 'xcode-select --install'..."
      xcode-select --install || true
      fail "Finish installing Apple Command Line Tools in the macOS dialog, then re-run ./scripts/install-mac.sh."
    fi
    fail "'pnpm install' failed. Review the output above and re-run ./scripts/install-mac.sh."
  fi
  ok "Workspace dependencies ready"
fi

# ── 3. Ollama Installation & Daemon Readiness ────────────────────────────────
step "3. Ollama local AI engine"

OLLAMA_APP=""
OLLAMA_BIN=""

refresh_ollama_locations() {
  OLLAMA_APP=""
  if [ -d "${SYSTEM_APPS_DIR}/Ollama.app" ]; then
    OLLAMA_APP="${SYSTEM_APPS_DIR}/Ollama.app"
    append_path_if_dir "${OLLAMA_APP}/Contents/Resources"
  elif [ -d "${HOME}/Applications/Ollama.app" ]; then
    OLLAMA_APP="${HOME}/Applications/Ollama.app"
    append_path_if_dir "${OLLAMA_APP}/Contents/Resources"
  fi
  OLLAMA_BIN="$(command -v ollama 2>/dev/null || true)"
}

refresh_ollama_locations

if [ -z "$OLLAMA_BIN" ] && [ -z "$OLLAMA_APP" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    if command -v brew >/dev/null 2>&1; then
      dry "Ollama not found; would prompt to install via 'brew install --cask ollama-app'"
    else
      dry "Ollama not found; would prompt to download ${OLLAMA_DOWNLOAD_URL} over HTTPS and install Ollama.app into ${SYSTEM_APPS_DIR} (or ${HOME}/Applications)"
    fi
  else
    if ! confirm_prompt "Ollama is not installed. Download and install Ollama from ollama.com now?"; then
      fail "Ollama is required to run local models in GRETTA. Install Ollama from https://ollama.com and re-run this script."
    fi

    if command -v brew >/dev/null 2>&1; then
      info "Installing Ollama via Homebrew (brew install --cask ollama-app)..."
      brew install --cask ollama-app
    else
      TMP_OLLAMA_DIR="$(make_temp_dir "gretta-ollama")"
      OLLAMA_ZIP="${TMP_OLLAMA_DIR}/Ollama-darwin.zip"
      OLLAMA_UNPACK="${TMP_OLLAMA_DIR}/unpacked"

      info "Downloading Ollama.app from ${OLLAMA_DOWNLOAD_URL}..."
      curl --proto '=https' --tlsv1.2 -fsSL "$OLLAMA_DOWNLOAD_URL" -o "$OLLAMA_ZIP"

      mkdir -p "$OLLAMA_UNPACK"
      if command -v ditto >/dev/null 2>&1; then
        ditto -x -k "$OLLAMA_ZIP" "$OLLAMA_UNPACK"
      else
        unzip -q "$OLLAMA_ZIP" -d "$OLLAMA_UNPACK"
      fi

      if [ ! -d "${OLLAMA_UNPACK}/Ollama.app" ]; then
        fail "Downloaded Ollama archive did not contain Ollama.app."
      fi

      if [ -d "$SYSTEM_APPS_DIR" ] && [ -w "$SYSTEM_APPS_DIR" ]; then
        TARGET_APPS_DIR="$SYSTEM_APPS_DIR"
      else
        TARGET_APPS_DIR="${HOME}/Applications"
        mkdir -p "$TARGET_APPS_DIR"
      fi

      rm -rf "${TARGET_APPS_DIR}/Ollama.app"
      mv "${OLLAMA_UNPACK}/Ollama.app" "${TARGET_APPS_DIR}/Ollama.app"
      ok "Installed Ollama.app to ${TARGET_APPS_DIR}/Ollama.app"
    fi

    refresh_ollama_locations
    if [ -z "$OLLAMA_BIN" ] && [ -z "$OLLAMA_APP" ]; then
      fail "Ollama installation finished, but neither 'ollama' CLI nor Ollama.app could be located."
    fi
  fi
else
  ok "Located Ollama (${OLLAMA_BIN:-$OLLAMA_APP})"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  dry "Would start Ollama (if not running) and poll ${OLLAMA_API_URL}/api/version for up to 30s"
else
  if curl -fsS --max-time 2 "${OLLAMA_API_URL}/api/version" >/dev/null 2>&1; then
    ok "Ollama daemon is running (${OLLAMA_API_URL})"
  else
    info "Starting Ollama daemon..."
    SERVE_STARTED=0
    if [ -n "$OLLAMA_APP" ] && [ -d "$OLLAMA_APP" ] && command -v open >/dev/null 2>&1; then
      open -gj -a "$OLLAMA_APP" >/dev/null 2>&1 || open -a "$OLLAMA_APP" >/dev/null 2>&1 || true
    elif [ -n "$OLLAMA_BIN" ]; then
      mkdir -p "${GRETTA_DIR}/logs"
      nohup "$OLLAMA_BIN" serve >"${GRETTA_DIR}/logs/ollama-serve.log" 2>&1 &
      SERVE_STARTED=1
    fi

    OLLAMA_READY=0
    attempt=0
    while [ "$attempt" -lt 30 ]; do
      if curl -fsS --max-time 2 "${OLLAMA_API_URL}/api/version" >/dev/null 2>&1; then
        OLLAMA_READY=1
        break
      fi
      if [ "$attempt" -eq 5 ] && [ "$SERVE_STARTED" -eq 0 ] && [ -n "$OLLAMA_BIN" ]; then
        mkdir -p "${GRETTA_DIR}/logs"
        nohup "$OLLAMA_BIN" serve >"${GRETTA_DIR}/logs/ollama-serve.log" 2>&1 &
        SERVE_STARTED=1
      fi
      attempt=$((attempt + 1))
      sleep "$POLL_INTERVAL_SEC"
    done

    if [ "$OLLAMA_READY" -ne 1 ]; then
      fail "Ollama daemon did not become reachable at ${OLLAMA_API_URL}/api/version within 30 seconds."
    fi
    ok "Ollama daemon is ready (${OLLAMA_API_URL})"
  fi
fi

# ── 4. Starter Local Models ──────────────────────────────────────────────────
step "4. Starter Ollama models"

if [ "$SKIP_MODELS" -eq 1 ]; then
  info "Skipping model checks (--skip-models)."
elif [ "$DRY_RUN" -eq 1 ]; then
  dry "Would inspect 'ollama list' for at least one chat model and one embedding model (/embed|bge|minilm|gte|e5|arctic|mxbai|nomic/i)"
  dry "If missing, would prompt to pull 'llama3.1:8b' (~4.7 GB) and 'nomic-embed-text' (~274 MB)"
else
  if [ -z "$OLLAMA_BIN" ]; then
    warn "Ollama CLI binary not found on PATH; skipping starter model check."
  else
    MODEL_LIST_RAW="$("$OLLAMA_BIN" list 2>/dev/null || true)"
    HAS_CHAT_MODEL=0
    HAS_EMBED_MODEL=0

    while IFS= read -r model_tag; do
      [ -z "$model_tag" ] && continue
      model_lc="$(printf '%s' "$model_tag" | tr '[:upper:]' '[:lower:]')"
      if printf '%s\n' "$model_lc" | grep -Eq 'embed|bge|minilm|gte|e5|arctic|mxbai|nomic'; then
        HAS_EMBED_MODEL=1
      else
        HAS_CHAT_MODEL=1
      fi
    done <<EOF
$(printf '%s\n' "$MODEL_LIST_RAW" | awk 'NR > 1 && NF > 0 { print $1 }')
EOF

    if [ "$HAS_CHAT_MODEL" -eq 1 ]; then
      ok "Chat generation model already installed"
    else
      if confirm_prompt "No chat model installed. Download starter model 'llama3.1:8b' (~4.7 GB from ollama.com)?"; then
        info "Pulling llama3.1:8b (~4.7 GB)..."
        "$OLLAMA_BIN" pull llama3.1:8b
        ok "Pulled llama3.1:8b"
      else
        warn "Skipped llama3.1:8b. Pull a chat model later with 'ollama pull llama3.1:8b' or from the GRETTA pane."
      fi
    fi

    if [ "$HAS_EMBED_MODEL" -eq 1 ]; then
      ok "Embedding model already installed"
    else
      if confirm_prompt "No embedding model installed (for Knowledge Base & literature ranking). Download 'nomic-embed-text' (~274 MB from ollama.com)?"; then
        info "Pulling nomic-embed-text (~274 MB)..."
        "$OLLAMA_BIN" pull nomic-embed-text
        ok "Pulled nomic-embed-text"
      else
        warn "Skipped nomic-embed-text. Pull an embedding model later with 'ollama pull nomic-embed-text' or from the GRETTA pane."
      fi
    fi
  fi
fi

# ── 5. Certificate Setup, LaunchAgent & Word Handoff ─────────────────────────
step "5. HTTPS certificate, background LaunchAgent & Word setup"

WORD_APP="${SYSTEM_APPS_DIR}/Microsoft Word.app"
WORD_WAS_ALREADY_OPEN=0
WORD_LAUNCHED_BY_INSTALLER=0
if [ "$DRY_RUN" -eq 0 ] && pgrep -x "Microsoft Word" >/dev/null 2>&1; then
  WORD_WAS_ALREADY_OPEN=1
fi

if [ "$DRY_RUN" -eq 1 ]; then
  dry "Would run '${NODE_BIN} ${REPO_ROOT}/scripts/setup.mjs --certs-only'"
else
  (cd "$REPO_ROOT" && "$NODE_BIN" "${REPO_ROOT}/scripts/setup.mjs" --certs-only)
fi

poll_daemon_health() {
  local max_attempts="$1"
  local attempt=0
  while [ "$attempt" -lt "$max_attempts" ]; do
    if curl -ksf --max-time 2 "$TASKPANE_HEALTH_URL" >/dev/null 2>&1 \
      && curl -ksf --max-time 2 "$KB_HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep "$POLL_INTERVAL_SEC"
  done
  return 1
}

if [ "$NO_SERVICE" -eq 1 ]; then
  info "Skipping background LaunchAgent installation (--no-service)."
  info "Run 'pnpm start' whenever you want to launch GRETTA, or 'pnpm service:install' to start GRETTA automatically whenever Word opens."
elif [ "$DRY_RUN" -eq 1 ]; then
  dry "Would run '${NODE_BIN} ${REPO_ROOT}/scripts/service.mjs install' (installing com.gretta.local Word-process watcher pinned to ${NODE_BIN})"
  if [ -d "$WORD_APP" ]; then
    dry "Would launch ${WORD_APP} (if not already open) and poll ${TASKPANE_HEALTH_URL} and ${KB_HEALTH_URL} (curl -ksf) for up to 20s"
  else
    dry "Would verify '${NODE_BIN} ${REPO_ROOT}/scripts/service.mjs status' (Node server stays off until Microsoft Word opens)"
  fi
else
  info "Installing GRETTA background Word watcher LaunchAgent..."
  (cd "$REPO_ROOT" && "$NODE_BIN" "${REPO_ROOT}/scripts/service.mjs" install)

  if [ "$WORD_WAS_ALREADY_OPEN" -eq 1 ]; then
    info "Microsoft Word is open — verifying GRETTA task-pane server (:3000) and knowledge-base companion (:11436)..."
    if ! poll_daemon_health 20; then
      fail "GRETTA background daemon did not pass health checks within 20 seconds (${TASKPANE_HEALTH_URL} & ${KB_HEALTH_URL}). Inspect ${GRETTA_DIR}/logs/daemon.err.log or run 'pnpm service:status'."
    fi
    ok "GRETTA background daemon is live and healthy"
  elif [ -d "$WORD_APP" ] && [ "${GRETTA_NO_OPEN_WORD:-0}" != "1" ] && command -v open >/dev/null 2>&1; then
    ok "Microsoft Word found (${WORD_APP}). Opening Word now so the watcher starts GRETTA..."
    open -a "$WORD_APP" >/dev/null 2>&1 || true
    WORD_LAUNCHED_BY_INSTALLER=1

    info "Verifying GRETTA task-pane server (:3000) and knowledge-base companion (:11436)..."
    if ! poll_daemon_health 20; then
      fail "GRETTA background daemon did not pass health checks within 20 seconds after launching Word (${TASKPANE_HEALTH_URL} & ${KB_HEALTH_URL}). Inspect ${GRETTA_DIR}/logs/daemon.err.log or run 'pnpm service:status'."
    fi
    ok "GRETTA background daemon is live and healthy"
  else
    info "Verifying GRETTA Word watcher status (Microsoft Word is currently closed)..."
    if ! (cd "$REPO_ROOT" && "$NODE_BIN" "${REPO_ROOT}/scripts/service.mjs" status); then
      fail "GRETTA background service status check failed. Inspect ${GRETTA_DIR}/logs/daemon.err.log."
    fi
    ok "GRETTA Word watcher is active — GRETTA's Node server stays off (zero idle Node processes) until Microsoft Word opens"
  fi
fi

printf '\n%sAll set!%s\n' "$BOLD" "$RESET"

if [ "$DRY_RUN" -eq 1 ]; then
  if [ -d "$WORD_APP" ]; then
    dry "Detected ${WORD_APP}; would launch Word (or remind you to restart Word if already open)"
  else
    dry "Microsoft Word.app not found in ${SYSTEM_APPS_DIR}; would print Word setup instructions"
  fi
  exit 0
fi

if [ -d "$WORD_APP" ]; then
  if [ "$WORD_WAS_ALREADY_OPEN" -eq 1 ]; then
    warn "Microsoft Word is currently open."
    printf '  Please %squit Microsoft Word completely (⌘Q) and reopen it once%s so Word loads the sideloaded GRETTA add-in.\n' "$BOLD" "$RESET"
    printf '  Then open any document and click %sHome -> Add-ins -> GRETTA%s.\n\n' "$BOLD" "$RESET"
  elif [ "$WORD_LAUNCHED_BY_INSTALLER" -eq 1 ]; then
    printf '  In Word, open a document and click %sHome -> Add-ins -> GRETTA%s.\n' "$BOLD" "$RESET"
    printf '  %sGRETTA runs automatically while Word is open and stops cleanly when you quit Word.%s\n\n' "$DIM" "$RESET"
  elif [ "$NO_SERVICE" -eq 0 ]; then
    info "Microsoft Word is installed (${WORD_APP}), and GRETTA's Word watcher is armed."
    printf '  Open Microsoft Word anytime — GRETTA starts its local server automatically — then click %sHome -> Add-ins -> GRETTA%s.\n\n' "$BOLD" "$RESET"
  else
    info "Microsoft Word is installed (${WORD_APP})."
    printf '  Start GRETTA with %spnpm start%s, then open Word and click %sHome -> Add-ins -> GRETTA%s.\n\n' "$BOLD" "$RESET" "$BOLD" "$RESET"
  fi
else
  info "Microsoft Word for Mac was not found at ${WORD_APP}."
  if [ "$NO_SERVICE" -eq 0 ]; then
    info "GRETTA's local Node server stays off until Microsoft Word opens (or run 'pnpm service:install --always-on' if you only use Word on the web)."
  fi
  printf '  Install Microsoft Word (or upload manifest/manifest.xml at https://word.new), then open %sHome -> Add-ins -> GRETTA%s.\n\n' "$BOLD" "$RESET"
fi
