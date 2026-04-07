
# Speaky Meet Agent

> A fully open-source AI agent that joins Google Meet calls, listens in real-time, processes speech with a local LLM, and speaks replies — **zero paid APIs, zero cloud dependencies.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen)](https://nodejs.org/)
[![pnpm >= 8](https://img.shields.io/badge/pnpm-%3E%3D8.0.0-orange)](https://pnpm.io/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-blue)](https://www.typescriptlang.org/)

---

## Table of Contents

- [Problem Statement](#problem-statement)
- [Key Features](#key-features)
- [Demo](#demo)
- [Architecture Overview](#architecture-overview)
- [Tech Stack](#tech-stack)
- [Requirements / Prerequisites](#requirements--prerequisites)
- [Installation](#installation)
- [Configuration](#configuration)
- [Usage / Quick Start](#usage--quick-start)
- [CLI Commands](#cli-commands)
- [Folder Structure](#folder-structure)
- [Development Setup](#development-setup)
- [Testing](#testing)
- [Deployment](#deployment)
- [Performance Considerations](#performance-considerations)
- [Security Considerations](#security-considerations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Coding Standards](#coding-standards)
- [License](#license)
- [Author](#author)
- [Acknowledgements](#acknowledgements)
- [FAQ / Troubleshooting](#faq--troubleshooting)
- [Changelog](#changelog)

---

## Problem Statement

Adding an AI assistant to a live video call typically requires:

- Expensive cloud STT/TTS APIs (Google Cloud, AWS, Azure, OpenAI Whisper API)
- Proprietary meeting-bot SDKs with per-seat or per-minute billing
- Vendor lock-in, data privacy risks, and unpredictable costs

**Speaky solves all of this.** It joins a Google Meet call as a real participant, listens to the conversation, transcribes speech with a local Whisper model, reasons with a locally-running LLM via Ollama, and speaks replies through a neural TTS engine — all running entirely on your own hardware. No API keys. No subscriptions. No data leaves your machine.

---

## Key Features

| Feature | Details |
|---|---|
| **Headless Meet automation** | Puppeteer-based Chrome bot with stealth mode, auto-join, camera off, smart mic toggling |
| **Local Speech-to-Text** | `faster-whisper` — runs `tiny.en` → `medium.en` locally with VAD |
| **Local LLM inference** | Ollama — supports `llama3`, `mistral`, `qwen2.5`, `gemma`, `phi3`, and any GGUF model |
| **Local Text-to-Speech** | Piper TTS — neural, fast, offline, multiple voices |
| **Echo prevention** | Audio capture is paused while the bot is speaking; mic is muted in Meet between responses |
| **Conversation history** | Last 20 messages maintained; auto-trimmed to prevent context overflow |
| **Streaming LLM output** | Tokens printed to stdout in real time as the LLM generates |
| **Configurable silence detection** | RMS-based voice activity; configurable threshold and timeout |
| **Cross-platform audio** | macOS (BlackHole + avfoundation), Linux (PulseAudio loopback) via ffmpeg abstraction |
| **Pre-flight checks** | Validates Ollama, model availability, audio device, and binaries before joining |
| **Graceful shutdown** | `SIGINT`/`SIGTERM` cleanly exits Chrome, stops audio, and unmutes/mutes correctly |
| **Fully open-source** | MIT license, no telemetry, no proprietary dependencies |

---

## Demo

_Demo video / screenshots coming soon — space reserved for upload._

---

## Architecture Overview

### Full System Flow

```mermaid
flowchart TD
    subgraph STARTUP["Startup"]
        A([start-agent.sh]) --> B[Pre-flight checks\nOllama · Piper · Whisper · BlackHole]
        B --> C[node index.js\n--meet URL]
    end

    subgraph BROWSER["MeetBot — Chrome via Puppeteer"]
        C --> D[Launch Google Chrome\nUser Data Dir: chromium-profile]
        D --> E{Already\nsigned in?}
        E -->|No| F[Navigate to accounts.google.com\nType email · Wait for Touch ID]
        F --> G[Signed in]
        E -->|Yes| G
        G --> H[Navigate to meet.google.com/xxx]
        H --> I[Pre-join screen\nDisable camera · Mute mic · Set name]
        I --> J[Click Join Now]
        J --> K[In the meeting\nmic muted · cam off]
    end

    subgraph LISTEN["Listening Pipeline"]
        K --> L[AudioCapture\nffmpeg avfoundation\nBlackHole 2ch input]
        L --> M[PCM chunks\n16kHz mono]
        M --> N{SilenceDetector\nRMS threshold}
        N -->|silence only| N
        N -->|speech detected then silence| O[Buffered speech audio]
    end

    subgraph STT["Speech-to-Text"]
        O --> P[faster-whisper\nbase.en model\nlocal · no API]
        P --> Q[Transcript text]
    end

    subgraph LLM["LLM — Ollama"]
        Q --> R[SpeakyAgent\nConversation history]
        R --> S[LLM via Ollama\nhttp://localhost:11434\nStreaming tokens]
        S --> T[Agent reply text]
    end

    subgraph TTS["Text-to-Speech"]
        T --> U[PiperTTS\nen_US-lessac-medium.onnx]
        U --> V[WAV buffer]
    end

    subgraph OUTPUT["Audio Output → Meet"]
        V --> W[speakStart event → Unmute mic]
        W --> X[VirtualMicOutput\nffmpeg → BlackHole 2ch]
        X --> Y[Chrome mic input → Google Meet]
        Y --> Z[Participants hear the agent]
        Z --> CC[speakEnd event → Re-mute mic]
        CC --> N
    end
```

### Component Map

```mermaid
flowchart LR
    subgraph apps["apps/"]
        MB["meeting-bot\n├─ index.ts — CLI entry\n├─ meet-bot.ts — Puppeteer\n└─ conversation-loop.ts — Pipeline"]
        AG["agent/\n└─ index.ts — standalone agent"]
    end

    subgraph packages["packages/"]
        AUD["audio\n├─ AudioCapture\n├─ VirtualMicOutput\n└─ SilenceDetector"]
        STT2["stt\n└─ WhisperSTT"]
        TTS2["tts\n└─ PiperTTS"]
        LLM2["llm\n└─ OllamaClient"]
        CORE["openclaw\n└─ SpeakyAgent"]
    end

    MB -->|uses| AUD
    MB -->|uses| STT2
    MB -->|uses| TTS2
    MB -->|uses| CORE
    CORE -->|uses| LLM2
```

### Audio Routing

```mermaid
flowchart LR
    MEET["Google Meet\nCloud"] -->|streams meeting audio to Chrome| BH_IN["BlackHole 2ch\nVirtual Device"]
    BH_IN -->|avfoundation capture| FFMPEG_IN["ffmpeg\nAudioCapture"]
    FFMPEG_IN -->|PCM 16kHz| WHISPER["faster-whisper\nSTT"]

    PIPER["piper TTS"] -->|WAV| FFMPEG_OUT["ffmpeg\naudiotoolbox"]
    FFMPEG_OUT -->|audio out| BH_OUT["BlackHole 2ch"]
    BH_OUT -->|Chrome mic input when unmuted| MEET
```

### State Machine

```mermaid
stateDiagram-v2
    [*] --> Startup
    Startup --> SignIn: Launch Chrome
    SignIn --> Joining: Authenticated
    Joining --> Listening: Joined meeting
    Listening --> Transcribing: Speech → silence
    Transcribing --> Thinking: Whisper returns text
    Thinking --> Speaking: LLM returns reply
    Speaking --> Listening: TTS done · mic re-muted
    Listening --> [*]: SIGINT / leave
```

---

## Tech Stack

### Language & Runtime

| Layer | Technology |
|---|---|
| Language | TypeScript 5.4.5 |
| Runtime | Node.js ≥ 18 |
| Package manager | pnpm ≥ 8 (monorepo workspaces) |
| Python wrapper | Python 3 (faster-whisper CLI shim) |

### npm Dependencies

| Package | Version | Purpose |
|---|---|---|
| `puppeteer` | ^22.8.2 | Chrome/Chromium automation |
| `puppeteer-extra` | ^3.3.6 | Plugin system for Puppeteer |
| `puppeteer-extra-plugin-stealth` | ^2.11.2 | Anti-bot-detection evasion |
| `dotenv` | ^16.4.5 | `.env` file loading |
| `minimist` | ^1.2.8 | CLI argument parsing |
| `wav` | ^1.0.2 | WAV file read/write |

### System Dependencies (installed separately)

| Tool | Purpose | Install |
|---|---|---|
| **ffmpeg** | Audio capture & playback routing | `brew install ffmpeg` |
| **Ollama** | Local LLM inference server | [ollama.com](https://ollama.com) |
| **faster-whisper** | Local STT (Python) | `pip install faster-whisper` |
| **Piper TTS** | Local neural TTS binary | See [Prerequisites](#requirements--prerequisites) |
| **BlackHole 2ch** _(macOS)_ | Virtual audio device | `brew install blackhole-2ch` |
| **PulseAudio** _(Linux)_ | Virtual audio device | System package |
| **Chromium / Chrome** | Browser automation target | `brew install chromium` |

---

## Requirements / Prerequisites

- **Node.js** ≥ 18.0.0
- **pnpm** ≥ 8.0.0 (`npm install -g pnpm`)
- **Python** ≥ 3.9
- **ffmpeg** in `PATH`
- **Ollama** running locally on port `11434`
- **faster-whisper** Python package installed
- **Piper** binary + `.onnx` voice model
- **Virtual audio device** (BlackHole on macOS, PulseAudio on Linux)
- A **Google account** with access to Google Meet

### macOS — Install System Dependencies

```bash
# Core tools
brew install ffmpeg chromium ollama python@3.11

# Piper TTS
brew install piper-tts  # or download binary manually (see below)

# BlackHole virtual audio device
brew install blackhole-2ch

# Python STT
pip3 install faster-whisper
```

After installing BlackHole, open **Audio MIDI Setup** (`/Applications/Utilities/Audio MIDI Setup.app`), click **+** → **Create Multi-Output Device**, and add both BlackHole 2ch and your built-in output (speakers/headphones). Set this Multi-Output Device as your system output in **System Preferences → Sound**.

### Linux (Ubuntu / Debian) — Install System Dependencies

```bash
# Core tools
sudo apt update && sudo apt install -y ffmpeg chromium-browser python3 python3-pip

# Ollama
curl -fsSL https://ollama.com/install.sh | sh

# Piper TTS
wget https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz
tar -xzf piper_linux_x86_64.tar.gz
sudo mv piper /usr/local/bin/

# PulseAudio virtual mic
pactl load-module module-null-sink sink_name=virtual_mic sink_properties=device.description=VirtualMic
pactl load-module module-loopback source=virtual_mic.monitor

# Python STT
pip3 install faster-whisper
```

### Pull an LLM Model

```bash
ollama pull llama3        # recommended — fast & capable
ollama pull mistral       # lighter alternative
ollama pull qwen2.5       # multilingual, great for non-English
ollama pull gemma         # Google's open model
```

### Download a Piper Voice Model

```bash
mkdir -p ~/.local/share/piper && cd ~/.local/share/piper

# English (US) — Lessac medium quality (recommended)
wget https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx
wget https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json
```

Browse all available voices at [rhasspy/piper-voices on HuggingFace](https://huggingface.co/rhasspy/piper-voices).

---

## Installation

```bash
# 1. Clone the repository
git clone https://github.com/alimovshohrukh/speaky.git
cd speaky

# 2. Install Node.js dependencies
pnpm install

# 3. Build all TypeScript packages
pnpm build

# 4. Copy and configure environment variables
cp .env.example .env
# Edit .env with your settings (see Configuration section)
```

---

## Configuration

All configuration is managed via a `.env` file at the repo root.

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama API endpoint |
| `OLLAMA_MODEL` | `llama3` | LLM model to use for reasoning |
| `WHISPER_MODEL` | `base.en` | Whisper model size: `tiny.en`, `base.en`, `small.en`, `medium.en` |
| `WHISPER_BINARY` | `faster-whisper` | Path or command name for the faster-whisper executable |
| `PIPER_BINARY` | `piper` | Path or command name for the piper executable |
| `PIPER_MODEL` | `~/.local/share/piper/en_US-lessac-medium.onnx` | Path to `.onnx` voice model |
| `VIRTUAL_DEVICE` | `BlackHole 2ch` | Virtual audio device name (macOS: `BlackHole 2ch`, Linux: `virtual_mic.monitor`) |
| `GOOGLE_EMAIL` | _(empty)_ | Dedicated agent Gmail address for auto-login _(optional, see note below)_ |
| `GOOGLE_PASSWORD` | _(empty)_ | Password for the dedicated agent Gmail _(optional, see note below)_ |
| `SILENCE_THRESHOLD_MS` | `1500` | Duration of silence (ms) before processing audio |
| `SAMPLE_RATE` | `16000` | Audio sample rate in Hz (do not change) |
| `CHANNELS` | `1` | Audio channels (mono, do not change) |
| `AGENT_NAME` | `Speaky` | Display name shown in the meeting |
| `CHROMIUM_PATH` | _(auto-detect)_ | Full path to Chromium/Chrome binary |
| `CHROME_USER_DATA_DIR` | `~/Library/Application Support/Google/Chrome` | Chrome user data directory |
| `CHROME_PROFILE` | _(empty)_ | Chrome sub-profile name (e.g., `Profile 3`) |
| `DEBUG` | `false` | Set to `true` for verbose logging |

> **Security note:** Never commit your `.env` file. It is listed in `.gitignore` by default.

> **Recommended: use a dedicated Gmail account for the agent.** Do not use your personal Google account. See [Security Considerations](#security-considerations) for the full rationale.

---

## Usage / Quick Start

### 1. Start Ollama

```bash
ollama serve
```

### 2. (macOS) Launch Chrome with remote debugging

```bash
./launch-chrome.sh
```

This opens Chrome on your existing Google account with a remote debugging port so the bot can attach without re-authenticating.

### 3. Join a meeting

```bash
pnpm start --meet="https://meet.google.com/abc-defg-hij"
```

The agent will:
1. Connect to Chrome (or launch a new instance)
2. Navigate to the Meet URL and join the call
3. Begin listening to participants
4. Transcribe speech → query the LLM → speak the reply through the virtual mic

### 4. Stop the agent

Press `Ctrl+C` — the agent shuts down gracefully, leaves the meeting, and stops all audio processes.

---

## CLI Commands

### Root workspace scripts

```bash
pnpm start --meet="<url>" [options]   # Launch the meeting bot (production)
pnpm start:dev                         # Development mode via ts-node (no build needed)
pnpm agent                             # Run standalone agent (no browser, for testing audio pipeline)
pnpm build                             # Build all TypeScript packages
pnpm build:bot                         # Build meeting-bot app only
pnpm typecheck                         # Type-check all packages without emitting
pnpm clean                             # Delete all dist/ directories
pnpm install:all                       # Install all workspace dependencies
```

### `pnpm start` options

```
--meet, -m        Google Meet URL (REQUIRED)
--model           LLM model name          (default: llama3 / $OLLAMA_MODEL)
--device          Virtual output device   (default: "BlackHole 2ch")
--capture-device  Virtual input device    (default: same as --device)
--ollama          Ollama host URL         (default: http://localhost:11434)
--voice           Piper .onnx model path  (default: $PIPER_MODEL)
--connect, -c     Chrome debug URL        (default: "" — launches new Chrome)
--chrome-profile  Chrome sub-profile name (default: "Profile 3")
--headless        Run Chrome headless     (default: false)
--debug, -d       Enable verbose logging  (default: false)
--help, -h        Show help message
```

### Bash helper scripts

```bash
./launch-chrome.sh                          # Open Chrome with --remote-debugging-port=9222
./start-agent.sh --meet="<url>" [options]   # Pre-flight checks + launch agent
./test_pipeline.sh                          # End-to-end smoke test of all components
```

### Per-package scripts (pnpm filter)

```bash
pnpm --filter audio build         # Build @speaky/audio
pnpm --filter stt typecheck       # Type-check @speaky/stt
pnpm --filter meeting-bot clean   # Clean meeting-bot dist
```
---

## Development Setup

```bash
# Clone and install
git clone https://github.com/alimovshohrukh/speaky.git
cd speaky
pnpm install

# Run without building (ts-node, hot-reloadable)
pnpm start:dev --meet="https://meet.google.com/test-url"

# Or test the audio pipeline standalone (no Chrome needed)
pnpm agent

# Watch-mode build for a specific package
pnpm --filter audio dev
```

The root `tsconfig.json` uses `"composite": true` and project references so each package rebuilds independently. All packages target `ES2022` / `Node16` module resolution.

---

## Testing

There are no unit tests currently. Testing is done through integration smoke tests.

### End-to-end pipeline smoke test

```bash
./test_pipeline.sh
```

This script tests each component in isolation:

1. **Piper TTS** — synthesizes a sample phrase to WAV
2. **faster-whisper STT** — transcribes the synthesized WAV back to text
3. **Ollama LLM** — sends a test prompt and checks for a response
4. **Piper TTS (round-trip)** — synthesizes the LLM reply

Each step prints `PASS` or `FAIL` with the relevant output. No virtual audio device required.

### Manual testing checklist

- [ ] `ollama serve` is running and responds to `curl http://localhost:11434/api/tags`
- [ ] `piper --version` outputs version info
- [ ] `faster-whisper --help` outputs usage info
- [ ] BlackHole 2ch (macOS) or `virtual_mic.monitor` (Linux) appears in audio device list
- [ ] `./test_pipeline.sh` passes all stages
- [ ] `pnpm start --meet="..." --debug` joins a meeting and logs audio chunks

---

## Deployment

Speaky is designed to run on a local machine or a private server — it is **not** a cloud-deployed service. No Docker image or hosted version exists by design (all processing is local).

### Running on a headless Linux server

```bash
# Install a virtual display (required for Chromium)
sudo apt install -y xvfb

# Run Chrome with a virtual display
export DISPLAY=:99
Xvfb :99 -screen 0 1280x720x24 &

# Set up PulseAudio virtual mic
pactl load-module module-null-sink sink_name=virtual_mic
pactl load-module module-loopback source=virtual_mic.monitor

# Launch the agent
./start-agent.sh --meet="https://meet.google.com/xxx-yyyy-zzz" --headless
```

### Running as a background service (systemd)

```ini
[Unit]
Description=Speaky Meet Agent
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/speaky
ExecStart=/usr/bin/node --env-file=.env apps/meeting-bot/dist/index.js --meet=MEET_URL
Restart=on-failure
Environment=DISPLAY=:99

[Install]
WantedBy=multi-user.target
```
---

## Performance Considerations

- **STT latency** is dominated by the Whisper model size. `base.en` (~150 MB) has ~1–2 s latency on a modern CPU. Use `tiny.en` for sub-second latency or `small.en` for better accuracy.
- **LLM latency** depends on the model and hardware. `mistral:7b` on CPU takes 5–15 s per response; with an NVIDIA GPU via Ollama, this drops to under 2 s. Use `qwen2.5:3b` for fastest CPU inference.
- **TTS latency** with Piper is typically under 200 ms for a short sentence on CPU.
- **Total pipeline latency** (speech → reply audio): ~3–20 s on CPU, ~1–3 s on GPU.
- **Echo prevention**: The bot pauses audio capture during TTS playback, which eliminates self-feedback but adds a brief dead zone at the start of each listening window.
- **Silence threshold**: `SILENCE_THRESHOLD_MS=1500` is a good default. Lower it (`800`) for snappier responses; raise it (`2500`) in noisy environments to avoid premature cutoffs.
- **Conversation history** is capped at 20 messages. This keeps the LLM context short and inference fast. Adjust in `packages/openclaw/src/index.ts` if needed.

---

## Security Considerations

- **No external network calls** — all inference runs locally. Audio data never leaves the machine.
- **Use a dedicated Gmail account for the agent — do not use your personal account.** There are several concrete reasons:
  - Google may flag and temporarily suspend accounts it detects are being controlled by automation. A dedicated account contains the blast radius to a throwaway address.
  - The Chrome profile for the bot stores session cookies on disk. If that directory is ever accidentally committed, copied, or accessed by another process, a dedicated account limits what an attacker can reach — not your email, Drive, YouTube history, or payment methods.
  - Google Meet sometimes prompts for re-authentication mid-session. With a dedicated account you can store `GOOGLE_EMAIL` and `GOOGLE_PASSWORD` in `.env` safely, without putting your personal password in any config file.
  - A dedicated account makes it easy to see exactly what the bot has joined, sent, or accessed without mixing it with your personal activity log.
  - Create one at [accounts.google.com](https://accounts.google.com/signup) and set `GOOGLE_EMAIL` / `GOOGLE_PASSWORD` in `.env` accordingly.
- **Google credentials** are optional and stored only in `.env`, which is git-ignored. Prefer using Chrome's existing session via `launch-chrome.sh` over plaintext credentials where possible.
- **Chrome remote debugging port** (`9222`) is bound to `localhost` only. Do not expose it to a network interface.
- **Bot detection**: `puppeteer-extra-plugin-stealth` masks automation signals. Google may still detect and block the bot — this is expected behavior and not a security flaw.
- **Meeting access**: The bot joins any Meet URL it is given. Restrict access to the machine running the agent. Do not expose the CLI to an untrusted HTTP API without authentication.
- **Temp files**: WAV files for STT/TTS are written to the OS temp directory and cleaned up after use.
- **Dependency audit**: Run `pnpm audit` periodically to check for known vulnerabilities in npm packages.

---

## Roadmap

- [ ] **Multi-speaker diarization** — identify who is speaking using pyannote or WhisperX
- [ ] **Interrupt handling** — let participants interrupt the bot mid-speech
- [ ] **Retrieval-augmented generation (RAG)** — give the bot access to documents or a knowledge base
- [ ] **Custom system prompts via CLI** — `--system-prompt "You are a meeting facilitator…"`
- [ ] **Zoom support** — extend the browser bot to join Zoom meetings
- [ ] **Microsoft Teams support** — extend to Teams web client
- [ ] **Web UI** — simple browser dashboard to start/stop the bot and view transcripts
- [ ] **Transcript export** — save full conversation to Markdown or JSON after the meeting
- [ ] **Docker image** — containerized deployment with virtual display and PulseAudio
- [ ] **GPU acceleration guide** — Ollama + CUDA setup for fast inference
- [ ] **Unit tests** — Jest suite for each package
- [ ] **GitHub Actions CI** — lint, typecheck, and test on push

---

## Contributing

Contributions are welcome! Please follow these steps:

1. **Fork** the repository and create a branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```

2. **Make your changes** — keep commits atomic and focused.

3. **Run checks** before opening a PR:
   ```bash
   pnpm typecheck
   ./test_pipeline.sh
   ```

4. **Open a Pull Request** against `main` with a clear description of what the change does and why.

5. **Issues** — use GitHub Issues to report bugs, request features, or ask questions. Please include your OS, Node version, and the output of `./test_pipeline.sh` when reporting bugs.

### What makes a good contribution

- Bug fixes with a clear reproduction case
- New LLM / STT / TTS backend integrations (keep them behind an interface)
- Performance improvements with measurable benchmarks
- Platform support (Windows, ARM, etc.)
- Documentation improvements

---

## Coding Standards

- **TypeScript strict mode** — all packages use `"strict": true`
- **No `any`** — use proper types or `unknown` + type guards
- **ES Modules** — all packages use `"type": "module"` and `.js` extensions in imports
- **No default exports** — named exports only for all public APIs
- **EventEmitter patterns** — async communication between components uses Node.js `EventEmitter`
- **No bundler** — TypeScript compiles directly to `dist/` with `tsc`; no Webpack/esbuild
- **Formatting** — 2-space indentation, single quotes, no semicolons (follow the existing style)
- **No external HTTP calls** — all network I/O goes to `localhost` only
- **Platform branching** — use `process.platform === 'darwin'` checks; never hardcode macOS-only behavior without a Linux fallback

Run typechecks across all packages:
```bash
pnpm typecheck
```

---

## License

This project is licensed under the **MIT License** — see the [LICENSE](./LICENSE) file for full text.

---

## Author

**Shohrukh Alimov**
- GitHub: [@alimovshohrukh](https://github.com/alimovshohrukh)
- Email: alimovshohrukh@gmail.com

---

## Acknowledgements

- [Ollama](https://ollama.com) — dead-simple local LLM inference
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) — CTranslate2-optimized Whisper implementation
- [Piper TTS](https://github.com/rhasspy/piper) — fast, local, neural text-to-speech by Rhasspy
- [BlackHole](https://github.com/ExistentialAudio/BlackHole) — zero-latency virtual audio driver for macOS
- [Puppeteer](https://pptr.dev) — headless Chrome automation
- [puppeteer-extra-plugin-stealth](https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-stealth) — anti-detection layer
- [OpenAI Whisper](https://github.com/openai/whisper) — the original speech recognition model that faster-whisper is based on

---

## FAQ / Troubleshooting

### Chromium not found

```bash
which chromium || which chromium-browser || which google-chrome
```

If it is not in `PATH`, set `CHROMIUM_PATH` in `.env` to the full binary path.

### Ollama not responding

```bash
ollama serve        # start in foreground to see errors
ollama pull llama3  # pull model if missing
curl http://localhost:11434/api/tags  # verify it is reachable
```

### No audio captured / silence detector never triggers

1. Verify the virtual device name exactly matches `VIRTUAL_DEVICE` in `.env` (case-sensitive).
2. On macOS, confirm the Multi-Output Device includes BlackHole 2ch and is set as the **system output**.
3. Run `ffmpeg -f avfoundation -list_devices true -i ""` (macOS) or `pactl list sources` (Linux) to see available device names.
4. Lower `SILENCE_THRESHOLD_MS` to `800` to check if audio is coming in but threshold is too high.

### Whisper errors / import issues

```bash
pip install -U faster-whisper
```

If `faster-whisper` command is not found, set `WHISPER_BINARY` in `.env` to the full Python module path:
```bash
WHISPER_BINARY=python3 -m faster_whisper
```

### Bot gets stuck on the pre-join screen

The Meet UI changes frequently. If the bot fails to click "Join Now," it saves a debug screenshot to `meet-debug-<timestamp>.png` in the working directory. Inspect it to see what the current UI looks like and open an issue.

### TypeScript build errors

```bash
pnpm clean && pnpm install && pnpm build
```

### The bot speaks but participants cannot hear it

On macOS, verify:
- BlackHole 2ch is included in the Multi-Output Device
- Chrome's microphone input is set to BlackHole 2ch (check in Meet's audio settings)
- The `VIRTUAL_DEVICE` in `.env` matches the name Chrome sees

---

## Changelog

### v1.0.0 — Initial Release

- Puppeteer-based Google Meet bot with auto-join, camera disable, and smart mic toggling
- Real-time audio capture via ffmpeg + BlackHole (macOS) / PulseAudio (Linux)
- RMS-based silence detection with configurable threshold
- Local STT via faster-whisper (`tiny.en` → `medium.en`)
- Local LLM via Ollama (llama3, mistral, qwen2.5, gemma, phi3)
- Local TTS via Piper (multiple voice models)
- Conversation history (last 20 messages)
- Streaming LLM output to stdout
- Echo prevention (capture paused during TTS playback)
- Pre-flight checks for all system dependencies
- Graceful shutdown on SIGINT/SIGTERM
- `.env`-based configuration with full CLI override support
- TypeScript monorepo with pnpm workspaces
- End-to-end smoke test script
