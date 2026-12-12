// TypeScript | src/shared/schemas.ts | Zod schemas and TypeScript types for plugin configuration and 0600 secrets

import { z } from "zod";
import {
  COLOR_PRESET_IDS,
  DEFAULT_ICON_NAME,
  ICON_NAMES,
  type ColorPresetId,
  type ProviderIconName,
} from "./palette.ts";
import {
  normalizeBaseUrl,
  sanitizeProxyUrl,
  type ProxyProtocol,
} from "./secret-utils.ts";

export const PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const PROXY_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,63}$/;

export const DEFAULT_REQUEST_TIMEOUT_SEC = 120;
export const MIN_REQUEST_TIMEOUT_SEC = 5;
export const MAX_REQUEST_TIMEOUT_SEC = 600;
export const MAX_CACHED_MODELS = 200;

export const providerIdSchema = z
  .string()
  .trim()
  .regex(
    PROVIDER_ID_REGEX,
    "ID must be 2–64 chars: lowercase letters, digits, and hyphens, starting with letter or digit.",
  );

export const proxyIdSchema = z
  .string()
  .trim()
  .regex(PROXY_ID_REGEX, "Invalid proxy ID format.");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Display name is required.")
  .max(80, "Display name must be at most 80 characters.");

export const baseUrlSchema = z
  .string()
  .trim()
  .min(1, "Base URL is required.")
  .superRefine((val, ctx) => {
    try {
      normalizeBaseUrl(val);
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        message: err instanceof Error ? err.message : "Invalid Base URL.",
      });
    }
  })
  .transform((val) => normalizeBaseUrl(val));

export const rawProxyUrlSchema = z
  .string()
  .trim()
  .min(1, "Proxy URL is required.")
  .superRefine((val, ctx) => {
    try {
      sanitizeProxyUrl(val);
    } catch (err) {
      ctx.addIssue({
        code: "custom",
        message: err instanceof Error ? err.message : "Invalid proxy URL.",
      });
    }
  });

export const providerIconNameSchema = z.enum(ICON_NAMES);
export const ICON_SOURCE_IDS = ["auto", "manual"] as const;
export type IconSource = (typeof ICON_SOURCE_IDS)[number];
export const iconSourceSchema = z.enum(ICON_SOURCE_IDS);
export const colorPresetIdSchema = z.enum(COLOR_PRESET_IDS);

// Wire format for chat traffic: classic /chat/completions or the Responses API.
export const API_MODE_IDS = ["chat", "responses"] as const;
export type ApiMode = (typeof API_MODE_IDS)[number];
export const DEFAULT_API_MODE: ApiMode = "chat";
export const apiModeSchema = z.preprocess(
  (val) => (typeof val === "string" && (API_MODE_IDS as readonly string[]).includes(val) ? val : DEFAULT_API_MODE),
  z.enum(API_MODE_IDS),
);
export const apiModeInputSchema = z.enum(API_MODE_IDS);

// Language preference for speech-to-text transcription.
export const VOICE_LANGUAGE_IDS = ["ru", "auto", "en"] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGE_IDS)[number];
export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "ru";
export const voiceLanguageSchema = z.preprocess(
  (val) =>
    typeof val === "string" && (VOICE_LANGUAGE_IDS as readonly string[]).includes(val)
      ? val
      : DEFAULT_VOICE_LANGUAGE,
  z.enum(VOICE_LANGUAGE_IDS),
);
export const voiceLanguageInputSchema = z.enum(VOICE_LANGUAGE_IDS);
export const voiceFallbackModelsSchema = z.array(z.string().trim().min(1).max(200)).max(10);

// Client fingerprint for gateways that accept only whitelisted coding CLIs.
export const CLIENT_PROFILE_IDS = ["generic", "codex", "opencode"] as const;
export type ClientProfile = (typeof CLIENT_PROFILE_IDS)[number];
export const DEFAULT_CLIENT_PROFILE: ClientProfile = "generic";
export const clientProfileSchema = z.preprocess(
  (val) =>
    typeof val === "string" && (CLIENT_PROFILE_IDS as readonly string[]).includes(val)
      ? val
      : DEFAULT_CLIENT_PROFILE,
  z.enum(CLIENT_PROFILE_IDS),
);
export const clientProfileInputSchema = z.enum(CLIENT_PROFILE_IDS);

