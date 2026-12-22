// TypeScript | src/server/title-service.ts | Dynamic bb.experimental_aiServices registration for custom providers with titleModel

import type { BbPluginApi, PluginAiServiceStatus } from "@get-bb/plugin-sdk";
import type { OpenAiClient } from "../shared/openai-client.ts";
import type { StoredProviderConfig } from "../shared/schemas.ts";
import type { PluginStore } from "./store.ts";

const TITLE_MAX_TOKENS = 96;
const TITLE_DEFAULT_TIMEOUT_MS = 30_000;

/** System instruction kept short: bb already sends a complete title prompt. */
const TITLE_SYSTEM_PROMPT =
  "You write short thread titles. Reply with the title only, without quotes or trailing punctuation.";

/** Service id of the text AI service registered for one provider. */
export function titleServiceId(providerId: string): string {
  return `${providerId}-text`;
}

/**
 * Model that answers thread titles for one provider: the explicit title model,
 * then the provider default model, then the first discovered model.
 */
export function resolveTitleModel(provider: StoredProviderConfig): string | null {
  const explicit = provider.titleModel?.trim();
  if (explicit) return explicit;
  const fallback = provider.defaultModel?.trim();
  if (fallback) return fallback;
  const discovered = provider.verification.cachedModels?.[0]?.trim();
  return discovered ? discovered : null;
}

/**
 * Manages BB `experimental_aiServices` text registrations backed by custom
 * providers that define `titleModel`. The service answers thread titles and
 * commit messages.
 */
export class TitleServiceManager {
  private readonly bb: BbPluginApi;
  private readonly store: PluginStore;
  private readonly openAiClient: OpenAiClient;
  private readonly active = new Map<string, { titleModel: string; dispose(): void }>();

  constructor(bb: BbPluginApi, store: PluginStore, openAiClient: OpenAiClient) {
    this.bb = bb;
    this.store = store;
    this.openAiClient = openAiClient;
  }

  private getAiServicesApi() {
    return (
      this.bb as unknown as {
        experimental_aiServices?: BbPluginApi["experimental_aiServices"];
      }
    ).experimental_aiServices;
  }

  disposeProvider(providerId: string): void {
    const existing = this.active.get(providerId);
    if (!existing) return;
    this.active.delete(providerId);
    try {
      existing.dispose();
    } catch (err) {
      this.bb.log.warn(
        `Failed to dispose text AI service "${providerId}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  disposeAll(): void {
    for (const providerId of Array.from(this.active.keys())) {
      this.disposeProvider(providerId);
    }
  }

  private buildStatus(providerId: string): PluginAiServiceStatus {
    const current = this.store.getProvider(providerId);
    if (!current) {
      return { ready: false, message: "Provider not found" };
    }
    if (!current.enabled) {
      return { ready: false, message: `Provider "${current.displayName}" is disabled` };
    }
    if (resolveTitleModel(current) === null) {
      return { ready: false, message: "No model is available for thread titles" };
    }
    if (current.proxyId) {
      const proxy = this.store.getProxy(current.proxyId);
      if (proxy && !proxy.enabled) {
        return { ready: false, message: `Assigned proxy "${proxy.name}" is disabled` };
      }
    }
    if (current.verification.status === "error") {
      return {
        ready: false,
        message: current.verification.error || `Provider "${current.displayName}" check failed`,
      };
    }
    return { ready: true };
  }

  syncProvider(provider: StoredProviderConfig): void {
    this.disposeProvider(provider.id);

    const aiServices = this.getAiServicesApi();
    const model = resolveTitleModel(provider);
    if (!aiServices || !provider.enabled || model === null) {
      return;
    }

    const displayName = `${provider.displayName} (${model})`.slice(0, 64);

    try {
      const handle = aiServices.register({
        id: titleServiceId(provider.id),
        displayName,
        status: async () => this.buildStatus(provider.id),
        complete: async (prompt, { signal }) => {
          const current = this.store.getProvider(provider.id);
          const currentModel = current ? resolveTitleModel(current) : null;
          if (!current || !current.enabled || currentModel === null) {
            throw new Error(`Title provider "${provider.displayName}" is unavailable.`);
          }
          const apiKey = this.store.getProviderApiKey(current.id);
          const proxyUrl = this.store.resolveProxyUrlForRequest(current.proxyId);
          const maxBudgetMs = Math.min(current.requestTimeoutSec * 1000, TITLE_DEFAULT_TIMEOUT_MS);

          const result = await this.openAiClient.streamChatCompletion({
            baseUrl: current.baseUrl,
            fallbackBaseUrl: current.fallbackBaseUrl ?? null,
            apiKey,
            proxyUrl,
            apiMode: current.apiMode,
            clientProfile: current.clientProfile,
            model: currentModel,
            messages: [
              { role: "system", content: TITLE_SYSTEM_PROMPT },
              { role: "user", content: prompt },
            ],
            maxTokens: TITLE_MAX_TOKENS,
            timeoutMs: maxBudgetMs,
            signal,
          });

          const text = (result.text ?? "").trim();
          if (text.length === 0) {
            throw new Error(`Model "${currentModel}" returned an empty title.`);
          }
          return text;
        },
      });

      this.active.set(provider.id, {
        titleModel: model,
        dispose: () => handle.dispose(),
      });
    } catch (err) {
      this.bb.log.warn(
        `Failed to register text AI service for "${provider.id}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  reconcileAll(providers: readonly StoredProviderConfig[]): void {
    this.disposeAll();
    for (const provider of providers) {
      if (provider.enabled && resolveTitleModel(provider) !== null) {
        this.syncProvider(provider);
      }
    }
  }
}
