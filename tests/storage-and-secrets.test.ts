// TypeScript | tests/storage-and-secrets.test.ts | Unit tests for 0600 secret storage, atomic writes, URL sanitization, and masking

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import {
  CONFIG_FILE_NAME,
  SECRETS_FILE_NAME,
  readBridgeConfig,
  readBridgeSecrets,
  resolveBridgeDataDir,
  writeBridgeConfig,
  writeBridgeSecrets,
} from "../src/shared/bridge-storage.ts";
import {
  buildAuthenticatedProxyUrl,
  maskApiKey,
  normalizeBaseUrl,
  sanitizeProxyUrl,
  slugifyDisplayName,
} from "../src/shared/secret-utils.ts";
import { KV_STATE_KEY, PluginStore } from "../src/server/store.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-storage-test-"));
}

describe("secret-utils", () => {
  it("masks API keys safely without revealing prefixes or full keys", () => {
    assert.equal(maskApiKey(null), null);
    assert.equal(maskApiKey(""), null);
    assert.equal(maskApiKey("   "), null);
    assert.equal(maskApiKey("abc"), "••••");
    assert.equal(maskApiKey("1234567"), "••••");
    assert.equal(maskApiKey("sk-live-secret-9876"), "••••9876");
  });

  it("extracts credentials from proxy URLs and strips them from cleanUrl", () => {
    const res = sanitizeProxyUrl("socks5h://alice%40org:p%40ss%3A123@proxy.example.com:1080/path?x=1");
    assert.equal(res.protocol, "socks5h");
    assert.equal(res.host, "proxy.example.com");
    assert.equal(res.port, 1080);
    assert.equal(res.cleanUrl, "socks5h://proxy.example.com:1080");
    assert.equal(res.extractedUsername, "alice@org");
    assert.equal(res.extractedPassword, "p@ss:123");

    const rebuilt = buildAuthenticatedProxyUrl(res.cleanUrl, {
      username: res.extractedUsername,
      password: res.extractedPassword,
    });
    const parsed = new URL(rebuilt);
    assert.equal(decodeURIComponent(parsed.username), "alice@org");
    assert.equal(decodeURIComponent(parsed.password), "p@ss:123");
    assert.equal(parsed.hostname, "proxy.example.com");
    assert.equal(parsed.port, "1080");
  });

  it("rejects unsupported protocols and normalizes base URLs", () => {
    assert.throws(() => sanitizeProxyUrl("ftp://proxy.local:21"), /Unsupported proxy protocol/);
    assert.equal(normalizeBaseUrl("https://api.example.com/v1///"), "https://api.example.com/v1");
    assert.throws(() => normalizeBaseUrl("https://user:pass@api.example.com/v1"), /embedded credentials/);
    assert.equal(slugifyDisplayName("Мой DeepSeek Pro!"), "moy-deepseek-pro");
  });
});

describe("bridge-storage and PluginStore security invariants", () => {
  it("writes bridge-data dir with 0700 and secrets.json with 0600 atomically without leftover temp files", () => {
    const tmp = makeTempDir();
    try {
      const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");
      writeBridgeSecrets(bridgeDir, {
        version: 1,
        providerKeys: { deepseek: "sk-super-secret-key-1234" },
        proxyCredentials: { "prx-12345678": { username: "bob", password: "top-secret-password" } },
      });

      writeBridgeConfig(bridgeDir, {
        version: 1,
        providers: [],
        proxies: [],
      });

      const dirMode = fs.statSync(bridgeDir).mode & 0o777;
      const secretsPath = path.join(bridgeDir, SECRETS_FILE_NAME);
      const secretsMode = fs.statSync(secretsPath).mode & 0o777;
      if (process.platform !== "win32") {
        assert.equal(dirMode, 0o700);
        assert.equal(secretsMode, 0o600);
      }

      // Re-write atomically and confirm no .tmp files remain
      writeBridgeSecrets(bridgeDir, {
        version: 1,
        providerKeys: { deepseek: "sk-rotated-key-9999" },
        proxyCredentials: {},
      });
      const files = fs.readdirSync(bridgeDir);
      assert.equal(
        files.some((f) => f.endsWith(".tmp")),
        false,
      );
      assert.equal(readBridgeSecrets(bridgeDir).providerKeys.deepseek, "sk-rotated-key-9999");
      assert.deepEqual(readBridgeConfig(bridgeDir)?.providers, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps apiKey and proxy password strictly out of bb.storage.kv, config.json, and masked views", async () => {
    const tmp = makeTempDir();
    try {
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
        name: "EU Proxy",
        url: "http://proxyUser:superSecretProxyPass@127.0.0.1:8888",
      });

      const provider = await store.createProvider({
        id: "deepseek",
        displayName: "DeepSeek",
        baseUrl: "https://api.deepseek.com/v1/",
        apiKey: "sk-live-very-secret-key-4321",
        proxyId: proxy.id,
      });

      // Verify kv contains ZERO secrets
      const rawKv = JSON.stringify(await bb.storage.kv.get(KV_STATE_KEY));
      assert.equal(rawKv.includes("sk-live-very-secret-key-4321"), false);
      assert.equal(rawKv.includes("superSecretProxyPass"), false);
      assert.equal(rawKv.includes("proxyUser"), false);

      // Verify config.json contains ZERO secrets
      const configText = fs.readFileSync(
        path.join(store.bridgeDataDir, CONFIG_FILE_NAME),
        "utf8",
      );
      assert.equal(configText.includes("sk-live-very-secret-key-4321"), false);
      assert.equal(configText.includes("superSecretProxyPass"), false);
      assert.equal(configText.includes("proxyUser"), false);

      // Verify secrets.json has 0600 mode (on POSIX) and holds the credentials
      const secretsPath = path.join(store.bridgeDataDir, SECRETS_FILE_NAME);
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(secretsPath).mode & 0o777, 0o600);
      }
      const secrets = readBridgeSecrets(store.bridgeDataDir);
      assert.equal(secrets.providerKeys.deepseek, "sk-live-very-secret-key-4321");
      assert.deepEqual(secrets.proxyCredentials[proxy.id], {
        username: "proxyUser",
        password: "superSecretProxyPass",
      });

      // Verify views mask secrets
      const providerView = store.toProviderView(provider);
      assert.equal(providerView.apiKeySet, true);
      assert.equal(providerView.apiKeyHint, "••••4321");
      assert.equal(JSON.stringify(providerView).includes("sk-live-very-secret-key-4321"), false);

      const proxyView = store.toProxyView(proxy);
      assert.equal(proxyView.url, "http://127.0.0.1:8888");
      assert.equal(proxyView.hasAuth, true);
      assert.equal(proxyView.passwordSet, true);
      assert.equal(JSON.stringify(proxyView).includes("superSecretProxyPass"), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
