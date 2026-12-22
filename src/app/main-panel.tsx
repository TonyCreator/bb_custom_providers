// TypeScript | src/app/main-panel.tsx | Root Custom Providers page with Providers and Proxies tabs synced over RPC and realtime

import {
  experimental_Icon as BbIcon,
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { iconRef } from "./components/brand-icons.tsx";
import type { ProviderFormSubmitData } from "./components/provider-form.tsx";
import type { ProxyFormSubmitData } from "./components/proxy-form.tsx";
import { AntigravityTab } from "./antigravity-tab.tsx";
import { GeminiWebTab } from "./gemini-web-tab.tsx";
import { AutoUpdateSwitch } from "./components/auto-update-switch.tsx";
import { ProvidersTab } from "./providers-tab.tsx";
import { ProxiesTab } from "./proxies-tab.tsx";
import {
  VoiceTab,
  type ConfigureVoiceInput,
  type TestVoiceInput,
} from "./voice-tab.tsx";
import { stripUndefinedJson } from "./rpc-utils.ts";
import type {
  AntigravityConnectActionResult,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
  AntigravityLoginStartView,
  ApiMode,
  AutoUpdateStatusView,
  ClientProfile,
  ColorPresetId,
  CustomProvidersRpcContract,
  GeminiWebLoginStartView,
  GeminiWebStatusView,
  PluginStateResponse,
  ProviderIconName,
  ProviderView,
  VoiceLanguage,
  VoiceStateView,
} from "./types.ts";

export interface MainPanelProps {
  subPath?: string;
  embedded?: boolean;
}

type ActiveTab = "providers" | "proxies" | "voice" | "antigravity" | "gemini-web";

/** The scroll limit never drops below this, so the list stays usable on short panels. */
const MIN_SCROLL_LIMIT_PX = 160;
/** Space kept free under the list so the last card does not touch the panel edge. */
const SCROLL_LIMIT_GAP_PX = 8;

/**
 * Keeps the scrollable list inside the panel viewport.
 *
 * bb renders a plugin panel inside a bounded, `overflow: hidden` column, so a
 * long list is clipped unless it gets a height limit of its own. The limit is
 * measured against that container (or the window when the panel is rendered
 * outside it, as in the settings section) and refreshed on resize.
 */
function usePanelScrollLimit(
  ref: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled) return;
    const element = ref.current;
    if (!element) return;

    const measure = () => {
      const rect = element.getBoundingClientRect();
      const panel = element.closest('[data-testid="plugin-panel-body"]');
      const bottom = panel ? panel.getBoundingClientRect().bottom : window.innerHeight;
      const limit = Math.max(
        MIN_SCROLL_LIMIT_PX,
        Math.floor(bottom - rect.top - SCROLL_LIMIT_GAP_PX),
      );
      element.style.maxHeight = `${limit}px`;
    };

    measure();

    const panel = element.closest('[data-testid="plugin-panel-body"]');
    const observer = panel ? new ResizeObserver(measure) : null;
    observer?.observe(panel as Element);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [enabled, ref]);
}

