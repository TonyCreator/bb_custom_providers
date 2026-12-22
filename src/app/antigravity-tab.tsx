// TypeScript | src/app/antigravity-tab.tsx | Official agy sign-in and ACP registration

import { useState } from "react";
import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { iconRef } from "./components/brand-icons.tsx";
import type {
  AntigravityLoginStartView,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
} from "./types.ts";

export interface AntigravityTabProps {
  pluginId: string;
  status: AntigravityConnectStatusView | null;
  doctorReport: AntigravityConnectDoctorResult | null;
  busy: boolean;
  message: string | null;
  login: AntigravityLoginStartView | null;
  onRefresh: () => void;
  onEnable: () => void;
  onDisable: () => void;
  onDoctor: () => void;
  onLoginStart: () => void;
  onLoginComplete: (code: string) => void;
  onLoginCancel: () => void;
}

const button = "rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50";
const primary = "rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50";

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

function LoginPanel({ authUrl, busy, onLoginComplete, onLoginCancel }: {
  authUrl: string;
} & Pick<AntigravityTabProps, "busy" | "onLoginComplete" | "onLoginCancel">) {
  const [code, setCode] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(authUrl);
      setCopyMessage("Ссылка скопирована.");
    } catch {
      setCopyMessage("Скопируйте ссылку вручную.");
    }
  };

  return (
    <form className="mt-4 space-y-3 rounded-lg border border-border p-3 text-xs" onSubmit={(event) => {
      event.preventDefault();
      if (busy || !code.trim()) return;
      onLoginComplete(code.trim());
      setCode("");
    }}>
      <p>Откройте ссылку Google, войдите в аккаунт и вставьте код авторизации.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Ссылка для входа" readOnly value={authUrl} onFocus={(event) => event.target.select()}
          className="min-w-0 flex-1 rounded-md border border-border bg-background p-2 font-mono" />
        <a className={button} href={authUrl} target="_blank" rel="noopener noreferrer">Открыть</a>
        <button className={button} type="button" onClick={copy}>Копировать</button>
      </div>
      {copyMessage && <p role="status">{copyMessage}</p>}
      <label className="block">Код авторизации
        <input className="mt-1 block w-full rounded-md border border-border bg-background p-2"
          type="password" autoComplete="off" maxLength={4000} value={code} disabled={busy}
          onChange={(event) => setCode(event.target.value)} />
      </label>
      <div className="flex gap-2">
        <button className={primary} disabled={busy || !code.trim()} type="submit">Завершить вход</button>
        <button className={button} disabled={busy} type="button" onClick={onLoginCancel}>Отмена</button>
      </div>
    </form>
  );
}

export function AntigravityTab({
  pluginId, status, doctorReport, busy, message, login, onRefresh, onEnable, onDisable,
  onDoctor, onLoginStart, onLoginComplete, onLoginCancel,
}: AntigravityTabProps) {
  const agy = status?.agy;
  const registration = status?.enabled ? "подключён" : status?.pickerRegistered
    ? "обновите регистрацию" : "не подключён";
  const account = agy?.authState === "ok" ? agy.email ?? "вход выполнен" : "требуется вход";
  const handshake = doctorReport?.handshake;
  const unavailable = busy || !agy || !!login;

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <BbIcon name={iconRef(pluginId, "brand-antigravity")} className="h-5 w-5" aria-hidden="true" />
        <div className="flex-1">
          <h2 className="text-sm font-semibold">Antigravity ACP</h2>
          <p className="text-xs text-muted-foreground">Один аккаунт Google через официальный CLI agy.</p>
        </div>
        <button className={button} disabled={busy} type="button" onClick={onRefresh}>Проверить статус</button>
      </div>
      {status && <>
        <div className="rounded-lg border border-border bg-background px-3 py-1">
          <StatusRow label="Провайдер BB" value={`${status.providerId} — ${registration}`}
            tone={status.enabled ? "good" : "warn"} />
          <StatusRow label="CLI agy" value={agy ? [agy.version, agy.path].filter(Boolean).join(" · ") : "не найден"}
            tone={agy ? "normal" : "bad"} />
          <StatusRow label="Аккаунт" value={account} tone={agy?.authState === "ok" ? "good" : "warn"} />
          <StatusRow label="Модели" value={String(agy?.modelCount ?? "—")} />
          <StatusRow label="Сеть" value="Прямое подключение без прокси" />
          <StatusRow label="Конфиг BB" value={status.configPath} />
        </div>
        {status.drift && <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">{status.drift}</p>}
        {(status.agyMissing || agy?.error) && <p className="mt-3 break-words text-xs text-destructive">
          {agy?.error ?? "Установите Google Antigravity CLI и проверьте статус."}
        </p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={button} disabled={unavailable} type="button" onClick={onLoginStart}>Войти через agy</button>
          <button className={primary} disabled={unavailable} type="button" onClick={onEnable}>
            {status.pickerRegistered ? "Обновить регистрацию" : "Подключить"}
          </button>
          <button className={button} disabled={unavailable} type="button" onClick={onDoctor}>Проверить handshake (Doctor)</button>
          <button className={`${button} text-destructive`} disabled={busy || !!login || !status.pickerRegistered}
            type="button" onClick={onDisable}>Отключить регистрацию</button>
        </div>
      </>}
      {login && <LoginPanel key={login.sessionId} authUrl={login.authUrl} busy={busy}
        onLoginComplete={onLoginComplete} onLoginCancel={onLoginCancel} />}
      {(busy || message) && <p role="status" className="mt-3 text-xs">{busy ? "Ожидание ответа agy…" : message}</p>}
      {doctorReport && <div className="mt-3">
        <StatusRow label="Doctor · ACP initialize" tone={handshake?.ok ? "good" : "bad"}
          value={handshake?.ok ? `OK · ${handshake.agentName ?? "Antigravity"} ${handshake.version ?? ""}`
            : handshake?.error ?? "agy не найден"} />
      </div>}
    </div>
  );
}
