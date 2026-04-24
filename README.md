# 🚀 Ollama Client: Hybrid LLM Router

Ollama を活用したローカルLLM実行環境と、クラウドLLM（Antigravity/Claude）を組み合わせた**「次世代ハイブリッド・パイプライン」**を提供する TypeScript クライアントです。
ローカルの経済性とクラウドの知性を最適に融合し、セキュアかつ高精度なコード生成を実現します。

## 🧠 How it works

### 1. Simple Routing (`/api/ask`)
リクエスト内容を解析し、最適なローカルモデルへ自動的にルーティングします。
```
POST /api/ask
  ├─ taskType: "code"  →  qwen3-coder:30b (高性能コード生成)
  ├─ taskType: "chat"  →  gemma4:26b (汎用対話)
  └─ taskType: "auto"  →  プロンプトからコードかチャットかを自動判別
```

### 2. Hybrid Pipeline (`/api/pipeline`) ✨ ADVANCED
クラウドLLMを「設計・レビュー」に、ローカルLLMを「実装」に割り当てる高度なオーケストレーション。

```mermaid
graph TD
    A[Antigravity: 計画] -->|指示書作成| B[Ollama: 実行]
    B -->|コード生成| C{Local Guardrail}
    C -->|構文エラー有| B
    C -->|Pass| D[Antigravity: レビュー]
    D -->|修正指示| B
    D -->|PASS| E[最終成果物]
```

- **Step 1: Planning (Claude)**: タスクを分析し、曖昧さを排除した構造化指示書（JSON）を作成。
- **Step 2: Execution (Local)**: 指示に従い、ローカルの `qwen3-coder` 等がコードを生成。
- **Step 3: Local Guardrail**: クラウドに送る前にローカルで `tsc --noEmit` を実行。構文ミスはローカル内で自己修正。
- **Step 4: Review (Claude)**: 論理的な正しさをクラウド側で厳格にレビュー。

---

## 🛠 Prerequisites

- **Node.js**: ≥ 18
- **pnpm**: ≥ 8
- **Ollama**: `http://localhost:11434` で稼働中であること

### Required Models
```bash
ollama pull qwen3-coder:30b  # コーディング主戦力
ollama pull qwen2.5-coder:7b # 高速サブモデル
ollama pull gemma4:26b      # チャット用
```

---

## ⚙️ Configuration (Environment Variables)

| Variable | Description | Default |
| -------- | ----------- | ------- |
| `ANTHROPIC_API_KEY` | ハイブリッド・パイプライン用の Claude API Key | (Required for pipeline) |
| `OLLAMA_URL` | Ollama サーバーのベースURL | `http://localhost:11434` |
| `MODEL_CODE` | コーディング用デフォルトモデル | `qwen3-coder:30b` |
| `MODEL_FAST` | 高速実行・検証用モデル | `qwen2.5-coder:7b` |
| `ROUTER_PORT` | HTTP ルーターの待機ポート | `3000` |

---

## 🚀 Usage

### Install & Build
```bash
pnpm install
pnpm run build
```

### Start the HTTP Router
```bash
pnpm run server
```

### API Examples

#### 1. シンプルなコード生成リクエスト
```bash
curl -X POST http://localhost:3000/api/ask \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "TypeScriptでisPrime関数を書いて",
    "taskType": "code"
  }'
```

#### 2. ハイブリッド・パイプラインの実行
```bash
curl -X POST http://localhost:3000/api/pipeline \
  -H "Content-Type: application/json" \
  -d '{
    "task": "フィボナッチ数列を生成するジェネレータを実装して。型安全であること。",
    "maxRetries": 2
  }'
```

---

## 🤖 For AI Orchestrators

AI エージェント（Antigravity等）が本システムを操縦するための内部仕様、プロンプト戦略、ツール使用法については、**[AI.md](./AI.md)** を参照してください。

---

## 📄 License
MIT
