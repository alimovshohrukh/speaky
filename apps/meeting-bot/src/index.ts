#!/usr/bin/env node
/**
 * Speaky Meet Agent — CLI entry point
 *
 * Usage:
 *   pnpm start --meet="https://meet.google.com/xxx-yyyy-zzz"
 *   pnpm start --meet="..." --model=qwen2.5 --debug
 */

import minimist from 'minimist';
import * as path from 'node:path';
import * as os from 'node:os';
import { MeetBot } from './meet-bot.js';
import { ConversationLoop } from './conversation-loop.js';

// ─── Parse CLI args ─────────────────────────────────────────────────────────

const argv = minimist(process.argv.slice(2), {
  string: ['meet', 'model', 'voice', 'device', 'capture-device', 'ollama', 'connect', 'chrome-profile'],
  boolean: ['debug', 'headless', 'help'],
  alias: {
    m: 'meet',
    h: 'help',
    d: 'debug',
    c: 'connect',
  },
  default: {
    model: process.env['OLLAMA_MODEL'] ?? 'mistral',
    device: process.env['VIRTUAL_DEVICE'] ?? 'BlackHole 2ch',
    'capture-device': process.env['VIRTUAL_DEVICE'] ?? 'BlackHole 2ch',
    ollama: process.env['OLLAMA_HOST'] ?? 'http://localhost:11434',
    connect: process.env['CHROME_DEBUG_URL'] ?? '',
    'chrome-profile': process.env['CHROME_PROFILE'] ?? 'Profile 3',
    voice: expandHome(
      process.env['PIPER_MODEL'] ??
        '~/.local/share/piper/en_US-lessac-medium.onnx',
    ),
    debug: process.env['DEBUG'] === 'true',
    headless: false,
  },
});

if (argv['help']) {
  printHelp();
  process.exit(0);
}

