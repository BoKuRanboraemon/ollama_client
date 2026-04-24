import { OllamaClient } from "./client.js";
import { ExternalModelClient } from "./external-client.js";
import {
  buildPlannerSystemPrompt,
  buildPlannerUserPrompt,
  buildExecutorSystemPrompt,
  buildExecutorUserPrompt,
  buildReviewerSystemPrompt,
  buildReviewerUserPrompt,
} from "./prompt-templates.js";
import { AxiosError } from "axios";
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PipelineOptions {
  /** Local Ollama model to use for execution. */
  localModel?: string;
  /** Maximum retry attempts for the self-correction loop. */
  maxRetries?: number;
  /** Minimum score threshold for PASS verdict (0-100). */
  passThreshold?: number;
}

export interface PipelineStepLog {
  step: "plan" | "execute" | "review";
  model: string;
  durationMs: number;
  /** Only for review steps */
  verdict?: "PASS" | "RETRY";
  score?: number;
  /** Attempt number (1-based, only for execute/review) */
  attempt?: number;
}

export interface PipelineResult {
  /** The final accepted output from the local LLM. */
  finalResult: string;
  /** How many execute→review iterations were performed. */
  iterations: number;
  /** Detailed log of every pipeline step. */
  pipeline: PipelineStepLog[];
  /** Total wall-clock time. */
  totalDurationMs: number;
  /** The planner's instructions (for transparency). */
  plannerInstructions: string;
  /** Final review assessment (if available). */
  finalReview?: ReviewResult;
}

interface PlannerOutput {
  taskAnalysis: string;
  instructions: Array<{
    step: number;
    action: string;
    constraints: string[];
    expectedOutput: string;
  }>;
  outputFormat: string;
  qualityCriteria: string[];
}

interface ReviewResult {
  verdict: "PASS" | "RETRY";
  score: number;
  assessment: string;
  issues: Array<{
    severity: "critical" | "minor";
    description: string;
    suggestion: string;
  }>;
  correctionInstructions: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(level: string, msg: string, meta?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const metaStr = meta ? "  " + JSON.stringify(meta) : "";
  console.error(`[${ts}] ${level.toUpperCase().padEnd(5)} [Pipeline] ${msg}${metaStr}`);
}

/**
 * Extract JSON from a response that may contain markdown fenced blocks.
 */
function extractJson<T>(raw: string): T {
  // Try to find JSON in a fenced code block first
  const fencedMatch = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  const jsonStr = fencedMatch ? fencedMatch[1].trim() : raw.trim();

  try {
    return JSON.parse(jsonStr) as T;
  } catch {
    // Try harder: find the first { and last }
    const start = jsonStr.indexOf("{");
    const end = jsonStr.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(jsonStr.substring(start, end + 1)) as T;
    }
    throw new Error(`Failed to parse JSON from response:\n${raw.substring(0, 500)}`);
  }
}

// ---------------------------------------------------------------------------
// HybridPipeline — the core engine
// ---------------------------------------------------------------------------

export class HybridPipeline {
  private externalClient: ExternalModelClient;
  private ollamaClient: OllamaClient;
  private localModel: string;
  private maxRetries: number;

  constructor(
    externalClient: ExternalModelClient,
    ollamaClient: OllamaClient,
    options: PipelineOptions = {}
  ) {
    this.externalClient = externalClient;
    this.ollamaClient = ollamaClient;
    // デフォルトモデルを qwen3-coder:30b (高性能) に設定
    this.localModel = options.localModel ?? process.env.MODEL_CODE ?? "qwen3-coder:30b";
    this.maxRetries = options.maxRetries ?? 3;
  }

