import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { buildProviderDeclaration } from "../src/server/provider-registry.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import { storedProviderConfigSchema } from "../src/shared/schemas.ts";

const provider = storedProviderConfigSchema.parse({
  id: "logo-test",
  displayName: "Logo test",
  baseUrl: "https://example.com/v1",
  proxyId: null,
  defaultModel: null,
  requestTimeoutSec: 120,
  enabled: true,
  iconName: "cpu",
  iconColorId: "blue",
  verification: {
    status: "unverified", testedAt: null, latencyMs: null,
    modelCount: null, error: null, cachedModels: [],
  },
  createdAt: "2026-12-07T00:00:00Z",
  updatedAt: "2026-12-07T00:00:00Z",
});

describe("company logos", () => {
  for (const iconName of ["brand-cheapvibecode", "brand-xingchi", "brand-antigravity"] as const) {
    it(`${iconName} preserves company colors without changing provider routing`, () => {
      const branded = buildProviderDeclaration("custom-providers", { ...provider, iconName });
      const generic = buildProviderDeclaration("custom-providers", provider);
      assert.equal(branded.icon, `custom-providers/${iconName}`);
      assert.equal(branded.strings?.iconTint, undefined);
      assert.ok(generic.strings?.iconTint);
      assert.deepEqual(branded.experimental_bridgeOptions, generic.experimental_bridgeOptions);
      assert.equal(branded.id, generic.id);
    });
  }

  it("packages every selectable icon as a local SVG", () => {
    const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    for (const name of ICON_NAMES) {
      const path = manifest.bb.branding.experimental_icons[name];
      assert.equal(typeof path, "string");
      const svg = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
      assert.match(svg, /<svg\b/);
      assert.doesNotMatch(svg, /<script\b|<style\b|\bonload\s*=/i);
    }
  });
});
