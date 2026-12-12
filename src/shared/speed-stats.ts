// TypeScript | src/shared/speed-stats.ts | Throughput samples written by the bridge and read by the plugin server

import fs from "node:fs";
import path from "node:path";

export const SPEED_STATS_FILE = "speed-stats.jsonl";
export const SPEED_STATS_MAX_SAMPLES = 4000;

export interface SpeedSample {
  providerId: string;
  providerName: string;
  threadId: string;
  providerTurnId: string;
  messageItemId: string | null;
  model: string | null;
  apiMode: string;
  startedAt: number;
  firstTokenAt: number | null;
  endedAt: number;
  outputTokens: number;
  reasoningTokens: number;
  estimated: boolean;
  chars: number;
  tps: number | null;
  ttftMs: number | null;
  /** Which window the rate used: pure streaming time, or the whole request. */
  windowBasis: "stream" | "request";
  /** Prompt plus output tokens of the request: the session's context fill. */
  contextTokens: number | null;
}

export function speedStatsPath(dataDir: string): string {
  return path.join(dataDir, SPEED_STATS_FILE);
}

/** Rough visible-token estimate for providers that stream no usage block. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 4));
}

/**
 * A proxy that buffers the stream delivers every chunk at once, so pure
 * streaming time would overstate the rate. Use it only when the stream spans
 * most of the request; otherwise report the whole request, TTFT included.
 */
export function computeTps(
  outputTokens: number,
  streamStartAt: number | null,
  startedAt: number,
  endedAt: number,
): { tps: number | null; windowBasis: "stream" | "request" } {
  const requestWindow = endedAt - startedAt;
  const streamWindow = streamStartAt === null ? requestWindow : endedAt - streamStartAt;
  const useStream =
    streamStartAt !== null && requestWindow > 0 && streamWindow / requestWindow >= 0.6;
  const windowMs = useStream ? streamWindow : requestWindow;
  const basis: "stream" | "request" = useStream ? "stream" : "request";
  if (outputTokens <= 0 || !Number.isFinite(windowMs) || windowMs <= 0) {
    return { tps: null, windowBasis: basis };
  }
  const value = outputTokens / (windowMs / 1000);
  return {
    tps: Number.isFinite(value) && value > 0 ? Math.round(value * 10) / 10 : null,
    windowBasis: basis,
  };
}

function toSample(value: unknown): SpeedSample | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const num = (input: unknown): number | null =>
    typeof input === "number" && Number.isFinite(input) ? input : null;
  const str = (input: unknown): string | null =>
    typeof input === "string" && input.length > 0 ? input : null;
  const threadId = str(record.threadId);
  const providerId = str(record.providerId);
  const providerTurnId = str(record.providerTurnId);
  const startedAt = num(record.startedAt);
  const endedAt = num(record.endedAt);
  if (!threadId || !providerId || !providerTurnId || startedAt === null || endedAt === null) {
    return null;
  }
  return {
    providerId,
    providerName: str(record.providerName) ?? providerId,
    threadId,
    providerTurnId,
    messageItemId: str(record.messageItemId),
    model: str(record.model),
    apiMode: str(record.apiMode) ?? "chat",
    startedAt,
    firstTokenAt: num(record.firstTokenAt),
    endedAt,
    outputTokens: num(record.outputTokens) ?? 0,
    reasoningTokens: num(record.reasoningTokens) ?? 0,
    estimated: record.estimated === true,
    chars: num(record.chars) ?? 0,
    tps: num(record.tps),
    ttftMs: num(record.ttftMs),
    windowBasis: record.windowBasis === "stream" ? "stream" : "request",
    contextTokens: num(record.contextTokens),
  };
}

/** Append one sample; best-effort, the bridge must never fail a turn over stats. */
export function appendSpeedSample(dataDir: string, sample: SpeedSample): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = speedStatsPath(dataDir);
    fs.appendFileSync(file, `${JSON.stringify(sample)}\n`, "utf8");
    const raw = fs.readFileSync(file, "utf8");
    const lines = raw.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length > SPEED_STATS_MAX_SAMPLES) {
      const kept = lines.slice(lines.length - Math.floor(SPEED_STATS_MAX_SAMPLES / 2));
      fs.writeFileSync(file, `${kept.join("\n")}\n`, "utf8");
    }
  } catch {
    // Stats are diagnostics; never break a turn.
  }
}

export function readSpeedSamples(dataDir: string, limit = SPEED_STATS_MAX_SAMPLES): SpeedSample[] {
  try {
    const file = speedStatsPath(dataDir);
    if (!fs.existsSync(file)) return [];
    const lines = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    const tail = limit > 0 ? lines.slice(-limit) : lines;
    const samples: SpeedSample[] = [];
    for (const line of tail) {
      try {
        const parsed = toSample(JSON.parse(line));
        if (parsed) samples.push(parsed);
      } catch {
        // Skip a torn line.
      }
    }
    return samples;
  } catch {
    return [];
  }
}
