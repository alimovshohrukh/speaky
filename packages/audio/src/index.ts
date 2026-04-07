import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export interface AudioCaptureOptions {
  /** Name of the virtual/real audio input device */
  deviceName: string;
  /** Sample rate in Hz (default: 16000) */
  sampleRate?: number;
  /** Number of channels (default: 1 = mono) */
  channels?: number;
  /** Bit depth (default: 16) */
  bitDepth?: number;
}

export interface AudioChunk {
  data: Buffer;
  timestamp: number;
}

/**
 * AudioCapture records audio from a named input device via ffmpeg.
 * Emits 'chunk' events with raw PCM buffers.
 */
export class AudioCapture extends EventEmitter {
  private proc: ChildProcess | null = null;
  private opts: Required<AudioCaptureOptions>;
  private running = false;

  constructor(opts: AudioCaptureOptions) {
    super();
    this.opts = {
      sampleRate: 16000,
      channels: 1,
      bitDepth: 16,
      ...opts,
    };
  }

  /** Start capturing audio. Emits 'chunk', 'error', 'close'. */
  start(): void {
    if (this.running) return;
    this.running = true;

    const { deviceName, sampleRate, channels, bitDepth } = this.opts;
    const platform = os.platform();

    let inputFormat: string;
    let inputDevice: string;

    if (platform === 'darwin') {
      inputFormat = 'avfoundation';
      inputDevice = `:${deviceName}`;
    } else if (platform === 'linux') {
      inputFormat = 'pulse';
      inputDevice = deviceName;
    } else {
      throw new Error(`Unsupported platform: ${platform}`);
    }

    const args = [
      '-f', inputFormat,
      '-i', inputDevice,
      '-ar', String(sampleRate),
      '-ac', String(channels),
      '-f', 's16le',           // raw signed 16-bit little-endian PCM
      '-acodec', 'pcm_s16le',
      'pipe:1',                // stdout
    ];

    this.proc = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.proc.stdout?.on('data', (chunk: Buffer) => {
      this.emit('chunk', { data: chunk, timestamp: Date.now() } as AudioChunk);
    });

    this.proc.stderr?.on('data', (data: Buffer) => {
      const msg = data.toString();
      // ffmpeg writes normal info to stderr; only emit error on actual errors
      if (msg.toLowerCase().includes('error')) {
        this.emit('error', new Error(msg.trim()));
      }
    });

    this.proc.on('close', (code) => {
      this.running = false;
      this.emit('close', code);
    });

    this.proc.on('error', (err) => {
      this.running = false;
      this.emit('error', err);
    });
  }

  /** Stop capturing audio. */
  stop(): void {
    if (!this.running || !this.proc) return;
    this.running = false;
    this.proc.kill('SIGTERM');
    this.proc = null;
  }

  get isRunning(): boolean {
    return this.running;
  }
}

/**
 * VirtualMicOutput plays raw PCM/WAV audio through a virtual audio output
 * device using ffmpeg so that the meeting bot's microphone picks it up.
 */
export class VirtualMicOutput {
  private deviceName: string;
  private sampleRate: number;
  private channels: number;
  private playing = false;

  constructor(deviceName: string, sampleRate = 16000, channels = 1) {
    this.deviceName = deviceName;
    this.sampleRate = sampleRate;
    this.channels = channels;
  }

  /**
   * Play a WAV file buffer through the virtual mic.
   * Resolves when playback is complete.
   */
  async playWav(wavBuffer: Buffer): Promise<void> {
    if (this.playing) {
      await this.waitIdle();
    }

    return new Promise((resolve, reject) => {
      this.playing = true;

      // Write to a temp file — avfoundation/afplay don't support stdin piping
      const tmpPath = path.join(os.tmpdir(), `speaky_tts_${Date.now()}.wav`);
      fs.writeFileSync(tmpPath, wavBuffer);

      const platform = os.platform();
      let proc: ReturnType<typeof spawn>;

      if (platform === 'darwin') {
        // Use ffmpeg audiotoolbox to route directly into the named BlackHole device
        // This bypasses the system default output and feeds audio into BlackHole 2ch
        // so Google Meet picks it up as the virtual microphone input.
        proc = spawn('ffmpeg', [
          '-y',
          '-i', tmpPath,
          '-f', 'audiotoolbox', this.deviceName,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
      } else {
        // Linux: use ffmpeg → pulse
        proc = spawn('ffmpeg', [
          '-y',
          '-f', 'wav', '-i', tmpPath,
          '-f', 'pulse', this.deviceName,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
      }

      proc.on('close', (code) => {
        this.playing = false;
        fs.unlink(tmpPath, () => {}); // cleanup temp file
        if (code === 0 || code === null) resolve();
        else reject(new Error(`Audio playback exited with code ${code}`));
      });

      proc.on('error', (err) => {
        this.playing = false;
        fs.unlink(tmpPath, () => {});
        reject(err);
      });
    });
  }

  /** Play a WAV file from disk through the virtual mic. */
  async playWavFile(filePath: string): Promise<void> {
    const buf = fs.readFileSync(filePath);
    return this.playWav(buf);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  private waitIdle(): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (!this.playing) resolve();
        else setTimeout(check, 100);
      };
      check();
    });
  }

}

/**
 * Silence detector: given a stream of PCM chunks, calls onSilence after
 * silenceMs milliseconds of detected silence.
 */
export class SilenceDetector extends EventEmitter {
  private silenceMs: number;
  private threshold: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private buffer: Buffer[] = [];
  private hasSpeech = false;   // true once RMS exceeds threshold in current window

  constructor(silenceMs = 1500, threshold = 500) {
    super();
    this.silenceMs = silenceMs;
    this.threshold = threshold; // RMS amplitude threshold (0-32767)
  }

  feed(chunk: Buffer): void {
    this.buffer.push(chunk);

    const rms = this.computeRms(chunk);

    if (rms > this.threshold) {
      // There is speech — mark it and reset silence timer
      this.hasSpeech = true;
      this.emit('speech');
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    } else {
      // Silence — only start the countdown if we've heard speech first
      if (this.hasSpeech && !this.timer) {
        this.timer = setTimeout(() => {
          const full = Buffer.concat(this.buffer);
          this.emit('silence', full);
          this.buffer = [];
          this.hasSpeech = false;
          this.timer = null;
        }, this.silenceMs);
      } else if (!this.hasSpeech) {
        // Pure silence with no prior speech — keep buffer small (rolling ~2s)
        const maxSilenceBytes = 16000 * 2 * 2; // 2s at 16kHz 16-bit mono
        const total = this.buffer.reduce((s, b) => s + b.length, 0);
        while (this.buffer.length > 1 && total > maxSilenceBytes) {
          this.buffer.shift();
        }
      }
    }
  }

  flush(): Buffer {
    const full = Buffer.concat(this.buffer);
    this.buffer = [];
    this.hasSpeech = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return full;
  }

  private computeRms(buf: Buffer): number {
    let sum = 0;
    const samples = buf.length / 2; // 16-bit = 2 bytes per sample
    for (let i = 0; i < buf.length - 1; i += 2) {
      const sample = buf.readInt16LE(i);
      sum += sample * sample;
    }
    return Math.sqrt(sum / samples);
  }
}

export { AudioCapture as default };
