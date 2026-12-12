// TypeScript | tests/client-profile.test.ts | Tests for the Codex CLI client profile headers used by gated endpoints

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
  clientProfileSchema,
  persistedPluginStateSchema,
  type StoredProviderConfig,
} from "../src/shared/schemas.ts";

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
            JSON.stringify(m.params).includes('"status":"completed"'),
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

function createSseServer(onHeaders: (headers: http.IncomingHttpHeaders) => void): http.Server {
  return http.createServer((req, res) => {
    if (req.url !== "/v1/responses" || req.method !== "POST") {
      res.writeHead(404);
      res.end();
      return;
    }
    onHeaders(req.headers);
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      const send = (type: string, data: Record<string, unknown>) => {
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      };
      send("response.output_text.delta", { delta: "profile ok" });
      send("response.completed", {
        response: { status: "completed", usage: { input_tokens: 1, output_tokens: 1 } },
      });
      res.end();
    });
  });
}

async function runTurn(providerConfig: Partial<StoredProviderConfig>) {
  const dataDir = makeTempDir("cp-profile-data-");
  const workDir = makeTempDir("cp-profile-cwd-");
  const seen: http.IncomingHttpHeaders[] = [];
  const server = await listenHttp(createSseServer((headers) => seen.push(headers)));

  const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
  const store = new PluginStore({
    kv: bb.storage.kv,
    bbDataDir: bb.server.experimental_dataDir,
    pluginId: bb.pluginId,
  });
  await store.init();
  await store.createProvider({
    id: "gated-provider",
    displayName: "Gated Provider",
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    apiMode: "responses",
    apiKey: "sk-gated",
    defaultModel: "gpt-6.1-sol",
    discoverModels: false,
    ...providerConfig,
  });

  const client = createInProcessBridgeClient(store.bridgeDataDir);
  try {
    client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
    await client.waitForResponse(1);

    client.sendRequest(2, "thread/start", {
      threadId: "thr_profile",
      cwd: workDir,
      instructionMode: "replace",
      options: {
        ...fullPerm,
        model: "gpt-6.1-sol",
        reasoningLevel: "medium",
        providerOptions: { providerId: "gated-provider" },
      },
    });
    const startRes = await client.waitForResponse(2);
    const providerThreadId = (startRes.result as { providerThreadId: string }).providerThreadId;

    client.sendRequest(3, "turn/start", {
      threadId: "thr_profile",
      providerThreadId,
      clientRequestId: "creq_23456789aa",
      input: [{ type: "text", text: "Hello" }],
      options: {
        ...fullPerm,
        model: "gpt-6.1-sol",
        reasoningLevel: "medium",
        providerOptions: { providerId: "gated-provider" },
      },
    });
    const turnRes = await client.waitForResponse(3);
    assert.equal(turnRes.error, undefined);
    await client.waitForTurnCompleted();
  } finally {
    client.bridge.dispose();
    await closeHttp(server.server);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  return seen;
}

describe("Codex CLI client profile", () => {
  it("sends Codex CLI headers when the provider selects the codex profile", async () => {
    const seen = await runTurn({ clientProfile: "codex" });
    assert.equal(seen.length, 1);
    const headers = seen[0]!;
    assert.equal(headers.originator, "codex_cli_rs");
    assert.match(String(headers["user-agent"]), /^codex_cli_rs\/\d+\.\d+\.\d+ \(.+; .+\)$/);
    assert.equal(headers.version, "0.55.0");
    assert.equal(headers.session_id, "thr_profile");
    assert.equal(headers.authorization, "Bearer sk-gated");
  });

  it("keeps the generic profile free of Codex CLI headers", async () => {
    const seen = await runTurn({});
    assert.equal(seen.length, 1);
    const headers = seen[0]!;
    assert.equal(headers.originator, undefined);
    assert.equal(headers.session_id, undefined);
    assert.equal(headers.version, undefined);
    assert.doesNotMatch(String(headers["user-agent"] ?? ""), /codex_cli_rs/);
  });

  it("sends OpenCode headers when the provider selects the opencode profile", async () => {
    const seen = await runTurn({ clientProfile: "opencode" });
    assert.equal(seen.length, 1);
    const headers = seen[0]!;
    assert.equal(headers.originator, "opencode");
    assert.equal(headers["x-opencode-version"], "0.15.0");
    assert.match(String(headers["user-agent"]), /^opencode\/0\.15\.0 \(.+; .+\)$/);
    assert.equal(headers.session_id, "thr_profile");
    assert.equal(headers.version, undefined);
  });

  it("defaults clientProfile to generic and accepts codex for stored providers", async () => {
    assert.equal(clientProfileSchema.parse("codex"), "codex");
    assert.equal(clientProfileSchema.safeParse("cursor").success, false);
    assert.equal(clientProfileSchema.parse("opencode"), "opencode");

    const legacy = {
      version: 1 as const,
      providers: [
        {
          id: "legacy-provider",
          displayName: "Legacy",
          baseUrl: "https://api.example.com/v1",
          apiMode: "responses",
          proxyId: null,
          defaultModel: null,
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
        },
      ],
      proxies: [],
    };

    const parsed = persistedPluginStateSchema.parse(legacy);
    assert.equal(parsed.providers[0]?.clientProfile, "generic");
  });
});
