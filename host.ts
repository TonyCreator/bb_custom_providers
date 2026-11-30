// TypeScript | host.ts | BB host entry exporting experimental_providerBridge for Custom Providers

import {
  experimental_defineProviderBridge,
  type ProviderBridgeContext,
} from "@get-bb/plugin-sdk/provider-bridge";
import { createCustomProvidersBridge } from "./src/bridge/bridge.ts";

let bridgeDataDir = "";

const bridge = createCustomProvidersBridge({
  getBridgeDataDir: () => {
    if (!bridgeDataDir) {
      throw new Error("Provider bridge dataDir has not been initialized.");
    }
    return bridgeDataDir;
  },
});

export const experimental_providerBridge = experimental_defineProviderBridge({
  start(context: ProviderBridgeContext) {
    bridgeDataDir = context.dataDir;
  },
  handleLine(line: string) {
    bridge.handleLine(line);
  },
  onClose() {
    bridge.dispose();
  },
  onSigterm() {
    bridge.dispose();
  },
  onSigint() {
    bridge.dispose();
  },
});
