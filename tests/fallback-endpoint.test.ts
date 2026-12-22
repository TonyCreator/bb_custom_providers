// TypeScript | tests/fallback-endpoint.test.ts | Tests for fallbackBaseUrl schema, client failover, bridge, title/voice services, and test_provider RPC

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { createCustomProvidersBridge } from "../src/bridge/bridge.ts";
import type { ProviderView, TestProviderResult } from "../src/server/rpc-contract.ts";
import { PluginStore } from "../src/server/store.ts";
import { TitleServiceManager, titleServiceId } from "../src/server/title-service.ts";
import { VoiceServiceManager } from "../src/server/voice-service.ts";
import {
  resolveBridgeDataDir,
  writeBridgeConfig,
} from "../src/shared/bridge-storage.ts";
import {
  OpenAiHttpError,
  createFetchOpenAiClient,
  resolveDistinctFallbackBaseUrl,
  shouldFallbackEndpoint,
} from "../src/shared/openai-client.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import { fallbackBaseUrlSchema } from "../src/shared/schemas.ts";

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

function buildTinyWavFile(): File {
  const buf = Buffer.alloc(44 + 320);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + 320, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(320, 40);
  return new File([buf], "sample.wav", { type: "audio/wav" });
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
            (m.params as { deltas?: Array<{ kind: string; status?: string }> })
              .deltas?.some((d) => d.kind === "turn.boundary" && d.status === "completed"),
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

describe("fallbackBaseUrl schema and helper rules", () => {
  it("normalizes optional fallback URLs and rejects invalid protocols or embedded credentials", () => {
    assert.equal(fallbackBaseUrlSchema.parse(null), null);
    assert.equal(fallbackBaseUrlSchema.parse(""), null);
    assert.equal(fallbackBaseUrlSchema.parse("   "), null);
    assert.equal(
      fallbackBaseUrlSchema.parse("https://backup.example.com/v1///"),
      "https://backup.example.com/v1",
    );
    assert.throws(() => fallbackBaseUrlSchema.parse("ftp://backup.example.com/v1"));
    assert.throws(() =>
      fallbackBaseUrlSchema.parse("https://user:secret@backup.example.com/v1"),
    );

    assert.equal(
      resolveDistinctFallbackBaseUrl(
        "https://api.example.com/v1/",
        "https://api.example.com/v1",
      ),
      null,
    );
    assert.equal(
      resolveDistinctFallbackBaseUrl(
        "https://api.example.com/v1",
        "https://API.EXAMPLE.COM/v1",
      ),
      null,
    );
    assert.equal(
      resolveDistinctFallbackBaseUrl(
        "https://api.example.com:443/v1",
        "https://api.example.com/v1",
      ),
      null,
    );
    assert.equal(
      resolveDistinctFallbackBaseUrl(
        "https://api.example.com/v1",
        "https://api.example.com/v1#frag",
      ),
      null,
    );
    assert.equal(
      resolveDistinctFallbackBaseUrl(
        "https://api.example.com/v1",
        "https://backup.example.com/v1/",
      ),
      "https://backup.example.com/v1",
    );

    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(503, "down")), true);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(429, "rate limited")), true);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(408, "timeout")), true);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(401, "unauthorized")), false);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(403, "forbidden")), false);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(400, "bad request")), false);
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(404, "not found")), false);

    const timeoutErr = new Error("Request timed out");
    timeoutErr.name = "TimeoutError";
    assert.equal(shouldFallbackEndpoint(timeoutErr), true);

    const abortController = new AbortController();
    abortController.abort();
    assert.equal(shouldFallbackEndpoint(new OpenAiHttpError(503, "down"), abortController.signal), false);
  });
});

