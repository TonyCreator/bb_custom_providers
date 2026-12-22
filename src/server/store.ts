// TypeScript | src/server/store.ts | Plugin state store over bb.storage.kv with bridge-data config and 0600 secrets mirroring

import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import {
  readBridgeConfig,
  readBridgeSecrets,
  resolveBridgeDataDir,
  writeBridgeConfig,
  writeBridgeSecrets,
} from "../shared/bridge-storage.ts";
import {
  DEFAULT_ICON_NAME,
  detectBrandLogo,
  isGenericIconName,
  resolveEffectiveIconTint,
  type ColorPresetId,
  type ProviderIconName,
} from "../shared/palette.ts";
import {
  DEFAULT_API_MODE,
  DEFAULT_CLIENT_PROFILE,
  DEFAULT_REQUEST_TIMEOUT_SEC,
  DEFAULT_VOICE_LANGUAGE,
  MAX_CACHED_MODELS,
  createDefaultVerificationState,
  createEmptyPluginSecrets,
  createEmptyPluginState,
  normalizeModelProviderRouting,
  normalizeOpenRouterRouting,
  persistedPluginStateSchema,
  type ApiMode,
  type ClientProfile,
  type IconSource,
  type OpenRouterRoutingInput,
  type PersistedPluginSecrets,
  type PersistedPluginState,
  type ProviderVerificationState,
  type ProviderRouting,
  type ProxyLastTest,
  type StoredProviderConfig,
  type StoredProxyConfig,
  type StoredProxyCredential,
  type VoiceLanguage,
} from "../shared/schemas.ts";
import {
  buildAuthenticatedProxyUrl,
  generateProxyId,
  maskApiKey,
  normalizeBaseUrl,
  sanitizeProxyUrl,
} from "../shared/secret-utils.ts";
import type { ProviderView, ProxyView } from "./rpc-contract.ts";

export const KV_STATE_KEY = "state:v1";

export interface PluginStoreOptions {
  kv: PluginKvStorage;
  bbDataDir: string;
  pluginId: string;
}

export interface CreateProviderParams {
  id: string;
  displayName: string;
  baseUrl: string;
  fallbackBaseUrl?: string | null;
  apiMode?: ApiMode;
  clientProfile?: ClientProfile;
  apiKey?: string;
  proxyId?: string | null;
  defaultModel?: string | null;
  modelProviderRouting?: Record<string, ProviderRouting>;
  contextWindow?: number | null;
  discoverModels?: boolean;
  requestTimeoutSec?: number;
  enabled?: boolean;
  tokenBudget?: number | null;
  voiceModel?: string | null;
  voiceFallbackModels?: readonly string[];
  voiceLanguage?: VoiceLanguage;
  voicePrompt?: string | null;
  titleModel?: string | null;
  openRouterRouting?: OpenRouterRoutingInput;
}

export interface UpdateProviderParams {
  displayName?: string;
  baseUrl?: string;
  fallbackBaseUrl?: string | null;
  apiMode?: ApiMode;
  clientProfile?: ClientProfile;
  apiKey?: string;
  clearApiKey?: boolean;
  proxyId?: string | null;
  defaultModel?: string | null;
  modelProviderRouting?: Record<string, ProviderRouting>;
  contextWindow?: number | null;
  discoverModels?: boolean;
  requestTimeoutSec?: number;
  enabled?: boolean;
  iconName?: ProviderIconName;
  iconColorId?: ColorPresetId | null;
  iconSource?: IconSource;
  tokenBudget?: number | null;
  voiceModel?: string | null;
  voiceFallbackModels?: readonly string[];
  voiceLanguage?: VoiceLanguage;
  voicePrompt?: string | null;
  titleModel?: string | null;
  openRouterRouting?: OpenRouterRoutingInput;
}

export interface CreateProxyParams {
  name: string;
  url: string;
  username?: string;
  password?: string;
  enabled?: boolean;
}

export interface UpdateProxyParams {
  name?: string;
  url?: string;
  username?: string;
  password?: string;
  clearAuth?: boolean;
  enabled?: boolean;
}

function detectAutoBrandAppearance(provider: {
  id: string;
  displayName: string;
  baseUrl: string;
}): { iconName: ProviderIconName; colorId: ColorPresetId } | null {
  const brand = detectBrandLogo(provider);
  if (brand) {
    return { iconName: brand.id, colorId: brand.colorId };
  }
  if (/antigravity/i.test(`${provider.id} ${provider.displayName} ${provider.baseUrl}`)) {
    return { iconName: "brand-antigravity", colorId: "blue" };
  }
  return null;
}

function normalizeOptionalBaseUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  return trimmed.length > 0 ? normalizeBaseUrl(trimmed) : null;
}

function normalizeOptionalModel(model: string | null | undefined): string | null {
  if (typeof model !== "string") return null;
  const trimmed = model.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalPrompt(prompt: string | null | undefined): string | null {
  if (typeof prompt !== "string") return null;
  const trimmed = prompt.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1000) : null;
}

function normalizeVoiceFallbackModels(models: readonly string[] | undefined): string[] {
  if (!Array.isArray(models)) return [];
  const out: string[] = [];
  for (const item of models) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= 10) break;
  }
  return out;
}

export class PluginStore {
  private readonly kv: PluginKvStorage;
  readonly bridgeDataDir: string;
  readonly pluginId: string;
  private state: PersistedPluginState = createEmptyPluginState();
  private secrets: PersistedPluginSecrets = createEmptyPluginSecrets();

  constructor(options: PluginStoreOptions) {
    this.kv = options.kv;
    this.pluginId = options.pluginId;
    this.bridgeDataDir = resolveBridgeDataDir(options.bbDataDir, options.pluginId);
  }

  async init(): Promise<void> {
    const kvRaw = await this.kv.get<unknown>(KV_STATE_KEY);
    const kvParsed = persistedPluginStateSchema.safeParse(kvRaw);

    if (kvParsed.success) {
      this.state = kvParsed.data;
    } else {
      let diskState: PersistedPluginState | null = null;
      try {
        diskState = readBridgeConfig(this.bridgeDataDir);
      } catch {
        diskState = null;
      }
      this.state = diskState ?? createEmptyPluginState();
      await this.kv.set(KV_STATE_KEY, this.state);
    }

    try {
      this.secrets = readBridgeSecrets(this.bridgeDataDir);
    } catch {
      this.secrets = createEmptyPluginSecrets();
    }

    writeBridgeConfig(this.bridgeDataDir, this.state);
    await this.migrateBrandAppearances();
  }

  private async migrateBrandAppearances(): Promise<void> {
    let changed = false;
    const now = new Date().toISOString();
    this.state.providers = this.state.providers.map((provider) => {
      const source = provider.iconSource ?? "auto";
      if (source === "manual" || !isGenericIconName(provider.iconName)) {
        return provider;
      }
      const brand = detectAutoBrandAppearance(provider);
      if (!brand || provider.iconName === brand.iconName) {
        return provider;
      }
      changed = true;
      return {
        ...provider,
        iconName: brand.iconName,
        iconColorId: provider.iconColorId ?? brand.colorId,
        iconSource: "auto",
        updatedAt: now,
      };
    });

    if (changed) {
      await this.persistState();
    }
  }

  private async persistState(): Promise<void> {
    const validated = persistedPluginStateSchema.parse(this.state);
    this.state = validated;
    await this.kv.set(KV_STATE_KEY, validated);
    writeBridgeConfig(this.bridgeDataDir, validated);
  }

  private persistSecrets(): void {
    writeBridgeSecrets(this.bridgeDataDir, this.secrets);
  }

  getProviders(): readonly StoredProviderConfig[] {
    return this.state.providers;
  }

  getProvider(id: string): StoredProviderConfig | undefined {
    return this.state.providers.find((item) => item.id === id);
  }

  getProviderApiKey(id: string): string | null {
    const raw = this.secrets.providerKeys[id];
    if (typeof raw !== "string" || raw.trim().length === 0) {
      return null;
    }
    return raw;
  }

  getProxies(): readonly StoredProxyConfig[] {
    return this.state.proxies;
  }

  getProxy(id: string): StoredProxyConfig | undefined {
    return this.state.proxies.find((item) => item.id === id);
  }

  getProxyCredential(id: string): StoredProxyCredential | null {
    const cred = this.secrets.proxyCredentials[id];
    if (!cred) return null;
    if (!cred.username && !cred.password) return null;
    return cred;
  }

  getLinkedProviders(proxyId: string): StoredProviderConfig[] {
    return this.state.providers.filter((provider) => provider.proxyId === proxyId);
  }

  resolveProxyUrlForRequest(
    proxyId: string | null | undefined,
    options?: { allowDisabled?: boolean },
  ): string | null {
    if (!proxyId) return null;
    const proxy = this.getProxy(proxyId);
    if (!proxy) return null;
    if (!proxy.enabled && !options?.allowDisabled) return null;
    const cred = this.getProxyCredential(proxy.id);
    return buildAuthenticatedProxyUrl(proxy.url, cred);
  }

