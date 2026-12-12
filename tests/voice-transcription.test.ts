// TypeScript | tests/voice-transcription.test.ts | Tests for OpenAI-compatible voice transcription and VoiceServiceManager

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type {
  ProviderView,
  TestVoiceResult,
  VoiceStateView,
} from "../src/server/rpc-contract.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import {
  cleanTranscriptText,
  createFetchOpenAiClient,
  detectAudioFormat,
  isAudioTranscriptionsModel,
} from "../src/shared/openai-client.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-voice-test-"));
}

function listenHttp(server: http.Server): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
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

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("voice transcription helpers and client", () => {
  it("detects audio formats from MIME parameters and filenames", () => {
    assert.equal(detectAudioFormat(new File(["x"], "rec.webm", { type: "audio/webm;codecs=opus" })), "webm");
    assert.equal(detectAudioFormat(new File(["x"], "rec.ogg", { type: "audio/ogg" })), "ogg");
    assert.equal(detectAudioFormat(new File(["x"], "rec.mp4", { type: "audio/mp4" })), "mp4");
    assert.equal(detectAudioFormat(new File(["x"], "rec.m4a", { type: "" })), "mp4");
    assert.equal(detectAudioFormat(new File(["x"], "rec.bin", { type: "application/octet-stream" })), null);
  });

  it("distinguishes dedicated STT models and cleans transcript output", () => {
    assert.equal(isAudioTranscriptionsModel("whisper-1"), true);
    assert.equal(isAudioTranscriptionsModel("gpt-4o-transcribe"), true);
    assert.equal(isAudioTranscriptionsModel("gemini-4-hydrogen"), false);
    assert.equal(cleanTranscriptText('<think>hmm</think>\n "Привет, мир!" '), "Привет, мир!");
    assert.equal(cleanTranscriptText("«Тест»"), "Тест");
  });

  it("transcribes multimodal input_audio via /chat/completions with Russian prompt, 4096 max_tokens, and retries without reasoning_effort on 400", async () => {
    const requests: Array<{
      model: string;
      reasoning_effort?: string;
      max_tokens?: number;
      audioFormat?: string;
      systemPrompt?: string;
      userText?: string;
    }> = [];

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)).toString("utf8")) as {
            model: string;
            reasoning_effort?: string;
            max_tokens?: number;
            messages: Array<{ role: string; content: unknown }>;
          };
          const userContent = body.messages[1]?.content as Array<{
            type: string;
            text?: string;
            input_audio?: { data: string; format: string };
          }>;
          requests.push({
            model: body.model,
            reasoning_effort: body.reasoning_effort,
            max_tokens: body.max_tokens,
            audioFormat: userContent.find((p) => p.type === "input_audio")?.input_audio?.format,
            systemPrompt: String(body.messages[0]?.content ?? ""),
            userText: String(userContent.find((p) => p.type === "text")?.text ?? ""),
          });

          if (body.reasoning_effort === "none") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }));
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "Привет, проверь bb-custom-providers!",
                  },
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    try {
      const client = createFetchOpenAiClient();
      const file = new File([Buffer.from("fake-webm-audio")], "recording.webm", {
        type: "audio/webm;codecs=opus",
      });
      const text = await client.transcribeAudio!({
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "test-key",
        model: "omni-test-model",
        language: "ru",
        customPrompt: "OmniRoute, bb",
        audio: file,
        hint: "bb-custom-providers",
        timeoutMs: 10_000,
        transcodeToWav: null,
      });

      assert.equal(text, "Привет, проверь bb-custom-providers!");
      assert.equal(requests.length, 2);
      assert.equal(requests[0]?.reasoning_effort, "none");
      assert.equal(requests[0]?.max_tokens, 4096);
      assert.equal(requests[1]?.reasoning_effort, undefined);
      assert.equal(requests[1]?.audioFormat, "webm");
      assert.ok(requests[1]?.systemPrompt?.includes("Russian"));
      assert.ok(requests[1]?.systemPrompt?.includes("OmniRoute, bb"));
      assert.ok(requests[1]?.userText?.includes("bb-custom-providers"));
    } finally {
      await closeHttp(mockApi.server);
    }
  });

  it("transcodes browser webm to wav proactively and retries mp3->wav on 400 format error", async () => {
    const formats: string[] = [];

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/chat/completions" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)).toString("utf8")) as {
            messages: Array<{ role: string; content: unknown }>;
          };
          const parts = body.messages[1]?.content as Array<{
            type: string;
            input_audio?: { data: string; format: string };
          }>;
          const fmt = parts.find((p) => p.type === "input_audio")?.input_audio?.format ?? "";
          formats.push(fmt);
          if (fmt !== "wav") {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  message:
                    "Failed to deserialize the JSON body: data did not match any variant of untagged enum ChatCompletionRequestUserMessageContent",
                },
              }),
            );
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "Распознано через WAV" } }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    try {
      const client = createFetchOpenAiClient();
      const fakeTranscode = async () =>
        new File([Buffer.from("RIFFxxxxWAVE")], "converted.wav", { type: "audio/wav" });

      const outWebm = await client.transcribeAudio!({
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        model: "blsm/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        audio: new File([Buffer.from("webm-bytes")], "mic.webm", { type: "audio/webm" }),
        transcodeToWav: fakeTranscode,
      });
      assert.equal(outWebm, "Распознано через WAV");

      const outMp3 = await client.transcribeAudio!({
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        model: "blsm/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        audio: new File([Buffer.from("mp3-bytes")], "mic.mp3", { type: "audio/mp3" }),
        transcodeToWav: fakeTranscode,
      });
      assert.equal(outMp3, "Распознано через WAV");
      assert.deepEqual(formats, ["wav", "mp3", "wav"]);
    } finally {
      await closeHttp(mockApi.server);
    }
  });

  it("throws descriptive error when reasoning exhausts completion budget before content", async () => {
    const mockApi = await listenHttp(
      http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "length",
                message: { content: null, reasoning_content: "thinking..." },
              },
            ],
          }),
        );
      }),
    );

    try {
      const client = createFetchOpenAiClient();
      await assert.rejects(
        () =>
          client.transcribeAudio!({
            baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
            model: "omni-reasoning",
            audio: new File([Buffer.from("RIFF-wav")], "test.wav", { type: "audio/wav" }),
            transcodeToWav: null,
          }),
        /exhausted completion tokens/i,
      );
    } finally {
      await closeHttp(mockApi.server);
    }
  });

  it("uploads multipart audio with Russian language parameter for dedicated /audio/transcriptions models", async () => {
    let seenContentType = "";
    let seenBodyText = "";

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/audio/transcriptions" && req.method === "POST") {
          seenContentType = String(req.headers["content-type"] ?? "");
          seenBodyText = (await readBody(req)).toString("utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "Exact whisper transcript" }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    try {
      const client = createFetchOpenAiClient();
      const file = new File([Buffer.from("RIFF-wav")], "speech.wav", { type: "audio/wav" });
      const text = await client.transcribeAudio!({
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "test-key",
        model: "whisper-1",
        language: "ru",
        audio: file,
        hint: "BB IDE",
        timeoutMs: 10_000,
      });

      assert.equal(text, "Exact whisper transcript");
      assert.ok(seenContentType.startsWith("multipart/form-data; boundary="));
      assert.ok(seenBodyText.includes('name="model"'));
      assert.ok(seenBodyText.includes("whisper-1"));
      assert.ok(seenBodyText.includes('name="language"'));
      assert.ok(seenBodyText.includes("BB IDE"));
    } finally {
      await closeHttp(mockApi.server);
    }
  });

  it("retries /audio/transcriptions as WAV on 400 invalid_audio error", async () => {
    const filenames: string[] = [];

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/audio/transcriptions" && req.method === "POST") {
          const bodyText = (await readBody(req)).toString("utf8");
          const match = bodyText.match(/filename="([^"]+)"/);
          const filename = match?.[1] ?? "";
          filenames.push(filename);
          if (!filename.endsWith(".wav")) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  message: "The audio file is invalid or damaged.",
                  code: "invalid_audio",
                },
              }),
            );
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ text: "WAV fallback works" }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    try {
      const client = createFetchOpenAiClient();
      const text = await client.transcribeAudio!({
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        model: "gpt-4o-transcribe",
        language: "ru",
        audio: new File([Buffer.from("webm-bytes")], "mic.webm", { type: "audio/webm" }),
        transcodeToWav: async () =>
          new File([Buffer.from("RIFFxxxxWAVE")], "mic.wav", { type: "audio/wav" }),
      });
      assert.equal(text, "WAV fallback works");
      assert.deepEqual(filenames, ["mic.webm", "mic.wav"]);
    } finally {
      await closeHttp(mockApi.server);
    }
  });
});