import {
  DEFAULT_OPENROUTER_DATA_COLLECTION,
  DEFAULT_OPENROUTER_ROUTING_MODE,
  DEFAULT_OPENROUTER_SORT,
  MAX_OPENROUTER_PROVIDERS,
  MAX_PROVIDER_NAME_LENGTH,
  OPENROUTER_DATA_COLLECTION_IDS,
  OPENROUTER_ROUTING_MODES,
  OPENROUTER_SORT_IDS,
  createDefaultOpenRouterRouting,
  normalizeOpenRouterRouting,
  normalizeProviderNames,
  type OpenRouterDataCollection,
  type OpenRouterRouting,
  type OpenRouterRoutingMode,
  type OpenRouterSortId,
} from "./openrouter-constants.ts";

export {
  DEFAULT_OPENROUTER_DATA_COLLECTION,
  DEFAULT_OPENROUTER_ROUTING_MODE,
  DEFAULT_OPENROUTER_SORT,
  MAX_OPENROUTER_PROVIDERS,
  MAX_PROVIDER_NAME_LENGTH,
  OPENROUTER_DATA_COLLECTION_IDS,
  OPENROUTER_ROUTING_MODES,
  OPENROUTER_SORT_IDS,
  createDefaultOpenRouterRouting,
  normalizeOpenRouterRouting,
  normalizeProviderNames,
  type OpenRouterDataCollection,
  type OpenRouterRouting,
  type OpenRouterRoutingMode,
  type OpenRouterSortId,
};

export const openRouterRoutingSchema = z.preprocess(
  normalizeOpenRouterRouting,
  z.object({
    mode: z.enum(OPENROUTER_ROUTING_MODES),
    order: z.array(z.string().max(MAX_PROVIDER_NAME_LENGTH)).max(MAX_OPENROUTER_PROVIDERS),
    allowFallbacks: z.boolean(),
    sort: z.enum(OPENROUTER_SORT_IDS),
    requireParameters: z.boolean(),
    dataCollection: z.enum(OPENROUTER_DATA_COLLECTION_IDS),
  }),
);

export const openRouterRoutingInputSchema = z.object({
  mode: z.enum(OPENROUTER_ROUTING_MODES).optional(),
  order: z.array(z.string()).optional(),
  allowFallbacks: z.boolean().optional(),
  sort: z.enum(OPENROUTER_SORT_IDS).optional(),
  requireParameters: z.boolean().optional(),
  dataCollection: z.enum(OPENROUTER_DATA_COLLECTION_IDS).optional(),
});

export type OpenRouterRoutingInput = z.infer<typeof openRouterRoutingInputSchema>;

export const iconTintSchema = z.object({
  light: z.string().min(1),
  dark: z.string().min(1),
});

export const verificationStatusSchema = z.enum(["unverified", "verified", "error"]);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;

export const providerVerificationStateSchema = z.object({
  status: verificationStatusSchema,
  testedAt: z.string().nullable(),
  latencyMs: z.number().nullable(),
  modelCount: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  cachedModels: z.array(z.string()).max(MAX_CACHED_MODELS),
});

export type ProviderVerificationState = z.infer<typeof providerVerificationStateSchema>;

