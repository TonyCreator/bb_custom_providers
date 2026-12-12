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
export const MAX_MODEL_ROUTINGS = 100;
export const MAX_PROVIDER_ORDER = 10;
export const MIN_CONTEXT_WINDOW = 1024;
export const MAX_CONTEXT_WINDOW = 10_000_000;

export const API_MODES = [
  "auto",
  "chat-completions",
  "responses",
  "anthropic-messages",
] as const;

export type ApiMode = (typeof API_MODES)[number];
export const DEFAULT_API_MODE: ApiMode = "chat-completions";
export const apiModeSchema = z.preprocess(
  (value) => value === "chat" ? "chat-completions" : value,
  z.enum(API_MODES),
);

// Client profiles impersonate a known CLI client so endpoints that only allow
// approved coding agents (Codex, Claude Code, ...) accept the request.
export const CLIENT_PROFILES = ["generic", "codex", "opencode"] as const;

export type ClientProfile = (typeof CLIENT_PROFILES)[number];
export const DEFAULT_CLIENT_PROFILE: ClientProfile = "generic";
export const clientProfileSchema = z.enum(CLIENT_PROFILES);

// OpenRouter accepts a per-request `provider` object. It pins a model to
// concrete upstream providers: preferred order and whether OpenRouter may fall
// back to other providers. The map key is a model id. The key "*" matches every
// model of the provider.
export const providerRoutingSchema = z.object({
  order: z.array(z.string().trim().min(1).max(64)).max(MAX_PROVIDER_ORDER),
  allowFallbacks: z.boolean().default(true),
});

export type ProviderRouting = z.infer<typeof providerRoutingSchema>;

export const modelProviderRoutingSchema = z
  .record(z.string().trim().min(1).max(200), providerRoutingSchema)
  .default({});

export const contextWindowSchema = z
  .number()
  .int()
  .min(MIN_CONTEXT_WINDOW, `Context window must be at least ${MIN_CONTEXT_WINDOW} tokens.`)
  .max(MAX_CONTEXT_WINDOW, `Context window must be at most ${MAX_CONTEXT_WINDOW} tokens.`);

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
export const colorPresetIdSchema = z.enum(COLOR_PRESET_IDS);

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
  apiMode: apiModeSchema.default(DEFAULT_API_MODE),
  clientProfile: clientProfileSchema.default(DEFAULT_CLIENT_PROFILE),
  proxyId: proxyIdSchema.nullable(),
  defaultModel: z.string().trim().min(1).max(200).nullable(),
  modelProviderRouting: modelProviderRoutingSchema,
  contextWindow: contextWindowSchema.nullable().default(null),
  discoverModels: z.boolean().default(true),
  requestTimeoutSec: z
    .number()
    .int()
    .min(MIN_REQUEST_TIMEOUT_SEC)
    .max(MAX_REQUEST_TIMEOUT_SEC),
  enabled: z.boolean(),
  iconName: providerIconNameSchema,
  iconColorId: colorPresetIdSchema.nullable(),
  verification: providerVerificationStateSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export interface StoredProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  apiMode: ApiMode;
  clientProfile: ClientProfile;
  proxyId: string | null;
  defaultModel: string | null;
  modelProviderRouting: Record<string, ProviderRouting>;
  contextWindow: number | null;
  discoverModels: boolean;
  requestTimeoutSec: number;
  enabled: boolean;
  iconName: ProviderIconName;
  iconColorId: ColorPresetId | null;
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

const MODEL_ROUTING_WILDCARD = "*";

export function normalizeModelRoutingKey(modelId: string): string {
  return modelId.trim().slice(0, 200);
}

export function normalizeProviderRouting(input: ProviderRouting | null | undefined): ProviderRouting | null {
  if (!input) return null;
  const order: string[] = [];
  for (const raw of input.order) {
    const slug = raw.trim().toLowerCase();
    if (slug.length === 0) continue;
    if (order.includes(slug)) continue;
    order.push(slug);
    if (order.length >= MAX_PROVIDER_ORDER) break;
  }
  if (order.length === 0) return null;
  return { order, allowFallbacks: input.allowFallbacks !== false };
}

export function normalizeModelProviderRouting(
  input: Record<string, ProviderRouting> | null | undefined,
): Record<string, ProviderRouting> {
  const out: Record<string, ProviderRouting> = {};
  if (!input) return out;
  for (const [rawModel, rawRouting] of Object.entries(input)) {
    const model = normalizeModelRoutingKey(rawModel);
    if (model.length === 0) continue;
    const parsed = providerRoutingSchema.safeParse(rawRouting);
    if (!parsed.success) continue;
    const routing = normalizeProviderRouting(parsed.data);
    if (!routing) continue;
    out[model] = routing;
    if (Object.keys(out).length >= MAX_MODEL_ROUTINGS) break;
  }
  return out;
}

export function isOpenRouterProvider(provider: {
  readonly baseUrl: string;
  readonly displayName?: string;
}): boolean {
  return (
    /openrouter/i.test(provider.baseUrl) ||
    (typeof provider.displayName === "string" && /openrouter/i.test(provider.displayName))
  );
}

/**
 * Routing for a model. Returns null when the provider is not OpenRouter or the
 * model has no route. An exact model match wins over the "*" wildcard.
 */
export function resolveModelProviderRouting(
  provider: StoredProviderConfig,
  modelId: string,
): ProviderRouting | null {
  if (!isOpenRouterProvider(provider)) return null;
  const routes = provider.modelProviderRouting ?? {};
  const direct = routes[modelId.trim()];
  if (direct) return direct;
  return routes[MODEL_ROUTING_WILDCARD] ?? null;
}
