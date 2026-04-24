import http from "node:http";
import { OllamaClient, OLLAMA_BASE_URL } from "./client.js";
import { ExternalModelClient } from "./external-client.js";
import { HybridPipeline, PipelineResult } from "./pipeline.js";
import { AxiosError } from "axios";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = parseInt(process.env.ROUTER_PORT ?? "3000", 10);

/** Model routing table — edit these to match your local models. */
const MODEL_CODE = process.env.MODEL_CODE ?? "qwen3-coder:30b";
const MODEL_CHAT = process.env.MODEL_CHAT ?? "gemma4:26b";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type TaskType = "code" | "chat" | "auto";

interface AskRequest {
  taskType?: TaskType;
  prompt: string;
}

interface AskResponse {
  model: string;
  taskType: TaskType;
  response: string;
  durationMs: number;
}

interface ErrorResponse {
  error: string;
}

// ---------------------------------------------------------------------------
// Routing logic
// ---------------------------------------------------------------------------

/**
 * Heuristic: if the prompt contains code-like patterns, classify as "code".
 * Otherwise fall back to "chat".
 */
function classifyPrompt(prompt: string): "code" | "chat" {
  const codeSignals = [
    /```/,                          // fenced code block
    /\b(function|const|let|var|class|import|export|def|return|if|else|for|while)\b/,
    /[{}\[\]();]=>/,                // braces, brackets, arrow functions
    /\b(fix|refactor|debug|implement|write code|unit test|compile|build)\b/i,
    /\.(ts|js|py|go|rs|java|cpp|c|rb|sh)\b/,  // file extensions
    /\/\//,                         // line comment
    /^\s*(#|\/\/|\/\*)/m,           // comment at start of line
  ];

  const matchCount = codeSignals.filter((re) => re.test(prompt)).length;
  return matchCount >= 2 ? "code" : "chat";
}

function selectModel(taskType: TaskType, prompt: string): { model: string; resolvedTask: "code" | "chat" } {
  if (taskType === "code") return { model: MODEL_CODE, resolvedTask: "code" };
  if (taskType === "chat") return { model: MODEL_CHAT, resolvedTask: "chat" };

  // auto
  const resolved = classifyPrompt(prompt);
  return {
    model: resolved === "code" ? MODEL_CODE : MODEL_CHAT,
    resolvedTask: resolved,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(level: string, msg: string, meta?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const metaStr = meta ? "  " + JSON.stringify(meta) : "";
  console.error(`[${ts}] ${level.toUpperCase().padEnd(5)} ${msg}${metaStr}`);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

async function startServer(): Promise<void> {
  const client = new OllamaClient();

  // Pre-flight: verify Ollama is reachable
  log("info", "Checking Ollama server …");
  const healthy = await client.isHealthy();
  if (!healthy) {
    log("error", `Cannot reach Ollama at ${OLLAMA_BASE_URL}`);
    process.exit(1);
  }
  log("info", `Ollama is running at ${OLLAMA_BASE_URL}`);

  // Log available models
  const models = await client.listModels();
  log("info", `${models.length} model(s) available`, {
    models: models.map((m: any) => m.name),
  });
  log("info", `Routing: code → ${MODEL_CODE}, chat → ${MODEL_CHAT}`);

  // Initialize hybrid pipeline (if ANTHROPIC_API_KEY is set)
  let pipeline: HybridPipeline | null = null;
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const externalClient = new ExternalModelClient();
      pipeline = new HybridPipeline(externalClient, client);
      log("info", "🔗 Hybrid Pipeline enabled (Claude ↔ Local LLM)");
    } catch (err) {
      log("warn", `Hybrid Pipeline disabled: ${(err as Error).message}`);
    }
  } else {
    log("info", "ℹ️  Hybrid Pipeline disabled (set ANTHROPIC_API_KEY to enable)");
  }

  // Create HTTP server
  const server = http.createServer(async (req, res) => {
    // ── CORS preflight ───────────────────────────────────────────────────
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // ── Health endpoint ──────────────────────────────────────────────────
    if (req.method === "GET" && req.url === "/health") {
      json(res, 200, { status: "ok", ollama: OLLAMA_BASE_URL });
      return;
    }

    // ── POST /api/ask ────────────────────────────────────────────────────
    if (req.method === "POST" && req.url === "/api/ask") {
      const start = Date.now();
      let body: AskRequest;

      try {
        const raw = await readBody(req);
        body = JSON.parse(raw) as AskRequest;
      } catch {
        json(res, 400, { error: "Invalid JSON body" } as ErrorResponse);
        return;
      }

      // Validate
      if (!body.prompt || typeof body.prompt !== "string") {
        json(res, 400, { error: '"prompt" is required and must be a string' } as ErrorResponse);
        return;
      }

      const taskType: TaskType = body.taskType ?? "auto";
      if (!["code", "chat", "auto"].includes(taskType)) {
        json(res, 400, { error: `Invalid taskType "${taskType}". Must be "code", "chat", or "auto".` } as ErrorResponse);
        return;
      }

      const { model, resolvedTask } = selectModel(taskType, body.prompt);
      log("info", `→ ${req.method} ${req.url}`, { taskType, resolvedTask, model, promptLen: body.prompt.length });

      try {
        const result = await client.generate(body.prompt, model);
        const durationMs = Date.now() - start;

        log("info", `← 200 OK`, { model, durationMs, evalTokens: result.eval_count });

        const response: AskResponse = {
          model,
          taskType: resolvedTask,
          response: result.response,
          durationMs,
        };
        json(res, 200, response);
      } catch (err) {
        const axErr = err as AxiosError;
        const detail = axErr.response?.data ?? axErr.message;
        log("error", `Ollama request failed`, { model, error: detail });
        json(res, 502, { error: "Ollama request failed", detail } as ErrorResponse & { detail: unknown });
      }
      return;
    }

    // ── POST /api/pipeline ────────────────────────────────────────────────
    if (req.method === "POST" && req.url === "/api/pipeline") {
      if (!pipeline) {
        json(res, 503, {
          error: "Hybrid Pipeline is not available. Set ANTHROPIC_API_KEY environment variable.",
        } as ErrorResponse);
        return;
      }

      const start = Date.now();
      let body: { task?: string; localModel?: string; maxRetries?: number };

      try {
        const raw = await readBody(req);
        body = JSON.parse(raw);
      } catch {
        json(res, 400, { error: "Invalid JSON body" } as ErrorResponse);
        return;
      }

      if (!body.task || typeof body.task !== "string") {
        json(res, 400, { error: '"task" is required and must be a string' } as ErrorResponse);
        return;
      }

      log("info", `→ POST /api/pipeline`, {
        taskLen: body.task.length,
        localModel: body.localModel,
        maxRetries: body.maxRetries,
      });

      try {
        const result: PipelineResult = await pipeline.run(body.task, {
          localModel: body.localModel,
          maxRetries: body.maxRetries,
        });

        log("info", `← 200 OK (pipeline)`, {
          iterations: result.iterations,
          totalDurationMs: result.totalDurationMs,
          finalScore: result.finalReview?.score,
        });

        json(res, 200, result);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log("error", `Pipeline failed`, { error: detail });
        json(res, 502, { error: "Pipeline execution failed", detail });
      }
      return;
    }

    // ── 404 ──────────────────────────────────────────────────────────────
    json(res, 404, { error: `Not found: ${req.method} ${req.url}` } as ErrorResponse);
  });

  server.listen(PORT, () => {
    log("info", `🚀 LLM Router listening on http://localhost:${PORT}`);
    log("info", `   POST /api/ask      — route a prompt to the best model`);
    log("info", `   POST /api/pipeline — hybrid pipeline (Claude ↔ Local LLM)`);
    log("info", `   GET  /health       — health check`);
  });
}

startServer();
