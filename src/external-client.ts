/**
 * external-client.ts
 *
 * 外部LLM（Anthropic / Gemini / OpenAI）との通信ラッパー。
 * ただし、APIキーが存在しない場合は自動的にローカルOllamaを「脳」として使用する。
 *
 * 【重要設計方針】
 *   - @anthropic-ai/sdk はオプション依存。インストールされていなくても動作する。
 *   - デフォルト provider は "local"（ローカル完結優先）。
 *   - 環境変数でAPIキーが検出された場合にのみ、外部APIを使用する。
 */

import type { OllamaClient } from "./client.js";

// ---------------------------------------------------------------------------
// 型定義
// ---------------------------------------------------------------------------

export type ProviderType = "anthropic" | "gemini" | "openai" | "local";

export interface ExternalModelConfig {
  /** 使用するプロバイダー。未指定の場合、APIキーの有無で自動検出。デフォルト: "local" */
  provider?: ProviderType;
  /** APIキー（省略時は環境変数から取得） */
  apiKey?: string;
  /** モデルIDの上書き */
  model?: string;
  /** 最大出力トークン数 */
  maxTokens?: number;
}

export interface ExternalModelResponse {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

// ---------------------------------------------------------------------------
// ExternalModelClient — ローカル優先・外部APIフォールバック対応
// ---------------------------------------------------------------------------

export class ExternalModelClient {
  private config: ExternalModelConfig;
  private ollamaClient?: OllamaClient;

  constructor(config: ExternalModelConfig = {}, ollamaClient?: OllamaClient) {
    this.config = config;
    this.ollamaClient = ollamaClient;

    // ── プロバイダーの自動検出ロジック（ローカル優先に反転）──────────────────
    // 優先順位: 1) 明示的な指定 > 2) APIキーの有無 > 3) デフォルト "local"
    if (!this.config.provider) {
      if (process.env.ANTHROPIC_API_KEY) {
        this.config.provider = "anthropic";
      } else if (process.env.GEMINI_API_KEY) {
        this.config.provider = "gemini";
      } else if (process.env.OPENAI_API_KEY) {
        this.config.provider = "openai";
      } else {
        // APIキーが一切ない場合はローカル完結モードに自動設定
        this.config.provider = "local";
        console.error(
          "[ExternalClient] APIキーが検出されませんでした。ローカルOllamaを「脳」として使用します。"
        );
      }
    }
  }

  /**
   * systemPrompt と userMessage を受け取り、設定済みのプロバイダーに問い合わせる。
   */
  async ask(
    systemPrompt: string,
    userMessage: string
  ): Promise<ExternalModelResponse> {
    const provider = this.config.provider;

    switch (provider) {
      case "local":
        return this.askLocal(systemPrompt, userMessage);
      case "anthropic":
        return this.askAnthropic(systemPrompt, userMessage);
      case "gemini":
        return this.askGemini(systemPrompt, userMessage);
      case "openai":
        return this.askOpenAI(systemPrompt, userMessage);
      default:
        // 未知のプロバイダーはローカルにフォールバック
        console.error(
          `[ExternalClient] 未知のプロバイダー "${provider}"。ローカルにフォールバックします。`
        );
        return this.askLocal(systemPrompt, userMessage);
    }
  }

  // ── ローカル Ollama（APIキー不要の「救世主」）─────────────────────────────

  private async askLocal(
    systemPrompt: string,
    userMessage: string
  ): Promise<ExternalModelResponse> {
    if (!this.ollamaClient) {
      throw new Error(
        "ローカルモードですが OllamaClient が注入されていません。" +
          " ExternalModelClient のコンストラクタに OllamaClient を渡してください。"
      );
    }

    // MODEL_BRAIN 環境変数 → 設定値 → デフォルト の順で解決
    const model =
      process.env.MODEL_BRAIN ??
      this.config.model ??
      "qwen3.5:35b-a3b";

    console.error(
      `[ExternalClient] ローカル推論 (Brain): model=${model}`
    );

    const res = await this.ollamaClient.chat(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      model
    );

    return {
      content: res.message.content,
      model: res.model,
      inputTokens: 0,
      outputTokens: res.eval_count ?? 0,
    };
  }

  // ── Anthropic (Claude) ────────────────────────────────────────────────────
  // SDK を動的 import することで、未インストール時もクラス定義自体は失敗しない。

  private async askAnthropic(
    systemPrompt: string,
    userMessage: string
  ): Promise<ExternalModelResponse> {
    const apiKey = this.config.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      console.error(
        "[ExternalClient] ANTHROPIC_API_KEY が見つかりません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    let Anthropic: any;
    try {
      // SDK がインストールされていない場合はローカルへフォールバック
      const mod = await import("@anthropic-ai/sdk");
      Anthropic = mod.default;
    } catch {
      console.error(
        "[ExternalClient] @anthropic-ai/sdk がインストールされていません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    const client = new Anthropic({ apiKey });
    const model = this.config.model ?? "claude-3-7-sonnet-20250219";

    console.error(`[ExternalClient] Anthropic API 呼び出し: model=${model}`);

    const response = await client.messages.create({
      model,
      max_tokens: this.config.maxTokens ?? 4096,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    });

    const content: string = response.content
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("\n");

    return {
      content,
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }

  // ── Gemini ────────────────────────────────────────────────────────────────

  private async askGemini(
    systemPrompt: string,
    userMessage: string
  ): Promise<ExternalModelResponse> {
    const apiKey = this.config.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error(
        "[ExternalClient] GEMINI_API_KEY が見つかりません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    let GoogleGenAI: any;
    try {
      // @ts-ignore — オプション依存。未インストールの場合はローカルへフォールバック
      const mod = await import("@google/generative-ai");
      GoogleGenAI = mod.GoogleGenerativeAI;
    } catch {
      console.error(
        "[ExternalClient] @google/generative-ai がインストールされていません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    const genAI = new GoogleGenAI(apiKey);
    const modelName = this.config.model ?? "gemini-1.5-pro";

    console.error(`[ExternalClient] Gemini API 呼び出し: model=${modelName}`);

    const model = genAI.getGenerativeModel({ model: modelName });
    const result = await model.generateContent(
      `${systemPrompt}\n\n---\n\n${userMessage}`
    );
    const text: string = result.response.text();

    return {
      content: text,
      model: modelName,
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  // ── OpenAI ────────────────────────────────────────────────────────────────

  private async askOpenAI(
    systemPrompt: string,
    userMessage: string
  ): Promise<ExternalModelResponse> {
    const apiKey = this.config.apiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      console.error(
        "[ExternalClient] OPENAI_API_KEY が見つかりません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    let OpenAI: any;
    try {
      // @ts-ignore — オプション依存。未インストールの場合はローカルへフォールバック
      const mod = await import("openai");
      OpenAI = mod.default;
    } catch {
      console.error(
        "[ExternalClient] openai パッケージがインストールされていません。ローカルにフォールバックします。"
      );
      return this.askLocal(systemPrompt, userMessage);
    }

    const client = new OpenAI({ apiKey });
    const model = this.config.model ?? "gpt-4o";

    console.error(`[ExternalClient] OpenAI API 呼び出し: model=${model}`);

    const response = await client.chat.completions.create({
      model,
      max_tokens: this.config.maxTokens ?? 4096,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
    });

    const content = response.choices[0]?.message?.content ?? "";

    return {
      content,
      model: response.model,
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
    };
  }
}
