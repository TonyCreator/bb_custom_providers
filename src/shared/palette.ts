// TypeScript | src/shared/palette.ts | Provider icon vocabulary, color tint presets, and deterministic color assignment

export const GENERIC_ICON_NAMES = [
  "cpu",
  "spark",
  "globe",
  "bolt",
  "cube",
  "terminal",
  "layers",
  "orbit",
  "brand-cheapvibecode",
  "brand-xingchi",
  "brand-antigravity",
] as const;

export type GenericIconName = (typeof GENERIC_ICON_NAMES)[number];

export const BRAND_ICON_NAMES = [
  "openrouter",
  "cheapvibecode",
  "omniroute",
  "hcnsec",
] as const;

export type BrandIconName = (typeof BRAND_ICON_NAMES)[number];

export const ICON_NAMES = [
  ...GENERIC_ICON_NAMES,
  ...BRAND_ICON_NAMES,
] as const;

export type ProviderIconName = (typeof ICON_NAMES)[number];

export const DEFAULT_ICON_NAME: ProviderIconName = "cpu";

export interface IconTint {
  light: string;
  dark: string;
}

export const NEUTRAL_ICON_TINT: IconTint = {
  light: "#64748B",
  dark: "#94A3B8",
};

export const COLOR_PRESET_IDS = [
  "emerald",
  "blue",
  "violet",
  "amber",
  "rose",
  "cyan",
  "orange",
  "teal",
] as const;

export type ColorPresetId = (typeof COLOR_PRESET_IDS)[number];

export interface ColorPreset {
  id: ColorPresetId;
  label: string;
  tint: IconTint;
}

export const COLOR_PALETTE: readonly ColorPreset[] = [
  { id: "emerald", label: "Изумрудный", tint: { light: "#059669", dark: "#34D399" } },
  { id: "blue", label: "Синий", tint: { light: "#2563EB", dark: "#60A5FA" } },
  { id: "violet", label: "Фиолетовый", tint: { light: "#7C3AED", dark: "#A78BFA" } },
  { id: "amber", label: "Янтарный", tint: { light: "#D97706", dark: "#FBBF24" } },
  { id: "rose", label: "Малиновый", tint: { light: "#E11D48", dark: "#FB7185" } },
  { id: "cyan", label: "Лазурный", tint: { light: "#0891B2", dark: "#22D3EE" } },
  { id: "orange", label: "Оранжевый", tint: { light: "#EA580C", dark: "#FB923C" } },
  { id: "teal", label: "Бирюзовый", tint: { light: "#0D9488", dark: "#2DD4BF" } },
];

const COLOR_MAP = new Map<ColorPresetId, ColorPreset>(
  COLOR_PALETTE.map((preset) => [preset.id, preset]),
);

export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function pickAutoColorId(
  providerId: string,
  usedColorIds: Iterable<ColorPresetId | null | undefined>,
): ColorPresetId {
  const used = new Set<ColorPresetId>();
  for (const id of usedColorIds) {
    if (id) used.add(id);
  }

  const start = fnv1a32(providerId) % COLOR_PALETTE.length;
  for (let offset = 0; offset < COLOR_PALETTE.length; offset += 1) {
    const candidate = COLOR_PALETTE[(start + offset) % COLOR_PALETTE.length]!;
    if (!used.has(candidate.id)) {
      return candidate.id;
    }
  }
  return COLOR_PALETTE[start]!.id;
}

export function getColorPresetById(colorId: ColorPresetId | null | undefined): ColorPreset | null {
  if (!colorId) return null;
  return COLOR_MAP.get(colorId) ?? null;
}

export function resolveEffectiveIconTint(provider: {
  iconColorId: ColorPresetId | null | undefined;
}): IconTint {
  const preset = getColorPresetById(provider.iconColorId);
  return preset ? { ...preset.tint } : { ...NEUTRAL_ICON_TINT };
}

export interface BrandLogoMeta {
  id: BrandIconName;
  label: string;
  colorId: ColorPresetId;
  hosts: readonly string[];
  ports?: readonly number[];
  nameMatches: readonly string[];
}

export const BRAND_LOGOS: readonly BrandLogoMeta[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    colorId: "violet",
    hosts: ["openrouter.ai"],
    nameMatches: ["openrouter"],
  },
  {
    id: "cheapvibecode",
    label: "CheapVibeCode",
    colorId: "emerald",
    hosts: ["cheapvibecode.ru"],
    nameMatches: ["cheapvibecode"],
  },
  {
    id: "omniroute",
    label: "OmniRoute",
    colorId: "rose",
    hosts: [],
    ports: [20128],
    nameMatches: ["omniroute"],
  },
  {
    id: "hcnsec",
    label: "HCNSEC",
    colorId: "cyan",
    hosts: ["hcnsec.cn"],
    nameMatches: ["hcnsec"],
  },
];

const BRAND_LOGO_MAP = new Map<BrandIconName, BrandLogoMeta>(
  BRAND_LOGOS.map((brand) => [brand.id, brand]),
);
const GENERIC_ICON_SET = new Set<string>(GENERIC_ICON_NAMES);
const BRAND_ICON_SET = new Set<string>(BRAND_ICON_NAMES);

export function isGenericIconName(iconName: string): iconName is GenericIconName {
  return GENERIC_ICON_SET.has(iconName);
}

export function isBrandIconName(iconName: string): iconName is BrandIconName {
  return BRAND_ICON_SET.has(iconName);
}

export function getBrandLogoByIconName(
  iconName: string | null | undefined,
): BrandLogoMeta | null {
  if (!iconName || !isBrandIconName(iconName)) return null;
  return BRAND_LOGO_MAP.get(iconName) ?? null;
}

function normalizeMatchText(value: string | null | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isLocalhostName(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

export function detectBrandLogo(provider: {
  id?: string | null;
  displayName?: string | null;
  baseUrl?: string | null;
}): BrandLogoMeta | null {
  if (provider.baseUrl) {
    try {
      const parsed = new URL(provider.baseUrl);
      const hostname = parsed.hostname.toLowerCase();
      const portNum = parsed.port ? Number(parsed.port) : null;
      for (const brand of BRAND_LOGOS) {
        if (
          brand.hosts.some(
            (host) => hostname === host || hostname.endsWith(`.${host}`),
          )
        ) {
          return brand;
        }
        if (
          portNum !== null &&
          isLocalhostName(hostname) &&
          brand.ports?.includes(portNum)
        ) {
          return brand;
        }
      }
    } catch {
      // Ignore malformed URLs and fall back to name/id matching.
    }
  }

  const normalizedId = normalizeMatchText(provider.id);
  const normalizedName = normalizeMatchText(provider.displayName);
  for (const brand of BRAND_LOGOS) {
    if (
      brand.nameMatches.some(
        (needle) =>
          (normalizedId && normalizedId.includes(needle)) ||
          (normalizedName && normalizedName.includes(needle)),
      )
    ) {
      return brand;
    }
  }

  return null;
}
