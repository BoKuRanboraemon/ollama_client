import Anthropic from "@anthropic-ai/sdk";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_MODEL = "claude-3-7-sonnet-20250219";
const MAX_TOKENS = 4096;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProviderType = "anthropic" | "gemini" | "openai" | "local";

export interface ExternalModelConfig {
  /** Provider to use. Defaults to "anthropic" or auto-detected by keys. */
  provider?: ProviderType;
  /** API key. */
  apiKey?: string;
  /** Model ID override. */
  model?: string;
  /** Max output tokens. */
  maxTokens?: number;
}

export interface ExternalModelResponse {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

// ---------------------------------------------------------------------------
// ExternalModelClient — Claude (Anthropic) wrapper
// ---------------------------------------------------------------------------

export class ExternalModelClient {
  private config: ExternalModelConfig;
  private ollama?: OllamaClient; // For local fallback

  constructor(config: ExternalModelConfig = {}, ollama?: OllamaClient) {
    this.config = config;
    this.ollama = ollama;
    
    // 優先順位: 明示的な指定 > 環境変数
    if (!this.config.provider) {
      if (process.env.ANTHROPIC_API_KEY) this.config.provider = "anthropic";
      else if (process.env.GEMINI_API_KEY) this.config.provider = "gemini";
      else if (process.env.OPENAI_API_KEY) this.config.provider = "openai";
      else this.config.provider = "local";
    }
  }

  async ask(systemPrompt: string, userMessage: string): Promise<ExternalModelResponse> {
    const provider = this.config.provider;
    
    if (provider === "anthropic") {
      // (既存の Anthropic ロジックをここに移動... 簡略化して記述)
      return this.askAnthropic(systemPrompt, userMessage);
    } else if (provider === "local" && this.ollama) {
      // キーがない場合の「救世主」: ローカルの最強モデルを脳として使う
      const model = this.config.model ?? process.env.MODEL_BRAIN ?? "qwen3.5:35b-a3b";
      const res = await this.ollama.chat([
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage }
      ], model);
      return {
        content: res.message.content,
        model: res.model,
        inputTokens: 0,
        outputTokens: 0
      };
    }
    
    throw new Error(`Provider ${provider} is not configured or missing API key.`);
  }

  private async askAnthropic(systemPrompt: string, userMessage: string): Promise<ExternalModelResponse> {
    const apiKey = this.config.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing");
    
    const anthropic = new Anthropic({ apiKey });
    const response = await anthropic.messages.create({
      model: this.config.model ?? "claude-3-7-sonnet-20250219",
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    });
    return {
      content: response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map(b => b.text).join("\n"),
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }
}
