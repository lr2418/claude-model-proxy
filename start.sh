#!/usr/bin/env bash
# Start claude-model-proxy in the background.
# The script changes to its own directory first, so it can be invoked from
# anywhere and always runs proxy.js via a relative path.
#
# Usage:
#   UPSTREAM_URL=https://ai.chainservice.io ./start.sh
#   ./start.sh 8899 https://ai.chainservice.io    # positional: port, upstream
set -euo pipefail

cd "$(dirname "$0")"

LOG=/tmp/claude-model-proxy.log
nohup node proxy.js "$@" >"$LOG" 2>&1 &
PID=$!

sleep 0.5
if kill -0 "$PID" 2>/dev/null; then
  echo "claude-model-proxy started (pid $PID, port ${1:-${PROXY_PORT:-8899}})"
  echo "log: $LOG"
else
  echo "claude-model-proxy failed to start:" >&2
  cat "$LOG" >&2
  exit 1
fi
