// TypeScript | src/app/components/icon-picker.tsx | Modal picker for provider SVG icon and light/dark iconTint color

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import {
  detectBrandLogo,
  getBrandLogoByIconName,
  isBrandIconName,
} from "../../shared/palette.ts";
import {
  resolveThemeTint,
  useIsDarkTheme,
  type ColorPreset,
  type ColorPresetId,
  type ProviderIconName,
  type ProviderView,
} from "../types.ts";
import { iconRef } from "./brand-icons.tsx";

export interface IconPickerProps {
  pluginId: string;
  provider: ProviderView;
  icons: readonly ProviderIconName[];
  palette: readonly ColorPreset[];
  saving: boolean;
  onSave: (iconName: ProviderIconName, iconColorId: ColorPresetId) => Promise<void> | void;
  onClose: () => void;
}

export function IconPicker({
  pluginId,
  provider,
  icons,
  palette,
  saving,
  onSave,
  onClose,
}: IconPickerProps) {
  const isDark = useIsDarkTheme();
  const detectedBrand = detectBrandLogo(provider);
  const [selectedIcon, setSelectedIcon] = useState<ProviderIconName>(provider.iconName);
  const [selectedColor, setSelectedColor] = useState<ColorPresetId>(
    provider.iconColorId ?? detectedBrand?.colorId ?? palette[0]?.id ?? "emerald",
  );

  const brandIcons = icons.filter((name) => isBrandIconName(name));
  const genericIcons = icons.filter((name) => !isBrandIconName(name));
  const selectedBrand = getBrandLogoByIconName(selectedIcon);
  const selectedIconLabel = selectedBrand?.label ?? selectedIcon;
  const activePreset = palette.find((c) => c.id === selectedColor) ?? palette[0];
  const previewTint = activePreset?.tint ?? provider.iconTint;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Выбор иконки и цвета провайдера"
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-foreground shadow-lg">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">Иконка и цвет</h3>
            <p className="text-xs text-muted-foreground">{provider.displayName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Закрыть"
          >
            ✕
          </button>
        </div>

        <div className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background"
              style={{ color: resolveThemeTint(previewTint, isDark) }}
            >
              <BbIcon
                name={iconRef(pluginId, selectedIcon)}
                className="h-5 w-5"
                aria-hidden="true"
              />
            </div>
            <div>
              <div className="text-sm font-medium">{provider.displayName}</div>
              <div className="text-xs text-muted-foreground">
                {activePreset?.label ?? selectedColor} · {selectedIconLabel}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <span
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-white"
              style={{ color: previewTint.light }}
              title="Светлая тема"
            >
              <BbIcon
                name={iconRef(pluginId, selectedIcon)}
                className="h-3.5 w-3.5"
                aria-hidden="true"
              />
            </span>
            <span
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-zinc-900"
              style={{ color: previewTint.dark }}
              title="Тёмная тема"
            >
              <BbIcon
                name={iconRef(pluginId, selectedIcon)}
                className="h-3.5 w-3.5"
                aria-hidden="true"
              />
            </span>
          </div>
        </div>

        {brandIcons.length > 0 && (
          <div className="mb-4">
            <div className="mb-2 text-xs font-medium text-muted-foreground">Логотипы компаний</div>
            <div className="grid grid-cols-4 gap-2">
              {brandIcons.map((iconName) => {
                const active = iconName === selectedIcon;
                const brand = getBrandLogoByIconName(iconName);
                const label = brand?.label ?? iconName;
                return (
                  <button
                    key={iconName}
                    type="button"
                    onClick={() => {
                      setSelectedIcon(iconName);
                      if (provider.iconColorId === null && brand) {
                        setSelectedColor(brand.colorId);
                      }
                    }}
                    className={`flex flex-col items-center gap-1 rounded-lg border px-2 py-2 text-xs transition-colors ${
                      active
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    <span style={{ color: resolveThemeTint(previewTint, isDark) }}>
                      <BbIcon
                        name={`${pluginId}/${iconName}`}
                        className="h-4 w-4"
                        aria-hidden="true"
                      />
                    </span>
                    <span className="max-w-full truncate text-[11px]">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mb-4">
          <div className="mb-2 text-xs font-medium text-muted-foreground">Символы</div>
          <div className="grid grid-cols-4 gap-2">
            {genericIcons.map((iconName) => {
              const active = iconName === selectedIcon;
              return (
                <button
                  key={iconName}
                  type="button"
                  onClick={() => setSelectedIcon(iconName)}
                  className={`flex flex-col items-center gap-1 rounded-lg border px-2 py-2 text-xs transition-colors ${
                    active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <span style={{ color: resolveThemeTint(previewTint, isDark) }}>
                    <BbIcon
                      name={iconRef(pluginId, iconName)}
                      className="h-4 w-4"
                      aria-hidden="true"
                    />
                  </span>
                  <span className="truncate text-[11px]">{iconName}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="mb-5">
          <div className="mb-2 text-xs font-medium text-muted-foreground">Цвет</div>
          <div className="grid grid-cols-4 gap-2">
            {palette.map((preset) => {
              const active = preset.id === selectedColor;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setSelectedColor(preset.id)}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                    active
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 shrink-0 rounded-full border border-black/10"
                    style={{ backgroundColor: resolveThemeTint(preset.tint, isDark) }}
                  />
                  <span className="truncate">{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onSave(selectedIcon, selectedColor)}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Сохранение..." : "Применить"}
          </button>
        </div>
      </div>
    </div>
  );
}
