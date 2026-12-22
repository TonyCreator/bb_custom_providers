// TypeScript | src/server/rpc-contract.ts | Typed RPC contract shared between server.ts and app.tsx

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { antigravityUsageInput, antigravityUsageOutput } from "../shared/antigravity-usage-contract.ts";
import { z } from "zod";
import {
  MAX_REQUEST_TIMEOUT_SEC,
  MIN_REQUEST_TIMEOUT_SEC,
  apiModeInputSchema,
  apiModeSchema,
  baseUrlSchema,
  clientProfileInputSchema,
  clientProfileSchema,
  colorPresetIdSchema,
  contextWindowSchema,
  displayNameSchema,
  fallbackBaseUrlSchema,
  iconTintSchema,
  modelProviderRoutingSchema,
  openRouterRoutingInputSchema,
  openRouterRoutingSchema,
  providerIconNameSchema,
  providerIdSchema,
  providerVerificationStateSchema,
  proxyIdSchema,
  proxyLastTestSchema,
  proxyProtocolSchema,
  rawProxyUrlSchema,
  voiceFallbackModelsSchema,
  voiceLanguageInputSchema,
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
  fallbackBaseUrl: z.string().nullable(),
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
  tokenBudget: z.number().int().min(0).max(1_000_000_000).nullable(),
  voiceModel: z.string().trim().nullable(),
  voiceFallbackModels: voiceFallbackModelsSchema,
  voiceLanguage: voiceLanguageInputSchema,
  voicePrompt: z.string().trim().nullable(),
  titleModel: z.string().trim().nullable(),
  openRouterRouting: openRouterRoutingSchema,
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

export const fallbackEndpointCheckSchema = z.object({
  ok: z.boolean(),
  status: z.number().int().nullable(),
  latencyMs: z.number(),
  error: z.string().nullable(),
});

export type FallbackEndpointCheck = z.infer<typeof fallbackEndpointCheckSchema>;

export const testProviderResultSchema = z.object({
  ok: z.boolean(),
  status: z.number().int().nullable(),
  latencyMs: z.number(),
  modelCount: z.number().int().nonnegative(),
  models: z.array(z.string()),
  error: z.string().nullable(),
  usedFallback: z.boolean().optional(),
  primaryError: z.string().nullable().optional(),
  fallbackCheck: fallbackEndpointCheckSchema.nullable().optional(),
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

export const speedSampleSchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  threadId: z.string(),
  providerTurnId: z.string(),
  messageItemId: z.string().nullable(),
  model: z.string().nullable(),
  apiMode: z.string(),
  startedAt: z.number(),
  firstTokenAt: z.number().nullable(),
  endedAt: z.number(),
  outputTokens: z.number(),
  reasoningTokens: z.number(),
  estimated: z.boolean(),
  chars: z.number(),
  tps: z.number().nullable(),
  ttftMs: z.number().nullable(),
  windowBasis: z.enum(["stream", "request"]),
  contextTokens: z.number().nullable(),
});

export type SpeedSampleView = z.infer<typeof speedSampleSchema>;

export const usageWindowSchema = z.object({
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
});

export type UsageWindowView = z.infer<typeof usageWindowSchema>;

export const providerSpeedSummarySchema = z.object({
  providerId: z.string(),
  displayName: z.string(),
  sampleCount: z.number().int(),
  lastTps: z.number().nullable(),
  avgTps: z.number().nullable(),
  totalOutputTokens: z.number(),
  lastAt: z.number().nullable(),
  windows: z.array(usageWindowSchema),
});

export type ProviderSpeedSummary = z.infer<typeof providerSpeedSummarySchema>;

export const voiceServiceSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("automatic") }),
  z.object({ mode: z.literal("off") }),
  z.object({
    mode: z.literal("service"),
    pluginId: z.string(),
    serviceId: z.string(),
  }),
]);

export const voiceServiceEntrySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  pluginId: z.string(),
  automaticRank: z.number().int().nullable(),
  ready: z.boolean(),
  statusMessage: z.string().nullable(),
});

export const voiceStateSchema = z.object({
  selection: voiceServiceSelectionSchema,
  services: z.array(voiceServiceEntrySchema),
  ffmpegAvailable: z.boolean(),
  bbAvailable: z.boolean(),
});

export type VoiceStateView = z.infer<typeof voiceStateSchema>;

export const testVoiceResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  model: z.string(),
  transcript: z.string().nullable(),
  error: z.string().nullable(),
});

export type TestVoiceResult = z.infer<typeof testVoiceResultSchema>;

export const openRouterProviderInfoSchema = z.object({
  name: z.string(),
  slug: z.string(),
});

export const openRouterModelEndpointSchema = z.object({
  providerName: z.string(),
  slug: z.string(),
  tag: z.string(),
  label: z.string(),
  quantization: z.string().nullable(),
  contextLength: z.number().int().nullable(),
  promptPrice: z.string().nullable(),
  completionPrice: z.string().nullable(),
});

