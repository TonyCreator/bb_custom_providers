// TypeScript | src/shared/palette.ts | Provider icon vocabulary, color tint presets, and deterministic color assignment

export const ICON_NAMES = [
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
