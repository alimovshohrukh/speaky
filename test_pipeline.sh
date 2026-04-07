#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────
# Speaky Pipeline Smoke Test
# Tests: Piper TTS → faster-whisper STT → Ollama LLM → Piper TTS
# Does NOT require BlackHole — plays audio through real speakers.
# ─────────────────────────────────────────────────────────────────
set -e

PIPER=/opt/homebrew/bin/piper
MODEL=~/.local/share/piper/en_US-lessac-medium.onnx
OLLAMA_URL=http://localhost:11434
LLM_MODEL=mistral
TMP=/tmp/openclaw_test

mkdir -p $TMP
PASS=0; FAIL=0

ok()   { echo "  ✅ $1"; PASS=$((PASS+1)); }
fail() { echo "  ❌ $1"; FAIL=$((FAIL+1)); }

echo ""
echo "╔══════════════════════════════════════╗"
echo "║   Speaky Pipeline Test Suite       ║"
echo "╚══════════════════════════════════════╝"
echo ""

# ── Test 1: Piper TTS ──────────────────────────────────────────
echo "▶  1. Piper TTS"
if echo "Hello, I am Speaky agent. I am ready to join your meeting." \
     | $PIPER --model $MODEL --output_file $TMP/tts_out.wav 2>/dev/null \
   && [ -s $TMP/tts_out.wav ]; then
  ok "Piper synthesized speech ($(du -h $TMP/tts_out.wav | cut -f1))"
  afplay $TMP/tts_out.wav 2>/dev/null && ok "Audio played via speakers"
else
  fail "Piper TTS failed"
fi

echo ""

# ── Test 2: faster-whisper STT ─────────────────────────────────
echo "▶  2. faster-whisper STT (transcribing the TTS output)"
TRANSCRIPT=$(python3 - "$TMP/tts_out.wav" << 'PY'
import sys
from faster_whisper import WhisperModel
model = WhisperModel("base.en", device="cpu", compute_type="int8")
segs, _ = model.transcribe(sys.argv[1], beam_size=5, vad_filter=True)
print(" ".join(s.text for s in segs).strip())
PY
)
if [ -n "$TRANSCRIPT" ]; then
  ok "Transcript: \"$TRANSCRIPT\""
else
  fail "Whisper returned empty transcript"
fi

echo ""

# ── Test 3: Ollama LLM ─────────────────────────────────────────
echo "▶  3. Ollama LLM ($LLM_MODEL)"
REPLY=$(curl -s $OLLAMA_URL/api/generate \
  -d "{\"model\":\"$LLM_MODEL\",\"prompt\":\"You are Speaky in a live meeting. User said: $TRANSCRIPT — Reply in one sentence.\",\"stream\":false}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin).get('response','').strip())")

if [ -n "$REPLY" ]; then
  ok "LLM reply: \"$REPLY\""
else
  fail "Ollama returned empty reply"
fi

echo ""

# ── Test 4: TTS the reply ──────────────────────────────────────
echo "▶  4. TTS the LLM reply"
if echo "$REPLY" \
     | $PIPER --model $MODEL --output_file $TMP/reply.wav 2>/dev/null \
   && [ -s $TMP/reply.wav ]; then
  ok "Speech synthesized ($(du -h $TMP/reply.wav | cut -f1))"
  afplay $TMP/reply.wav 2>/dev/null && ok "LLM reply played via speakers"
else
  fail "TTS of LLM reply failed"
fi

echo ""

# ── Summary ────────────────────────────────────────────────────
echo "────────────────────────────────────────"
echo "  Results: $PASS passed / $FAIL failed"
echo "────────────────────────────────────────"
echo ""

if [ $FAIL -eq 0 ]; then
  echo "🟢 All tests passed — pipeline is ready!"
  echo "   Next step: install BlackHole then run:"
  echo "   pnpm start --meet=\"https://meet.google.com/your-code\""
else
  echo "🔴 $FAIL test(s) failed — check errors above."
fi
echo ""
