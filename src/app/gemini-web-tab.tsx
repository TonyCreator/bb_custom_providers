// TypeScript | src/app/gemini-web-tab.tsx | Gemini Web image generation status, sign-in, and CDP controls

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { iconRef } from "./components/brand-icons.tsx";
import type { GeminiWebStatusView } from "./types.ts";

export interface GeminiWebTabProps {
  pluginId: string;
  status: GeminiWebStatusView | null;
  busy: boolean;
  message: string | null;
  onRefresh: () => void;
  onLoginStart: () => void;
  onLoginCancel: () => void;
  onStopDaemon: () => void;
}

const button =
  "rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50";
const primary =
  "rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50";

function StatusRow({
  label,
  value,
  tone = "normal",
}: {
  label: string;
  value: string;
  tone?: "normal" | "good" | "warn" | "bad";
}) {
  const toneClass =
    tone === "good"
      ? "text-emerald-700 dark:text-emerald-300"
      : tone === "warn"
        ? "text-amber-700 dark:text-amber-300"
        : tone === "bad"
          ? "text-destructive"
          : "text-foreground";

  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/60 py-2 last:border-b-0">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className={`${toneClass} truncate font-mono text-xs`} title={value}>
        {value}
      </span>
    </div>
  );
}

export function GeminiWebTab({
  pluginId,
  status,
  busy,
  message,
  onRefresh,
  onLoginStart,
  onLoginCancel,
  onStopDaemon,
}: GeminiWebTabProps) {
  const loginRunning = status?.loginRunning ?? false;
  const ready = status?.available ?? false;
  const proxyLabel = status?.proxyUrl
    ? status.proxyUrl
    : status?.proxySetting === "auto"
      ? "auto (egress.json не задан)"
      : status?.proxySetting === "none" || !status?.proxySetting
        ? "нет (напрямую)"
        : status.proxySetting;

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <BbIcon
          name={iconRef(pluginId, "spark")}
          className="h-5 w-5"
          aria-hidden="true"
        />
        <div className="flex-1">
          <h2 className="text-sm font-semibold">Gemini Web</h2>
          <p className="text-xs text-muted-foreground">
            Генерация и правка изображений через веб-версию Gemini (gemini.google.com).
          </p>
        </div>
        <button className={button} disabled={busy} type="button" onClick={onRefresh}>
          Проверить статус
        </button>
      </div>

      {status && (
        <>
          <div className="rounded-lg border border-border bg-background px-3 py-1">
            <StatusRow
              label="Готовность"
              value={ready ? "готово" : (status.reason ?? "не готово")}
              tone={ready ? "good" : "warn"}
            />
            <StatusRow
              label="Профиль Chrome"
              value={status.profileDir}
            />
            <StatusRow
              label="Cookies сессии"
              value={status.cookiesCached ? "сохранены" : "нет"}
              tone={status.cookiesCached ? "good" : "warn"}
            />
            <StatusRow
              label="CDP-демон"
              value={status.cdpAlive ? "запущен" : "остановлен"}
              tone={status.cdpAlive ? "good" : "normal"}
            />
            <StatusRow label="Прокси" value={proxyLabel} />
            <StatusRow label="Транспорт" value={status.transport} />
            <StatusRow label="Таймаут" value={`${status.timeoutSeconds} с`} />
            <StatusRow
              label="Вход"
              value={status.loginRunning ? "окно Chrome открыто" : "не выполняется"}
              tone={status.loginRunning ? "warn" : "normal"}
            />
          </div>

          {!ready && status.reason && (
            <p className="mt-3 break-words text-xs text-destructive">{status.reason}</p>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              className={primary}
              disabled={busy || loginRunning}
              type="button"
              onClick={onLoginStart}
            >
              Войти в Gemini Web
            </button>
            {loginRunning && (
              <button
                className={button}
                disabled={busy}
                type="button"
                onClick={onLoginCancel}
              >
                Остановить вход
              </button>
            )}
            <button
              className={button}
              disabled={busy || !status.cdpAlive}
              type="button"
              onClick={onStopDaemon}
            >
              Остановить CDP-демон
            </button>
          </div>

          <p className="mt-3 text-xs text-muted-foreground">
            Прокси, транспорт и таймаут задаются в Settings → Installed plugins → Custom
            Providers. Инструмент агента: <code>gemini_web_image_generate</code>.
          </p>
        </>
      )}

      {!status && (
        <p className="text-xs text-muted-foreground">Загрузка статуса Gemini Web…</p>
      )}

      {(busy || message) && (
        <p role="status" className="mt-3 text-xs">
          {busy ? "Ожидание ответа…" : message}
        </p>
      )}
    </div>
  );
}
