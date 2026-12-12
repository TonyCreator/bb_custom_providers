// Share in-flight reads on the same host. BB handles freshness and caching on that host.

import { ANTIGRAVITY_PROVIDER_ID, toProviderUsage, type ProviderUsage } from "./antigravity-limits.ts";

export type UsageFetcher = (args: { providerId: string; hostId: string }) => Promise<unknown>;

const inflight = new Map<string, Promise<ProviderUsage | null>>();

export function loadAntigravityUsage(hostId: string, fetcher: UsageFetcher): Promise<ProviderUsage | null> {
  const pending = inflight.get(hostId);
  if (pending) return pending;

  const request = Promise.resolve()
    .then(() => fetcher({ providerId: ANTIGRAVITY_PROVIDER_ID, hostId }))
    .then((answer) => {
      if (answer === null || typeof answer !== "object") return null;
      return toProviderUsage((answer as Record<string, unknown>)[ANTIGRAVITY_PROVIDER_ID]);
    })
    .finally(() => inflight.delete(hostId));
  inflight.set(hostId, request);
  return request;
}
