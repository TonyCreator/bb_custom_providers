// TypeScript | src/app/components/provider-form.tsx | Modal form for creating or editing a custom provider with inline connection test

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
  type ProviderView,
  type ProxyView,
  type TestProviderResult,
  type VoiceLanguage,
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
  tokenBudget: number | null;
  contextWindow: number | null;
  voiceModel: string | null;
  voiceFallbackModels: string[];
  voiceLanguage: VoiceLanguage;
  voicePrompt: string | null;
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
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId: string | null;
    requestTimeoutSec: number;
    clientProfile?: ClientProfile;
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
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [proxyId, setProxyId] = useState<string>(initial?.proxyId ?? "");
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? "");
  const [requestTimeoutSec, setRequestTimeoutSec] = useState(
    String(initial?.requestTimeoutSec ?? 120),
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [contextWindow, setContextWindow] = useState(
    initial?.contextWindow !== null && initial?.contextWindow !== undefined
      ? String(initial.contextWindow)
      : "",
  );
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
  const [apiMode, setApiMode] = useState<ApiMode>(initial?.apiMode ?? "chat");
  const [clientProfile, setClientProfile] = useState<ClientProfile>(
    initial?.clientProfile ?? "generic",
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

    const windowRaw = contextWindow.trim();
    const windowNum = windowRaw ? Math.floor(Number(windowRaw)) : null;
    if (windowNum !== null && (!Number.isFinite(windowNum) || windowNum < 1000)) {
      setFormError("Контекстное окно должно быть целым числом не меньше 1000 или пустым.");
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
        apiKey: clearApiKey ? undefined : apiKey.trim() || undefined,
        clearApiKey: mode === "edit" ? clearApiKey : undefined,
        proxyId: proxyId || null,
        defaultModel: defaultModel.trim() || null,
        requestTimeoutSec: timeoutNum,
        enabled,
        apiMode,
        clientProfile,
        tokenBudget: budgetNum,
        contextWindow: windowNum,
        voiceModel: voiceModel.trim() || null,
        voiceFallbackModels: voiceFallbackText
          .split(",")
          .map((item) => item.trim())
          .filter((item, index, arr) => item.length > 0 && arr.indexOf(item) === index)
          .slice(0, 10),
        voiceLanguage,
        voicePrompt: voicePrompt.trim() || null,
        openRouterRouting,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const fallbackSummary = [
    defaultModel.trim() || "без fallback",
    `${requestTimeoutSec || "120"} с`,
    contextWindow.trim() ? `ctx ${contextWindow.trim()}` : null,
    tokenBudget.trim() ? `лимит ${tokenBudget.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const voiceSummary = voiceModel.trim()
    ? `${voiceModel.trim()} · ${voiceLanguage.toUpperCase()}`
    : "не настроено";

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
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-lg"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background"
              style={{ color: resolveThemeTint(headerTint, isDark) }}
              title={headerBrand ? `Логотип: ${headerBrand.label}` : `Иконка: ${headerIconName}`}
            >
              <BbIcon name={`${pluginId}/${headerIconName}`} className="h-4 w-4" aria-hidden="true" />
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
          <FieldInput
            label="Название провайдера *"
            value={displayName}
            onChange={handleDisplayNameChange}
            placeholder="Например, DeepSeek или OpenRouter"
            maxLength={80}
            required
          />

          <FieldInput
            label="ID провайдера (slug)"
            value={id}
            disabled={mode === "edit"}
            onChange={(next) => {
              setIdManuallyEdited(true);
              setId(next.toLowerCase());
            }}
            placeholder="deepseek"
            mono
            hint="Строчные латинские буквы, цифры и дефис (2–64 символа). Без коллизий со встроенными провайдерами BB."
          />

          <FieldInput
            label="Base URL (OpenAI-compatible) *"
            type="url"
            value={baseUrl}
            onChange={setBaseUrl}
            placeholder="https://api.deepseek.com/v1"
            required
            mono
          />

          <div>
            <FieldInput
              label="API-ключ (хранится локально с правами 0600)"
              type="password"
              value={apiKey}
              disabled={clearApiKey}
              onChange={setApiKey}
              placeholder={
                mode === "edit" && initial?.apiKeySet
                  ? `Ключ задан (${initial.apiKeyHint ?? "••••"}) — введите новый для замены`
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

          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <FieldSelect
              label="API mode"
              value={apiMode}
              onChange={(next) => setApiMode(next as ApiMode)}
              className="min-w-0"
              hint="Шлюзы, отключившие chat/completions, требуют Responses API."
            >
              <option value="chat">Chat Completions (/chat/completions)</option>
              <option value="responses">Responses API (/responses)</option>
            </FieldSelect>

            <FieldSelect
              label="Client profile"
              value={clientProfile}
              onChange={(next) => setClientProfile(next as ClientProfile)}
              className="min-w-0"
              hint="Заголовки клиента для шлюзов с белым списком."
            >
              <option value="generic">Generic (обычный OpenAI-клиент)</option>
              <option value="codex">Codex CLI</option>
              <option value="opencode">OpenCode</option>
            </FieldSelect>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Включить провайдер в списке BB сразу после сохранения
          </label>

          <CollapsibleSection title="Настройки фолбэка и лимитов" summary={fallbackSummary}>
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <div className="min-w-0 sm:col-span-2">
                <FieldInput
                  label="Модель по умолчанию (fallback)"
                  list="custom-provider-models-list"
                  value={defaultModel}
                  onChange={setDefaultModel}
                  placeholder="Например, deepseek-chat"
                  mono
                />
                <datalist id="custom-provider-models-list">
                  {discoveredModels.map((modelId) => (
                    <option key={modelId} value={modelId} />
                  ))}
                </datalist>
              </div>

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
                label="Контекстное окно модели (токены)"
                type="number"
                min={1000}
                value={contextWindow}
                onChange={setContextWindow}
                placeholder="Пусто — взять из /models"
                className="min-w-0"
                hint="Нужно для круговой диаграммы контекста в окне ввода."
              />

              <FieldInput
                label="Бюджет вывода за 30 дней (токены)"
                type="number"
                min={0}
                value={tokenBudget}
                onChange={setTokenBudget}
                placeholder="Пусто — без лимита"
                className="min-w-0 sm:col-span-2"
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
                  const timeoutNum = Math.max(5, Math.min(600, Number(requestTimeoutSec) || 120));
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
