# AI Orchestration & Strategy Guide (AI.md)

このドキュメントは、Antigravity などの AI エージェントが本システムを「思考の道具」として最大限に活用するための技術リファレンスです。

## 🧠 Orchestration Strategy

### 1. Hybrid Design Philosophy
- **High-level Reasoning (Cloud)**: 計画、境界条件の定義、複雑なアルゴリズムの選定。
- **High-fidelity Implementation (Local)**: 指示に基づく忠実なコード生成、既存コードの改修。
- **Local Validation (Offline)**: 構文チェックをローカルで完結させ、クラウドのトークンと時間を節約する。

### 2. Model Selection Heuristics
エージェントは `list_models` の結果と照らし合わせ、以下の基準でモデルを選択すべきです。

| Task Complexity | Recommended Model | Rationale |
| --------------- | ----------------- | --------- |
| **Architectural / Multi-file** | `qwen3-coder:30b` | 高いパラメータ数による長文脈保持と一貫性。 |
| **Logic-heavy Functions** | `qwen3.5:35b` | 推論能力に優れ、アルゴリズムの正確性が高い。 |
| **Simple Fixes / Tests** | `qwen2.5-coder:7b` | レスポンスが速く、単純な構文修正に適している。 |

## 🛠 Advanced Tool Details

### `run_pipeline` Internals
このツールは内部で以下の 3 つのプロンプトテンプレート（`src/prompt-templates.ts`）を使用します。

- **Planner**: `buildPlannerSystemPrompt` を使用。JSON 出力を強制。
- **Executor**: `buildExecutorSystemPrompt` を使用。指示への 100% の服従を要求。
- **Reviewer**: `buildReviewerSystemPrompt` を使用。70 点以下の場合は RETRY を判定。

### 🛡 Local Syntax Guardrail
`pipeline.ts` 内の `validateTypeScript` メソッドは以下の挙動をします：
1. 生成されたテキストからコードブロックを抽出。
2. 一時的な `.ts` ファイルを作成。
3. `npx tsc --noEmit` を実行。
4. エラーがある場合、その出力を `retryFeedback` に含めてローカルLLMに再送。

## 🚀 Optimization for Orchestrators
- **Context Management**: ローカルLLMに渡すコンテキストは、関連する型定義や関数シグネチャに絞り込むことが推奨されます。
- **Error Feedback**: ローカル検証でエラーが出た際、Antigravity はそのエラーを読み解き、必要であればプランナーの指示（Instructions）自体を修正して再実行する権限を持ちます。

## ⚠️ Communication Protocol
- **Stdout is for JSON**: MCPサーバーとして動作するため、標準出力への不要なプリントは厳禁です。全ての内部ログは `stderr` に出力される設計となっています。
