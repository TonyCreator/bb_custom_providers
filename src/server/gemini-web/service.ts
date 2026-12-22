// TypeScript | src/server/gemini-web/service.ts | Gemini Web status, interactive login lifecycle, and generation facade

import type { PluginLogger } from "@get-bb/plugin-sdk";
import {
  resolveGeminiWebProfileDir,
  resolveGeminiWebProxy,
  type GeminiWebTransport,
} from "./config.ts";
import {
  generateImageViaGeminiWeb,
  isCdpDaemonAlive,
  isGeminiWebAvailable,
  startGeminiWebLogin,
  stopGeminiWebDaemon,
  type GeminiWebLoginHandle,
} from "./runner.ts";

export interface GeminiWebSettings {
  proxy: string;
  transport: GeminiWebTransport;
  timeoutSeconds: number;
}

export interface GeminiWebStatus {
  available: boolean;
  reason: string | null;
  profileDir: string;
  proxySetting: string;
  proxyUrl: string | null;
  transport: GeminiWebTransport;
  timeoutSeconds: number;
  cookiesCached: boolean;
  cdpAlive: boolean;
  loginRunning: boolean;
}

export interface GeminiWebLoginStartResult {
  started: boolean;
  profileDir: string;
  proxyUrl: string | null;
  message: string;
}

export interface GeminiWebGenerateInput {
  prompt: string;
  systemPrompt?: string;
  mode?: "generate" | "edit";
  aspectRatio?: string;
  resolution?: string;
  sourceImage?: { mimeType: string; data: Buffer };
  referenceImages?: Array<{ mimeType: string; data: Buffer; name?: string }>;
  transport?: GeminiWebTransport;
  timeoutSeconds?: number;
  signal?: AbortSignal;
}

export interface GeminiWebGenerateOutput {
  mimeType: string;
  imageData: Buffer;
  responseText: string | null;
  transport: string | null;
}

export interface GeminiWebServiceOptions {
  dataDir: string;
  pluginId: string;
  readSettings: () => Promise<GeminiWebSettings>;
  log?: PluginLogger;
  onChange?: () => void;
}

export class GeminiWebService {
  private login: GeminiWebLoginHandle | null = null;
  private readonly deps: GeminiWebServiceOptions;

  constructor(deps: GeminiWebServiceOptions) {
    this.deps = deps;
  }

  get loginRunning(): boolean {
    return this.login !== null;
  }

  async status(): Promise<GeminiWebStatus> {
    const settings = await this.deps.readSettings();
    const availability = await isGeminiWebAvailable(
      this.deps.dataDir,
      settings.proxy,
      this.deps.pluginId,
    );
    const profileDir = resolveGeminiWebProfileDir(this.deps.dataDir, this.deps.pluginId);
    return {
      available: availability.available,
      reason: availability.available ? null : (availability.reason ?? "Gemini Web недоступен."),
      profileDir,
      proxySetting: settings.proxy,
      proxyUrl: availability.proxyUrl ?? null,
      transport: settings.transport,
      timeoutSeconds: settings.timeoutSeconds,
      cookiesCached: Boolean(availability.cookiesCached),
      cdpAlive: availability.cdpAlive ?? (await isCdpDaemonAlive(this.deps.dataDir, this.deps.pluginId)),
      loginRunning: this.login !== null,
    };
  }

  async startLogin(): Promise<GeminiWebLoginStartResult> {
    if (this.login) {
      return {
        started: false,
        profileDir: this.login.profileDir,
        proxyUrl: this.login.proxyUrl ?? null,
        message: "Вход в Gemini Web уже выполняется.",
      };
    }
    const settings = await this.deps.readSettings();
    const handle = await startGeminiWebLogin(
      this.deps.dataDir,
      settings.proxy,
      settings.timeoutSeconds,
      this.deps.pluginId,
    );
    this.login = handle;
    void handle.done.then(
      () => {
        if (this.login === handle) this.login = null;
        this.deps.log?.info("Gemini Web login window closed");
        this.deps.onChange?.();
      },
      (error: unknown) => {
        if (this.login === handle) this.login = null;
        this.deps.log?.warn(
          `Gemini Web login failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.deps.onChange?.();
      },
    );
    return {
      started: true,
      profileDir: handle.profileDir,
      proxyUrl: handle.proxyUrl ?? null,
      message:
        "Chrome открыт на gemini.google.com. Войдите в аккаунт Google и закройте окно браузера.",
    };
  }

  cancelLogin(): boolean {
    if (!this.login) return false;
    this.login.cancel();
    this.login = null;
    this.deps.onChange?.();
    return true;
  }

  async stopDaemon(): Promise<boolean> {
    return stopGeminiWebDaemon(this.deps.dataDir, this.deps.pluginId);
  }

  async generate(input: GeminiWebGenerateInput): Promise<GeminiWebGenerateOutput> {
    const mode = input.mode ?? (input.sourceImage ? "edit" : "generate");
    if (mode === "edit" && !input.sourceImage) {
      throw new Error(
        "Режим edit требует исходное изображение: передайте sourceImagePath или sourceImageBase64.",
      );
    }
    const settings = await this.deps.readSettings();
    const proxyUrl = await resolveGeminiWebProxy(this.deps.dataDir, settings.proxy);
    const result = await generateImageViaGeminiWeb({
      prompt: input.prompt,
      systemPrompt: input.systemPrompt,
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      sourceImage: input.sourceImage,
      referenceImages: input.referenceImages,
      timeoutSeconds: input.timeoutSeconds ?? settings.timeoutSeconds,
      dataDir: this.deps.dataDir,
      pluginId: this.deps.pluginId,
      webProxy: settings.proxy,
      webTransport: input.transport ?? settings.transport,
      signal: input.signal,
    });
    if (!proxyUrl && settings.proxy.trim().toLowerCase() === "auto") {
      this.deps.log?.debug("Gemini Web: egress.json has no proxyUrl, running direct");
    }
    return result;
  }

  dispose(): void {
    if (this.login) {
      this.login.cancel();
      this.login = null;
    }
  }
}
