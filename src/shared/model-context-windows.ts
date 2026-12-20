// TypeScript | src/shared/model-context-windows.ts | Context window per provider model, kept across sessions

import fs from "node:fs";
import path from "node:path";

export const MODEL_CONTEXT_WINDOWS_FILE = "model-context-windows.json";
const MAX_STORED_MODELS = 2000;

export interface StoredModelContextWindow {
  providerId: string;
  model: string;
  size: number;
  at: number;
}

export function modelContextWindowsPath(dataDir: string): string {
  return path.join(dataDir, MODEL_CONTEXT_WINDOWS_FILE);
}

export function modelContextWindowKey(providerId: string, model: string): string {
  return `${providerId}:${model}`;
}

function toStored(value: unknown): StoredModelContextWindow | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const size = typeof record.size === "number" && Number.isFinite(record.size) ? record.size : null;
  if (size === null || size <= 0) return null;
  return {
    providerId: typeof record.providerId === "string" ? record.providerId : "",
    model: typeof record.model === "string" ? record.model : "",
    size: Math.round(size),
    at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
  };
}

export function readModelContextWindows(
  dataDir: string,
): Record<string, StoredModelContextWindow> {
  try {
    const file = modelContextWindowsPath(dataDir);
    if (!fs.existsSync(file)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredModelContextWindow> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const stored = toStored(value);
      if (stored) out[key] = stored;
    }
    return out;
  } catch {
    return {};
  }
}

export function readModelContextWindow(
  dataDir: string,
  providerId: string,
  model: string,
): number | null {
  const stored = readModelContextWindows(dataDir)[modelContextWindowKey(providerId, model)];
  return stored ? stored.size : null;
}

/**
 * Stores the context size for one provider model. When the stored size already
 * equals the given size, the record stays untouched: the old timestamp and the
 * file content do not change.
 */
export function writeModelContextWindow(
  dataDir: string,
  input: { providerId: string; model: string; size: number; at?: number },
): boolean {
  const size = Math.round(input.size);
  if (!Number.isFinite(size) || size <= 0) return false;
  try {
    const all = readModelContextWindows(dataDir);
    const key = modelContextWindowKey(input.providerId, input.model);
    const existing = all[key];
    if (existing && existing.size === size) return false;
    all[key] = {
      providerId: input.providerId,
      model: input.model,
      size,
      at: input.at ?? Date.now(),
    };
    const entries = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_STORED_MODELS);
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      modelContextWindowsPath(dataDir),
      JSON.stringify(Object.fromEntries(entries)),
      "utf8",
    );
    return true;
  } catch {
    return false;
  }
}
