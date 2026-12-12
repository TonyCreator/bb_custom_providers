import { z } from "zod";

/** Versioned public extension shared with read-only metric consumers. */
export const REQUEST_METRICS_KIND = "custom-providers/request-metrics";
export const requestMetricsSchema = z.object({
  version: z.literal(1),
  requestId: z.string().min(1),
  providerId: z.string().min(1),
  providerTurnId: z.string().min(1),
  model: z.string().min(1),
  startedAt: z.number().finite().nonnegative(),
  completedAt: z.number().finite().nonnegative(),
  durationMs: z.number().finite().nonnegative(),
  ttftMs: z.number().finite().nonnegative().nullable(),
  timingSource: z.literal("client-request"),
  usage: z.object({
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative(),
    reasoningOutputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
  }).nullable(),
});
