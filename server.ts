// TypeScript | server.ts | BB server entry point for Custom Providers plugin

import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFetchOpenAiClient } from "./src/shared/openai-client.ts";
import { createRpcHandlers } from "./src/server/handlers.ts";
import { ProviderRegistryManager } from "./src/server/provider-registry.ts";
import { rpcContract } from "./src/server/rpc-contract.ts";
import { PluginStore } from "./src/server/store.ts";

export { rpcContract };

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const store = new PluginStore({
    kv: bb.storage.kv,
    bbDataDir: bb.server.experimental_dataDir,
    pluginId: bb.pluginId,
  });
  await store.init();

  const registry = new ProviderRegistryManager(bb);
  const openAiClient = createFetchOpenAiClient();
  const handlers = createRpcHandlers({
    bb,
    store,
    registry,
    openAiClient,
  });

  bb.rpc.register(rpcContract, handlers);
  registry.reconcileAll(store.getProviders());

  bb.onDispose(() => {
    registry.disposeAll();
  });
}
