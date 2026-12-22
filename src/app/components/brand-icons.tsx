// TypeScript | src/app/components/brand-icons.tsx | Colored brand marks from provider sites, as app icons and data URIs

import { useId, type ComponentType } from "react";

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

/** Google Antigravity mark from https://antigravity.google/favicon.svg, background removed. */
const ANTIGRAVITY_PATH =
  "M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z";
const ANTIGRAVITY_BASE_FILL = "#3186FF";

type AntigravityGlowLayer =
  | {
      kind: "ellipse";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      transform: string;
      fill: string;
      filterX: number;
      filterY: number;
      filterW: number;
      filterH: number;
      blur: number;
    }
  | {
      kind: "path";
      d: string;
      fill: string;
      filterX: number;
      filterY: number;
      filterW: number;
      filterH: number;
      blur: number;
    };

const ANTIGRAVITY_GLOW_LAYERS: readonly AntigravityGlowLayer[] = [
  {
    kind: "ellipse",
    cx: 22.7873,
    cy: 26.8098,
    rx: 22.7873,
    ry: 26.8098,
    transform: "matrix(-0.112784 0.99362 -0.99362 -0.112781 66.2473 -15.5344)",
    fill: "#FFE432",
    filterX: 2.49348,
    filterY: -26.5423,
    filterW: 69.0899,
    filterH: 61.2525,
    blur: 3.89034,
  },
  {
    kind: "ellipse",
    cx: 96.491,
    cy: 35.1231,
    rx: 29.5007,
    ry: 30.1492,
    transform: "rotate(76.9243 96.491 35.1231)",
    fill: "#FC413D",
    filterX: 28.7524,
    filterY: -32.0333,
    filterW: 135.477,
    filterH: 134.313,
    blur: 18.8078,
  },
  {
    kind: "ellipse",
    cx: 9.02988,
    cy: 41.6647,
    rx: 30.832,
    ry: 39.9417,
    transform: "rotate(74.1257 9.02988 41.6647)",
    fill: "#00B95C",
    filterX: -62.2884,
    filterY: -21.9253,
    filterW: 142.637,
    filterH: 127.18,
    blur: 15.9884,
  },
  {
    kind: "ellipse",
    cx: 11.2212,
    cy: 42.8915,
    rx: 30.22,
    ry: 33.2695,
    transform: "rotate(45.6065 11.2212 42.8915)",
    fill: "#00B95C",
    filterX: -52.5697,
    filterY: -20.8346,
    filterW: 127.582,
    filterH: 127.452,
    blur: 15.9884,
  },
  {
    kind: "ellipse",
    cx: 75.7546,
    cy: 104.822,
    rx: 29.0177,
    ry: 27.943,
    transform: "rotate(76.9243 75.7546 104.822)",
    fill: "#3186FF",
    filterX: 17.3619,
    filterY: 45.4646,
    filterW: 116.786,
    filterH: 118.715,
    blur: 15.1937,
  },
  {
    kind: "ellipse",
    cx: 33.5661,
    cy: 35.4043,
    rx: 33.5661,
    ry: 35.4043,
    transform: "matrix(-0.409539 0.912293 -0.912294 -0.409537 101.25 -15.1674)",
    fill: "#FBBC04",
    filterX: -7.44765,
    filterY: -60.4737,
    filterW: 125.303,
    filterH: 122.858,
    blur: 13.7698,
  },
  {
    kind: "path",
    d: "M2.56802 149.695C-15.8116 142.48 15.5987 83.1163 23.4093 63.2203C31.22 43.3244 52.4514 33.0447 70.831 40.26C89.2107 47.4753 110.996 87.2162 103.185 107.112C95.3742 127.008 20.9477 156.91 2.56802 149.695Z",
    fill: "#3186FF",
    filterX: -27.7086,
    filterY: 13.3597,
    filterW: 157.119,
    filterH: 162.029,
    blur: 12.297,
  },
  {
    kind: "path",
    d: "M113.934 75.8079C109.013 81.5509 96.1724 78.6224 85.253 69.2667C74.3335 59.911 69.4704 47.6711 74.391 41.928C79.3116 36.185 92.1525 39.1136 103.072 48.4692C113.991 57.8249 118.855 70.0648 113.934 75.8079Z",
    fill: "#749BFF",
    filterX: 50.4638,
    filterY: 16.981,
    filterW: 87.3973,
    filterH: 83.7738,
    blur: 11.0036,
  },
  {
    kind: "ellipse",
    cx: 92.611,
    cy: 23.7962,
    rx: 44.2411,
    ry: 27.5016,
    transform: "rotate(34.0763 92.611 23.7962)",
    fill: "#FC413D",
    filterX: 34.2604,
    filterY: -28.457,
    filterW: 116.701,
    filterH: 104.506,
    blur: 9.29385,
  },
  {
    kind: "ellipse",
    cx: 23.4949,
    cy: 29.5887,
    rx: 23.7071,
    ry: 13.7869,
    transform: "rotate(112.516 23.4949 29.5887)",
    fill: "#FFEE48",
    filterX: -15.1522,
    filterY: -15.9493,
    filterW: 77.2941,
    filterH: 91.076,
    blur: 11.5027,
  },
];

