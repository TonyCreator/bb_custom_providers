// TypeScript | src/app/antigravity-tab.tsx | Antigravity ACP setup, status diagnostics, adapter installer, and doctor handshake UI

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import type {
  AntigravityConnectActionResult,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
} from "./types.ts";

export interface AntigravityTabProps {
  pluginId: string;
  status: AntigravityConnectStatusView | null;
  doctorReport: AntigravityConnectDoctorResult | null;
  busy: boolean;
  message: string | null;
  onRefresh: () => Promise<void>;
  onEnable: () => Promise<AntigravityConnectActionResult>;
  onInstall: (force?: boolean) => Promise<AntigravityConnectActionResult>;
  onDisable: () => Promise<AntigravityConnectActionResult>;
  onDoctor: () => Promise<void>;
}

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

export function AntigravityTab({
  pluginId,
  status,
  doctorReport,
  busy,
  message,
  onRefresh,
  onEnable,
  onInstall,
  onDisable,
  onDoctor,
}: AntigravityTabProps) {
  if (!status) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
        Проверка статуса Antigravity ACP...
      </div>
    );
  }

  const providerLabel = status.pickerRegistered
    ? `${status.providerId} — зарегистрирован в provider-acp`
    : status.enabled
      ? `${status.providerId} — записан в config.json`
      : status.nativeProviderPresent
        ? `${status.providerId} — активен встроенный провайдер BB`
        : `${status.providerId} — не подключён`;

  const providerTone =
    status.pickerRegistered || status.enabled || status.nativeProviderPresent ? "good" : "warn";

  const agyLabel = status.agy
    ? `${status.agy.version ? `${status.agy.version} · ` : ""}${status.agy.path}` +
      (status.agy.authState === "ok"
        ? ` (подписка активна, моделей: ${status.agy.modelCount ?? 0})`
        : status.agy.authState === "failed"
          ? " — требуется вход (запустите agy)"
          : " — статус входа не проверялся")
    : "не найден (установите Google Antigravity CLI)";

  const agyTone = status.agyMissing
    ? "bad"
    : status.agy?.authState === "ok"
      ? "good"
      : status.agy?.authState === "failed"
        ? "bad"
        : "normal";

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-background text-foreground">
              <BbIcon name={`${pluginId}/antigravity`} className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Подключение Antigravity (ACP)
              </h2>
              <p className="text-xs text-muted-foreground">
                Поиск `agy` и `agy-acp`, нормализация моделей с `Reasoning Effort`, автопродолжение и квоты.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void onRefresh()}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            Обновить статус
          </button>
        </div>

        <div className="rounded-lg border border-border bg-background px-3 py-1">
          <StatusRow label="Провайдер BB" value={providerLabel} tone={providerTone} />
          <StatusRow label="Транспорт ACP" value={status.transport} />
          <StatusRow label="CLI (agy)" value={agyLabel} tone={agyTone} />
          <StatusRow
            label="ACP-адаптер"
            value={status.adapterPath ?? "не найден (скачается автоматически при установке)"}
            tone={status.adapterMissing ? "warn" : "good"}
          />
          <StatusRow label="Конфиг BB" value={status.configPath} />
        </div>

        {status.drift && (
          <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            Обнаружено расхождение конфига: {status.drift}. Нажмите «Подключить / Обновить» для синхронизации.
          </div>
        )}

        {status.agyMissing && (
          <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            CLI `agy` не найден на этой машине. Установите Antigravity CLI, выполните вход через `agy`, затем нажмите «Подключить».
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || status.agyMissing}
            onClick={() => void onEnable()}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {status.enabled ? "Обновить регистрацию ACP" : "Подключить Antigravity"}
          </button>

          <button
            type="button"
            disabled={busy || status.agyMissing}
            onClick={() => void onInstall(status.adapterMissing ? false : true)}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {status.adapterMissing ? "Скачать agy-acp и подключить" : "Переустановить agy-acp"}
          </button>

          <button
            type="button"
            disabled={busy || status.agyMissing || status.adapterMissing}
            onClick={() => void onDoctor()}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            Проверить handshake (Doctor)
          </button>

          {status.enabled && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDisable()}
              className="rounded-md border border-destructive/40 bg-background px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
            >
              Отключить регистрацию
            </button>
          )}
        </div>

        {message && (
          <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
            {message}
          </div>
        )}
      </div>

      {doctorReport && (
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Результат проверки ACP (Doctor)
          </h3>
          {doctorReport.handshake ? (
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                doctorReport.handshake.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-destructive/30 bg-destructive/10 text-destructive"
              }`}
            >
              {doctorReport.handshake.ok
                ? `ACP initialize успешен: ${doctorReport.handshake.agentName ?? "antigravity"} ${
                    doctorReport.handshake.version ?? ""
                  }`
                : `Ошибка ACP initialize: ${doctorReport.handshake.error ?? "неизвестная ошибка"}`}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              ACP handshake пропущен: адаптер не найден.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
