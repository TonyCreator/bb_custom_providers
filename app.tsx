// TypeScript | app.tsx | BB frontend entry: nav panel, settings section, composer status, brand icons, and colored provider logos

import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { BRAND_ICONS, brandLogoDataUri } from "./src/app/components/brand-icons.tsx";
import { ComposerStatus } from "./src/app/components/composer-status.tsx";
import { MainPanel } from "./src/app/main-panel.tsx";
import { SettingsSection } from "./src/app/settings-section.tsx";

const PLUGIN_ID = "custom-providers";

interface ProviderBrand {
  id: string;
  iconName: string;
}

/**
 * bb paints every provider logo as a CSS mask filled with the theme color.
 * This style swaps that mask for the brand artwork, so the logo keeps its
 * own colors inside provider pickers and settings rows.
 */
function brandLogoCss(providers: readonly ProviderBrand[]): string {
  const rules: string[] = [];
  for (const provider of providers) {
    const dataUri = brandLogoDataUri(provider.iconName);
    if (dataUri === null) continue;
    const selectors = [
      `[data-provider-logo*="/providers/${provider.id}/logo"]`,
      `[data-plugin-icon-asset*="/icons/${provider.iconName}.svg"]`,
      `[data-icon="${PLUGIN_ID}/${provider.iconName}"]`,
    ];
    rules.push(
      `${selectors.join(",")}{` +
        `mask-image:none!important;-webkit-mask-image:none!important;` +
        `background-color:transparent!important;` +
        `background-image:url("${dataUri}")!important;` +
        `background-position:center!important;background-repeat:no-repeat!important;` +
        `background-size:contain!important;}`,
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

  // Rate of the last request and the session's context fill, in the composer's
  // action row right before the voice, stop and send controls.
  app.composer.customize({
    id: "speed-context",
    scopes: ["thread"],
    actions: [{ id: "status", component: ComposerStatus }],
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
          // Keep the host's masked logos when the provider list is unavailable.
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
