// TypeScript | src/server/handlers.ts | RPC handlers for custom providers, connection testing, and proxy pool

import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import {
  isFfmpegAvailable,
  OpenAiHttpError,
  type OpenAiClient,
} from "../shared/openai-client.ts";
import { antigravityHostContract, antigravityUsageOutput } from "../shared/antigravity-usage-contract.ts";
import { readLimitSnapshots } from "../shared/rate-limits.ts";
import { readSpeedSamples } from "../shared/speed-stats.ts";
import { budgetWindow } from "../shared/usage-windows.ts";
import { readContextUsage } from "../shared/context-usage.ts";
import {
  fetchOpenRouterCatalog,
  isOpenRouterBaseUrl,
  type OpenRouterCatalog,
  type OpenRouterCatalogParams,
} from "../shared/openrouter-catalog.ts";
import { COLOR_PALETTE, ICON_NAMES, isBrandIconName, pickAutoColorId } from "../shared/palette.ts";
import { testProxy, type TestProxyInput, type TestProxyOutput } from "../shared/proxy-transport.ts";
import { DEFAULT_REQUEST_TIMEOUT_SEC, MAX_CACHED_MODELS } from "../shared/schemas.ts";
import {
  buildAuthenticatedProxyUrl,
  sanitizeProxyUrl,
  slugifyDisplayName,
} from "../shared/secret-utils.ts";
import type { ProviderRegistryManager } from "./provider-registry.ts";
import type {
  AntigravityConnectActionResult,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
  AutoUpdateStatusView,
  rpcContract,
  VoiceStateView,
} from "./rpc-contract.ts";
import type { PluginStore } from "./store.ts";
import type { VoiceServiceManager } from "./voice-service.ts";
import { titleServiceId, type TitleServiceManager } from "./title-service.ts";

function buildSyntheticProbeWavFile(): File {
  const sampleRate = 16000;
  const durationSec = 0.6;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return new File([buf], "probe.wav", { type: "audio/wav" });
}

function decodeAudioBase64(raw: string): Buffer {
  const commaIdx = raw.indexOf(",");
  const payload = raw.startsWith("data:") && commaIdx !== -1 ? raw.slice(commaIdx + 1) : raw;
  return Buffer.from(payload.trim(), "base64");
}

/**
 * Points the BB "thread-title" AI task at this provider when the user still
 * keeps the default "automatic" choice and nothing else answers titles.
 */