function buildAntigravitySvgString(): string {
  const layers = ANTIGRAVITY_GLOW_LAYERS.map((layer, idx) => {
    const shape =
      layer.kind === "ellipse"
        ? `<ellipse cx="${layer.cx}" cy="${layer.cy}" rx="${layer.rx}" ry="${layer.ry}" transform="${layer.transform}" fill="${layer.fill}"/>`
        : `<path d="${layer.d}" fill="${layer.fill}"/>`;
    return `<g filter="url(#ag_f${idx})">${shape}</g>`;
  }).join("");
  const filters = ANTIGRAVITY_GLOW_LAYERS.map(
    (layer, idx) =>
      `<filter id="ag_f${idx}" x="${layer.filterX}" y="${layer.filterY}" width="${layer.filterW}" height="${layer.filterH}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${layer.blur}"/></filter>`,
  ).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="9 10 94 94" fill="none">` +
    `<path d="${ANTIGRAVITY_PATH}" fill="${ANTIGRAVITY_BASE_FILL}"/>` +
    `<mask id="ag_m" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="13" y="18" width="85" height="78">` +
    `<path d="${ANTIGRAVITY_PATH}" fill="#FFFFFF"/></mask>` +
    `<g mask="url(#ag_m)">${layers}</g><defs>${filters}</defs></svg>`
  );
}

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
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `bb-xingchi-brand-${uid}`;
  return (
    <svg
      viewBox="0 0 512 512"
      className={className}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop stopColor={XINGCHI_STOPS[0]} />
          <stop offset=".48" stopColor={XINGCHI_STOPS[1]} />
          <stop offset="1" stopColor={XINGCHI_STOPS[2]} />
        </linearGradient>
      </defs>
      <g
        transform="translate(52 52) scale(17)"
        fill="none"
        stroke={`url(#${gradId})`}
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

export function AntigravityBrandIcon({ className }: BrandIconProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const maskId = `bb-ag-m-${uid}`;
  return (
    <svg
      viewBox="9 10 94 94"
      className={className}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ANTIGRAVITY_PATH} fill={ANTIGRAVITY_BASE_FILL} />
      <mask
        id={maskId}
        style={{ maskType: "alpha" }}
        maskUnits="userSpaceOnUse"
        x={13}
        y={18}
        width={85}
        height={78}
      >
        <path d={ANTIGRAVITY_PATH} fill="#FFFFFF" />
      </mask>
      <g mask={`url(#${maskId})`}>
        {ANTIGRAVITY_GLOW_LAYERS.map((layer, idx) => (
          <g key={idx} filter={`url(#bb-ag-f${idx}-${uid})`}>
            {layer.kind === "ellipse" ? (
              <ellipse
                cx={layer.cx}
                cy={layer.cy}
                rx={layer.rx}
                ry={layer.ry}
                transform={layer.transform}
                fill={layer.fill}
              />
            ) : (
              <path d={layer.d} fill={layer.fill} />
            )}
          </g>
        ))}
      </g>
      <defs>
        {ANTIGRAVITY_GLOW_LAYERS.map((layer, idx) => (
          <filter
            key={idx}
            id={`bb-ag-f${idx}-${uid}`}
            x={layer.filterX}
            y={layer.filterY}
            width={layer.filterW}
            height={layer.filterH}
            filterUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur stdDeviation={layer.blur} />
          </filter>
        ))}
      </defs>
    </svg>
  );
}

/** Brand mark per provider icon name; these render in color instead of a tinted mask. */
export const BRAND_ICONS: Record<string, ComponentType<BrandIconProps>> = {
  "brand-cheapvibecode": CheapVibeCodeBrandIcon,
  "brand-xingchi": XingchiBrandIcon,
  "brand-antigravity": AntigravityBrandIcon,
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
  "brand-antigravity": buildAntigravitySvgString(),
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