export const fetchOpenRouterCatalogResultSchema = z.object({
  ok: z.boolean(),
  providers: z.array(openRouterProviderInfoSchema),
  modelEndpoints: z.array(openRouterModelEndpointSchema).nullable(),
  modelError: z.string().nullable(),
  error: z.string().nullable(),
});

export type FetchOpenRouterCatalogResult = z.infer<
  typeof fetchOpenRouterCatalogResultSchema
>;
export type OpenRouterProviderInfoView = z.infer<typeof openRouterProviderInfoSchema>;
export type OpenRouterModelEndpointView = z.infer<typeof openRouterModelEndpointSchema>;

export const antigravityConnectStatusSchema = z.object({
  providerId: z.string(),
  dataDir: z.string(),
  configPath: z.string(),
  enabled: z.boolean(),
  agyMissing: z.boolean(),
  pickerRegistered: z.boolean().optional(),
  nativeProviderPresent: z.boolean().optional(),
  drift: z.string().optional(),
  agy: z
    .object({
      path: z.string(),
      version: z.string().optional(),
      authState: z.enum(["ok", "failed", "unknown"]),
      modelCount: z.number().optional(),
      email: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
});

export type AntigravityConnectStatusView = z.infer<typeof antigravityConnectStatusSchema>;

export const antigravityConnectActionResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  status: antigravityConnectStatusSchema.optional(),
});

export type AntigravityConnectActionResult = z.infer<typeof antigravityConnectActionResultSchema>;

export const antigravityConnectDoctorResultSchema = z.object({
  status: antigravityConnectStatusSchema,
  handshake: z
    .object({
      ok: z.boolean(),
      agentName: z.string().optional(),
      version: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
});

export type AntigravityConnectDoctorResult = z.infer<typeof antigravityConnectDoctorResultSchema>;

export const antigravityLoginStartSchema = z.object({
  sessionId: z.string(),
  authUrl: z.string(),
});

export type AntigravityLoginStartView = z.infer<typeof antigravityLoginStartSchema>;

export const geminiWebStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  profileDir: z.string(),
  proxySetting: z.string(),
  proxyUrl: z.string().nullable(),
  transport: z.enum(["auto", "http", "cdp"]),
  timeoutSeconds: z.number().int(),
  cookiesCached: z.boolean(),
  cdpAlive: z.boolean(),
  loginRunning: z.boolean(),
});

export type GeminiWebStatusView = z.infer<typeof geminiWebStatusSchema>;

export const geminiWebLoginStartSchema = z.object({
  started: z.boolean(),
  profileDir: z.string(),
  proxyUrl: z.string().nullable(),
  message: z.string(),
});

export type GeminiWebLoginStartView = z.infer<typeof geminiWebLoginStartSchema>;

export const autoUpdateStatusSchema = z.object({
  enabled: z.boolean(),
  lastCheckedAt: z.string().nullable(),
  lastResult: z.enum(["updated", "up-to-date", "skipped", "error"]).nullable(),
  lastMessage: z.string().nullable(),
  localSha: z.string().nullable(),
  remoteSha: z.string().nullable(),
});

export type AutoUpdateStatusView = z.infer<typeof autoUpdateStatusSchema>;