async function selectTitleServiceIfAutomatic(
  bb: BbPluginApi,
  provider: { id: string; enabled: boolean; titleModel?: string | null } | null,
): Promise<void> {
  if (!provider || !provider.enabled || !provider.titleModel) return;
  try {
    const state = await bb.sdk.system.aiServices();
    if (state.selections["thread-title"].mode !== "automatic") return;
    await bb.sdk.system.setAiServiceSelection({
      task: "thread-title",
      selection: {
        mode: "service",
        pluginId: bb.pluginId,
        serviceId: titleServiceId(provider.id),
      },
    });
  } catch (err) {
    bb.log.warn(
      `Could not select the title AI service for "${provider.id}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export interface CreateRpcHandlersDeps {
  bb: BbPluginApi;
  store: PluginStore;
  registry: ProviderRegistryManager;
  voiceRegistry?: VoiceServiceManager;
  titleRegistry?: TitleServiceManager;
  antigravityUsageCli?: (hostId: string) => Promise<string | undefined>;
  antigravityConnect?: {
    status: () => Promise<AntigravityConnectStatusView>;
    enable: () => Promise<AntigravityConnectActionResult>;
    disable: () => Promise<AntigravityConnectActionResult>;
    install: (force?: boolean) => Promise<AntigravityConnectActionResult>;
    doctor: () => Promise<AntigravityConnectDoctorResult>;
  };
  autoUpdate?: {
    status: () => Promise<AutoUpdateStatusView>;
    setEnabled: (enabled: boolean) => Promise<AutoUpdateStatusView>;
  };
  openAiClient: OpenAiClient;
  testProxyFn?: (input: TestProxyInput) => Promise<TestProxyOutput>;
  fetchOpenRouterCatalogFn?: (params: OpenRouterCatalogParams) => Promise<OpenRouterCatalog>;
}

export function createRpcHandlers(
  deps: CreateRpcHandlersDeps,
): PluginRpcHandlers<typeof rpcContract> {
  const { bb, store, registry, voiceRegistry, titleRegistry, openAiClient } = deps;
  const runTestProxy = deps.testProxyFn ?? testProxy;
  const runFetchOpenRouterCatalog = deps.fetchOpenRouterCatalogFn ?? fetchOpenRouterCatalog;

  const notifyChange = (reason: string, tags: string[], meta?: Record<string, string>) => {
    try {
      bb.rpc.experimental_invalidate(tags);
    } catch {
      // Ignore if invalidation is unavailable in a minimal test harness.
    }
    try {
      bb.realtime.publish("state-changed", {
        reason,
        timestamp: new Date().toISOString(),
        ...(meta ?? {}),
      });
    } catch {
      // Ignore realtime publish errors.
    }
  };

  const toProviderViews = () =>
    store
      .getProviders()
      .map((provider) =>
        store.toProviderView(provider, registry.getRegistrationError(provider.id)),
      );

  const toProxyViews = () => store.getProxies().map((proxy) => store.toProxyView(proxy));

  return {
    async get_state() {
      return {
        pluginId: bb.pluginId,
        providers: toProviderViews(),
        proxies: toProxyViews(),
        palette: COLOR_PALETTE.map((preset) => ({
          id: preset.id,
          label: preset.label,
          tint: { ...preset.tint },
        })),
        icons: [...ICON_NAMES],
      };
    },

    async list_providers() {
      return {
        providers: toProviderViews(),
      };
    },

    async create_provider(input) {
      const candidateId = input.id ?? slugifyDisplayName(input.displayName);

      if (store.getProvider(candidateId)) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `Provider with ID "${candidateId}" already exists.`,
        });
      }

      if (input.proxyId && !store.getProxy(input.proxyId)) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Selected proxy "${input.proxyId}" does not exist.`,
        });
      }

      const ownIds = new Set(store.getProviders().map((p) => p.id));
      const collisionMessage = await registry.checkExternalCollision(candidateId, ownIds);
      if (collisionMessage) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: collisionMessage,
        });
      }

      const created = await store.createProvider({
        id: candidateId,
        displayName: input.displayName,
        baseUrl: input.baseUrl,
        apiMode: input.apiMode,
        clientProfile: input.clientProfile,
        apiKey: input.apiKey,
        proxyId: input.proxyId ?? null,
        defaultModel: input.defaultModel ?? null,
        modelProviderRouting: input.modelProviderRouting,
        contextWindow: input.contextWindow,
        discoverModels: input.discoverModels,
        requestTimeoutSec: input.requestTimeoutSec,
        enabled: input.enabled,
        tokenBudget: input.tokenBudget,
        voiceModel: input.voiceModel,
        voiceFallbackModels: input.voiceFallbackModels,
        voiceLanguage: input.voiceLanguage,
        voicePrompt: input.voicePrompt,
        titleModel: input.titleModel,
        openRouterRouting: input.openRouterRouting,
      });

      try {
        registry.syncProvider(created, { throwOnError: true });
        voiceRegistry?.syncProvider(created);
        titleRegistry?.syncProvider(created);
      } catch (err) {
        await store.rollbackProvider(created.id);
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message:
            err instanceof Error
              ? err.message
              : `Could not register provider "${created.id}" in BB.`,
        });
      }

      await selectTitleServiceIfAutomatic(bb, created);
      notifyChange("provider:created", ["state", "providers"], { providerId: created.id });
      return {
        provider: store.toProviderView(created, registry.getRegistrationError(created.id)),
      };
    },

    async update_provider(input) {
      const existing = store.getProvider(input.id);
      if (!existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      if (input.proxyId && !store.getProxy(input.proxyId)) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Selected proxy "${input.proxyId}" does not exist.`,
        });
      }

      const updated = await store.updateProvider(input.id, {
        displayName: input.displayName,
        baseUrl: input.baseUrl,
        apiMode: input.apiMode,
        clientProfile: input.clientProfile,
        apiKey: input.apiKey,
        clearApiKey: input.clearApiKey,
        proxyId: input.proxyId,
        defaultModel: input.defaultModel,
        modelProviderRouting: input.modelProviderRouting,
        contextWindow: input.contextWindow,
        discoverModels: input.discoverModels,
        requestTimeoutSec: input.requestTimeoutSec,
        enabled: input.enabled,
        tokenBudget: input.tokenBudget,
        voiceModel: input.voiceModel,
        voiceFallbackModels: input.voiceFallbackModels,
        voiceLanguage: input.voiceLanguage,
        voicePrompt: input.voicePrompt,
        titleModel: input.titleModel,
        openRouterRouting: input.openRouterRouting,
        iconName: input.iconName,
        iconColorId: input.iconColorId,
      });

      if (!updated) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      registry.syncProvider(updated, { throwOnError: false });
      voiceRegistry?.syncProvider(updated);
      titleRegistry?.syncProvider(updated);
      await selectTitleServiceIfAutomatic(bb, updated);
      notifyChange("provider:updated", ["state", "providers", "proxies", "voice"], {
        providerId: updated.id,
      });
      return {
        provider: store.toProviderView(updated, registry.getRegistrationError(updated.id)),
      };
    },

    async toggle_provider(input) {
      const updated = await store.toggleProvider(input.id, input.enabled);
      if (!updated) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      registry.syncProvider(updated, { throwOnError: false });
      voiceRegistry?.syncProvider(updated);
      titleRegistry?.syncProvider(updated);
      notifyChange("provider:toggled", ["state", "providers"], { providerId: updated.id });
      return {
        provider: store.toProviderView(updated, registry.getRegistrationError(updated.id)),
      };
    },

    async delete_provider(input) {
      const existing = store.getProvider(input.id);
      if (!existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      voiceRegistry?.disposeProvider(input.id);
      titleRegistry?.disposeProvider(input.id);
      registry.disposeProvider(input.id);
      await store.deleteProvider(input.id);
      notifyChange("provider:deleted", ["state", "providers", "proxies"], {
        providerId: input.id,
      });
      return { ok: true };
    },

    async test_provider(input) {
      const existing = input.id ? store.getProvider(input.id) : undefined;
      if (input.id && !existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      const effectiveBaseUrl = input.baseUrl ?? existing?.baseUrl;
      if (!effectiveBaseUrl) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Base URL is required to test connection.",
        });
      }

      let effectiveApiKey: string | null;
      if (input.clearApiKey) {
        effectiveApiKey = null;
      } else if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
        effectiveApiKey = input.apiKey.trim();
      } else {
        effectiveApiKey = existing ? store.getProviderApiKey(existing.id) : null;
      }

      const effectiveProxyId =
        input.proxyId !== undefined ? input.proxyId : existing?.proxyId ?? null;
      if (effectiveProxyId && !store.getProxy(effectiveProxyId)) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Selected proxy "${effectiveProxyId}" does not exist.`,
        });
      }
      const proxyUrl = store.resolveProxyUrlForRequest(effectiveProxyId);
      const timeoutSec =
        input.requestTimeoutSec ?? existing?.requestTimeoutSec ?? DEFAULT_REQUEST_TIMEOUT_SEC;

      const effectiveDiscoverModels =
        input.discoverModels !== undefined
          ? input.discoverModels
          : existing?.discoverModels ?? true;
      const effectiveDefaultModel =
        input.defaultModel !== undefined
          ? input.defaultModel
          : existing?.defaultModel ?? null;
      const effectiveApiMode = input.apiMode ?? existing?.apiMode ?? "chat-completions";
      const effectiveClientProfile =
        input.clientProfile ?? existing?.clientProfile ?? "generic";
      const startedAt = Date.now();
      const shouldPersist = Boolean(existing && input.persistResult !== false);

      try {
        let models =
          effectiveDiscoverModels
            ? await openAiClient.listModels({
                baseUrl: effectiveBaseUrl,
                apiKey: effectiveApiKey,
                proxyUrl,
                timeoutMs: timeoutSec * 1000,
                apiMode: effectiveApiMode,
                clientProfile: effectiveClientProfile,
              })
            : [];

        if (!effectiveDiscoverModels && effectiveDefaultModel) {
          await openAiClient.streamChatCompletion({
            baseUrl: effectiveBaseUrl,
            apiKey: effectiveApiKey,
            proxyUrl,
            model: effectiveDefaultModel,
            messages: [{ role: "user", content: "ping" }],
            apiMode: effectiveApiMode,
            clientProfile: effectiveClientProfile,
            maxTokens: 1,
            timeoutMs: timeoutSec * 1000,
          });
          models = [{ id: effectiveDefaultModel }];
        } else if (!effectiveDiscoverModels) {
          models = await openAiClient.listModels({
            baseUrl: effectiveBaseUrl,
            apiKey: effectiveApiKey,
            proxyUrl,
            timeoutMs: timeoutSec * 1000,
            apiMode: effectiveApiMode,
            clientProfile: effectiveClientProfile,
          });
        }

        const latencyMs = Date.now() - startedAt;
        const modelIds = models.map((m) => m.id);

        let updatedView = existing
          ? store.toProviderView(existing, registry.getRegistrationError(existing.id))
          : null;

        if (shouldPersist && existing) {
          const autoColor =
            existing.iconColorId === null
              ? pickAutoColorId(
                  existing.id,
                  store.getProviders().map((p) => p.iconColorId),
                )
              : existing.iconColorId;

          const updated = await store.updateProviderVerification(
            existing.id,
            {
              status: "verified",
              testedAt: new Date().toISOString(),
              latencyMs,
              modelCount: modelIds.length,
              error: null,
              cachedModels: modelIds.slice(0, MAX_CACHED_MODELS),
            },
            autoColor,
          );

          if (updated) {
            registry.syncProvider(updated, { throwOnError: false });
            voiceRegistry?.syncProvider(updated);
            titleRegistry?.syncProvider(updated);
            notifyChange("provider:tested", ["state", "providers"], {
              providerId: updated.id,
            });
            updatedView = store.toProviderView(
              updated,
              registry.getRegistrationError(updated.id),
            );
          }
        }

        return {
          ok: true,
          status: 200,
          latencyMs,
          modelCount: modelIds.length,
          models: modelIds,
          error: null,
          provider: updatedView,
        };
      } catch (err) {
        const latencyMs = Date.now() - startedAt;
        const status = err instanceof OpenAiHttpError ? err.status : null;
        const errorMessage = err instanceof Error ? err.message : String(err);

        let updatedView = existing
          ? store.toProviderView(existing, registry.getRegistrationError(existing.id))
          : null;

        if (shouldPersist && existing) {
          const updated = await store.updateProviderVerification(existing.id, {
            status: "error",
            testedAt: new Date().toISOString(),
            latencyMs,
            modelCount: existing.verification.modelCount,
            error: errorMessage,
            cachedModels: existing.verification.cachedModels,
          });
          if (updated) {
            notifyChange("provider:test-failed", ["state", "providers"], {
              providerId: updated.id,
            });
            updatedView = store.toProviderView(
              updated,
              registry.getRegistrationError(updated.id),
            );
          }
        }

        return {
          ok: false,
          status,
          latencyMs,
          modelCount: 0,
          models: [],
          error: errorMessage,
          provider: updatedView,
        };
      }
    },

    async set_provider_appearance(input) {
      const existing = store.getProvider(input.id);
      if (!existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      if (
        existing.verification.status !== "verified" &&
        existing.iconColorId === null &&
        !isBrandIconName(input.iconName)
      ) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Test the provider connection first before assigning a custom color icon.",
        });
      }

      const updated = await store.setProviderAppearance(
        input.id,
        input.iconName,
        input.iconColorId,
      );
      if (!updated) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      registry.syncProvider(updated, { throwOnError: false });
      notifyChange("provider:appearance", ["state", "providers"], {
        providerId: updated.id,
      });
      return {
        provider: store.toProviderView(updated, registry.getRegistrationError(updated.id)),
      };
    },

    async apply_brand_logos() {
      const updated = await store.applyBrandLogos();
      for (const provider of updated) {
        registry.syncProvider(provider, { throwOnError: false });
      }
      if (updated.length > 0) {
        notifyChange("provider:brand-logos", ["state", "providers"]);
      }
      return {
        updatedIds: updated.map((p) => p.id),
        providers: toProviderViews(),
      };
    },

    async list_proxies() {
      return {
        proxies: toProxyViews(),
      };
    },

    async create_proxy(input) {
      const created = await store.createProxy({
        name: input.name,
        url: input.url,
        username: input.username,
        password: input.password,
        enabled: input.enabled,
      });

      notifyChange("proxy:created", ["state", "proxies"], { proxyId: created.id });
      return {
        proxy: store.toProxyView(created),
      };
    },

    async update_proxy(input) {
      const result = await store.updateProxy(input.id, {
        name: input.name,
        url: input.url,
        username: input.username,
        password: input.password,
        clearAuth: input.clearAuth,
        enabled: input.enabled,
      });

      if (!result) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Proxy "${input.id}" not found.`,
        });
      }

      // Cascade re-registration to all linked enabled providers to invalidate BB model cache
      for (const providerId of result.affectedProviderIds) {
        const provider = store.getProvider(providerId);
        if (provider && provider.enabled) {
          registry.syncProvider(provider, { throwOnError: false });
          voiceRegistry?.syncProvider(provider);
          titleRegistry?.syncProvider(provider);
        }
      }

      notifyChange("proxy:updated", ["state", "proxies", "providers"], {
        proxyId: result.proxy.id,
      });

      return {
        proxy: store.toProxyView(result.proxy),
        affectedProviderIds: result.affectedProviderIds,
      };
    },

    async delete_proxy(input) {
      const existing = store.getProxy(input.id);
      if (!existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Proxy "${input.id}" not found.`,
        });
      }

      const linked = store.getLinkedProviders(input.id);
      if (linked.length > 0 && input.confirmUnbind !== true) {
        const names = linked.map((p) => p.displayName).join(", ");
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `Proxy "${existing.name}" is used by ${linked.length} provider(s): ${names}. Pass confirmUnbind: true to unbind and delete.`,
        });
      }

      const deleted = await store.deleteProxy(input.id);
      if (!deleted) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Proxy "${input.id}" not found.`,
        });
      }

      for (const providerId of deleted.unboundProviderIds) {
        const provider = store.getProvider(providerId);
        if (provider && provider.enabled) {
          registry.syncProvider(provider, { throwOnError: false });
          voiceRegistry?.syncProvider(provider);
          titleRegistry?.syncProvider(provider);
        }
      }

      notifyChange("proxy:deleted", ["state", "proxies", "providers"], {
        proxyId: input.id,
      });

      return {
        ok: true,
        unboundProviderIds: deleted.unboundProviderIds,
      };
    },

    async test_proxy(input) {
      const existing = input.id ? store.getProxy(input.id) : undefined;
      if (input.id && !existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Proxy "${input.id}" not found.`,
        });
      }

      const rawUrl = input.url ?? existing?.url;
      if (!rawUrl) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Proxy URL is required to run a proxy test.",
        });
      }

      let sanitized;
      try {
        sanitized = sanitizeProxyUrl(rawUrl);
      } catch (err) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: err instanceof Error ? err.message : "Invalid proxy URL.",
        });
      }

      let effectiveCred: { username: string; password: string } | null = null;
      if (!input.clearAuth) {
        const existingCred = existing ? store.getProxyCredential(existing.id) : null;
        const user =
          input.username !== undefined
            ? input.username
            : sanitized.extractedUsername ?? existingCred?.username ?? "";
        const pass =
          input.password !== undefined
            ? input.password
            : sanitized.extractedPassword ?? existingCred?.password ?? "";
        if (user.length > 0 || pass.length > 0) {
          effectiveCred = { username: user, password: pass };
        }
      }

      const authProxyUrl = buildAuthenticatedProxyUrl(sanitized.cleanUrl, effectiveCred);

      let probeUrl = input.probeUrl?.trim() || undefined;
      if (!probeUrl && existing) {
        const linked = store.getLinkedProviders(existing.id);
        if (linked.length > 0) {
          probeUrl = linked[0]!.baseUrl;
        }
      }

      const testResult = await runTestProxy({
        proxyUrl: authProxyUrl,
        probeUrl,
        timeoutMs: input.timeoutMs,
      });

      let updatedView = existing ? store.toProxyView(existing) : null;
      if (existing) {
        const updated = await store.updateProxyLastTest(existing.id, {
          ok: testResult.ok,
          testedAt: new Date().toISOString(),
          latencyMs: testResult.latencyMs,
          error: testResult.error,
        });
        if (updated) {
          notifyChange("proxy:tested", ["state", "proxies"], { proxyId: updated.id });
          updatedView = store.toProxyView(updated);
        }
      }

      return {
        ...testResult,
        proxy: updatedView,
      };
    },
    async context_usage(input) {
      const own = readContextUsage(store.bridgeDataDir)[input.threadId];
      if (own && own.size > 0) return own;

      // Older bridge sessions never recorded a window; the last measured
      // request still carries the context fill.
      const samples = readSpeedSamples(store.bridgeDataDir, 400)
        .filter((sample) => sample.threadId === input.threadId && sample.contextTokens !== null)
        .sort((a, b) => a.endedAt - b.endedAt);
      const lastSample = samples.length > 0 ? samples[samples.length - 1] : null;
      if (lastSample && lastSample.contextTokens !== null) {
        const size =
          store.getProvider(lastSample.providerId)?.contextWindow ??
          lastSample.contextTokens;
        if (size > 0) {
          return {
            used: lastSample.contextTokens,
            size,
            providerId: lastSample.providerId,
            at: lastSample.endedAt,
          };
        }
      }

      // Last resort for sessions the bridge never measured: bb persists the
      // thread's token usage events, and their last total is the context fill.
      try {
        const rows = await bb.sdk.threads.events.list({
          threadId: input.threadId,
          types: ["thread/tokenUsage/updated"],
          order: "desc",
          limit: "1",
        });
        const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
        const record = row as unknown as Record<string, unknown> | null;
        const tokenUsage = (record?.tokenUsage ?? (record?.data as Record<string, unknown> | undefined)?.tokenUsage) as
          | { last?: { totalTokens?: number }; total?: { totalTokens?: number } }
          | undefined;
        // `last` is the newest request's prompt plus output: the context fill.
        // `total` accumulates across the thread, so it is only a fallback.
        const used = tokenUsage?.last?.totalTokens ?? tokenUsage?.total?.totalTokens;
        if (typeof used === "number" && Number.isFinite(used) && used > 0) {
          const thread = await bb.sdk.threads.get({ threadId: input.threadId });
          const size = store.getProvider(thread.providerId)?.contextWindow ?? null;
          if (size && size > 0) {
            return { used, size, providerId: thread.providerId, at: Date.now() };
          }
        }
      } catch {
        // Fall through to bb's own context record.
      }

      try {
        const context = await bb.sdk.threads.context({ threadId: input.threadId });
        const used = context.usage?.usedTokens ?? null;
        if (used === null) return null;
        let size = context.usage?.modelContextWindow ?? null;
        if (!size || size <= 0) {
          const thread = await bb.sdk.threads.get({ threadId: input.threadId });
          const providerId = thread.providerId;
          size = store.getProvider(providerId)?.contextWindow ?? null;
          if (!size || size <= 0) return null;
          return { used, size, providerId, at: Date.now() };
        }
        return { used, size, providerId: "", at: Date.now() };
      } catch {
        return null;
      }
    },

    async auto_update_status() {
      if (!deps.autoUpdate) {
        return {
          enabled: false,
          lastCheckedAt: null,
          lastResult: null,
          lastMessage: null,
          localSha: null,
          remoteSha: null,
        };
      }
      return deps.autoUpdate.status();
    },

    async set_auto_update(input) {
      if (!deps.autoUpdate) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Auto-update is not configured on this server.",
        });
      }
      const res = await deps.autoUpdate.setEnabled(input.enabled);
      notifyChange("auto-update", ["state", "auto-update"], {
        enabled: String(input.enabled),
      });
      return res;
    },

    async antigravity_usage({ threadId }) {
      const providerId = "acp-antigravity";
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.providerId !== providerId || !thread.environmentId) return null;
        const { hostId } = await bb.sdk.environments.get({ environmentId: thread.environmentId });
        const host = bb.hosts.experimental_client({ contract: antigravityHostContract });
        const cliPath = await deps.antigravityUsageCli?.(hostId);
        const routed = await host.call("routedUsage", { threadId, ...(cliPath ? { cliPath } : {}) }, { hostId });
        if (routed !== null) return routed;
        // Only use the built-in ACP reader when the host has no pool route.
        const usage = await bb.sdk.system.usageLimits({ hostId, providerId });
        return antigravityUsageOutput.safeParse(usage[providerId]).data ?? null;
      } catch {
        return { status: "error", message: "Не удалось получить квоты на машине сессии Antigravity." };
      }
    },

    async antigravity_connect_status() {
      if (!deps.antigravityConnect) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Antigravity ACP integration is not configured on this server.",
        });
      }
      return deps.antigravityConnect.status();
    },

    async antigravity_connect_enable() {
      if (!deps.antigravityConnect) {
        return { ok: false, message: "Antigravity ACP integration is not configured on this server." };
      }
      const res = await deps.antigravityConnect.enable();
      if (res.ok) notifyChange("antigravity:enabled", ["state", "antigravity"]);
      return res;
    },

    async antigravity_connect_disable() {
      if (!deps.antigravityConnect) {
        return { ok: false, message: "Antigravity ACP integration is not configured on this server." };
      }
      const res = await deps.antigravityConnect.disable();
      if (res.ok) notifyChange("antigravity:disabled", ["state", "antigravity"]);
      return res;
    },

    async antigravity_connect_install(input) {
      if (!deps.antigravityConnect) {
        return { ok: false, message: "Antigravity ACP integration is not configured on this server." };
      }
      const res = await deps.antigravityConnect.install(Boolean(input?.force));
      if (res.ok) notifyChange("antigravity:installed", ["state", "antigravity"]);
      return res;
    },

    async antigravity_connect_doctor() {
      if (!deps.antigravityConnect) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Antigravity ACP integration is not configured on this server.",
        });
      }
      return deps.antigravityConnect.doctor();
    },

    async speed_stats(input) {
      const samples = readSpeedSamples(store.bridgeDataDir, input.limit ?? 200)
        .filter((sample) => sample.threadId === input.threadId)
        .sort((a, b) => a.endedAt - b.endedAt);
      return { samples, updatedAt: Date.now() };
    },

    async speed_overview() {
      const samples = readSpeedSamples(store.bridgeDataDir, 4000);
      const limits = readLimitSnapshots(store.bridgeDataDir);
      const providers = store.getProviders().map((provider) => {
        const mine = samples
          .filter((sample) => sample.providerId === provider.id)
          .sort((a, b) => a.endedAt - b.endedAt);
        const tpsValues = mine
          .map((sample) => sample.tps)
          .filter((value): value is number => typeof value === "number" && value > 0);
        const last = mine.length > 0 ? mine[mine.length - 1] : null;
        const average =
          tpsValues.length > 0
            ? tpsValues.reduce((sum, value) => sum + value, 0) / tpsValues.length
            : null;
        return {
          providerId: provider.id,
          displayName: provider.displayName,
          sampleCount: mine.length,
          lastTps: last?.tps ?? null,
          avgTps: average === null ? null : Math.round(average * 10) / 10,
          totalOutputTokens: mine.reduce((sum, sample) => sum + sample.outputTokens, 0),
          lastAt: last?.endedAt ?? null,
          windows: [
            ...(limits[provider.id]?.windows ?? []),
            ...(() => {
              const budget = budgetWindow(provider.id, provider.tokenBudget, samples);
              return budget ? [budget] : [];
            })(),
          ],
        };
      });
      return { providers, updatedAt: Date.now() };
    },

    async get_voice_state() {
      const ffmpegAvailable = await isFfmpegAvailable();
      try {
        const ai = await bb.sdk.system.aiServices();
        return {
          selection: ai.selections.voice,
          services: ai.services
            .filter((svc) => svc.tasks.includes("voice"))
            .map((svc) => ({
              id: svc.id,
              displayName: svc.displayName,
              pluginId: svc.pluginId,
              automaticRank: svc.automaticRank,
              ready: svc.status.ready,
              statusMessage: svc.status.ready ? null : svc.status.message,
            })),
          ffmpegAvailable,
          bbAvailable: true,
        };
      } catch {
        const fallbackServices = store
          .getProviders()
          .filter((p) => p.enabled && p.voiceModel)
          .map((p, index) => ({
            id: p.id,
            displayName: `${p.displayName} (${p.voiceModel})`.slice(0, 64),
            pluginId: bb.pluginId,
            automaticRank: index,
            ready: p.verification.status !== "error",
            statusMessage: p.verification.error,
          }));
        return {
          selection: { mode: "automatic" as const },
          services: fallbackServices,
          ffmpegAvailable,
          bbAvailable: false,
        };
      }
    },

    async configure_voice(input) {
      let updatedProvider = input.providerId ? store.getProvider(input.providerId) ?? null : null;

      if (input.providerId) {
        if (!updatedProvider) {
          throw new experimental_PluginRpcRefusal({
            code: "not_found",
            message: `Provider "${input.providerId}" not found.`,
          });
        }

        const hasPatch =
          input.voiceModel !== undefined ||
          input.voiceFallbackModels !== undefined ||
          input.voiceLanguage !== undefined ||
          input.voicePrompt !== undefined ||
          input.enableProvider !== undefined;

        if (hasPatch) {
          updatedProvider = await store.updateProvider(updatedProvider.id, {
            voiceModel: input.voiceModel,
            voiceFallbackModels: input.voiceFallbackModels,
            voiceLanguage: input.voiceLanguage,
            voicePrompt: input.voicePrompt,
            enabled: input.enableProvider ? true : undefined,
          });
          if (!updatedProvider) {
            throw new experimental_PluginRpcRefusal({
              code: "not_found",
              message: `Provider "${input.providerId}" not found.`,
            });
          }
          registry.syncProvider(updatedProvider, { throwOnError: false });
          voiceRegistry?.syncProvider(updatedProvider);
          titleRegistry?.syncProvider(updatedProvider);
        }

        if (input.mode === "service") {
          if (!updatedProvider.enabled) {
            throw new experimental_PluginRpcRefusal({
              code: "invalid",
              message: `Provider "${updatedProvider.displayName}" is disabled.`,
            });
          }
          if (!updatedProvider.voiceModel) {
            throw new experimental_PluginRpcRefusal({
              code: "invalid",
              message: `Select a voice STT model for "${updatedProvider.displayName}" first.`,
            });
          }
        }
      }

      const selection =
        input.mode === "automatic"
          ? ({ mode: "automatic" } as const)
          : input.mode === "off"
            ? ({ mode: "off" } as const)
            : ({
                mode: "service",
                pluginId: input.pluginId ?? bb.pluginId,
                serviceId: input.serviceId ?? input.providerId ?? "",
              } as const);

      if (selection.mode === "service" && !selection.serviceId) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "serviceId or providerId is required when mode is \"service\".",
        });
      }

      let systemSelection = selection;
      let bbServices: VoiceStateView["services"] = [];
      let bbAvailable = false;
      try {
        const res = await bb.sdk.system.setAiServiceSelection({
          task: "voice",
          selection,
        });
        systemSelection = res.selections.voice;
        bbServices = res.services
          .filter((svc) => svc.tasks.includes("voice"))
          .map((svc) => ({
            id: svc.id,
            displayName: svc.displayName,
            pluginId: svc.pluginId,
            automaticRank: svc.automaticRank,
            ready: svc.status.ready,
            statusMessage: svc.status.ready ? null : svc.status.message,
          }));
        bbAvailable = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/bb\.sdk is not available/i.test(msg)) {
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: msg,
          });
        }
        bbServices = store
          .getProviders()
          .filter((p) => p.enabled && p.voiceModel)
          .map((p, index) => ({
            id: p.id,
            displayName: `${p.displayName} (${p.voiceModel})`.slice(0, 64),
            pluginId: bb.pluginId,
            automaticRank: index,
            ready: p.verification.status !== "error",
            statusMessage: p.verification.error,
          }));
      }

      notifyChange("voice:configured", ["state", "providers", "voice"], {
        ...(updatedProvider ? { providerId: updatedProvider.id } : {}),
      });

      return {
        voiceState: {
          selection: systemSelection,
          services: bbServices,
          ffmpegAvailable: await isFfmpegAvailable(),
          bbAvailable,
        },
        provider: updatedProvider
          ? store.toProviderView(updatedProvider, registry.getRegistrationError(updatedProvider.id))
          : null,
      };
    },

    async test_voice(input) {
      const provider = store.getProvider(input.providerId);
      if (!provider) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.providerId}" not found.`,
        });
      }

      const model = input.model?.trim() || provider.voiceModel;
      if (!model) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Select a voice STT model for "${provider.displayName}" before testing.`,
        });
      }

      const transcribeAudio = openAiClient.transcribeAudio?.bind(openAiClient);
      if (!transcribeAudio) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Voice transcription client is unavailable.",
        });
      }

      const audio = input.audioBase64
        ? new File(
            [Uint8Array.from(decodeAudioBase64(input.audioBase64))],
            input.fileName || "sample.webm",
            {
              type: input.mimeType || "audio/webm",
            },
          )
        : buildSyntheticProbeWavFile();

      const startedAt = Date.now();
      try {
        const transcript = await transcribeAudio({
          baseUrl: provider.baseUrl,
          apiKey: store.getProviderApiKey(provider.id),
          proxyUrl: store.resolveProxyUrlForRequest(provider.proxyId),
          model,
          audio,
          hint: input.hint ?? null,
          language: input.language ?? provider.voiceLanguage,
          customPrompt:
            input.customPrompt !== undefined ? input.customPrompt : provider.voicePrompt,
          clientProfile: provider.clientProfile,
          timeoutMs: Math.min(provider.requestTimeoutSec * 1000, 60_000),
        });
        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          model,
          transcript,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          model,
          transcript: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async fetch_openrouter_catalog(input) {
      const existing = input.id ? store.getProvider(input.id) : undefined;
      if (input.id && !existing) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `Provider "${input.id}" not found.`,
        });
      }

      const effectiveBaseUrl = input.baseUrl ?? existing?.baseUrl;
      if (!effectiveBaseUrl) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Base URL is required to fetch OpenRouter providers.",
        });
      }

      if (!isOpenRouterBaseUrl(effectiveBaseUrl)) {
        return {
          ok: false,
          providers: [],
          modelEndpoints: null,
          modelError: null,
          error: "OpenRouter provider catalog is only available for openrouter.ai endpoints.",
        };
      }

      let effectiveApiKey: string | null;
      if (input.clearApiKey) {
        effectiveApiKey = null;
      } else if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
        effectiveApiKey = input.apiKey.trim();
      } else {
        effectiveApiKey = existing ? store.getProviderApiKey(existing.id) : null;
      }

      const effectiveProxyId =
        input.proxyId !== undefined ? input.proxyId : existing?.proxyId ?? null;
      if (effectiveProxyId && !store.getProxy(effectiveProxyId)) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: `Selected proxy "${effectiveProxyId}" does not exist.`,
        });
      }
      const proxyUrl = store.resolveProxyUrlForRequest(effectiveProxyId);
      const timeoutSec =
        input.requestTimeoutSec ?? existing?.requestTimeoutSec ?? DEFAULT_REQUEST_TIMEOUT_SEC;

      try {
        const catalog = await runFetchOpenRouterCatalog({
          baseUrl: effectiveBaseUrl,
          apiKey: effectiveApiKey,
          proxyUrl,
          timeoutMs: Math.min(timeoutSec * 1000, 30_000),
          model: input.model,
        });
        return {
          ok: true,
          providers: catalog.providers,
          modelEndpoints: catalog.modelEndpoints,
          modelError: catalog.modelError,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          providers: [],
          modelEndpoints: null,
          modelError: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

  };
}
