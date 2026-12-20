// TypeScript | src/shared/model-reasoning-levels.ts | Last known reasoning levels per provider model, kept across sessions

import fs from "node:fs";
import path from "node:path";
import { atomicWriteFile } from "./bridge-storage.ts";

export const MODEL_REASONING_LEVELS_FILE = "model-reasoning-levels.json";
const MAX_STORED_MODELS = 2000;
const MAX_STORED_EFFORTS = 16;

export interface StoredModelReasoningLevels {
  providerId: string;
  model: string;
  efforts: string[];
  defaultEffort: string | null;
  at: number;
}

export interface ModelReasoningLevelsValue {
  efforts: string[];
  defaultEffort: string | null;
}

export function modelReasoningLevelsPath(dataDir: string): string {
  return path.join(dataDir, MODEL_REASONING_LEVELS_FILE);
}

export function modelReasoningLevelsKey(providerId: string, model: string): string {
  return `${providerId}:${model}`;
}

function normalizeEfforts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const level = raw.trim().toLowerCase();
    if (!level || out.includes(level)) continue;
    out.push(level);
    if (out.length >= MAX_STORED_EFFORTS) break;
  }
  return out;
}

function toStored(value: unknown): StoredModelReasoningLevels | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const efforts = normalizeEfforts(record.efforts);
  if (efforts.length === 0) return null;
  const defaultEffort =
    typeof record.defaultEffort === "string" && record.defaultEffort.trim()
      ? record.defaultEffort.trim().toLowerCase()
      : null;
  return {
    providerId: typeof record.providerId === "string" ? record.providerId : "",
    model: typeof record.model === "string" ? record.model : "",
    efforts,
    defaultEffort,
    at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
  };
}

export function readAllModelReasoningLevels(
  dataDir: string,
): Record<string, StoredModelReasoningLevels> {
  try {
    const file = modelReasoningLevelsPath(dataDir);
    if (!fs.existsSync(file)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredModelReasoningLevels> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const stored = toStored(value);
      if (stored) out[key] = stored;
    }
    return out;
  } catch {
    return {};
  }
}

export function readModelReasoningLevels(
  dataDir: string,
  providerId: string,
  model: string,
): ModelReasoningLevelsValue | null {
  const stored =
    readAllModelReasoningLevels(dataDir)[modelReasoningLevelsKey(providerId, model)];
  if (!stored || stored.efforts.length === 0) return null;
  return { efforts: stored.efforts, defaultEffort: stored.defaultEffort };
}

/**
 * Stores the last known reasoning levels for one provider model. When the
 * stored set and default already match, the record stays untouched: the old
 * timestamp and the file content do not change.
 */
export interface ModelReasoningLevelsWrite {
  providerId: string;
  model: string;
  efforts: readonly string[];
  defaultEffort?: string | null;
  at?: number;
}

/**
 * Stores last known reasoning levels for several provider models with one
 * read and one atomic write. Records whose set and default already match stay
 * untouched.
 */
export function writeModelReasoningLevelsBatch(
  dataDir: string,
  inputs: readonly ModelReasoningLevelsWrite[],
): boolean {
  if (inputs.length === 0) return false;
  try {
    const all = readAllModelReasoningLevels(dataDir);
    let changed = false;
    for (const input of inputs) {
      const efforts = normalizeEfforts(input.efforts);
      if (efforts.length === 0) continue;
      const defaultEffort =
        typeof input.defaultEffort === "string" && input.defaultEffort.trim()
          ? input.defaultEffort.trim().toLowerCase()
          : null;
      const key = modelReasoningLevelsKey(input.providerId, input.model);
      const existing = all[key];
      if (
        existing &&
        existing.defaultEffort === defaultEffort &&
        existing.efforts.length === efforts.length &&
        existing.efforts.every((level, index) => level === efforts[index])
      ) {
        continue;
      }
      all[key] = {
        providerId: input.providerId,
        model: input.model,
        efforts,
        defaultEffort,
        at: input.at ?? Date.now(),
      };
      changed = true;
    }
    if (!changed) return false;
    const entries = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_STORED_MODELS);
    atomicWriteFile(
      modelReasoningLevelsPath(dataDir),
      JSON.stringify(Object.fromEntries(entries)),
      0o600,
    );
    return true;
  } catch {
    return false;
  }
}

export function writeModelReasoningLevels(
  dataDir: string,
  input: ModelReasoningLevelsWrite,
): boolean {
  return writeModelReasoningLevelsBatch(dataDir, [input]);
}
