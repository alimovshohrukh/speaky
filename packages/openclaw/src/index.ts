import { OllamaClient, ChatMessage, OllamaGenerateOptions } from '@speaky/llm';
import { EventEmitter } from 'node:events';

export interface SpeakyOptions {
  ollamaHost?: string;
  model?: string;
  systemPrompt?: string;
  /** Max messages kept in history (default: 20) */
  maxHistory?: number;
  /** Name to display in logs */
  agentName?: string;
}

export interface AgentTurn {
  userText: string;
  agentReply: string;
  timestamp: number;
}

/**
 * Speaky agent — maintains conversation history and delegates to the LLM.
 * Emits events during the turn lifecycle.
 */
export class SpeakyAgent extends EventEmitter {
  private llm: OllamaClient;
  private history: ChatMessage[] = [];
  private maxHistory: number;
  private agentName: string;
  private busy = false;

  constructor(opts: SpeakyOptions = {}) {
    super();
    this.maxHistory = opts.maxHistory ?? 20;
    this.agentName = opts.agentName ?? 'Speaky';

    this.llm = new OllamaClient({
      host: opts.ollamaHost ?? 'http://localhost:11434',
      model: opts.model ?? 'llama3',
      systemPrompt:
        opts.systemPrompt ??
        `You are ${this.agentName}, an AI agent participating in a live video call. ` +
        'Respond concisely and conversationally. ' +
        'Keep answers under 3 sentences. ' +
        'Do not use markdown, bullet points, or special formatting — speak naturally.',
    });
  }

  /**
   * Returns true if Ollama is reachable and the model is loaded.
   */
  async isReady(): Promise<boolean> {
    return this.llm.ping();
  }

  /**
   * Process a user utterance and return the agent reply.
   * Emits: 'thinking', 'token', 'reply', 'error'
   */
  async respond(
    userText: string,
    genOpts: OllamaGenerateOptions = {},
  ): Promise<string> {
    if (this.busy) {
      // If already responding, interrupt and reset
      this.emit('interrupted');
      this.busy = false;
    }

    this.busy = true;
    this.emit('thinking', userText);

    try {
      // Add user turn to history
      this.history.push({ role: 'user', content: userText });
      this.trimHistory();

      let reply = '';

      // Stream tokens in real-time
      reply = await this.llm.chat(
        this.history,
        genOpts,
        (token) => {
          this.emit('token', token);
        },
      );

      // Add assistant turn to history
      this.history.push({ role: 'assistant', content: reply });
      this.trimHistory();

      const turn: AgentTurn = {
        userText,
        agentReply: reply,
        timestamp: Date.now(),
      };

      this.emit('reply', turn);
      this.busy = false;
      return reply;
    } catch (err) {
      this.busy = false;
      this.emit('error', err);
      throw err;
    }
  }

  /** Clear conversation history. */
  resetHistory(): void {
    this.history = [];
    this.emit('reset');
  }

  /** Return a copy of the current history. */
  getHistory(): ChatMessage[] {
    return [...this.history];
  }

  get isBusy(): boolean {
    return this.busy;
  }

  private trimHistory(): void {
    // Keep only the last maxHistory messages (excluding system)
    while (this.history.length > this.maxHistory) {
      this.history.shift();
    }
  }
}

export default SpeakyAgent;
export type { ChatMessage, OllamaGenerateOptions };
