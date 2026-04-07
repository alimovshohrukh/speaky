#!/usr/bin/env node
/**
 * Standalone Speaky Agent — runs without a browser.
 * Useful for testing the full audio → STT → LLM → TTS pipeline
 * without launching Google Meet.
 *
 * Usage:
 *   node dist/index.js
 */

import 'dotenv/config';
import * as path from 'node:path';
import * as os from 'node:os';
import { AudioCapture, VirtualMicOutput, SilenceDetector } from '@speaky/audio';
import { WhisperSTT } from '@speaky/stt';
import { PiperTTS } from '@speaky/tts';
import { SpeakyAgent } from '@speaky/core';

function expandHome(p: string): string {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

async function main() {
  const captureDevice = process.env['VIRTUAL_DEVICE'] ?? 'BlackHole 2ch';
  const outputDevice = process.env['VIRTUAL_DEVICE'] ?? 'BlackHole 2ch';
  const ollamaHost = process.env['OLLAMA_HOST'] ?? 'http://localhost:11434';
  const model = process.env['OLLAMA_MODEL'] ?? 'llama3';
  const whisperModel = process.env['WHISPER_MODEL'] ?? 'base.en';
  const piperModel = expandHome(
    process.env['PIPER_MODEL'] ??
      '~/.local/share/piper/en_US-lessac-medium.onnx',
  );
  const piperBinary = process.env['PIPER_BINARY'] ?? 'piper';
  const silenceMs = Number(process.env['SILENCE_THRESHOLD_MS'] ?? 1500);
  const agentName = process.env['AGENT_NAME'] ?? 'Speaky';

  const agent = new SpeakyAgent({ ollamaHost, model: model, agentName });
  const stt = new WhisperSTT({ model: whisperModel });
  const tts = new PiperTTS({ binary: piperBinary, model: piperModel });
  const capture = new AudioCapture({ deviceName: captureDevice });
  const output = new VirtualMicOutput(outputDevice);
  const silence = new SilenceDetector(silenceMs);

  console.log('🤖 Speaky Agent (standalone mode)');
  console.log(`   LLM:    ${model}`);
  console.log(`   STT:    ${whisperModel}`);
  console.log(`   Device: ${captureDevice}`);
  console.log('\n🟢 Listening…\n');

  const ready = await agent.isReady();
  if (!ready) {
    console.error(`❌ Ollama not available at ${ollamaHost} with model ${model}`);
    process.exit(1);
  }

  let processingLock = false;

  silence.on('silence', async (pcm: Buffer) => {
    if (pcm.length < 4000 || processingLock) return;
    processingLock = true;

    try {
      const text = await stt.transcribe(pcm);
      if (!text || text.trim().length < 3) return;
      console.log(`👤 User: "${text}"`);

      process.stdout.write('🤖 Agent: ');
      const reply = await agent.respond(text);
      console.log('');

      const wav = await tts.synthesize(reply);
      await output.playWav(wav);
      console.log('✅ Done.\n');
    } catch (err) {
      console.error('Error during turn:', err);
    } finally {
      processingLock = false;
    }
  });

  capture.on('chunk', ({ data }: { data: Buffer }) => silence.feed(data));
  capture.on('error', (err: Error) => console.error('Capture error:', err));

  capture.start();

  process.on('SIGINT', () => {
    capture.stop();
    process.exit(0);
  });

  // Block forever
  await new Promise(() => {});
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
