// TypeScript | tests/api-modes.test.ts | Tests for Responses API, Anthropic Messages, Auto-detect, Context Window, and Discover Models

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import type { ProviderView, TestProviderResult } from "../src/server/rpc-contract.ts";
import { PluginStore } from "../src/server/store.ts";
import { CONFIG_FILE_NAME, resolveBridgeDataDir, writeBridgeConfig } from "../src/shared/bridge-storage.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import { requestMetricsSchema } from "../src/shared/request-metrics.ts";

interface JsonRpcOutMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenHttp(server: http.Server): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected address"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeHttp(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function createInProcessBridgeClient(bridgeDataDir: string) {
  const messages: JsonRpcOutMessage[] = [];
  const bridge = createCustomProvidersBridge({
    getBridgeDataDir: () => bridgeDataDir,
    write(line: string) {
      const trimmed = line.trim();
      if (trimmed) {
        messages.push(JSON.parse(trimmed) as JsonRpcOutMessage);
      }
    },
  });

  const sendRequest = (id: number, method: string, params: Record<string, unknown>) => {
    bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  };

  const waitForResponse = async (id: number, timeoutMs = 5000): Promise<JsonRpcOutMessage> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = messages.find(
        (m) => m.id === id && (m.result !== undefined || m.error !== undefined),
      );
      if (found) return found;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
  };

  const waitForTurnCompleted = async (timeoutMs = 5000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (
        messages.some(
          (m) =>
            m.method === "thread/delta" &&
            (m.params as { deltas?: Array<{ kind: string; status?: string }> })
              .deltas?.some((d) => d.kind === "turn.boundary" && d.status === "completed"),
        )
      ) {
        return;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("Timed out waiting for turn completed");
  };

  return { bridge, messages, sendRequest, waitForResponse, waitForTurnCompleted };
}

const fullPerm = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};