describe("VoiceServiceManager integration with BB AI services", () => {
  it("registers voice service, uses configured voiceFallbackModels on 503, switches provider via configure_voice, and tests STT via test_voice", async () => {
    const tmp = makeTempDir();
    const calledModels: string[] = [];
    let activeSelection:
      | { mode: "automatic" }
      | { mode: "off" }
      | { mode: "service"; pluginId: string; serviceId: string } = { mode: "automatic" };

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "omni-primary" }, { id: "omni-backup" }],
            }),
          );
          return;
        }
        if (req.url === "/v1/chat/completions") {
          const body = JSON.parse((await readBody(req)).toString("utf8")) as { model: string };
          calledModels.push(body.model);
          if (body.model === "omni-primary") {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "capacity_unavailable" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "Готово, резерв сработал" } }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    const registeredServices = new Map<
      string,
      {
        id: string;
        displayName: string;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint: string | null }) => Promise<string>;
        status?: () => Promise<{ ready: boolean; message?: string }>;
      }
    >();

    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
      sdk: {
        system: {
          aiServices: async () => ({
            selections: {
              "commit-message": { mode: "automatic" },
              "thread-title": { mode: "automatic" },
              voice: activeSelection,
            },
            services: Array.from(registeredServices.values()).map((svc, idx) => ({
              id: svc.id,
              displayName: svc.displayName,
              pluginId: "custom-providers",
              tasks: ["voice"],
              automaticRank: idx,
              status: { ready: true },
            })),
          }),
          setAiServiceSelection: async ({ selection }: { selection: typeof activeSelection }) => {
            activeSelection = selection;
            return {
              selections: {
                "commit-message": { mode: "automatic" },
                "thread-title": { mode: "automatic" },
                voice: activeSelection,
              },
              services: Array.from(registeredServices.values()).map((svc, idx) => ({
                id: svc.id,
                displayName: svc.displayName,
                pluginId: "custom-providers",
                tasks: ["voice"],
                automaticRank: idx,
                status: { ready: true },
              })),
            };
          },
        },
      },
    });

    (bb as unknown as Record<string, unknown>).experimental_aiServices = {
      register(decl: {
        id: string;
        displayName: string;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint: string | null }) => Promise<string>;
        status?: () => Promise<{ ready: boolean; message?: string }>;
      }) {
        if (registeredServices.has(decl.id)) {
          throw new Error(`Duplicate service ${decl.id}`);
        }
        registeredServices.set(decl.id, decl);
        return {
          dispose() {
            registeredServices.delete(decl.id);
          },
        };
      },
    };

    try {
      await plugin(bb);

      await harness.callRpc("create_provider", {
        id: "omni-test",
        displayName: "OmniRoute Test",
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "sk-secret",
        defaultModel: "omni-primary",
        voiceModel: "omni-primary",
        voiceFallbackModels: ["omni-backup"],
        voiceLanguage: "ru",
        voicePrompt: "OmniRoute",
        enabled: true,
      });

      const svc = registeredServices.get("omni-test");
      assert.ok(svc, "Expected voice service to be registered");
      assert.equal(svc.displayName, "OmniRoute Test (omni-primary)");
      assert.deepEqual(await svc.status?.(), { ready: true });

      const transcript = await svc.transcribe!(
        new File([Buffer.from("RIFF-wav")], "voice.wav", { type: "audio/wav" }),
        { signal: new AbortController().signal, hint: null },
      );
      assert.equal(transcript, "Готово, резерв сработал");
      assert.deepEqual(calledModels, ["omni-primary", "omni-backup"]);

      const configured = (await harness.callRpc("configure_voice", {
        mode: "service",
        providerId: "omni-test",
        voiceModel: "omni-backup",
        voiceLanguage: "auto",
      })) as { voiceState: VoiceStateView; provider: ProviderView | null };
      assert.deepEqual(configured.voiceState.selection, {
        mode: "service",
        pluginId: "custom-providers",
        serviceId: "omni-test",
      });
      assert.equal(configured.provider?.voiceModel, "omni-backup");
      assert.equal(configured.provider?.voiceLanguage, "auto");

      const probed = (await harness.callRpc("test_voice", {
        providerId: "omni-test",
      })) as TestVoiceResult;
      assert.equal(probed.ok, true);
      assert.equal(probed.model, "omni-backup");
      assert.equal(probed.transcript, "Готово, резерв сработал");

      await harness.callRpc("toggle_provider", { id: "omni-test", enabled: false });
      assert.equal(registeredServices.has("omni-test"), false);

      await harness.dispose();
    } finally {
      await closeHttp(mockApi.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to configured secondary voice model on TimeoutError", async () => {
    const tmp = makeTempDir();
    const calledModels: string[] = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    const registeredServices = new Map<
      string,
      {
        id: string;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint: string | null }) => Promise<string>;
      }
    >();

    (bb as unknown as Record<string, unknown>).experimental_aiServices = {
      register(decl: {
        id: string;
        transcribe?: (audio: File, opts: { signal: AbortSignal; hint: string | null }) => Promise<string>;
      }) {
        registeredServices.set(decl.id, decl);
        return { dispose() { registeredServices.delete(decl.id); } };
      },
    };

    try {
      const { PluginStore } = await import("../src/server/store.ts");
      const { VoiceServiceManager } = await import("../src/server/voice-service.ts");
      const store = new PluginStore({
        kv: bb.storage.kv,
        bbDataDir: bb.server.experimental_dataDir,
        pluginId: bb.pluginId,
      });
      await store.init();
      const created = await store.createProvider({
        id: "timeout-test",
        displayName: "Timeout Test",
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "sk-secret",
        voiceModel: "primary-stt",
        voiceFallbackModels: ["backup-stt"],
        voiceLanguage: "ru",
        enabled: true,
      });

      const voiceMgr = new VoiceServiceManager(bb, store, {
        listModels: async () => [],
        streamChatCompletion: async () => {
          throw new Error("unused");
        },
        async transcribeAudio(params) {
          calledModels.push(params.model);
          assert.equal(params.language, "ru");
          if (params.model === "primary-stt") {
            const err = new Error("Request timed out");
            err.name = "TimeoutError";
            throw err;
          }
          return "Fallback after timeout";
        },
      });
      voiceMgr.syncProvider(created);

      const svc = registeredServices.get("timeout-test");
      assert.ok(svc);
      const out = await svc.transcribe!(
        new File([Buffer.from("audio")], "voice.webm", { type: "audio/webm" }),
        { signal: new AbortController().signal, hint: null },
      );
      assert.equal(out, "Fallback after timeout");
      assert.deepEqual(calledModels, ["primary-stt", "backup-stt"]);

      voiceMgr.disposeAll();
      await harness.dispose();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
