// TypeScript | src/app/providers-tab.tsx | Providers tab with CRUD list, connection test, and color icon picker

import { useState } from "react";
import { toast } from "sonner";
import { IconPicker } from "./components/icon-picker.tsx";
import { ProviderCard } from "./components/provider-card.tsx";
import { ProviderForm, type ProviderFormSubmitData } from "./components/provider-form.tsx";
import type {
  ApiMode,
  ClientProfile,
  ColorPreset,
  ColorPresetId,
  ProviderIconName,
  ProviderView,
  ProxyView,
  TestProviderResult,
} from "./types.ts";

export interface ProvidersTabProps {
  pluginId: string;
  providers: readonly ProviderView[];
  proxies: readonly ProxyView[];
  palette: readonly ColorPreset[];
  icons: readonly ProviderIconName[];
  onCreateProvider: (data: ProviderFormSubmitData) => Promise<void>;
  onUpdateProvider: (id: string, data: ProviderFormSubmitData) => Promise<void>;
  onToggleProvider: (id: string, enabled: boolean) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onTestProvider: (input: {
    id?: string;
    baseUrl?: string;
    apiMode?: ApiMode;
    clientProfile?: ClientProfile;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId?: string | null;
    defaultModel?: string | null;
    discoverModels?: boolean;
    requestTimeoutSec?: number;
    persistResult?: boolean;
  }) => Promise<TestProviderResult>;
  onSetAppearance: (
    id: string,
    iconName: ProviderIconName,
    iconColorId: ColorPresetId,
  ) => Promise<void>;
}

export function ProvidersTab({
  pluginId,
  providers,
  proxies,
  palette,
  icons,
  onCreateProvider,
  onUpdateProvider,
  onToggleProvider,
  onDeleteProvider,
  onTestProvider,
  onSetAppearance,
}: ProvidersTabProps) {
  const [formState, setFormState] = useState<
    { mode: "create" } | { mode: "edit"; provider: ProviderView } | null
  >(null);
  const [appearanceProvider, setAppearanceProvider] = useState<ProviderView | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSaveForm = async (data: ProviderFormSubmitData) => {
    setSaving(true);
    try {
      if (formState?.mode === "edit") {
        await onUpdateProvider(formState.provider.id, data);
        toast.success(`Провайдер «${data.displayName}» обновлён.`);
      } else {
        await onCreateProvider(data);
        toast.success(`Провайдер «${data.displayName}» добавлен.`);
      }
      setFormState(null);
    } finally {
      setSaving(false);
    }
  };

  const handleTestCard = async (provider: ProviderView) => {
    setTestingId(provider.id);
    try {
      const result = await onTestProvider({ id: provider.id, persistResult: true });
      if (result.ok) {
        toast.success(
          `${provider.displayName}: подключено (${result.latencyMs} мс, моделей: ${result.modelCount})`,
        );
      } else {
        toast.error(`${provider.displayName}: ${result.error ?? "ошибка подключения"}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  };

  const handleToggle = async (provider: ProviderView, enabled: boolean) => {
    setBusyId(provider.id);
    try {
      await onToggleProvider(provider.id, enabled);
      toast.success(
        enabled
          ? `Провайдер «${provider.displayName}» включён.`
          : `Провайдер «${provider.displayName}» выключен.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (provider: ProviderView) => {
    setBusyId(provider.id);
    try {
      await onDeleteProvider(provider.id);
      toast.success(`Провайдер «${provider.displayName}» удалён.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAppearance = async (
    iconName: ProviderIconName,
    iconColorId: ColorPresetId,
  ) => {
    if (!appearanceProvider) return;
    setSaving(true);
    try {
      await onSetAppearance(appearanceProvider.id, iconName, iconColorId);
      toast.success(`Иконка «${appearanceProvider.displayName}» обновлена.`);
      setAppearanceProvider(null);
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
            Кастомные провайдеры ({providers.length})
          </h2>
          <p className="text-xs text-muted-foreground">
            Каждый включённый провайдер появляется в сессиях BB отдельно со своим списком моделей и
            цветной иконкой.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setFormState({ mode: "create" })}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
        >
          + Добавить провайдера
        </button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center">
          <p className="text-sm font-medium text-foreground">Провайдеры пока не добавлены</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Добавьте OpenAI-совместимый эндпоинт, проверьте подключение и выберите цветную иконку.
          </p>
          <button
            type="button"
            onClick={() => setFormState({ mode: "create" })}
            className="mt-4 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Добавить первого провайдера
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              pluginId={pluginId}
              provider={provider}
              testing={testingId === provider.id}
              busy={busyId === provider.id}
              onTest={(p) => void handleTestCard(p)}
              onEditAppearance={(p) => setAppearanceProvider(p)}
              onEdit={(p) => setFormState({ mode: "edit", provider: p })}
              onToggle={(p, nextEnabled) => void handleToggle(p, nextEnabled)}
              onDelete={(p) => void handleDelete(p)}
            />
          ))}
        </div>
      )}

      {formState && (
        <ProviderForm
          mode={formState.mode}
          initial={formState.mode === "edit" ? formState.provider : undefined}
          proxies={proxies}
          saving={saving}
          onSubmit={handleSaveForm}
          onTestDraft={(draft) =>
            onTestProvider({
              ...draft,
              persistResult: false,
            })
          }
          onClose={() => setFormState(null)}
        />
      )}

      {appearanceProvider && (
        <IconPicker
          pluginId={pluginId}
          provider={appearanceProvider}
          icons={icons}
          palette={palette}
          saving={saving}
          onSave={handleSaveAppearance}
          onClose={() => setAppearanceProvider(null)}
        />
      )}
    </div>
  );
}
