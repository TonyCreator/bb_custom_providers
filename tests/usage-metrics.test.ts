import assert from "node:assert/strict";
import test from "node:test";
import { createFetchOpenAiClient } from "../src/shared/openai-client.ts";

async function parseUsage(usage: Record<string, unknown>, apiMode: "responses" | "chat-completions" = "responses") {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify(apiMode === "responses"
      ? { status: "completed", output: [], usage }
      : { choices: [{ message: { content: "ok" } }], usage }), { headers: { "Content-Type": "application/json" } });
    return (await createFetchOpenAiClient().streamChatCompletion({ baseUrl: "http://fixture.invalid/v1", apiMode,
      model: "test", messages: [{ role: "user", content: "test" }] })).usage!;
  } finally { globalThis.fetch = original; }
}
test("Responses preserves unknown cache and reasoning subset without double counting", async () => {
  const usage = await parseUsage({ input_tokens: 1000, output_tokens: 100, total_tokens: 1100,
    output_tokens_details: { reasoning_tokens: 80 } });
  assert.equal(usage.cachedInputTokens, null); assert.equal(usage.reasoningOutputTokens, 80);
  assert.equal(usage.outputTokens, 100); assert.equal(usage.totalTokens, 1100);
});
test("Responses distinguishes explicit cache zero from missing cache", async () => {
  const base = { input_tokens: 1000, output_tokens: 100 };
  assert.equal((await parseUsage({ ...base, input_tokens_details: { cached_tokens: 0 } })).cachedInputTokens, 0);
  assert.equal((await parseUsage({ ...base, input_tokens_details: { cached_tokens: 750 } })).cachedInputTokens, 750);
});
test("Chat Completions preserves reasoning and cached token details", async () => {
  const usage = await parseUsage({ prompt_tokens: 1000, completion_tokens: 100,
    prompt_tokens_details: { cached_tokens: 500 }, completion_tokens_details: { reasoning_tokens: 60 } }, "chat-completions");
  assert.equal(usage.cachedInputTokens, 500); assert.equal(usage.reasoningOutputTokens, 60);
  assert.equal(usage.totalTokens, 1100);
});
test("malformed cache metadata stays unknown", async () => {
  assert.equal((await parseUsage({ input_tokens: 1000, output_tokens: 100,
    input_tokens_details: { cached_tokens: -1 } })).cachedInputTokens, null);
});
