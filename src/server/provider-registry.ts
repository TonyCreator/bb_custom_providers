// TypeScript | src/server/provider-registry.ts | Dynamic bb.providers.register/dispose lifecycle and BB ID collision checks

import type {
  BbPluginApi,
  PluginProviderDeclaration,
  PluginProviderFallbackModel,
} from "@get-bb/plugin-sdk";
import { requestMetricsSchema } from "../shared/request-metrics.ts";
import { resolveEffectiveIconTint } from "../shared/palette.ts";
import type { StoredProviderConfig } from "../shared/schemas.ts";

const REASONING_EFFORTS: PluginProviderFallbackModel["supportedReasoningEfforts"] = [
  { reasoningEffort: "low", label: "Low", description: "Fast responses with light reasoning." },
  { reasoningEffort: "medium", label: "Medium", description: "Balanced speed and reasoning depth." },
  { reasoningEffort: "high", label: "High", description: "Deeper reasoning for complex tasks." },
];

/**
 * Coarse provider-wide reasoning ladder advertised to BB. BB validates every
 * thread's reasoning level against this list, so it must cover every level the
 * bridge may report per model (none, low, medium, high, xhigh, ultracode, max,
 * ultra). Per-model `supportedReasoningEfforts` still narrows the composer
 * picker for each model.
 */
const PROVIDER_REASONING_LEVELS = [
  { id: "none", label: "None" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "ultracode", label: "Ultracode" },
  { id: "max", label: "Max" },
  { id: "ultra", label: "Ultra" },
] as const satisfies NonNullable<PluginProviderDeclaration["reasoningLevels"]>;

export function buildProviderDeclaration(
  pluginId: string,
  provider: StoredProviderConfig,
): PluginProviderDeclaration {
  const iconTint = resolveEffectiveIconTint(provider);
  const fallbackModels: PluginProviderFallbackModel[] = provider.defaultModel
    ? [
        {
          id: provider.defaultModel,
          displayName: provider.defaultModel,
          description: `Configured default model for ${provider.displayName}`,
          supportedReasoningEfforts: REASONING_EFFORTS,
          defaultReasoningEffort: "medium",
          isDefault: true,
        },
      ]
    : [];

  return {
    id: provider.id,
    displayName: provider.displayName,
    family: pluginId,
    icon: `${pluginId}/${provider.iconName}`,
    strings: {
      signInHint: `Configure endpoint and API key for "${provider.displayName}" in Custom Providers.`,
      expiredHint: `API key for "${provider.displayName}" was rejected (401/403). Update it in Custom Providers.`,
      installUrl: provider.baseUrl,
      planModeCopy: `${provider.displayName} will plan without modifying files or running mutating commands.`,
      ...(provider.iconName.startsWith("brand-") ? {} : { iconTint }),
    },
    experimental_bridgeOptions: {
      providerId: provider.id,
    },
    experimental_visibility: "always",
    maintenance: {
      health: false,
      // The bridge answers provider/usage from captured rate-limit headers, so
      // bb's Provider usage card can list this provider's quota windows.
      usage: true,
      installation: false,
    },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      fork: "tip",
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["accept-edits", "full"],
      reasoningLevels: PROVIDER_REASONING_LEVELS.map((level) => level.id),
    },
    reasoningLevels: PROVIDER_REASONING_LEVELS.map((level) => ({ ...level })),
    composerActions: ["plan"],
    completedTurnDisplay: "collapse",
    extensionKinds: { "request-metrics": { state: requestMetricsSchema } },
    models: {
      scope: "host",
      fallback: fallbackModels,
    },
    deriveProviderOptions(ctx) {
      return {
        providerId: provider.id,
        plan: ctx.promptMode === "plan",
      };
    },
  };
}

export class ProviderRegistryManager {
  private readonly bb: BbPluginApi;
  private readonly active = new Map<string, { dispose(): void }>();
  private readonly errors = new Map<string, string>();

  constructor(bb: BbPluginApi) {
    this.bb = bb;
  }

  async checkExternalCollision(
    providerId: string,
    ownProviderIds: ReadonlySet<string>,
  ): Promise<string | null> {
    if (ownProviderIds.has(providerId)) {
      return null;
    }

    try {
      const catalog = await this.bb.sdk.providers.catalog();
      const match = catalog.find((entry) => entry.id === providerId);
      if (match) {
        return `Provider ID "${providerId}" is already registered in BB by "${match.displayName || match.id}". Choose a different ID.`;
      }
      return null;
    } catch {
      try {
        const list = await this.bb.sdk.providers.list();
        const match = list.find((entry) => entry.id === providerId);
        if (match) {
          return `Provider ID "${providerId}" is already registered in BB by "${match.displayName || match.id}". Choose a different ID.`;
        }
      } catch {
        // Fallback when SDK provider listing is unavailable; register() enforces uniqueness authoritatively.
      }
      return null;
    }
  }

  getRegistrationError(providerId: string): string | null {
    return this.errors.get(providerId) ?? null;
  }

  disposeProvider(providerId: string): void {
    const existing = this.active.get(providerId);
    if (existing) {
      this.active.delete(providerId);
      try {
        existing.dispose();
      } catch (err) {
        this.bb.log.warn(
          `Failed to dispose provider registration "${providerId}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    this.errors.delete(providerId);
  }

  syncProvider(
    provider: StoredProviderConfig,
    options?: { throwOnError?: boolean },
  ): void {
    this.disposeProvider(provider.id);

    if (!provider.enabled) {
      return;
    }

    try {
      const declaration = buildProviderDeclaration(this.bb.pluginId, provider);
      const handle = this.bb.providers.register(declaration);
      this.active.set(provider.id, handle);
      this.errors.delete(provider.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errors.set(provider.id, message);
      this.bb.log.warn(`Failed to register custom provider "${provider.id}": ${message}`);
      if (options?.throwOnError) {
        throw err;
      }
    }
  }

  reconcileAll(providers: readonly StoredProviderConfig[]): void {
    const nextIds = new Set(providers.map((provider) => provider.id));
    for (const activeId of Array.from(this.active.keys())) {
      if (!nextIds.has(activeId)) {
        this.disposeProvider(activeId);
      }
    }

    for (const provider of providers) {
      this.syncProvider(provider, { throwOnError: false });
    }
  }

  disposeAll(): void {
    for (const providerId of Array.from(this.active.keys())) {
      this.disposeProvider(providerId);
    }
    this.errors.clear();
  }
}
