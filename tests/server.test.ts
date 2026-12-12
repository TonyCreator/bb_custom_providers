// TypeScript | tests/server.test.ts | Integration tests for server.ts via createFakePluginHost

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type {
  PluginStateResponse,
  ProviderView,
  ProxyView,
  TestProviderResult,
} from "../src/server/rpc-contract.ts";
import { KV_STATE_KEY } from "../src/server/store.ts";
import {
  CONFIG_FILE_NAME,
  SECRETS_FILE_NAME,
  resolveBridgeDataDir,
} from "../src/shared/bridge-storage.ts";
import { ICON_NAMES, NEUTRAL_ICON_TINT } from "../src/shared/palette.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-server-test-"));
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

describe("server.ts RPC and dynamic provider registration", () => {
  it("registers multiple providers dynamically, rejects BB ID collisions, tests connection + assigns iconTint, and manages proxy cascade/unbind without leaking secrets", async () => {
    const tmp = makeTempDir();
    let failModels = false;
    const seenAuthHeaders: string[] = [];

    const mockApi = await listenHttp(
      http.createServer((req, res) => {
        if (req.url === "/v1/models") {
          seenAuthHeaders.push(String(req.headers.authorization ?? ""));
          if (failModels) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }],
            }),
          );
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
      sdk: {
        providers: {
          catalog: async () => [
            {
              id: "codex",
              displayName: "Codex",
              enabled: true,
              available: true,
              info: null,
            },
          ],
        },
      },
    });

    try {
      await plugin(bb);

      // 1. Reject collision with existing BB provider ("codex")
      await assert.rejects(
        () =>
          harness.callRpc("create_provider", {
            id: "codex",
            displayName: "Codex Clone",
            baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
          }),
        (err: unknown) => {
          const e = err as { code?: string; message?: string };
          assert.equal(e.code, "conflict");
          assert.match(e.message ?? "", /codex/i);
          return true;
        },
      );

      // 2. Create two independent providers
      const createdA = (await harness.callRpc("create_provider", {
        id: "provider-a",
        displayName: "Provider A",
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "sk-secret-provider-a-1111",
      })) as { provider: ProviderView };

      const createdB = (await harness.callRpc("create_provider", {
        id: "provider-b",
        displayName: "Provider B",
        baseUrl: `http://127.0.0.1:${mockApi.port}/v1`,
        apiKey: "sk-secret-provider-b-2222",
      })) as { provider: ProviderView };

      assert.equal(createdA.provider.verification.status, "unverified");
      assert.deepEqual(createdA.provider.iconTint, NEUTRAL_ICON_TINT);
      assert.equal(createdA.provider.apiKeySet, true);
      assert.equal(createdA.provider.apiKeyHint, "••••1111");
      assert.equal(createdB.provider.id, "provider-b");

      // Both are registered dynamically in BB without reload
      const regIds = harness.registrations.providerRegistrations.map((r) => r.id);
      assert.deepEqual(regIds.sort(), ["provider-a", "provider-b"]);

      // Never uses experimental_contributeEnv
      assert.equal(harness.registrations.providerEnvResolvers.size, 0);

      // Verify bridgeOptions & deriveProviderOptions contain NO secrets
      const regA = harness.registrations.providerRegistrations.find((r) => r.id === "provider-a")!;
      assert.deepEqual(regA.experimental_bridgeOptions, { providerId: "provider-a" });
      assert.deepEqual(regA.strings?.iconTint, NEUTRAL_ICON_TINT);

      // 3. Test provider-a -> verified + auto color iconTint + re-registered
      const testOk = (await harness.callRpc("test_provider", {
        id: "provider-a",
      })) as TestProviderResult;
      assert.equal(testOk.ok, true);
      assert.equal(testOk.modelCount, 2);
      assert.deepEqual(testOk.models, ["deepseek-chat", "deepseek-reasoner"]);
      assert.equal(testOk.provider?.verification.status, "verified");
      assert.ok(testOk.provider?.iconColorId);
      assert.notDeepEqual(testOk.provider?.iconTint, NEUTRAL_ICON_TINT);
      assert.equal(seenAuthHeaders[0], "Bearer sk-secret-provider-a-1111");

      const regAAfterTest = harness.registrations.providerRegistrations.find(
        (r) => r.id === "provider-a",
      )!;
      assert.deepEqual(regAAfterTest.strings?.iconTint, testOk.provider?.iconTint);

      // 4. Subsequent test failure records error but preserves iconColorId
      const assignedColor = testOk.provider!.iconColorId!;
      failModels = true;
      const testFail = (await harness.callRpc("test_provider", {
        id: "provider-a",
      })) as TestProviderResult;
      assert.equal(testFail.ok, false);
      assert.equal(testFail.status, 401);
      assert.equal(testFail.provider?.verification.status, "error");
      assert.equal(testFail.provider?.iconColorId, assignedColor);
      failModels = false;

      // 5. Customizing appearance updates icon and tint immediately
      const appeared = (await harness.callRpc("set_provider_appearance", {
        id: "provider-a",
        iconName: "spark",
        iconColorId: "violet",
      })) as { provider: ProviderView };
      assert.equal(appeared.provider.iconName, "spark");
      assert.equal(appeared.provider.iconColorId, "violet");
      const regAViolet = harness.registrations.providerRegistrations.find(
        (r) => r.id === "provider-a",
      )!;
      assert.equal(regAViolet.icon, "custom-providers/spark");
      assert.equal(regAViolet.strings?.iconTint?.light, "#7C3AED");

      // 6. Proxy CRUD + N:1 sharing + cascade update + safe unbind on delete
      const createdProxy = (await harness.callRpc("create_proxy", {
        name: "Shared Office Proxy",
        url: "http://proxyUser:proxySecret999@127.0.0.1:8080",
      })) as { proxy: ProxyView };
      assert.equal(createdProxy.proxy.url, "http://127.0.0.1:8080");
      assert.equal(createdProxy.proxy.hasAuth, true);
      assert.equal(createdProxy.proxy.passwordSet, true);

      await harness.callRpc("update_provider", {
        id: "provider-a",
        proxyId: createdProxy.proxy.id,
      });
      await harness.callRpc("update_provider", {
        id: "provider-b",
        proxyId: createdProxy.proxy.id,
      });

      const updatedProxy = (await harness.callRpc("update_proxy", {
        id: createdProxy.proxy.id,
        url: "http://127.0.0.1:8081",
      })) as { proxy: ProxyView; affectedProviderIds: string[] };
      assert.equal(updatedProxy.proxy.url, "http://127.0.0.1:8081");
      assert.deepEqual(updatedProxy.affectedProviderIds.sort(), ["provider-a", "provider-b"]);

      // Delete proxy without confirmUnbind -> 409 conflict
      await assert.rejects(
        () => harness.callRpc("delete_proxy", { id: createdProxy.proxy.id }),
        (err: unknown) => {
          assert.equal((err as { code?: string }).code, "conflict");
          return true;
        },
      );

      // Delete proxy with confirmUnbind: true -> safely unbinds both providers
      const deletedProxy = (await harness.callRpc("delete_proxy", {
        id: createdProxy.proxy.id,
        confirmUnbind: true,
      })) as { ok: true; unboundProviderIds: string[] };
      assert.equal(deletedProxy.ok, true);
      assert.deepEqual(deletedProxy.unboundProviderIds.sort(), ["provider-a", "provider-b"]);

      // Both providers still exist with proxyId === null
      const stateAfterUnbind = (await harness.callRpc("get_state", null)) as PluginStateResponse;
      assert.equal(stateAfterUnbind.proxies.length, 0);
      assert.equal(stateAfterUnbind.providers.length, 2);
      assert.equal(stateAfterUnbind.providers[0]?.proxyId, null);
      assert.equal(stateAfterUnbind.providers[1]?.proxyId, null);

      // 7. Secret leak audit across RPC, KV, config.json, and provider registrations
      const rpcDump = JSON.stringify(stateAfterUnbind);
      const kvDump = JSON.stringify(await bb.storage.kv.get(KV_STATE_KEY));
      const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");
      const configDump = fs.readFileSync(path.join(bridgeDir, CONFIG_FILE_NAME), "utf8");
      const secretsStat = fs.statSync(path.join(bridgeDir, SECRETS_FILE_NAME));
      if (process.platform !== "win32") {
        assert.equal(secretsStat.mode & 0o777, 0o600);
      }

      for (const secret of [
        "sk-secret-provider-a-1111",
        "sk-secret-provider-b-2222",
        "proxySecret999",
      ]) {
        assert.equal(rpcDump.includes(secret), false, `Secret leaked in RPC: ${secret}`);
        assert.equal(kvDump.includes(secret), false, `Secret leaked in KV: ${secret}`);
        assert.equal(configDump.includes(secret), false, `Secret leaked in config.json: ${secret}`);
      }

      // 8. Toggle off / delete provider dynamically updates registrations
      await harness.callRpc("toggle_provider", { id: "provider-b", enabled: false });
      assert.deepEqual(
        harness.registrations.providerRegistrations.map((r) => r.id),
        ["provider-a"],
      );

      await harness.callRpc("delete_provider", { id: "provider-a" });
      assert.deepEqual(harness.registrations.providerRegistrations, []);
    } finally {
      await closeHttp(mockApi.server);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
