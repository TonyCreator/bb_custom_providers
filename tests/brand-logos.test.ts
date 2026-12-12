// TypeScript | tests/brand-logos.test.ts | Tests for company brand logo detection, migration, and RPC appearance

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import type { PluginStateResponse, ProviderView } from "../src/server/rpc-contract.ts";
import { resolveBridgeDataDir, writeBridgeConfig } from "../src/shared/bridge-storage.ts";
import {
  BRAND_ICON_NAMES,
  ICON_NAMES,
  detectBrandLogo,
  getBrandLogoByIconName,
} from "../src/shared/palette.ts";
import { createDefaultVerificationState, createDefaultOpenRouterRouting } from "../src/shared/schemas.ts";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-brand-logos-test-"));
}

describe("brand logos", () => {
  it("declares all brand SVG assets in package.json and icons/", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      bb?: { branding?: { experimental_icons?: Record<string, string> } };
    };
    const declared = pkg.bb?.branding?.experimental_icons ?? {};

    for (const brand of BRAND_ICON_NAMES) {
      const rel = declared[brand];
      assert.ok(rel, `Missing experimental_icons entry for ${brand}`);
      const fullPath = path.resolve(root, rel);
      assert.equal(fs.existsSync(fullPath), true, `Missing SVG file for ${brand}: ${fullPath}`);
      const svg = fs.readFileSync(fullPath, "utf8");
      assert.match(svg, /<svg\b/);
      assert.match(svg, /currentColor/);
    }
  });

  it("detects company brands by baseUrl, local port, or provider name", () => {
    assert.equal(
      detectBrandLogo({ id: "openrouter", displayName: "openrouter", baseUrl: "https://openrouter.ai/api/v1" })?.id,
      "openrouter",
    );
    assert.equal(
      detectBrandLogo({ id: "cheapvibecode", displayName: "CheapVibeCode", baseUrl: "https://ru.cheapvibecode.ru/v1" })?.id,
      "cheapvibecode",
    );
    assert.equal(
      detectBrandLogo({ id: "hcnsec", displayName: "hcnsec", baseUrl: "https://api.hcnsec.cn" })?.id,
      "hcnsec",
    );
    assert.equal(
      detectBrandLogo({ id: "omniroute", displayName: "OmniRoute", baseUrl: "http://127.0.0.1:20128/v1" })?.id,
      "omniroute",
    );
    assert.equal(
      detectBrandLogo({ id: "custom-gw", displayName: "Custom Gateway", baseUrl: "http://127.0.0.1:20128/v1" })?.id,
      "omniroute",
    );
    assert.equal(
      detectBrandLogo({ id: "local-llm", displayName: "Local LLM", baseUrl: "http://127.0.0.1:11434/v1" }),
      null,
    );
    assert.equal(getBrandLogoByIconName("openrouter")?.label, "OpenRouter");
    assert.equal(getBrandLogoByIconName("cpu"), null);
  });

  it("migrates legacy generic icons to brand logos on startup and respects manual overrides", async () => {
    const tmp = makeTempDir();
    const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");
    const now = "2026-12-10T10:00:00.000Z";

    writeBridgeConfig(bridgeDir, {
      version: 1,
      providers: [
        {
          id: "cheapvibecode",
          displayName: "CheapVibeCode",
          baseUrl: "https://ru.cheapvibecode.ru/v1",
          proxyId: null,
          defaultModel: "claude-fable-5",
          requestTimeoutSec: 120,
          enabled: true,
          iconName: "cpu",
          iconColorId: "blue",
          apiMode: "chat-completions",
          clientProfile: "generic",
          tokenBudget: null,
          contextWindow: null,
          voiceModel: null,
          voiceFallbackModels: [],
          voiceLanguage: "ru",
          voicePrompt: null,
          openRouterRouting: createDefaultOpenRouterRouting(),
          verification: createDefaultVerificationState(),
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "hcnsec",
          displayName: "hcnsec",
          baseUrl: "https://api.hcnsec.cn",
          proxyId: null,
          defaultModel: null,
          requestTimeoutSec: 120,
          enabled: true,
          iconName: "cpu",
          iconColorId: null,
          apiMode: "chat-completions",
          clientProfile: "generic",
          tokenBudget: null,
          contextWindow: null,
          voiceModel: null,
          voiceFallbackModels: [],
          voiceLanguage: "ru",
          voicePrompt: null,
          openRouterRouting: createDefaultOpenRouterRouting(),
          verification: createDefaultVerificationState(),
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "omniroute",
          displayName: "OmniRoute",
          baseUrl: "http://127.0.0.1:20128/v1",
          proxyId: null,
          defaultModel: null,
          requestTimeoutSec: 120,
          enabled: true,
          iconName: "spark",
          iconColorId: "amber",
          apiMode: "chat-completions",
          clientProfile: "generic",
          tokenBudget: null,
          contextWindow: null,
          voiceModel: null,
          voiceFallbackModels: [],
          voiceLanguage: "ru",
          voicePrompt: null,
          openRouterRouting: createDefaultOpenRouterRouting(),
          verification: createDefaultVerificationState(),
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "openrouter",
          displayName: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          proxyId: null,
          defaultModel: null,
          requestTimeoutSec: 120,
          enabled: true,
          iconName: "cpu",
          iconColorId: "emerald",
          apiMode: "chat-completions",
          clientProfile: "generic",
          tokenBudget: null,
          contextWindow: null,
          voiceModel: null,
          voiceFallbackModels: [],
          voiceLanguage: "ru",
          voicePrompt: null,
          openRouterRouting: createDefaultOpenRouterRouting(),
          verification: createDefaultVerificationState(),
          createdAt: now,
          updatedAt: now,
        },
      ],
      proxies: [],
    });

    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    try {
      await plugin(bb);

      const state = (await harness.callRpc("get_state", null)) as PluginStateResponse;
      const byId = new Map(state.providers.map((p) => [p.id, p]));

      assert.equal(byId.get("cheapvibecode")?.iconName, "cheapvibecode");
      assert.equal(byId.get("cheapvibecode")?.iconColorId, "blue");
      assert.equal(byId.get("hcnsec")?.iconName, "hcnsec");
      assert.equal(byId.get("hcnsec")?.iconColorId, "cyan");
      assert.equal(byId.get("omniroute")?.iconName, "omniroute");
      assert.equal(byId.get("omniroute")?.iconColorId, "amber");
      assert.equal(byId.get("openrouter")?.iconName, "openrouter");
      assert.equal(byId.get("openrouter")?.iconColorId, "emerald");

      for (const id of ["cheapvibecode", "hcnsec", "omniroute", "openrouter"]) {
        const reg = harness.registrations.providerRegistrations.find((r) => r.id === id);
        assert.equal(reg?.icon, `custom-providers/${id}`);
      }

      // Manual selection of a generic icon is preserved across restarts
      const manual = (await harness.callRpc("set_provider_appearance", {
        id: "openrouter",
        iconName: "globe",
        iconColorId: "violet",
      })) as { provider: ProviderView };
      assert.equal(manual.provider.iconName, "globe");
      assert.equal(manual.provider.iconColorId, "violet");

      const host2 = createFakePluginHost({
        pluginId: "custom-providers",
        dataDir: tmp,
        experimental_hostEntry: true,
        experimental_declaredIconNames: [...ICON_NAMES],
      });
      await plugin(host2.bb);
      const state2 = (await host2.harness.callRpc("get_state", null)) as PluginStateResponse;
      assert.equal(state2.providers.find((p) => p.id === "openrouter")?.iconName, "globe");

      // Explicit apply_brand_logos restores brand logos
      const applied = (await host2.harness.callRpc("apply_brand_logos", null)) as {
        updatedIds: string[];
        providers: ProviderView[];
      };
      assert.deepEqual(applied.updatedIds, ["openrouter"]);
      assert.equal(
        applied.providers.find((p) => p.id === "openrouter")?.iconName,
        "openrouter",
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
