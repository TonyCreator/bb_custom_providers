// TypeScript | src/app/components/provider-form.tsx | Modal form for creating or editing a custom provider with API mode, context, discovery, and inline connection test

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { useState, type FormEvent } from "react";
import {
  isOpenRouterBaseUrl,
  normalizeOpenRouterRouting,
} from "../../shared/openrouter-constants.ts";
import {
  DEFAULT_ICON_NAME,
  NEUTRAL_ICON_TINT,
  detectBrandLogo,
  getBrandLogoByIconName,
  getColorPresetById,
} from "../../shared/palette.ts";
import { iconRef } from "./brand-icons.tsx";
import { CollapsibleSection } from "./collapsible-section.tsx";
import { FieldInput, FieldSelect } from "./field.tsx";
import { OpenRouterRoutingSection } from "./openrouter-routing-section.tsx";
import {
  resolveThemeTint,
  useIsDarkTheme,
  type ApiMode,
  type ClientProfile,
  type FetchOpenRouterCatalogResult,
  type OpenRouterRouting,
  type ProviderRouting,
  type ProviderView,
  type ProxyView,
  type TestProviderResult,
  type VoiceLanguage,
} from "../types.ts";

export interface ProviderFormSubmitData {
  id?: string;
  displayName: string;
  baseUrl: string;
  fallbackBaseUrl: string | null;
  apiMode: ApiMode;
  clientProfile: ClientProfile;
  apiKey?: string;
  clearApiKey?: boolean;
  proxyId: string | null;
  defaultModel: string | null;
  modelProviderRouting: Record<string, ProviderRouting>;
  contextWindow: number | null;
  discoverModels: boolean;
  requestTimeoutSec: number;
  enabled: boolean;
  tokenBudget: number | null;
  voiceModel: string | null;
  voiceFallbackModels: string[];
  voiceLanguage: VoiceLanguage;
  voicePrompt: string | null;
  titleModel: string | null;
  openRouterRouting: OpenRouterRouting;
}

export interface ProviderFormProps {
  pluginId?: string;
  mode: "create" | "edit";
  initial?: ProviderView;
  proxies: readonly ProxyView[];
  saving: boolean;
  onSubmit: (data: ProviderFormSubmitData) => Promise<void>;
  onTestDraft: (draft: {
    id?: string;
    baseUrl: string;
    fallbackBaseUrl: string | null;
    apiMode: ApiMode;
    clientProfile: ClientProfile;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId: string | null;
    defaultModel: string | null;
    discoverModels: boolean;
    requestTimeoutSec: number;
  }) => Promise<TestProviderResult>;
  onFetchOpenRouterCatalog: (draft: {
    id?: string;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId: string | null;
    requestTimeoutSec: number;
    model: string | null;
  }) => Promise<FetchOpenRouterCatalogResult>;
  onClose: () => void;
}

const CLIENT_PROFILE_OPTIONS: ReadonlyArray<{
  value: ClientProfile;
  label: string;
  hint: string;
}> = [
  { value: "generic", label: "Generic", hint: "Обычный клиент: только Authorization и Content-Type." },
  {
    value: "codex",
    label: "Codex CLI",
    hint: "Заголовки Codex CLI (originator, User-Agent, session_id) — для шлюзов, которые пускают только Codex.",
  },
  {
    value: "opencode",
    label: "OpenCode",
    hint: "Заголовки OpenCode (originator, x-opencode-version, User-Agent) — для шлюзов, которые пускают только OpenCode.",
  },
];

