// TypeScript | src/app/main-panel.tsx | Root Custom Providers page with Providers and Proxies tabs synced over RPC and realtime

import {
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderFormSubmitData } from "./components/provider-form.tsx";
import type { ProxyFormSubmitData } from "./components/proxy-form.tsx";
import { ProvidersTab } from "./providers-tab.tsx";
import { ProxiesTab } from "./proxies-tab.tsx";
import { stripUndefinedJson } from "./rpc-utils.ts";
import type {
  ApiMode,
  ClientProfile,
  ColorPresetId,
  CustomProvidersRpcContract,
  PluginStateResponse,
  ProviderIconName,
} from "./types.ts";

export interface MainPanelProps {
  subPath?: string;
  embedded?: boolean;
}

type ActiveTab = "providers" | "proxies";

function parseTabFromSubPath(subPath: string | undefined): ActiveTab {
  const clean = (subPath ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();
  return clean === "proxies" ? "proxies" : "providers";
}

export function MainPanel({ subPath, embedded = false }: MainPanelProps) {
  const rpc = useRpc<CustomProvidersRpcContract>();
  const navigate = useBbNavigate();
  const connectionState = useRealtimeConnectionState();

  const [localTab, setLocalTab] = useState<ActiveTab>(() => parseTabFromSubPath(subPath));
  const activeTab: ActiveTab = embedded ? localTab : parseTabFromSubPath(subPath);

  const [state, setState] = useState<PluginStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const prevConnectionRef = useRef(connectionState);

  const loadState = useCallback(async () => {
    try {
      const next = await rpc.call("get_state", null);
      setState(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useRealtime("state-changed", () => {
    void loadState();
  });

  useEffect(() => {
    if (prevConnectionRef.current !== "connected" && connectionState === "connected") {
      void loadState();
    }
    prevConnectionRef.current = connectionState;
  }, [connectionState, loadState]);

  const handleSelectTab = (tab: ActiveTab) => {
    if (embedded) {
      setLocalTab(tab);
      return;
    }
    navigate.toPluginPanel("providers", {
      subPath: tab === "proxies" ? "proxies" : "",
    });
  };

  const handleCreateProvider = async (data: ProviderFormSubmitData) => {
    await rpc.call(
      "create_provider",
      stripUndefinedJson({
        id: data.id,
        displayName: data.displayName,
        baseUrl: data.baseUrl,
        apiMode: data.apiMode,
        clientProfile: data.clientProfile,
        apiKey: data.apiKey,
        proxyId: data.proxyId,
        defaultModel: data.defaultModel,
        modelProviderRouting: data.modelProviderRouting,
        contextWindow: data.contextWindow,
        discoverModels: data.discoverModels,
        requestTimeoutSec: data.requestTimeoutSec,
        enabled: data.enabled,
      }),
    );
    await loadState();
  };

  const handleUpdateProvider = async (id: string, data: ProviderFormSubmitData) => {
    await rpc.call(
      "update_provider",
      stripUndefinedJson({
        id,
        displayName: data.displayName,
        baseUrl: data.baseUrl,
        apiMode: data.apiMode,
        clientProfile: data.clientProfile,
        apiKey: data.apiKey,
        clearApiKey: data.clearApiKey,
        proxyId: data.proxyId,
        defaultModel: data.defaultModel,
        modelProviderRouting: data.modelProviderRouting,
        contextWindow: data.contextWindow,
        discoverModels: data.discoverModels,
        requestTimeoutSec: data.requestTimeoutSec,
        enabled: data.enabled,
      }),
    );
    await loadState();
  };

  const handleToggleProvider = async (id: string, enabled: boolean) => {
    await rpc.call("toggle_provider", stripUndefinedJson({ id, enabled }));
    await loadState();
  };

  const handleDeleteProvider = async (id: string) => {
    await rpc.call("delete_provider", stripUndefinedJson({ id }));
    await loadState();
  };

  const handleTestProvider = async (input: {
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
  }) => {
    const result = await rpc.call("test_provider", stripUndefinedJson(input));
    if (input.id && input.persistResult !== false) {
      await loadState();
    }
    return result;
  };

  const handleSetAppearance = async (
    id: string,
    iconName: ProviderIconName,
    iconColorId: ColorPresetId,
  ) => {
    await rpc.call(
      "set_provider_appearance",
      stripUndefinedJson({ id, iconName, iconColorId }),
    );
    await loadState();
  };

  const handleCreateProxy = async (data: ProxyFormSubmitData) => {
    await rpc.call(
      "create_proxy",
      stripUndefinedJson({
        name: data.name,
        url: data.url,
        username: data.username,
        password: data.password,
        enabled: data.enabled,
      }),
    );
    await loadState();
  };

  const handleUpdateProxy = async (id: string, data: ProxyFormSubmitData) => {
    const res = await rpc.call(
      "update_proxy",
      stripUndefinedJson({
        id,
        name: data.name,
        url: data.url,
        username: data.username,
        password: data.password,
        clearAuth: data.clearAuth,
        enabled: data.enabled,
      }),
    );
    await loadState();
    return { affectedProviderIds: res.affectedProviderIds };
  };

  const handleToggleProxy = async (id: string, enabled: boolean) => {
    await rpc.call("update_proxy", stripUndefinedJson({ id, enabled }));
    await loadState();
  };

  const handleDeleteProxy = async (id: string, confirmUnbind: boolean) => {
    const res = await rpc.call("delete_proxy", stripUndefinedJson({ id, confirmUnbind }));
    await loadState();
    return { unboundProviderIds: res.unboundProviderIds };
  };

  const handleTestProxy = async (input: {
    id?: string;
    url?: string;
    username?: string;
    password?: string;
    clearAuth?: boolean;
    probeUrl?: string;
  }) => {
    const res = await rpc.call("test_proxy", stripUndefinedJson(input));
    if (input.id) {
      await loadState();
    }
    return res;
  };

  return (
    <div className={embedded ? "space-y-4" : "mx-auto max-w-4xl space-y-5 p-6"}>
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-foreground">Custom Providers</h1>
            <p className="text-xs text-muted-foreground">
              Кастомные OpenAI-совместимые LLM-провайдеры и пул переиспользуемых прокси-серверов.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadState()}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Обновить
          </button>
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => handleSelectTab("providers")}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            activeTab === "providers"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Провайдеры {state ? `(${state.providers.length})` : ""}
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab("proxies")}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            activeTab === "proxies"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Прокси {state ? `(${state.proxies.length})` : ""}
        </button>
      </div>

      {loading && !state ? (
        <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
          Загрузка конфигурации Custom Providers...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive">
          <div>Не удалось загрузить состояние плагина: {loadError}</div>
          <button
            type="button"
            onClick={() => void loadState()}
            className="mt-2 rounded-md border border-destructive/40 bg-background px-2.5 py-1 text-xs text-destructive hover:bg-destructive/10"
          >
            Повторить
          </button>
        </div>
      ) : state ? (
        activeTab === "providers" ? (
          <ProvidersTab
            pluginId={state.pluginId}
            providers={state.providers}
            proxies={state.proxies}
            palette={state.palette}
            icons={state.icons}
            onCreateProvider={handleCreateProvider}
            onUpdateProvider={handleUpdateProvider}
            onToggleProvider={handleToggleProvider}
            onDeleteProvider={handleDeleteProvider}
            onTestProvider={handleTestProvider}
            onSetAppearance={handleSetAppearance}
          />
        ) : (
          <ProxiesTab
            proxies={state.proxies}
            onCreateProxy={handleCreateProxy}
            onUpdateProxy={handleUpdateProxy}
            onToggleProxy={handleToggleProxy}
            onDeleteProxy={handleDeleteProxy}
            onTestProxy={handleTestProxy}
          />
        )
      ) : null}
    </div>
  );
}
