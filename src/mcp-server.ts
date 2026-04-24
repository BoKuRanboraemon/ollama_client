import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolRequest, // 型としてインポート
} from "@modelcontextprotocol/sdk/types.js";

// 【重要】自作ファイルには必ず .js を付ける（NodeNextの仕様）
import { OllamaClient } from "./client.js";
import { ExternalModelClient } from "./external-client.js";
import { HybridPipeline } from "./pipeline.js";

// クライアント群を初期化
const ollamaClient = new OllamaClient();

// ExternalModelClient と HybridPipeline は ANTHROPIC_API_KEY がある場合のみ初期化
let externalClient: ExternalModelClient | null = null;
let pipeline: HybridPipeline | null = null;

try {
  externalClient = new ExternalModelClient();
  pipeline = new HybridPipeline(externalClient, ollamaClient);
} catch (err) {
  // 起動時のクラッシュを防ぐため、エラーをstderrに流すに留める
  console.error("Warning: Hybrid Pipeline disabled (ANTHROPIC_API_KEY missing)");
}

const server = new Server(
  { name: "hybrid-llm-router", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// 1. Antigravityに利用可能なツールを登録
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "run_pipeline",
      description: "Claudeによる設計とレビュー、ローカルLLMによる実行を組み合わせた高精度パイプラインを実行します。",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "実行したいタスクの内容" },
          maxRetries: { type: "number", description: "最大リトライ回数 (デフォルト3)" }
        },
        required: ["task"]
      }
    },
    {
      name: "list_models",
      description: "Ollamaで利用可能なローカルモデルの一覧を取得します。",
      inputSchema: { type: "object", properties: {} }
    },
    {
      name: "chat_ollama",
      description: "指定したローカルモデルを使用してチャットを実行します。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: "使用するモデル名" },
          messages: {
            type: "array",
            items: {
              type: "object",
              properties: {
                role: { type: "string", enum: ["system", "user", "assistant"] },
                content: { type: "string" }
              },
              required: ["role", "content"]
            }
          }
        },
        required: ["model", "messages"]
      }
    }
  ]
}));

// 2. ツール実行時のハンドラ
server.setRequestHandler(CallToolRequestSchema, async (request: CallToolRequest) => {
  if (request.params.name === "run_pipeline") {
    const args = request.params.arguments as { task: string; maxRetries?: number };
    
    if (!pipeline) {
      return {
        isError: true,
        content: [{ type: "text", text: "Error: Hybrid Pipeline is not available. Please set ANTHROPIC_API_KEY." }]
      };
    }

    try {
      const result = await pipeline.run(args.task, { maxRetries: args.maxRetries });
      return {
        content: [{ 
          type: "text", 
          text: `## Pipeline Result\n\n${result.finalResult}\n\n---\nScore: ${result.finalReview?.score}` 
        }]
      };
    } catch (err: any) {
      return { isError: true, content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }

  if (request.params.name === "list_models") {
    try {
      const models = await ollamaClient.listModels();
      return {
        content: [{ type: "text", text: JSON.stringify(models, null, 2) }]
      };
    } catch (err: any) {
      return { isError: true, content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }

  if (request.params.name === "chat_ollama") {
    const args = request.params.arguments as { model: string; messages: any[] };
    try {
      const response = await ollamaClient.chat(args.messages, args.model);
      return {
        content: [{ type: "text", text: response.message.content }]
      };
    } catch (err: any) {
      return { isError: true, content: [{ type: "text", text: `Error: ${err.message}` }] };
    }
  }
  throw new Error("Tool not found");
});

// 標準入出力(Stdio)でAntigravityと通信開始
const transport = new StdioServerTransport();
await server.connect(transport);