const API_MODE_OPTIONS: ReadonlyArray<{ value: ApiMode; label: string }> = [
  { value: "auto", label: "Auto-detect" },
  { value: "chat-completions", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
];

interface RoutingRow {
  model: string;
  providers: string;
  allowFallbacks: boolean;
}

function routingToRows(routing: Record<string, ProviderRouting> | undefined): RoutingRow[] {
  if (!routing) return [];
  return Object.entries(routing).map(([model, route]) => ({
    model,
    providers: route.order.join(", "),
    allowFallbacks: route.allowFallbacks,
  }));
}

function rowsToRouting(rows: readonly RoutingRow[]): Record<string, ProviderRouting> {
  const out: Record<string, ProviderRouting> = {};
  for (const row of rows) {
    const model = row.model.trim();
    if (!model) continue;
    const order: string[] = [];
    for (const raw of row.providers.split(/[,\s]+/)) {
      const slug = raw.trim().toLowerCase();
      if (slug && !order.includes(slug)) order.push(slug);
    }
    if (order.length === 0) continue;
    out[model] = { order, allowFallbacks: row.allowFallbacks };
  }
  return out;
}

function toSlugPreview(displayName: string): string {
  const cyrillic: Record<string, string> = {
    а: "a",
    б: "b",
    в: "v",
    г: "g",
    д: "d",
    е: "e",
    ё: "e",
    ж: "zh",
    з: "z",
    и: "i",
    й: "y",
    к: "k",
    л: "l",
    м: "m",
    н: "n",
    о: "o",
    п: "p",
    р: "r",
    с: "s",
    т: "t",
    у: "u",
    ф: "f",
    х: "kh",
    ц: "ts",
    ч: "ch",
    ш: "sh",
    щ: "shch",
    ъ: "",
    ы: "y",
    ь: "",
    э: "e",
    ю: "yu",
    я: "ya",
  };
  let out = "";
  for (const ch of displayName.trim().toLowerCase()) {
    out += cyrillic[ch] ?? ch;
  }
  return out
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function normalizeDraftUrlForComparison(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  parsed.hash = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.toString().replace(/\/+$/, "");
}

function validateFallbackEndpointDraft(
  rawFallbackUrl: string,
  rawPrimaryUrl: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = rawFallbackUrl.trim();
  if (!trimmed) return { ok: true, value: null };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Fallback Endpoint URL должен начинаться с http:// или https://." };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return { ok: false, error: "Fallback Endpoint URL должен начинаться с http:// или https://." };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "Fallback Endpoint URL должен содержать домен или IP." };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "Fallback Endpoint URL не должен содержать встроенные логин и пароль.",
    };
  }
  try {
    if (normalizeDraftUrlForComparison(trimmed) === normalizeDraftUrlForComparison(rawPrimaryUrl)) {
      return {
        ok: false,
        error: "Fallback Endpoint URL должен отличаться от основного Endpoint URL.",
      };
    }
  } catch {
    // Primary URL validation handles malformed primary URLs separately.
  }
  return { ok: true, value: trimmed };
}

