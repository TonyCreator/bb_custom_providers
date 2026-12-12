// TypeScript | tests/openrouter-provider-routing.test.ts | Per-model OpenRouter provider routing: schema, request body, and bridge wiring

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
  isOpenRouterProvider,
  normalizeModelProviderRouting,
  persistedPluginStateSchema,
  resolveModelProviderRouting,
  type StoredProviderConfig,
} from "../src/shared/schemas.ts";
import { createFetchOpenAiClient } from "../src/shared/openai-client.ts";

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

  const countCompletedTurns = (): number =>
    messages.filter(
      (m) =>
        m.method === "thread/delta" &&
        (m.params as { deltas?: Array<{ kind: string; status?: string }> }).deltas?.some(
          (d) => d.kind === "turn.boundary" && d.status === "completed",
        ),
    ).length;

  const waitForTurnCompleted = async (
    expectedCount: number,
    timeoutMs = 5000,
  ): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (countCompletedTurns() >= expectedCount) return;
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

function makeProvider(overrides: Partial<StoredProviderConfig>): StoredProviderConfig {
  return {
    id: "openrouter",
    displayName: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiMode: "chat-completions",
    clientProfile: "generic",
    proxyId: null,
    defaultModel: null,
    modelProviderRouting: {},
    contextWindow: null,
    discoverModels: true,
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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("OpenRouter provider routing", () => {
  it("normalizes routes and resolves exact and wildcard matches", () => {
    const routing = normalizeModelProviderRouting({
      "anthropic/claude-sonnet-4": { order: [" Anthropic ", "anthropic", "Google"], allowFallbacks: false },
      "*": { order: ["deepinfra"], allowFallbacks: true },
      "empty/route": { order: ["  "], allowFallbacks: true },
    });

    assert.deepEqual(Object.keys(routing).sort(), ["*", "anthropic/claude-sonnet-4"]);
    assert.deepEqual(routing["anthropic/claude-sonnet-4"], {
      order: ["anthropic", "google"],
      allowFallbacks: false,
    });

    const provider = makeProvider({ modelProviderRouting: routing });
    assert.deepEqual(resolveModelProviderRouting(provider, "anthropic/claude-sonnet-4"), {
      order: ["anthropic", "google"],
      allowFallbacks: false,
    });
    assert.deepEqual(resolveModelProviderRouting(provider, "openai/gpt-6.1-sol"), {
      order: ["deepinfra"],
      allowFallbacks: true,
    });

    const plain = makeProvider({
      displayName: "Plain Gateway",
      baseUrl: "https://plain.example.com/v1",
      modelProviderRouting: routing,
    });
    assert.equal(isOpenRouterProvider(plain), false);
    assert.equal(resolveModelProviderRouting(plain, "anthropic/claude-sonnet-4"), null);
  });

  it("sends the provider object only for OpenRouter chat completions", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = await listenHttp(
      http.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          bodies.push(JSON.parse(body) as Record<string, unknown>);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
          );
        });
      }),
    );

    const client = createFetchOpenAiClient();
    try {
      await client.streamChatCompletion({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiMode: "chat-completions",
        model: "anthropic/claude-sonnet-4",
        messages: [{ role: "user", content: "hi" }],
        providerRouting: { order: ["anthropic"], allowFallbacks: false },
      });

      await client.streamChatCompletion({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiMode: "chat-completions",
        model: "plain-model",
        messages: [{ role: "user", content: "hi" }],
      });

      assert.deepEqual(bodies[0]?.provider, { order: ["anthropic"], allow_fallbacks: false });
      assert.equal("provider" in (bodies[1] ?? {}), false);
    } finally {
      await closeHttp(server.server);
    }
  });

  it("passes the configured route from provider config into a bridge turn", async () => {
    const dataDir = makeTempDir("cp-or-data-");
    const workDir = makeTempDir("cp-or-cwd-");
    const bodies: Array<Record<string, unknown>> = [];

    const server = await listenHttp(
      http.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          bodies.push(JSON.parse(body) as Record<string, unknown>);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "done" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            }),
          );
        });
      }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();

    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    await store.createProvider({
      id: "openrouter-gw",
      displayName: "OpenRouter Gateway",
      baseUrl,
      apiMode: "chat-completions",
      apiKey: "sk-or-test",
      defaultModel: "anthropic/claude-sonnet-4",
      discoverModels: false,
      modelProviderRouting: {
        "anthropic/claude-sonnet-4": { order: ["anthropic"], allowFallbacks: false },
      },
    });
    await store.createProvider({
      id: "plain-gw",
      displayName: "Plain Gateway",
      baseUrl,
      apiMode: "chat-completions",
      apiKey: "sk-plain",
      defaultModel: "plain-model",
      discoverModels: false,
      modelProviderRouting: {
        "plain-model": { order: ["anthropic"], allowFallbacks: false },
      },
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      for (const [index, providerId] of ["openrouter-gw", "plain-gw"].entries()) {
        const threadId = `thr_or_${index}`;
        const base = 10 + index * 10;
        client.sendRequest(base, "thread/start", {
          threadId,
          cwd: workDir,
          instructionMode: "replace",
          options: {
            ...fullPerm,
            providerOptions: { providerId },
          },
        });
        const startRes = await client.waitForResponse(base);
        const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

        client.sendRequest(base + 1, "turn/start", {
          threadId,
          providerThreadId: pt,
          clientRequestId: `creq_abcdefgh${index === 0 ? "ij" : "ik"}`,
          input: [{ type: "text", text: "ping" }],
          options: {
            ...fullPerm,
            providerOptions: { providerId },
          },
        });
        const turnRes = await client.waitForResponse(base + 1);
        assert.equal(turnRes.error, undefined);
        await client.waitForTurnCompleted(index + 1);
      }

      assert.equal(bodies.length, 2);
      assert.deepEqual(bodies[0]?.provider, { order: ["anthropic"], allow_fallbacks: false });
      assert.equal("provider" in (bodies[1] ?? {}), false);
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("persists routes through the store and keeps old configs valid", async () => {
    const dataDir = makeTempDir("cp-or-store-");
    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();

    await store.createProvider({
      id: "openrouter",
      displayName: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-test",
      defaultModel: "anthropic/claude-sonnet-4",
      modelProviderRouting: {
        "anthropic/claude-sonnet-4": { order: ["Anthropic"], allowFallbacks: false },
      },
    });

    let view = store.toProviderView(store.getProvider("openrouter")!);
    assert.deepEqual(view.modelProviderRouting, {
      "anthropic/claude-sonnet-4": { order: ["anthropic"], allowFallbacks: false },
    });

    const updated = await store.updateProvider("openrouter", {
      modelProviderRouting: { "*": { order: ["google"], allowFallbacks: true } },
    });
    view = store.toProviderView(updated!);
    assert.deepEqual(view.modelProviderRouting, {
      "*": { order: ["google"], allowFallbacks: true },
    });

    const legacy = JSON.parse(
      JSON.stringify({ ...store.getProvider("openrouter")!, modelProviderRouting: undefined }),
    );
    delete legacy.modelProviderRouting;
    const parsed = persistedPluginStateSchema.parse({
      version: 1,
      providers: [legacy],
      proxies: [],
    });
    assert.deepEqual(parsed.providers[0]!.modelProviderRouting, {});

    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
