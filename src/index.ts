import { OllamaClient, OLLAMA_BASE_URL } from "./client.js";
import { ExternalModelClient } from "./external-client.js";
import { HybridPipeline } from "./pipeline.js";
import { AxiosError } from "axios";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_MODEL = process.env.OLLAMA_MODEL ?? "";

// ---------------------------------------------------------------------------
// Main – demo usage
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const client = new OllamaClient();

  // 1. Health check
  console.log("🔍 Checking Ollama server …");
  const healthy = await client.isHealthy();
  if (!healthy) {
    console.error(
      "❌ Could not reach Ollama at",
      OLLAMA_BASE_URL,
      "\n   Make sure Ollama is running (ollama serve)."
    );
    process.exit(1);
  }
  console.log("✅ Ollama is running at", OLLAMA_BASE_URL);

  // 2. List available models
  console.log("\n📋 Available models:");
  const models = await client.listModels();
  if (models.length === 0) {
    console.log("   (none — pull one first with `ollama pull <model>`)");
    console.log("   Skipping generate & chat demos.");
    return;
  }
  for (const m of models) {
    const sizeMB = (m.size / 1_000_000).toFixed(0);
    console.log(`   • ${m.name}  (${sizeMB} MB)`);
  }

  // Pick the model: use OLLAMA_MODEL env var if set, otherwise auto-select
  // the first available model.
  const selectedModel = DEFAULT_MODEL || models[0].name;
  console.log(`\n🎯 Using model: "${selectedModel}"`);

  // 3. Generate example
  console.log(`\n💬 Generating …`);
  try {
    const genResult = await client.generate(
      "Explain what Ollama is in two sentences.",
      selectedModel
    );
    console.log("   Response:", genResult.response.trim());
  } catch (err) {
    const axErr = err as AxiosError;
    console.error(
      "   ⚠️  Generate failed:",
      axErr.response?.data ?? axErr.message
    );
  }

  // 4. Chat example
  console.log(`\n🗣️  Chat …`);
  try {
    const chatResult = await client.chat(
      [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "What is 2 + 2?" },
      ],
      selectedModel
    );
    console.log("   Assistant:", chatResult.message.content.trim());
  } catch (err) {
    const axErr = err as AxiosError;
    console.error(
      "   ⚠️  Chat failed:",
      axErr.response?.data ?? axErr.message
    );
  }

  // 5. Hybrid Pipeline example
  if (process.env.ANTHROPIC_API_KEY) {
    console.log(`\n🚀 Hybrid Pipeline (Claude ↔ Local LLM) …`);
    try {
      const externalClient = new ExternalModelClient();
      const pipeline = new HybridPipeline(externalClient, client, {
        localModel: selectedModel,
        maxRetries: 2,
      });

      const task = "TypeScript で素数を判定する isPrime 関数を実装して";
      console.log(`   Task: "${task}"`);
      
      const result = await pipeline.run(task);
      console.log(`\n   ✅ Pipeline finished in ${result.iterations} iterations (${result.totalDurationMs}ms)`);
      console.log(`   Final Verdict: ${result.finalReview?.verdict} (Score: ${result.finalReview?.score})`);
      console.log(`\n   --- Final Output ---\n${result.finalResult}\n   --------------------`);
      
    } catch (err) {
      console.error("   ⚠️  Pipeline failed:", (err as Error).message);
    }
  } else {
    console.log(`\nℹ️  Skipping Hybrid Pipeline demo (set ANTHROPIC_API_KEY to test)`);
  }
}

main();
