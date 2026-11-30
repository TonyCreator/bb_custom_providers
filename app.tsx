// TypeScript | app.tsx | BB frontend entry registering navPanel and settingsSection for Custom Providers

import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { MainPanel } from "./src/app/main-panel.tsx";
import { SettingsSection } from "./src/app/settings-section.tsx";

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
});
