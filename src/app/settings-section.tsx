// TypeScript | src/app/settings-section.tsx | Settings section with summary, quick jump to navPanel, and embedded manager

import { experimental_Icon as BbIcon, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import { iconRef } from "./components/brand-icons.tsx";
import { MainPanel } from "./main-panel.tsx";
import type {
  CustomProvidersRpcContract,
  PluginStateResponse,
  VoiceStateView,
} from "./types.ts";

export function SettingsSection() {
  const rpc = useRpc<CustomProvidersRpcContract>();
  const navigate = useBbNavigate();
  const [summary, setSummary] = useState<PluginStateResponse | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceStateView | null>(null);
  const [expanded, setExpanded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [next, nextVoice] = await Promise.all([
        rpc.call("get_state", null),
        rpc.call("get_voice_state", null).catch(() => null),
      ]);
      setSummary(next);
      if (nextVoice) setVoiceState(nextVoice);
    } catch {
      // Ignore summary load error in settings overview.
    }
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useRealtime("state-changed", () => {
    void refresh();
  });

  const enabledProviders = summary?.providers.filter((p) => p.enabled).length ?? 0;
  const verifiedProviders =
    summary?.providers.filter((p) => p.verification.status === "verified").length ?? 0;
  const proxyCount = summary?.proxies.length ?? 0;
  const activeVoiceLabel = (() => {
    if (!voiceState) return null;
    const sel = voiceState.selection;
    if (sel.mode === "off") return "отключён";
    if (sel.mode === "automatic") return "автоматически";
    const matched = voiceState.services.find(
      (s) => s.pluginId === sel.pluginId && s.id === sel.serviceId,
    );
    return matched ? matched.displayName : `${sel.pluginId}/${sel.serviceId}`;
  })();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">
            Провайдеров: {summary?.providers.length ?? 0} (активно: {enabledProviders}, проверено:{" "}
            {verifiedProviders}) · Прокси: {proxyCount}
          </div>
          <p className="text-xs text-muted-foreground">
            Секреты (API-ключи и пароли прокси) хранятся локально в каталоге данных плагина с
            правами 0600.{activeVoiceLabel ? ` Голосовой ввод: ${activeVoiceLabel}.` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate.toPluginPanel("providers")}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Открыть панель Custom Providers
          </button>
          <button
            type="button"
            onClick={() => navigate.toPluginPanel("providers", { subPath: "voice" })}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            Настроить голос (STT)
          </button>
          <button
            type="button"
            onClick={() => navigate.toPluginPanel("providers", { subPath: "antigravity" })}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <BbIcon
              name={iconRef(summary?.pluginId ?? "custom-providers", "brand-antigravity")}
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span>Antigravity (ACP)</span>
          </button>
          <button
            type="button"
            onClick={() => navigate.toPluginPanel("providers", { subPath: "gemini-web" })}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            Gemini Web (картинки)
          </button>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            {expanded ? "Свернуть управление" : "Управлять здесь"}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="rounded-xl border border-border bg-background p-4">
          <MainPanel embedded />
        </div>
      )}
    </div>
  );
}