describe("OpenAiClient fallbackBaseUrl failover", () => {
  it("falls back for listModels and streamChatCompletion on 503/429/timeout and skips fallback on 401 or mid-stream failure", async () => {
    let primaryBehavior: "ok" | "503" | "429" | "401" | "timeout" | "mid-stream-error" = "503";
    let fallbackBehavior: "ok" | "502" | "401" = "ok";
    let primaryHits = 0;
    let fallbackHits = 0;

    const primary = await listenHttp(
      http.createServer((req, res) => {
        primaryHits += 1;
        if (primaryBehavior === "timeout") {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ data: [{ id: "too-late" }] }));
            }
          }, 250);
          return;
        }
        if (primaryBehavior === "503") {
          res.writeHead(503, {
            "Content-Type": "application/json",
            "x-ratelimit-limit-requests": "10",
            "x-ratelimit-remaining-requests": "0",
          });
          res.end(JSON.stringify({ error: { message: "primary unavailable" } }));
          return;
        }
        if (primaryBehavior === "429") {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "rate limited" } }));
          return;
        }
        if (primaryBehavior === "401") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "bad key" } }));
          return;
        }
        if (primaryBehavior === "mid-stream-error" && req.url === "/v1/chat/completions") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "partial " } }] })}\n\n`,
          );
          setTimeout(() => {
            res.socket?.destroy();
          }, 15);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "primary-model" }] }));
      }),
    );

    const fallback = await listenHttp(
      http.createServer((req, res) => {
        fallbackHits += 1;
        if (fallbackBehavior === "502") {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "fallback bad gateway" } }));
          return;
        }
        if (fallbackBehavior === "401") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "fallback unauthorized" } }));
          return;
        }
        if (req.url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "fallback-model" }] }));
          return;
        }
        if (req.url === "/v1/chat/completions") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "x-ratelimit-limit-requests": "100",
            "x-ratelimit-remaining-requests": "99",
          });
          res.write(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hello from fallback" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 } })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        if (req.url === "/v1/audio/transcriptions") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "fallback transcript" }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const client = createFetchOpenAiClient();
    const primaryUrl = `http://127.0.0.1:${primary.port}/v1`;
    const fallbackUrl = `http://127.0.0.1:${fallback.port}/v1`;

    try {
      // 1. listModels falls back on 503
      const fallbackEvents: Array<{ fromBaseUrl: string; toBaseUrl: string }> = [];
      const models = await client.listModels({
        baseUrl: primaryUrl,
        fallbackBaseUrl: fallbackUrl,
        onEndpointFallback: (e) => fallbackEvents.push(e),
      });
      assert.deepEqual(models.map((m) => m.id), ["fallback-model"]);
      assert.equal(fallbackEvents.length, 1);
      assert.equal(fallbackEvents[0]?.fromBaseUrl, primaryUrl);
      assert.equal(fallbackEvents[0]?.toBaseUrl, fallbackUrl);

      // 2. streamChatCompletion falls back on 503 and exposes fallback headers (not failed primary 503 headers)
      const receivedHeaders: Array<string | null> = [];
      let streamedText = "";
      const completion = await client.streamChatCompletion({
        baseUrl: primaryUrl,
        fallbackBaseUrl: fallbackUrl,
        model: "fallback-model",
        messages: [{ role: "user", content: "hi" }],
        onResponseHeaders: (h) => receivedHeaders.push(h.get("x-ratelimit-remaining-requests")),
        onEvent: (ev) => {
          if (ev.type === "text_delta") streamedText += ev.text;
        },
      });
      assert.equal(completion.text, "hello from fallback");
      assert.equal(streamedText, "hello from fallback");
      assert.deepEqual(receivedHeaders, ["99"]);

      // 3. listModels falls back on timeout
      primaryBehavior = "timeout";
      const modelsAfterTimeout = await client.listModels({
        baseUrl: primaryUrl,
        fallbackBaseUrl: fallbackUrl,
        timeoutMs: 60,
      });
      assert.deepEqual(modelsAfterTimeout.map((m) => m.id), ["fallback-model"]);

      // 4. transcribeAudio falls back on 429
      primaryBehavior = "429";
      const transcript = await client.transcribeAudio!({
        baseUrl: primaryUrl,
        fallbackBaseUrl: fallbackUrl,
        model: "whisper-1",
        audio: buildTinyWavFile(),
      });
      assert.equal(transcript, "fallback transcript");

      // 5. Does NOT fall back on 401
      primaryBehavior = "401";
      const hitsBefore401 = fallbackHits;
      await assert.rejects(
        () =>
          client.listModels({
            baseUrl: primaryUrl,
            fallbackBaseUrl: fallbackUrl,
          }),
        (err: unknown) => {
          assert.ok(err instanceof OpenAiHttpError);
          assert.equal(err.status, 401);
          return true;
        },
      );
      assert.equal(fallbackHits, hitsBefore401);

      // 6. Does NOT fall back mid-stream after partial text_delta was emitted
      primaryBehavior = "mid-stream-error";
      const hitsBeforeMidStream = fallbackHits;
      let partial = "";
      await assert.rejects(
        () =>
          client.streamChatCompletion({
            baseUrl: primaryUrl,
            fallbackBaseUrl: fallbackUrl,
            model: "m1",
            messages: [{ role: "user", content: "hi" }],
            onEvent: (ev) => {
              if (ev.type === "text_delta") partial += ev.text;
            },
          }),
      );
      assert.equal(partial, "partial ");
      assert.equal(fallbackHits, hitsBeforeMidStream);

      // 7. When both primary and fallback fail, preserves fallback OpenAiHttpError status/isAuthError and mentions both
      primaryBehavior = "503";
      fallbackBehavior = "401";
      await assert.rejects(
        () =>
          client.listModels({
            baseUrl: primaryUrl,
            fallbackBaseUrl: fallbackUrl,
          }),
        (err: unknown) => {
          assert.ok(err instanceof OpenAiHttpError);
          assert.equal(err.status, 401);
          assert.equal(err.isAuthError, true);
          assert.match(err.message, /Primary endpoint failed/i);
          assert.match(err.message, /fallback endpoint failed/i);
          return true;
        },
      );

      // 8. Deduplicates identical primary and fallback URLs
      primaryBehavior = "503";
      const hitsBeforeDedup = primaryHits;
      await assert.rejects(() =>
        client.listModels({
          baseUrl: primaryUrl,
          fallbackBaseUrl: `${primaryUrl}/`,
        }),
      );
      assert.equal(primaryHits, hitsBeforeDedup + 1);

      // 9. transcribeAudio does NOT fall back on unsupported local audio format
      const fallbackHitsBeforeBadFormat = fallbackHits;
      let badFormatFallbackEvents = 0;
      await assert.rejects(
        () =>
          client.transcribeAudio!({
            baseUrl: primaryUrl,
            fallbackBaseUrl: fallbackUrl,
            model: "whisper-1",
            audio: new File(["hello"], "notes.txt", { type: "text/plain" }),
            onEndpointFallback: () => {
              badFormatFallbackEvents += 1;
            },
          }),
        /Unsupported audio format/,
      );
      assert.equal(badFormatFallbackEvents, 0);
      assert.equal(fallbackHits, fallbackHitsBeforeBadFormat);

      // 10. streamChatCompletion still forwards primary response headers when primary fails without failover (e.g. 401)
      primaryBehavior = "401";
      const headersOn401: Array<string | null> = [];
      await assert.rejects(
        () =>
          client.streamChatCompletion({
            baseUrl: primaryUrl,
            fallbackBaseUrl: fallbackUrl,
            model: "m1",
            messages: [{ role: "user", content: "hi" }],
            onResponseHeaders: (h) => headersOn401.push(h.get("content-type")),
          }),
        (err: unknown) => err instanceof OpenAiHttpError && err.status === 401,
      );
      assert.deepEqual(headersOn401, ["application/json"]);

      // 11. transcribeAudio multimodal HTTP 200 finish_reason="length" with empty content does NOT fall back
      const lengthOnlyPrimary = await listenHttp(
        http.createServer((_req, res) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { content: "" }, finish_reason: "length" }],
            }),
          );
        }),
      );
      try {
        const fallbackHitsBeforeLength = fallbackHits;
        await assert.rejects(
          () =>
            client.transcribeAudio!({
              baseUrl: `http://127.0.0.1:${lengthOnlyPrimary.port}/v1`,
              fallbackBaseUrl: fallbackUrl,
              model: "gpt-4o-audio-preview",
              audio: buildTinyWavFile(),
            }),
          /exhausted completion tokens/,
        );
        assert.equal(fallbackHits, fallbackHitsBeforeLength);
      } finally {
        await closeHttp(lengthOnlyPrimary.server);
      }
    } finally {
      await closeHttp(primary.server);
      await closeHttp(fallback.server);
    }
  });
});

