import { describeUsageState, formatRemaining, toLimitsGroups, toneForRemaining, type LimitsTone, type ProviderUsage } from "../antigravity-limits.ts";
import { formatReset } from "../speed-cache.ts";

const TONE_TEXT: Record<LimitsTone, string> = {
  ok: "text-emerald-600 dark:text-emerald-400",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-destructive",
};

export function AntigravityLimitsCard({ usage, status, contextTitle, rateTitle }: {
  usage: ProviderUsage | null | undefined;
  status: string | null;
  contextTitle: string;
  rateTitle: string;
}) {
  const groups = usage?.status === "ok" ? toLimitsGroups(usage.windows) : [];
  const account = usage?.status === "ok" ? [usage.accountEmail, usage.planLabel].filter(Boolean).join(" · ") : "";
  const message = status ?? (usage ? describeUsageState(usage) : null);

  return (
    <div className="space-y-2">
      <div className="space-y-1 text-muted-foreground">
        <div>{contextTitle}</div>
        <div>{rateTitle}</div>
      </div>
      <div className="border-t border-border pt-2 font-medium text-foreground">Лимиты аккаунта Antigravity</div>
      {account ? <div className="break-words text-muted-foreground">{account}</div> : null}
      {message ? <div className="text-muted-foreground">{message}</div> : null}
      {groups.map((group) => (
        <div key={group.key} className="space-y-1">
          <div className="font-medium text-foreground">{group.model}</div>
          {group.rows.map((row) => {
            const tone = TONE_TEXT[toneForRemaining(row.remainingPercent)];
            const reset = formatReset(row.resetsAt);
            return (
              <div key={row.key} className="space-y-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span>{row.label}{row.window ? ` · ${row.window}` : ""}</span>
                  <span className={`shrink-0 tabular-nums ${tone}`}>
                    {row.remainingPercent > 0 ? "осталось " : ""}{formatRemaining(row.remainingPercent)}
                  </span>
                </div>
                <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-border">
                  <div className={`h-full bg-current ${tone}`} style={{ width: `${row.remainingPercent}%` }} />
                </div>
                {reset ? <div className="text-right text-muted-foreground">{reset}</div> : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
