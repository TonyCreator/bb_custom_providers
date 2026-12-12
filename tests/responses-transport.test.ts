// TypeScript | tests/responses-transport.test.ts | Responses API transport: Codex/OpenCode client profiles, payload conversion, and SSE parsing

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import { PluginStore } from "../src/server/store.ts";
import { readBridgeConfig } from "../src/shared/bridge-storage.ts";
import { apiModeInputSchema } from "../src/shared/schemas.ts";
import {
  buildClientProfileHeaders,
  createFetchOpenAiClient,
  toResponsesInput,
  type OpenAiChatMessage,
} from "../src/shared/openai-client.ts";

interface JsonRpcOutMessage {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface CapturedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-responses-test-"));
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

function sseEvent(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

/** Mock gateway: /v1/models plus /v1/responses that answers with text or a tool call. */
function createMockResponsesServer(opts: {
  requests: CapturedRequest[];
  mode: "text" | "tool";
  replyText?: string;
}) {
  return http.createServer((req, res) => {
    const url = String(req.url ?? "");
    if (req.method === "GET" && url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "gpt-6.1-sol", object: "model", owned_by: "openai" }],
          object: "list",
        }),
      );
      return;
    }

    if (req.method === "POST" && url === "/v1/responses") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        opts.requests.push({
          url,
          headers: req.headers,
          body: JSON.parse(body) as Record<string, unknown>,
        });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });

        if (opts.mode === "tool") {
          res.write(
            sseEvent("response.output_item.added", {
              sequence_number: 2,
              output_index: 0,
              item: {
                type: "function_call",
                id: "fc_1",
                call_id: "call_1",
                name: "read_file",
                arguments: "",
                status: "in_progress",
              },
            }),
          );
          res.write(
            sseEvent("response.function_call_arguments.delta", {
              sequence_number: 3,
              item_id: "fc_1",
              output_index: 0,
              delta: '{"path":',
            }),
          );
          res.write(
            sseEvent("response.function_call_arguments.delta", {
              sequence_number: 4,
              item_id: "fc_1",
              output_index: 0,
              delta: '"/tmp/a.txt"}',
            }),
          );
          res.write(
            sseEvent("response.function_call_arguments.done", {
              sequence_number: 5,
              item_id: "fc_1",
              output_index: 0,
              arguments: '{"path":"/tmp/a.txt"}',
            }),
          );
          res.write(
            sseEvent("response.output_item.done", {
              sequence_number: 6,
              output_index: 0,
              item: {
                type: "function_call",
                id: "fc_1",
                call_id: "call_1",
                name: "read_file",
                arguments: '{"path":"/tmp/a.txt"}',
                status: "completed",
              },
            }),
          );
          res.write(
            sseEvent("response.completed", {
              sequence_number: 7,
              response: {
                id: "resp_1",
                status: "completed",
                usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
              },
            }),
          );
          res.end();
          return;
        }

        const text = opts.replyText ?? "PONG";
        res.write(
          sseEvent("response.output_item.added", {
            sequence_number: 2,
            output_index: 0,
            item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] },
          }),
        );
        for (const chunk of [text.slice(0, 1), text.slice(1)]) {
          res.write(
            sseEvent("response.output_text.delta", {
              sequence_number: 3,
              item_id: "msg_1",
              output_index: 0,
              content_index: 0,
              delta: chunk,
            }),
          );
        }
        res.write(
          sseEvent("response.completed", {
            sequence_number: 4,
            response: {
              id: "resp_1",
              status: "completed",
              usage: {
                input_tokens: 20,
                output_tokens: 3,
                total_tokens: 23,
                input_tokens_details: { cached_tokens: 8 },
              },
            },
          }),
        );
        res.end();
      });
      return;
    }

    res.writeHead(404);
    res.end();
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

