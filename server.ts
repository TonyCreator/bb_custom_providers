// TypeScript | server.ts | BB server entry point for Custom Providers plugin + Antigravity ACP integration

import path from "node:path";
import { fileURLToPath } from "node:url";
import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { installAdapter } from "./src/server/antigravity/adapter-install.ts";
import { resolveDataDir } from "./src/server/antigravity/config.ts";
import {
  bootstrapAntigravity,
  disableAntigravity,
  doctorAntigravity,
  enableAntigravity,
  readAntigravityStatus,
  syncSkillsToGemini,
  type AntigravityConnectOptions,
  type AntigravityStatus,
  type Transport,
} from "./src/server/antigravity/connect.ts";
import { waitForProviderAcp } from "./src/server/antigravity/provider-acp-agents.ts";
import { AutoUpdateController } from "./src/server/auto-update.ts";
import { isManagedPluginRoot, resolvePluginRoot } from "./src/shared/auto-update.ts";
import { createFetchOpenAiClient } from "./src/shared/openai-client.ts";
import { createRpcHandlers } from "./src/server/handlers.ts";
import { ProviderRegistryManager } from "./src/server/provider-registry.ts";
import { rpcContract } from "./src/server/rpc-contract.ts";
import { startSpeedStatsWatcher } from "./src/server/speed-watcher.ts";
import { PluginStore } from "./src/server/store.ts";
import { VoiceServiceManager } from "./src/server/voice-service.ts";
import { TitleServiceManager } from "./src/server/title-service.ts";

export { rpcContract };

const ANTIGRAVITY_OPTED_OUT_KEY = "antigravity:optedOut";

function toStatusWire(status: AntigravityStatus) {
  const { entry: _entry, ...rest } = status;
  return rest;
}