describe("RPC persistence, test_provider, bridge, title, and voice failover", () => {
  it("persists fallbackBaseUrl via RPC, migrates legacy config, and handles all test_provider fallback states", async () => {
    const tmp = makeTempDir("cp-fb-rpc-");
    const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");

    // Seed legacy config without fallbackBaseUrl
    writeBridgeConfig(bridgeDir, {
      version: 1,
      providers: [
        {
          id: "legacy-prov",
          displayName: "Legacy",
          baseUrl: "http://127.0.0.1:9/v1",
          apiMode: "chat-completions",
          clientProfile: "generic",
          proxyId: null,
          defaultModel: null,
          contextWindow: null,
          discoverModels: true,
          requestTimeoutSec: 60,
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
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      proxies: [],
    });

    let primaryStatus = 200;
    let fallbackStatus = 200;

    const primary = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/models") {
          if (primaryStatus !== 200) {
            res.writeHead(primaryStatus, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: `primary ${primaryStatus}` } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "primary-m1" }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const fallback = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/models") {
          if (fallbackStatus !== 200) {
            res.writeHead(fallbackStatus, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: `fallback ${fallbackStatus}` } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "fallback-m1" }, { id: "fallback-m2" }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    const primaryUrl = `http://127.0.0.1:${primary.port}/v1`;
    const fallbackUrl = `http://127.0.0.1:${fallback.port}/v1`;

    try {
      await plugin(bb);

      // Legacy config defaults fallbackBaseUrl to null
      const initialList = (await harness.callRpc("list_providers", null)) as {
        providers: ProviderView[];
      };
      assert.equal(initialList.providers[0]?.fallbackBaseUrl, null);

      // Create provider with fallbackBaseUrl
      const created = (await harness.callRpc("create_provider", {
        id: "dual-endpoint",
        displayName: "Dual Endpoint",
        baseUrl: `${primaryUrl}/`,
        fallbackBaseUrl: `${fallbackUrl}/`,
      })) as { provider: ProviderView };
      assert.equal(created.provider.baseUrl, primaryUrl);
      assert.equal(created.provider.fallbackBaseUrl, fallbackUrl);

      // Updating another field preserves fallbackBaseUrl
      const renamed = (await harness.callRpc("update_provider", {
        id: "dual-endpoint",
        displayName: "Dual Endpoint Renamed",
      })) as { provider: ProviderView };
      assert.equal(renamed.provider.fallbackBaseUrl, fallbackUrl);

      // test_provider: Primary OK + Fallback OK
      const testBothOk = (await harness.callRpc("test_provider", {
        id: "dual-endpoint",
      })) as TestProviderResult;
      assert.equal(testBothOk.ok, true);
      assert.equal(testBothOk.usedFallback, false);
      assert.equal(testBothOk.fallbackCheck?.ok, true);
      assert.deepEqual(testBothOk.models, ["primary-m1"]);

      // test_provider: Primary OK + Fallback 503
      fallbackStatus = 503;
      const testFallbackDown = (await harness.callRpc("test_provider", {
        id: "dual-endpoint",
      })) as TestProviderResult;
      assert.equal(testFallbackDown.ok, true);
      assert.equal(testFallbackDown.usedFallback, false);
      assert.equal(testFallbackDown.fallbackCheck?.ok, false);
      assert.equal(testFallbackDown.fallbackCheck?.status, 503);

      // test_provider: Primary 503 + Fallback OK -> succeeds via fallback
      primaryStatus = 503;
      fallbackStatus = 200;
      const testViaFallback = (await harness.callRpc("test_provider", {
        id: "dual-endpoint",
      })) as TestProviderResult;
      assert.equal(testViaFallback.ok, true);
      assert.equal(testViaFallback.usedFallback, true);
      assert.ok(testViaFallback.primaryError);
      assert.equal(testViaFallback.fallbackCheck?.ok, true);
      assert.deepEqual(testViaFallback.models, ["fallback-m1", "fallback-m2"]);
      assert.equal(testViaFallback.provider?.verification.status, "verified");

      // test_provider: Primary 401 + Fallback OK -> fails with 401 (no fallback)
      primaryStatus = 401;
      const testPrimary401 = (await harness.callRpc("test_provider", {
        id: "dual-endpoint",
      })) as TestProviderResult;
      assert.equal(testPrimary401.ok, false);
      assert.equal(testPrimary401.status, 401);
      assert.equal(testPrimary401.usedFallback, false);
      assert.equal(testPrimary401.fallbackCheck, null);

      // test_provider: Primary 503 + Fallback 502 -> fails with combined error
      primaryStatus = 503;
      fallbackStatus = 502;
      const testBothDown = (await harness.callRpc("test_provider", {
        id: "dual-endpoint",
      })) as TestProviderResult;
      assert.equal(testBothDown.ok, false);
      assert.equal(testBothDown.fallbackCheck?.ok, false);
      assert.equal(testBothDown.fallbackCheck?.status, 502);
      assert.match(testBothDown.error ?? "", /Primary endpoint failed/i);
      assert.match(testBothDown.error ?? "", /fallback endpoint failed/i);

      // Clearing fallbackBaseUrl with null/empty works
      const cleared = (await harness.callRpc("update_provider", {
        id: "dual-endpoint",
        fallbackBaseUrl: "",
      })) as { provider: ProviderView };
      assert.equal(cleared.provider.fallbackBaseUrl, null);

      // Reject identical baseUrl and fallbackBaseUrl on create_provider and update_provider
      await assert.rejects(
        () =>
          harness.callRpc("create_provider", {
            id: "dup-endpoint",
            displayName: "Dup Endpoint",
            baseUrl: primaryUrl,
            fallbackBaseUrl: `${primaryUrl}/`,
          }),
        (err: unknown) => (err as { code?: string }).code === "invalid",
      );

      await harness.callRpc("update_provider", {
        id: "dual-endpoint",
        fallbackBaseUrl: fallbackUrl,
      });

      await assert.rejects(
        () =>
          harness.callRpc("update_provider", {
            id: "dual-endpoint",
            baseUrl: fallbackUrl,
          }),
        (err: unknown) => (err as { code?: string }).code === "invalid",
      );

      // Atomic swap of baseUrl and fallbackBaseUrl succeeds
      const swapped = (await harness.callRpc("update_provider", {
        id: "dual-endpoint",
        baseUrl: fallbackUrl,
        fallbackBaseUrl: primaryUrl,
      })) as { provider: ProviderView };
      assert.equal(swapped.provider.baseUrl, fallbackUrl);
      assert.equal(swapped.provider.fallbackBaseUrl, primaryUrl);
    } finally {
      await closeHttp(primary.server);
      await closeHttp(fallback.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("routes bridge turns, model/list, title service, and voice service to fallbackBaseUrl when primary returns 503", async () => {
    const dataDir = makeTempDir("cp-fb-e2e-data-");
    const workDir = makeTempDir("cp-fb-e2e-cwd-");

    const primary = await listenHttp(
      http.createServer((_req, res) => {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "primary maintenance" } }));
      }),
    );

    const fallback = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/models" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "backup-llm", context_length: 64000 }] }));
          return;
        }
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Fallback Reply" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        if (req.url === "/v1/audio/transcriptions" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "Привет с резервного сервера" }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const registeredServices = new Map<
      string,
      {
        complete?: (prompt: string, opts: { signal: AbortSignal }) => Promise<string>;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint?: string }) => Promise<string>;
      }
    >();

    const { bb } = createFakePluginHost({ pluginId: "custom-providers", dataDir });
    (bb as unknown as { experimental_aiServices: unknown }).experimental_aiServices = {
      register(def: {
        id: string;
        complete?: (prompt: string, opts: { signal: AbortSignal }) => Promise<string>;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint?: string }) => Promise<string>;
      }) {
        registeredServices.set(def.id, def);
        return {
          dispose() {
            registeredServices.delete(def.id);
          },
        };
      },
    };

    const store = new PluginStore({
      kv: bb.storage.kv,
      bbDataDir: bb.server.experimental_dataDir,
      pluginId: bb.pluginId,
    });
    await store.init();
    const provider = await store.createProvider({
      id: "resilient-provider",
      displayName: "Resilient Provider",
      baseUrl: `http://127.0.0.1:${primary.port}/v1`,
      fallbackBaseUrl: `http://127.0.0.1:${fallback.port}/v1`,
      defaultModel: "backup-llm",
      voiceModel: "whisper-1",
      titleModel: "backup-llm",
    });

    const openAiClient = createFetchOpenAiClient();
    const titleManager = new TitleServiceManager(bb, store, openAiClient);
    const voiceManager = new VoiceServiceManager(bb, store, openAiClient);
    titleManager.syncProvider(provider);
    voiceManager.syncProvider(provider);

    const client = createInProcessBridgeClient(store.bridgeDataDir);
    try {
      // 1. Bridge model/list and turn/start succeed via fallback
      client.sendRequest(1, "initialize", { protocolVersion: 1, grammarVersions: [3, 3] });
      await client.waitForResponse(1);

      client.sendRequest(2, "model/list", {
        providerOptions: { providerId: "resilient-provider" },
      });
      const modelsRes = await client.waitForResponse(2);
      const models = (modelsRes.result as { models: Array<{ id: string }> }).models;
      assert.deepEqual(models.map((m) => m.id), ["backup-llm"]);

      client.sendRequest(3, "thread/start", {
        threadId: "thr_fb",
        cwd: workDir,
        instructionMode: "replace",
        options: {
          ...fullPerm,
          model: "backup-llm",
          providerOptions: { providerId: "resilient-provider" },
        },
      });
      const startRes = await client.waitForResponse(3);
      const pt = (startRes.result as { providerThreadId: string }).providerThreadId;

      client.sendRequest(4, "turn/start", {
        threadId: "thr_fb",
        providerThreadId: pt,
        clientRequestId: "creq_23456789fb",
        input: [{ type: "text", text: "Hello" }],
        options: {
          ...fullPerm,
          model: "backup-llm",
          providerOptions: { providerId: "resilient-provider" },
        },
      });
      const turnRes = await client.waitForResponse(4);
      assert.equal(turnRes.error, undefined);
      await client.waitForTurnCompleted();
      assert.ok(JSON.stringify(client.messages).includes("Fallback Reply"));

      // 2. Title service falls back cleanly
      const titleSvc = registeredServices.get(titleServiceId("resilient-provider"));
      assert.ok(titleSvc?.complete);
      const title = await titleSvc.complete("Write a title", {
        signal: new AbortController().signal,
      });
      assert.equal(title, "Fallback Reply");

      // 3. Voice service falls back cleanly
      const voiceSvc = registeredServices.get("resilient-provider");
      assert.ok(voiceSvc?.transcribe);
      const transcript = await voiceSvc.transcribe(buildTinyWavFile(), {
        signal: new AbortController().signal,
      });
      assert.equal(transcript, "Привет с резервного сервера");
    } finally {
      titleManager.disposeAll();
      voiceManager.disposeAll();
      client.bridge.dispose();
      await closeHttp(primary.server);
      await closeHttp(fallback.server);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
