// TypeScript | src/app/types.ts | Type-only RPC contract and UI view aliases for React frontend

import type {
  AntigravityConnectActionResult,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
  AntigravityLoginStartView,
  AutoUpdateStatusView,
  FallbackEndpointCheck,
  FetchOpenRouterCatalogResult,
  GeminiWebLoginStartView,
  GeminiWebStatusView,
  LinkedProviderSummary,
  OpenRouterModelEndpointView,
  OpenRouterProviderInfoView,
  PluginStateResponse,
  ProviderSpeedSummary,
  ProviderView,
  ProxyView,
  SpeedSampleView,
  TestProviderResult,
  TestProxyResult,
  TestVoiceResult,
  UsageWindowView,
  VoiceStateView,
  rpcContract,
} from "../server/rpc-contract.ts";
import type {
  ColorPreset,
  ColorPresetId,
  IconTint,
  ProviderIconName,
} from "../shared/palette.ts";
import type {
  ApiMode,
  ClientProfile,
  OpenRouterDataCollection,
  OpenRouterRouting,
  OpenRouterRoutingMode,
  OpenRouterSortId,
  ProviderRouting,
  VoiceLanguage,
} from "../shared/schemas.ts";

export type CustomProvidersRpcContract = typeof rpcContract;

export type {
  AntigravityConnectActionResult,
  AntigravityConnectDoctorResult,
  AntigravityConnectStatusView,
  AntigravityLoginStartView,
  ApiMode,
  AutoUpdateStatusView,
  ClientProfile,
  ColorPreset,
  ColorPresetId,
  FallbackEndpointCheck,
  FetchOpenRouterCatalogResult,
  GeminiWebLoginStartView,
  GeminiWebStatusView,
  IconTint,
  LinkedProviderSummary,
  OpenRouterDataCollection,
  OpenRouterModelEndpointView,
  OpenRouterProviderInfoView,
  OpenRouterRouting,
  OpenRouterRoutingMode,
  OpenRouterSortId,
  PluginStateResponse,
  ProviderIconName,
  ProviderRouting,
  ProviderSpeedSummary,
  ProviderView,
  ProxyView,
  SpeedSampleView,
  TestProviderResult,
  TestProxyResult,
  TestVoiceResult,
  UsageWindowView,
  VoiceLanguage,
  VoiceStateView,
};

export function useIsDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.classList.contains("dark")) return true;
  if (document.documentElement.classList.contains("light")) return false;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

export function resolveThemeTint(tint: IconTint, isDark: boolean): string {
  return isDark ? tint.dark : tint.light;
}