  async createProvider(params: CreateProviderParams): Promise<StoredProviderConfig> {
    const now = new Date().toISOString();
    const normalizedBaseUrl = normalizeBaseUrl(params.baseUrl);
    const normalizedFallbackBaseUrl = normalizeOptionalBaseUrl(params.fallbackBaseUrl);
    if (normalizedFallbackBaseUrl !== null && normalizedFallbackBaseUrl === normalizedBaseUrl) {
      throw new Error("Fallback Base URL must differ from Base URL.");
    }
    const autoAppearance = detectAutoBrandAppearance({
      id: params.id,
      displayName: params.displayName,
      baseUrl: normalizedBaseUrl,
    });
    const provider: StoredProviderConfig = {
      id: params.id,
      displayName: params.displayName.trim(),
      baseUrl: normalizedBaseUrl,
      fallbackBaseUrl: normalizedFallbackBaseUrl,
      apiMode: params.apiMode ?? DEFAULT_API_MODE,
      clientProfile: params.clientProfile ?? DEFAULT_CLIENT_PROFILE,
      proxyId: params.proxyId ?? null,
      defaultModel: normalizeOptionalModel(params.defaultModel),
      modelProviderRouting: normalizeModelProviderRouting(params.modelProviderRouting),
      contextWindow: params.contextWindow ?? null,
      discoverModels: params.discoverModels ?? true,
      requestTimeoutSec: params.requestTimeoutSec ?? DEFAULT_REQUEST_TIMEOUT_SEC,
      tokenBudget: params.tokenBudget ?? null,
      voiceModel: normalizeOptionalModel(params.voiceModel),
      voiceFallbackModels: normalizeVoiceFallbackModels(params.voiceFallbackModels),
      voiceLanguage: params.voiceLanguage ?? DEFAULT_VOICE_LANGUAGE,
      voicePrompt: normalizeOptionalPrompt(params.voicePrompt),
      titleModel: normalizeOptionalModel(params.titleModel),
      openRouterRouting: normalizeOpenRouterRouting(params.openRouterRouting),
      enabled: params.enabled ?? true,
      iconName: autoAppearance?.iconName ?? DEFAULT_ICON_NAME,
      iconColorId: autoAppearance?.colorId ?? null,
      iconSource: "auto",
      verification: createDefaultVerificationState(),
      createdAt: now,
      updatedAt: now,
    };

    this.state.providers.push(provider);
    await this.persistState();

    const trimmedKey = params.apiKey?.trim() ?? "";
    if (trimmedKey.length > 0) {
      this.secrets.providerKeys[provider.id] = trimmedKey;
      this.persistSecrets();
    }

    return provider;
  }

  async rollbackProvider(id: string): Promise<void> {
    const prevLen = this.state.providers.length;
    this.state.providers = this.state.providers.filter((item) => item.id !== id);
    if (this.state.providers.length !== prevLen) {
      await this.persistState();
    }
    if (Object.prototype.hasOwnProperty.call(this.secrets.providerKeys, id)) {
      delete this.secrets.providerKeys[id];
      this.persistSecrets();
    }
  }

