// TypeScript | app.tsx | BB frontend entry: nav panel, settings section, brand icons, and colored provider logos

import { definePluginApp } from "@get-bb/plugin-sdk/app";
import {
  AntigravityBrandIcon,
  BRAND_ICONS,
  brandLogoDataUri,
} from "./src/app/components/brand-icons.tsx";
import { MainPanel } from "./src/app/main-panel.tsx";
import { SettingsSection } from "./src/app/settings-section.tsx";

const PLUGIN_ID = "custom-providers";
const ANTIGRAVITY_PROVIDER_IDS = ["acp-antigravity", "acp-antigravity-acp"] as const;
const ANTIGRAVITY_SHARED_ICON_NAMES = [
  `${PLUGIN_ID}/antigravity`,
  "provider-acp/registry-antigravity-acp",
] as const;

interface ProviderBrand {
  id: string;
  iconName: string;
}

function cssRule(selectors: readonly string[], dataUri: string): string {
  return (
    `${selectors.join(",")}{` +
    `mask-image:none!important;-webkit-mask-image:none!important;` +
    `background-color:transparent!important;` +
    `background-image:url("${dataUri}")!important;` +
    `background-position:center!important;background-repeat:no-repeat!important;` +
    `background-size:contain!important;}`
  );
}

/**
 * bb paints every provider logo as a CSS mask filled with the theme color.
 * This style swaps that mask for the brand artwork, so the logo keeps its
 * own colors inside provider pickers and settings rows.
 */
function brandLogoCss(providers: readonly ProviderBrand[]): string {
  const rules: string[] = [];

  for (const iconName of Object.keys(BRAND_ICONS)) {
    const dataUri = brandLogoDataUri(iconName);
    if (dataUri === null) continue;
    rules.push(
      cssRule(
        [
          `[data-plugin-icon-asset*="/icons/${iconName}.svg"]`,
          `[data-icon="${PLUGIN_ID}/${iconName}"]`,
        ],
        dataUri,
      ),
    );
  }

  const antigravityUri = brandLogoDataUri("brand-antigravity");
  if (antigravityUri !== null) {
    rules.push(
      cssRule(
        [
          ...ANTIGRAVITY_PROVIDER_IDS.map(
            (providerId) => `[data-provider-logo*="/providers/${providerId}/logo"]`,
          ),
          `[data-plugin-icon-asset*="/icons/registry-antigravity-acp.svg"]`,
          `[data-plugin-icon-asset*="/icons/antigravity.svg"]`,
          ...ANTIGRAVITY_SHARED_ICON_NAMES.map((name) => `[data-icon="${name}"]`),
        ],
        antigravityUri,
      ),
    );
  }

  for (const provider of providers) {
    const dataUri = brandLogoDataUri(provider.iconName);
    if (dataUri === null) continue;
    rules.push(
      cssRule([`[data-provider-logo*="/providers/${provider.id}/logo"]`], dataUri),
    );
  }
  return rules.join("\n");
}

async function readProviders(): Promise<ProviderBrand[]> {
  const response = await fetch(`/api/v1/plugins/${PLUGIN_ID}/rpc/list_providers`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: "null",
  });
  if (!response.ok) return [];
  const payload = (await response.json()) as {
    result?: { providers?: { id?: unknown; iconName?: unknown }[] };
  };
  const list = payload.result?.providers ?? [];
  const providers: ProviderBrand[] = [];
  for (const entry of list) {
    if (typeof entry.id !== "string" || typeof entry.iconName !== "string") continue;
    providers.push({ id: entry.id, iconName: entry.iconName });
  }
  return providers;
}

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(BRAND_ICONS)) {
    app.experimental_icons.register({ name, component });
  }
  for (const name of ANTIGRAVITY_SHARED_ICON_NAMES) {
    app.experimental_icons.register({ name, component: AntigravityBrandIcon });
  }

  for (const providerId of ANTIGRAVITY_PROVIDER_IDS) {
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId,
      icon: AntigravityBrandIcon,
    });
  }

  app.slots.navPanel({
    id: "providers",
    title: "Custom Providers",
    icon: `${PLUGIN_ID}/cpu`,
    path: "providers",
    component: ({ subPath }) => <MainPanel subPath={subPath} />,
  });

  app.slots.settingsSection({
    id: "custom-providers-settings",
    title: "Custom Providers",
    description: "Управление кастомными LLM-провайдерами, пулом прокси, голосом и Antigravity.",
    component: SettingsSection,
  });

  app.contentScripts.register({
    id: "custom-provider-color-logos",
    mount({ signal }) {
      const style = document.createElement("style");
      style.dataset.customProviderColorLogos = "true";
      document.head.appendChild(style);

      let applied = "";
      let disposed = false;

      const refresh = async () => {
        try {
          const providers = await readProviders();
          if (disposed) return;
          const css = brandLogoCss(providers);
          if (css === applied) return;
          applied = css;
          style.textContent = css;
        } catch {
          // Keep static brand CSS even when the dynamic provider list is unavailable.
          const fallbackCss = brandLogoCss([]);
          if (!disposed && fallbackCss !== applied) {
            applied = fallbackCss;
            style.textContent = fallbackCss;
          }
        }
      };

      void refresh();
      const timer = setInterval(() => void refresh(), 10_000);

      const cleanup = () => {
        disposed = true;
        clearInterval(timer);
        style.remove();
      };
      signal.addEventListener("abort", cleanup, { once: true });
      return cleanup;
    },
  });
});
