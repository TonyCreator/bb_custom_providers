// TypeScript | src/shared/openrouter-constants.ts | Browser-safe OpenRouter routing types, URL helper, and normalizers

export const OPENROUTER_ROUTING_MODES = ["auto", "prefer", "only"] as const;
export type OpenRouterRoutingMode = (typeof OPENROUTER_ROUTING_MODES)[number];
export const DEFAULT_OPENROUTER_ROUTING_MODE: OpenRouterRoutingMode = "auto";

export const OPENROUTER_SORT_IDS = ["default", "price", "throughput", "latency"] as const;
export type OpenRouterSortId = (typeof OPENROUTER_SORT_IDS)[number];
export const DEFAULT_OPENROUTER_SORT: OpenRouterSortId = "default";

export const OPENROUTER_DATA_COLLECTION_IDS = ["default", "allow", "deny"] as const;
export type OpenRouterDataCollection = (typeof OPENROUTER_DATA_COLLECTION_IDS)[number];
export const DEFAULT_OPENROUTER_DATA_COLLECTION: OpenRouterDataCollection = "default";

export const MAX_OPENROUTER_PROVIDERS = 10;
export const MAX_PROVIDER_NAME_LENGTH = 80;

export interface OpenRouterRouting {
  mode: OpenRouterRoutingMode;
  order: string[];
  allowFallbacks: boolean;
  sort: OpenRouterSortId;
  requireParameters: boolean;
  dataCollection: OpenRouterDataCollection;
}

export function createDefaultOpenRouterRouting(): OpenRouterRouting {
  return {
    mode: DEFAULT_OPENROUTER_ROUTING_MODE,
    order: [],
    allowFallbacks: true,
    sort: DEFAULT_OPENROUTER_SORT,
    requireParameters: false,
    dataCollection: DEFAULT_OPENROUTER_DATA_COLLECTION,
  };
}

/** Trims, de-duplicates, and bounds the provider slugs/names sent to OpenRouter. */
export function normalizeProviderNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_PROVIDER_NAME_LENGTH) continue;
    if (out.includes(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= MAX_OPENROUTER_PROVIDERS) break;
  }
  return out;
}

function pickEnum<T extends string>(value: unknown, ids: readonly T[], fallback: T): T {
  return typeof value === "string" && (ids as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function normalizeOpenRouterRouting(value: unknown): OpenRouterRouting {
  const defaults = createDefaultOpenRouterRouting();
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const rec = value as Record<string, unknown>;
  return {
    mode: pickEnum(rec.mode, OPENROUTER_ROUTING_MODES, defaults.mode),
    order: normalizeProviderNames(rec.order),
    allowFallbacks:
      typeof rec.allowFallbacks === "boolean" ? rec.allowFallbacks : defaults.allowFallbacks,
    sort: pickEnum(rec.sort, OPENROUTER_SORT_IDS, defaults.sort),
    requireParameters:
      typeof rec.requireParameters === "boolean"
        ? rec.requireParameters
        : defaults.requireParameters,
    dataCollection: pickEnum(
      rec.dataCollection,
      OPENROUTER_DATA_COLLECTION_IDS,
      defaults.dataCollection,
    ),
  };
}

/** True when the base URL points at OpenRouter itself. */
export function isOpenRouterBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}
