import { AudioCapture, VirtualMicOutput, SilenceDetector } from '@speaky/audio';
import { WhisperSTT } from '@speaky/stt';
import { PiperTTS } from '@speaky/tts';
import { SpeakyAgent } from '@speaky/core';
import { EventEmitter } from 'node:events';

export interface ConversationLoopOptions {
  /** Virtual audio input device (for capture) */
  captureDevice: string;
  /** Virtual mic device name (for output) */
  outputDevice: string;
  /** Whisper model size */
  whisperModel?: string;
  /** Path to the faster-whisper binary/script */
  whisperBinary?: string;
  /** Path to Piper binary */
  piperBinary?: string;
  /** Path to Piper .onnx model */
  piperModel: string;
  /** Ollama host URL */
  ollamaHost?: string;
  /** LLM model name */
  llmModel?: string;
  /** System prompt override */
  systemPrompt?: string;
  /** Silence threshold in ms */
  silenceMs?: number;
  /** Sample rate */
  sampleRate?: number;
  /** Agent display name */
  agentName?: string;
  /** Enable debug logging */
  debug?: boolean;
}

const log = (debug: boolean, ...args: unknown[]) => {
  if (debug) {
    const ts = new Date().toISOString().substring(11, 23);
    console.log(`[${ts}]`, ...args);
  }
};

const info = (...args: unknown[]) => {
  const ts = new Date().toISOString().substring(11, 23);
  console.log(`[${ts}]`, ...args);
};

/**
 * ConversationLoop ties together Audio → STT → Agent → TTS → VirtualMic.
 * Manages the full real-time conversation lifecycle.
 */
export class ConversationLoop extends EventEmitter {
  private capture: AudioCapture;
  private output: VirtualMicOutput;
  private silence: SilenceDetector;
  private stt: WhisperSTT;
  private tts: PiperTTS;
  private agent: SpeakyAgent;
  private opts: Required<ConversationLoopOptions>;
  private running = false;
  private processingLock = false;

  constructor(opts: ConversationLoopOptions) {
    super();

    this.opts = {
      whisperModel: 'base.en',
      whisperBinary: 'faster-whisper',
      piperBinary: 'piper',
      ollamaHost: 'http://localhost:11434',
      llmModel: 'llama3',
      systemPrompt: '',
      silenceMs: 1500,
      sampleRate: 16000,
      agentName: 'Speaky',
      debug: false,
      ...opts,
    };

    this.capture = new AudioCapture({
      deviceName: this.opts.captureDevice,
      sampleRate: this.opts.sampleRate,
      channels: 1,
    });

    this.output = new VirtualMicOutput(
      this.opts.outputDevice,
      this.opts.sampleRate,
      1,
    );

    this.silence = new SilenceDetector(this.opts.silenceMs);

    this.stt = new WhisperSTT({
      model: this.opts.whisperModel,
      binary: this.opts.whisperBinary,
    });

    this.tts = new PiperTTS({
      binary: this.opts.piperBinary,
      model: this.opts.piperModel,
    });

    this.agent = new SpeakyAgent({
      ollamaHost: this.opts.ollamaHost,
      model: this.opts.llmModel,
      systemPrompt: this.opts.systemPrompt || undefined,
      agentName: this.opts.agentName,
    });
  }

  /** Start the conversation loop. */
  async start(): Promise<void> {
    const { debug } = this.opts;

    info('🤖 Speaky agent starting…');
    info('⏳ Checking Ollama connectivity…');

    const ready = await this.agent.isReady();
    if (!ready) {
      throw new Error(
        `Ollama is not reachable at ${this.opts.ollamaHost} or model '${this.opts.llmModel}' is not pulled.\n` +
        `Run: ollama pull ${this.opts.llmModel}`,
      );
    }

    info(`✅ LLM ready — model: ${this.opts.llmModel}`);
    info(`🎙️  Capturing from: ${this.opts.captureDevice}`);
    info(`🔊 Output to:      ${this.opts.outputDevice}`);
    info(`📝 STT model:      ${this.opts.whisperModel}`);
    info(`🗣️  TTS model:      ${this.opts.piperModel}`);
    info('');
    info('🟢 Listening… Speak now.');

    this.running = true;

    // Wire silence detector → process utterance
    this.silence.on('silence', async (pcmBuffer: Buffer) => {
      if (pcmBuffer.length < 4000) {
        log(debug, 'Audio chunk too short — ignoring');
        return;
      }

      if (this.processingLock) {
        log(debug, 'Already processing — skip');
        return;
      }

      await this.handleUtterance(pcmBuffer);
    });

    this.silence.on('speech', () => {
      // If agent is speaking and user interrupts, cancel TTS
      if (this.output.isPlaying) {
        log(debug, '⚡ Interruption detected');
        this.emit('interrupted');
      }
    });

    // Wire audio capture → silence detector (skip while bot is speaking to avoid self-echo)
    this.capture.on('chunk', ({ data }: { data: Buffer }) => {
      if (!this.output.isPlaying) {
        this.silence.feed(data);
      }
    });

    this.capture.on('error', (err: Error) => {
      console.error('[AudioCapture] Error:', err.message);
      this.emit('error', err);
    });

    this.capture.on('close', () => {
      info('Audio capture closed.');
      this.running = false;
    });

    // Forward agent events
    this.agent.on('thinking', (text: string) => {
      info(`💭 Thinking about: "${text}"`);
      this.emit('thinking', text);
    });

    this.agent.on('token', (token: string) => {
      process.stdout.write(token);
    });

    this.agent.on('reply', (turn: unknown) => {
      console.log(''); // newline after streaming tokens
      this.emit('reply', turn);
    });

    this.capture.start();
  }

  /** Stop the conversation loop. */
  stop(): void {
    this.running = false;
    this.capture.stop();
    this.emit('stopped');
    info('🔴 ConversationLoop stopped.');
  }

  // ─── Private ───────────────────────────────────────────────────────────────

  private async handleUtterance(pcmBuffer: Buffer): Promise<void> {
    const { debug } = this.opts;
    this.processingLock = true;

    try {
      // 1. Transcribe
      info('🎤 Transcribing…');
      const text = await this.stt.transcribe(pcmBuffer);

      if (!text || text.trim().length < 3) {
        log(debug, 'Empty or too short transcript — skipping');
        return;
      }

      info(`👤 User: "${text}"`);
      this.emit('userSpeech', text);

      // 2. Think → LLM response (streaming tokens print to stdout)
      process.stdout.write('🤖 Agent: ');
      const reply = await this.agent.respond(text);

      if (!reply) {
        log(debug, 'Empty reply from agent');
        return;
      }

      info(`💬 Reply: "${reply}"`);
      this.emit('agentReply', reply);

      // 3. TTS: convert reply text to WAV
      info('🔊 Synthesizing speech…');
      const wavBuffer = await this.tts.synthesize(reply);

      // 4. Unmute mic → play through virtual mic → re-mute
      info('📢 Playing to virtual mic…');
      this.emit('speakStart');
      await this.output.playWav(wavBuffer);
      this.emit('speakEnd');

      info('✅ Turn complete.\n');
    } catch (err) {
      console.error('[ConversationLoop] Error during turn:', err);
      this.emit('error', err);
    } finally {
      this.processingLock = false;
    }
  }

  get isRunning(): boolean {
    return this.running;
  }
}

export default ConversationLoop;
