#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
VENV_DIR="$BACKEND_DIR/.venv"
VENV_PYTHON="$VENV_DIR/bin/python"
BACKEND_HEALTH_URL="http://localhost:8080/health"
FRONTEND_URL="http://localhost:3000"

STARTED_PIDS=()

echo "========================================================"
echo " rPPG Heart Rate Real-time Demo Launcher (Linux / macOS)"
echo "========================================================"
echo

if [ ! -f "$BACKEND_DIR/requirements.txt" ]; then
  echo "[ERROR] backend/requirements.txt was not found under \"$ROOT_DIR\"." >&2
  exit 1
fi
if [ ! -f "$FRONTEND_DIR/package.json" ]; then
  echo "[ERROR] frontend/package.json was not found under \"$ROOT_DIR\"." >&2
  exit 1
fi

check_url() {
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$url" >/dev/null 2>&1
  else
    python3 -c "import sys, urllib.request; urllib.request.urlopen(sys.argv[1], timeout=2).read()" "$url" >/dev/null 2>&1
  fi
}

wait_url() {
  local url="$1"
  local max_sec="$2"
  local label="$3"
  local elapsed=0
  while [ "$elapsed" -lt "$max_sec" ]; do
    if check_url "$url"; then
      echo "       $label is ready."
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  echo "[WARN] Timed out waiting for $label at $url." >&2
  return 1
}

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM
  if [ "${#STARTED_PIDS[@]}" -gt 0 ]; then
    echo
    echo "Stopping demo servers..."
    for pid in "${STARTED_PIDS[@]}"; do
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    done
    wait "${STARTED_PIDS[@]}" 2>/dev/null || true
  fi
  exit "$exit_code"
}

trap cleanup EXIT INT TERM

# --- [1/4] Backend virtual environment & dependencies ---
if [ ! -x "$VENV_PYTHON" ]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "[ERROR] python3 was not found in PATH." >&2
    echo "        Please install Python 3.10+ and re-run this script." >&2
    exit 1
  fi
  echo "[1/4] Creating Python virtual environment in backend/.venv ..."
  if ! python3 -m venv "$VENV_DIR"; then
    echo "[ERROR] Failed to create backend/.venv." >&2
    echo "        On Ubuntu/Debian, install it with: sudo apt install python3-venv" >&2
    exit 1
  fi
fi

REQ_HASH_FILE="$VENV_DIR/.requirements.sha256"
CURRENT_REQ_HASH="$("$VENV_PYTHON" -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$BACKEND_DIR/requirements.txt")"
INSTALLED_REQ_HASH=""
if [ -f "$REQ_HASH_FILE" ]; then
  INSTALLED_REQ_HASH="$(cat "$REQ_HASH_FILE" 2>/dev/null || true)"
fi

if [ "$CURRENT_REQ_HASH" != "$INSTALLED_REQ_HASH" ] || ! "$VENV_PYTHON" -c "import uvicorn, fastapi, neurokit2" >/dev/null 2>&1; then
  echo "[1/4] Installing backend Python dependencies ..."
  "$VENV_PYTHON" -m pip install -r "$BACKEND_DIR/requirements.txt"
  printf '%s\n' "$CURRENT_REQ_HASH" > "$REQ_HASH_FILE"
else
  echo "[1/4] Backend environment is ready."
fi

# --- [2/4] Frontend npm dependencies ---
if ! command -v npm >/dev/null 2>&1; then
  echo "[ERROR] npm (Node.js) was not found in PATH." >&2
  echo "        Please install Node.js 20+ and re-run this script." >&2
  exit 1
fi

FE_MANIFEST="$FRONTEND_DIR/package.json"
if [ -f "$FRONTEND_DIR/package-lock.json" ]; then
  FE_MANIFEST="$FRONTEND_DIR/package-lock.json"
fi
FE_HASH_FILE="$FRONTEND_DIR/node_modules/.deps.sha256"
CURRENT_FE_HASH="$("$VENV_PYTHON" -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$FE_MANIFEST")"
INSTALLED_FE_HASH=""
if [ -f "$FE_HASH_FILE" ]; then
  INSTALLED_FE_HASH="$(cat "$FE_HASH_FILE" 2>/dev/null || true)"
fi

if [ ! -d "$FRONTEND_DIR/node_modules" ] || [ "$CURRENT_FE_HASH" != "$INSTALLED_FE_HASH" ]; then
  echo "[2/4] Installing frontend npm dependencies ..."
  (cd "$FRONTEND_DIR" && npm install)
  if [ -d "$FRONTEND_DIR/node_modules" ]; then
    printf '%s\n' "$CURRENT_FE_HASH" > "$FE_HASH_FILE"
  fi
else
  echo "[2/4] Frontend dependencies are ready."
fi

# --- [3/4] Start Backend and Frontend ---
echo "[3/4] Starting Backend on port 8080 and Frontend on port 3000 ..."

# Enable job control so each background server runs in its own process group.
set -m

if check_url "$BACKEND_HEALTH_URL"; then
  echo "       Backend is already running at $BACKEND_HEALTH_URL."
else
  (cd "$BACKEND_DIR" && exec "$VENV_PYTHON" -m uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload) &
  STARTED_PIDS+=("$!")
fi

if check_url "$FRONTEND_URL"; then
  echo "       Frontend is already running at $FRONTEND_URL."
else
  (cd "$FRONTEND_DIR" && exec npm run dev) &
  STARTED_PIDS+=("$!")
fi

BACKEND_READY=0
FRONTEND_READY=0

echo "       Waiting for Backend to respond ..."
if wait_url "$BACKEND_HEALTH_URL" 30 "Backend 8080"; then
  BACKEND_READY=1
fi

echo "       Waiting for Frontend to respond ..."
if wait_url "$FRONTEND_URL" 45 "Frontend 3000"; then
  FRONTEND_READY=1
fi

# --- [4/4] Open browser ---
if [ "$FRONTEND_READY" -eq 1 ]; then
  if [ "$BACKEND_READY" -ne 1 ]; then
    echo "[WARN] Backend did not respond yet; opening $FRONTEND_URL anyway (UI will auto-retry /health)." >&2
  fi
  echo "[4/4] Opening $FRONTEND_URL ..."
  if [ "$(uname -s)" = "Darwin" ] && command -v open >/dev/null 2>&1; then
    open "$FRONTEND_URL" >/dev/null 2>&1 || true
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$FRONTEND_URL" >/dev/null 2>&1 || true
  else
    echo "       Headless environment detected. Open $FRONTEND_URL in your browser."
  fi
else
  echo "[WARN] Skipping browser launch because Frontend did not respond in time." >&2
fi

if [ "${#STARTED_PIDS[@]}" -eq 0 ]; then
  echo
  echo "Both servers were already running."
  exit 0
fi

echo
echo "Demo is running. Press Ctrl+C in this terminal to stop the servers."
wait "${STARTED_PIDS[@]}"
