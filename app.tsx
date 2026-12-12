// TypeScript | app.tsx | BB frontend entry registering navPanel, settingsSection and the composer status action for Custom Providers

import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { MainPanel } from "./src/app/main-panel.tsx";
import { SettingsSection } from "./src/app/settings-section.tsx";
import { ComposerStatus } from "./src/app/components/composer-status.tsx";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "providers",
    title: "Custom Providers",
    icon: "custom-providers/cpu",
    path: "providers",
    component: ({ subPath }) => <MainPanel subPath={subPath} />,
  });

  app.slots.settingsSection({
    id: "custom-providers-settings",
    title: "Custom Providers",
    description: "Управление кастомными LLM-провайдерами и пулом прокси-серверов.",
    component: SettingsSection,
  });

  // Rate of the last request and the session's context fill, in the composer's
  // action row right before the voice, stop and send controls.
  app.composer.customize({
    id: "speed-context",
    scopes: ["thread"],
    actions: [{ id: "status", component: ComposerStatus }],
  });
});
