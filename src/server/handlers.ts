// TypeScript | src/server/handlers.ts | RPC handlers for custom providers, connection testing, and proxy pool

import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { OpenAiHttpError, type OpenAiClient } from "../shared/openai-client.ts";
import { COLOR_PALETTE, ICON_NAMES, pickAutoColorId } from "../shared/palette.ts";
import { testProxy, type TestProxyInput, type TestProxyOutput } from "../shared/proxy-transport.ts";
import { DEFAULT_REQUEST_TIMEOUT_SEC, MAX_CACHED_MODELS } from "../shared/schemas.ts";
import {
  buildAuthenticatedProxyUrl,
  sanitizeProxyUrl,
  slugifyDisplayName,
} from "../shared/secret-utils.ts";
import type { ProviderRegistryManager } from "./provider-registry.ts";
import type { rpcContract } from "./rpc-contract.ts";
import type { PluginStore } from "./store.ts";

export interface CreateRpcHandlersDeps {
  bb: BbPluginApi;
  store: PluginStore;
  registry: ProviderRegistryManager;
  openAiClient: OpenAiClient;
  testProxyFn?: (input: TestProxyInput) => Promise<TestProxyOutput>;
}

export function createRpcHandlers(
  deps: CreateRpcHandlersDeps,
): PluginRpcHandlers<typeof rpcContract> {
  const { bb, store, registry, openAiClient } = deps;
  const runTestProxy = deps.testProxyFn ?? testProxy;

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
      });

      try {
        registry.syncProvider(created, { throwOnError: true });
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
      notifyChange("provider:updated", ["state", "providers", "proxies"], {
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

      if (existing.verification.status !== "verified" && existing.iconColorId === null) {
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
  };
}
