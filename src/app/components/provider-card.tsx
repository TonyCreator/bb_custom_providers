// TypeScript | src/app/components/provider-card.tsx | Card displaying a custom provider status, icon tint, proxy badge, and actions

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { detectBrandLogo, getBrandLogoByIconName } from "../../shared/palette.ts";
import { resolveThemeTint, useIsDarkTheme, type ApiMode, type ProviderView } from "../types.ts";
import { iconRef } from "./brand-icons.tsx";

const API_MODE_LABELS: Record<ApiMode, string> = {
  auto: "Auto-detect",
  "chat-completions": "Chat Completions",
  responses: "Responses API",
  "anthropic-messages": "Anthropic Messages",
};

export interface ProviderCardProps {
  pluginId: string;
  provider: ProviderView;
  isActiveVoice?: boolean;
  testing: boolean;
  busy: boolean;
  onTest: (provider: ProviderView) => void;
  onSelectForVoice?: (provider: ProviderView) => void;
  onEditAppearance: (provider: ProviderView) => void;
  onEdit: (provider: ProviderView) => void;
  onToggle: (provider: ProviderView, enabled: boolean) => void;
  onDelete: (provider: ProviderView) => void;
}

export function ProviderCard({
  pluginId,
  provider,
  isActiveVoice = false,
  testing,
  busy,
  onTest,
  onSelectForVoice,
  onEditAppearance,
  onEdit,
  onToggle,
  onDelete,
}: ProviderCardProps) {
  const isDark = useIsDarkTheme();
  const iconColor = resolveThemeTint(provider.iconTint, isDark);
  const brandMeta = getBrandLogoByIconName(provider.iconName);
  const canCustomizeAppearance =
    provider.verification.status === "verified" ||
    provider.iconColorId !== null ||
    detectBrandLogo(provider) !== null;

  const statusBadge = (() => {
    switch (provider.verification.status) {
      case "verified":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
            Проверен
            {provider.verification.modelCount !== null
              ? ` · ${provider.verification.modelCount} мод.`
              : ""}
            {provider.verification.latencyMs !== null
              ? ` · ${provider.verification.latencyMs} мс`
              : ""}
          </span>
        );
      case "error":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive">
            Ошибка проверки
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            Не проверен
          </span>
        );
    }
  })();

  return (
    <div
      className={`rounded-xl border border-border bg-card p-4 transition-opacity ${
        provider.enabled ? "" : "opacity-70"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background"
            style={{ color: iconColor }}
            title={brandMeta ? `Логотип: ${brandMeta.label}` : `Иконка: ${provider.iconName}`}
          >
            <BbIcon
              name={iconRef(pluginId, provider.iconName)}
              className="h-5 w-5"
              aria-hidden="true"
            />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-foreground">
                {provider.displayName}
              </h3>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {provider.id}
              </code>
              {statusBadge}
              {!provider.enabled && (
                <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                  Выключен
                </span>
              )}
            </div>

            <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
              {provider.baseUrl}
            </div>

            {provider.fallbackBaseUrl && (
              <div
                className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80"
                title={`Fallback endpoint: ${provider.fallbackBaseUrl}`}
              >
                Fallback: {provider.fallbackBaseUrl}
              </div>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="rounded-md bg-muted/60 px-2 py-0.5 font-medium text-foreground/85">
                {API_MODE_LABELS[provider.apiMode]}
              </span>

              {provider.clientProfile === "codex" ? (
                <span className="rounded-md bg-violet-500/15 px-2 py-0.5 text-violet-700 dark:text-violet-300">
                  Codex CLI headers
                </span>
              ) : null}

              <span className="rounded-md bg-muted/60 px-2 py-0.5">
                {provider.apiKeySet ? `Ключ: ${provider.apiKeyHint ?? "задан"}` : "Без API-ключа"}
              </span>

              {provider.proxyId ? (
                provider.proxyEnabled === false ? (
                  <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">
                    Прокси «{provider.proxyName ?? provider.proxyId}» выключен (напрямую)
                  </span>
                ) : (
                  <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-sky-700 dark:text-sky-300">
                    Прокси: {provider.proxyName ?? provider.proxyId}
                  </span>
                )
              ) : (
                <span className="rounded-md bg-muted/60 px-2 py-0.5">Напрямую</span>
              )}

              {provider.defaultModel && (
                <span className="rounded-md bg-muted/60 px-2 py-0.5 font-mono text-[11px]">
                  Модель: {provider.defaultModel}
                </span>
              )}

              {provider.voiceModel && (
                <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                  Голос ({(provider.voiceLanguage ?? "ru").toUpperCase()}): {provider.voiceModel}
                  {isActiveVoice ? " · Активен" : ""}
                </span>
              )}

              {provider.titleModel && (
                <span className="rounded-md bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-700 dark:text-sky-300">
                  Заголовки: {provider.titleModel}
                </span>
              )}

              {Object.keys(provider.modelProviderRouting ?? {}).length > 0 && (
                <span className="rounded-md bg-violet-500/15 px-2 py-0.5 text-violet-700 dark:text-violet-300">
                  Маршрутов: {Object.keys(provider.modelProviderRouting).length}
                </span>
              )}

              <span className="rounded-md bg-muted/60 px-2 py-0.5">
                Context: {provider.contextWindow !== null ? provider.contextWindow.toLocaleString("en-US") : "Auto"}
              </span>

              {!provider.discoverModels && (
                <span className="rounded-md bg-muted/60 px-2 py-0.5">
                  Discover models: off
                </span>
              )}

              {provider.openRouterRouting.mode !== "auto" &&
                provider.openRouterRouting.order.length > 0 && (
                  <span className="rounded-md bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                    {provider.openRouterRouting.mode === "only"
                      ? `OpenRouter: только ${provider.openRouterRouting.order.join(", ")}`
                      : `OpenRouter: ${provider.openRouterRouting.order.join(" → ")}${
                          provider.openRouterRouting.allowFallbacks ? "" : " (без fallback)"
                        }`}
                  </span>
                )}

              <span className="rounded-md bg-muted/60 px-2 py-0.5">
                Таймаут: {provider.requestTimeoutSec} с
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy || testing}
            onClick={() => onTest(provider)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {testing ? "Проверка..." : "Проверить"}
          </button>

          {provider.enabled && provider.voiceModel && !isActiveVoice && onSelectForVoice && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectForVoice(provider)}
              className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
            >
              Для голоса
            </button>
          )}

          <button
            type="button"
            disabled={busy || !canCustomizeAppearance}
            onClick={() => onEditAppearance(provider)}
            title={
              canCustomizeAppearance
                ? "Настроить иконку и цвет"
                : "Сначала проверьте подключение для назначения цветной иконки"
            }
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45"
          >
            Иконка и цвет
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onEdit(provider)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            Изменить
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onToggle(provider, !provider.enabled)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {provider.enabled ? "Выключить" : "Включить"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onDelete(provider)}
            className="rounded-md border border-destructive/30 bg-background px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
          >
            Удалить
          </button>
        </div>
      </div>

      {provider.verification.status === "error" && provider.verification.error && (
        <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {provider.verification.error}
        </div>
      )}

      {provider.registrationError && (
        <div className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          Ошибка регистрации в BB: {provider.registrationError}
        </div>
      )}
    </div>
  );
}
