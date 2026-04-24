# Development Guide (DEVELOPMENT.md)

このドキュメントでは、Ollama Client の内部構造、カスタマイズ方法、およびデバッグ手法について詳しく解説します。

## 🏗 Project Structure

- `src/client.ts`: Ollama API との低レベル通信を管理。
- `src/external-client.ts`: Anthropic API (Claude) との通信を管理。
- `src/pipeline.ts`: 本プロジェクトの心臓部。ハイブリッド・オーケストレーションのロジック。
- `src/mcp-server.ts`: Antigravity 等の AI から利用するための MCP サーバー。
- `src/server.ts`: 一般的な HTTP API として利用するためのルーターサーバー。

## 🛠 Customizing the Pipeline

### 1. プロンプトテンプレートの変更
`src/prompt-templates.ts` を編集することで、Planner, Executor, Reviewer の振る舞いをカスタマイズできます。
- **Executor への制約強化**: ローカルLLMが余計な説明を省かない場合、`buildExecutorSystemPrompt` の「絶対ルール」をより厳格に書き換えてください。

### 2. ローカル検証 (Guardrail) の拡張
現在は `tsc --noEmit` による TypeScript の検証のみを行っていますが、`pipeline.ts` の `validateTypeScript` を拡張することで以下のような検証も可能です。
- **Prettier/ESLint**: コードフォーマットの強制。
- **Jest/Vitest**: 生成されたコードに対してテストを自動実行。

## 🔍 Debugging

### MCP サーバーのデバッグ
MCP サーバーは標準入出力を使用するため、`console.log` を使うと通信が壊れます。
デバッグ情報を出力したい場合は、必ず `console.error` を使用してください。
```typescript
console.error("[DEBUG] Current model:", model);
```

### パイプラインのログ確認
`pipeline.run()` は詳細なログを `stderr` に出力します。サーバー実行時や MCP 経由での実行時に、ターミナルの出力を確認することで、どのステップでリトライが発生したかを追跡できます。

## 🧪 Testing new Models
新しいモデルを導入した際は、`src/pipeline.ts` の `selectModelForTask` メソッドにそのモデルを登録し、難易度に応じたルーティングが機能するか確認してください。

```bash
# 特定のモデルでの動作テスト用スクリプトの例
MODEL_CODE=your-new-model:latest pnpm start
```

---

## 🚀 Contribution
このプロジェクトを改善するためのプルリクエストを歓迎します。特に「ローカル側で完結する検証ロジック」の追加は大歓迎です。
