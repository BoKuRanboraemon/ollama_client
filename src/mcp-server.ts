/**
 * mcp-server.ts
 *
 * Antigravity などの MCP クライアントに対して、ハイブリッドパイプラインのツール群を公開する。
 *
 * 【設計方針】
 *   - 起動時に ConfigManager で動的設定を解決する（.llm-router.config.json 優先）
 *   - APIキーが存在しない環境でも、ローカルOllamaのみで完全動作する
 *   - stdout は MCP プロトコル専用。全ログは stderr に出力する。
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolRequest,
} from "@modelcontextprotocol/sdk/types.js";

// 【重要】自作ファイルには必ず .js を付ける（NodeNextの仕様）
import { OllamaClient } from "./client.js";
import { ExternalModelClient } from "./external-client.js";
import { HybridPipeline } from "./pipeline.js";
import { ConfigManager } from "./config-manager.js";

// ── 初期化 ────────────────────────────────────────────────────────────────

const ollamaClient = new OllamaClient();
const configManager = new ConfigManager(ollamaClient);

// 動的設定を解決（.llm-router.config.json が存在すれば読み込み、なければ自動生成）
const config = await configManager.load();

// 解決した設定を環境変数として反映（pipeline.ts / external-client.ts から参照される）
process.env.MODEL_BRAIN = process.env.MODEL_BRAIN ?? config.modelBrain;
process.env.MODEL_CODE  = process.env.MODEL_CODE  ?? config.modelCode;
process.env.MODEL_CHAT  = process.env.MODEL_CHAT  ?? config.modelChat;

console.error(
  `[MCP] 設定解決完了 — Brain: ${process.env.MODEL_BRAIN}, Code: ${process.env.MODEL_CODE}`
);

// ExternalModelClient はローカルフォールバックを有効にして初期化
// APIキーが存在しない場合、自動的に MODEL_BRAIN を使って推論する
const externalClient = new ExternalModelClient({}, ollamaClient);

const pipeline = new HybridPipeline(externalClient, ollamaClient, {
  localModel: process.env.MODEL_CODE,
});

// ── MCP サーバー定義 ──────────────────────────────────────────────────────

const server = new Server(
  { name: "hybrid-llm-router", version: "2.0.0" },
  { capabilities: { tools: {} } }
);

// 1. Antigravity に利用可能なツールを登録
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "run_pipeline",
      description:
        "設計→実行→レビューの自律ループを持つハイブリッドパイプラインを実行します。" +
        " APIキーが不要なローカル完結モードに対応しています。",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "実行したいタスクの内容" },
          maxRetries: {
            type: "number",
            description: "最大リトライ回数 (デフォルト: 3)",
          },
          localModel: {
            type: "string",
            description: "実行に使用するローカルモデルを上書き指定する（省略時は自動選定）",
          },
        },
        required: ["task"],
      },
    },
    {
      name: "list_models",
      description:
        "Ollama で利用可能なローカルモデルの一覧と、現在の動的設定（Brain/Code モデル）を取得します。",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "chat_ollama",
      description: "指定したローカルモデルを使用して直接チャットを実行します。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: "使用するモデル名" },
          messages: {
            type: "array",
            items: {
              type: "object",
              properties: {
                role: {
                  type: "string",
                  enum: ["system", "user", "assistant"],
                },
                content: { type: "string" },
              },
              required: ["role", "content"],
            },
          },
        },
        required: ["model", "messages"],
      },
    },
    {
      name: "get_config",
      description:
        "現在の動的設定（モデル割り当て・RAM検出結果）を返します。設定の確認やデバッグに使用します。",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

// 2. ツール実行時のハンドラ
server.setRequestHandler(
  CallToolRequestSchema,
  async (request: CallToolRequest) => {
    // ── run_pipeline ────────────────────────────────────────────────────────
    if (request.params.name === "run_pipeline") {
      const args = request.params.arguments as {
        task: string;
        maxRetries?: number;
        localModel?: string;
      };

      try {
        const result = await pipeline.run(args.task, {
          maxRetries: args.maxRetries,
          localModel: args.localModel,
        });

        return {
          content: [
            {
              type: "text",
              text: [
                "## パイプライン実行結果",
                "",
                result.finalResult,
                "",
                "---",
                `**スコア**: ${result.finalReview?.score ?? "N/A"}`,
                `**試行回数**: ${result.iterations}`,
                `**合計時間**: ${(result.totalDurationMs / 1000).toFixed(1)}s`,
                `**使用モデル (Brain)**: ${process.env.MODEL_BRAIN}`,
                `**使用モデル (Code)**: ${process.env.MODEL_CODE}`,
              ].join("\n"),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: ${err.message}` }],
        };
      }
    }

    // ── list_models ─────────────────────────────────────────────────────────
    if (request.params.name === "list_models") {
      try {
        const models = await ollamaClient.listModels();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  availableModels: models,
                  currentConfig: {
                    modelBrain: process.env.MODEL_BRAIN,
                    modelCode: process.env.MODEL_CODE,
                    modelChat: process.env.MODEL_CHAT,
                    autoGenerated: config.autoGenerated,
                    detectedRamGb: config.detectedRamGb,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: ${err.message}` }],
        };
      }
    }

    // ── chat_ollama ─────────────────────────────────────────────────────────
    if (request.params.name === "chat_ollama") {
      const args = request.params.arguments as {
        model: string;
        messages: any[];
      };
      try {
        const response = await ollamaClient.chat(args.messages, args.model);
        return {
          content: [{ type: "text", text: response.message.content }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: ${err.message}` }],
        };
      }
    }

    // ── get_config ──────────────────────────────────────────────────────────
    if (request.params.name === "get_config") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ...config,
                // 環境変数による上書きも反映して返す
                effectiveModelBrain: process.env.MODEL_BRAIN,
                effectiveModelCode: process.env.MODEL_CODE,
                effectiveModelChat: process.env.MODEL_CHAT,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    throw new Error(`ツールが見つかりません: ${request.params.name}`);
  }
);

// ── 標準入出力(Stdio)で Antigravity と通信開始 ────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
