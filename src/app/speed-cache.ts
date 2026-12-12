// TypeScript | src/app/speed-cache.ts | Shared throughput cache and formatters for every Custom Providers surface

import type { SpeedSampleView } from "./types.ts";

export type SpeedRpc = {
  call: (
    method: "speed_stats",
    input: { threadId: string; limit?: number },
  ) => Promise<{ samples: SpeedSampleView[] }>;
};

const cache = new Map<string, SpeedSampleView[]>();
const inflight = new Map<string, Promise<SpeedSampleView[]>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore a broken subscriber.
    }
  }
}

export function subscribeSpeedCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readSpeedCache(threadId: string): SpeedSampleView[] | null {
  return cache.get(threadId) ?? null;
}

export function loadSpeedSamples(
  rpc: SpeedRpc,
  threadId: string,
  force = false,
): Promise<SpeedSampleView[]> {
  if (!force) {
    const cached = cache.get(threadId);
    if (cached) return Promise.resolve(cached);
  }
  const pending = inflight.get(threadId);
  if (pending) return pending;
  const request = rpc
    .call("speed_stats", { threadId, limit: 200 })
    .then((result) => {
      inflight.delete(threadId);
      cache.set(threadId, result.samples);
      notify();
      return result.samples;
    })
    .catch(() => {
      inflight.delete(threadId);
      cache.set(threadId, []);
      notify();
      return [] as SpeedSampleView[];
    });
  inflight.set(threadId, request);
  return request;
}

export function latestSample(
  samples: readonly SpeedSampleView[] | null,
): SpeedSampleView | null {
  if (!samples || samples.length === 0) return null;
  let best = samples[0]!;
  for (const sample of samples) {
    if (sample.endedAt > best.endedAt) best = sample;
  }
  return best;
}

export function formatRate(tps: number | null): string {
  if (tps === null || !Number.isFinite(tps) || tps <= 0) return "— t/s";
  const rounded = tps >= 100 ? Math.round(tps) : Math.round(tps * 10) / 10;
  return `${String(rounded).replace(".", ",")} t/s`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} мс`;
  return `${(ms / 1000).toFixed(1).replace(".", ",")} с`;
}

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(".", ",")}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(".", ",")}k`;
  return String(Math.round(value));
}

/** `сброс через 2 ч 10 мин` for a future reset, `сброс сейчас` for a passed one. */
export function formatReset(resetsAt: string | null | undefined, now = Date.now()): string | null {
  if (!resetsAt) return null;
  const ms = Date.parse(resetsAt);
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.round((ms - now) / 60000);
  if (minutes <= 0) return "сброс сейчас";
  if (minutes < 60) return `сброс через ${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return `сброс через ${hours} ч ${rest} мин`;
  return `сброс через ${Math.round(hours / 24)} дн`;
}
