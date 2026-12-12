// TypeScript | src/server/rpc-contract.ts | Typed RPC contract shared between server.ts and app.tsx

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  MAX_REQUEST_TIMEOUT_SEC,
  MIN_REQUEST_TIMEOUT_SEC,
  apiModeSchema,
  baseUrlSchema,
  clientProfileSchema,
  colorPresetIdSchema,
  contextWindowSchema,
  displayNameSchema,
  iconTintSchema,
  modelProviderRoutingSchema,
  providerIconNameSchema,
  providerIdSchema,
  providerVerificationStateSchema,
  proxyIdSchema,
  proxyLastTestSchema,
  proxyProtocolSchema,
  rawProxyUrlSchema,
} from "../shared/schemas.ts";

export const colorPresetSchema = z.object({
  id: colorPresetIdSchema,
  label: z.string(),
  tint: iconTintSchema,
});

export const providerViewSchema = z.object({
  id: providerIdSchema,
  displayName: z.string(),
  baseUrl: z.string(),
  apiMode: apiModeSchema,
  clientProfile: clientProfileSchema,
  proxyId: z.string().nullable(),
  proxyName: z.string().nullable(),
  proxyEnabled: z.boolean().nullable(),
  defaultModel: z.string().nullable(),
  modelProviderRouting: modelProviderRoutingSchema,
  contextWindow: z.number().int().nullable(),
  discoverModels: z.boolean(),
  requestTimeoutSec: z.number().int(),
  enabled: z.boolean(),
  iconName: providerIconNameSchema,
  iconColorId: colorPresetIdSchema.nullable(),
  iconTint: iconTintSchema,
  apiKeySet: z.boolean(),
  apiKeyHint: z.string().nullable(),
  verification: providerVerificationStateSchema,
  registrationError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ProviderView = z.infer<typeof providerViewSchema>;

export const linkedProviderSummarySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  enabled: z.boolean(),
});

export type LinkedProviderSummary = z.infer<typeof linkedProviderSummarySchema>;

export const proxyViewSchema = z.object({
  id: proxyIdSchema,
  name: z.string(),
  url: z.string(),
  protocol: proxyProtocolSchema,
  enabled: z.boolean(),
  hasAuth: z.boolean(),
  username: z.string().nullable(),
  passwordSet: z.boolean(),
  linkedProviders: z.array(linkedProviderSummarySchema),
  lastTest: proxyLastTestSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ProxyView = z.infer<typeof proxyViewSchema>;

export const pluginStateResponseSchema = z.object({
  pluginId: z.string(),
  providers: z.array(providerViewSchema),
  proxies: z.array(proxyViewSchema),
  palette: z.array(colorPresetSchema),
  icons: z.array(providerIconNameSchema),
});

export type PluginStateResponse = z.infer<typeof pluginStateResponseSchema>;

export const testProviderResultSchema = z.object({
  ok: z.boolean(),
  status: z.number().int().nullable(),
  latencyMs: z.number(),
  modelCount: z.number().int().nonnegative(),
  models: z.array(z.string()),
  error: z.string().nullable(),
  provider: providerViewSchema.nullable(),
});

export type TestProviderResult = z.infer<typeof testProviderResultSchema>;

export const testProxyResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  protocol: proxyProtocolSchema,
  details: z.string().nullable(),
  error: z.string().nullable(),
  proxy: proxyViewSchema.nullable(),
});

export type TestProxyResult = z.infer<typeof testProxyResultSchema>;