if (!argv['meet']) {
  console.error(
    '❌ Missing required argument: --meet\n\n' +
    'Usage: pnpm start --meet="https://meet.google.com/xxx-yyyy-zzz"\n',
  );
  process.exit(1);
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const meetUrl: string = argv['meet'];
  const model: string = argv['model'];
  const outputDevice: string = argv['device'];
  const captureDevice: string = argv['capture-device'];
  const piperModel: string = argv['voice'];
  const piperBinary: string = process.env['PIPER_BINARY'] ?? 'piper';
  const whisperModel: string = process.env['WHISPER_MODEL'] ?? 'base.en';
  const whisperBinary: string = process.env['WHISPER_BINARY'] ?? 'faster-whisper';
  const ollamaHost: string = argv['ollama'];
  const agentName: string = process.env['AGENT_NAME'] ?? 'Speaky';
  const silenceMs: number = Number(process.env['SILENCE_THRESHOLD_MS'] ?? 1500);
  const debug: boolean = argv['debug'];
  const headless: boolean = argv['headless'];
  const connectUrl: string = argv['connect'] ?? '';
  const chromeUserDataDir: string = expandHome(
    process.env['CHROME_USER_DATA_DIR'] ??
    `~/Library/Application Support/Google/Chrome`,
  );
  // Only set chromeProfile when an explicit sub-profile is needed
  // (i.e. when pointing to the main Chrome user-data-dir with multiple profiles)
  const chromeProfile: string = process.env['CHROME_PROFILE'] ? argv['chrome-profile'] : '';

  printBanner(meetUrl, model, outputDevice, connectUrl || undefined);

  // 1. Start conversation loop (audio processing)
  const loop = new ConversationLoop({
    captureDevice,
    outputDevice,
    whisperModel,
    whisperBinary,
    piperBinary,
    piperModel,
    ollamaHost,
    llmModel: model,
    agentName,
    silenceMs,
    debug,
  });

  // 2. Launch meeting bot
  const bot = new MeetBot({
    meetUrl,
    connectUrl: connectUrl || undefined,
    agentName,
    chromeUserDataDir,
    chromeProfileDir: chromeProfile,
    googleEmail: process.env['GOOGLE_EMAIL'] ?? '',
    googlePassword: process.env['GOOGLE_PASSWORD'] ?? '',
    enableVideo: false,
    enableMic: true,
    headless,
    debug,
  });

  // ─── Graceful shutdown ─────────────────────────────────────────────────────

  const shutdown = async (signal: string) => {
    console.log(`\n\n[Signal: ${signal}] Shutting down…`);
    loop.stop();
    await bot.leave();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // ─── Event logging ─────────────────────────────────────────────────────────

  loop.on('error', (err: Error) => {
    console.error('\n[Loop Error]', err.message);
  });

  loop.on('stopped', () => {
    console.log('Conversation loop stopped.');
  });

  // ─── Mic mute/unmute around TTS so phone participants hear the bot ──────────
  // Mic stays muted by default (prevents echo). Unmute only while speaking.

  loop.on('speakStart', () => {
    bot.setMicMuted(false).catch(() => {});
  });

  loop.on('speakEnd', () => {
    bot.setMicMuted(true).catch(() => {});
  });

  // ─── Join meeting then start listening ─────────────────────────────────────

  try {
    console.log('\n🚀 Launching Chromium and joining meeting…\n');
    await bot.join();
    console.log('✅ Joined meeting.\n');

    // Small delay to let the meeting audio settle
    await sleep(3000);
    await bot.dismissPrompts();

    // Start the conversation pipeline
    await loop.start();

    // Keep process alive
    await keepAlive();
  } catch (err) {
    console.error('Fatal error:', err);
    loop.stop();
    await bot.leave();
    process.exit(1);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function keepAlive(): Promise<never> {
  return new Promise(() => {
    // Runs forever until SIGINT/SIGTERM
  });
}

function expandHome(p: string): string {
  if (p.startsWith('~')) {
    return path.join(os.homedir(), p.slice(1));
  }
  return p;
}

function printBanner(meetUrl: string, model: string, device: string, connectUrl?: string) {
  const lines = [
    '',
    '╔══════════════════════════════════════════════════╗',
    '║          Speaky Meet Agent  v1.0.0            ║',
    '║       Fully Open-Source — No Paid APIs          ║',
    '╚══════════════════════════════════════════════════╝',
    '',
    `  Meet URL : ${meetUrl}`,
    `  LLM      : ${model} (Ollama)`,
    `  STT      : faster-whisper`,
    `  TTS      : Piper`,
    `  Mic Out  : ${device}`,
    `  Chrome   : ${connectUrl ? `connecting to ${connectUrl}` : 'launching new instance'}`,
    '',
  ];
  console.log(lines.join('\n'));
}

function printHelp() {
  console.log(`
Speaky Meet Agent — Join Google Meet with a local AI agent

Usage:
  pnpm start --meet=<url> [options]

Options:
  --meet, -m    Google Meet URL (required)
  --model       LLM model name (default: llama3)
  --device      Virtual output device name (default: "BlackHole 2ch")
  --capture-device  Virtual input device for capture (default: same as --device)
  --ollama      Ollama host URL (default: http://localhost:11434)
  --voice       Path to Piper .onnx model file
  --headless    Run Chromium in headless mode
  --debug       Enable verbose debug logging
  --help, -h    Show this help message

Environment variables (override via .env):
  OLLAMA_HOST, OLLAMA_MODEL, WHISPER_MODEL, PIPER_BINARY,
  PIPER_MODEL, VIRTUAL_DEVICE, AGENT_NAME, SILENCE_THRESHOLD_MS,
  CHROMIUM_PATH, DEBUG

Examples:
  pnpm start --meet="https://meet.google.com/abc-defg-hij"
  pnpm start --meet="..." --model=qwen2.5 --debug
  pnpm start --meet="..." --headless
`);
}

main().catch((err) => {
  console.error('Unhandled error:', err);
  process.exit(1);
});
