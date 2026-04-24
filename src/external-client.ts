import Anthropic from "@anthropic-ai/sdk";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_MODEL = "claude-3-7-sonnet-20250219";
const MAX_TOKENS = 4096;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExternalModelConfig {
  /** Anthropic API key. Falls back to ANTHROPIC_API_KEY env var. */
  apiKey?: string;
  /** Model ID override (e.g. "claude-sonnet-4-20250514"). */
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
  private client: Anthropic;
  private model: string;
  private maxTokens: number;

  constructor(config: ExternalModelConfig = {}) {
    const apiKey = config.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY is required. Set it as an environment variable or pass it in config."
      );
    }

    this.client = new Anthropic({ apiKey });
    this.model = config.model ?? process.env.EXTERNAL_MODEL ?? DEFAULT_MODEL;
    this.maxTokens = config.maxTokens ?? MAX_TOKENS;
  }

  /**
   * Send a message to Claude with an optional system prompt.
   * Returns the text content of the response.
   */
  async ask(
    systemPrompt: string,
    userMessage: string,
    options?: { model?: string; maxTokens?: number }
  ): Promise<ExternalModelResponse> {
    const model = options?.model ?? this.model;
    const maxTokens = options?.maxTokens ?? this.maxTokens;

    const response = await this.client.messages.create({
      model,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    });

    // Extract text from content blocks
    const content = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    return {
      content,
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }
}