export function ProviderForm({
  pluginId = "custom-providers",
  mode,
  initial,
  proxies,
  saving,
  onSubmit,
  onTestDraft,
  onFetchOpenRouterCatalog,
  onClose,
}: ProviderFormProps) {
  const isDark = useIsDarkTheme();
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");
  const [id, setId] = useState(initial?.id ?? "");
  const [idManuallyEdited, setIdManuallyEdited] = useState(mode === "edit");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState(initial?.fallbackBaseUrl ?? "");
  const [apiMode, setApiMode] = useState<ApiMode>(initial?.apiMode ?? "chat-completions");
  const [clientProfile, setClientProfile] = useState<ClientProfile>(
    initial?.clientProfile ?? "generic",
  );
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [proxyId, setProxyId] = useState<string>(initial?.proxyId ?? "");
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? "");
  const [contextInput, setContextInput] = useState(
    initial?.contextWindow !== null && initial?.contextWindow !== undefined
      ? String(initial.contextWindow)
      : "",
  );
  const [discoverModels, setDiscoverModels] = useState(initial?.discoverModels ?? true);
  const [requestTimeoutSec, setRequestTimeoutSec] = useState(
    String(initial?.requestTimeoutSec ?? 600),
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [tokenBudget, setTokenBudget] = useState(
    initial?.tokenBudget !== null && initial?.tokenBudget !== undefined
      ? String(initial.tokenBudget)
      : "",
  );
  const [voiceModel, setVoiceModel] = useState(initial?.voiceModel ?? "");
  const [voiceFallbackText, setVoiceFallbackText] = useState(
    (initial?.voiceFallbackModels ?? []).join(", "),
  );
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>(
    initial?.voiceLanguage ?? "ru",
  );
  const [voicePrompt, setVoicePrompt] = useState(initial?.voicePrompt ?? "");
  const [titleModel, setTitleModel] = useState(initial?.titleModel ?? "");
  const [routingRows, setRoutingRows] = useState<RoutingRow[]>(() =>
    routingToRows(initial?.modelProviderRouting),
  );
  const [openRouterRouting, setOpenRouterRouting] = useState<OpenRouterRouting>(() =>
    normalizeOpenRouterRouting(initial?.openRouterRouting),
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestProviderResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(
    initial?.verification.cachedModels ?? [],
  );
  const [formError, setFormError] = useState<string | null>(null);
  const isOpenRouterDraft =
    /openrouter/i.test(baseUrl) || /openrouter/i.test(displayName);

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    if (mode === "create" && !idManuallyEdited) {
      setId(toSlugPreview(value));
    }
  };

  const handleTest = async () => {
    setFormError(null);
    setTestResult(null);
    if (!baseUrl.trim()) {
      setFormError("Укажите Endpoint URL перед проверкой подключения.");
      return;
    }
    const fallbackValidation = validateFallbackEndpointDraft(fallbackBaseUrl, baseUrl);
    if (!fallbackValidation.ok) {
      setFormError(fallbackValidation.error);
      return;
    }
    setTesting(true);
    try {
      const timeoutNum = Math.max(5, Math.min(600, Number(requestTimeoutSec) || 600));
      const res = await onTestDraft({
        id: mode === "edit" ? initial?.id : undefined,
        baseUrl: baseUrl.trim(),
        fallbackBaseUrl: fallbackValidation.value,
        apiMode,
        clientProfile,
        apiKey: apiKey.trim() || undefined,
        clearApiKey,
        proxyId: proxyId || null,
        defaultModel: defaultModel.trim() || null,
        discoverModels,
        requestTimeoutSec: timeoutNum,
      });
      setTestResult(res);
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels(res.models);
        if (!defaultModel.trim()) {
          setDefaultModel(res.models[0] ?? "");
        }
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const trimmedName = displayName.trim();
    const trimmedUrl = baseUrl.trim();
    if (!trimmedName) {
      setFormError("Укажите имя провайдера (Name).");
      return;
    }
    if (!trimmedUrl) {
      setFormError("Укажите Endpoint URL.");
      return;
    }

    const fallbackValidation = validateFallbackEndpointDraft(fallbackBaseUrl, trimmedUrl);
    if (!fallbackValidation.ok) {
      setFormError(fallbackValidation.error);
      return;
    }

    const trimmedContext = contextInput.trim();
    let parsedContext: number | null = null;
    if (trimmedContext.length > 0 && trimmedContext.toLowerCase() !== "auto") {
      const num = Number(trimmedContext);
      if (!Number.isInteger(num) || num < 1000 || num > 10_000_000) {
        setFormError("Context должен быть Auto или целым числом от 1000 до 10000000.");
        return;
      }
      parsedContext = num;
    }

    const timeoutNum = Math.floor(Number(requestTimeoutSec));
    if (!Number.isFinite(timeoutNum) || timeoutNum < 5 || timeoutNum > 600) {
      setFormError("Таймаут должен быть целым числом от 5 до 600 секунд.");
      return;
    }

    const budgetRaw = tokenBudget.trim();
    const budgetNum = budgetRaw ? Math.floor(Number(budgetRaw)) : null;
    if (budgetNum !== null && (!Number.isFinite(budgetNum) || budgetNum < 0)) {
      setFormError("Бюджет токенов должен быть целым неотрицательным числом или пустым.");
      return;
    }

    if (
      isOpenRouterBaseUrl(trimmedUrl) &&
      openRouterRouting.mode !== "auto" &&
      openRouterRouting.order.length === 0
    ) {
      setFormError(
        "Добавьте хотя бы одного провайдера OpenRouter или выберите режим «Автоматически».",
      );
      return;
    }

    try {
      await onSubmit({
        id: mode === "create" ? id.trim() || undefined : initial?.id,
        displayName: trimmedName,
        baseUrl: trimmedUrl,
        fallbackBaseUrl: fallbackValidation.value,
        apiMode,
        clientProfile,
        apiKey: clearApiKey ? undefined : apiKey.trim() || undefined,
        clearApiKey: mode === "edit" ? clearApiKey : undefined,
        proxyId: proxyId || null,
        defaultModel: defaultModel.trim() || null,
        modelProviderRouting: rowsToRouting(routingRows),
        contextWindow: parsedContext,
        discoverModels,
        requestTimeoutSec: timeoutNum,
        enabled,
        tokenBudget: budgetNum,
        voiceModel: voiceModel.trim() || null,
        voiceFallbackModels: voiceFallbackText
          .split(",")
          .map((item) => item.trim())
          .filter((item, index, arr) => item.length > 0 && arr.indexOf(item) === index)
          .slice(0, 10),
        voiceLanguage,
        voicePrompt: voicePrompt.trim() || null,
        titleModel: titleModel.trim() || null,
        openRouterRouting,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const fallbackSummary = [
    defaultModel.trim() || "без fallback",
    `${requestTimeoutSec || "600"} с`,
    contextInput.trim() ? `ctx ${contextInput.trim()}` : null,
    tokenBudget.trim() ? `лимит ${tokenBudget.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const voiceSummary = voiceModel.trim()
    ? `${voiceModel.trim()} · ${voiceLanguage.toUpperCase()}`
    : "не настроено";

  const titleSummary = titleModel.trim() ? titleModel.trim() : "не настроено";

  const openRouterSummary = (() => {
    if (openRouterRouting.mode === "only" && openRouterRouting.order.length > 0) {
      return `только ${openRouterRouting.order.join(", ")}`;
    }
    if (openRouterRouting.mode === "prefer" && openRouterRouting.order.length > 0) {
      return openRouterRouting.order.join(" → ");
    }
    if (
      openRouterRouting.sort !== "default" ||
      openRouterRouting.requireParameters ||
      openRouterRouting.dataCollection !== "default"
    ) {
      return "авто (фильтры)";
    }
    return "автоматически";
  })();

  const showOpenRouterSection =
    isOpenRouterBaseUrl(baseUrl) ||
    openRouterRouting.mode !== "auto" ||
    openRouterRouting.order.length > 0 ||
    openRouterRouting.sort !== "default" ||
    openRouterRouting.requireParameters ||
    openRouterRouting.dataCollection !== "default";

  const headerBrand =
    mode === "edit" && initial
      ? getBrandLogoByIconName(initial.iconName)
      : detectBrandLogo({ id, displayName, baseUrl });
  const headerIconName =
    mode === "edit" && initial
      ? initial.iconName
      : headerBrand?.id ?? DEFAULT_ICON_NAME;
  const headerTint =
    mode === "edit" && initial
      ? initial.iconTint
      : getColorPresetById(headerBrand?.colorId)?.tint ?? NEUTRAL_ICON_TINT;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "create" ? "Новый провайдер" : "Редактировать провайдер"}
    >
      <form
        onSubmit={handleSubmit}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-lg"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background"
              style={{ color: resolveThemeTint(headerTint, isDark) }}
              title={headerBrand ? `Логотип: ${headerBrand.label}` : `Иконка: ${headerIconName}`}
            >
              <BbIcon name={iconRef(pluginId, headerIconName)} className="h-4 w-4" aria-hidden="true" />
            </span>
            <h3 className="truncate text-base font-semibold">
              {mode === "create" ? "Добавить провайдера" : `Редактировать: ${initial?.displayName}`}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Закрыть"
          >
            ✕
          </button>
        </div>

        <div className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Name *
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => handleDisplayNameChange(e.target.value)}
                placeholder="Например, Api.xingchiapi.com"
                maxLength={80}
                required
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Provider ID
              </label>
              <input
                type="text"
                value={id}
                disabled={mode === "edit"}
                onChange={(e) => {
                  setIdManuallyEdited(true);
                  setId(e.target.value.toLowerCase());
                }}
                placeholder="api-xingchiapi-com"
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              Endpoint URL *
            </label>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.xingchiapi.com/v1"
              required
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              Fallback Endpoint URL (опционально)
            </label>
            <input
              type="url"
              value={fallbackBaseUrl}
              onChange={(e) => setFallbackBaseUrl(e.target.value)}
              placeholder="https://backup.example.com/v1"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
              Резервный URL на случай сетевой ошибки, таймаута, HTTP 408/429 или 5xx основного эндпоинта.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              API Mode
            </label>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1 sm:grid-cols-4">
              {API_MODE_OPTIONS.map((option) => {
                const selected = apiMode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setApiMode(option.value)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? "border border-border bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              Client profile
            </label>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1">
              {CLIENT_PROFILE_OPTIONS.map((option) => {
                const selected = clientProfile === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    title={option.hint}
                    onClick={() => setClientProfile(option.value)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? "border border-border bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
              {CLIENT_PROFILE_OPTIONS.find((option) => option.value === clientProfile)?.hint}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="sm:col-span-3">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Default Model
              </label>
              <input
                type="text"
                list="custom-provider-models-list"
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="gpt-6.1-sol"
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <datalist id="custom-provider-models-list">
                {discoveredModels.map((modelId) => (
                  <option key={modelId} value={modelId} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Context
              </label>
              <input
                type="text"
                value={contextInput}
                onChange={(e) => setContextInput(e.target.value)}
                placeholder="Auto"
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          {isOpenRouterDraft && (
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-foreground">OpenRouter provider routing (по моделям)</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                    Привязывает модель к конкретным апстримам. Порядок — через запятую
                    (например, anthropic, google). Model = * задаёт маршрут для всех моделей.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setRoutingRows((prev) => [
                      ...prev,
                      { model: "", providers: "", allowFallbacks: true },
                    ])
                  }
                  className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-muted"
                >
                  + Route
                </button>
              </div>

              {routingRows.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  Маршрутов по моделям нет.
                </p>
              ) : (
                <div className="space-y-2">
                  {routingRows.map((row, index) => (
                    <div
                      key={index}
                      className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto]"
                    >
                      <input
                        type="text"
                        list="custom-provider-models-list"
                        value={row.model}
                        onChange={(e) =>
                          setRoutingRows((prev) =>
                            prev.map((item, i) =>
                              i === index ? { ...item, model: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder="anthropic/claude-sonnet-4"
                        aria-label="Model"
                        className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                      <input
                        type="text"
                        value={row.providers}
                        onChange={(e) =>
                          setRoutingRows((prev) =>
                            prev.map((item, i) =>
                              i === index ? { ...item, providers: e.target.value } : item,
                            ),
                          )
                        }
                        placeholder="anthropic, google"
                        aria-label="Provider order"
                        className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                      <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={row.allowFallbacks}
                          onChange={(e) =>
                            setRoutingRows((prev) =>
                              prev.map((item, i) =>
                                i === index
                                  ? { ...item, allowFallbacks: e.target.checked }
                                  : item,
                              ),
                            )
                          }
                        />
                        fallbacks
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setRoutingRows((prev) => prev.filter((_, i) => i !== index))
                        }
                        className="rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label="Удалить маршрут"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div>
            <FieldInput
              label="API-ключ (хранится локально с правами 0600)"
              type="password"
              value={apiKey}
              disabled={clearApiKey}
              onChange={setApiKey}
              placeholder={
                mode === "edit" && initial?.apiKeySet
                  ? `Leave blank to keep current key (${initial.apiKeyHint ?? "••••"})`
                  : "sk-... (оставьте пустым для локальных эндпоинтов без ключа)"
              }
              autoComplete="off"
              mono
            />
            {mode === "edit" && initial?.apiKeySet && (
              <label className="mt-1.5 inline-flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={clearApiKey}
                  onChange={(e) => {
                    setClearApiKey(e.target.checked);
                    if (e.target.checked) setApiKey("");
                  }}
                />
                Удалить сохранённый API-ключ
              </label>
            )}
          </div>

          <FieldSelect label="Прокси-сервер" value={proxyId} onChange={setProxyId}>
            <option value="">Без прокси (напрямую)</option>
            {proxies.map((proxy) => (
              <option key={proxy.id} value={proxy.id}>
                {proxy.name} ({proxy.protocol.toUpperCase()} · {proxy.url})
                {proxy.enabled ? "" : " [выключен]"}
              </option>
            ))}
          </FieldSelect>

          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Use for new chats
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={discoverModels}
                onChange={(e) => setDiscoverModels(e.target.checked)}
              />
              Discover models
            </label>
          </div>

          <CollapsibleSection title="Настройки фолбэка и лимитов" summary={fallbackSummary}>
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <FieldInput
                label="Таймаут (сек)"
                type="number"
                min={5}
                max={600}
                value={requestTimeoutSec}
                onChange={setRequestTimeoutSec}
                className="min-w-0"
              />

              <FieldInput
                label="Бюджет вывода за 30 дней (токены)"
                type="number"
                min={0}
                value={tokenBudget}
                onChange={setTokenBudget}
                placeholder="Пусто — без лимита"
                className="min-w-0"
                hint="Плагин считает вывод сам и показывает окно в карточке Provider usage."
              />
            </div>
          </CollapsibleSection>

          <CollapsibleSection
            title="Распознавание голоса и транскрибация (STT)"
            summary={voiceSummary}
          >
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <FieldInput
                label="Модель для голосового ввода (STT, необязательно)"
                list="custom-provider-models-list"
                value={voiceModel}
                onChange={setVoiceModel}
                placeholder="Например, whisper-1"
                className="min-w-0 sm:col-span-2"
                mono
                hint="Регистрирует провайдер в Settings → AI services для диктовки в BB."
              />

              <FieldSelect
                label="Язык STT"
                value={voiceLanguage}
                onChange={(next) => setVoiceLanguage(next as VoiceLanguage)}
                className="min-w-0"
              >
                <option value="ru">Русский (ru)</option>
                <option value="auto">Авто (RU / EN)</option>
                <option value="en">English (en)</option>
              </FieldSelect>

              <FieldInput
                label="Резервные STT-модели (через запятую)"
                value={voiceFallbackText}
                onChange={setVoiceFallbackText}
                placeholder="Пусто — без резервных моделей"
                className="min-w-0"
                mono
              />

              <FieldInput
                label="Словарь терминов STT (опц.)"
                value={voicePrompt}
                onChange={setVoicePrompt}
                placeholder="OmniRoute, BB, TypeScript"
                className="min-w-0 sm:col-span-2"
              />
            </div>
          </CollapsibleSection>

          <CollapsibleSection
            title="Заголовки тредов (BB AI services)"
            summary={titleSummary}
          >
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <FieldInput
                label="Модель для заголовков и коммитов (необязательно)"
                list="custom-provider-models-list"
                value={titleModel}
                onChange={setTitleModel}
                placeholder="Например, deepseek-v4.1-flash"
                className="min-w-0 sm:col-span-2"
                mono
                hint="Провайдер виден в Settings → AI services → Thread titles. Пусто — берётся модель по умолчанию или первая из каталога."
              />
            </div>
          </CollapsibleSection>

          {showOpenRouterSection && (
            <CollapsibleSection
              title="Настройки конкретного провайдера (OpenRouter)"
              summary={openRouterSummary}
            >
              <OpenRouterRoutingSection
                embedded
                value={openRouterRouting}
                defaultModel={defaultModel}
                discoveredModels={discoveredModels}
                onChange={setOpenRouterRouting}
                onFetchCatalog={(probeModel) => {
                  const timeoutNum = Math.max(5, Math.min(600, Number(requestTimeoutSec) || 600));
                  return onFetchOpenRouterCatalog({
                    id: mode === "edit" ? initial?.id : undefined,
                    baseUrl: baseUrl.trim(),
                    apiKey: apiKey.trim() || undefined,
                    clearApiKey,
                    proxyId: proxyId || null,
                    requestTimeoutSec: timeoutNum,
                    model: probeModel,
                  });
                }}
              />
            </CollapsibleSection>
          )}

          {testResult && (
            <div
              className={`space-y-1 rounded-md border px-3 py-2 text-xs ${
                testResult.ok
                  ? testResult.usedFallback || (testResult.fallbackCheck && !testResult.fallbackCheck.ok)
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-destructive/30 bg-destructive/10 text-destructive"
              }`}
            >
              <div>
                {testResult.ok
                  ? testResult.usedFallback
                    ? `Подключение через fallback успешно (${testResult.latencyMs} мс) · Найдено моделей: ${testResult.modelCount}`
                    : `Подключение успешно (${testResult.latencyMs} мс) · Найдено моделей: ${testResult.modelCount}`
                  : `Ошибка подключения (${testResult.latencyMs} мс): ${testResult.error ?? "неизвестная ошибка"}`}
              </div>
              {testResult.ok && testResult.usedFallback && testResult.primaryError && (
                <div className="opacity-90">
                  Основной эндпоинт недоступен: {testResult.primaryError}
                </div>
              )}
              {testResult.ok && !testResult.usedFallback && testResult.fallbackCheck && (
                <div className="opacity-90">
                  {testResult.fallbackCheck.ok
                    ? `Fallback эндпоинт доступен (${testResult.fallbackCheck.latencyMs} мс)`
                    : `Fallback эндпоинт недоступен: ${testResult.fallbackCheck.error ?? "ошибка"}`}
                </div>
              )}
            </div>
          )}

          {formError && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {formError}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <button
            type="button"
            disabled={testing || saving}
            onClick={() => void handleTest()}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            {testing ? "Проверка..." : "Test"}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Сохранение..." : mode === "create" ? "Создать" : "Save"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
