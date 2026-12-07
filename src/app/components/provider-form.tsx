// TypeScript | src/app/components/provider-form.tsx | Modal form for creating or editing a custom provider with inline connection test

import { useState, type FormEvent } from "react";
import type {
  ApiMode,
  ClientProfile,
  ProviderView,
  ProxyView,
  TestProviderResult,
} from "../types.ts";

export interface ProviderFormSubmitData {
  id?: string;
  displayName: string;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  proxyId: string | null;
  defaultModel: string | null;
  requestTimeoutSec: number;
  enabled: boolean;
  apiMode: ApiMode;
  clientProfile: ClientProfile;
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
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId: string | null;
    requestTimeoutSec: number;
    clientProfile?: ClientProfile;
  }) => Promise<TestProviderResult>;
  onClose: () => void;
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
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [proxyId, setProxyId] = useState<string>(initial?.proxyId ?? "");
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? "");
  const [requestTimeoutSec, setRequestTimeoutSec] = useState(
    String(initial?.requestTimeoutSec ?? 120),
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [apiMode, setApiMode] = useState<ApiMode>(initial?.apiMode ?? "chat");
  const [clientProfile, setClientProfile] = useState<ClientProfile>(
    initial?.clientProfile ?? "generic",
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestProviderResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>(
    initial?.verification.cachedModels ?? [],
  );
  const [formError, setFormError] = useState<string | null>(null);

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    if (mode === "create" && !idManuallyEdited) {
      setId(toSlugPreview(value));
    }
  };

  const handleTest = async () => {
    setFormError(null);
    if (!baseUrl.trim()) {
      setFormError("Укажите Base URL перед проверкой подключения.");
      return;
    }
    setTesting(true);
    try {
      const timeoutNum = Math.max(5, Math.min(600, Number(requestTimeoutSec) || 120));
      const res = await onTestDraft({
        id: mode === "edit" ? initial?.id : undefined,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        clearApiKey,
        proxyId: proxyId || null,
        requestTimeoutSec: timeoutNum,
        clientProfile,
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
      setFormError("Укажите отображаемое имя провайдера.");
      return;
    }
    if (!trimmedUrl) {
      setFormError("Укажите Base URL эндпоинта.");
      return;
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
        apiKey: clearApiKey ? undefined : apiKey.trim() || undefined,
        clearApiKey: mode === "edit" ? clearApiKey : undefined,
        proxyId: proxyId || null,
        defaultModel: defaultModel.trim() || null,
        requestTimeoutSec: timeoutNum,
        enabled,
        apiMode,
        clientProfile,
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
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-lg"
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
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              Название провайдера *
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => handleDisplayNameChange(e.target.value)}
              placeholder="Например, DeepSeek или OpenRouter"
              maxLength={80}
              required
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              ID провайдера (slug)
            </label>
            <input
              type="text"
              value={id}
              disabled={mode === "edit"}
              onChange={(e) => {
                setIdManuallyEdited(true);
                setId(e.target.value.toLowerCase());
              }}
              placeholder="deepseek"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              Строчные латинские буквы, цифры и дефис (2–64 символа). Без коллизий со встроенными
              провайдерами BB.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              Base URL (OpenAI-compatible) *
            </label>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.deepseek.com/v1"
              required
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">
              API-ключ (хранится локально с правами 0600)
            </label>
            <input
              type="password"
              value={apiKey}
              disabled={clearApiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                mode === "edit" && initial?.apiKeySet
                  ? `Ключ задан (${initial.apiKeyHint ?? "••••"}) — введите новый для замены`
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

          <div>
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                API mode
              </label>
              <select
                value={apiMode}
                onChange={(e) => setApiMode(e.target.value as ApiMode)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="chat">Chat Completions (/chat/completions)</option>
                <option value="responses">Responses API (/responses)</option>
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Шлюзы, отключившие chat/completions, требуют Responses API.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Client profile
              </label>
              <select
                value={clientProfile}
                onChange={(e) => setClientProfile(e.target.value as ClientProfile)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              >
                <option value="generic">Generic (обычный OpenAI-клиент)</option>
                <option value="codex">Codex CLI</option>
                <option value="opencode">OpenCode</option>
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Заголовки клиента для шлюзов с белым списком.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                Модель по умолчанию (fallback)
              </label>
              <input
                type="text"
                list="custom-provider-models-list"
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="Например, deepseek-chat"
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

          <label className="inline-flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Включить провайдер в списке BB сразу после сохранения
          </label>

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
            {testing ? "Проверка..." : "Проверить подключение"}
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
              {saving ? "Сохранение..." : mode === "create" ? "Создать" : "Сохранить"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
