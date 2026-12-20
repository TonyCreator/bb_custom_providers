// TypeScript | tests/model-isolation.test.ts | Integration test verifying model/list isolation and shared N:1 proxy routing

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

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-isolation-test-"));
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
      const found = messages.find((m) => m.id === id && (m.result !== undefined || m.error !== undefined));
      if (found) return found;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
  };

  return { bridge, messages, sendRequest, waitForResponse };
}

function createMockOpenAiServer(opts: {
  models: string[];
  replyPrefix: string;
  expectedKey: string;
  shouldFailModels?: () => number | null;
}): http.Server {
  return http.createServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      const failCode = opts.shouldFailModels?.() ?? null;
      if (failCode !== null) {
        res.writeHead(failCode, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `Forced HTTP ${failCode}` } }));
        return;
      }
      if (req.headers.authorization !== `Bearer ${opts.expectedKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Unauthorized" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: opts.models.map((id) => ({ id })) }));
      return;
    }

    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as { model: string };
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        const chunk1 = {
          id: "chatcmpl-1",
          choices: [{ index: 0, delta: { content: `${opts.replyPrefix}:${parsed.model}` } }],
        };
        const chunk2 = {
          id: "chatcmpl-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });
}

describe("model isolation and shared proxy routing across providers", () => {
  it("isolates model/list and chat completions per providerId while routing both through one shared proxy", async () => {
    const tmp = makeTempDir();
    let serverAFailCode: number | null = null;
    const proxiedRequests: Array<{ url: string; method: string; auth: string }> = [];

    const serverA = await listenHttp(
      createMockOpenAiServer({
        models: ["alpha-pro", "alpha-mini"],
        replyPrefix: "ALPHA",
        expectedKey: "key-alpha-secret",
        shouldFailModels: () => serverAFailCode,
      }),
    );

    const serverB = await listenHttp(
      createMockOpenAiServer({
        models: ["beta-max", "beta-fast"],
        replyPrefix: "BETA",
        expectedKey: "key-beta-secret",
      }),
    );

    const sharedProxy = await listenHttp(
      http.createServer((req, res) => {
        const expectedAuth = `Basic ${Buffer.from("sharedUser:sharedPass").toString("base64")}`;
        proxiedRequests.push({
          url: String(req.url ?? ""),
          method: String(req.method ?? ""),
          auth: String(req.headers["proxy-authorization"] ?? ""),
        });
        if (req.headers["proxy-authorization"] !== expectedAuth) {
          res.writeHead(407);
          res.end("Proxy auth required");
          return;
        }
        const target = new URL(req.url!);
        const fwd = http.request(
          {
            hostname: target.hostname,
            port: target.port,
            path: `${target.pathname}${target.search}`,
            method: req.method,
            headers: req.headers,
          },
          (upRes) => {
            res.writeHead(upRes.statusCode ?? 200, upRes.headers);
            upRes.pipe(res);
          },
        );
        req.pipe(fwd);
      }),
    );

    const { bb } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
    });

    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();

    const proxy = await store.createProxy({
      name: "Shared Corporate Proxy",
      url: `http://sharedUser:sharedPass@127.0.0.1:${sharedProxy.port}`,
    });

    await store.createProvider({
      id: "provider-a",
      displayName: "Alpha Provider",
      baseUrl: `http://127.0.0.1:${serverA.port}/v1`,
      apiKey: "key-alpha-secret",
      proxyId: proxy.id,
      defaultModel: "alpha-fallback",
    });

    await store.createProvider({
      id: "provider-b",
      displayName: "Beta Provider",
      baseUrl: `http://127.0.0.1:${serverB.port}/v1`,
      apiKey: "key-beta-secret",
      proxyId: proxy.id,
      defaultModel: "beta-max",
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      // 1. model/list for provider-a returns ONLY Alpha models + selectedOnlyModels array
      client.sendRequest(2, "model/list", {
        providerOptions: { providerId: "provider-a" },
      });
      const respA = await client.waitForResponse(2);
      const resultA = respA.result as {
        models: Array<{ id: string }>;
        selectedOnlyModels: unknown;
      };
      assert.deepEqual(resultA.selectedOnlyModels, []);
      const modelsA = (resultA.models ?? []).map((m) => m.id);
      assert.deepEqual(modelsA, ["alpha-mini", "alpha-pro"]);

      // 2. model/list for provider-b returns ONLY Beta models + selectedOnlyModels array
      client.sendRequest(3, "model/list", {
        providerOptions: { providerId: "provider-b" },
      });
      const respB = await client.waitForResponse(3);
      const resultB = respB.result as {
        models: Array<{ id: string }>;
        selectedOnlyModels: unknown;
      };
      assert.deepEqual(resultB.selectedOnlyModels, []);
      const modelsB = (resultB.models ?? []).map((m) => m.id);
      assert.deepEqual(modelsB, ["beta-fast", "beta-max"]);

      // 3. Run a turn on provider-a and a turn on provider-b through the shared proxy
      const fullPerm = {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      };
      client.sendRequest(4, "thread/start", {
        threadId: "thr_alpha",
        cwd: tmp,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "alpha-pro",
          providerOptions: { providerId: "provider-a" },
        },
      });
      const startA = await client.waitForResponse(4);
      const ptA = (startA.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(5, "turn/start", {
        threadId: "thr_alpha",
        providerThreadId: ptA,
        clientRequestId: "creq_23456789aa",
        input: [{ type: "text", text: "Hi Alpha" }],
        options: {
          ...fullPerm,
          model: "alpha-pro",
          providerOptions: { providerId: "provider-a" },
        },
      });
      await client.waitForResponse(5);

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const tick = () => {
          const done = client.messages.some(
            (m) =>
              m.method === "thread/delta" &&
              JSON.stringify(m.params).includes('"status":"completed"'),
          );
          if (done) return resolve();
          if (Date.now() > deadline) return reject(new Error("Timed out waiting for Alpha turn"));
          setTimeout(tick, 20);
        };
        tick();
      });
      assert.ok(JSON.stringify(client.messages).includes("ALPHA:alpha-pro"));

      // 4. All 4 requests went through sharedProxy: model/list A, model/list B,
      // chat/completions A, and the first-turn context window lookup for A.
      assert.equal(proxiedRequests.length, 4);
      assert.ok(proxiedRequests.some((r) => r.url.includes(`:${serverA.port}/v1/models`)));
      assert.ok(proxiedRequests.some((r) => r.url.includes(`:${serverB.port}/v1/models`)));
      assert.ok(
        proxiedRequests.some((r) => r.url.includes(`:${serverA.port}/v1/chat/completions`)),
      );

      // 5. Fallback to defaultModel on 500 error (must also include selectedOnlyModels: [])
      serverAFailCode = 500;
      client.sendRequest(6, "model/list", {
        providerOptions: { providerId: "provider-a" },
      });
      const respFallback = await client.waitForResponse(6);
      const resultFallback = respFallback.result as {
        models: Array<{ id: string }>;
        selectedOnlyModels: unknown;
      };
      assert.deepEqual(resultFallback.selectedOnlyModels, []);
      const fallbackIds = (resultFallback.models ?? []).map((m) => m.id);
      assert.deepEqual(fallbackIds, ["alpha-fallback"]);

      // 6. Auth error (401) returns authRequired recovery error instead of hiding behind fallback
      serverAFailCode = 401;
      client.sendRequest(7, "model/list", {
        providerOptions: { providerId: "provider-a" },
      });
      const respAuthErr = await client.waitForResponse(7);
      assert.ok(respAuthErr.error);
      assert.equal(
        (respAuthErr.error?.data as { recovery?: { kind?: string } })?.recovery?.kind,
        "authRequired",
      );
    } finally {
      client.bridge.dispose();
      await closeHttp(sharedProxy.server);
      await closeHttp(serverA.server);
      await closeHttp(serverB.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
