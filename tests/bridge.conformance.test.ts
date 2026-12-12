// TypeScript | tests/bridge.conformance.test.ts | Provider Bridge SDK conformance suite and lifecycle/tool tests

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { BRIDGE_JSON_RPC_ERRORS } from "@get-bb/plugin-sdk/provider-bridge";
import {
  experimental_formatConformanceReport,
  experimental_runBridgeConformance,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import { PluginStore } from "../src/server/store.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";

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

  const takeMessages = () => messages.splice(0, messages.length);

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

  return { bridge, messages, takeMessages, sendRequest, waitForResponse };
}

function messageContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === "object" && "type" in part) {
          const rec = part as { type?: unknown; text?: unknown };
          if (rec.type === "text" && typeof rec.text === "string") return rec.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function createScriptedOpenAiServer(options?: {
  onChatRequest?: (payload: {
    messages: Array<{ role: string; content: unknown; name?: string }>;
  }) => void;
}): http.Server {
  return http.createServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-llm-1", context_length: 128000 }] }));
      return;
    }

    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as {
          messages: Array<{ role: string; content: unknown; name?: string }>;
        };
        options?.onChatRequest?.(parsed);
        const lastMsg = parsed.messages[parsed.messages.length - 1];
        const lastMsgText = messageContentToText(lastMsg?.content);
        const allUserText = parsed.messages
          .filter((m) => m.role === "user")
          .map((m) => messageContentToText(m.content))
          .join("\n");

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });

        const sendSse = (obj: unknown) => {
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        };

        // Slow interruptible stream
        if (lastMsg?.role === "user" && lastMsgText.includes("SLOW_STREAM")) {
          sendSse({
            id: "slow-1",
            choices: [{ index: 0, delta: { content: "Starting slow response... " } }],
          });
          const interval = setInterval(() => {
            if (!res.writableEnded) {
              sendSse({
                id: "slow-1",
                choices: [{ index: 0, delta: { content: "tick " } }],
              });
            }
          }, 100);
          req.on("close", () => clearInterval(interval));
          res.on("close", () => clearInterval(interval));
          return;
        }

        // Built-in write_file tool test
        if (lastMsg?.role === "user" && lastMsgText.includes("USE_WRITE_FILE")) {
          sendSse({
            id: "tool-1",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_write_1",
                      type: "function",
                      function: {
                        name: "write_file",
                        arguments: JSON.stringify({ path: "hello.txt", content: "world" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          });
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Built-in read_file + bash tool test
        if (lastMsg?.role === "user" && lastMsgText.includes("USE_READ_AND_BASH")) {
          sendSse({
            id: "tool-2",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_1",
                      type: "function",
                      function: {
                        name: "read_file",
                        arguments: JSON.stringify({ path: "hello.txt" }),
                      },
                    },
                    {
                      index: 1,
                      id: "call_bash_1",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "echo BASH_OK" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          });
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Dynamic tool forwarding test
        if (lastMsg?.role === "user" && lastMsgText.includes("USE_DYNAMIC_TOOL")) {
          sendSse({
            id: "dyn-1",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_dyn_1",
                      type: "function",
                      function: {
                        name: "lookup_ticket",
                        arguments: JSON.stringify({ ticketId: "BB-42" }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          });
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Follow-up after tool result
        if (lastMsg?.role === "tool") {
          sendSse({
            id: "after-tool",
            choices: [
              {
                index: 0,
                delta: { content: `TOOL_RESULT(${lastMsg.name}): ${lastMsg.content}` },
              },
            ],
          });
          sendSse({
            id: "after-tool",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          });
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }

        // Delayed fast response for testing turn/steer delivery
        if (lastMsg?.role === "user" && lastMsgText.includes("DELAYED_FAST")) {
          sendSse({
            id: "delayed-1",
            choices: [{ index: 0, delta: { content: "First part" } }],
          });
          setTimeout(() => {
            if (!res.writableEnded) {
              sendSse({
                id: "delayed-1",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              });
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 80);
          return;
        }

        // Default fast streaming response with reasoning + history count
        const userTurnCount = parsed.messages.filter((m) => m.role === "user").length;
        sendSse({
          id: "fast-1",
          choices: [{ index: 0, delta: { reasoning_content: "Thinking briefly." } }],
        });
        sendSse({
          id: "fast-1",
          choices: [
            {
              index: 0,
              delta: {
                content: `Reply #${userTurnCount}: ${allUserText.slice(-80)}`,
              },
            },
          ],
        });
        sendSse({
          id: "fast-1",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });
}

async function waitForDeltaMatch(
  getMessages: () => Array<{ method?: string; params?: unknown }>,
  predicate: (msg: { method?: string; params?: unknown }) => boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getMessages().some(predicate)) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for expected bridge notification.");
}

describe("Provider Bridge conformance and session lifecycle", () => {
  it("passes official experimental_runBridgeConformance suite", async () => {
    const dataDir = makeTempDir("cp-conf-data-");
    const workDir = makeTempDir("cp-conf-cwd-");
    const server = await listenHttp(createScriptedOpenAiServer());

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "mock-provider",
      displayName: "Mock Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "mock-key",
      defaultModel: "mock-llm-1",
    });

    const outQueue: unknown[] = [];
    const bridge = createCustomProvidersBridge({
      getBridgeDataDir: () => store.bridgeDataDir,
      write(line: string) {
        const trimmed = line.trim();
        if (trimmed) {
          outQueue.push(JSON.parse(trimmed));
        }
      },
    });

    try {
      const report = await experimental_runBridgeConformance({
        providerId: "mock-provider",
        timeoutMs: 10_000,
        transport: {
          send(line: string) {
            bridge.handleLine(line);
          },
          takeMessages() {
            return outQueue.splice(0, outQueue.length);
          },
          close() {
            bridge.dispose();
          },
        },
        session: {
          cwd: workDir,
          promptInput: [{ type: "text", text: "Hello from conformance", mentions: [] }],
          zeroWorkPromptInput: [{ type: "text", text: "Reply OK", mentions: [] }],
          interruptiblePromptInput: [{ type: "text", text: "SLOW_STREAM please", mentions: [] }],
          options: {
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
            model: "mock-llm-1",
            providerOptions: { providerId: "mock-provider" },
          },
          icons: {
            pluginId: "custom-providers",
            names: [...ICON_NAMES],
          },
        },
      });

      assert.equal(
        report.passed,
        true,
        `Bridge conformance failed:\n${experimental_formatConformanceReport(report)}`,
      );
    } finally {
      bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("supports thread/resume, thread/fork, thread/stop (interrupt & release), workspace tools with plan mode, and dynamicTools forwarding", async () => {
    const dataDir = makeTempDir("cp-life-data-");
    const workDir = makeTempDir("cp-life-cwd-");
    const server = await listenHttp(createScriptedOpenAiServer());

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    await store.createProvider({
      id: "mock-provider",
      displayName: "Mock Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "mock-key",
      defaultModel: "mock-llm-1",
    });

    const client = createInProcessBridgeClient(store.bridgeDataDir);

    const fullPerm = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      // 0. model/list returns both models and selectedOnlyModels array expected by BB host-daemon
      client.sendRequest(100, "model/list", {
        providerOptions: { providerId: "mock-provider" },
      });
      const modelListRes = await client.waitForResponse(100);
      const modelListResult = modelListRes.result as {
        models: Array<{ id: string }>;
        selectedOnlyModels: unknown;
      };
      assert.deepEqual(modelListResult.selectedOnlyModels, []);
      assert.deepEqual(
        modelListResult.models.map((m) => m.id),
        ["mock-llm-1"],
      );

      // 1. Start thread & complete turn 1
      client.sendRequest(2, "thread/start", {
        threadId: "thr_1",
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const startRes = await client.waitForResponse(2);
      const pt1 = (startRes.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(3, "turn/start", {
        threadId: "thr_1",
        providerThreadId: pt1,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "First message" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(3);
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes('"status":"completed"'),
      );
      client.takeMessages();

      // 2. Release & resume from disk
      client.sendRequest(4, "thread/stop", {
        threadId: "thr_1",
        providerThreadId: pt1,
        activeTurnId: null,
        intent: "release",
      });
      await client.waitForResponse(4);

      client.sendRequest(5, "thread/resume", {
        threadId: "thr_1",
        providerThreadId: pt1,
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const resumeRes = await client.waitForResponse(5);
      assert.equal((resumeRes.result as { providerThreadId: string }).providerThreadId, pt1);

      // Missing session on resume -> SESSION_NOT_RESTORABLE + restartRecommended
      client.sendRequest(6, "thread/resume", {
        threadId: "thr_missing",
        providerThreadId: "cp_nonexistent1234",
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const missingRes = await client.waitForResponse(6);
      assert.equal(missingRes.error?.code, BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE);
      assert.equal(
        (missingRes.error?.data as { recovery?: { kind?: string } })?.recovery?.kind,
        "restartRecommended",
      );

      // 3. Fork thread -> deep clones history and preserves providerId
      client.sendRequest(7, "thread/fork", {
        threadId: "thr_fork",
        sourceProviderThreadId: pt1,
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const forkRes = await client.waitForResponse(7);
      const ptFork = (forkRes.result as { providerThreadId: string }).providerThreadId;
      assert.notEqual(ptFork, pt1);

      client.takeMessages();
      client.sendRequest(8, "turn/start", {
        threadId: "thr_fork",
        providerThreadId: ptFork,
        clientRequestId: "creq_23456789ac",
        input: [{ type: "text", text: "Second message in fork" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(8);
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.ok(JSON.stringify(client.messages).includes("Reply #2:"));

      // 4. thread/stop interrupt on SLOW_STREAM emits interrupted boundary
      client.takeMessages();
      client.sendRequest(9, "turn/start", {
        threadId: "thr_1",
        providerThreadId: pt1,
        clientRequestId: "creq_23456789ad",
        input: [{ type: "text", text: "SLOW_STREAM now" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(9);
      await waitForDeltaMatch(
        () => client.messages,
        (m) =>
          m.method === "thread/delta" &&
          JSON.stringify(m.params).includes("Starting slow response"),
      );

      client.sendRequest(10, "thread/stop", {
        threadId: "thr_1",
        providerThreadId: pt1,
        activeTurnId: null,
        intent: "interrupt",
      });
      await client.waitForResponse(10);
      assert.ok(
        JSON.stringify(client.messages).includes('"status":"interrupted"'),
        "Expected interrupted turn boundary",
      );

      // 5. Built-in write_file works in normal mode, blocked in plan mode
      client.takeMessages();
      client.sendRequest(11, "turn/start", {
        threadId: "thr_1",
        providerThreadId: pt1,
        clientRequestId: "creq_23456789ae",
        input: [{ type: "text", text: "USE_WRITE_FILE" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(11);
      await waitForDeltaMatch(
        () => client.messages,
        (m) =>
          m.method === "thread/delta" &&
          JSON.stringify(m.params).includes('"kind":"turn.boundary"') &&
          JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.equal(fs.readFileSync(path.join(workDir, "hello.txt"), "utf8"), "world");

      // Built-in read_file + bash execution
      client.takeMessages();
      client.sendRequest(111, "turn/start", {
        threadId: "thr_1",
        providerThreadId: pt1,
        clientRequestId: "creq_23456789ah",
        input: [{ type: "text", text: "USE_READ_AND_BASH" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(111);
      await waitForDeltaMatch(
        () => client.messages,
        (m) =>
          m.method === "thread/delta" &&
          JSON.stringify(m.params).includes('"kind":"turn.boundary"') &&
          JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.ok(JSON.stringify(client.messages).includes("BASH_OK"));

      // disallowedTools enforcement on bash
      client.sendRequest(112, "thread/start", {
        threadId: "thr_disallow",
        cwd: workDir,
        instructionMode: "replace",
        disallowedTools: ["bash"],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const disallowStart = await client.waitForResponse(112);
      const ptDisallow = (disallowStart.result as { providerThreadId: string }).providerThreadId;
      client.takeMessages();
      client.sendRequest(113, "turn/start", {
        threadId: "thr_disallow",
        providerThreadId: ptDisallow,
        clientRequestId: "creq_23456789aj",
        input: [{ type: "text", text: "USE_READ_AND_BASH" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(113);
      await waitForDeltaMatch(
        () => client.messages,
        (m) =>
          m.method === "thread/delta" &&
          JSON.stringify(m.params).includes('"kind":"turn.boundary"') &&
          JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.ok(JSON.stringify(client.messages).includes("disallowed"));

      // Plan mode blocks write_file
      fs.unlinkSync(path.join(workDir, "hello.txt"));
      client.takeMessages();
      client.sendRequest(12, "turn/start", {
        threadId: "thr_1",
        providerThreadId: pt1,
        clientRequestId: "creq_23456789af",
        input: [{ type: "text", text: "USE_WRITE_FILE" }],
        options: {
          ...fullPerm,
          model: "mock-llm-1",
          promptMode: "plan",
          providerOptions: { providerId: "mock-provider", plan: true },
        },
      });
      await client.waitForResponse(12);
      await waitForDeltaMatch(
        () => client.messages,
        (m) =>
          m.method === "thread/delta" &&
          JSON.stringify(m.params).includes('"kind":"turn.boundary"') &&
          JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.equal(fs.existsSync(path.join(workDir, "hello.txt")), false);
      assert.ok(JSON.stringify(client.messages).includes("disabled in plan mode"));

      // 6. Dynamic tool forwarding via inbound item/tool/call
      client.sendRequest(13, "thread/start", {
        threadId: "thr_dyn",
        cwd: workDir,
        instructionMode: "replace",
        dynamicTools: [
          {
            name: "lookup_ticket",
            description: "Look up a ticket by ID",
            inputSchema: { type: "object", properties: { ticketId: { type: "string" } } },
          },
        ],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const dynStart = await client.waitForResponse(13);
      const ptDyn = (dynStart.result as { providerThreadId: string }).providerThreadId;

      client.takeMessages();
      client.sendRequest(14, "turn/start", {
        threadId: "thr_dyn",
        providerThreadId: ptDyn,
        clientRequestId: "creq_23456789ag",
        input: [{ type: "text", text: "USE_DYNAMIC_TOOL" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      await client.waitForResponse(14);

      // Wait for bridge to send inbound item/tool/call request to host
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "item/tool/call",
      );
      const toolReq = client.messages.find((m) => m.method === "item/tool/call")!;
      assert.ok(toolReq.id !== undefined);

      // Host replies with BB wire format for item/tool/call JSON-RPC response
      client.bridge.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: toolReq.id,
          result: {
            contentItems: [{ type: "inputText", text: "Ticket BB-42 is OPEN" }],
            success: true,
          },
        }),
      );

      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes('"status":"completed"'),
      );
      assert.ok(JSON.stringify(client.messages).includes("Ticket BB-42 is OPEN"));
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("streams image and localImage attachments in turn/start and turn/steer as OpenAI image_url parts", async () => {
    const dataDir = makeTempDir("cp-img-data-");
    const workDir = makeTempDir("cp-img-cwd-");
    const capturedPayloads: Array<{
      messages: Array<{ role: string; content: unknown }>;
    }> = [];
    const server = await listenHttp(
      createScriptedOpenAiServer({
        onChatRequest(payload) {
          capturedPayloads.push(payload);
        },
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
      id: "mock-provider",
      displayName: "Mock Provider",
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "mock-key",
      defaultModel: "mock-llm-1",
    });

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const absPngPath = path.join(workDir, "shot.png");
    const relJpgName = "photo.jpg";
    fs.writeFileSync(absPngPath, pngBytes);
    fs.writeFileSync(path.join(workDir, relJpgName), jpgBytes);

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    const fullPerm = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };

    try {
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      client.sendRequest(2, "thread/start", {
        threadId: "thr_img",
        cwd: workDir,
        instructionMode: "replace",
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const startRes = await client.waitForResponse(2);
      const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

      // 1. turn/start with text, remote image URL, absolute localImage, and relative localImage
      client.sendRequest(3, "turn/start", {
        threadId: "thr_img",
        providerThreadId: pt,
        clientRequestId: "creq_23456789ba",
        input: [
          { type: "text", text: "Describe these images" },
          { type: "image", url: "https://example.com/diagram.png" },
          { type: "localImage", path: absPngPath },
          { type: "localImage", path: relJpgName },
        ],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const turn1Res = await client.waitForResponse(3);
      assert.equal(turn1Res.error, undefined);
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes('"status":"completed"'),
      );

      assert.equal(capturedPayloads.length, 1);
      assert.deepEqual(capturedPayloads[0]!.messages[0], {
        role: "user",
        content: [
          { type: "text", text: "Describe these images" },
          { type: "image_url", image_url: { url: "https://example.com/diagram.png" } },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${pngBytes.toString("base64")}` },
          },
          {
            type: "image_url",
            image_url: { url: `data:image/jpeg;base64,${jpgBytes.toString("base64")}` },
          },
        ],
      });

      // 2. turn/start with image-only input + unreadable localImage fallback
      client.takeMessages();
      client.sendRequest(4, "turn/start", {
        threadId: "thr_img",
        providerThreadId: pt,
        clientRequestId: "creq_23456789bb",
        input: [
          { type: "image", url: "https://example.com/only-img.webp" },
          { type: "localImage", path: path.join(workDir, "missing.png") },
        ],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const turn2Res = await client.waitForResponse(4);
      assert.equal(turn2Res.error, undefined);
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes('"status":"completed"'),
      );

      assert.equal(capturedPayloads.length, 2);
      const secondUserMsg = capturedPayloads[1]!.messages.at(-1);
      assert.deepEqual(secondUserMsg, {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "https://example.com/only-img.webp" } },
          {
            type: "text",
            text: `[Attached image unreadable: ${path.join(workDir, "missing.png")}]`,
          },
        ],
      });

      // 3. turn/steer with an image attachment during active turn
      client.takeMessages();
      client.sendRequest(5, "turn/start", {
        threadId: "thr_img",
        providerThreadId: pt,
        clientRequestId: "creq_23456789bc",
        input: [{ type: "text", text: "DELAYED_FAST" }],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const turn3Res = await client.waitForResponse(5);
      assert.equal(turn3Res.error, undefined);
      const turn3Id = (turn3Res.result as { providerTurnId: string }).providerTurnId;
      await waitForDeltaMatch(
        () => client.messages,
        (m) => m.method === "thread/delta" && JSON.stringify(m.params).includes("First part"),
      );

      client.sendRequest(6, "turn/steer", {
        threadId: "thr_img",
        providerThreadId: pt,
        expectedTurnId: turn3Id,
        clientRequestId: "creq_23456789bd",
        input: [
          { type: "text", text: "Check this screenshot too" },
          { type: "localImage", path: absPngPath },
        ],
        options: { ...fullPerm, model: "mock-llm-1", providerOptions: { providerId: "mock-provider" } },
      });
      const steerRes = await client.waitForResponse(6);
      assert.equal(steerRes.error, undefined);
      await waitForDeltaMatch(
        () => client.messages,
        (m) => {
          if (m.method !== "thread/delta") return false;
          const raw = JSON.stringify(m.params);
          return raw.includes('"kind":"turn.boundary"') && raw.includes('"status":"completed"');
        },
      );

      assert.equal(capturedPayloads.length, 4);
      const steeredUserMsg = capturedPayloads[3]!.messages.at(-1);
      assert.deepEqual(steeredUserMsg, {
        role: "user",
        content: [
          { type: "text", text: "Check this screenshot too" },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${pngBytes.toString("base64")}` },
          },
        ],
      });
    } finally {
      client.bridge.dispose();
      await closeHttp(server.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
