// TypeScript | tests/reasoning-efforts.test.ts | Tests for per-model reasoning effort discovery from /models catalogs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import { PluginStore } from "../src/server/store.ts";

interface JsonRpcOutMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface AvailableModelResult {
  id: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
  defaultReasoningEffort: string;
  reasoningDiscovery: string;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-reasoning-test-"));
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

  return { bridge, sendRequest, waitForResponse };
}

const CATALOG_PAYLOAD = {
  object: "list",
  data: [
    { id: "deepseek-v4.1-flash-1214", object: "model", owned_by: "deepseek" },
    { id: "gpt-6.2-astra", object: "model", owned_by: "openai" },
    { id: "glm-5.3", object: "model", owned_by: "zhipu" },
    { id: "minimax-m3.1-flash", object: "model", owned_by: "minimax" },
    { id: "plain-model", object: "model", owned_by: "other" },
  ],
  models: [
    {
      slug: "deepseek-v4.1-flash-1214",
      display_name: "Deepseek V4.1 Flash 1214",
      default_reasoning_level: "high",
      supported_reasoning_levels: [
        { effort: "none", description: "Fastest response." },
        { effort: "low", description: "Light reasoning." },
        { effort: "high", description: "Deeper reasoning." },
        { effort: "max", description: "Maximum reasoning." },
      ],
    },
    {
      slug: "gpt-6.2-astra",
      display_name: "GPT 6.2 Astra",
      default_reasoning_level: "medium",
      supported_reasoning_levels: [
        { effort: "low" },
        { effort: "medium" },
        { effort: "high" },
        { effort: "xhigh" },
        { effort: "max" },
        { effort: "ultra" },
      ],
    },
    {
      slug: "glm-5.3",
      display_name: "GLM 5.3",
      default_reasoning_level: "high",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "max" }],
    },
    {
      slug: "minimax-m3.1-flash",
      display_name: "MiniMax M3.1 Flash",
      default_reasoning_level: "none",
      supported_reasoning_levels: [{ effort: "none" }, { effort: "thinking" }],
    },
    {
      slug: "catalog-only-model",
      display_name: "Catalog Only",
      default_reasoning_level: "max",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }],
    },
  ],
};

describe("reasoning effort discovery", () => {
  it("reads supported_reasoning_levels from the models catalog and falls back to 3 levels", async () => {
    const tmp = makeTempDir();
    const server = await listenHttp(
      http.createServer((req, res) => {
        if (req.method === "GET" && req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(CATALOG_PAYLOAD));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir: tmp });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "cvc",
      displayName: "CheapVibeCode",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "key-cvc",
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      client.sendRequest(2, "model/list", { providerOptions: { providerId: "cvc" } });
      const response = await client.waitForResponse(2);
      const result = response.result as { models: AvailableModelResult[] };
      const byId = new Map(result.models.map((m) => [m.id, m]));
      const effortsOf = (id: string) =>
        byId.get(id)?.supportedReasoningEfforts.map((e) => e.reasoningEffort);

      // Gateway list wins over the hardcoded fallback.
      assert.deepEqual(effortsOf("deepseek-v4.1-flash-1214"), ["none", "low", "high", "max"]);
      assert.equal(byId.get("deepseek-v4.1-flash-1214")?.reasoningDiscovery, "known");
      assert.equal(byId.get("deepseek-v4.1-flash-1214")?.defaultReasoningEffort, "high");

      assert.deepEqual(effortsOf("gpt-6.2-astra"), [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ]);
      assert.equal(byId.get("gpt-6.2-astra")?.defaultReasoningEffort, "medium");

      // Non-BB names map onto the closest BB level.
      assert.deepEqual(effortsOf("minimax-m3.1-flash"), ["none", "medium"]);
      assert.equal(byId.get("minimax-m3.1-flash")?.defaultReasoningEffort, "none");

      // Model present only in the catalog list is still exposed.
      assert.deepEqual(effortsOf("catalog-only-model"), ["low", "max"]);
      assert.equal(byId.get("catalog-only-model")?.defaultReasoningEffort, "max");

      // Model without catalog metadata keeps the 3-level fallback.
      assert.deepEqual(effortsOf("plain-model"), ["low", "medium", "high"]);
      assert.equal(byId.get("plain-model")?.reasoningDiscovery, "unknown");
      assert.equal(byId.get("plain-model")?.defaultReasoningEffort, "medium");
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
    }
  });
});
