// TypeScript | src/server/voice-service.ts | Dynamic bb.experimental_aiServices registration for custom providers with voiceModel

import type { BbPluginApi, PluginAiServiceStatus } from "@get-bb/plugin-sdk";
import { OpenAiHttpError, type OpenAiClient } from "../shared/openai-client.ts";
import type { StoredProviderConfig } from "../shared/schemas.ts";
import type { PluginStore } from "./store.ts";

const VOICE_MAX_BYTES = 25 * 1024 * 1024;
const VOICE_DEFAULT_TIMEOUT_MS = 60_000;
const TRANSIENT_FALLBACK_STATUSES = new Set([429, 502, 503, 504]);

export function resolveFallbackVoiceModels(provider: StoredProviderConfig): string[] {
  if (!provider.voiceModel) return [];
  const candidates: string[] = [];
  const pushUnique = (model: string | null | undefined) => {
    const trimmed = model?.trim();
    if (!trimmed || candidates.includes(trimmed)) return;
    candidates.push(trimmed);
  };
  pushUnique(provider.voiceModel);
  for (const fallback of provider.voiceFallbackModels ?? []) {
    pushUnique(fallback);
  }
  return candidates;
}

function isRetryableVoiceError(err: unknown): boolean {
  if (err instanceof OpenAiHttpError && TRANSIENT_FALLBACK_STATUSES.has(err.status)) {
    return true;
  }
  return err instanceof Error && err.name === "TimeoutError";
}

/**
 * Manages BB `experimental_aiServices` voice transcription registrations
 * backed by custom providers that define `voiceModel`.
 */
export class VoiceServiceManager {
  private readonly bb: BbPluginApi;
  private readonly store: PluginStore;
  private readonly openAiClient: OpenAiClient;
  private readonly active = new Map<string, { voiceModel: string; dispose(): void }>();

  constructor(bb: BbPluginApi, store: PluginStore, openAiClient: OpenAiClient) {
    this.bb = bb;
    this.store = store;
    this.openAiClient = openAiClient;
  }

  private getAiServicesApi() {
    return (
      this.bb as unknown as {
        experimental_aiServices?: BbPluginApi["experimental_aiServices"];
      }
    ).experimental_aiServices;
  }

  disposeProvider(providerId: string): void {
    const existing = this.active.get(providerId);
    if (!existing) return;
    this.active.delete(providerId);
    try {
      existing.dispose();
    } catch (err) {
      this.bb.log.warn(
        `Failed to dispose voice AI service "${providerId}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  disposeAll(): void {
    for (const providerId of Array.from(this.active.keys())) {
      this.disposeProvider(providerId);
    }
  }

  private buildStatus(providerId: string): PluginAiServiceStatus {
    const current = this.store.getProvider(providerId);
    if (!current) {
      return { ready: false, message: "Provider not found" };
    }
    if (!current.enabled) {
      return { ready: false, message: `Provider "${current.displayName}" is disabled` };
    }
    if (!current.voiceModel) {
      return { ready: false, message: "Voice transcription model is not configured" };
    }
    if (current.proxyId) {
      const proxy = this.store.getProxy(current.proxyId);
      if (proxy && !proxy.enabled) {
        return { ready: false, message: `Assigned proxy "${proxy.name}" is disabled` };
      }
    }
    if (current.verification.status === "error") {
      return {
        ready: false,
        message: current.verification.error || `Provider "${current.displayName}" check failed`,
      };
    }
    return { ready: true };
  }

  syncProvider(provider: StoredProviderConfig): void {
    this.disposeProvider(provider.id);

    const aiServices = this.getAiServicesApi();
    if (!aiServices || !provider.enabled || !provider.voiceModel) {
      return;
    }

    const transcribeAudio = this.openAiClient.transcribeAudio?.bind(this.openAiClient);
    if (!transcribeAudio) {
      return;
    }

    const displayName = `${provider.displayName} (${provider.voiceModel})`.slice(0, 64);

    try {
      const handle = aiServices.register({
        id: provider.id,
        displayName,
        status: async () => this.buildStatus(provider.id),
        transcribe: async (audio, { signal, hint }) => {
          const current = this.store.getProvider(provider.id);
          if (!current || !current.enabled || !current.voiceModel) {
            throw new Error(`Voice provider "${provider.displayName}" is unavailable.`);
          }
          if (audio.size === 0) {
            throw new Error("Audio recording is empty.");
          }
          if (audio.size > VOICE_MAX_BYTES) {
            throw new Error("Audio recording exceeds 25 MB limit.");
          }

          const apiKey = this.store.getProviderApiKey(current.id);
          const proxyUrl = this.store.resolveProxyUrlForRequest(current.proxyId);
          const maxBudgetMs = Math.min(current.requestTimeoutSec * 1000, VOICE_DEFAULT_TIMEOUT_MS);
          const models = resolveFallbackVoiceModels(current);
          const perAttemptTimeoutMs =
            models.length > 1 ? Math.min(maxBudgetMs, 25_000) : maxBudgetMs;

          let lastError: unknown = null;
          for (let i = 0; i < models.length; i += 1) {
            const model = models[i]!;
            try {
              return await transcribeAudio({
                baseUrl: current.baseUrl,
                fallbackBaseUrl: current.fallbackBaseUrl ?? null,
                apiKey,
                proxyUrl,
                model,
                audio,
                hint,
                language: current.voiceLanguage,
                customPrompt: current.voicePrompt,
                clientProfile: current.clientProfile,
                timeoutMs: perAttemptTimeoutMs,
                signal,
              });
            } catch (err) {
              lastError = err;
              if (signal.aborted) throw err;
              const isLast = i === models.length - 1;
              const canFallback = isRetryableVoiceError(err);
              if (isLast || !canFallback) {
                throw err;
              }
              const reason =
                err instanceof OpenAiHttpError
                  ? `HTTP ${err.status}`
                  : err instanceof Error
                    ? err.name
                    : "error";
              this.bb.log.warn(
                `Voice transcription model "${model}" failed (${reason}); falling back to "${models[i + 1]}".`,
              );
            }
          }

          throw lastError instanceof Error ? lastError : new Error("Voice transcription failed.");
        },
      });

      this.active.set(provider.id, {
        voiceModel: provider.voiceModel,
        dispose: () => handle.dispose(),
      });
    } catch (err) {
      this.bb.log.warn(
        `Failed to register voice AI service for "${provider.id}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  reconcileAll(providers: readonly StoredProviderConfig[]): void {
    this.disposeAll();
    for (const provider of providers) {
      if (provider.enabled && provider.voiceModel) {
        this.syncProvider(provider);
      }
    }
  }
}
