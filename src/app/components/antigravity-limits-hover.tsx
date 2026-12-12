import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, type ReactNode } from "react";
import { toProviderUsage, type ProviderUsage } from "../antigravity-limits.ts";
import type { CustomProvidersRpcContract } from "../types.ts";
import { AntigravityLimitsCard } from "./antigravity-limits-card.tsx";
import { HoverCard } from "./hover-card.tsx";

export function AntigravityLimitsHover({ threadId, contextTitle, rateTitle, children }: {
  threadId: string;
  contextTitle: string;
  rateTitle: string;
  children: ReactNode;
}) {
  return (
    <HoverCard
      className="inline-flex items-center gap-2 text-[11px] text-muted-foreground"
      content={<AccountLimits key={threadId} threadId={threadId} contextTitle={contextTitle} rateTitle={rateTitle} />}
    >
      {children}
    </HoverCard>
  );
}

function AccountLimits({ threadId, contextTitle, rateTitle }: {
  threadId: string;
  contextTitle: string;
  rateTitle: string;
}) {
  const rpc = useRpc<CustomProvidersRpcContract>();
  const [usage, setUsage] = useState<ProviderUsage | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void rpc.call("antigravity_usage", { threadId }).then(
      (result) => { if (!cancelled) setUsage(toProviderUsage(result)); },
      () => { if (!cancelled) setUsage(null); },
    );
    return () => { cancelled = true; };
  }, [threadId, rpc]);

  const status = usage === undefined ? "Читаю лимиты аккаунта…"
    : usage === null ? "Не удалось получить лимиты Antigravity." : null;
  return <AntigravityLimitsCard usage={usage} status={status} contextTitle={contextTitle} rateTitle={rateTitle} />;
}
