// TypeScript | src/bridge/runtime-config.ts | Runtime resolution of provider config, 0600 secrets, and proxy URL for bb.host

import { readBridgeConfig, readBridgeSecrets } from "../shared/bridge-storage.ts";
import type { StoredProviderConfig, StoredProxyConfig } from "../shared/schemas.ts";
import { buildAuthenticatedProxyUrl } from "../shared/secret-utils.ts";

export interface RuntimeProviderConfig {
  provider: StoredProviderConfig;
  apiKey: string | null;
  proxy: StoredProxyConfig | null;
  proxyUrl: string | null;
  requestTimeoutMs: number;
}

export function readRuntimeProvider(
  bridgeDataDir: string,
  providerId: string,
): RuntimeProviderConfig {
  const trimmedId = providerId.trim();
  if (!trimmedId) {
    throw new Error("Missing providerId in bridge request.");
  }

  const config = readBridgeConfig(bridgeDataDir);
  if (!config) {
    throw new Error(
      `Custom Providers configuration not found for provider "${trimmedId}". Configure it in Custom Providers.`,
    );
  }

  const provider = config.providers.find((entry) => entry.id === trimmedId);
  if (!provider) {
    throw new Error(`Custom provider "${trimmedId}" was not found in configuration.`);
  }

  if (!provider.enabled) {
    throw new Error(`Custom provider "${trimmedId}" is currently disabled.`);
  }

  const secrets = readBridgeSecrets(bridgeDataDir);
  const rawApiKey = secrets.providerKeys[provider.id];
  const apiKey = typeof rawApiKey === "string" && rawApiKey.trim().length > 0 ? rawApiKey : null;

  let proxy: StoredProxyConfig | null = null;
  let proxyUrl: string | null = null;

  if (provider.proxyId) {
    const foundProxy = config.proxies.find((entry) => entry.id === provider.proxyId) ?? null;
    if (foundProxy && foundProxy.enabled) {
      proxy = foundProxy;
      const cred = secrets.proxyCredentials[foundProxy.id] ?? null;
      proxyUrl = buildAuthenticatedProxyUrl(foundProxy.url, cred);
    }
  }

  return {
    provider,
    apiKey,
    proxy,
    proxyUrl,
    requestTimeoutMs: provider.requestTimeoutSec * 1000,
  };
}
