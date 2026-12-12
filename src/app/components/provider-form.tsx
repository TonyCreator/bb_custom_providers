// TypeScript | src/app/components/provider-form.tsx | Modal form for creating or editing a custom provider with API mode, context, discovery, and inline connection test

import { useState, type FormEvent } from "react";
import type {
  ApiMode,
  ClientProfile,
  ProviderRouting,
  ProviderView,
  ProxyView,
  TestProviderResult,
} from "../types.ts";

export interface ProviderFormSubmitData {
  id?: string;
  displayName: string;
  baseUrl: string;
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
}

export interface ProviderFormProps {
  mode: "create" | "edit";
  initial?: ProviderView;
  proxies: readonly ProxyView[];
  saving: boolean;
  onSubmit: (data: ProviderFormSubmitData) => Promise<void>;
  onTestDraft: (draft: {
    id?: string;
    baseUrl: string;
    apiMode: ApiMode;
    clientProfile: ClientProfile;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId: string | null;
    defaultModel: string | null;
    discoverModels: boolean;
    requestTimeoutSec: number;
  }) => Promise<TestProviderResult>;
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

export function ProviderForm({
  mode,
  initial,
  proxies,
  saving,
  onSubmit,
  onTestDraft,
  onClose,
}: ProviderFormProps) {
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");
  const [id, setId] = useState(initial?.id ?? "");
  const [idManuallyEdited, setIdManuallyEdited] = useState(mode === "edit");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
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
    String(initial?.requestTimeoutSec ?? 120),
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [routingRows, setRoutingRows] = useState<RoutingRow[]>(() =>
    routingToRows(initial?.modelProviderRouting),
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
    if (!baseUrl.trim()) {
      setFormError("Укажите Endpoint URL перед проверкой подключения.");
      return;
    }
    setTesting(true);
    try {
      const timeoutNum = Math.max(5, Math.min(600, Number(requestTimeoutSec) || 120));
      const res = await onTestDraft({
        id: mode === "edit" ? initial?.id : undefined,
        baseUrl: baseUrl.trim(),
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

    const trimmedContext = contextInput.trim();
    let parsedContext: number | null = null;
    if (trimmedContext.length > 0 && trimmedContext.toLowerCase() !== "auto") {
      const num = Number(trimmedContext);
      if (!Number.isInteger(num) || num < 1024 || num > 10_000_000) {
        setFormError("Context должен быть Auto или целым числом от 1024 до 10000000.");
        return;
      }
      parsedContext = num;
    }

    const timeoutNum = Math.floor(Number(requestTimeoutSec));
    if (!Number.isFinite(timeoutNum) || timeoutNum < 5 || timeoutNum > 600) {
      setFormError("Таймаут должен быть целым числом от 5 до 600 секунд.");
      return;
    }

    try {
      await onSubmit({
        id: mode === "create" ? id.trim() || undefined : initial?.id,
        displayName: trimmedName,
        baseUrl: trimmedUrl,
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
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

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
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">
            {mode === "create" ? "Добавить провайдера" : `Редактировать: ${initial?.displayName}`}
          </h3>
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
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1">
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
                  <p className="text-xs font-medium text-foreground">OpenRouter provider routing</p>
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
                  Маршрутов нет. OpenRouter выбирает провайдера автоматически.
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
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              API Key
            </label>
            <input
              type="password"
              value={apiKey}
              disabled={clearApiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                mode === "edit" && initial?.apiKeySet
                  ? `Leave blank to keep current key (${initial.apiKeyHint ?? "••••"})`
                  : "sk-... (оставьте пустым для локальных эндпоинтов без ключа)"
              }
              autoComplete="off"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-primary/40"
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Прокси-сервер
              </label>
              <select
                value={proxyId}
                onChange={(e) => setProxyId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="">Без прокси (напрямую)</option>
                {proxies.map((proxy) => (
                  <option key={proxy.id} value={proxy.id}>
                    {proxy.name} ({proxy.protocol.toUpperCase()} · {proxy.url})
                    {proxy.enabled ? "" : " [выключен]"}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Таймаут (сек)
              </label>
              <input
                type="number"
                min={5}
                max={600}
                value={requestTimeoutSec}
                onChange={(e) => setRequestTimeoutSec(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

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

          {testResult && (
            <div
              className={`rounded-md border px-3 py-2 text-xs ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-destructive/30 bg-destructive/10 text-destructive"
              }`}
            >
              {testResult.ok
                ? `Подключение успешно (${testResult.latencyMs} мс) · Найдено моделей: ${testResult.modelCount}`
                : `Ошибка подключения (${testResult.latencyMs} мс): ${testResult.error ?? "неизвестная ошибка"}`}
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
