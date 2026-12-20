// TypeScript | tests/context-window-discovery.test.ts | Tests for context window lookup on the first request of a session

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

  const deltas = () =>
    messages
      .filter((m) => m.method === "thread/delta")
      .flatMap((m) => (m.params as { deltas: Array<Record<string, unknown>> }).deltas);

  const completedTurns = () =>
    deltas().filter((d) => d.kind === "turn.boundary" && d.status === "completed").length;

  const waitForTurnCompleted = async (expected: number, timeoutMs = 5000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (completedTurns() >= expected) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("Timed out waiting for turn completed");
  };

  return { bridge, messages, sendRequest, waitForResponse, waitForTurnCompleted, deltas };
}

const fullPerm = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};

const WINDOWS: Record<string, number> = {
  "model-a": 1048576,
  "model-b": 256000,
};

function createCatalogServer(seen: string[]): http.Server {
  return http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: Object.entries(WINDOWS).map(([id, contextWindow]) => ({
            id,
            object: "model",
            owned_by: "test",
            context_window: contextWindow,
          })),
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            choices: [{ index: 0, delta: { content: "ok" } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });
}

describe("context window discovery on the first request", () => {
  it("asks /models before the first request of a session and caches the size per model", async () => {
    const dataDir = makeTempDir("cp-ctx-data-");
    const workDir = makeTempDir("cp-ctx-cwd-");
    const seen: string[] = [];
    const server = await listenHttp(createCatalogServer(seen));

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "ctx-provider",
      displayName: "Context Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "sk-ctx",
      contextWindow: null,
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);

    const runTurn = async (
      requestId: number,
      threadId: string,
      model: string,
    ): Promise<void> => {
      client.sendRequest(requestId, "thread/start", {
        threadId,
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model, providerOptions: { providerId: "ctx-provider" } },
      });
      const startRes = await client.waitForResponse(requestId);
      const providerThreadId = (startRes.result as { providerThreadId: string }).providerThreadId;
      client.sendRequest(requestId + 1, "turn/start", {
        threadId,
        providerThreadId,
        clientRequestId: `creq_abcdefghi${String(requestId).slice(-1)}`,
        input: [{ type: "text", text: "Hi" }],
        options: { ...fullPerm, model, providerOptions: { providerId: "ctx-provider" } },
      });
      const turnRes = await client.waitForResponse(requestId + 1);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted(client.deltas().filter((d) => d.kind === "turn.boundary" && d.status === "completed").length + 1);
    };

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      // First session: no model/list call happened, the bridge asks /models itself.
      await runTurn(2, "thr_ctx_a", "model-a");
      assert.deepEqual(seen, ["GET /v1/models", "POST /v1/chat/completions"]);

      const firstUsage = client
        .deltas()
        .filter((d) => d.kind === "usage")
        .at(-1) as { modelContextWindow: number | null } | undefined;
      assert.equal(firstUsage?.modelContextWindow, WINDOWS["model-a"]);
      const firstWindow = client
        .deltas()
        .filter((d) => d.kind === "contextWindow")
        .at(-1) as { size: number; used: number } | undefined;
      assert.equal(firstWindow?.size, WINDOWS["model-a"]);
      assert.equal(firstWindow?.used, 15);

      // Second turn of the same session reuses the cached size: no extra /models call.
      client.sendRequest(6, "turn/start", {
        threadId: "thr_ctx_a",
        providerThreadId: (client.messages.find((m) => m.id === 2)?.result as {
          providerThreadId: string;
        }).providerThreadId,
        clientRequestId: "creq_zzzzzzzzz2",
        input: [{ type: "text", text: "Again" }],
        options: { ...fullPerm, model: "model-a", providerOptions: { providerId: "ctx-provider" } },
      });
      const secondTurn = await client.waitForResponse(6);
      assert.equal(secondTurn.error, undefined);
      await client.waitForTurnCompleted(2);
      assert.equal(seen.filter((p) => p === "GET /v1/models").length, 1);

      // Another session with a different model resolves its own size.
      await runTurn(8, "thr_ctx_b", "model-b");
      assert.equal(seen.filter((p) => p === "GET /v1/models").length, 2);
      const secondUsage = client
        .deltas()
        .filter((d) => d.kind === "usage")
        .at(-1) as { modelContextWindow: number | null } | undefined;
      assert.equal(secondUsage?.modelContextWindow, WINDOWS["model-b"]);
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("prefers the model size from /models over the manual provider context window", async () => {
    const dataDir = makeTempDir("cp-ctx-manual-data-");
    const workDir = makeTempDir("cp-ctx-manual-cwd-");
    const seen: string[] = [];
    const server = await listenHttp(createCatalogServer(seen));
    const manualSize = 999000;

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "ctx-provider-manual",
      displayName: "Context Provider Manual",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "sk-ctx",
      contextWindow: manualSize,
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);

    const runTurn = async (
      requestId: number,
      threadId: string,
      model: string,
    ): Promise<void> => {
      client.sendRequest(requestId, "thread/start", {
        threadId,
        cwd: workDir,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model,
          providerOptions: { providerId: "ctx-provider-manual" },
        },
      });
      const startRes = await client.waitForResponse(requestId);
      const providerThreadId = (startRes.result as { providerThreadId: string }).providerThreadId;
      const completedBefore = client
        .deltas()
        .filter((d) => d.kind === "turn.boundary" && d.status === "completed").length;
      client.sendRequest(requestId + 1, "turn/start", {
        threadId,
        providerThreadId,
        clientRequestId: `creq_mmmmmmmmm${requestId === 2 ? "2" : "3"}`,
        input: [{ type: "text", text: "Hi" }],
        options: {
          ...fullPerm,
          model,
          providerOptions: { providerId: "ctx-provider-manual" },
        },
      });
      const turnRes = await client.waitForResponse(requestId + 1);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted(completedBefore + 1);
    };

    const lastModelContextWindow = () =>
      (client.deltas().filter((d) => d.kind === "usage").at(-1) as
        | { modelContextWindow: number | null }
        | undefined)?.modelContextWindow;

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      // Model present in /models: its own context size wins over the manual value.
      await runTurn(2, "thr_ctx_manual_a", "model-a");
      assert.equal(lastModelContextWindow(), WINDOWS["model-a"]);

      // Model missing from /models: the manual provider value stays as fallback.
      await runTurn(4, "thr_ctx_manual_b", "model-unknown");
      assert.equal(lastModelContextWindow(), manualSize);
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
