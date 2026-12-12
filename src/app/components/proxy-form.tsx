// TypeScript | src/app/components/proxy-form.tsx | Modal form for creating or editing a reusable proxy profile

import { useState, type FormEvent } from "react";
import { FieldInput } from "./field.tsx";
import type { ProxyView, TestProxyResult } from "../types.ts";

export interface ProxyFormSubmitData {
  name: string;
  url: string;
  username?: string;
  password?: string;
  clearAuth?: boolean;
  enabled: boolean;
}

export interface ProxyFormProps {
  mode: "create" | "edit";
  initial?: ProxyView;
  saving: boolean;
  onSubmit: (data: ProxyFormSubmitData) => Promise<void>;
  onTestDraft: (draft: {
    id?: string;
    url: string;
    username?: string;
    password?: string;
    clearAuth?: boolean;
    probeUrl?: string;
  }) => Promise<TestProxyResult>;
  onClose: () => void;
}

export function ProxyForm({
  mode,
  initial,
  saving,
  onSubmit,
  onTestDraft,
  onClose,
}: ProxyFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState("");
  const [clearAuth, setClearAuth] = useState(false);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [probeUrl, setProbeUrl] = useState("");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestProxyResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const handleTest = async () => {
    setFormError(null);
    if (!url.trim()) {
      setFormError("Укажите URL прокси перед проверкой.");
      return;
    }
    setTesting(true);
    try {
      const res = await onTestDraft({
        id: mode === "edit" ? initial?.id : undefined,
        url: url.trim(),
        username: clearAuth ? undefined : username || undefined,
        password: clearAuth ? undefined : password || undefined,
        clearAuth,
        probeUrl: probeUrl.trim() || undefined,
      });
      setTestResult(res);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    if (!name.trim()) {
      setFormError("Укажите имя прокси-профиля.");
      return;
    }
    if (!url.trim()) {
      setFormError("Укажите URL прокси.");
      return;
    }

    try {
      await onSubmit({
        name: name.trim(),
        url: url.trim(),
        username: clearAuth ? undefined : username !== (initial?.username ?? "") ? username : mode === "create" ? username || undefined : undefined,
        password: clearAuth ? undefined : password || undefined,
        clearAuth: mode === "edit" ? clearAuth : undefined,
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
      aria-label={mode === "create" ? "Новый прокси" : "Редактировать прокси"}
    >
      <form
        onSubmit={handleSubmit}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-lg"
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">
            {mode === "create" ? "Добавить прокси" : `Редактировать: ${initial?.name}`}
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
          <FieldInput
            label="Название профиля *"
            value={name}
            onChange={setName}
            placeholder="Например, EU WireGuard или Office HTTP"
            maxLength={80}
            required
          />

          <FieldInput
            label="URL прокси (http / https / socks5 / socks5h) *"
            value={url}
            onChange={setUrl}
            placeholder="socks5h://127.0.0.1:1080"
            required
            mono
            hint="Если в URL вставлены логин и пароль, они автоматически переносятся в защищённый файл секретов (0600)."
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldInput
              label="Логин (опционально)"
              value={username}
              disabled={clearAuth}
              onChange={setUsername}
              placeholder="user"
              autoComplete="off"
              className="min-w-0"
            />

            <FieldInput
              label="Пароль (опционально)"
              type="password"
              value={password}
              disabled={clearAuth}
              onChange={setPassword}
              placeholder={
                mode === "edit" && initial?.passwordSet
                  ? "Пароль задан — оставьте пустым"
                  : "••••••"
              }
              autoComplete="off"
              className="min-w-0"
            />
          </div>

          {mode === "edit" && initial?.hasAuth && (
            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={clearAuth}
                onChange={(e) => {
                  setClearAuth(e.target.checked);
                  if (e.target.checked) {
                    setUsername("");
                    setPassword("");
                  }
                }}
              />
              Очистить сохранённые учётные данные прокси
            </label>
          )}

          <FieldInput
            label="URL для проверки (опционально)"
            type="url"
            value={probeUrl}
            onChange={setProbeUrl}
            placeholder="https://example.com:443 (по умолчанию)"
            mono
          />

          <label className="inline-flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Прокси активен (выключенный прокси временно пропускает запросы напрямую)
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
                ? `${testResult.details ?? "Прокси доступен"} (${testResult.latencyMs} мс)`
                : `Ошибка (${testResult.latencyMs} мс): ${testResult.error ?? "неизвестная ошибка"}`}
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
            {testing ? "Проверка..." : "Проверить прокси"}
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
