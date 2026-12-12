// TypeScript | server.ts | BB server entry point for Custom Providers plugin

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFetchOpenAiClient } from "./src/shared/openai-client.ts";
import { createRpcHandlers } from "./src/server/handlers.ts";
import { ProviderRegistryManager } from "./src/server/provider-registry.ts";
import { rpcContract } from "./src/server/rpc-contract.ts";
import { startSpeedStatsWatcher } from "./src/server/speed-watcher.ts";
import { PluginStore } from "./src/server/store.ts";
import { VoiceServiceManager } from "./src/server/voice-service.ts";

export { rpcContract };

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    antigravityUsageCliHostId: {
      type: "string", default: "", label: "Antigravity quota CLI machine ID",
      description: "Machine for the optional CLI override. Hosts with an Antigravity pool always use the pool launcher.",
    },
    antigravityUsageCliPath: {
      type: "string", default: "", label: "Antigravity quota CLI path",
      description: "Absolute path to agy or agy.exe on the selected machine. Leave empty to use BB's built-in ACP quota reader.",
    },
  });
  const store = new PluginStore({
    kv: bb.storage.kv,
    bbDataDir: bb.server.experimental_dataDir,
    pluginId: bb.pluginId,
  });
  await store.init();

  const registry = new ProviderRegistryManager(bb);
  const openAiClient = createFetchOpenAiClient();
  const voiceRegistry = new VoiceServiceManager(bb, store, openAiClient);
  const handlers = createRpcHandlers({
    bb,
    store,
    registry,
    voiceRegistry,
    openAiClient,
    antigravityUsageCli: async (hostId) => {
      const values = await settings.get();
      return hostId === values.antigravityUsageCliHostId.trim()
        ? values.antigravityUsageCliPath.trim() || undefined
        : undefined;
    },
  });

  bb.rpc.register(rpcContract, handlers);
  registry.reconcileAll(store.getProviders());
  voiceRegistry.reconcileAll(store.getProviders());

  // The bridge appends throughput samples from the host process; the server
  // turns each append into one realtime signal so badges refresh live.
  const speedWatcher = startSpeedStatsWatcher(bb, store.bridgeDataDir);

  bb.onDispose(() => {
    speedWatcher.dispose();
    voiceRegistry.disposeAll();
    registry.disposeAll();
  });
}
