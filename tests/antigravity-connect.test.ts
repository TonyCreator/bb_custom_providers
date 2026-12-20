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
import { directEnv } from "../src/server/antigravity/discover.ts";
import {
  cancelAllAntigravityLogins,
  cancelAntigravityLogin,
  completeAntigravityLogin,
  extractAuthUrl,
  startAntigravityLogin,
} from "../src/server/antigravity/login.ts";
import {
  bootstrapAntigravity,
  buildOfficialAgentEntry,
  describeOfficialDrift,
  doctorAntigravity,
  disableAntigravity,
  enableAntigravity,
  readAntigravityStatus,
  type AntigravityConnectOptions,
} from "../src/server/antigravity/connect.ts";
import {
  customAgentsHas,
  toCustomAgentsEntry,
  readProviderAcpAgents,
  removeProviderAcpAgent,
  upsertProviderAcpAgent,
  type PluginSettingsClient,
} from "../src/server/antigravity/provider-acp-agents.ts";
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
        command: "agy",
        args: ["acp"],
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
        command: "agy",
        args: ["acp"],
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

  const options: AntigravityConnectOptions = {
    agentId: "antigravity", displayName: "Antigravity", agyCommand: "/bin/agy",
  };
  const cleared = {
    AG_LS_PROXY: "", HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "",
    ag_ls_proxy: "", http_proxy: "", https_proxy: "", all_proxy: "",
  };

  it("registers only agy acp and explicitly clears all proxy overrides", () => {
    const entry = buildOfficialAgentEntry(options.agyCommand, options);
    assert.deepEqual(entry, {
      id: "antigravity", displayName: "Antigravity", command: "/bin/agy", args: ["acp"],
      env: cleared, dialect: "antigravity", providerUsage: true, supportsManualCompaction: true,
      permissionCli: { full: ["--dangerously-skip-permissions"], insertAfterArgs: 1 },
    });
    const legacy = { ...entry, icon: "old", logo: "old" };
    assert.deepEqual(toCustomAgentsEntry(legacy), entry);
    assert.equal(describeOfficialDrift(entry, entry.command), undefined);
    for (const change of [
      legacy, { command: "node" }, { args: ["acp", "extra"] }, { dialect: "other" },
      { env: {} }, { env: { ...cleared, HOME: "/tmp" } }, { permissionCli: {} },
      { providerUsage: false }, { supportsManualCompaction: false },
    ]) assert.ok(describeOfficialDrift({ ...entry, ...change }, entry.command));
    for (const key of Object.keys(cleared)) {
      const env = { ...cleared, [key]: "inherited" };
      assert.ok(describeOfficialDrift({ ...entry, env }, entry.command)?.includes(key));
    }
  });

  it("clears inherited routing without modifying HOME, PATH or the parent", () => {
    const source = { ...cleared, HOME: "/home/user", PATH: "/bin", Http_Proxy: "invalid" };
    assert.deepEqual(directEnv(source), { HOME: source.HOME, PATH: source.PATH });
    assert.equal(source.Http_Proxy, "invalid");
  });

  it("detects a missing executable without registering a broken command", async () => {
    const missing = { ...options, agyCommand: path.resolve("nonexistent", "agy") };
    const result = await bootstrapAntigravity(missing, os.tmpdir());
    assert.equal(result.skipped, true);
    assert.equal(result.status.agyMissing, true);
    await assert.rejects(enableAntigravity(missing, os.tmpdir()), /agy CLI/);
  });

  it("migrates both registries, checks status and Doctor, repairs drift and disables cleanly",
    { skip: process.platform === "win32" }, async (t) => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bb-agy-connect-"));
      const home = process.env.HOME;
      process.env.HOME = tmp;
      t.after(async () => {
        if (home === undefined) delete process.env.HOME;
        else process.env.HOME = home;
        await fs.rm(tmp, { recursive: true, force: true });
      });
      const agyCommand = path.join(tmp, "agy");
      await fs.writeFile(agyCommand, `#!/bin/sh
case "$*" in
  --version) echo 1.6.1 ;;
  'login --status') echo 'Signed in as test@example.test (Google OAuth).' ;;
  models) printf 'model1\\tOne\\nmodel2\\tTwo\\n' ;;
  acp) read -r request
    case "$request" in
      *initialize*) echo '{"id":1,"result":{"agentInfo":{"name":"AG","version":"1.6.1"}}}' ;;
      *) exit 2 ;;
    esac ;;
  *) exit 1 ;;
esac\n`, { mode: 0o755 });
      const opts = { ...options, agyCommand };
      const other = { id: "other", command: "other" };
      const oldAgents = [other, { id: "antigravity-native" }, { id: "antigravity", command: "old" }];
      const config = path.join(tmp, "config.json");
      await writeConfig(config, { theme: "dark", customAcpAgents: oldAgents });
      const registry = makeFakeRegistry(JSON.stringify(oldAgents));
      const context = { registry, hasNativeProvider: true };
      const before = await readAntigravityStatus(opts, tmp, { ...context, probeAuth: false });
      assert.equal(before.enabled, false);
      assert.match(before.drift ?? "", /antigravity-native/);
      const applied = await bootstrapAntigravity(opts, tmp, context);
      assert.equal(applied.skipped, false);
      assert.equal(applied.status.enabled, true);
      assert.equal(applied.status.providerId, "acp-antigravity");
      assert.equal(applied.status.drift, undefined);
      assert.deepEqual(await readConfig(config), { theme: "dark", customAcpAgents: [other] });
      const entry = buildOfficialAgentEntry(agyCommand, opts);
      assert.deepEqual(await readProviderAcpAgents(registry), [other, entry]);
      assert.equal((await bootstrapAntigravity(opts, tmp, context)).skipped, true);
      assert.equal((await enableAntigravity(opts, tmp, context)).pickerWrote, false);
      const report = await doctorAntigravity(opts, tmp, context);
      assert.deepEqual(report.status.agy, {
        path: agyCommand, version: "1.6.1", email: "test@example.test", modelCount: 2, authState: "ok",
      });
      assert.deepEqual(report.handshake, { ok: true, agentName: "AG", version: "1.6.1" });
      await upsertProviderAcpAgent(registry, { ...entry, env: { ...cleared, AG_LS_PROXY: "invalid" } });
      const drift = await readAntigravityStatus(opts, tmp, { ...context, probeAuth: false });
      assert.match(drift.drift ?? "", /AG_LS_PROXY/);
      assert.equal(drift.enabled, false);
      assert.equal((await enableAntigravity(opts, tmp, context)).pickerWrote, true);
      assert.equal((await disableAntigravity(opts, tmp, context)).removed, true);
      assert.deepEqual(await readProviderAcpAgents(registry), [other]);
      assert.equal((await disableAntigravity(opts, tmp, context)).removed, false);
      assert.equal((await readAntigravityStatus(opts, tmp, { ...context, probeAuth: false })).enabled, false);
    });

  const url = "https://accounts.google.com/o/oauth2/auth?client_id=test&state=abc";
  it("extracts the Google login URL only", () => {
    assert.equal(extractAuthUrl(`Open:\n${url}\x1b[0m\nEnter code:`), url);
    assert.equal(extractAuthUrl(`(${url})`), url);
    assert.equal(extractAuthUrl(`${url}.`), url);
    assert.equal(extractAuthUrl(`${url}),`), url);
    assert.equal(extractAuthUrl("https://accounts.google.com.example.test/login"), null);
    assert.equal(extractAuthUrl("No link yet"), null);
  });

  it("reports malformed provider-acp customAgents as drift", async () => {
    const registry = makeFakeRegistry("{bad");
    const status = await readAntigravityStatus(options, os.tmpdir(), {
      probeAuth: false,
      registry,
    });
    assert.equal(status.enabled, false);
    assert.equal(status.pickerRegistered, false);
    assert.match(status.drift ?? "", /not valid JSON/i);
  });

  it("runs one login, sends the code on stdin, and cancels pending sign-in",
    { skip: process.platform === "win32" }, async (t) => {
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bb-agy-login-"));
      t.after(async () => {
        cancelAllAntigravityLogins();
        await fs.rm(tmp, { recursive: true, force: true });
      });
      const cli = path.join(tmp, "agy");
      await fs.writeFile(cli, `#!/bin/sh
[ "$*" = 'login --no-browser' ] || exit 1
echo '${url}' >&2
read -r code
echo "$code" >&2
[ "$code" = 'example' ]\n`, { mode: 0o755 });
      const first = await startAntigravityLogin(cli);
      assert.equal(first.authUrl, url);
      const second = await startAntigravityLogin(cli);
      assert.equal(cancelAntigravityLogin(first.sessionId), false);
      const multiline = await completeAntigravityLogin(second.sessionId, "line1\nline2");
      assert.equal(multiline.ok, false);
      assert.match(multiline.message, /одной строкой/);
      assert.equal((await completeAntigravityLogin(second.sessionId, "example")).ok, true);
      assert.equal((await completeAntigravityLogin(second.sessionId, "example")).ok, false);
      const third = await startAntigravityLogin(cli);
      const failure = await completeAntigravityLogin(third.sessionId, "rejected-code");
      assert.equal(failure.ok, false);
      assert.doesNotMatch(failure.message, /rejected-code/);
      const last = await startAntigravityLogin(cli);
      assert.equal(cancelAntigravityLogin(last.sessionId), true);
      assert.equal((await completeAntigravityLogin(last.sessionId, "example")).ok, false);
    });
});
