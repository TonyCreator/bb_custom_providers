// TypeScript | src/app/components/delete-proxy-dialog.tsx | Confirmation dialog when deleting a proxy bound to providers

import type { ProxyView } from "../types.ts";

export interface DeleteProxyDialogProps {
  proxy: ProxyView;
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function DeleteProxyDialog({
  proxy,
  deleting,
  onConfirm,
  onCancel,
}: DeleteProxyDialogProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Подтверждение удаления прокси"
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-foreground shadow-lg">
        <h3 className="text-base font-semibold">Удалить прокси «{proxy.name}»?</h3>
        <p className="mt-2 text-xs text-muted-foreground">
          Этот прокси сейчас назначен следующим провайдерам ({proxy.linkedProviders.length}). Сами
          провайдеры останутся, но будут переведены на прямое подключение (без прокси):
        </p>

        <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-md border border-border bg-muted/40 p-2.5 text-xs">
          {proxy.linkedProviders.map((provider) => (
            <li key={provider.id} className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">{provider.displayName}</span>
              <code className="font-mono text-[11px] text-muted-foreground">{provider.id}</code>
            </li>
          ))}
        </ul>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
          >
            {deleting ? "Удаление..." : "Отвязать и удалить"}
          </button>
        </div>
      </div>
    </div>
  );
}