  async updateProvider(
    id: string,
    patch: UpdateProviderParams,
  ): Promise<StoredProviderConfig | null> {
    const idx = this.state.providers.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const current = this.state.providers[idx]!;
    const nextDisplayName =
      patch.displayName !== undefined ? patch.displayName.trim() : current.displayName;
    const nextBaseUrl =
      patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : current.baseUrl;
    const nextFallbackBaseUrl =
      patch.fallbackBaseUrl !== undefined
        ? normalizeOptionalBaseUrl(patch.fallbackBaseUrl)
        : current.fallbackBaseUrl ?? null;
    if (nextFallbackBaseUrl !== null && nextFallbackBaseUrl === nextBaseUrl) {
      throw new Error("Fallback Base URL must differ from Base URL.");
    }
    const currentSource: IconSource = current.iconSource ?? "auto";
    const autoDetectedBrand =
      patch.iconName === undefined &&
      currentSource === "auto" &&
      isGenericIconName(current.iconName) &&
      (patch.baseUrl !== undefined || patch.displayName !== undefined)
        ? detectAutoBrandAppearance({
            id: current.id,
            displayName: nextDisplayName,
            baseUrl: nextBaseUrl,
          })
        : null;
    const nextIconName =
      patch.iconName !== undefined
        ? patch.iconName
        : autoDetectedBrand?.iconName ?? current.iconName;
    const nextIconColorId =
      patch.iconColorId !== undefined
        ? patch.iconColorId
        : current.iconColorId ?? autoDetectedBrand?.colorId ?? null;
    const nextIconSource: IconSource =
      patch.iconSource !== undefined
        ? patch.iconSource
        : patch.iconName !== undefined
          ? "manual"
          : currentSource;

    const updated: StoredProviderConfig = {
      ...current,
      displayName: nextDisplayName,
      baseUrl: nextBaseUrl,
      fallbackBaseUrl: nextFallbackBaseUrl,
      apiMode: patch.apiMode !== undefined ? patch.apiMode : current.apiMode,
      clientProfile:
        patch.clientProfile !== undefined ? patch.clientProfile : current.clientProfile,
      proxyId: patch.proxyId !== undefined ? patch.proxyId : current.proxyId,
      defaultModel:
        patch.defaultModel !== undefined
          ? normalizeOptionalModel(patch.defaultModel)
          : current.defaultModel,
      modelProviderRouting:
        patch.modelProviderRouting !== undefined
          ? normalizeModelProviderRouting(patch.modelProviderRouting)
          : current.modelProviderRouting,
      contextWindow:
        patch.contextWindow !== undefined ? patch.contextWindow : current.contextWindow,
      discoverModels:
        patch.discoverModels !== undefined ? patch.discoverModels : current.discoverModels,
      requestTimeoutSec:
        patch.requestTimeoutSec !== undefined
          ? patch.requestTimeoutSec
          : current.requestTimeoutSec,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      iconName: nextIconName,
      iconColorId: nextIconColorId,
      iconSource: nextIconSource,
      tokenBudget:
        patch.tokenBudget !== undefined ? patch.tokenBudget : current.tokenBudget,
      voiceModel:
        patch.voiceModel !== undefined
          ? normalizeOptionalModel(patch.voiceModel)
          : current.voiceModel,
      voiceFallbackModels:
        patch.voiceFallbackModels !== undefined
          ? normalizeVoiceFallbackModels(patch.voiceFallbackModels)
          : current.voiceFallbackModels,
      voiceLanguage:
        patch.voiceLanguage !== undefined ? patch.voiceLanguage : current.voiceLanguage,
      voicePrompt:
        patch.voicePrompt !== undefined
          ? normalizeOptionalPrompt(patch.voicePrompt)
          : current.voicePrompt,
      titleModel:
        patch.titleModel !== undefined
          ? normalizeOptionalModel(patch.titleModel)
          : current.titleModel,
      openRouterRouting:
        patch.openRouterRouting !== undefined
          ? normalizeOpenRouterRouting({
              ...current.openRouterRouting,
              ...patch.openRouterRouting,
            })
          : current.openRouterRouting,
      updatedAt: new Date().toISOString(),
    };

    this.state.providers[idx] = updated;
    await this.persistState();

    let secretsDirty = false;
    if (patch.clearApiKey) {
      if (Object.prototype.hasOwnProperty.call(this.secrets.providerKeys, id)) {
        delete this.secrets.providerKeys[id];
        secretsDirty = true;
      }
    } else if (patch.apiKey !== undefined) {
      const trimmed = patch.apiKey.trim();
      if (trimmed.length > 0) {
        this.secrets.providerKeys[id] = trimmed;
        secretsDirty = true;
      }
    }
    if (secretsDirty) {
      this.persistSecrets();
    }

    return updated;
  }

  async toggleProvider(id: string, enabled: boolean): Promise<StoredProviderConfig | null> {
    return this.updateProvider(id, { enabled });
  }

  async deleteProvider(id: string): Promise<boolean> {
    const idx = this.state.providers.findIndex((item) => item.id === id);
    if (idx === -1) return false;

    this.state.providers.splice(idx, 1);
    await this.persistState();

    if (Object.prototype.hasOwnProperty.call(this.secrets.providerKeys, id)) {
      delete this.secrets.providerKeys[id];
      this.persistSecrets();
    }

    return true;
  }