export const rpcContract = defineRpcContract({
  get_state: {
    input: z.null(),
    output: pluginStateResponseSchema,
    tags: () => ["state"],
  },
  list_providers: {
    input: z.null(),
    output: z.object({
      providers: z.array(providerViewSchema),
    }),
    tags: () => ["state", "providers"],
  },
  create_provider: {
    input: z.object({
      displayName: displayNameSchema,
      id: providerIdSchema.optional(),
      baseUrl: baseUrlSchema,
      apiMode: apiModeSchema.optional(),
      clientProfile: clientProfileSchema.optional(),
      apiKey: z.string().optional(),
      proxyId: proxyIdSchema.nullable().optional(),
      defaultModel: z.string().trim().max(200).nullable().optional(),
      modelProviderRouting: modelProviderRoutingSchema.optional(),
      contextWindow: contextWindowSchema.nullable().optional(),
      discoverModels: z.boolean().optional(),
      requestTimeoutSec: z
        .number()
        .int()
        .min(MIN_REQUEST_TIMEOUT_SEC)
        .max(MAX_REQUEST_TIMEOUT_SEC)
        .optional(),
      enabled: z.boolean().optional(),
    }),
    output: z.object({
      provider: providerViewSchema,
    }),
  },
  update_provider: {
    input: z.object({
      id: providerIdSchema,
      displayName: displayNameSchema.optional(),
      baseUrl: baseUrlSchema.optional(),
      apiMode: apiModeSchema.optional(),
      clientProfile: clientProfileSchema.optional(),
      apiKey: z.string().optional(),
      clearApiKey: z.boolean().optional(),
      proxyId: proxyIdSchema.nullable().optional(),
      defaultModel: z.string().trim().max(200).nullable().optional(),
      modelProviderRouting: modelProviderRoutingSchema.optional(),
      contextWindow: contextWindowSchema.nullable().optional(),
      discoverModels: z.boolean().optional(),
      requestTimeoutSec: z
        .number()
        .int()
        .min(MIN_REQUEST_TIMEOUT_SEC)
        .max(MAX_REQUEST_TIMEOUT_SEC)
        .optional(),
      enabled: z.boolean().optional(),
      iconName: providerIconNameSchema.optional(),
      iconColorId: colorPresetIdSchema.nullable().optional(),
    }),
    output: z.object({
      provider: providerViewSchema,
    }),
  },
  toggle_provider: {
    input: z.object({
      id: providerIdSchema,
      enabled: z.boolean(),
    }),
    output: z.object({
      provider: providerViewSchema,
    }),
  },
  delete_provider: {
    input: z.object({
      id: providerIdSchema,
    }),
    output: z.object({
      ok: z.literal(true),
    }),
  },
  test_provider: {
    input: z.object({
      id: providerIdSchema.optional(),
      baseUrl: baseUrlSchema.optional(),
      apiMode: apiModeSchema.optional(),
      clientProfile: clientProfileSchema.optional(),
      apiKey: z.string().optional(),
      clearApiKey: z.boolean().optional(),
      proxyId: proxyIdSchema.nullable().optional(),
      defaultModel: z.string().trim().max(200).nullable().optional(),
      discoverModels: z.boolean().optional(),
      requestTimeoutSec: z
        .number()
        .int()
        .min(MIN_REQUEST_TIMEOUT_SEC)
        .max(MAX_REQUEST_TIMEOUT_SEC)
        .optional(),
      persistResult: z.boolean().optional(),
    }),
    output: testProviderResultSchema,
  },
  set_provider_appearance: {
    input: z.object({
      id: providerIdSchema,
      iconName: providerIconNameSchema,
      iconColorId: colorPresetIdSchema,
    }),
    output: z.object({
      provider: providerViewSchema,
    }),
  },
  list_proxies: {
    input: z.null(),
    output: z.object({
      proxies: z.array(proxyViewSchema),
    }),
    tags: () => ["state", "proxies"],
  },
  create_proxy: {
    input: z.object({
      name: displayNameSchema,
      url: rawProxyUrlSchema,
      username: z.string().max(255).optional(),
      password: z.string().max(512).optional(),
      enabled: z.boolean().optional(),
    }),
    output: z.object({
      proxy: proxyViewSchema,
    }),
  },
  update_proxy: {
    input: z.object({
      id: proxyIdSchema,
      name: displayNameSchema.optional(),
      url: rawProxyUrlSchema.optional(),
      username: z.string().max(255).optional(),
      password: z.string().max(512).optional(),
      clearAuth: z.boolean().optional(),
      enabled: z.boolean().optional(),
    }),
    output: z.object({
      proxy: proxyViewSchema,
      affectedProviderIds: z.array(z.string()),
    }),
  },
  delete_proxy: {
    input: z.object({
      id: proxyIdSchema,
      confirmUnbind: z.boolean().optional(),
    }),
    output: z.object({
      ok: z.literal(true),
      unboundProviderIds: z.array(z.string()),
    }),
  },
  test_proxy: {
    input: z.object({
      id: proxyIdSchema.optional(),
      url: rawProxyUrlSchema.optional(),
      username: z.string().max(255).optional(),
      password: z.string().max(512).optional(),
      clearAuth: z.boolean().optional(),
      probeUrl: z.string().trim().max(500).optional(),
      timeoutMs: z.number().int().min(1000).max(60000).optional(),
    }),
    output: testProxyResultSchema,
  },
});