describe("Responses API transport", () => {
  it("converts chat history into Responses input items and instructions", () => {
    const messages: OpenAiChatMessage[] = [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "Read /tmp/a.txt" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"/tmp/a.txt"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "hello" },
    ];

    const converted = toResponsesInput(messages);

    assert.equal(converted.instructions, "You are a helpful assistant.");
    assert.deepEqual(converted.input, [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Read /tmp/a.txt" }],
      },
      { type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"/tmp/a.txt"}' },
      { type: "function_call_output", call_id: "call_1", output: "hello" },
    ]);
  });

  it("adds Codex and OpenCode client headers only for the matching profile", () => {
    assert.deepEqual(buildClientProfileHeaders("generic", "thr_1"), {});

    const codex = buildClientProfileHeaders("codex", "thr_1");
    assert.equal(codex.originator, "codex_cli_rs");
    assert.equal(codex.session_id, "thr_1");
    assert.ok(codex.version);
    assert.ok(String(codex["User-Agent"]).startsWith("codex_cli_rs/"));

    const opencode = buildClientProfileHeaders("opencode", "thr_1");
    assert.equal(opencode.originator, "opencode");
    assert.ok(String(opencode["User-Agent"]).startsWith("opencode/"));
    assert.equal(opencode.session_id, "thr_1");
  });

  it("parses streamed function calls from /responses into tool calls", async () => {
    const requests: CapturedRequest[] = [];
    const server = await listenHttp(
      createMockResponsesServer({ requests, mode: "tool" }),
    );

    try {
      const client = createFetchOpenAiClient();
      const result = await client.streamChatCompletion({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: "key-1",
        model: "gpt-6.1-sol",
        apiMode: "responses",
        clientProfile: "codex",
        sessionId: "thr_abc",
        messages: [
          { role: "system", content: "You are a helpful assistant." },
          { role: "user", content: "Read /tmp/a.txt" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "read_file",
              description: "Read a file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            },
          },
        ],
      });

      assert.equal(requests.length, 1);
      const captured = requests[0]!;
      assert.equal(captured.url, "/v1/responses");
      assert.equal(captured.headers.originator, "codex_cli_rs");
      assert.equal(captured.headers.session_id, "thr_abc");
      assert.equal(captured.body.stream, true);
      assert.equal(captured.body.store, false);
      assert.equal(captured.body.instructions, "You are a helpful assistant.");
      assert.deepEqual(captured.body.tools, [
        {
          type: "function",
          name: "read_file",
          description: "Read a file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ]);

      assert.deepEqual(result.toolCalls, [
        {
          id: "call_1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"/tmp/a.txt"}' },
        },
      ]);
      assert.equal(result.text, "");
      assert.equal(result.usage?.inputTokens, 12);
    } finally {
      await closeHttp(server.server);
    }
  });

  it("streams assistant text and usage through the bridge for a responses-mode provider", async () => {
    const tmp = makeTempDir();
    const requests: CapturedRequest[] = [];
    const server = await listenHttp(
      createMockResponsesServer({ requests, mode: "text", replyText: "PONG" }),
    );

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir: tmp });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();

    const provider = await store.createProvider({
      id: "lamer",
      displayName: "lamer",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "key-1",
      defaultModel: "gpt-6.1-sol",
      apiMode: "responses",
      clientProfile: "codex",
    });
    assert.equal(provider.apiMode, "responses");
    assert.equal(provider.clientProfile, "codex");

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    const fullPerm = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };

    try {
      client.sendRequest(1, "initialize", {
        protocolVersion: 1,
        grammarVersions: [3, 3],
        client: { name: "bb", version: "0.0.0-test" },
      });
      await client.waitForResponse(1);

      client.sendRequest(2, "thread/start", {
        threadId: "thr_resp",
        cwd: tmp,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          providerOptions: { providerId: "lamer" },
        },
      });
      const started = await client.waitForResponse(2);
      const providerThreadId = (started.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(3, "turn/start", {
        threadId: "thr_resp",
        providerThreadId,
        clientRequestId: "creq_23456789aa",
        input: [{ type: "text", text: "Say PONG" }],
        options: {
          ...fullPerm,
          model: "gpt-6.1-sol",
          providerOptions: { providerId: "lamer" },
        },
      });
      await client.waitForResponse(3);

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

      assert.ok(JSON.stringify(client.messages).includes("PONG"));
      assert.equal(requests.length, 1);
      assert.equal(requests[0]!.url, "/v1/responses");
      assert.equal(requests[0]!.headers.originator, "codex_cli_rs");
      assert.equal(requests[0]!.headers.session_id, "thr_resp");
      assert.ok(Array.isArray(requests[0]!.body.input));
      assert.ok(Array.isArray(requests[0]!.body.tools));
      assert.equal(requests[0]!.body.tool_choice, "auto");
    } finally {
      await closeHttp(server.server);
    }
  });

  it("normalizes missing or null stored apiMode and clientProfile when reading legacy bridge config", () => {
    const tmp = makeTempDir();
    try {
      const legacyConfig = {
        version: 1,
        providers: [
          {
            id: "legacy-provider",
            displayName: "Legacy",
            baseUrl: "https://api.example.com/v1",
            proxyId: null,
            defaultModel: "gpt-4o",
            requestTimeoutSec: 120,
            enabled: true,
            iconName: "cpu",
            iconColorId: null,
            apiMode: null,
            clientProfile: null,
            verification: {
              status: "unverified",
              testedAt: null,
              latencyMs: null,
              modelCount: null,
              error: null,
              cachedModels: [],
            },
            createdAt: "2026-12-06T00:00:00.000Z",
            updatedAt: "2026-12-06T00:00:00.000Z",
          },
        ],
        proxies: [],
      };
      fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify(legacyConfig, null, 2), "utf8");
      const parsed = readBridgeConfig(tmp);
      assert.ok(parsed);
      assert.equal(parsed.providers[0]!.apiMode, "chat-completions");
      assert.equal(parsed.providers[0]!.clientProfile, "generic");
      assert.equal(apiModeInputSchema.safeParse(null).success, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