export const storedProviderConfigSchema = z.object({
  id: providerIdSchema,
  displayName: displayNameSchema,
  baseUrl: baseUrlSchema,
  proxyId: proxyIdSchema.nullable(),
  defaultModel: z.string().trim().min(1).max(200).nullable(),
  requestTimeoutSec: z
    .number()
    .int()
    .min(MIN_REQUEST_TIMEOUT_SEC)
    .max(MAX_REQUEST_TIMEOUT_SEC),
  enabled: z.boolean(),
  iconName: providerIconNameSchema,
  iconColorId: colorPresetIdSchema.nullable(),
  iconSource: iconSourceSchema.default("auto"),
  apiMode: apiModeSchema,
  clientProfile: clientProfileSchema,
  // Self-imposed 30-day output-token budget; null hides the usage window.
  tokenBudget: z.number().int().min(0).max(1_000_000_000).nullable().default(null),
  // Manual context window when the endpoint's /models does not report one.
  contextWindow: z.number().int().min(1000).max(10_000_000).nullable().default(null),
  // Optional model ID used for BB voice input transcription (STT).
  voiceModel: z.string().trim().min(1).max(200).nullable().default(null),
  // Ordered fallback STT models tried on transient upstream failures or timeouts.
  voiceFallbackModels: voiceFallbackModelsSchema.default([]),
  // Target language optimization for voice transcription ("ru" | "auto" | "en").
  voiceLanguage: voiceLanguageSchema.default(DEFAULT_VOICE_LANGUAGE),
  // Optional terminology hint / extra instruction for STT prompts.
  voicePrompt: z.string().trim().min(1).max(1000).nullable().default(null),
  // OpenRouter provider routing sent as the `provider` request field.
  openRouterRouting: openRouterRoutingSchema.default(createDefaultOpenRouterRouting()),
  verification: providerVerificationStateSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export interface StoredProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  proxyId: string | null;
  defaultModel: string | null;
  requestTimeoutSec: number;
  enabled: boolean;
  iconName: ProviderIconName;
  iconColorId: ColorPresetId | null;
  iconSource?: IconSource;
  apiMode: ApiMode;
  clientProfile: ClientProfile;
  tokenBudget: number | null;
  contextWindow: number | null;
  voiceModel: string | null;
  voiceFallbackModels: string[];
  voiceLanguage: VoiceLanguage;
  voicePrompt: string | null;
  openRouterRouting: OpenRouterRouting;
  verification: ProviderVerificationState;
  createdAt: string;
  updatedAt: string;
}

export const proxyProtocolSchema = z.enum(["http", "https", "socks5", "socks5h"]);

export const proxyLastTestSchema = z.object({
  ok: z.boolean(),
  testedAt: z.string(),
  latencyMs: z.number().nullable(),
  error: z.string().nullable(),
});

export type ProxyLastTest = z.infer<typeof proxyLastTestSchema>;

export const storedProxyConfigSchema = z.object({
  id: proxyIdSchema,
  name: displayNameSchema,
  url: rawProxyUrlSchema.transform((val) => sanitizeProxyUrl(val).cleanUrl),
  protocol: proxyProtocolSchema,
  enabled: z.boolean(),
  lastTest: proxyLastTestSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export interface StoredProxyConfig {
  id: string;
  name: string;
  url: string;
  protocol: ProxyProtocol;
  enabled: boolean;
  lastTest: ProxyLastTest | null;
  createdAt: string;
  updatedAt: string;
}

export const persistedPluginStateSchema = z.object({
  version: z.literal(1),
  providers: z.array(storedProviderConfigSchema),
  proxies: z.array(storedProxyConfigSchema),
});

export interface PersistedPluginState {
  version: 1;
  providers: StoredProviderConfig[];
  proxies: StoredProxyConfig[];
}

export const storedProxyCredentialSchema = z.object({
  username: z.string(),
  password: z.string(),
});

export interface StoredProxyCredential {
  username: string;
  password: string;
}

export const persistedPluginSecretsSchema = z.object({
  version: z.literal(1),
  providerKeys: z.record(z.string(), z.string()),
  proxyCredentials: z.record(z.string(), storedProxyCredentialSchema),
});

export interface PersistedPluginSecrets {
  version: 1;
  providerKeys: Record<string, string>;
  proxyCredentials: Record<string, StoredProxyCredential>;
}

export function createDefaultVerificationState(): ProviderVerificationState {
  return {
    status: "unverified",
    testedAt: null,
    latencyMs: null,
    modelCount: null,
    error: null,
    cachedModels: [],
  };
}

export function createEmptyPluginState(): PersistedPluginState {
  return {
    version: 1,
    providers: [],
    proxies: [],
  };
}

export function createEmptyPluginSecrets(): PersistedPluginSecrets {
  return {
    version: 1,
    providerKeys: {},
    proxyCredentials: {},
  };
}

export const DEFAULT_PROVIDER_ICON = DEFAULT_ICON_NAME;