function renderAntigravityStatus(status: AntigravityStatus): string {
  const picker =
    status.pickerRegistered === true
      ? "in picker"
      : status.pickerRegistered === false
        ? "not in picker"
        : status.enabled
          ? "registered"
          : status.nativeProviderPresent
            ? "native BB provider"
            : "not registered";
  const lines = [
    `Provider   ${status.providerId}  ${picker}`,
    `Config     ${status.configPath}`,
    `Transport  ${status.transport}`,
    status.agy
      ? `agy        ${status.agy.path}${status.agy.version ? ` (${status.agy.version})` : ""} — ${status.agy.authState}`
      : "agy        MISSING",
    status.adapterPath ? `adapter    ${status.adapterPath}` : "adapter    MISSING",
  ];
  if (status.drift) {
    lines.push(`Drift      ${status.drift}`);
  }
  return lines.join("\n");
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const pluginRoot = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = bb.server.experimental_dataDir || resolveDataDir();

  const settings = bb.settings.define({
    autoUpdate: {
      type: "boolean",
      default: false,
      label: "Auto-update plugin",
      description:
        "Check GitHub once a day and install updates automatically: pull, build, and reload the plugin.",
    },
    antigravityUsageCliHostId: {
      type: "string",
      default: "",
      label: "Antigravity quota CLI machine ID",
      description:
        "Machine for the optional CLI override. Hosts with an Antigravity pool always use the pool launcher.",
    },
    antigravityUsageCliPath: {
      type: "string",
      default: "",
      label: "Antigravity quota CLI path",
      description:
        "Absolute path to agy or agy.exe on the selected machine. Leave empty to use BB's built-in ACP quota reader.",
    },
    antigravityAutoSetup: {
      type: "boolean",
      default: true,
      label: "Antigravity ACP auto-setup",
      description:
        "Automatically configure acp-antigravity in provider-acp when BB does not already supply it natively.",
    },
    antigravityTransport: {
      type: "select",
      options: ["connect", "cli"],
      default: "connect",
      label: "Antigravity ACP transport",
      description:
        "connect keeps one agy language server warm; cli spawns agy per turn as fallback.",
    },
    antigravityAgyCommand: {
      type: "string",
      default: "",
      label: "Antigravity agy CLI path",
      description: "Absolute path to agy or agy.exe. Empty auto-detects across PATH and ~/.local/bin.",
    },
    antigravityAdapterCommand: {
      type: "string",
      default: "",
      label: "Antigravity ACP adapter path",
      description: "Absolute path to agy-acp or agy-acp.exe. Empty auto-detects or downloads.",
    },
    antigravityCompatibilityShim: {
      type: "boolean",
      default: true,
      label: "Antigravity model normalization shim",
      description:
        "Wrap agy-acp to group effort-suffixed models into families with native Reasoning Effort and auto-continue.",
    },
    antigravityAutoContinue: {
      type: "boolean",
      default: true,
      label: "Antigravity auto-continue on yield",
      description:
        "Keep print-mode ACP turns going when agy exits while mentioning background or pending work.",
    },
    antigravityClearProxyEnv: {
      type: "boolean",
      default: true,
      label: "Antigravity clear inherited proxy env",
      description:
        "Strip HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/AG_LS_PROXY inside the shim so system VPN routes traffic cleanly.",
    },
  });

  const store = new PluginStore({
    kv: bb.storage.kv,
    bbDataDir: dataDir,
    pluginId: bb.pluginId,
  });
  await store.init();

  const autoUpdateRoot =
    process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT?.trim() || resolvePluginRoot(pluginRoot);
  const autoUpdate = new AutoUpdateController({
    root: autoUpdateRoot,
    bridgeDataDir: store.bridgeDataDir,
    pluginId: bb.pluginId,
    isManaged: isManagedPluginRoot(autoUpdateRoot, dataDir, bb.pluginId),
    log: bb.log,
    onChange: () => {
      try {
        bb.rpc.experimental_invalidate(["state", "auto-update"]);
      } catch {
        // Ignore invalidation errors in a minimal test harness.
      }
      try {
        bb.realtime.publish("state-changed", {
          reason: "auto-update",
          timestamp: new Date().toISOString(),
        });
      } catch {
        // Ignore realtime publish errors.
      }
    },
  });

  const autoUpdateStatus = async () => {
    const current = await settings.get();
    return { enabled: Boolean(current.autoUpdate), ...autoUpdate.getStatus() };
  };

  settings.onChange((next, prev) => {
    if (next.autoUpdate && !prev.autoUpdate) {
      void autoUpdate.checkAndUpdate();
    }
  });

  const registry = new ProviderRegistryManager(bb);
  const openAiClient = createFetchOpenAiClient();
  const voiceRegistry = new VoiceServiceManager(bb, store, openAiClient);
  const titleRegistry = new TitleServiceManager(bb, store, openAiClient);

  const getAntigravityOptions = async (): Promise<AntigravityConnectOptions> => {
    const current = await settings.get();
    return {
      agentId: "antigravity",
      displayName: "Antigravity",
      transport: (current.antigravityTransport as Transport) || "connect",
      agyCommand: current.antigravityAgyCommand || "",
      adapterCommand: current.antigravityAdapterCommand || "",
      compatibilityShim: current.antigravityCompatibilityShim !== false,
      autoContinue: current.antigravityAutoContinue !== false,
      clearProxyEnv: current.antigravityClearProxyEnv !== false,
    };
  };

  const hasNativeAntigravityProvider = async (): Promise<boolean> => {
    try {
      const catalog = await bb.sdk.providers.catalog();
      return catalog.some((entry) => entry.id === "acp-antigravity");
    } catch {
      return false;
    }
  };

  const reloadServerConfig = async (): Promise<void> => {
    await bb.sdk.system.reloadConfig();
  };

  const antigravityConnect = {
    status: async () => {
      const [opts, nativeProviderPresent] = await Promise.all([
        getAntigravityOptions(),
        hasNativeAntigravityProvider(),
      ]);
      const status = await readAntigravityStatus(opts, dataDir, {
        registry: bb.sdk?.plugins,
        hasNativeProvider: nativeProviderPresent,
      });
      return toStatusWire(status);
    },
    enable: async () => {
      try {
        await bb.storage.kv.delete(ANTIGRAVITY_OPTED_OUT_KEY);
        const opts = await getAntigravityOptions();
        const result = await enableAntigravity(opts, dataDir, pluginRoot, reloadServerConfig, {
          registry: bb.sdk?.plugins,
        });
        const status = await antigravityConnect.status();
        return {
          ok: true,
          message: result.reloaded
            ? `${result.providerId} подключён и доступен в списке провайдеров BB.`
            : `Записано в ${result.configPath}. Перезагрузи конфиг BB (${result.reloadError ?? "reload failed"}).`,
          status,
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    disable: async () => {
      try {
        await bb.storage.kv.set(ANTIGRAVITY_OPTED_OUT_KEY, true);
        const opts = await getAntigravityOptions();
        const result = await disableAntigravity(opts, dataDir, reloadServerConfig, {
          registry: bb.sdk?.plugins,
        });
        const status = await antigravityConnect.status();
        return {
          ok: true,
          message: result.removed
            ? "Регистрация acp-antigravity из Custom Providers удалена."
            : "Запись acp-antigravity в настройках не найдена.",
          status,
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    install: async (force = false) => {
      try {
        const adapter = await installAdapter({ force });
        await bb.storage.kv.delete(ANTIGRAVITY_OPTED_OUT_KEY);
        const opts = await getAntigravityOptions();
        const result = await enableAntigravity(opts, dataDir, pluginRoot, reloadServerConfig, {
          registry: bb.sdk?.plugins,
        });
        const status = await antigravityConnect.status();
        return {
          ok: true,
          message: adapter.downloaded
            ? `Адаптер скачан (${adapter.path}) и ${result.providerId} подключён к BB.`
            : `Адаптер найден (${adapter.path}) и ${result.providerId} подключён к BB.`,
          status,
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    doctor: async () => {
      const [opts, nativeProviderPresent] = await Promise.all([
        getAntigravityOptions(),
        hasNativeAntigravityProvider(),
      ]);
      const report = await doctorAntigravity(opts, dataDir, pluginRoot, {
        registry: bb.sdk?.plugins,
        hasNativeProvider: nativeProviderPresent,
      });
      return {
        status: toStatusWire(report.status),
        ...(report.handshake ? { handshake: report.handshake } : {}),
      };
    },
  };

  const handlers = createRpcHandlers({
    bb,
    store,
    registry,
    voiceRegistry,
    titleRegistry,
    openAiClient,
    antigravityUsageCli: async (hostId) => {
      const values = await settings.get();
      return hostId === values.antigravityUsageCliHostId.trim()
        ? values.antigravityUsageCliPath.trim() || undefined
        : undefined;
    },
    antigravityConnect,
    autoUpdate: {
      status: autoUpdateStatus,
      setEnabled: async (enabled) => {
        await settings.experimental_set({ autoUpdate: enabled });
        if (enabled) void autoUpdate.checkAndUpdate();
        return autoUpdateStatus();
      },
    },
  });

  bb.rpc.register(rpcContract, handlers);
  registry.reconcileAll(store.getProviders());
  voiceRegistry.reconcileAll(store.getProviders());
  titleRegistry.reconcileAll(store.getProviders());

  if (typeof bb.cli?.register === "function") {
    bb.cli.register(
      defineCli({
        name: "custom-providers",
        summary: "Manage Custom Providers and Antigravity ACP integration",
        commands: {
          "antigravity status": cliCommand({
            summary: "Show Antigravity ACP connection status",
            options: { json: { type: "boolean", description: "Output JSON" } },
            async run({ options }) {
              const opts = await getAntigravityOptions();
              const nativeProviderPresent = await hasNativeAntigravityProvider();
              const status = await readAntigravityStatus(opts, dataDir, {
                registry: bb.sdk?.plugins,
                hasNativeProvider: nativeProviderPresent,
              });
              const stdout = options.json
                ? JSON.stringify(toStatusWire(status), null, 2)
                : renderAntigravityStatus(status);
              return { exitCode: 0, stdout: `${stdout}\n` };
            },
          }),
          "antigravity doctor": cliCommand({
            summary: "Check agy CLI, auth, and live ACP adapter handshake",
            options: { json: { type: "boolean", description: "Output JSON" } },
            async run({ options }) {
              const report = await antigravityConnect.doctor();
              const stdout = options.json
                ? JSON.stringify(report, null, 2)
                : `${renderAntigravityStatus(report.status as AntigravityStatus)}\n\nACP: ${
                    report.handshake?.ok
                      ? `ok (${report.handshake.agentName ?? "agent"} ${report.handshake.version ?? ""})`.trim()
                      : `FAILED (${report.handshake?.error ?? "adapter missing"})`
                  }`;
              return { exitCode: 0, stdout: `${stdout}\n` };
            },
          }),
          "antigravity install": cliCommand({
            summary: "Download agy-acp if needed and enable acp-antigravity",
            options: { force: { type: "boolean", description: "Re-download adapter binary" } },
            async run({ options }) {
              const res = await antigravityConnect.install(Boolean(options.force));
              return {
                exitCode: res.ok ? 0 : 1,
                stdout: res.ok ? `${res.message}\n` : "",
                stderr: res.ok ? "" : `${res.message}\n`,
              };
            },
          }),
          "antigravity enable": cliCommand({
            summary: "Enable acp-antigravity in BB",
            async run() {
              const res = await antigravityConnect.enable();
              return {
                exitCode: res.ok ? 0 : 1,
                stdout: res.ok ? `${res.message}\n` : "",
                stderr: res.ok ? "" : `${res.message}\n`,
              };
            },
          }),
          "antigravity disable": cliCommand({
            summary: "Remove acp-antigravity registration managed by Custom Providers",
            async run() {
              const res = await antigravityConnect.disable();
              return {
                exitCode: res.ok ? 0 : 1,
                stdout: res.ok ? `${res.message}\n` : "",
                stderr: res.ok ? "" : `${res.message}\n`,
              };
            },
          }),
        },
      }),
    );
  }

  if (typeof bb.background?.service === "function") {
    bb.background.service("antigravity-auto-setup", {
      async start(signal) {
        if (signal.aborted) return;
        const currentSettings = await settings.get();
        if (currentSettings.antigravityAutoSetup === false) return;
        if (await bb.storage.kv.get<boolean>(ANTIGRAVITY_OPTED_OUT_KEY)) return;
        try {
          if (bb.sdk?.plugins) {
            await waitForProviderAcp(bb.sdk.plugins, signal);
          }
          const nativeProviderPresent = await hasNativeAntigravityProvider();
          const result = await bootstrapAntigravity(
            await getAntigravityOptions(),
            dataDir,
            pluginRoot,
            reloadServerConfig,
            {
              registry: bb.sdk?.plugins,
              hasNativeProvider: nativeProviderPresent,
            },
          );
          if (result.skipped) {
            bb.log.info(`antigravity auto-setup skipped (${result.reason ?? "ok"})`);
          } else {
            bb.log.info(`antigravity auto-setup registered ${result.apply?.providerId}`);
          }
          await syncSkillsToGemini(dataDir);
        } catch (error) {
          if (signal.aborted) return;
          bb.log.warn(`antigravity auto-setup skipped: ${(error as Error).message}`);
        }
      },
    });
  }

  if (typeof bb.background?.schedule === "function") {
    // Daily check at 04:00 server-local time; the schedule row is durable and
    // catches up one missed run after a restart.
    bb.background.schedule("auto-update", "0 4 * * *", async () => {
      const current = await settings.get();
      if (!current.autoUpdate) return;
      await autoUpdate.checkAndUpdate();
    });
  }

  // The bridge appends throughput samples from the host process; the server
  // turns each append into one realtime signal so badges refresh live.
  const speedWatcher = startSpeedStatsWatcher(bb, store.bridgeDataDir);

  bb.onDispose(() => {
    speedWatcher.dispose();
    voiceRegistry.disposeAll();
    titleRegistry.disposeAll();
    registry.disposeAll();
  });
}
