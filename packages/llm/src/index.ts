import * as http from 'node:http';
import * as https from 'node:https';

export interface OllamaOptions {
  host?: string;
  model?: string;
  systemPrompt?: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaGenerateOptions {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

/**
 * Minimal Ollama API client — no external dependencies.
 * Uses Node.js built-in http / https modules.
 */
export class OllamaClient {
  private host: string;
  private model: string;
  private systemPrompt: string;

  constructor(opts: OllamaOptions = {}) {
    this.host = opts.host ?? 'http://localhost:11434';
    this.model = opts.model ?? 'llama3';
    this.systemPrompt =
      opts.systemPrompt ??
      'You are Speaky agent in a live video call. Speak concisely. Keep answers under 3 sentences. Do not use markdown.';
  }

  /**
   * Send a single user message and get the assistant reply.
   * Supports streaming — calls onToken for each streamed token.
   */
  async chat(
    messages: ChatMessage[],
    opts: OllamaGenerateOptions = {},
    onToken?: (token: string) => void,
  ): Promise<string> {
    const body = JSON.stringify({
      model: this.model,
      messages: [
        { role: 'system', content: this.systemPrompt },
        ...messages,
      ],
      stream: Boolean(onToken),
      options: {
        temperature: opts.temperature ?? 0.7,
        top_p: opts.topP ?? 0.9,
        num_predict: opts.maxTokens ?? 256,
      },
    });

    const url = `${this.host}/api/chat`;
    const stream = Boolean(onToken);

    if (stream && onToken) {
      return this.postStream(url, body, onToken);
    } else {
      return this.postJson(url, body);
    }
  }

  /**
   * Simple generate (single-turn) without history.
   */
  async generate(
    prompt: string,
    opts: OllamaGenerateOptions = {},
    onToken?: (token: string) => void,
  ): Promise<string> {
    const body = JSON.stringify({
      model: this.model,
      prompt: `${this.systemPrompt}\n\nUser: ${prompt}\nAssistant:`,
      stream: Boolean(onToken),
      options: {
        temperature: opts.temperature ?? 0.7,
        top_p: opts.topP ?? 0.9,
        num_predict: opts.maxTokens ?? 256,
      },
    });

    const url = `${this.host}/api/generate`;

    if (onToken) {
      return this.postStream(url, body, onToken);
    }
    return this.postJson(url, body);
  }

  /** Check if Ollama is running and the model is available. */
  async ping(): Promise<boolean> {
    try {
      const res = await this.get(`${this.host}/api/tags`);
      const parsed = JSON.parse(res) as { models: Array<{ name: string }> };
      const available = parsed.models.map((m) => m.name.split(':')[0]);
      return available.includes(this.model.split(':')[0]);
    } catch {
      return false;
    }
  }

  // ─── Private HTTP helpers ──────────────────────────────────────────────────

  private postJson(url: string, body: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = this.request('POST', url, body, (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            const content =
              parsed?.message?.content ??
              parsed?.response ??
              '';
            resolve(content.trim());
          } catch (e) {
            reject(e);
          }
        });
      });
      req.on('error', reject);
    });
  }

  private postStream(
    url: string,
    body: string,
    onToken: (token: string) => void,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      let full = '';

      const req = this.request('POST', url, body, (res) => {
        let remainder = '';

        res.on('data', (chunk: Buffer) => {
          const text = remainder + chunk.toString();
          const lines = text.split('\n');
          remainder = lines.pop() ?? '';

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const obj = JSON.parse(line);
              const token: string =
                obj?.message?.content ?? obj?.response ?? '';
              if (token) {
                full += token;
                onToken(token);
              }
              if (obj?.done) {
                resolve(full.trim());
              }
            } catch {
              // ignore malformed JSON lines
            }
          }
        });

        res.on('end', () => resolve(full.trim()));
        res.on('error', reject);
      });

      req.on('error', reject);
    });
  }

  private get(url: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const parsed = new URL(url);
      const lib = parsed.protocol === 'https:' ? https : http;

      lib.get(url, (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () => resolve(data));
        res.on('error', reject);
      }).on('error', reject);
    });
  }

  private request(
    method: string,
    url: string,
    body: string,
    callback: (res: http.IncomingMessage) => void,
  ): http.ClientRequest {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;

    const options: http.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = lib.request(options, callback);
    req.write(body);
    req.end();
    return req;
  }
}

export default OllamaClient;
