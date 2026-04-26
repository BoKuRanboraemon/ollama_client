# Antigravity Agent: Hybrid Execution Strategy

## 🛠 Model Context Protocol (MCP) Priority
本プロジェクトでは、2つのカスタムMCPツールを使い分けてタスクを完遂してください。

1. **`hybrid-llm-router` (自作ツール)**
   - **用途**: 実装コードの生成、リファクタリング、構文チェックを伴うループ。
   - **特性**: `get_config` で MBA M5 のリソースを認識し、最適なローカルモデル（Ollama）を自動選定します。
   - **実行指示**: 複雑な実装には必ず `run_pipeline` ツールを使用すること。

2. **`proxima` (ブラウザ連携ツール)**
   - **用途**: 外部の知見（Claude 3.7 / GPT-4o / Perplexity）が必要な調査、最新技術の検索。
   - **特性**: APIキー不要。あなたのブラウザセッションを再利用して商用LLMと対話します。
   - **実行指示**: `ask_claude` や `ask_perplexity` を調査フェーズで使用すること。

## 🧠 Decision Logic (自律判断基準)
エージェントは以下のフローで思考し、ツールを選択してください。

- **ステップ1 (環境確認)**: 
  最初に `hybrid-llm-router` の `get_config` を実行し、現在の RAM ティアと割り当てモデルを把握せよ。
- **ステップ2 (設計/調査)**: 
  複雑な設計が必要な場合は `proxima` の `ask_claude` で「設計のベストプラクティス」を確認せよ。
- **ステップ3 (実装実行)**: 
  実際のコーディングは `run_pipeline` にタスクを投げ、ローカルの `MODEL_CODE` に書かせ、`MODEL_BRAIN` にレビューさせよ。
- **ステップ4 (自己修正)**: 
  `run_pipeline` 内で `tsc --noEmit` 等のエラーが出た場合、人間を介さず自律的に修正ループを回せ。

## 🚫 Critical Constraints
- **No External API Keys**: 外部APIキー（Anthropic等）の不足を理由に停止してはならない。Local-First または Proxima モードで完遂すること。
- **Local Validation First**: 構文チェックはクラウド側で行わず、必ずローカルの `pipeline` 内部で完結させること。
- **Hardware Awareness**: MacBook Air M5 (24GB RAM) は非常に強力なローカル推論が可能であることを念頭に置け。

## 📁 Repository Maintenance
- 作業完了後、変更内容を要約して `Commit` し、必要に応じて `Push` まで提案せよ。