// TypeScript | tests/model-context-windows.test.ts | Tests for per-model context window persistence across sessions

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import { PluginStore } from "../src/server/store.ts";
import {
  modelContextWindowsPath,
  readModelContextWindows,
  writeModelContextWindow,
} from "../src/shared/model-context-windows.ts";

type BridgeModule = { createCustomProvidersBridge: typeof createCustomProvidersBridge };

/** A fresh module instance gives fresh module-level caches, like a new worker. */
async function freshBridgeModule(tag: string): Promise<BridgeModule> {
  const specifier = `../src/bridge/bridge.ts?fresh=${tag}`;
  return (await import(specifier)) as BridgeModule;
}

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

function createBridgeClient(bridgeModule: BridgeModule, bridgeDataDir: string) {
  const messages: JsonRpcOutMessage[] = [];
  const bridge = bridgeModule.createCustomProvidersBridge({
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

  const deltas = () =>
    messages
      .filter((m) => m.method === "thread/delta")
      .flatMap((m) => (m.params as { deltas: Array<Record<string, unknown>> }).deltas);

  const waitForTurnCompleted = async (timeoutMs = 5000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (deltas().some((d) => d.kind === "turn.boundary" && d.status === "completed")) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("Timed out waiting for turn completed");
  };

  const lastModelContextWindow = () =>
    (deltas().filter((d) => d.kind === "usage").at(-1) as
      | { modelContextWindow: number | null }
      | undefined)?.modelContextWindow ?? null;

  return {
    bridge,
    sendRequest,
    waitForResponse,
    waitForTurnCompleted,
    lastModelContextWindow,
    dispose: () => bridge.dispose(),
  };
}

const fullPerm = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
};

function createMutableServer(state: {
  seen: string[];
  window: number | null;
  failModels: boolean;
}): http.Server {
  return http.createServer((req, res) => {
    state.seen.push(`${req.method} ${req.url}`);
    if (req.method === "GET" && req.url === "/v1/models") {
      if (state.failModels) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "model-x",
              object: "model",
              owned_by: "test",
              ...(state.window === null ? {} : { context_window: state.window }),
            },
          ],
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

describe("model context window storage", () => {
  it("keeps the stored record untouched when the size is equal", () => {
    const dataDir = makeTempDir("cp-mcw-unit-");
    try {
      assert.equal(
        writeModelContextWindow(dataDir, {
          providerId: "p",
          model: "m",
          size: 1048576,
          at: 1000,
        }),
        true,
      );
      const file = modelContextWindowsPath(dataDir);
      const firstText = fs.readFileSync(file, "utf8");
      assert.equal(readModelContextWindows(dataDir)["p:m"]?.size, 1048576);

      // Equal size: no write, no timestamp change.
      assert.equal(
        writeModelContextWindow(dataDir, {
          providerId: "p",
          model: "m",
          size: 1048576,
          at: 2000,
        }),
        false,
      );
      assert.equal(fs.readFileSync(file, "utf8"), firstText);
      assert.equal(readModelContextWindows(dataDir)["p:m"]?.at, 1000);

      // Different size: the record updates.
      assert.equal(
        writeModelContextWindow(dataDir, {
          providerId: "p",
          model: "m",
          size: 256000,
          at: 3000,
        }),
        true,
      );
      assert.equal(readModelContextWindows(dataDir)["p:m"]?.size, 256000);
      assert.equal(readModelContextWindows(dataDir)["p:m"]?.at, 3000);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("reuses the stored size across sessions and skips an unchanged write", async () => {
    const dataDir = makeTempDir("cp-mcw-data-");
    const workDir = makeTempDir("cp-mcw-cwd-");
    const state = { seen: [] as string[], window: 500000 as number | null, failModels: false };
    const server = await listenHttp(createMutableServer(state));

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "ctx-persist-provider",
      displayName: "Persist Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "sk-persist",
      contextWindow: null,
    });

    const file = modelContextWindowsPath(store.bridgeDataDir);

    const runSession = async (tag: string, threadId: string): Promise<number | null> => {
      const module = await freshBridgeModule(tag);
      const client = createBridgeClient(module, store.bridgeDataDir);
      try {
        client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
        await client.waitForResponse(1);
        client.sendRequest(2, "thread/start", {
          threadId,
          cwd: workDir,
          instructionMode: "replace",
          options: {
            ...fullPerm,
            model: "model-x",
            providerOptions: { providerId: "ctx-persist-provider" },
          },
        });
        const startRes = await client.waitForResponse(2);
        const providerThreadId = (startRes.result as { providerThreadId: string }).providerThreadId;
        client.sendRequest(3, "turn/start", {
          threadId,
          providerThreadId,
          clientRequestId: "creq_persistabc",
          input: [{ type: "text", text: "Hi" }],
          options: {
            ...fullPerm,
            model: "model-x",
            providerOptions: { providerId: "ctx-persist-provider" },
          },
        });
        const turnRes = await client.waitForResponse(3);
        assert.equal(turnRes.error, undefined);
        await client.waitForTurnCompleted();
        return client.lastModelContextWindow();
      } finally {
        client.dispose();
      }
    };

    try {
      // Session 1: the bridge learns the size from /models and stores it.
      assert.equal(await runSession("s1", "thr_persist_1"), 500000);
      assert.equal(state.seen.filter((p) => p === "GET /v1/models").length, 1);
      const firstText = fs.readFileSync(file, "utf8");
      const firstAt = readModelContextWindows(store.bridgeDataDir)["ctx-persist-provider:model-x"]?.at;
      assert.equal(
        readModelContextWindows(store.bridgeDataDir)["ctx-persist-provider:model-x"]?.size,
        500000,
      );

      // Session 2 in a new worker: /models returns the same size, the record stays untouched.
      assert.equal(await runSession("s2", "thr_persist_2"), 500000);
      assert.equal(state.seen.filter((p) => p === "GET /v1/models").length, 2);
      assert.equal(fs.readFileSync(file, "utf8"), firstText);
      assert.equal(
        readModelContextWindows(store.bridgeDataDir)["ctx-persist-provider:model-x"]?.at,
        firstAt,
      );

      // Session 3: the gateway reports a new size, the record updates.
      state.window = 1000000;
      assert.equal(await runSession("s3", "thr_persist_3"), 1000000);
      assert.equal(
        readModelContextWindows(store.bridgeDataDir)["ctx-persist-provider:model-x"]?.size,
        1000000,
      );
      assert.notEqual(fs.readFileSync(file, "utf8"), firstText);

      // Session 4: /models fails, the stored size stays as the fallback.
      state.failModels = true;
      assert.equal(await runSession("s4", "thr_persist_4"), 1000000);
      assert.equal(
        readModelContextWindows(store.bridgeDataDir)["ctx-persist-provider:model-x"]?.size,
        1000000,
      );
    } finally {
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
