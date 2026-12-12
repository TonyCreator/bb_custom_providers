// TypeScript | src/shared/context-usage.ts | Latest context fill per thread, written by the bridge

import fs from "node:fs";
import path from "node:path";

export const CONTEXT_USAGE_FILE = "context-usage.json";

export interface ThreadContextFill {
  used: number;
  size: number;
  providerId: string;
  at: number;
}

export function contextUsagePath(dataDir: string): string {
  return path.join(dataDir, CONTEXT_USAGE_FILE);
}

function toFill(value: unknown): ThreadContextFill | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const used = typeof record.used === "number" && Number.isFinite(record.used) ? record.used : null;
  const size = typeof record.size === "number" && Number.isFinite(record.size) ? record.size : null;
  if (used === null || size === null || size <= 0) return null;
  return {
    used: Math.max(0, Math.round(used)),
    size: Math.round(size),
    providerId: typeof record.providerId === "string" ? record.providerId : "",
    at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
  };
}

export function readContextUsage(dataDir: string): Record<string, ThreadContextFill> {
  try {
    const file = contextUsagePath(dataDir);
    if (!fs.existsSync(file)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ThreadContextFill> = {};
    for (const [threadId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const fill = toFill(value);
      if (fill) out[threadId] = fill;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeContextUsage(
  dataDir: string,
  threadId: string,
  fill: ThreadContextFill,
): void {
  try {
    const all = readContextUsage(dataDir);
    all[threadId] = fill;
    const entries = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 500);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(contextUsagePath(dataDir), JSON.stringify(Object.fromEntries(entries)), "utf8");
  } catch {
    // Best effort.
  }
}
