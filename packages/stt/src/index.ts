import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export interface WhisperOptions {
  /** Whisper model size: tiny.en / base.en / small.en / medium.en */
  model?: string;
  /** Language hint (default: en) */
  language?: string;
  /** Path to the faster-whisper binary or 'faster-whisper' if on PATH */
  binary?: string;
}

export interface Transcript {
  text: string;
  isFinal: boolean;
  timestamp: number;
}

/**
 * WhisperSTT wraps the faster-whisper CLI.
 * Feed it raw 16kHz mono PCM buffers and it emits Transcript events.
 */
export class WhisperSTT extends EventEmitter {
  private opts: Required<WhisperOptions>;

  constructor(opts: WhisperOptions = {}) {
    super();
    this.opts = {
      model: opts.model ?? 'base.en',
      language: opts.language ?? 'en',
      binary: opts.binary ?? 'faster-whisper',
    };
  }

  /**
   * Transcribe a raw PCM buffer (16kHz, mono, int16-le).
   * Returns the transcribed text.
   */
  async transcribe(pcmBuffer: Buffer): Promise<string> {
    // Write PCM to a temp WAV file so whisper can read it
    const tmpDir = os.tmpdir();
    const wavPath = path.join(tmpDir, `speaky_${Date.now()}.wav`);

    await this.writePcmAsWav(pcmBuffer, wavPath);

    try {
      const text = await this.runWhisper(wavPath);
      const transcript: Transcript = {
        text: text.trim(),
        isFinal: true,
        timestamp: Date.now(),
      };
      this.emit('transcript', transcript);
      return transcript.text;
    } finally {
      fs.unlinkSync(wavPath);
    }
  }

  private runWhisper(wavPath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const { binary, model, language } = this.opts;

      const args = [
        wavPath,
        '--model', model,
        '--language', language,
        '--output_format', 'txt',
        '--output_dir', path.dirname(wavPath),
        '--task', 'transcribe',
        '--beam_size', '5',
        '--vad_filter', 'true',
      ];

      let stdout = '';
      let stderr = '';

      const proc = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });

      proc.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));

      proc.on('close', (code) => {
        if (code !== 0) {
          // Try to read output txt file that faster-whisper writes
          const txtPath = wavPath.replace('.wav', '.txt');
          if (fs.existsSync(txtPath)) {
            const result = fs.readFileSync(txtPath, 'utf8');
            fs.unlinkSync(txtPath);
            resolve(result);
          } else {
            reject(new Error(`faster-whisper exited ${code}: ${stderr}`));
          }
        } else {
          const txtPath = wavPath.replace('.wav', '.txt');
          if (fs.existsSync(txtPath)) {
            const result = fs.readFileSync(txtPath, 'utf8');
            fs.unlinkSync(txtPath);
            resolve(result || stdout);
          } else {
            resolve(stdout);
          }
        }
      });

      proc.on('error', reject);
    });
  }

  /**
   * Write raw PCM (16kHz, mono, int16-le) into a WAV file.
   */
  private writePcmAsWav(pcm: Buffer, outPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const sampleRate = 16000;
      const channels = 1;
      const bitDepth = 16;
      const byteRate = (sampleRate * channels * bitDepth) / 8;
      const blockAlign = (channels * bitDepth) / 8;
      const dataSize = pcm.length;
      const fileSize = 44 + dataSize;

      const header = Buffer.alloc(44);
      header.write('RIFF', 0);
      header.writeUInt32LE(fileSize - 8, 4);
      header.write('WAVE', 8);
      header.write('fmt ', 12);
      header.writeUInt32LE(16, 16);     // PCM chunk size
      header.writeUInt16LE(1, 20);      // PCM format
      header.writeUInt16LE(channels, 22);
      header.writeUInt32LE(sampleRate, 24);
      header.writeUInt32LE(byteRate, 28);
      header.writeUInt16LE(blockAlign, 32);
      header.writeUInt16LE(bitDepth, 34);
      header.write('data', 36);
      header.writeUInt32LE(dataSize, 40);

      const wav = Buffer.concat([header, pcm]);
      fs.writeFile(outPath, wav, (err) => (err ? reject(err) : resolve()));
    });
  }
}

export default WhisperSTT;
