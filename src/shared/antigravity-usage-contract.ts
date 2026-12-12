import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const antigravityUsageInput = z.object({ threadId: z.string().regex(/^thr_[a-z0-9]+$/).max(120) });
export const antigravityUsageOutput = z.object({
  status: z.enum(["ok", "error", "unauthenticated", "not_installed", "expired"]),
  message: z.string().optional(),
  accountEmail: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  windows: z.array(z.object({
    label: z.string(), usedPercent: z.number(), resetsAt: z.string().nullable(),
    model: z.string().optional(), kind: z.string().optional(),
  })).optional(),
});
export const antigravityHostContract = defineRpcContract({
  routedUsage: {
    input: antigravityUsageInput.extend({ cliPath: z.string().optional() }),
    output: antigravityUsageOutput.nullable(),
  },
});
export type AntigravityUsage = z.infer<typeof antigravityUsageOutput>;
