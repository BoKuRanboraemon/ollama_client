import axios from "axios";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export const OLLAMA_BASE_URL =
  process.env.OLLAMA_URL ?? "http://localhost:11434";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Payload sent to POST /api/generate */
export interface GenerateRequest {
  model: string;
  prompt: string;
  stream?: boolean;
  options?: Record<string, unknown>;
}

/** Single (non-streaming) response from POST /api/generate */
export interface GenerateResponse {
  model: string;
  created_at: string;
  response: string;
  done: boolean;
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
  eval_duration?: number;
}

/** Payload sent to POST /api/chat */
export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  options?: Record<string, unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Single (non-streaming) response from POST /api/chat */
export interface ChatResponse {
  model: string;
  created_at: string;
  message: ChatMessage;
  done: boolean;
  total_duration?: number;
  eval_count?: number;
  eval_duration?: number;
}

/** Model info returned by GET /api/tags */
export interface ModelInfo {
  name: string;
  modified_at: string;
  size: number;
  digest: string;
}

// ---------------------------------------------------------------------------
// OllamaClient
// ---------------------------------------------------------------------------

export class OllamaClient {
  private baseUrl: string;
  private timeout: number;

  constructor(baseUrl: string = OLLAMA_BASE_URL, timeoutMs: number = 300000) {
    this.baseUrl = baseUrl.replace(/\/+$/, ""); // strip trailing slashes
    this.timeout = timeoutMs;
  }

  // ── Health check ────────────────────────────────────────────────────────

  /** Returns true if the Ollama server is reachable. */
  async isHealthy(): Promise<boolean> {
    try {
      const res = await axios.get(this.baseUrl);
      return res.status === 200;
    } catch {
      return false;
    }
  }

  // ── List models ─────────────────────────────────────────────────────────

  /** Lists all locally available models. */
  async listModels(): Promise<ModelInfo[]> {
    const res = await axios.get<{ models: ModelInfo[] }>(
      `${this.baseUrl}/api/tags`
    );
    return res.data.models ?? [];
  }

  // ── Generate (single-turn) ──────────────────────────────────────────────

  /** Sends a prompt and returns the full generated text (non-streaming). */
  async generate(prompt: string, model: string): Promise<GenerateResponse> {
    const payload: GenerateRequest = { model, prompt, stream: false };
    const res = await axios.post<GenerateResponse>(
      `${this.baseUrl}/api/generate`,
      payload,
      { timeout: this.timeout }
    );
    return res.data;
  }

  // ── Chat (multi-turn) ──────────────────────────────────────────────────

  /** Sends a chat conversation and returns the assistant reply (non-streaming). */
  async chat(messages: ChatMessage[], model: string): Promise<ChatResponse> {
    const payload: ChatRequest = { model, messages, stream: false };
    const res = await axios.post<ChatResponse>(
      `${this.baseUrl}/api/chat`,
      payload,
      { timeout: this.timeout }
    );
    return res.data;
  }
}
