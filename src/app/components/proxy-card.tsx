// TypeScript | src/app/components/proxy-card.tsx | Card displaying a reusable proxy profile, linked providers, and actions

import type { ProxyView } from "../types.ts";

export interface ProxyCardProps {
  proxy: ProxyView;
  testing: boolean;
  busy: boolean;
  onTest: (proxy: ProxyView) => void;
  onEdit: (proxy: ProxyView) => void;
  onToggle: (proxy: ProxyView, enabled: boolean) => void;
  onDelete: (proxy: ProxyView) => void;
}

export function ProxyCard({
  proxy,
  testing,
  busy,
  onTest,
  onEdit,
  onToggle,
  onDelete,
}: ProxyCardProps) {
  return (
    <div
      className={`rounded-xl border border-border bg-card p-4 transition-opacity ${
        proxy.enabled ? "" : "opacity-70"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-foreground">{proxy.name}</h3>
            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-primary">
              {proxy.protocol}
            </span>
            {!proxy.enabled && (
              <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                Выключен
              </span>
            )}
            {proxy.lastTest && (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  proxy.lastTest.ok
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-destructive/15 text-destructive"
                }`}
              >
                {proxy.lastTest.ok
                  ? `Доступен${proxy.lastTest.latencyMs !== null ? ` · ${proxy.lastTest.latencyMs} мс` : ""}`
                  : "Ошибка проверки"}
              </span>
            )}
          </div>

          <div className="mt-1 truncate font-mono text-xs text-muted-foreground">{proxy.url}</div>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded-md bg-muted/60 px-2 py-0.5">
              {proxy.hasAuth
                ? `Авторизация: ${proxy.username ?? "задана"}${proxy.passwordSet ? " · пароль задан" : ""}`
                : "Без авторизации"}
            </span>

            <span className="rounded-md bg-muted/60 px-2 py-0.5">
              Провайдеров: {proxy.linkedProviders.length}
            </span>
          </div>

          {proxy.linkedProviders.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {proxy.linkedProviders.map((provider) => (
                <span
                  key={provider.id}
                  className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-foreground"
                >
                  {provider.displayName}
                  {!provider.enabled ? " (выкл.)" : ""}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy || testing}
            onClick={() => onTest(proxy)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {testing ? "Проверка..." : "Проверить"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onEdit(proxy)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            Изменить
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onToggle(proxy, !proxy.enabled)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {proxy.enabled ? "Выключить" : "Включить"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => onDelete(proxy)}
            className="rounded-md border border-destructive/30 bg-background px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
          >
            Удалить
          </button>
        </div>
      </div>

      {proxy.lastTest && !proxy.lastTest.ok && proxy.lastTest.error && (
        <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {proxy.lastTest.error}
        </div>
      )}
    </div>
  );
}
