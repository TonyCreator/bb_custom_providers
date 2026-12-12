// TypeScript | tests/antigravity-connect.test.ts | Tests for Antigravity ACP discovery, config registration, shim model normalization, and auto-continue policy

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  readConfig,
  removeAgent,
  upsertAgent,
  writeConfig,
} from "../src/server/antigravity/config.ts";
import { adapterTarget } from "../src/server/antigravity/adapter-install.ts";
import {
  bootstrapAntigravity,
  buildAgentEntry,
  buildLaunchCommand,
  disableAntigravity,
  enableAntigravity,
  readAntigravityStatus,
  type AntigravityConnectOptions,
} from "../src/server/antigravity/connect.ts";
import {
  customAgentsHas,
  readProviderAcpAgents,
  removeProviderAcpAgent,
  upsertProviderAcpAgent,
  type PluginSettingsClient,
} from "../src/server/antigravity/provider-acp-agents.ts";
// @ts-expect-error ESM shim module without d.ts declarations
import { createAcpModelWrapper } from "../shim/acp-normalize.mjs";
// @ts-expect-error ESM shim module without d.ts declarations
import { PromptTurn } from "../shim/continue-policy.mjs";

function makeFakeRegistry(initialCustomAgents = ""): PluginSettingsClient {
  let values: Record<string, unknown> = { customAgents: initialCustomAgents };
  return {
    async getSettings({ pluginId }) {
      assert.equal(pluginId, "provider-acp");
      return { values: { ...values } };
    },
    async updateSettings({ pluginId, values: next }) {
      assert.equal(pluginId, "provider-acp");
      values = { ...values, ...next };
      return { ok: true };
    },
  };
}

