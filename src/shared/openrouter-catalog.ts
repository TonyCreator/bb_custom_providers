// TypeScript | src/shared/openrouter-catalog.ts | Reads OpenRouter provider names and model endpoints for the routing picker

import { isOpenRouterBaseUrl } from "./openrouter-constants.ts";
import { fetchWithProxy } from "./proxy-transport.ts";

export { isOpenRouterBaseUrl };

export interface OpenRouterProviderInfo {
  name: string;
  slug: string;
}

export interface OpenRouterModelEndpoint {
  providerName: string;
  slug: string;
  tag: string;
  label: string;
  quantization: string | null;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
}

export interface OpenRouterCatalogParams {
  baseUrl: string;
  apiKey?: string | null;
  proxyUrl?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  model?: string | null;
}

export interface OpenRouterCatalog {
  /** Every provider OpenRouter routes to, sorted by display name. */
  providers: OpenRouterProviderInfo[];
  /** Endpoints that serve the requested model, or null when no model was asked for. */
  modelEndpoints: OpenRouterModelEndpoint[] | null;
  /** Non-fatal error message when fetching model endpoints failed. */
  modelError: string | null;
}

async function getJson(
  url: string,
  params: OpenRouterCatalogParams,
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (params.apiKey && params.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }
  const response = await fetchWithProxy(
    url,
    { method: "GET", headers, signal: params.signal },
    params.proxyUrl,
    params.timeoutMs,
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const preview = body.trim().slice(0, 200);
    throw new Error(`HTTP ${response.status}${preview ? `: ${preview}` : ""}`);
  }
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("OpenRouter returned invalid JSON.");
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function encodeModelPath(model: string): string {
  return model
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** Provider slugs and model endpoints used by the `provider.order` / `provider.only` request fields. */
export async function fetchOpenRouterCatalog(
  params: OpenRouterCatalogParams,
): Promise<OpenRouterCatalog> {
  const base = params.baseUrl.replace(/\/+$/, "");

  const providersPayload = asRecord(await getJson(`${base}/providers`, params));
  const rows = Array.isArray(providersPayload?.data) ? providersPayload.data : [];
  const providersBySlug = new Map<string, OpenRouterProviderInfo>();
  const slugByName = new Map<string, string>();
  for (const row of rows) {
    const rec = asRecord(row);
    const name = typeof rec?.name === "string" ? rec.name.trim() : "";
    if (!name) continue;
    const rawSlug = typeof rec?.slug === "string" ? rec.slug.trim() : "";
    const slug = rawSlug || name;
    if (!providersBySlug.has(slug)) {
      providersBySlug.set(slug, { name, slug });
    }
    if (!slugByName.has(name.toLowerCase())) {
      slugByName.set(name.toLowerCase(), slug);
    }
  }

  const providers = Array.from(providersBySlug.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  let modelEndpoints: OpenRouterModelEndpoint[] | null = null;
  let modelError: string | null = null;
  const model = params.model?.trim() ?? "";
  if (model) {
    try {
      const modelPayload = asRecord(
        await getJson(`${base}/models/${encodeModelPath(model)}/endpoints`, params),
      );
      const data = asRecord(modelPayload?.data);
      const endpoints = Array.isArray(data?.endpoints) ? data.endpoints : [];
      const seen = new Set<string>();
      const collected: OpenRouterModelEndpoint[] = [];
      for (const endpoint of endpoints) {
        const rec = asRecord(endpoint);
        if (!rec) continue;
        const providerName =
          typeof rec.provider_name === "string" ? rec.provider_name.trim() : "";
        const rawTag = typeof rec.tag === "string" ? rec.tag.trim() : "";
        const baseSlug = rawTag
          ? rawTag.split("/")[0]?.trim() || ""
          : slugByName.get(providerName.toLowerCase()) || providerName;
        const slug = baseSlug || providerName;
        const tag = rawTag || slug;
        if (!tag) continue;
        const dedupeKey = tag.toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const label =
          typeof rec.name === "string" && rec.name.trim()
            ? rec.name.trim()
            : providerName || tag;
        const rawQuant =
          typeof rec.quantization === "string" ? rec.quantization.trim() : "";
        const quantization =
          rawQuant && rawQuant.toLowerCase() !== "unknown" ? rawQuant : null;
        const contextLength =
          typeof rec.context_length === "number" && Number.isFinite(rec.context_length)
            ? Math.round(rec.context_length)
            : null;
        const pricing = asRecord(rec.pricing);
        const promptPrice =
          typeof pricing?.prompt === "string" && pricing.prompt.trim()
            ? pricing.prompt.trim()
            : null;
        const completionPrice =
          typeof pricing?.completion === "string" && pricing.completion.trim()
            ? pricing.completion.trim()
            : null;

        collected.push({
          providerName: providerName || label,
          slug,
          tag,
          label,
          quantization,
          contextLength,
          promptPrice,
          completionPrice,
        });
      }
      modelEndpoints = collected;
    } catch (err) {
      modelEndpoints = [];
      modelError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    providers,
    modelEndpoints,
    modelError,
  };
}