function parseTabFromSubPath(subPath: string | undefined): ActiveTab {
  const clean = (subPath ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();
  if (clean === "proxies") return "proxies";
  if (clean === "voice") return "voice";
  if (clean === "antigravity") return "antigravity";
  if (clean === "gemini-web" || clean === "geminiweb") return "gemini-web";
  return "providers";
}

export function MainPanel({ subPath, embedded = false }: MainPanelProps) {
  const rpc = useRpc<CustomProvidersRpcContract>();
  const navigate = useBbNavigate();
  const connectionState = useRealtimeConnectionState();

  const [localTab, setLocalTab] = useState<ActiveTab>(() => parseTabFromSubPath(subPath));
  const activeTab: ActiveTab = embedded ? localTab : parseTabFromSubPath(subPath);

  const [state, setState] = useState<PluginStateResponse | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceStateView | null>(null);
  const [antigravityStatus, setAntigravityStatus] =
    useState<AntigravityConnectStatusView | null>(null);
  const [autoUpdate, setAutoUpdate] = useState<AutoUpdateStatusView | null>(null);
  const [autoUpdateBusy, setAutoUpdateBusy] = useState(false);
  const [antigravityDoctor, setAntigravityDoctor] =
    useState<AntigravityConnectDoctorResult | null>(null);
  const [login, setLogin] = useState<AntigravityLoginStartView | null>(null);
  const [antigravityBusy, setAntigravityBusy] = useState(false);
  const [antigravityMessage, setAntigravityMessage] = useState<string | null>(null);
  const [geminiWebStatus, setGeminiWebStatus] =
    useState<GeminiWebStatusView | null>(null);
  const [geminiWebBusy, setGeminiWebBusy] = useState(false);
  const [geminiWebMessage, setGeminiWebMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const prevConnectionRef = useRef(connectionState);
  const contentRef = useRef<HTMLDivElement | null>(null);

  usePanelScrollLimit(contentRef, !embedded);

  const loadState = useCallback(async () => {
    try {
      const [next, nextVoice, nextAutoUpdate] = await Promise.all([
        rpc.call("get_state", null),
        rpc.call("get_voice_state", null).catch(() => null),
        rpc.call("auto_update_status", null).catch(() => null),
      ]);
      setState(next);
      if (nextVoice) setVoiceState(nextVoice);
      if (nextAutoUpdate) setAutoUpdate(nextAutoUpdate);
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

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    setAutoUpdateBusy(true);
    try {
      const next = await rpc.call("set_auto_update", { enabled });
      setAutoUpdate(next);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoUpdateBusy(false);
    }
  };

  const autoUpdateTitle = (() => {
    const base = "Автообновление: проверка обновлений GitHub раз в сутки.";
    if (!autoUpdate?.lastCheckedAt) return `${base} Проверок ещё не было.`;
    const checked = new Date(autoUpdate.lastCheckedAt).toLocaleString("ru-RU");
    const outcome = autoUpdate.lastMessage ? ` ${autoUpdate.lastMessage}` : "";
    return `${base} Последняя проверка: ${checked}.${outcome}`;
  })();

  const handleSelectTab = (tab: ActiveTab) => {
    if (embedded) {
      setLocalTab(tab);
      return;
    }
    navigate.toPluginPanel("providers", {
      subPath: tab === "providers" ? "" : tab,
    });
  };

  const handleCreateProvider = async (data: ProviderFormSubmitData) => {
    await rpc.call(
      "create_provider",
      stripUndefinedJson({
        id: data.id,
        displayName: data.displayName,
        baseUrl: data.baseUrl,
        fallbackBaseUrl: data.fallbackBaseUrl,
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
        tokenBudget: data.tokenBudget,
        voiceModel: data.voiceModel,
        voiceFallbackModels: data.voiceFallbackModels,
        voiceLanguage: data.voiceLanguage,
        voicePrompt: data.voicePrompt,
        titleModel: data.titleModel,
        openRouterRouting: data.openRouterRouting,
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
        fallbackBaseUrl: data.fallbackBaseUrl,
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
        tokenBudget: data.tokenBudget,
        voiceModel: data.voiceModel,
        voiceFallbackModels: data.voiceFallbackModels,
        voiceLanguage: data.voiceLanguage,
        voicePrompt: data.voicePrompt,
        titleModel: data.titleModel,
        openRouterRouting: data.openRouterRouting,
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
  }) => {
    const result = await rpc.call("test_provider", stripUndefinedJson(input));
    if (input.id && input.persistResult !== false) {
      await loadState();
    }
    return result;
  };

  const handleFetchOpenRouterCatalog = async (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    proxyId?: string | null;
    requestTimeoutSec?: number;
    model?: string | null;
  }) => {
    return rpc.call("fetch_openrouter_catalog", stripUndefinedJson(input));
  };

  const runAntigravity = useCallback(async (action: () => Promise<void>) => {
    setAntigravityBusy(true);
    setAntigravityMessage(null);
    setAntigravityDoctor(null);
    try {
      await action();
    } catch (err) {
      setAntigravityMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setAntigravityBusy(false);
    }
  }, []);

  const handleRefreshAntigravity = useCallback(() => runAntigravity(async () => {
    setAntigravityStatus(await rpc.call("antigravity_connect_status", null));
  }), [rpc, runAntigravity]);

  useEffect(() => {
    if (activeTab === "antigravity") void handleRefreshAntigravity();
  }, [activeTab, handleRefreshAntigravity]);

  const runAntigravityAction = (action: () => Promise<AntigravityConnectActionResult>) =>
    runAntigravity(async () => {
      const result = await action();
      setAntigravityMessage(result.message);
      if (result.status) setAntigravityStatus(result.status);
    });

  const handleDoctorAntigravity = () => runAntigravity(async () => {
    const report = await rpc.call("antigravity_connect_doctor", null);
    setAntigravityDoctor(report);
    setAntigravityStatus(report.status);
  });

  const handleLoginStart = () => runAntigravity(async () => {
    setLogin(await rpc.call("antigravity_login_start", null));
  });

  const runGeminiWeb = useCallback(async (action: () => Promise<void>) => {
    setGeminiWebBusy(true);
    setGeminiWebMessage(null);
    try {
      await action();
    } catch (err) {
      setGeminiWebMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setGeminiWebBusy(false);
    }
  }, []);

  const handleRefreshGeminiWeb = useCallback(
    () =>
      runGeminiWeb(async () => {
        setGeminiWebStatus(await rpc.call("gemini_web_status", null));
      }),
    [rpc, runGeminiWeb],
  );

  useEffect(() => {
    if (activeTab === "gemini-web") void handleRefreshGeminiWeb();
  }, [activeTab, handleRefreshGeminiWeb]);

  const handleGeminiWebLoginStart = () =>
    runGeminiWeb(async () => {
      const res: GeminiWebLoginStartView = await rpc.call("gemini_web_login_start", null);
      setGeminiWebMessage(res.message);
      setGeminiWebStatus(await rpc.call("gemini_web_status", null));
    });

  const handleGeminiWebLoginCancel = () =>
    runGeminiWeb(async () => {
      await rpc.call("gemini_web_login_cancel", null);
      setGeminiWebStatus(await rpc.call("gemini_web_status", null));
    });

  const handleGeminiWebStopDaemon = () =>
    runGeminiWeb(async () => {
      const res = await rpc.call("gemini_web_stop_daemon", null);
      setGeminiWebMessage(
        res.stopped
          ? "CDP-демон Gemini Web остановлен."
          : "CDP-демон Gemini Web не запущен.",
      );
      setGeminiWebStatus(await rpc.call("gemini_web_status", null));
    });

  const handleLoginComplete = (code: string) => {
    if (!login) return;
    return runAntigravityAction(async () => {
      const result = await rpc.call("antigravity_login_complete", { sessionId: login.sessionId, code });
      if (result.ok) setLogin(null);
      return result;
    });
  };

  const handleLoginCancel = () => runAntigravity(async () => {
    if (!login) return;
    await rpc.call("antigravity_login_cancel", { sessionId: login.sessionId });
    setLogin(null);
  });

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

  const handleApplyBrandLogos = async () => {
    const res = await rpc.call("apply_brand_logos", null);
    await loadState();
    return res.updatedIds;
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

  const handleConfigureVoice = async (input: ConfigureVoiceInput) => {
    const res = await rpc.call("configure_voice", stripUndefinedJson(input));
    setVoiceState(res.voiceState);
    await loadState();
  };

  const handleSaveProviderVoiceOnly = async (
    providerId: string,
    patch: {
      voiceModel: string | null;
      voiceFallbackModels: string[];
      voiceLanguage: VoiceLanguage;
      voicePrompt: string | null;
      enabled?: boolean;
    },
  ) => {
    await rpc.call(
      "update_provider",
      stripUndefinedJson({
        id: providerId,
        voiceModel: patch.voiceModel,
        voiceFallbackModels: patch.voiceFallbackModels,
        voiceLanguage: patch.voiceLanguage,
        voicePrompt: patch.voicePrompt,
        enabled: patch.enabled,
      }),
    );
    await loadState();
  };

  const handleTestVoice = async (input: TestVoiceInput) => {
    return rpc.call("test_voice", stripUndefinedJson(input));
  };

  const handleSelectForVoice = async (provider: ProviderView) => {
    const res = await rpc.call(
      "configure_voice",
      stripUndefinedJson({
        mode: "service",
        providerId: provider.id,
      }),
    );
    setVoiceState(res.voiceState);
    await loadState();
  };

  const activeVoiceProviderId =
    state &&
    voiceState?.selection.mode === "service" &&
    voiceState.selection.pluginId === state.pluginId
      ? voiceState.selection.serviceId
      : null;

  return (
    <div
      className={
        embedded
          ? "flex flex-col gap-4"
          : "mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-5 p-6"
      }
    >
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-foreground">Custom Providers</h1>
            <p className="text-xs text-muted-foreground">
              Кастомные OpenAI-совместимые LLM-провайдеры и пул переиспользуемых прокси-серверов.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5" title={autoUpdateTitle}>
              <span
                className={`text-xs ${
                  autoUpdate?.enabled
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-muted-foreground"
                }`}
              >
                Автообновление
              </span>
              <AutoUpdateSwitch
                checked={autoUpdate?.enabled ?? false}
                onChange={(next) => void handleToggleAutoUpdate(next)}
                disabled={autoUpdateBusy || autoUpdate === null}
              />
            </span>
            <button
              type="button"
              onClick={() => void loadState()}
              className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Обновить
            </button>
          </div>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-border">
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
        <button
          type="button"
          onClick={() => handleSelectTab("voice")}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            activeTab === "voice"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Голосовой ввод
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab("antigravity")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            activeTab === "antigravity"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <BbIcon
            name={iconRef(state?.pluginId ?? "custom-providers", "brand-antigravity")}
            className="h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span>Antigravity</span>
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab("gemini-web")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            activeTab === "gemini-web"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <BbIcon
            name={iconRef(state?.pluginId ?? "custom-providers", "spark")}
            className="h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span>Gemini Web</span>
        </button>
      </div>

      <div
        ref={contentRef}
        data-testid="custom-providers-content"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1"
      >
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
              activeVoiceProviderId={activeVoiceProviderId}
              onCreateProvider={handleCreateProvider}
              onUpdateProvider={handleUpdateProvider}
              onToggleProvider={handleToggleProvider}
              onDeleteProvider={handleDeleteProvider}
              onSelectForVoice={handleSelectForVoice}
              onTestProvider={handleTestProvider}
              onFetchOpenRouterCatalog={handleFetchOpenRouterCatalog}
              onSetAppearance={handleSetAppearance}
              onApplyBrandLogos={handleApplyBrandLogos}
            />
          ) : activeTab === "voice" ? (
            <VoiceTab
              pluginId={state.pluginId}
              providers={state.providers}
              voiceState={voiceState}
              onConfigureVoice={handleConfigureVoice}
              onSaveProviderVoiceOnly={handleSaveProviderVoiceOnly}
              onRefreshModels={(id) => handleTestProvider({ id, persistResult: true })}
              onTestVoice={handleTestVoice}
              onOpenProvidersTab={() => handleSelectTab("providers")}
            />
          ) : activeTab === "antigravity" ? (
            <AntigravityTab
              pluginId={state.pluginId}
              status={antigravityStatus}
              doctorReport={antigravityDoctor}
              busy={antigravityBusy}
              message={antigravityMessage}
              onRefresh={handleRefreshAntigravity}
              onEnable={() =>
                runAntigravityAction(() => rpc.call("antigravity_connect_enable", null))
              }
              login={login}
              onLoginStart={handleLoginStart}
              onLoginComplete={handleLoginComplete}
              onLoginCancel={handleLoginCancel}
              onDisable={() =>
                runAntigravityAction(() => rpc.call("antigravity_connect_disable", null))
              }
              onDoctor={handleDoctorAntigravity}
            />
          ) : activeTab === "gemini-web" ? (
            <GeminiWebTab
              pluginId={state.pluginId}
              status={geminiWebStatus}
              busy={geminiWebBusy}
              message={geminiWebMessage}
              onRefresh={() => void handleRefreshGeminiWeb()}
              onLoginStart={() => void handleGeminiWebLoginStart()}
              onLoginCancel={() => void handleGeminiWebLoginCancel()}
              onStopDaemon={() => void handleGeminiWebStopDaemon()}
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
    </div>
  );
}
