// TypeScript | src/app/providers-tab.tsx | Providers tab with CRUD list, connection test, and color icon picker

import { useState } from "react";
import { toast } from "sonner";
import { detectBrandLogo } from "../shared/palette.ts";
import { IconPicker } from "./components/icon-picker.tsx";
import { ProviderCard } from "./components/provider-card.tsx";
import { ProviderForm, type ProviderFormSubmitData } from "./components/provider-form.tsx";
import type {
  ApiMode,
  ClientProfile,
  ColorPreset,
  ColorPresetId,
  FetchOpenRouterCatalogResult,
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
  activeVoiceProviderId?: string | null;
  onCreateProvider: (data: ProviderFormSubmitData) => Promise<void>;
  onUpdateProvider: (id: string, data: ProviderFormSubmitData) => Promise<void>;
  onToggleProvider: (id: string, enabled: boolean) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onSelectForVoice?: (provider: ProviderView) => Promise<void>;
  onTestProvider: (input: {
    id?: string;
    baseUrl?: string;
    fallbackBaseUrl?: string | null;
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
  onFetchOpenRouterCatalog: (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId?: string | null;
    requestTimeoutSec?: number;
    model?: string | null;
  }) => Promise<FetchOpenRouterCatalogResult>;
  onSetAppearance: (
    id: string,
    iconName: ProviderIconName,
    iconColorId: ColorPresetId,
  ) => Promise<void>;
  onApplyBrandLogos?: () => Promise<string[]>;
}

export function ProvidersTab({
  pluginId,
  providers,
  proxies,
  palette,
  icons,
  activeVoiceProviderId = null,
  onCreateProvider,
  onUpdateProvider,
  onToggleProvider,
  onDeleteProvider,
  onSelectForVoice,
  onTestProvider,
  onFetchOpenRouterCatalog,
  onSetAppearance,
  onApplyBrandLogos,
}: ProvidersTabProps) {
  const [formState, setFormState] = useState<
    { mode: "create" } | { mode: "edit"; provider: ProviderView } | null
  >(null);
  const [appearanceProvider, setAppearanceProvider] = useState<ProviderView | null>(null);
  const [saving, setSaving] = useState(false);
  const [applyingLogos, setApplyingLogos] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const hasMissingBrandLogos = providers.some((provider) => {
    const brand = detectBrandLogo(provider);
    return brand !== null && provider.iconName !== brand.id;
  });

  const handleApplyBrandLogos = async () => {
    if (!onApplyBrandLogos) return;
    setApplyingLogos(true);
    try {
      const updatedIds = await onApplyBrandLogos();
      if (updatedIds.length > 0) {
        toast.success(`Назначены логотипы для провайдеров: ${updatedIds.length}.`);
      } else {
        toast.success("Все распознанные провайдеры уже используют свои логотипы.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingLogos(false);
    }
  };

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
        if (result.usedFallback) {
          toast.warning(
            `${provider.displayName}: основной недоступен, подключено через fallback (${result.latencyMs} мс, моделей: ${result.modelCount})`,
          );
        } else if (result.fallbackCheck && !result.fallbackCheck.ok) {
          toast.warning(
            `${provider.displayName}: основной OK (${result.latencyMs} мс), но fallback недоступен (${result.fallbackCheck.error ?? "ошибка"})`,
          );
        } else {
          toast.success(
            `${provider.displayName}: подключено (${result.latencyMs} мс, моделей: ${result.modelCount})`,
          );
        }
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

        <div className="flex flex-wrap items-center gap-2">
          {onApplyBrandLogos && hasMissingBrandLogos && (
            <button
              type="button"
              disabled={applyingLogos}
              onClick={() => void handleApplyBrandLogos()}
              className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              {applyingLogos ? "Применение..." : "Авто-логотипы"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setFormState({ mode: "create" })}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            + Добавить провайдера
          </button>
        </div>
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
              isActiveVoice={activeVoiceProviderId === provider.id}
              testing={testingId === provider.id}
              busy={busyId === provider.id}
              onTest={(p) => void handleTestCard(p)}
              onSelectForVoice={
                onSelectForVoice
                  ? (p) => {
                      setBusyId(p.id);
                      void onSelectForVoice(p)
                        .then(() => {
                          toast.success(`Голосовой ввод BB переключён на «${p.displayName}».`);
                        })
                        .catch((err) => {
                          toast.error(err instanceof Error ? err.message : String(err));
                        })
                        .finally(() => setBusyId(null));
                    }
                  : undefined
              }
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
          pluginId={pluginId}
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
          onFetchOpenRouterCatalog={(draft) => onFetchOpenRouterCatalog(draft)}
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