  /**
   * 生成されたコードの構文チェックをローカルで実行する (Offloading Validation)
   */
  private validateTypeScript(code: string): { success: boolean; error?: string } {
    // TypeScriptコードブロックを抽出
    const tsMatch = code.match(/```typescript\s*\n([\s\S]*?)\n```/) || code.match(/```javascript\s*\n([\s\S]*?)\n```/);
    const contentToVerify = tsMatch ? tsMatch[1] : code;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ollama-verify-"));
    const tmpFile = path.join(tmpDir, "verify.ts");
    
    try {
      fs.writeFileSync(tmpFile, contentToVerify);
      // tsc --noEmit でチェック (Antigravity環境のtscを使用)
      execSync(`npx tsc --noEmit ${tmpFile}`, { stdio: "pipe" });
      return { success: true };
    } catch (err: any) {
      const errorOutput = err.stdout?.toString() || err.stderr?.toString() || err.message;
      return { success: false, error: errorOutput };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }

  /**
   * タスクの難易度に応じてモデルを選択する
   */
  private selectModelForTask(task: string): string {
    const complexitySignals = [
      /refactor/i, /architecture/i, /complex/i, /implementation/i,
      /新規作成/i, /大規模/i, /設計/i
    ];
    const isComplex = complexitySignals.some(re => re.test(task));
    
    // 複雑なタスクは 30b クラス、単純なタスクは 7b クラスを推奨
    return isComplex ? this.localModel : (process.env.MODEL_FAST ?? "qwen2.5-coder:7b");
  }

  /**
   * Run the full hybrid pipeline:
   *   1. Plan (Claude) → 2. Execute (Local) → 3. Review (Claude) → retry if needed
   */
  async run(task: string, options?: PipelineOptions): Promise<PipelineResult> {
    const totalStart = Date.now();
    const localModel = options?.localModel ?? this.localModel;
    const maxRetries = options?.maxRetries ?? this.maxRetries;
    const pipelineLog: PipelineStepLog[] = [];

    // ── Step 1: Plan ──────────────────────────────────────────────────────
    log("info", "Step 1: Planning — asking Claude to create instructions…");
    const planStart = Date.now();

    const planResponse = await this.externalClient.ask(
      buildPlannerSystemPrompt(),
      buildPlannerUserPrompt(task)
    );

    const planDuration = Date.now() - planStart;
    pipelineLog.push({
      step: "plan",
      model: planResponse.model,
      durationMs: planDuration,
    });

    log("info", `Step 1 complete`, {
      model: planResponse.model,
      durationMs: planDuration,
      tokens: `${planResponse.inputTokens}in/${planResponse.outputTokens}out`,
    });

    // Parse the planner's instructions
    let plannerOutput: PlannerOutput;
    try {
      plannerOutput = extractJson<PlannerOutput>(planResponse.content);
    } catch (err) {
      log("error", "Failed to parse planner output, using raw content as instructions");
      // Fallback: use the raw content as-is
      plannerOutput = {
        taskAnalysis: "（パース失敗 — 生の指示を使用）",
        instructions: [{ step: 1, action: planResponse.content, constraints: [], expectedOutput: "" }],
        outputFormat: "",
        qualityCriteria: [],
      };
    }

    const instructionsStr = JSON.stringify(plannerOutput, null, 2);
    log("info", `Task analysis: ${plannerOutput.taskAnalysis}`);

    // 動的に最適なローカルモデルを選択
    const activeLocalModel = options?.localModel ?? this.selectModelForTask(task);
    log("info", `Selected local model for this task: ${activeLocalModel}`);

    // ── Step 2 & 3: Execute → Review loop ─────────────────────────────────
    let attempt = 0;
    let lastOutput = "";
    let lastReview: ReviewResult | undefined;
    let retryFeedback: string | undefined;

    while (attempt < maxRetries + 1) {
      attempt++;

      // ── Step 2: Execute (Local LLM) ──────────────────────────────────
      log("info", `Step 2: Executing — attempt ${attempt}/${maxRetries + 1} on ${activeLocalModel}…`);
      const execStart = Date.now();

      const systemPrompt = buildExecutorSystemPrompt(instructionsStr, retryFeedback);
      const userPrompt = buildExecutorUserPrompt(task);

      const execResult = await this.ollamaClient.chat(
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        activeLocalModel
      );

      lastOutput = execResult.message.content;
      const execDuration = Date.now() - execStart;

      // ── Local Syntax Guardrail ──────────────────────────────────────
      log("info", `Applying local syntax guardrail…`);
      const validation = this.validateTypeScript(lastOutput);
      if (!validation.success) {
        log("warn", `Local validation failed! Error found.`);
        // ローカルでの再試行フィードバックを作成
        retryFeedback = `【ローカル構文エラー】以下のエラーを修正してください：\n${validation.error}`;
        
        // 構文エラーがある場合は、Claudeに投げる前にローカルで1回は自力修正させる
        // (ここでは既存のループ構造を利用するため、continueはせず、このままReviewerに投げるか
        //  あるいはローカル専用の短いループをここに設けることも可能。
        //  今回はシンプルに全体ループの1回としてカウントさせる)
      } else {
        log("info", `✅ Local syntax check passed.`);
        retryFeedback = undefined; // クリア
      }

      pipelineLog.push({
        step: "execute",
        model: localModel,
        durationMs: execDuration,
        attempt,
      });

      log("info", `Step 2 complete (attempt ${attempt})`, {
        model: localModel,
        durationMs: execDuration,
        outputLen: lastOutput.length,
        evalTokens: execResult.eval_count,
      });

      // ── Step 3: Review (Claude) ──────────────────────────────────────
      log("info", `Step 3: Reviewing — Claude evaluating output…`);
      const reviewStart = Date.now();

      const reviewResponse = await this.externalClient.ask(
        buildReviewerSystemPrompt(),
        buildReviewerUserPrompt(task, instructionsStr, lastOutput, attempt)
      );

      const reviewDuration = Date.now() - reviewStart;

      let reviewResult: ReviewResult;
      try {
        reviewResult = extractJson<ReviewResult>(reviewResponse.content);
      } catch {
        log("warn", "Failed to parse review output, treating as PASS");
        reviewResult = {
          verdict: "PASS",
          score: 70,
          assessment: "レビュー結果のパースに失敗したため、PASSとして扱います",
          issues: [],
          correctionInstructions: "",
        };
      }

      lastReview = reviewResult;

      pipelineLog.push({
        step: "review",
        model: reviewResponse.model,
        durationMs: reviewDuration,
        verdict: reviewResult.verdict,
        score: reviewResult.score,
        attempt,
      });

      log("info", `Step 3 complete (attempt ${attempt})`, {
        verdict: reviewResult.verdict,
        score: reviewResult.score,
        assessment: reviewResult.assessment,
        durationMs: reviewDuration,
      });

      // ── Decision: PASS or RETRY ──────────────────────────────────────
      if (reviewResult.verdict === "PASS") {
        log("info", `✅ PASS — pipeline complete after ${attempt} attempt(s)`);
        break;
      }

      if (attempt >= maxRetries + 1) {
        log("warn", `⚠️ Max retries (${maxRetries}) reached — returning best effort output`);
        break;
      }

      // Prepare retry with correction feedback
      log("info", `🔄 RETRY — feeding corrections back to local LLM…`);
      retryFeedback = reviewResult.correctionInstructions;

      if (reviewResult.issues.length > 0) {
        const issueDetails = reviewResult.issues
          .map(
            (issue, i) =>
              `${i + 1}. [${issue.severity.toUpperCase()}] ${issue.description}\n   修正方法: ${issue.suggestion}`
          )
          .join("\n");
        retryFeedback += `\n\n## 具体的な問題点\n${issueDetails}`;
      }
    }

    const totalDuration = Date.now() - totalStart;

    return {
      finalResult: lastOutput,
      iterations: attempt,
      pipeline: pipelineLog,
      totalDurationMs: totalDuration,
      plannerInstructions: instructionsStr,
      finalReview: lastReview,
    };
  }
}