describe("API modes, contextWindow, and discoverModels", () => {
  it("streams Responses API with reasoning, tool calls, usage, and manual contextWindow", async () => {
    const dataDir = makeTempDir("cp-resp-data-");
    const workDir = makeTempDir("cp-resp-cwd-");
    const seenPaths: string[] = [];
    const seenPayloads: Array<Record<string, unknown>> = [];

    const server = await listenHttp(
      http.createServer((req, res) => {
        seenPaths.push(`${req.method} ${req.url}`);
        if (req.url === "/v1/responses" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => {
            body += chunk.toString("utf8");
          });
          req.on("end", async () => {
            // Prefill/hidden work before the first token must remain in each request interval.
            await new Promise((resolve) => setTimeout(resolve, 30));
            const parsed = JSON.parse(body) as Record<string, unknown>;
            seenPayloads.push(parsed);
            const input = Array.isArray(parsed.input) ? parsed.input : [];
            const hasToolOutput = input.some(
              (item) =>
                item &&
                typeof item === "object" &&
                (item as { type?: unknown }).type === "function_call_output",
            );

            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            });
            const send = (type: string, data: Record<string, unknown>) => {
              res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
            };

            if (!hasToolOutput) {
              send("response.reasoning_summary_text.delta", { delta: "Planning write." });
              send("response.output_item.added", {
                output_index: 0,
                item: {
                  id: "fc_1",
                  type: "function_call",
                  call_id: "call_resp_1",
                  name: "write_file",
                  arguments: "",
                },
              });
              const argsJson = JSON.stringify({ path: "resp.txt", content: "ok-resp" });
              send("response.function_call_arguments.delta", {
                output_index: 0,
                item_id: "fc_1",
                delta: argsJson,
              });
              send("response.output_item.done", {
                output_index: 0,
                item: {
                  id: "fc_1",
                  type: "function_call",
                  call_id: "call_resp_1",
                  name: "write_file",
                  arguments: argsJson,
                },
              });
              send("response.completed", {
                response: {
                  status: "completed",
                  usage: { input_tokens: 15, output_tokens: 9, total_tokens: 24, output_tokens_details: { reasoning_tokens: 7 } },
                },
              });
            } else {
              send("response.output_text.delta", { delta: "Responses API done." });
              send("response.completed", {
                response: {
                  status: "completed",
                  usage: {
                    input_tokens: 30,
                    output_tokens: 5,
                    total_tokens: 35,
                    input_tokens_details: { cached_tokens: 10 },
                  },
                },
              });
            }
            res.end();
          });
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "resp-provider",
      displayName: "Responses Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiMode: "responses",
      apiKey: "sk-resp",
      defaultModel: "gpt-6.1-sol",
      contextWindow: 256000,
      discoverModels: false,
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      // discoverModels: false skips GET /v1/models and returns defaultModel directly
      client.sendRequest(2, "model/list", {
        providerOptions: { providerId: "resp-provider" },
      });
      const modelsRes = await client.waitForResponse(2);
      const models = (modelsRes.result as { models: Array<{ id: string }> }).models;
      assert.deepEqual(
        models.map((m) => m.id),
        ["gpt-6.1-sol"],
      );
      assert.equal(seenPaths.includes("GET /v1/models"), false);

      client.sendRequest(3, "thread/start", {
        threadId: "thr_resp",
        cwd: workDir,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          reasoningLevel: "high",
          providerOptions: { providerId: "resp-provider" },
        },
      });
      const startRes = await client.waitForResponse(3);
      const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(4, "turn/start", {
        threadId: "thr_resp",
        providerThreadId: pt,
        clientRequestId: "creq_23456789aa",
        input: [{ type: "text", text: "Write resp.txt" }],
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          reasoningLevel: "high",
          providerOptions: { providerId: "resp-provider" },
        },
      });
      const turnRes = await client.waitForResponse(4);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted();

      assert.equal(fs.readFileSync(path.join(workDir, "resp.txt"), "utf8"), "ok-resp");
      const allJson = JSON.stringify(client.messages);
      assert.ok(allJson.includes("Planning write."));
      assert.ok(allJson.includes("Responses API done."));
      assert.ok(allJson.includes('"size":256000'));
      const deltas = client.messages.filter((m) => m.method === "thread/delta")
        .flatMap((m) => (m.params as { deltas: Array<Record<string, unknown>> }).deltas);
      const metrics = deltas.filter((d) => d.kind === "extension.state")
        .map((d) => requestMetricsSchema.parse(d.payload));
      assert.equal(metrics.length, 2);
      assert.notEqual(metrics[0]!.requestId, metrics[1]!.requestId);
      assert.equal(metrics[0]!.usage!.cachedInputTokens, null);
      assert.equal(metrics[0]!.usage!.reasoningOutputTokens, 7);
      assert.equal(metrics[1]!.usage!.cachedInputTokens, 10);
      for (const metric of metrics) {
        assert.ok(metric.durationMs >= 25);
        assert.ok(metric.ttftMs !== null && metric.ttftMs >= 25);
        assert.ok(metric.completedAt >= metric.startedAt);
        assert.ok(metric.ttftMs !== null && metric.ttftMs >= 0 && metric.ttftMs <= metric.durationMs);
        assert.equal(metric.timingSource, "client-request");
      }
      const usageDeltas = deltas.filter((d) => d.kind === "usage");
      assert.equal((usageDeltas[0]!.last as { reasoningOutputTokens: number }).reasoningOutputTokens, 7);
      assert.equal((usageDeltas[1]!.total as { outputTokens: number }).outputTokens, 14);
      assert.equal(seenPayloads[0]?.model, "gpt-6.1-sol");
      assert.deepEqual(seenPayloads[0]?.reasoning, { effort: "high" });
      assert.ok(Array.isArray(seenPayloads[0]?.tools));
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("auto-detects Responses API when Chat Completions returns chat_completions_disabled", async () => {
    const dataDir = makeTempDir("cp-auto-data-");
    const workDir = makeTempDir("cp-auto-cwd-");
    const seenPaths: string[] = [];

    const server = await listenHttp(
      http.createServer((req, res) => {
        seenPaths.push(`${req.method} ${req.url}`);
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                code: "chat_completions_disabled",
                message: "Please use /v1/responses",
              },
            }),
          );
          return;
        }
        if (req.url === "/v1/responses" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [{ type: "output_text", text: "Auto-detected Responses" }],
                },
              ],
              usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "auto-provider",
      displayName: "Auto Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiMode: "auto",
      defaultModel: "gpt-6.1-sol",
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      client.sendRequest(2, "thread/start", {
        threadId: "thr_auto",
        cwd: workDir,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          providerOptions: { providerId: "auto-provider" },
        },
      });
      const startRes = await client.waitForResponse(2);
      const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(3, "turn/start", {
        threadId: "thr_auto",
        providerThreadId: pt,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "Hi" }],
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          providerOptions: { providerId: "auto-provider" },
        },
      });
      const turnRes = await client.waitForResponse(3);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted();

      // The first request of a session also asks /models for the model context size.
      assert.deepEqual(seenPaths, [
        "GET /v1/models",
        "POST /v1/chat/completions",
        "POST /v1/responses",
      ]);
      assert.ok(JSON.stringify(client.messages).includes("Auto-detected Responses"));
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("streams Anthropic Messages API with thinking, text, and tool_use", async () => {
    const dataDir = makeTempDir("cp-anth-data-");
    const workDir = makeTempDir("cp-anth-cwd-");
    let seenHeaders: http.IncomingHttpHeaders = {};

    const server = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/messages" && req.method === "POST") {
          seenHeaders = req.headers;
          let body = "";
          req.on("data", (chunk) => {
            body += chunk.toString("utf8");
          });
          req.on("end", () => {
            const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: unknown }> };
            const last = parsed.messages[parsed.messages.length - 1];
            const hasToolResult =
              Array.isArray(last?.content) &&
              last.content.some(
                (b) => b && typeof b === "object" && (b as { type?: unknown }).type === "tool_result",
              );

            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            });
            const send = (type: string, data: Record<string, unknown>) => {
              res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
            };

            if (!hasToolResult) {
              send("message_start", { message: { usage: { input_tokens: 10, output_tokens: 1 } } });
              send("content_block_start", { index: 0, content_block: { type: "thinking" } });
              send("content_block_delta", {
                index: 0,
                delta: { type: "thinking_delta", thinking: "Checking workspace." },
              });
              send("content_block_start", {
                index: 1,
                content_block: { type: "tool_use", id: "toolu_1", name: "bash" },
              });
              send("content_block_delta", {
                index: 1,
                delta: {
                  type: "input_json_delta",
                  partial_json: JSON.stringify({ command: "echo ANTH_OK" }),
                },
              });
              send("message_delta", {
                delta: { stop_reason: "tool_use" },
                usage: { output_tokens: 12 },
              });
              send("message_stop", {});
            } else {
              send("message_start", { message: { usage: { input_tokens: 25, output_tokens: 1 } } });
              send("content_block_start", { index: 0, content_block: { type: "text" } });
              send("content_block_delta", {
                index: 0,
                delta: { type: "text_delta", text: "Anthropic tool finished." },
              });
              send("message_delta", {
                delta: { stop_reason: "end_turn" },
                usage: { output_tokens: 6 },
              });
              send("message_stop", {});
            }
            res.end();
          });
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "anth-provider",
      displayName: "Anthropic Compatible",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiMode: "anthropic-messages",
      apiKey: "sk-anth-secret",
      defaultModel: "claude-sonnet-5",
      discoverModels: false,
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      client.sendRequest(2, "thread/start", {
        threadId: "thr_anth",
        cwd: workDir,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "claude-sonnet-5",
          providerOptions: { providerId: "anth-provider" },
        },
      });
      const startRes = await client.waitForResponse(2);
      const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(3, "turn/start", {
        threadId: "thr_anth",
        providerThreadId: pt,
        clientRequestId: "creq_23456789ac",
        input: [{ type: "text", text: "Run bash" }],
        options: {
          ...fullPerm,
          model: "claude-sonnet-5",
          providerOptions: { providerId: "anth-provider" },
        },
      });
      const turnRes = await client.waitForResponse(3);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted();

      assert.equal(seenHeaders["x-api-key"], "sk-anth-secret");
      assert.equal(seenHeaders["anthropic-version"], "2023-06-01");
      const allJson = JSON.stringify(client.messages);
      assert.ok(allJson.includes("Checking workspace."));
      assert.ok(allJson.includes("ANTH_OK"));
      assert.ok(allJson.includes("Anthropic tool finished."));
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("persists apiMode, contextWindow, discoverModels via RPC and migrates legacy config.json cleanly", async () => {
    const tmp = makeTempDir("cp-rpc-modes-");
    const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");
    // Seed a legacy config.json without apiMode, contextWindow, discoverModels
    writeBridgeConfig(bridgeDir, {
      version: 1,
      providers: [
        {
          id: "legacy-one",
          displayName: "Legacy",
          baseUrl: "http://127.0.0.1:9/v1",
          proxyId: null,
          defaultModel: "legacy-model",
          requestTimeoutSec: 120,
          enabled: true,
          iconName: "cpu",
          iconColorId: null,
          verification: {
            status: "unverified",
            testedAt: null,
            latencyMs: null,
            modelCount: null,
            error: null,
            cachedModels: [],
          },
          createdAt: "2026-12-01T00:00:00.000Z",
          apiMode: "chat",
          updatedAt: "2026-12-01T00:00:00.000Z",
        } as never,
      ],
      proxies: [],
    });

    const mockApi = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/responses" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              status: "completed",
              output: [{ type: "message", content: [{ type: "output_text", text: "pong" }] }],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    try {
      await plugin(bb);

      const legacyState = await harness.callRpc("list_providers", null) as {
        providers: ProviderView[];
      };
      assert.equal(legacyState.providers[0]?.apiMode, "chat-completions");
      assert.equal(legacyState.providers[0]?.contextWindow, null);
      assert.equal(legacyState.providers[0]?.discoverModels, true);

      const created = (await harness.callRpc("create_provider", {
        id: "lamer-test",
        displayName: "Api.xingchiapi.com",
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiMode: "responses",
        defaultModel: "gpt-6.1-sol",
        contextWindow: null,
        discoverModels: false,
        enabled: true,
      })) as { provider: ProviderView };

      assert.equal(created.provider.apiMode, "responses");
      assert.equal(created.provider.contextWindow, null);
      assert.equal(created.provider.discoverModels, false);

      // Test with discoverModels: false probes defaultModel via selected API mode (/responses)
      const testRes = (await harness.callRpc("test_provider", {
        id: "lamer-test",
      })) as TestProviderResult;
      assert.equal(testRes.ok, true);
      assert.deepEqual(testRes.models, ["gpt-6.1-sol"]);

      const updated = (await harness.callRpc("update_provider", {
        id: "lamer-test",
        contextWindow: 128000,
        discoverModels: true,
      })) as { provider: ProviderView };
      assert.equal(updated.provider.contextWindow, 128000);
      assert.equal(updated.provider.discoverModels, true);

      const rawConfig = JSON.parse(
        fs.readFileSync(path.join(bridgeDir, CONFIG_FILE_NAME), "utf8"),
      ) as { providers: Array<{ id: string; apiMode: string; contextWindow: number | null }> };
      const saved = rawConfig.providers.find((p) => p.id === "lamer-test");
      assert.equal(saved?.apiMode, "responses");
      assert.equal(saved?.contextWindow, 128000);
    } finally {
      await closeHttp(mockApi.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
