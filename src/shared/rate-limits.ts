// TypeScript | src/shared/rate-limits.ts | Rate-limit headers captured by the bridge into provider usage windows

import fs from "node:fs";
import path from "node:path";

export const RATE_LIMITS_FILE = "rate-limits.json";

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface ProviderLimitSnapshot {
  providerId: string;
  capturedAt: number;
  windows: UsageWindow[];
  headers: Record<string, string>;
}

export function rateLimitsPath(dataDir: string): string {
  return path.join(dataDir, RATE_LIMITS_FILE);
}

const UNIT_LABELS: Record<string, string> = {
  requests: "Запросы",
  tokens: "Токены",
  "input-tokens": "Входные токены",
  "output-tokens": "Выходные токены",
  "unified-requests": "Запросы",
  "unified-tokens": "Токены",
};

function labelFor(unit: string): string {
  return UNIT_LABELS[unit] ?? unit.replace(/-/g, " ");
}

/** `6m0s`, `1.5s`, `250ms`, an ISO date, or epoch seconds/milliseconds. */
export function parseResetValue(raw: string | null | undefined, now: number): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;

  const epoch = Number(value);
  if (Number.isFinite(epoch) && epoch > 0) {
    const ms = epoch > 1e12 ? epoch : epoch * 1000;
    return new Date(ms).toISOString();
  }

  const iso = Date.parse(value);
  if (Number.isFinite(iso)) return new Date(iso).toISOString();

  const match = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i.exec(
    value,
  );
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const millis = Number(match[4] ?? 0);
  const totalMs = hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis;
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;
  return new Date(now + totalMs).toISOString();
}

export function windowsFromHeaders(
  headers: Record<string, string>,
  now: number,
): UsageWindow[] {
  const byUnit = new Map<string, { limit?: number; remaining?: number; reset?: string }>();

  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    const match = /^[a-z-]*ratelimit-(limit|remaining|reset)-(.+)$/.exec(name);
    if (!match) continue;
    const [, kind, unit] = match;
    const entry = byUnit.get(unit) ?? {};
    if (kind === "reset") {
      entry.reset = rawValue;
    } else {
      const parsed = Number(rawValue);
      if (Number.isFinite(parsed) && parsed >= 0) {
        if (kind === "limit") entry.limit = parsed;
        else entry.remaining = parsed;
      }
    }
    byUnit.set(unit, entry);
  }

  const windows: UsageWindow[] = [];
  for (const [unit, entry] of byUnit) {
    if (!entry.limit || entry.limit <= 0 || entry.remaining === undefined) continue;
    const used = entry.limit - entry.remaining;
    const percent = Math.min(100, Math.max(0, (used / entry.limit) * 100));
    windows.push({
      label: labelFor(unit),
      usedPercent: Math.round(percent * 10) / 10,
      resetsAt: parseResetValue(entry.reset, now),
    });
  }
  return windows;
}

export function readLimitSnapshots(dataDir: string): Record<string, ProviderLimitSnapshot> {
  try {
    const file = rateLimitsPath(dataDir);
    if (!fs.existsSync(file)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ProviderLimitSnapshot> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const windows = Array.isArray(record.windows) ? record.windows : [];
      const clean: UsageWindow[] = [];
      for (const entry of windows) {
        if (entry === null || typeof entry !== "object") continue;
        const item = entry as Record<string, unknown>;
        if (typeof item.label !== "string") continue;
        if (typeof item.usedPercent !== "number" || !Number.isFinite(item.usedPercent)) continue;
        clean.push({
          label: item.label,
          usedPercent: Math.min(100, Math.max(0, item.usedPercent)),
          resetsAt: typeof item.resetsAt === "string" ? item.resetsAt : null,
        });
      }
      out[key] = {
        providerId: typeof record.providerId === "string" ? record.providerId : key,
        capturedAt:
          typeof record.capturedAt === "number" && Number.isFinite(record.capturedAt)
            ? record.capturedAt
            : 0,
        windows: clean,
        headers:
          record.headers !== null && typeof record.headers === "object"
            ? (record.headers as Record<string, string>)
            : {},
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeLimitSnapshot(
  dataDir: string,
  snapshot: ProviderLimitSnapshot,
): void {
  try {
    const all = readLimitSnapshots(dataDir);
    all[snapshot.providerId] = snapshot;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(rateLimitsPath(dataDir), JSON.stringify(all, null, 2), "utf8");
  } catch {
    // Best effort.
  }
}

/** Keep only rate-limit headers so the snapshot file stays small. */
export function pickRateLimitHeaders(headers: Headers): Record<string, string> {
  const picked: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (/ratelimit/i.test(name)) {
      picked[name.toLowerCase()] = value;
    }
  });
  return picked;
}
