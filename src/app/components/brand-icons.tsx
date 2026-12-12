// TypeScript | src/app/components/brand-icons.tsx | Colored brand marks from provider sites, as app icons and data URIs

import type { ComponentType } from "react";

export interface BrandIconProps {
  className?: string;
}

/** CheapVibeCode mark from https://ru.cheapvibecode.ru/assets/logo-mark.svg. */
const CHEAPVIBECODE_PATH =
  "M6.60699 1.81039H5.6512V3.62079H11.2838V1.81039H10.3281V0H13.1583V1.81039H12.2025V3.62079H14.1234V4.52599H15.0699V5.43118H16.0349V6.33638H17V9.95717H16.0349V10.8624H15.0699V12.6728H14.1234V13.578H11.3395V15.3884H14.1234V16.2936H15.0699V17.1987H17V19H0V17.1987H1.93013V16.2936H2.87664V15.3884H5.66048V13.578H2.87664V12.6728H1.93013V10.8624H0.965066V9.95717H0V6.33638H0.965066V5.43118H1.93013V4.52599H2.87664V3.62079H4.73253V1.81039H3.77675V0H6.60699V1.81039ZM6.09662 10.5241V11.9321H10.9127V10.5241H6.09662ZM3.85098 6.09865V8.79596H6.58843V6.09865H3.85098ZM10.4116 6.09865V8.79596H13.149V6.09865H10.4116Z";
const CHEAPVIBECODE_FILL = "#40FFBC";

/** Xingchi API (星驰API) mark from https://api.xingchiapi.com/logo.svg, background removed. */
const XINGCHI_PATHS = [
  "m19.25 7.65-2.55-3.2a1.33 1.33 0 0 0-1.03-.5H8.58c-.34 0-.67.13-.91.37L4.15 7.65c-.93.88-.6 1.52.65 2.3l9.55 5.97",
  "m4.75 16.35 2.55 3.2c.25.31.63.5 1.03.5h7.09c.34 0 .67-.13.91-.37l3.52-3.33c.93-.88.6-1.52-.65-2.3L9.65 8.08",
];
const XINGCHI_STOPS = ["#79F4BD", "#39D9E7", "#3875F6"];

export function CheapVibeCodeBrandIcon({ className }: BrandIconProps) {
  return (
    <svg
      viewBox="0 0 17 19"
      className={className}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        fill={CHEAPVIBECODE_FILL}
        d={CHEAPVIBECODE_PATH}
      />
    </svg>
  );
}

export function XingchiBrandIcon({ className }: BrandIconProps) {
  return (
    <svg
      viewBox="0 0 512 512"
      className={className}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="bb-xingchi-brand" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop stopColor={XINGCHI_STOPS[0]} />
          <stop offset=".48" stopColor={XINGCHI_STOPS[1]} />
          <stop offset="1" stopColor={XINGCHI_STOPS[2]} />
        </linearGradient>
      </defs>
      <g
        transform="translate(52 52) scale(17)"
        fill="none"
        stroke="url(#bb-xingchi-brand)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.7"
      >
        <path d={XINGCHI_PATHS[0]} />
        <path d={XINGCHI_PATHS[1]} />
      </g>
    </svg>
  );
}

/** Brand mark per provider icon name; these render in color instead of a tinted mask. */
export const BRAND_ICONS: Record<string, ComponentType<BrandIconProps>> = {
  "brand-cheapvibecode": CheapVibeCodeBrandIcon,
  "brand-xingchi": XingchiBrandIcon,
};

/** Same artwork as a data URI, for surfaces bb paints with a CSS mask. */
const BRAND_SVG: Record<string, string> = {
  "brand-cheapvibecode":
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 17 19" fill="none">` +
    `<path fill="${CHEAPVIBECODE_FILL}" fill-rule="evenodd" clip-rule="evenodd" d="${CHEAPVIBECODE_PATH}"/></svg>`,
  "brand-xingchi":
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none"><defs>` +
    `<linearGradient id="x" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">` +
    `<stop stop-color="${XINGCHI_STOPS[0]}"/><stop offset=".48" stop-color="${XINGCHI_STOPS[1]}"/>` +
    `<stop offset="1" stop-color="${XINGCHI_STOPS[2]}"/></linearGradient></defs>` +
    `<g transform="translate(52 52) scale(17)" fill="none" stroke="url(#x)" stroke-linecap="round" ` +
    `stroke-linejoin="round" stroke-width="2.7">` +
    `<path d="${XINGCHI_PATHS[0]}"/><path d="${XINGCHI_PATHS[1]}"/></g></svg>`,
};

export function brandLogoDataUri(name: string): string | null {
  const svg = BRAND_SVG[name];
  if (svg === undefined) return null;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function isBrandIconName(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(BRAND_ICONS, name);
}

/**
 * Icon name for `experimental_Icon`. Brand marks resolve to their registered
 * component; every other name resolves to the plugin's declared SVG icon.
 */
export function iconRef(pluginId: string, name: string): string {
  return isBrandIconName(name) ? name : `${pluginId}/${name}`;
}
