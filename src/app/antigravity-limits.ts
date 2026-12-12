// TypeScript | src/app/antigravity-limits.ts | Antigravity account limits as bb reports them, shaped for the composer's hover card

export const ANTIGRAVITY_PROVIDER_ID = "acp-antigravity";

/** One quota window as `sdk.system.usageLimits` reports it. */
export interface ProviderUsageWindow {
  label: string;
  /** Share of the window already spent, 0 to 100. */
  usedPercent: number;
  resetsAt: string | null;
  /** Model family the window belongs to; null when bb does not name one. */
  model: string | null;
  /** `five-hour`, `weekly` or `custom`. */
  kind: string | null;
}

export type ProviderUsage =
  | {
      status: "ok";
      accountEmail: string | null;
      planLabel: string | null;
      windows: ProviderUsageWindow[];
    }
  | { status: "not_installed" | "unauthenticated" | "expired" }
  | {
      status: "error";
      message: string;
      accountEmail: string | null;
      planLabel: string | null;
    };

export type LimitsTone = "ok" | "warn" | "bad";

export interface LimitsRow {
  key: string;
  /** Bucket name without the model family prefix. */
  label: string;
  /** Share of the window still available, 0 to 100. */
  remainingPercent: number;
  resetsAt: string | null;
  /** Short window name: `5 ч` or `неделя`; null when the label already says it. */
  window: string | null;
}

export interface LimitsGroup {
  key: string;
  model: string;
  rows: LimitsRow[];
}

/** A share below this many percent left turns red, below the second one amber. */
const LOW_REMAINING_PERCENT = 15;
const MIDDLE_REMAINING_PERCENT = 40;

const UNGROUPED_MODEL = "Общие лимиты";

const WINDOW_LABELS: Record<string, string> = {
  "five-hour": "5 ч",
  weekly: "неделя",
};

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function toWindow(value: unknown): ProviderUsageWindow | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.label !== "string" || record.label.trim().length === 0) return null;
  if (typeof record.usedPercent !== "number" || !Number.isFinite(record.usedPercent)) return null;
  return {
    label: record.label.trim(),
    usedPercent: clampPercent(record.usedPercent),
    resetsAt: optionalText(record.resetsAt),
    model: optionalText(record.model),
    kind: optionalText(record.kind),
  };
}

/** Reads one provider's entry of `sdk.system.usageLimits`; null when the value is not one. */
export function toProviderUsage(value: unknown): ProviderUsage | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  switch (record.status) {
    case "ok": {
      const windows = Array.isArray(record.windows)
        ? record.windows.map(toWindow).filter((window): window is ProviderUsageWindow => window !== null)
        : [];
      return {
        status: "ok",
        accountEmail: optionalText(record.accountEmail),
        planLabel: optionalText(record.planLabel),
        windows,
      };
    }
    case "not_installed":
    case "unauthenticated":
    case "expired":
      return { status: record.status };
    case "error":
      return {
        status: "error",
        message:
          typeof record.message === "string" && record.message.trim().length > 0
            ? record.message.trim()
            : "Provider usage could not be loaded.",
        accountEmail: optionalText(record.accountEmail),
        planLabel: optionalText(record.planLabel),
      };
    default:
      return null;
  }
}

/**
 * bb names a window `<family>: <bucket>`, for example
 * `Gemini 3 Pro models: Local prompts`. The bucket alone reads better under
 * its family heading, so the family prefix comes off.
 */
export function windowBucketLabel(label: string, model: string | null): string {
  const separator = label.indexOf(": ");
  if (separator === -1) return label;
  const prefix = label.slice(0, separator);
  const family = model?.trim() ?? "";
  const namesFamily =
    family.length > 0 &&
    (prefix.localeCompare(family, undefined, { sensitivity: "base" }) === 0 ||
      prefix.localeCompare(`${family} models`, undefined, { sensitivity: "base" }) === 0);
  if (namesFamily || /\s+models?$/iu.test(prefix)) return label.slice(separator + 2).trim() || label;
  return label;
}

function windowName(kind: string | null, label: string): string | null {
  if (kind !== "five-hour" && kind !== "weekly") return null;
  const name = WINDOW_LABELS[kind];
  const saidInLabel =
    kind === "weekly" ? /недел|week/iu.test(label) : /(^|[^0-9])5\s*(ч|h\b|hour)/iu.test(label);
  return saidInLabel ? null : name;
}

/** Groups the windows by model family and keeps the order bb reports them in. */
export function toLimitsGroups(windows: readonly ProviderUsageWindow[]): LimitsGroup[] {
  const groups: LimitsGroup[] = [];
  const byModel = new Map<string, LimitsGroup>();
  for (const window of windows) {
    const model = window.model ?? UNGROUPED_MODEL;
    let group = byModel.get(model);
    if (!group) {
      group = { key: model, model, rows: [] };
      byModel.set(model, group);
      groups.push(group);
    }
    const label = windowBucketLabel(window.label, window.model);
    group.rows.push({
      key: `${model}:${window.label}`,
      label,
      remainingPercent: clampPercent(100 - window.usedPercent),
      resetsAt: window.resetsAt,
      window: windowName(window.kind, label),
    });
  }
  return groups;
}

export function toneForRemaining(remainingPercent: number): LimitsTone {
  if (remainingPercent <= LOW_REMAINING_PERCENT) return "bad";
  if (remainingPercent <= MIDDLE_REMAINING_PERCENT) return "warn";
  return "ok";
}

/** `58 %`, `< 1 %` for a sliver, or `исчерпано` for nothing left. */
export function formatRemaining(remainingPercent: number): string {
  const value = clampPercent(remainingPercent);
  if (value <= 0) return "исчерпано";
  if (value < 1) return "< 1 %";
  return `${Math.round(value)} %`;
}

/** One sentence for a provider whose limits could not be read; null when they were. */
export function describeUsageState(usage: ProviderUsage): string | null {
  switch (usage.status) {
    case "ok":
      return usage.windows.length === 0 ? "Antigravity не вернул ни одного окна лимитов." : null;
    case "not_installed":
      return "На машине потока не установлен CLI agy.";
    case "unauthenticated":
      return "Аккаунт Antigravity не подключён. Войдите командой `agy acp --login`.";
    case "expired":
      return "Сессия Antigravity истекла. Выполните agy acp --login и перезагрузите bb.";
    case "error":
      return usage.message;
  }
}
