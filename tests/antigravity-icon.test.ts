// TypeScript | tests/antigravity-icon.test.ts | Verifies Antigravity colored brand icon registrations, CSS overrides, and SVG uniqueness

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import plugin from "../server.ts";
import type { ProviderView } from "../src/server/rpc-contract.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";

interface RecordedApp {
  icons: Array<{ name: string; component: React.ComponentType<{ className?: string }> }>;
  providerIcons: Array<{
    providerKind?: "agent" | "machine" | "environment";
    providerId: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
  navPanels: Array<{ id: string; component: React.ComponentType<{ subPath?: string }> }>;
  settingsSections: Array<{ id: string; component: React.ComponentType }>;
  contentScripts: Array<{ id: string; mount: (ctx: { signal: AbortSignal }) => (() => void) | void }>;
}

async function loadBuiltAppBundle(): Promise<RecordedApp> {
  const root = path.resolve(import.meta.dirname, "..");
  const distApp = path.join(root, "dist", "app.js");
  assert.equal(fs.existsSync(distApp), true, `Expected built frontend bundle at ${distApp}`);

  const recorded: RecordedApp = {
    icons: [],
    providerIcons: [],
    navPanels: [],
    settingsSections: [],
    contentScripts: [],
  };

  const g = globalThis as Record<string, unknown>;
  const prevRuntime = g.__bbPluginRuntime;
  g.__bbPluginRuntime = {
    react: React,
    jsxRuntime,
    sonner: {
      toast: {
        success: () => undefined,
        error: () => undefined,
      },
    },
    pluginSdkApp: {
      definePluginApp: (setup: (app: unknown) => void) => setup,
      experimental_Icon: ({ name, className }: { name: string; className?: string }) =>
        React.createElement("span", { "data-icon": name, className }),
      useBbNavigate: () => ({ toPluginPanel: () => true }),
      useRealtime: () => undefined,
      useRealtimeConnectionState: () => "connected",
      useRpc: () => ({ call: async () => null }),
      useComposer: () => ({ scope: { kind: "new-thread", projectId: null } }),
      useSdk: () => ({}),
      experimental_useThread: () => ({ thread: null }),
    },
  };

  try {
    const mod = (await import(`${pathToFileURL(distApp).href}?t=${Date.now()}`)) as {
      default: (app: unknown) => void;
    };
    mod.default({
      experimental_icons: {
        register(entry: { name: string; component: React.ComponentType<{ className?: string }> }) {
          recorded.icons.push(entry);
        },
      },
      slots: {
        experimental_providerIcon(entry: {
          providerKind?: "agent" | "machine" | "environment";
          providerId: string;
          icon: React.ComponentType<{ className?: string }>;
        }) {
          recorded.providerIcons.push(entry);
        },
        navPanel(entry: { id: string; component: React.ComponentType<{ subPath?: string }> }) {
          recorded.navPanels.push(entry);
        },
        settingsSection(entry: { id: string; component: React.ComponentType }) {
          recorded.settingsSections.push(entry);
        },
      },
      contentScripts: {
        register(entry: { id: string; mount: (ctx: { signal: AbortSignal }) => (() => void) | void }) {
          recorded.contentScripts.push(entry);
        },
      },
    });
    return recorded;
  } finally {
    if (prevRuntime === undefined) {
      delete g.__bbPluginRuntime;
    } else {
      g.__bbPluginRuntime = prevRuntime;
    }
  }
}

describe("Antigravity colored icon integration", () => {
  it("auto-assigns brand-antigravity when creating a custom Antigravity provider", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-agy-icon-test-"));
    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });

    try {
      await plugin(bb);
      const created = (await harness.callRpc("create_provider", {
        displayName: "Antigravity Proxy",
        baseUrl: "http://127.0.0.1:8045/v1",
      })) as { provider: ProviderView };

      assert.equal(created.provider.iconName, "brand-antigravity");
      const reg = harness.registrations.providerRegistrations.find(
        (entry) => entry.id === created.provider.id,
      );
      assert.equal(reg?.icon, "custom-providers/brand-antigravity");
      assert.equal(reg?.strings?.iconTint, undefined);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("registers colored Antigravity icons across providerIcon, shared icons, and CSS content script", async () => {
    const recorded = await loadBuiltAppBundle();

    for (const providerId of ["acp-antigravity", "acp-antigravity-acp"]) {
      const reg = recorded.providerIcons.find(
        (entry) => entry.providerKind === "agent" && entry.providerId === providerId,
      );
      assert.ok(reg, `Missing experimental_providerIcon registration for ${providerId}`);
    }

    for (const iconName of [
      "brand-antigravity",
      "custom-providers/antigravity",
      "provider-acp/registry-antigravity-acp",
    ]) {
      const reg = recorded.icons.find((entry) => entry.name === iconName);
      assert.ok(reg, `Missing experimental_icons registration for ${iconName}`);
    }

    const agIcon = recorded.providerIcons.find(
      (entry) => entry.providerKind === "agent" && entry.providerId === "acp-antigravity",
    )!.icon;

    // Rendering two instances produces unique mask/filter IDs and preserves official Google brand colors.
    const html = renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(agIcon, { className: "size-3.5" }),
        React.createElement(agIcon, { className: "size-5" }),
      ),
    );
    assert.match(html, /#3186FF/);
    assert.match(html, /#FC413D/);
    assert.match(html, /#00B95C/);
    assert.match(html, /#FFE432/);
    assert.match(html, /mask-type:alpha/);
    assert.doesNotMatch(html, /#FFFFFF" \/>|<circle/);

    const maskIds = [...html.matchAll(/<mask id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(maskIds.length, 2);
    assert.notEqual(maskIds[0], maskIds[1]);

    // Verify Custom Providers UI surfaces (panel Antigravity tab and Settings shortcut) reference brand-antigravity.
    const navPanel = recorded.navPanels.find((entry) => entry.id === "providers");
    assert.ok(navPanel, "Missing providers navPanel");
    const panelHtml = renderToStaticMarkup(React.createElement(navPanel.component, { subPath: "antigravity" }));
    assert.match(panelHtml, /data-icon="brand-antigravity"/);

    const settings = recorded.settingsSections.find((entry) => entry.id === "custom-providers-settings");
    assert.ok(settings, "Missing custom-providers-settings section");
    const settingsHtml = renderToStaticMarkup(React.createElement(settings.component));
    assert.match(settingsHtml, /data-icon="brand-antigravity"/);

    // Verify the content script injects data-URI brand CSS for acp-antigravity & registry assets.
    const contentScript = recorded.contentScripts.find(
      (entry) => entry.id === "custom-provider-color-logos",
    );
    assert.ok(contentScript, "Missing custom-provider-color-logos content script");

    const appended: Array<{ dataset: Record<string, string>; textContent: string; remove: () => void }> = [];
    const g = globalThis as Record<string, unknown>;
    const prevDocument = g.document;
    const prevFetch = g.fetch;
    const controller = new AbortController();

    g.document = {
      createElement: () => ({
        dataset: {} as Record<string, string>,
        textContent: "",
        remove() {},
      }),
      head: {
        appendChild(node: { dataset: Record<string, string>; textContent: string; remove: () => void }) {
          appended.push(node);
        },
      },
    };
    g.fetch = async () => ({
      ok: true,
      json: async () => ({
        result: {
          providers: [{ id: "antigravity-proxy", iconName: "brand-antigravity" }],
        },
      }),
    });

    try {
      const cleanup = contentScript.mount({ signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(appended.length, 1);
      const css = appended[0]!.textContent;
      assert.match(css, /\/providers\/acp-antigravity\/logo/);
      assert.match(css, /\/providers\/antigravity-proxy\/logo/);
      assert.match(css, /\/icons\/brand-antigravity\.svg/);
      assert.match(css, /\/icons\/registry-antigravity-acp\.svg/);
      assert.match(css, /data:image\/svg\+xml;utf8,/);
      if (typeof cleanup === "function") cleanup();
      controller.abort();
    } finally {
      if (prevDocument === undefined) delete g.document;
      else g.document = prevDocument;
      if (prevFetch === undefined) delete g.fetch;
      else g.fetch = prevFetch;
    }
  });
});
