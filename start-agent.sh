#!/usr/bin/env bash
# start-agent.sh — Start the Speaky Meet Agent.
# 
# Prerequisites:
#   1. Run ./launch-chrome.sh first (opens Chrome with Profile 3)
#   2. Make sure Ollama is running: ollama serve
#
# Usage:
#   ./start-agent.sh --meet="https://meet.google.com/abc-defg-hij"
#   ./start-agent.sh --meet="..." --debug

set -euo pipefail
cd "$(dirname "$0")"

MEET_URL=""

# Parse --meet argument
for arg in "$@"; do
  case $arg in
    --meet=*) MEET_URL="${arg#*=}" ;;
    -m=*)     MEET_URL="${arg#*=}" ;;
  esac
done

if [ -z "$MEET_URL" ]; then
  echo "❌ Missing --meet argument"
  echo "Usage: ./start-agent.sh --meet=\"https://meet.google.com/xxx-yyy-zzz\""
  exit 1
fi

echo ""
echo "╔══════════════════════════════════════════════════╗"
echo "║       Speaky Meet Agent — Pre-Flight           ║"
echo "╚══════════════════════════════════════════════════╝"
echo ""

# 1. Check Ollama
printf "  Ollama        ... "
if curl -s http://localhost:11434/api/tags &>/dev/null; then
  echo "✅ running"
else
  echo "❌ NOT running"
  echo ""
  echo "  → Start Ollama with: ollama serve"
  exit 1
fi

# 2. Check mistral model
printf "  mistral model  ... "
MODEL_LIST=$(curl -s http://localhost:11434/api/tags | python3 -c "import sys,json; d=json.load(sys.stdin); print(','.join(m['name'].split(':')[0] for m in d['models']))" 2>/dev/null)
if echo "$MODEL_LIST" | grep -q "mistral"; then
  echo "✅ available"
else
  echo "❌ NOT found"
  echo ""
  echo "  → Pull it with: ollama pull mistral"
  exit 1
fi

# 3. Check Chrome debug port
printf "  Chrome debug   ... "
if curl -s http://localhost:9222/json &>/dev/null; then
  echo "✅ connected (port 9222)"
else
  echo "❌ NOT found"
  echo ""
  echo "  → Run ./launch-chrome.sh first"
  exit 1
fi

# 4. Check piper
printf "  Piper TTS      ... "
if [ -f /opt/homebrew/bin/piper ]; then
  echo "✅ /opt/homebrew/bin/piper"
else
  echo "❌ NOT found"
  exit 1
fi

# 5. Check piper model
PIPER_MODEL="$HOME/.local/share/piper/en_US-lessac-medium.onnx"
printf "  Piper model    ... "
if [ -f "$PIPER_MODEL" ]; then
  echo "✅ $PIPER_MODEL"
else
  echo "❌ NOT found at $PIPER_MODEL"
  exit 1
fi

# 6. Check faster-whisper wrapper
printf "  faster-whisper ... "
WHISPER_BIN="$(pwd)/faster-whisper"
if [ -x "$WHISPER_BIN" ]; then
  echo "✅ $WHISPER_BIN"
elif [ -f "$WHISPER_BIN" ]; then
  chmod +x "$WHISPER_BIN"
  echo "✅ $WHISPER_BIN (fixed permissions)"
else
  echo "❌ NOT found at $WHISPER_BIN"
  exit 1
fi

# 7. Check BlackHole
printf "  BlackHole 2ch  ... "
if system_profiler SPAudioDataType 2>/dev/null | grep -q "BlackHole 2ch"; then
  echo "✅ detected"
else
  echo "⚠️  not detected (check Audio MIDI Setup)"
fi

echo ""
echo "✅ All checks passed — launching agent..."
echo ""

# Launch
node --env-file=.env apps/meeting-bot/dist/index.js \
  --meet="$MEET_URL" \
  --connect="http://localhost:9222" \
  "$@"