  async updateProviderVerification(
    id: string,
    verification: ProviderVerificationState,
    autoColorId?: ColorPresetId | null,
  ): Promise<StoredProviderConfig | null> {
    const idx = this.state.providers.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const current = this.state.providers[idx]!;
    const boundedModels = verification.cachedModels.slice(0, MAX_CACHED_MODELS);
    const nextColorId =
      current.iconColorId !== null
        ? current.iconColorId
        : autoColorId ?? current.iconColorId;

    const updated: StoredProviderConfig = {
      ...current,
      iconColorId: nextColorId,
      verification: {
        ...verification,
        cachedModels: boundedModels,
      },
      updatedAt: new Date().toISOString(),
    };

    this.state.providers[idx] = updated;
    await this.persistState();
    return updated;
  }

  async setProviderAppearance(
    id: string,
    iconName: ProviderIconName,
    iconColorId: ColorPresetId,
  ): Promise<StoredProviderConfig | null> {
    return this.updateProvider(id, { iconName, iconColorId, iconSource: "manual" });
  }

  async applyBrandLogos(): Promise<StoredProviderConfig[]> {
    const updated: StoredProviderConfig[] = [];
    const now = new Date().toISOString();
    this.state.providers = this.state.providers.map((provider) => {
      const brand = detectAutoBrandAppearance(provider);
      if (!brand) return provider;
      const nextColorId = provider.iconColorId ?? brand.colorId;
      if (provider.iconName === brand.iconName && provider.iconColorId === nextColorId) {
        return provider;
      }
      const next: StoredProviderConfig = {
        ...provider,
        iconName: brand.iconName,
        iconColorId: nextColorId,
        iconSource: "auto",
        updatedAt: now,
      };
      updated.push(next);
      return next;
    });

    if (updated.length > 0) {
      await this.persistState();
    }
    return updated;
  }

  async createProxy(params: CreateProxyParams): Promise<StoredProxyConfig> {
    const sanitized = sanitizeProxyUrl(params.url);
    const id = generateProxyId(this.state.proxies.map((proxy) => proxy.id));
    const now = new Date().toISOString();

    const proxy: StoredProxyConfig = {
      id,
      name: params.name.trim(),
      url: sanitized.cleanUrl,
      protocol: sanitized.protocol,
      enabled: params.enabled ?? true,
      lastTest: null,
      createdAt: now,
      updatedAt: now,
    };

    const resolvedUsername =
      params.username !== undefined
        ? params.username
        : sanitized.extractedUsername ?? "";
    const resolvedPassword =
      params.password !== undefined
        ? params.password
        : sanitized.extractedPassword ?? "";

    this.state.proxies.push(proxy);
    await this.persistState();

    if (resolvedUsername.length > 0 || resolvedPassword.length > 0) {
      this.secrets.proxyCredentials[proxy.id] = {
        username: resolvedUsername,
        password: resolvedPassword,
      };
      this.persistSecrets();
    }

    return proxy;
  }

  async updateProxy(
    id: string,
    patch: UpdateProxyParams,
  ): Promise<{ proxy: StoredProxyConfig; affectedProviderIds: string[] } | null> {
    const idx = this.state.proxies.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const current = this.state.proxies[idx]!;
    const sanitized = patch.url !== undefined ? sanitizeProxyUrl(patch.url) : null;

    const updated: StoredProxyConfig = {
      ...current,
      name: patch.name !== undefined ? patch.name.trim() : current.name,
      url: sanitized ? sanitized.cleanUrl : current.url,
      protocol: sanitized ? sanitized.protocol : current.protocol,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      updatedAt: new Date().toISOString(),
    };

    this.state.proxies[idx] = updated;
    await this.persistState();

    let secretsDirty = false;
    if (patch.clearAuth) {
      if (Object.prototype.hasOwnProperty.call(this.secrets.proxyCredentials, id)) {
        delete this.secrets.proxyCredentials[id];
        secretsDirty = true;
      }
    } else {
      const existing = this.secrets.proxyCredentials[id];
      const incomingUser =
        patch.username !== undefined
          ? patch.username
          : sanitized?.extractedUsername !== null && sanitized?.extractedUsername !== undefined
            ? sanitized.extractedUsername
            : undefined;
      const incomingPass =
        patch.password !== undefined
          ? patch.password
          : sanitized?.extractedPassword !== null && sanitized?.extractedPassword !== undefined
            ? sanitized.extractedPassword
            : undefined;

      if (incomingUser !== undefined || incomingPass !== undefined) {
        const nextUser = incomingUser !== undefined ? incomingUser : existing?.username ?? "";
        const nextPass = incomingPass !== undefined ? incomingPass : existing?.password ?? "";
        if (nextUser.length === 0 && nextPass.length === 0) {
          if (Object.prototype.hasOwnProperty.call(this.secrets.proxyCredentials, id)) {
            delete this.secrets.proxyCredentials[id];
            secretsDirty = true;
          }
        } else {
          this.secrets.proxyCredentials[id] = {
            username: nextUser,
            password: nextPass,
          };
          secretsDirty = true;
        }
      }
    }

    if (secretsDirty) {
      this.persistSecrets();
    }

    const affectedProviderIds = this.getLinkedProviders(id).map((provider) => provider.id);
    return { proxy: updated, affectedProviderIds };
  }

