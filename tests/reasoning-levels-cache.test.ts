// TypeScript | tests/reasoning-levels-cache.test.ts | Tests for last known per-model reasoning levels persisted in bridge-data

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import { PluginStore } from "../src/server/store.ts";
import {
  MODEL_REASONING_LEVELS_FILE,
  readModelReasoningLevels,
  writeModelReasoningLevels,
} from "../src/shared/model-reasoning-levels.ts";

interface JsonRpcOutMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

interface AvailableModelResult {
  id: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
  defaultReasoningEffort: string;
  reasoningDiscovery: string;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-reasoning-cache-test-"));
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
      if (trimmed) messages.push(JSON.parse(trimmed) as JsonRpcOutMessage);
    },
  });
  const sendRequest = (id: number, method: string, params: Record<string, unknown>) => {
    bridge.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  };
  const waitForResponse = async (id: number, timeoutMs = 5000): Promise<JsonRpcOutMessage> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = messages.find((m) => m.id === id && (m.result !== undefined || m.error !== undefined));
      if (found) return found;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
  };
  return { bridge, sendRequest, waitForResponse };
}

async function listModels(
  bridgeDataDir: string,
  providerId: string,
): Promise<Map<string, AvailableModelResult>> {
  const client = createInProcessBridgeClient(bridgeDataDir);
  try {
    client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
    await client.waitForResponse(1);
    client.sendRequest(2, "model/list", { providerOptions: { providerId } });
    const response = await client.waitForResponse(2);
    const result = response.result as { models: AvailableModelResult[] };
    return new Map(result.models.map((m) => [m.id, m]));
  } finally {
    client.bridge.dispose();
  }
}

describe("reasoning level cache", () => {
  it("keeps the last known reasoning set when the catalog stops advertising it", async () => {
    const tmp = makeTempDir();
    let catalogHasMetadata = true;
    const server = await listenHttp(
      http.createServer((req, res) => {
        if (req.method === "GET" && req.url === "/v1/models") {
          res.writeHead(200, { "content-type": "application/json" });
          const payload = {
            object: "list",
            data: [
              { id: "cached-model", object: "model", owned_by: "vendor" },
              { id: "never-known", object: "model", owned_by: "vendor" },
            ],
            models: catalogHasMetadata
              ? [
                  {
                    slug: "cached-model",
                    display_name: "Cached Model",
                    default_reasoning_level: "max",
                    supported_reasoning_levels: [
                      { effort: "low" },
                      { effort: "high" },
                      { effort: "max" },
                    ],
                  },
                ]
              : [],
          };
          res.end(JSON.stringify(payload));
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

    try {
      const first = await listModels(store.bridgeDataDir, "cvc");
      assert.deepEqual(
        first.get("cached-model")?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        ["low", "high", "max"],
      );
      assert.equal(first.get("cached-model")?.defaultReasoningEffort, "max");
      assert.equal(first.get("cached-model")?.reasoningDiscovery, "known");

      const cacheFile = path.join(store.bridgeDataDir, MODEL_REASONING_LEVELS_FILE);
      assert.equal(fs.existsSync(cacheFile), true);
      assert.deepEqual(readModelReasoningLevels(store.bridgeDataDir, "cvc", "cached-model"), {
        efforts: ["low", "high", "max"],
        defaultEffort: "max",
      });

      // The catalog now lists the model without reasoning metadata.
      catalogHasMetadata = false;
      const second = await listModels(store.bridgeDataDir, "cvc");
      assert.deepEqual(
        second.get("cached-model")?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        ["low", "high", "max"],
      );
      assert.equal(second.get("cached-model")?.defaultReasoningEffort, "max");
      assert.equal(second.get("cached-model")?.reasoningDiscovery, "known");

      // A model that was never discovered keeps the 3-level fallback.
      assert.deepEqual(
        second.get("never-known")?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        ["low", "medium", "high"],
      );
      assert.equal(second.get("never-known")?.reasoningDiscovery, "unknown");
      assert.equal(second.get("never-known")?.defaultReasoningEffort, "medium");
    } finally {
      await closeHttp(server.server);
    }
  });

  it("skips a cache write when the stored set is unchanged", () => {
    const tmp = makeTempDir();
    const file = path.join(tmp, MODEL_REASONING_LEVELS_FILE);
    assert.equal(fs.existsSync(file), false);

    assert.equal(
      writeModelReasoningLevels(tmp, {
        providerId: "cvc",
        model: "m1",
        efforts: ["low", "high"],
        defaultEffort: "high",
        at: 100,
      }),
      true,
    );
    const firstContent = fs.readFileSync(file, "utf8");
    assert.equal(
      writeModelReasoningLevels(tmp, {
        providerId: "cvc",
        model: "m1",
        efforts: ["low", "high"],
        defaultEffort: "high",
        at: 200,
      }),
      false,
    );
    assert.equal(fs.readFileSync(file, "utf8"), firstContent);
  });
});
