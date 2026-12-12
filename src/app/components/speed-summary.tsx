// TypeScript | src/app/components/speed-summary.tsx | Provider throughput and quota strip inside the Custom Providers panel

import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import type { CustomProvidersRpcContract, ProviderSpeedSummary } from "../types.ts";
import { formatRate, formatReset } from "../speed-cache.ts";


export function SpeedSummary() {
  const rpc = useRpc<CustomProvidersRpcContract>();
  const [providers, setProviders] = useState<ProviderSpeedSummary[] | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("speed_overview", null);
      setProviders(result.providers);
    } catch {
      setProviders([]);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime("speed-updated", () => {
    void load();
  });

  if (!providers || providers.length === 0) return null;

  return (
    <div className="space-y-2 rounded-xl border border-border bg-card p-3">
      <div className="text-xs font-medium text-foreground">Скорость и лимиты</div>
      <div className="space-y-2">
        {providers.map((provider) => (
          <div key={provider.providerId} className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">{provider.displayName}</span>
              <span>последняя {formatRate(provider.lastTps)}</span>
              <span>средняя {formatRate(provider.avgTps)}</span>
              <span>вывод {provider.totalOutputTokens} ток</span>
              <span>замеров {provider.sampleCount}</span>
            </div>
            {provider.windows.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {provider.windows.map((window) => (
                  <span
                    key={`${provider.providerId}-${window.label}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <span className="text-foreground">{window.label}</span>
                    <span className="tabular-nums">{Math.round(window.usedPercent)}%</span>
                    <span className="h-1 w-12 overflow-hidden rounded-full bg-border">
                      <span
                        className="block h-full rounded-full bg-primary"
                        style={{ width: `${Math.min(100, Math.max(0, window.usedPercent))}%` }}
                      />
                    </span>
                    {formatReset(window.resetsAt) ? (
                      <span>{formatReset(window.resetsAt)}</span>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-muted-foreground">
                Провайдер не отдаёт заголовки лимитов.
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
