#!/usr/bin/env bash
# launch-chrome.sh — Open Google Chrome with Profile 3 + remote debugging enabled.
# Run this FIRST, then run start-agent.sh in a separate terminal.

set -euo pipefail

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PORT=9222
PROFILE="Profile 3"

echo "┌──────────────────────────────────────────────────────┐"
echo "│  Speaky — Chrome Launcher                          │"
echo "│  Profile : ${PROFILE}                                │"
echo "│  Debug   : http://localhost:${PORT}                   │"
echo "└──────────────────────────────────────────────────────┘"
echo ""

# Check Chrome is present
if [ ! -f "$CHROME" ]; then
  echo "❌ Google Chrome not found at: $CHROME"
  exit 1
fi

# Check if a Chrome debug instance is already running on this port
if curl -s "http://localhost:${PORT}/json" &>/dev/null; then
  echo "✅ Chrome already running with remote debugging on port ${PORT}"
  echo "   → You can run ./start-agent.sh directly."
  exit 0
fi

echo "🚀 Launching Chrome with remote debugging..."
echo "   Once Chrome opens, sign in if prompted, then run:"
echo "   ./start-agent.sh --meet=\"https://meet.google.com/YOUR-CODE\""
echo ""

"$CHROME" \
  --remote-debugging-port="${PORT}" \
  --profile-directory="${PROFILE}" \
  --no-first-run \
  --no-default-browser-check \
  --disable-background-networking \
  "https://meet.google.com" &

# Wait for debugger port to come up
echo "⏳ Waiting for Chrome debug port..."
for i in $(seq 1 20); do
  if curl -s "http://localhost:${PORT}/json" &>/dev/null; then
    echo "✅ Chrome ready at http://localhost:${PORT}"
    break
  fi
  sleep 0.5
done
