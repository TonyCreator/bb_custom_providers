// TypeScript | src/shared/usage-windows.ts | Self-measured usage window from the provider's own token budget

import type { UsageWindow } from "./rate-limits.ts";
import type { SpeedSample } from "./speed-stats.ts";

export const BUDGET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A gateway that reports no rate limits still has a budget the user sets.
 * The window counts measured output tokens of the last 30 days.
 */
export function budgetWindow(
  providerId: string,
  budget: number | null | undefined,
  samples: readonly SpeedSample[],
  now = Date.now(),
): UsageWindow | null {
  if (!budget || !Number.isFinite(budget) || budget <= 0) return null;
  const since = now - BUDGET_WINDOW_MS;
  const used = samples
    .filter((sample) => sample.providerId === providerId && sample.endedAt >= since)
    .reduce((sum, sample) => sum + Math.max(0, sample.outputTokens), 0);
  const percent = (used / budget) * 100;
  return {
    label: "Вывод за 30 дней",
    usedPercent: Math.min(100, Math.max(0, Math.round(percent * 10) / 10)),
    resetsAt: null,
  };
}