  async deleteProxy(id: string): Promise<{ unboundProviderIds: string[] } | null> {
    const idx = this.state.proxies.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const now = new Date().toISOString();
    const unboundProviderIds: string[] = [];
    this.state.providers = this.state.providers.map((provider) => {
      if (provider.proxyId === id) {
        unboundProviderIds.push(provider.id);
        return {
          ...provider,
          proxyId: null,
          updatedAt: now,
        };
      }
      return provider;
    });

    this.state.proxies.splice(idx, 1);
    await this.persistState();

    if (Object.prototype.hasOwnProperty.call(this.secrets.proxyCredentials, id)) {
      delete this.secrets.proxyCredentials[id];
      this.persistSecrets();
    }

    return { unboundProviderIds };
  }

  async updateProxyLastTest(
    id: string,
    lastTest: ProxyLastTest,
  ): Promise<StoredProxyConfig | null> {
    const idx = this.state.proxies.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const current = this.state.proxies[idx]!;
    const updated: StoredProxyConfig = {
      ...current,
      lastTest,
      updatedAt: new Date().toISOString(),
    };
    this.state.proxies[idx] = updated;
    await this.persistState();
    return updated;
  }

  toProviderView(
    provider: StoredProviderConfig,
    registrationError: string | null = null,
  ): ProviderView {
    const apiKey = this.getProviderApiKey(provider.id);
    const proxy = provider.proxyId ? this.getProxy(provider.proxyId) ?? null : null;
    return {
      id: provider.id,
      displayName: provider.displayName,
      baseUrl: provider.baseUrl,
      fallbackBaseUrl: provider.fallbackBaseUrl ?? null,
      apiMode: provider.apiMode,
      clientProfile: provider.clientProfile,
      proxyId: provider.proxyId,
      proxyName: proxy ? proxy.name : null,
      proxyEnabled: proxy ? proxy.enabled : null,
      defaultModel: provider.defaultModel,
      modelProviderRouting: provider.modelProviderRouting ?? {},
      contextWindow: provider.contextWindow,
      discoverModels: provider.discoverModels ?? true,
      requestTimeoutSec: provider.requestTimeoutSec,
      enabled: provider.enabled,
      iconName: provider.iconName,
      iconColorId: provider.iconColorId,
      iconTint: resolveEffectiveIconTint(provider),
      tokenBudget: provider.tokenBudget ?? null,
      voiceModel: provider.voiceModel ?? null,
      voiceFallbackModels: [...(provider.voiceFallbackModels ?? [])],
      voiceLanguage: provider.voiceLanguage ?? DEFAULT_VOICE_LANGUAGE,
      voicePrompt: provider.voicePrompt ?? null,
      titleModel: provider.titleModel ?? null,
      openRouterRouting: normalizeOpenRouterRouting(provider.openRouterRouting),
      apiKeySet: apiKey !== null,
      apiKeyHint: maskApiKey(apiKey),
      verification: provider.verification,
      registrationError,
      createdAt: provider.createdAt,
      updatedAt: provider.updatedAt,
    };
  }

  toProxyView(proxy: StoredProxyConfig): ProxyView {
    const cred = this.getProxyCredential(proxy.id);
    const linkedProviders = this.getLinkedProviders(proxy.id).map((provider) => ({
      id: provider.id,
      displayName: provider.displayName,
      enabled: provider.enabled,
    }));

    return {
      id: proxy.id,
      name: proxy.name,
      url: proxy.url,
      protocol: proxy.protocol,
      enabled: proxy.enabled,
      hasAuth: cred !== null,
      username: cred && cred.username.length > 0 ? cred.username : null,
      passwordSet: cred !== null && cred.password.length > 0,
      linkedProviders,
      lastTest: proxy.lastTest,
      createdAt: proxy.createdAt,
      updatedAt: proxy.updatedAt,
    };
  }
}
