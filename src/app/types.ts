// TypeScript | src/app/types.ts | Type-only RPC contract and UI view aliases for React frontend

import type {
  LinkedProviderSummary,
  PluginStateResponse,
  ProviderView,
  ProxyView,
  TestProviderResult,
  TestProxyResult,
  rpcContract,
} from "../server/rpc-contract.ts";
import type {
  ColorPreset,
  ColorPresetId,
  IconTint,
  ProviderIconName,
} from "../shared/palette.ts";
import type { ApiMode, ClientProfile, ProviderRouting } from "../shared/schemas.ts";

export type CustomProvidersRpcContract = typeof rpcContract;

export type {
  ApiMode,
  ClientProfile,
  ColorPreset,
  ColorPresetId,
  IconTint,
  LinkedProviderSummary,
  PluginStateResponse,
  ProviderIconName,
  ProviderRouting,
  ProviderView,
  ProxyView,
  TestProviderResult,
  TestProxyResult,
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
