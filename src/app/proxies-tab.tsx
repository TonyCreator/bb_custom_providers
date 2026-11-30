// TypeScript | src/app/proxies-tab.tsx | Proxies tab with CRUD list, proxy diagnostics, and unbind confirmation dialog

import { useState } from "react";
import { toast } from "sonner";
import { DeleteProxyDialog } from "./components/delete-proxy-dialog.tsx";
import { ProxyCard } from "./components/proxy-card.tsx";
import { ProxyForm, type ProxyFormSubmitData } from "./components/proxy-form.tsx";
import type { ProxyView, TestProxyResult } from "./types.ts";

export interface ProxiesTabProps {
  proxies: readonly ProxyView[];
  onCreateProxy: (data: ProxyFormSubmitData) => Promise<void>;
  onUpdateProxy: (
    id: string,
    data: ProxyFormSubmitData,
  ) => Promise<{ affectedProviderIds: string[] }>;
  onToggleProxy: (id: string, enabled: boolean) => Promise<void>;
  onDeleteProxy: (id: string, confirmUnbind: boolean) => Promise<{ unboundProviderIds: string[] }>;
  onTestProxy: (input: {
    id?: string;
    url?: string;
    username?: string;
    password?: string;
    clearAuth?: boolean;
    probeUrl?: string;
  }) => Promise<TestProxyResult>;
}

export function ProxiesTab({
  proxies,
  onCreateProxy,
  onUpdateProxy,
  onToggleProxy,
  onDeleteProxy,
  onTestProxy,
}: ProxiesTabProps) {
  const [formState, setFormState] = useState<
    { mode: "create" } | { mode: "edit"; proxy: ProxyView } | null
  >(null);
  const [confirmDelete, setConfirmDelete] = useState<ProxyView | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSaveForm = async (data: ProxyFormSubmitData) => {
    setSaving(true);
    try {
      if (formState?.mode === "edit") {
        const res = await onUpdateProxy(formState.proxy.id, data);
        toast.success(
          res.affectedProviderIds.length > 0
            ? `Прокси «${data.name}» обновлён (применено к ${res.affectedProviderIds.length} провайдерам).`
            : `Прокси «${data.name}» обновлён.`,
        );
      } else {
        await onCreateProxy(data);
        toast.success(`Прокси «${data.name}» добавлен.`);
      }
      setFormState(null);
    } finally {
      setSaving(false);
    }
  };

  const handleTestCard = async (proxy: ProxyView) => {
    setTestingId(proxy.id);
    try {
      const result = await onTestProxy({ id: proxy.id });
      if (result.ok) {
        toast.success(`${proxy.name}: ${result.details ?? "доступен"} (${result.latencyMs} мс)`);
      } else {
        toast.error(`${proxy.name}: ${result.error ?? "ошибка проверки"}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  };

  const handleToggle = async (proxy: ProxyView, enabled: boolean) => {
    setBusyId(proxy.id);
    try {
      await onToggleProxy(proxy.id, enabled);
      toast.success(
        enabled ? `Прокси «${proxy.name}» включён.` : `Прокси «${proxy.name}» выключен.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestDelete = async (proxy: ProxyView) => {
    if (proxy.linkedProviders.length > 0) {
      setConfirmDelete(proxy);
      return;
    }

    setBusyId(proxy.id);
    try {
      await onDeleteProxy(proxy.id, false);
      toast.success(`Прокси «${proxy.name}» удалён.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setSaving(true);
    try {
      const res = await onDeleteProxy(confirmDelete.id, true);
      toast.success(
        `Прокси «${confirmDelete.name}» удалён (отвязано провайдеров: ${res.unboundProviderIds.length}).`,
      );
      setConfirmDelete(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            Пул прокси-серверов ({proxies.length})
          </h2>
          <p className="text-xs text-muted-foreground">
            Один прокси-профиль можно назначить сразу нескольким провайдерам (HTTP, HTTPS, SOCKS5,
            SOCKS5h).
          </p>
        </div>

        <button
          type="button"
          onClick={() => setFormState({ mode: "create" })}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
        >
          + Добавить прокси
        </button>
      </div>

      {proxies.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center">
          <p className="text-sm font-medium text-foreground">Прокси-профили пока не добавлены</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Создайте именованный HTTP/HTTPS/SOCKS5 прокси и выберите его в настройках нужных
            провайдеров.
          </p>
          <button
            type="button"
            onClick={() => setFormState({ mode: "create" })}
            className="mt-4 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Добавить прокси
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {proxies.map((proxy) => (
            <ProxyCard
              key={proxy.id}
              proxy={proxy}
              testing={testingId === proxy.id}
              busy={busyId === proxy.id}
              onTest={(p) => void handleTestCard(p)}
              onEdit={(p) => setFormState({ mode: "edit", proxy: p })}
              onToggle={(p, nextEnabled) => void handleToggle(p, nextEnabled)}
              onDelete={(p) => void handleRequestDelete(p)}
            />
          ))}
        </div>
      )}

      {formState && (
        <ProxyForm
          mode={formState.mode}
          initial={formState.mode === "edit" ? formState.proxy : undefined}
          saving={saving}
          onSubmit={handleSaveForm}
          onTestDraft={onTestProxy}
          onClose={() => setFormState(null)}
        />
      )}

      {confirmDelete && (
        <DeleteProxyDialog
          proxy={confirmDelete}
          deleting={saving}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
