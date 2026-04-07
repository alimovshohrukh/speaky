import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export interface PiperOptions {
  /** Full path to piper binary */
  binary?: string;
  /** Full path to the .onnx voice model */
  model: string;
  /** Speaking rate multiplier (default 1.0) */
  speakingRate?: number;
}

export type WavBuffer = Buffer;

/**
 * PiperTTS wraps the Piper TTS binary.
 * Converts text → WAV buffer with low latency.
 */
export class PiperTTS {
  private opts: Required<PiperOptions>;

  constructor(opts: PiperOptions) {
    this.opts = {
      binary: opts.binary ?? 'piper',
      model: opts.model,
      speakingRate: opts.speakingRate ?? 1.0,
    };
  }

  /**
   * Synthesize text and return a WAV Buffer.
   */
  async synthesize(text: string): Promise<WavBuffer> {
    const tmpOut = path.join(os.tmpdir(), `piper_${Date.now()}.wav`);

    await this.runPiper(text, tmpOut);

    const buf = fs.readFileSync(tmpOut);
    fs.unlinkSync(tmpOut);
    return buf;
  }

  /**
   * Synthesize text and stream WAV chunks via an async generator.
   * Useful for low-latency playback.
   */
  async *stream(text: string): AsyncGenerator<Buffer> {
    const buf = await this.synthesize(text);
    // Yield in 4kB chunks to simulate streaming
    const chunkSize = 4096;
    for (let i = 0; i < buf.length; i += chunkSize) {
      yield buf.slice(i, i + chunkSize);
    }
  }

  private runPiper(text: string, outPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const { binary, model, speakingRate } = this.opts;

      const args = [
        '--model', model,
        '--output_file', outPath,
        '--length_scale', String(1.0 / speakingRate),
      ];

      const proc = spawn(binary, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stderr = '';
      proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));

      proc.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`piper exited ${code}: ${stderr}`));
        } else {
          resolve();
        }
      });

      proc.on('error', (err) => {
        reject(new Error(`piper spawn error: ${err.message}`));
      });

      // Write text to piper stdin
      proc.stdin.write(text);
      proc.stdin.end();
    });
  }
}

export default PiperTTS;
