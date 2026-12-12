// TypeScript | tests/openrouter-routing.test.ts | Tests for OpenRouter provider routing, catalog lookup, RPC handlers, and bridge payload injection

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import type {
  FetchOpenRouterCatalogResult,
  ProviderView,
} from "../src/server/rpc-contract.ts";
import { PluginStore } from "../src/server/store.ts";
import { readBridgeConfig } from "../src/shared/bridge-storage.ts";
import {
  buildOpenRouterProviderParams,
  type OpenAiClient,
  type StreamChatCompletionParams,
} from "../src/shared/openai-client.ts";
import {
  fetchOpenRouterCatalog,
  isOpenRouterBaseUrl,
} from "../src/shared/openrouter-catalog.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import { createDefaultOpenRouterRouting } from "../src/shared/schemas.ts";

interface JsonRpcOutMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-openrouter-test-"));
}

function listenHttp(server: http.Server): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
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
      if (trimmed) messages.push(JSON.parse(trimmed) as JsonRpcOutMessage);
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

  return { messages, sendRequest, waitForResponse };
}

describe("OpenRouter provider routing", () => {
  it("recognizes OpenRouter URLs accurately", () => {
    assert.equal(isOpenRouterBaseUrl("https://openrouter.ai/api/v1"), true);
    assert.equal(isOpenRouterBaseUrl("https://api.openrouter.ai/v1"), true);
    assert.equal(isOpenRouterBaseUrl("https://api.openai.com/v1"), false);
    assert.equal(isOpenRouterBaseUrl("https://notopenrouter.ai/v1"), false);
    assert.equal(isOpenRouterBaseUrl("not-a-url"), false);
  });

  it("renders OpenRouter provider request parameters across modes", () => {
    assert.equal(buildOpenRouterProviderParams(null), null);
    assert.equal(buildOpenRouterProviderParams(createDefaultOpenRouterRouting()), null);

    assert.deepEqual(
      buildOpenRouterProviderParams({
        mode: "auto",
        order: [],
        allowFallbacks: true,
        sort: "throughput",
        requireParameters: true,
        dataCollection: "deny",
      }),
      {
        sort: "throughput",
        require_parameters: true,
        data_collection: "deny",
      },
    );

    assert.deepEqual(
      buildOpenRouterProviderParams({
        mode: "only",
        order: ["google-vertex", "anthropic", "google-vertex"],
        allowFallbacks: true,
        sort: "default",
        requireParameters: false,
        dataCollection: "default",
      }),
      {
        only: ["google-vertex", "anthropic"],
        allow_fallbacks: false,
      },
    );

    assert.deepEqual(
      buildOpenRouterProviderParams({
        mode: "prefer",
        order: ["anthropic", "amazon-bedrock"],
        allowFallbacks: false,
        sort: "latency",
        requireParameters: true,
        dataCollection: "allow",
      }),
      {
        order: ["anthropic", "amazon-bedrock"],
        allow_fallbacks: false,
        sort: "latency",
        require_parameters: true,
        data_collection: "allow",
      },
    );
  });

  it("fetches OpenRouter providers and model endpoints with graceful model 404 fallback", async () => {
    const server = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/api/v1/providers") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [
                { name: "Google", slug: "google-vertex" },
                { name: "DeepInfra", slug: "deepinfra" },
                { name: "Anthropic", slug: "anthropic" },
              ],
            }),
          );
          return;
        }
        if (req.url === "/api/v1/models/deepseek%2Fdeepseek-chat/endpoints" || req.url === "/api/v1/models/deepseek/deepseek-chat/endpoints") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: {
                endpoints: [
                  {
                    name: "DeepInfra | deepseek-chat",
                    provider_name: "DeepInfra",
                    tag: "deepinfra/fp4",
                    quantization: "fp4",
                    context_length: 163840,
                    pricing: { prompt: "0.00000032", completion: "0.00000089" },
                  },
                ],
              },
            }),
          );
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Model not found" } }));
      }),
    );

    try {
      const okCatalog = await fetchOpenRouterCatalog({
        baseUrl: `http://127.0.0.1:${server.port}/api/v1`,
        model: "deepseek/deepseek-chat",
      });
      assert.deepEqual(okCatalog.providers, [
        { name: "Anthropic", slug: "anthropic" },
        { name: "DeepInfra", slug: "deepinfra" },
        { name: "Google", slug: "google-vertex" },
      ]);
      assert.equal(okCatalog.modelError, null);
      assert.deepEqual(okCatalog.modelEndpoints, [
        {
          providerName: "DeepInfra",
          slug: "deepinfra",
          tag: "deepinfra/fp4",
          label: "DeepInfra | deepseek-chat",
          quantization: "fp4",
          contextLength: 163840,
          promptPrice: "0.00000032",
          completionPrice: "0.00000089",
        },
      ]);

      const missingModelCatalog = await fetchOpenRouterCatalog({
        baseUrl: `http://127.0.0.1:${server.port}/api/v1`,
        model: "unknown/model",
      });
      assert.equal(missingModelCatalog.providers.length, 3);
      assert.deepEqual(missingModelCatalog.modelEndpoints, []);
      assert.match(missingModelCatalog.modelError ?? "", /404/);
    } finally {
      await closeHttp(server.server);
    }
  });

  it("persists openRouterRouting via RPC and rejects catalog lookup on non-OpenRouter URLs", async () => {
    const tmp = makeTempDir();
    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    try {
      await plugin(bb);

      const created = (await harness.callRpc("create_provider", {
        id: "openrouter",
        displayName: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-test-1234",
        defaultModel: "anthropic/claude-sonnet-4.6",
        openRouterRouting: {
          mode: "only",
          order: ["anthropic", "google-vertex"],
          allowFallbacks: true,
          sort: "latency",
          requireParameters: true,
          dataCollection: "deny",
        },
      })) as { provider: ProviderView };

      assert.equal(created.provider.openRouterRouting.mode, "only");
      assert.deepEqual(created.provider.openRouterRouting.order, ["anthropic", "google-vertex"]);
      assert.equal(created.provider.openRouterRouting.sort, "latency");
      assert.equal(created.provider.openRouterRouting.requireParameters, true);
      assert.equal(created.provider.openRouterRouting.dataCollection, "deny");

      const updated = (await harness.callRpc("update_provider", {
        id: "openrouter",
        openRouterRouting: {
          mode: "prefer",
          order: ["google-vertex", "anthropic"],
          allowFallbacks: false,
        },
      })) as { provider: ProviderView };

      assert.equal(updated.provider.openRouterRouting.mode, "prefer");
      assert.deepEqual(updated.provider.openRouterRouting.order, ["google-vertex", "anthropic"]);
      assert.equal(updated.provider.openRouterRouting.allowFallbacks, false);
      assert.equal(updated.provider.openRouterRouting.sort, "latency");

      const nonOrCatalog = (await harness.callRpc("fetch_openrouter_catalog", {
        baseUrl: "https://api.openai.com/v1",
      })) as FetchOpenRouterCatalogResult;
      assert.equal(nonOrCatalog.ok, false);
      assert.match(nonOrCatalog.error ?? "", /openrouter\.ai/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("normalizes legacy config without openRouterRouting and suppresses provider field on non-OpenRouter bridges", async () => {
    const tmp = makeTempDir();
    const capturedBodies: Array<Record<string, unknown>> = [];
    const server = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/models" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "gpt-4o", context_length: 128000 }],
            }),
          );
          return;
        }
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
          let raw = "";
          req.on("data", (chunk) => {
            raw += chunk.toString("utf8");
          });
          req.on("end", () => {
            capturedBodies.push(JSON.parse(raw) as Record<string, unknown>);
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(
              `data: ${JSON.stringify({
                id: "c1",
                choices: [{ index: 0, delta: { content: "OK" } }],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                id: "c1",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
              })}\n\n`,
            );
            res.write("data: [DONE]\n\n");
            res.end();
          });
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    try {
      const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir: tmp });
      const store = new PluginStore({
        kv: bb.storage.kv,
        bbDataDir: bb.server.experimental_dataDir,
        pluginId: bb.pluginId,
      });
      await store.init();

      await store.createProvider({
        id: "generic-endpoint",
        displayName: "Generic",
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: "sk-1",
        defaultModel: "gpt-4o",
        openRouterRouting: {
          mode: "only",
          order: ["anthropic"],
        },
      });

      const configOnDisk = readBridgeConfig(store.bridgeDataDir);
      assert.equal(configOnDisk?.providers[0]?.openRouterRouting?.mode, "only");

      const client = createInProcessBridgeClient(store.bridgeDataDir);
      const fullPerm = {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      };
      client.sendRequest(1, "initialize", {
        protocolVersion: 1,
        grammarVersions: [3, 3],
        client: { name: "bb", version: "0.0.0-test" },
      });
      await client.waitForResponse(1);

      client.sendRequest(2, "thread/start", {
        threadId: "thr_or_guard",
        cwd: tmp,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "gpt-4o",
          providerOptions: { providerId: "generic-endpoint" },
        },
      });
      const started = await client.waitForResponse(2);
      const providerThreadId = (started.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(3, "turn/start", {
        threadId: "thr_or_guard",
        providerThreadId,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "Ping" }],
        options: {
          ...fullPerm,
          model: "gpt-4o",
          providerOptions: { providerId: "generic-endpoint" },
        },
      });
      const turnStartRes = await client.waitForResponse(3);
      assert.equal(turnStartRes.error, undefined);

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const tick = () => {
          const done = client.messages.some(
            (m) =>
              m.method === "thread/delta" &&
              JSON.stringify(m.params).includes('"status":"completed"'),
          );
          if (done) return resolve();
          if (Date.now() > deadline) return reject(new Error("Timed out waiting for turn"));
          setTimeout(tick, 20);
        };
        tick();
      });

      assert.equal(capturedBodies.length, 1);
      assert.equal("provider" in capturedBodies[0]!, false);

      // Also verify an OpenRouter provider forwards openRouterRouting to openAiClient
      await store.createProvider({
        id: "openrouter-test",
        displayName: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-1",
        defaultModel: "anthropic/claude-sonnet-4.6",
        contextWindow: 200000,
        openRouterRouting: {
          mode: "only",
          order: ["google-vertex"],
        },
      });

      const seenStreamParams: StreamChatCompletionParams[] = [];
      const mockClient: OpenAiClient = {
        async listModels() {
          return [{ id: "anthropic/claude-sonnet-4.6", contextWindow: 200000 }];
        },
        async streamChatCompletion(params) {
          seenStreamParams.push(params);
          params.onEvent?.({ type: "text_delta", text: "OR_OK" });
          return {
            text: "OR_OK",
            reasoning: "",
            toolCalls: [],
            finishReason: "stop",
            usage: {
              inputTokens: 4,
              cachedInputTokens: 0,
              outputTokens: 2,
              totalTokens: 6,
            },
          };
        },
      };

      const orMessages: JsonRpcOutMessage[] = [];
      const orBridge = createCustomProvidersBridge({
        getBridgeDataDir: () => store.bridgeDataDir,
        openAiClient: mockClient,
        write(line: string) {
          const trimmed = line.trim();
          if (trimmed) orMessages.push(JSON.parse(trimmed) as JsonRpcOutMessage);
        },
      });
      const waitOr = async (id: number): Promise<JsonRpcOutMessage> => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const found = orMessages.find(
            (m) => m.id === id && (m.result !== undefined || m.error !== undefined),
          );
          if (found) return found;
          await new Promise((r) => setTimeout(r, 15));
        }
        throw new Error(`Timed out waiting for OR id=${id}`);
      };

      orBridge.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: 1, grammarVersions: [3, 3] },
        }),
      );
      await waitOr(1);
      orBridge.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "thread/start",
          params: {
            threadId: "thr_or_live",
            cwd: tmp,
            instructionMode: "replace",
            options: {
              ...fullPerm,
              model: "anthropic/claude-sonnet-4.6",
              providerOptions: { providerId: "openrouter-test" },
            },
          },
        }),
      );
      const orStart = await waitOr(2);
      const orPt = (orStart.result as { providerThreadId: string }).providerThreadId;
      orBridge.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "turn/start",
          params: {
            threadId: "thr_or_live",
            providerThreadId: orPt,
            clientRequestId: "creq_23456789ac",
            input: [{ type: "text", text: "Ping OR" }],
            options: {
              ...fullPerm,
              model: "anthropic/claude-sonnet-4.6",
              providerOptions: { providerId: "openrouter-test" },
            },
          },
        }),
      );
      const orTurnRes = await waitOr(3);
      assert.equal(orTurnRes.error, undefined);
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const tick = () => {
          const done = orMessages.some(
            (m) =>
              m.method === "thread/delta" &&
              JSON.stringify(m.params).includes('"status":"completed"'),
          );
          if (done) return resolve();
          if (Date.now() > deadline) return reject(new Error("Timed out waiting for OR turn"));
          setTimeout(tick, 20);
        };
        tick();
      });

      assert.equal(seenStreamParams.length, 1);
      assert.deepEqual(
        buildOpenRouterProviderParams(
          seenStreamParams[0]!.providerRouting as Parameters<typeof buildOpenRouterProviderParams>[0],
        ),
        {
          only: ["google-vertex"],
          allow_fallbacks: false,
        },
      );
    } finally {
      await closeHttp(server.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