describe("Antigravity ACP integration", () => {
  it("maps platform and architecture targets for agy-acp binaries", () => {
    assert.deepEqual(adapterTarget("win32", "x64")?.asset, "agy-acp-windows-x64.exe");
    assert.deepEqual(adapterTarget("darwin", "arm64")?.asset, "agy-acp-darwin-arm64");
    assert.deepEqual(adapterTarget("darwin", "x64")?.asset, "agy-acp-darwin-x64");
    assert.deepEqual(adapterTarget("linux", "x64")?.asset, "agy-acp-linux-x64");
  });

  it("preserves unrelated keys in config.json and other agents in provider-acp", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bb-agy-cfg-"));
    try {
      const configPath = path.join(tmp, "config.json");
      await writeConfig(configPath, {
        theme: "dark",
        customAcpAgents: [{ id: "other-agent", displayName: "Other", command: "other" }],
      });

      const raw = await readConfig(configPath);
      const updated = upsertAgent(raw, {
        id: "antigravity",
        displayName: "Antigravity",
        command: "node",
        args: ["/tmp/shim.mjs", "/tmp/agy-acp"],
      });
      await writeConfig(configPath, updated);

      const afterAdd = await readConfig(configPath);
      assert.equal(afterAdd.theme, "dark");
      assert.equal((afterAdd.customAcpAgents ?? []).length, 2);

      const afterRemove = removeAgent(afterAdd, "antigravity");
      await writeConfig(configPath, afterRemove);
      const finalCfg = await readConfig(configPath);
      assert.equal(finalCfg.theme, "dark");
      assert.deepEqual(finalCfg.customAcpAgents, [
        { id: "other-agent", displayName: "Other", command: "other" },
      ]);

      const registry = makeFakeRegistry(JSON.stringify([{ id: "hermes-agent", displayName: "Hermes", command: "hermes" }]));
      const upsertRes = await upsertProviderAcpAgent(registry, {
        id: "antigravity",
        displayName: "Antigravity",
        command: "node",
        args: ["shim.mjs", "agy-acp"],
      });
      assert.equal(upsertRes.wrote, true);
      const list = await readProviderAcpAgents(registry);
      assert.equal(customAgentsHas(list, "hermes-agent"), true);
      assert.equal(customAgentsHas(list, "antigravity"), true);

      const removeRes = await removeProviderAcpAgent(registry, "antigravity");
      assert.equal(removeRes.removed, true);
      const listAfter = await readProviderAcpAgents(registry);
      assert.equal(customAgentsHas(listAfter, "hermes-agent"), true);
      assert.equal(customAgentsHas(listAfter, "antigravity"), false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("builds cross-platform node+shim launch commands and manages enable/bootstrap/disable lifecycle", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bb-agy-life-"));
    try {
      const binDir = path.join(tmp, "bin");
      await fs.mkdir(binDir, { recursive: true });
      const agyPath = path.join(binDir, process.platform === "win32" ? "agy.exe" : "agy");
      const adapterPath = path.join(binDir, process.platform === "win32" ? "agy-acp.exe" : "agy-acp");
      await fs.writeFile(agyPath, "stub", "utf8");
      await fs.writeFile(adapterPath, "stub", "utf8");
      if (process.platform !== "win32") {
        await fs.chmod(agyPath, 0o755);
        await fs.chmod(adapterPath, 0o755);
      }

      const opts: AntigravityConnectOptions = {
        agentId: "antigravity",
        displayName: "Antigravity",
        transport: "connect",
        agyCommand: agyPath,
        adapterCommand: adapterPath,
        compatibilityShim: true,
        autoContinue: true,
        clearProxyEnv: true,
      };

      const launch = buildLaunchCommand(
        opts,
        { agyPath, adapterPath, nodePath: process.execPath, launchEnv: {} },
        path.join(tmp, "antigravity-acp-shim.mjs"),
      );
      assert.equal(launch.command, process.execPath);
      assert.deepEqual(launch.args, [path.join(tmp, "antigravity-acp-shim.mjs"), adapterPath]);

      const entry = buildAgentEntry(
        opts,
        {
          agyPath,
          adapterPath,
          nodePath: process.execPath,
          launchEnv: { AGY_BIN: agyPath, AGY_ACP_CLEAR_PROXY: "1" },
        },
        path.join(tmp, "antigravity-acp-shim.mjs"),
      );
      assert.equal(entry.id, "antigravity");
      assert.equal(entry.env?.AGY_ACP_CLEAR_PROXY, "1");

      const pluginRoot = path.resolve(import.meta.dirname, "..");
      const registry = makeFakeRegistry();
      let reloads = 0;

      // Native provider present + not enabled -> bootstrap skips without overwriting native provider.
      const nativeSkip = await bootstrapAntigravity(
        opts,
        tmp,
        pluginRoot,
        async () => {
          reloads += 1;
        },
        { registry, hasNativeProvider: true },
      );
      assert.equal(nativeSkip.skipped, true);
      assert.equal(reloads, 0);

      // Explicit enable writes config.json, provider-acp customAgents, shim, and logo.
      const enabled = await enableAntigravity(
        opts,
        tmp,
        pluginRoot,
        async () => {
          reloads += 1;
        },
        { registry },
      );
      assert.equal(enabled.providerId, "acp-antigravity");
      assert.equal(enabled.pickerWrote, true);
      assert.equal(enabled.reloaded, true);
      assert.equal(reloads, 1);

      const status = await readAntigravityStatus(opts, tmp, { probeAuth: false, registry });
      assert.equal(status.enabled, true);
      assert.equal(status.pickerRegistered, true);
      assert.equal(status.drift, undefined);

      const disabled = await disableAntigravity(
        opts,
        tmp,
        async () => {
          reloads += 1;
        },
        { registry },
      );
      assert.equal(disabled.removed, true);
      assert.equal(disabled.pickerRemoved, true);
      assert.equal(reloads, 2);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("dynamically groups effort-suffixed models and maps thought_level in acp-normalize shim", () => {
    const wrapper = createAcpModelWrapper();
    const outboundNew = wrapper.handleOutboundMessage({
      jsonrpc: "2.0",
      id: 10,
      result: {
        sessionId: "sess_1",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "gemini-4-neon-medium",
            options: [
              { value: "gemini-4-neon-low", name: "Gemini 4 Neon Low" },
              { value: "gemini-4-neon-medium", name: "Gemini 4 Neon Medium" },
              { value: "gemini-4-neon-high", name: "Gemini 4 Neon High" },
              { value: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen Low" },
              { value: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen High" },
              { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
            ],
          },
        ],
      },
    });

    const modelOpt = outboundNew.result.configOptions.find((o: { id: string }) => o.id === "model");
    const thoughtOpt = outboundNew.result.configOptions.find(
      (o: { id: string }) => o.id === "thought_level",
    );
    assert.equal(modelOpt.currentValue, "gemini-4-neon");
    assert.deepEqual(
      modelOpt.options.map((o: { value: string }) => o.value),
      ["gemini-4-neon", "gemini-4-hydrogen", "claude-sonnet-4-6"],
    );
    assert.equal(thoughtOpt.currentValue, "medium");
    assert.deepEqual(
      thoughtOpt.options.map((o: { value: string }) => o.value),
      ["low", "medium", "high"],
    );

    const setThought = wrapper.handleInboundMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "session/set_config_option",
      params: { sessionId: "sess_1", configId: "thought_level", value: "high" },
    });
    assert.equal(setThought.params.configId, "model");
    assert.equal(setThought.params.value, "gemini-4-neon-high");

    // Acknowledge thought_level change before switching model family.
    wrapper.handleOutboundMessage({ jsonrpc: "2.0", id: 11, result: {} });

    const switchModel = wrapper.handleInboundMessage({
      jsonrpc: "2.0",
      id: 12,
      method: "session/set_config_option",
      params: { sessionId: "sess_1", configId: "model", value: "gemini-4-hydrogen" },
    });
    assert.equal(switchModel.params.value, "gemini-4-hydrogen-high");
  });

  it("continues on mid-task yields and stops on handoffs or terminal quota errors", () => {
    const turn = new PromptTurn();
    turn.onAgentText("Running the build now, I will check the result once it finishes.");
    assert.equal(turn.shouldContinue("end_turn", null), true);

    const handoff = new PromptTurn();
    handoff.onAgentText("Waiting for your confirmation before continuing.");
    assert.equal(handoff.shouldContinue("end_turn", null), false);

    const quota = new PromptTurn();
    assert.equal(quota.shouldContinue("end_turn", { message: "RESOURCE_EXHAUSTED 429" }), false);
  });
});