export const rpcContract = defineRpcContract({
  get_state: {
    input: z.null(),
    output: pluginStateResponseSchema,
    tags: () => ["state"],
  },
  auto_update_status: {
    input: z.null(),
    output: autoUpdateStatusSchema,
    tags: () => ["state", "auto-update"],
  },
  set_auto_update: {
    input: z.object({
      enabled: z.boolean(),
    }),
    output: autoUpdateStatusSchema,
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
      fallbackBaseUrl: fallbackBaseUrlSchema.optional(),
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
      tokenBudget: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
      voiceModel: z.string().trim().max(200).nullable().optional(),
      voiceFallbackModels: voiceFallbackModelsSchema.optional(),
      voiceLanguage: voiceLanguageInputSchema.optional(),
      voicePrompt: z.string().trim().max(1000).nullable().optional(),
      titleModel: z.string().trim().max(200).nullable().optional(),
      openRouterRouting: openRouterRoutingInputSchema.optional(),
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
      fallbackBaseUrl: fallbackBaseUrlSchema.optional(),
      apiMode: apiModeInputSchema.optional(),
      clientProfile: clientProfileInputSchema.optional(),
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
      tokenBudget: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
      voiceModel: z.string().trim().max(200).nullable().optional(),
      voiceFallbackModels: voiceFallbackModelsSchema.optional(),
      voiceLanguage: voiceLanguageInputSchema.optional(),
      voicePrompt: z.string().trim().max(1000).nullable().optional(),
      titleModel: z.string().trim().max(200).nullable().optional(),
      openRouterRouting: openRouterRoutingInputSchema.optional(),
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
      fallbackBaseUrl: fallbackBaseUrlSchema.optional(),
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
  apply_brand_logos: {
    input: z.null(),
    output: z.object({
      updatedIds: z.array(z.string()),
      providers: z.array(providerViewSchema),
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
  antigravity_usage: {
    input: antigravityUsageInput,
    output: antigravityUsageOutput.nullable(),
  },
  antigravity_connect_status: {
    input: z.null(),
    output: antigravityConnectStatusSchema,
    tags: () => ["state", "antigravity"],
  },
  antigravity_connect_enable: {
    input: z.null(),
    output: antigravityConnectActionResultSchema,
  },
  antigravity_connect_disable: {
    input: z.null(),
    output: antigravityConnectActionResultSchema,
  },
  antigravity_connect_doctor: {
    input: z.null(),
    output: antigravityConnectDoctorResultSchema,
  },
  antigravity_login_start: {
    input: z.null(),
    output: antigravityLoginStartSchema,
  },
  antigravity_login_complete: {
    input: z.object({
      sessionId: z.string().trim().min(1).max(120),
      code: z.string().trim().min(1).max(4000),
    }),
    output: antigravityConnectActionResultSchema,
  },
  antigravity_login_cancel: {
    input: z.object({
      sessionId: z.string().trim().min(1).max(120),
    }),
    output: z.object({ ok: z.boolean() }),
  },
  gemini_web_status: {
    input: z.null(),
    output: geminiWebStatusSchema,
    tags: () => ["state", "gemini-web"],
  },
  gemini_web_login_start: {
    input: z.null(),
    output: geminiWebLoginStartSchema,
  },
  gemini_web_login_cancel: {
    input: z.null(),
    output: z.object({ ok: z.boolean() }),
  },
  gemini_web_stop_daemon: {
    input: z.null(),
    output: z.object({ stopped: z.boolean() }),
  },
  speed_stats: {
    input: z.object({
      threadId: z.string().trim().min(1).max(120),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    output: z.object({
      samples: z.array(speedSampleSchema),
      updatedAt: z.number(),
    }),
    tags: () => ["state", "speed"],
  },
  context_usage: {
    input: z.object({
      threadId: z.string().trim().min(1).max(120),
    }),
    output: z.object({
      used: z.number(),
      size: z.number(),
      providerId: z.string(),
      at: z.number(),
    }).nullable(),
    tags: () => ["state", "context"],
  },
  speed_overview: {
    input: z.null(),
    output: z.object({
      providers: z.array(providerSpeedSummarySchema),
      updatedAt: z.number(),
    }),
    tags: () => ["state", "speed"],
  },
  get_voice_state: {
    input: z.null(),
    output: voiceStateSchema,
    tags: () => ["state", "voice"],
  },
  configure_voice: {
    input: z.object({
      mode: z.enum(["automatic", "off", "service"]).default("service"),
      pluginId: z.string().trim().min(1).optional(),
      serviceId: z.string().trim().min(1).optional(),
      providerId: providerIdSchema.optional(),
      voiceModel: z.string().trim().max(200).nullable().optional(),
      voiceFallbackModels: voiceFallbackModelsSchema.optional(),
      voiceLanguage: voiceLanguageInputSchema.optional(),
      voicePrompt: z.string().trim().max(1000).nullable().optional(),
      enableProvider: z.boolean().optional(),
    }),
    output: z.object({
      voiceState: voiceStateSchema,
      provider: providerViewSchema.nullable(),
    }),
  },
  test_voice: {
    input: z.object({
      providerId: providerIdSchema,
      model: z.string().trim().min(1).max(200).optional(),
      language: voiceLanguageInputSchema.optional(),
      customPrompt: z.string().trim().max(1000).nullable().optional(),
      audioBase64: z.string().min(1).max(16_000_000).optional(),
      mimeType: z.string().trim().max(120).optional(),
      fileName: z.string().trim().max(120).optional(),
      hint: z.string().trim().max(300).optional(),
    }),
    output: testVoiceResultSchema,
  },
  fetch_openrouter_catalog: {
    input: z.object({
      id: providerIdSchema.optional(),
      baseUrl: baseUrlSchema.optional(),
      apiKey: z.string().optional(),
      clearApiKey: z.boolean().optional(),
      proxyId: proxyIdSchema.nullable().optional(),
      requestTimeoutSec: z
        .number()
        .int()
        .min(MIN_REQUEST_TIMEOUT_SEC)
        .max(MAX_REQUEST_TIMEOUT_SEC)
        .optional(),
      model: z.string().trim().max(200).nullable().optional(),
    }),
    output: fetchOpenRouterCatalogResultSchema,
  },
});
