// TypeScript | tests/title-model.test.ts | Tests for the thread-title AI service backed by a provider titleModel

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { ProviderView } from "../src/server/rpc-contract.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-title-test-"));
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

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function closeHttp(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

type Selection =
  | { mode: "automatic" }
  | { mode: "off" }
  | { mode: "service"; pluginId: string; serviceId: string };

describe("Title model AI service", () => {
  it("registers a text service for every enabled provider, uses the default model, and honours an explicit title model", async () => {
    const tmp = makeTempDir();
    const calls: Array<{ model: string; system: string; user: string }> = [];

    const mockApi = await listenHttp(
      http.createServer(async (req, res) => {
        if (req.url === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "cheap-title" }] }));
          return;
        }
        if (req.url === "/v1/chat/completions") {
          const body = JSON.parse((await readBody(req)).toString("utf8")) as {
            model: string;
            messages: Array<{ role: string; content: string }>;
          };
          calls.push({
            model: body.model,
            system: body.messages.find((m) => m.role === "system")?.content ?? "",
            user: body.messages.find((m) => m.role === "user")?.content ?? "",
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "Выбор модели для заголовков" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 },
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      }),
    );

    let threadTitleSelection: Selection = { mode: "automatic" };
    const registeredServices = new Map<
      string,
      {
        id: string;
        displayName: string;
        complete?: (prompt: string, opts: { signal: AbortSignal }) => Promise<string>;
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
              "thread-title": threadTitleSelection,
              voice: { mode: "automatic" },
            },
            services: Array.from(registeredServices.values()).map((svc, idx) => ({
              id: svc.id,
              displayName: svc.displayName,
              pluginId: "custom-providers",
              tasks: ["thread-title", "commit-message"],
              automaticRank: idx,
              status: { ready: true },
            })),
          }),
          setAiServiceSelection: async ({ selection }: { selection: Selection }) => {
            threadTitleSelection = selection;
            return {
              selections: {
                "commit-message": { mode: "automatic" },
                "thread-title": threadTitleSelection,
                voice: { mode: "automatic" },
              },
              services: Array.from(registeredServices.values()).map((svc, idx) => ({
                id: svc.id,
                displayName: svc.displayName,
                pluginId: "custom-providers",
                tasks: ["thread-title", "commit-message"],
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
        complete?: (prompt: string, opts: { signal: AbortSignal }) => Promise<string>;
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

      const created = (await harness.callRpc("create_provider", {
        id: "cheap-test",
        displayName: "CheapVibeCode Test",
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "sk-secret",
        defaultModel: "cheap-title",
        enabled: true,
      })) as { provider: ProviderView };

      assert.equal(created.provider.titleModel, null);

      const svc = registeredServices.get("cheap-test-text");
      assert.ok(svc, "Expected a text AI service to be registered without a title model");
      assert.equal(svc.displayName, "CheapVibeCode Test (cheap-title)");
      assert.deepEqual(await svc.status?.(), { ready: true });

      const title = await svc.complete!("You create concise titles. Task: выбрать модель", {
        signal: new AbortController().signal,
      });
      assert.equal(title, "Выбор модели для заголовков");
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.model, "cheap-title");
      assert.match(calls[0]!.user, /You create concise titles/);

      // The plugin never rewrites the user's BB AI service choice.
      assert.deepEqual(threadTitleSelection, { mode: "automatic" });

      await harness.callRpc("update_provider", { id: "cheap-test", titleModel: "cheap-title-v2" });
      assert.equal(
        registeredServices.get("cheap-test-text")?.displayName,
        "CheapVibeCode Test (cheap-title-v2)",
      );
      await registeredServices.get("cheap-test-text")!.complete!("title please", {
        signal: new AbortController().signal,
      });
      assert.equal(calls[1]!.model, "cheap-title-v2");

      await harness.callRpc("toggle_provider", { id: "cheap-test", enabled: false });
      assert.equal(registeredServices.has("cheap-test-text"), false);

      await harness.dispose();
    } finally {
      await closeHttp(mockApi.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
