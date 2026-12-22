// TypeScript | server.ts | BB server entry point for Custom Providers plugin + Antigravity ACP integration

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  cancelAllAntigravityLogins,
  cancelAntigravityLogin,
  completeAntigravityLogin,
  startAntigravityLogin,
} from "./src/server/antigravity/login.ts";
import { resolveDataDir } from "./src/server/antigravity/config.ts";
import {
  bootstrapAntigravity,
  disableAntigravity,
  doctorAntigravity,
  enableAntigravity,
  readAntigravityStatus,
  syncSkillsToGemini,
  type AntigravityConnectOptions,
  type AntigravityStatus,
  resolveAgyPath,
} from "./src/server/antigravity/connect.ts";
import { waitForProviderAcp } from "./src/server/antigravity/provider-acp-agents.ts";
import { AutoUpdateController } from "./src/server/auto-update.ts";
import {
  GEMINI_WEB_ASPECT_RATIOS,
  GEMINI_WEB_TRANSPORTS,
  isValidGeminiWebResolution,
  normalizeResolutionInput,
  resolveGeminiWebOutputDir,
  type GeminiWebAspectRatio,
  type GeminiWebTransport,
} from "./src/server/gemini-web/config.ts";
import { detectMimeFromBuffer, launchGeminiWebLogin } from "./src/server/gemini-web/runner.ts";
import { GeminiWebService } from "./src/server/gemini-web/service.ts";
import {
  executeGeminiWebImageTool,
  saveGeminiWebImage,
  type GeminiWebToolArgs,
} from "./src/server/gemini-web/tool.ts";
import { isManagedPluginRoot, resolvePluginRoot } from "./src/shared/auto-update.ts";
import { createFetchOpenAiClient } from "./src/shared/openai-client.ts";
import { createRpcHandlers } from "./src/server/handlers.ts";
import { ProviderRegistryManager } from "./src/server/provider-registry.ts";
import { rpcContract } from "./src/server/rpc-contract.ts";
import { startSpeedStatsWatcher } from "./src/server/speed-watcher.ts";
import { PluginStore } from "./src/server/store.ts";
import { VoiceServiceManager } from "./src/server/voice-service.ts";
import { TitleServiceManager } from "./src/server/title-service.ts";

export { rpcContract };

const ANTIGRAVITY_OPTED_OUT_KEY = "antigravity:optedOut";

function toStatusWire(status: AntigravityStatus) {
  const { entry: _entry, ...rest } = status;
  return rest;
}

function renderAntigravityStatus(status: AntigravityStatus): string {
  const { agy } = status;
  const lines = [
    `Provider   ${status.providerId}  ${status.enabled ? "enabled" : "not enabled"}`,
    `Config     ${status.configPath}`,
    agy ? `agy        ${agy.path} ${agy.version ?? ""}` : "agy        MISSING",
    `Auth       ${agy?.authState ?? "unknown"}${agy?.email ? ` (${agy.email})` : ""}`,
    `Models     ${agy?.modelCount ?? "unknown"}`,
  ];
  if (agy?.error) lines.push(`Error      ${agy.error}`);
  if (status.drift) {
    lines.push(`Drift      ${status.drift}`);
  }
  return lines.join("\n");
}

async function readCliImageFile(filePath: string): Promise<{
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: Buffer;
}> {
  const data = await fs.readFile(filePath);
  const mime = detectMimeFromBuffer(data, filePath);
  if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") {
    throw new PluginCliError(`Unsupported image type: ${filePath}`, { code: "invalid_image" });
  }
  return { mimeType: mime, data };
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const pluginRoot = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = bb.server.experimental_dataDir || resolveDataDir();

  const settings = bb.settings.define({
    autoUpdate: {
      type: "boolean",
      default: false,
      label: "Auto-update plugin",
      description:
        "Check GitHub once a day and install updates automatically: pull, build, and reload the plugin.",
    },
    antigravityUsageCliHostId: {
      type: "string",
      default: "",
      label: "Antigravity quota CLI machine ID",
      description:
        "Machine where the optional agy path for quota checks applies.",
    },
    antigravityUsageCliPath: {
      type: "string",
      default: "",
      label: "Antigravity quota CLI path",
      description:
        "Absolute path to agy or agy.exe on the selected machine. Leave empty to discover agy on the host.",
    },
    antigravityAutoSetup: {
      type: "boolean",
      default: true,
      label: "Antigravity ACP auto-setup",
      description:
        "Register the official agy acp command in provider-acp on startup.",
    },
    antigravityAgyCommand: {
      type: "string",
      default: "",
      label: "Antigravity agy CLI path",
      description: "Absolute path to agy or agy.exe. Empty auto-detects across PATH and ~/.local/bin.",
    },
    geminiWebProxy: {
      type: "string",
      default: "none",
      label: "Gemini Web proxy",
      description:
        "Proxy for gemini.google.com: none (direct), auto (Antigravity egress.json), or an http/socks5 URL.",
    },
    geminiWebTransport: {
      type: "select",
      options: [...GEMINI_WEB_TRANSPORTS],
      default: "auto",
      label: "Gemini Web transport",
      description:
        "auto: direct HTTP over saved cookies, then Chrome CDP fallback. http: cookies only. cdp: Chrome only.",
    },
    geminiWebTimeoutSeconds: {
      type: "number",
      experimental_schema: z.number().int().min(30).max(600),
      default: 240,
      label: "Gemini Web timeout (seconds)",
      description: "Maximum wait for one Gemini Web image generation.",
    },
  });

  const store = new PluginStore({
    kv: bb.storage.kv,
    bbDataDir: dataDir,
    pluginId: bb.pluginId,
  });
  await store.init();

  const autoUpdateRoot =
    process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT?.trim() || resolvePluginRoot(pluginRoot);
  const autoUpdate = new AutoUpdateController({
    root: autoUpdateRoot,
    bridgeDataDir: store.bridgeDataDir,
    pluginId: bb.pluginId,
    isManaged: isManagedPluginRoot(autoUpdateRoot, dataDir, bb.pluginId),
    log: bb.log,
    onChange: () => {
      try {
        bb.rpc.experimental_invalidate(["state", "auto-update"]);
      } catch {
        // Ignore invalidation errors in a minimal test harness.
      }
      try {
        bb.realtime.publish("state-changed", {
          reason: "auto-update",
          timestamp: new Date().toISOString(),
        });
      } catch {
        // Ignore realtime publish errors.
      }
    },
  });

  const autoUpdateStatus = async () => {
    const current = await settings.get();
    return { enabled: Boolean(current.autoUpdate), ...autoUpdate.getStatus() };
  };

  settings.onChange((next, prev) => {
    if (next.autoUpdate && !prev.autoUpdate) {
      void autoUpdate.checkAndUpdate();
    }
  });

  const registry = new ProviderRegistryManager(bb);
  const openAiClient = createFetchOpenAiClient();
  const voiceRegistry = new VoiceServiceManager(bb, store, openAiClient);
  const titleRegistry = new TitleServiceManager(bb, store, openAiClient);

  const geminiWeb = new GeminiWebService({
    dataDir,
    pluginId: bb.pluginId,
    log: bb.log,
    readSettings: async () => {
      const current = await settings.get();
      const transport = GEMINI_WEB_TRANSPORTS.includes(
        current.geminiWebTransport as GeminiWebTransport,
      )
        ? (current.geminiWebTransport as GeminiWebTransport)
        : "auto";
      return {
        proxy: current.geminiWebProxy.trim(),
        transport,
        timeoutSeconds: current.geminiWebTimeoutSeconds,
      };
    },
    onChange: () => {
      try {
        bb.rpc.experimental_invalidate(["state", "gemini-web"]);
      } catch {
        // Ignore invalidation errors in a minimal test harness.
      }
      try {
        bb.realtime.publish("state-changed", {
          reason: "gemini-web",
          timestamp: new Date().toISOString(),
        });
      } catch {
        // Ignore realtime publish errors.
      }
    },
  });

  const getAntigravityOptions = async (): Promise<AntigravityConnectOptions> => {
    const current = await settings.get();
    return {
      agentId: "antigravity",
      displayName: "Antigravity",
      agyCommand: current.antigravityAgyCommand || "",
    };
  };

  const hasNativeAntigravityProvider = async (): Promise<boolean> => {
    try {
      const catalog = await bb.sdk.providers.catalog();
      return catalog.some((entry) => entry.id === "acp-antigravity");
    } catch {
      return false;
    }
  };

  const antigravityConnect = {
    status: async () => {
      const [opts, nativeProviderPresent] = await Promise.all([
        getAntigravityOptions(),
        hasNativeAntigravityProvider(),
      ]);
      const status = await readAntigravityStatus(opts, dataDir, {
        registry: bb.sdk?.plugins,
        hasNativeProvider: nativeProviderPresent,
      });
      return toStatusWire(status);
    },
    enable: async () => {
      try {
        await bb.storage.kv.delete(ANTIGRAVITY_OPTED_OUT_KEY);
        const opts = await getAntigravityOptions();
        const result = await enableAntigravity(opts, dataDir, {
          registry: bb.sdk?.plugins,
        });
        const status = await antigravityConnect.status();
        return {
          ok: status.enabled,
          message: status.enabled
            ? `${result.providerId} зарегистрирован в provider-acp.`
            : status.drift ?? "Не удалось подтвердить регистрацию в provider-acp.",
          status,
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    disable: async () => {
      try {
        await bb.storage.kv.set(ANTIGRAVITY_OPTED_OUT_KEY, true);
        const opts = await getAntigravityOptions();
        const result = await disableAntigravity(opts, dataDir, {
          registry: bb.sdk?.plugins,
        });
        const status = await antigravityConnect.status();
        return {
          ok: true,
          message: result.removed
            ? "Регистрация acp-antigravity из Custom Providers удалена."
            : "Запись acp-antigravity в настройках не найдена.",
          status,
        };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    loginStart: async () => {
      const agyPath = await resolveAgyPath(await getAntigravityOptions());
      if (!agyPath) throw new Error("Установите Google Antigravity CLI (agy).");
      return startAntigravityLogin(agyPath);
    },
    loginComplete: async (sessionId: string, code: string) => {
      const result = await completeAntigravityLogin(sessionId, code);
      if (!result.ok) return result;
      return { ...result, status: await antigravityConnect.status() };
    },
    loginCancel: async (sessionId: string) => ({ ok: cancelAntigravityLogin(sessionId) }),
    doctor: async () => {
      const [opts, nativeProviderPresent] = await Promise.all([
        getAntigravityOptions(),
        hasNativeAntigravityProvider(),
      ]);
      const report = await doctorAntigravity(opts, dataDir, {
        registry: bb.sdk?.plugins,
        hasNativeProvider: nativeProviderPresent,
      });
      return {
        status: toStatusWire(report.status),
        ...(report.handshake ? { handshake: report.handshake } : {}),
      };
    },
  };

  const handlers = createRpcHandlers({
    bb,
    store,
    registry,
    voiceRegistry,
    titleRegistry,
    geminiWeb,
    openAiClient,
    antigravityUsageCli: async (hostId) => {
      const values = await settings.get();
      return hostId === values.antigravityUsageCliHostId.trim()
        ? values.antigravityUsageCliPath.trim() || undefined
        : undefined;
    },
    antigravityConnect,
    autoUpdate: {
      status: autoUpdateStatus,
      setEnabled: async (enabled) => {
        await settings.experimental_set({ autoUpdate: enabled });
        if (enabled) void autoUpdate.checkAndUpdate();
        return autoUpdateStatus();
      },
    },
  });

  bb.rpc.register(rpcContract, handlers);

  const geminiWebToolParameters = z.object({
    prompt: z.string().trim().min(1).max(4000),
    mode: z.enum(["generate", "edit"]).optional(),
    sourceImagePath: z.string().trim().min(1).max(4096).optional(),
    sourceImageBase64: z.string().min(1).max(24_000_000).optional(),
    sourceImageMimeType: z.enum(["image/png", "image/jpeg", "image/webp"]).optional(),
    referenceImagePaths: z.array(z.string().trim().min(1).max(4096)).max(4).optional(),
    referenceImages: z
      .array(
        z.object({
          mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
          dataBase64: z.string().min(1).max(24_000_000),
          name: z.string().max(120).optional(),
        }),
      )
      .max(4)
      .optional(),
    aspectRatio: z.enum(GEMINI_WEB_ASPECT_RATIOS).optional(),
    resolution: z
      .string()
      .trim()
      .max(40)
      .transform((value) => normalizeResolutionInput(value))
      .refine(isValidGeminiWebResolution, {
        message: "Resolution must be auto or WxH, for example 1920x1080.",
      })
      .optional(),
    transport: z.enum(GEMINI_WEB_TRANSPORTS).optional(),
    timeoutSeconds: z.number().int().min(30).max(600).optional(),
    outputPath: z.string().trim().min(1).max(4096).optional(),
    systemPrompt: z.string().trim().max(8000).optional(),
  });

  bb.agents.registerTool({
    name: "gemini_web_image_generate",
    description:
      "Generate a new image or edit an existing image through the signed-in Gemini web session (gemini.google.com). Returns the image inline and saves it to disk.",
    instructions:
      "Use gemini_web_image_generate to create or edit images through Gemini web. Pass sourceImagePath (a workspace image file) or sourceImageBase64 to edit an existing image. Pass referenceImagePaths for extra reference images. The tool returns the image and the saved file paths.",
    presentation: {
      label: {
        pending: "Generating image via Gemini Web",
        completed: "Generated image via Gemini Web",
      },
    },
    parameters: geminiWebToolParameters,
    async execute(args, ctx) {
      return executeGeminiWebImageTool(
        args as GeminiWebToolArgs,
        { threadId: ctx.threadId, signal: ctx.signal },
        { bb, service: geminiWeb, dataDir, pluginId: bb.pluginId },
      );
    },
  });

  bb.http.route(
    "GET",
    "/gemini-web-image",
    async (c) => {
      const file = c.req.query("file")?.trim();
      if (!file || file.includes("/") || file.includes("\\") || file.includes("..")) {
        return c.json({ error: "Missing or invalid file query parameter" }, 400);
      }
      const outputDir = resolveGeminiWebOutputDir(dataDir, bb.pluginId);
      try {
        const data = await fs.readFile(path.join(outputDir, file));
        const mime = file.endsWith(".jpg") || file.endsWith(".jpeg")
          ? "image/jpeg"
          : file.endsWith(".webp")
            ? "image/webp"
            : "image/png";
        return new Response(new Uint8Array(data), {
          status: 200,
          headers: {
            "content-type": mime,
            "cache-control": "private, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return c.json({ error: `Image not found: ${file}` }, 404);
      }
    },
    { auth: "local" },
  );

  registry.reconcileAll(store.getProviders());
  voiceRegistry.reconcileAll(store.getProviders());
  titleRegistry.reconcileAll(store.getProviders());

  if (typeof bb.cli?.register === "function") {
    bb.cli.register(
      defineCli({
        name: "custom-providers",
        summary: "Manage Custom Providers and Antigravity ACP integration",
        commands: {
          "antigravity status": cliCommand({
            summary: "Show Antigravity ACP connection status",
            options: { json: { type: "boolean", description: "Output JSON" } },
            async run({ options }) {
              const status = await antigravityConnect.status();
              const stdout = options.json
                ? JSON.stringify(status, null, 2)
                : renderAntigravityStatus(status);
              return { exitCode: 0, stdout: `${stdout}\n` };
            },
          }),
          "antigravity doctor": cliCommand({
            summary: "Check agy CLI, auth, and live agy acp handshake",
            options: { json: { type: "boolean", description: "Output JSON" } },
            async run({ options }) {
              const report = await antigravityConnect.doctor();
              const stdout = options.json
                ? JSON.stringify(report, null, 2)
                : `${renderAntigravityStatus(report.status)}\n\nACP: ${
                    report.handshake?.ok
                      ? `ok (${report.handshake.agentName ?? "agent"} ${report.handshake.version ?? ""})`.trim()
                      : `FAILED (${report.handshake?.error ?? "agy missing"})`
                  }`;
              return { exitCode: 0, stdout: `${stdout}\n` };
            },
          }),
          "antigravity enable": cliCommand({
            summary: "Enable acp-antigravity in BB",
            async run() {
              const res = await antigravityConnect.enable();
              return {
                exitCode: res.ok ? 0 : 1,
                stdout: res.ok ? `${res.message}\n` : "",
                stderr: res.ok ? "" : `${res.message}\n`,
              };
            },
          }),
          "antigravity disable": cliCommand({
            summary: "Remove acp-antigravity registration managed by Custom Providers",
            async run() {
              const res = await antigravityConnect.disable();
              return {
                exitCode: res.ok ? 0 : 1,
                stdout: res.ok ? `${res.message}\n` : "",
                stderr: res.ok ? "" : `${res.message}\n`,
              };
            },
          }),
          "gemini-web status": cliCommand({
            summary: "Show Gemini Web readiness, profile, and proxy settings",
            options: { json: { type: "boolean", description: "Output JSON" } },
            async run({ options }) {
              const status = await geminiWeb.status();
              if (options.json) {
                return { exitCode: 0, stdout: `${JSON.stringify(status, null, 2)}\n` };
              }
              const lines = [
                `Ready      ${status.available ? "yes" : "no"}`,
                `Profile    ${status.profileDir}`,
                `Cookies    ${status.cookiesCached ? "cached" : "missing"}`,
                `CDP        ${status.cdpAlive ? "running" : "stopped"}`,
                `Proxy      ${status.proxyUrl ?? status.proxySetting}`,
                `Transport  ${status.transport}`,
                `Timeout    ${status.timeoutSeconds}s`,
                `Login      ${status.loginRunning ? "running" : "idle"}`,
              ];
              if (status.reason) lines.push(`Reason     ${status.reason}`);
              return {
                exitCode: status.available ? 0 : 1,
                stdout: `${lines.join("\n")}\n`,
              };
            },
          }),
          "gemini-web login": cliCommand({
            summary: "Open Chrome at gemini.google.com to sign in and save cookies",
            options: {
              proxy: {
                type: "string",
                description: "Proxy override: auto (egress.json), none, or proxy URL",
              },
              timeout: {
                type: "integer",
                min: 60,
                max: 3600,
                description: "Max wait time in seconds (default 600)",
              },
            },
            async run({ options }) {
              const current = await settings.get();
              const proxySetting = options.proxy ?? current.geminiWebProxy;
              const res = await launchGeminiWebLogin(
                dataDir,
                proxySetting,
                options.timeout ?? 600,
                bb.pluginId,
              );
              return {
                exitCode: 0,
                stdout: `Gemini Web session saved to ${res.profileDir}${res.proxyUrl ? ` (proxy: ${res.proxyUrl})` : " (direct)"}.\n`,
              };
            },
          }),
          "gemini-web generate": cliCommand({
            summary: "Generate or edit an image through the Gemini web session",
            positionals: [
              {
                name: "prompt",
                description: "Text prompt describing the image or edit",
                required: true,
              },
            ],
            options: {
              "source-image": {
                type: "string",
                description: "Path to the source image for edit mode",
              },
              "ref-image": {
                type: "string",
                repeatable: true,
                description: "Path to a reference image (repeatable)",
              },
              aspect: {
                type: "enum",
                values: [...GEMINI_WEB_ASPECT_RATIOS],
                description: "Aspect ratio (1:1, 16:9, 9:16, 4:3, 3:4)",
              },
              resolution: {
                type: "string",
                description: "Exact pixel size WxH (e.g. 1920x1080) or auto",
              },
              output: {
                type: "string",
                description: "Save the generated image to this path",
              },
              transport: {
                type: "enum",
                values: [...GEMINI_WEB_TRANSPORTS],
                description: "Transport override (auto, http, cdp)",
              },
              timeout: {
                type: "integer",
                min: 30,
                max: 600,
                description: "Generation timeout in seconds",
              },
              "system-prompt": {
                type: "string",
                description: "Extra instructions prepended to the prompt",
              },
              json: { type: "boolean", description: "Output JSON" },
            },
            async run(input, ctx) {
              try {
                const sourceImage = input.options["source-image"]
                  ? await readCliImageFile(input.options["source-image"])
                  : undefined;
                const referenceImages: Array<{
                  mimeType: "image/png" | "image/jpeg" | "image/webp";
                  data: Buffer;
                }> = [];
                for (const refPath of input.options["ref-image"] ?? []) {
                  referenceImages.push(await readCliImageFile(refPath));
                }
                const result = await geminiWeb.generate({
                  prompt: input.positionals.prompt,
                  systemPrompt: input.options["system-prompt"],
                  mode: sourceImage ? "edit" : "generate",
                  aspectRatio: input.options.aspect as GeminiWebAspectRatio | undefined,
                  resolution: input.options.resolution,
                  sourceImage,
                  referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
                  transport: input.options.transport as GeminiWebTransport | undefined,
                  timeoutSeconds: input.options.timeout,
                  signal: ctx.signal,
                });
                const saved = await saveGeminiWebImage(result, {
                  dataDir,
                  pluginId: bb.pluginId,
                  workspaceDir: null,
                  outputPath: input.options.output,
                });
                const payload = {
                  mimeType: result.mimeType,
                  byteSize: result.imageData.byteLength,
                  transport: result.transport,
                  responseText: result.responseText,
                  savedPath: saved.savedPath,
                  workspacePath: saved.workspacePath,
                };
                if (input.options.json) {
                  return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
                }
                return {
                  exitCode: 0,
                  stdout: `Saved ${saved.workspacePath ?? saved.savedPath} (${result.mimeType}, ${result.imageData.byteLength} bytes)\n`,
                };
              } catch (cause) {
                throw new PluginCliError(
                  cause instanceof Error ? cause.message : String(cause),
                  { code: "generate_failed" },
                );
              }
            },
          }),
          "gemini-web stop": cliCommand({
            summary: "Stop the background Gemini Web Chrome CDP daemon",
            async run() {
              const stopped = await geminiWeb.stopDaemon();
              return {
                exitCode: 0,
                stdout: stopped
                  ? "Stopped Gemini Web Chrome CDP daemon.\n"
                  : "Gemini Web Chrome CDP daemon was not running.\n",
              };
            },
          }),
        },
      }),
    );
  }

  if (typeof bb.background?.service === "function") {
    bb.background.service("antigravity-auto-setup", {
      async start(signal) {
        if (signal.aborted) return;
        const currentSettings = await settings.get();
        if (currentSettings.antigravityAutoSetup === false) return;
        if (await bb.storage.kv.get<boolean>(ANTIGRAVITY_OPTED_OUT_KEY)) return;
        try {
          if (bb.sdk?.plugins) {
            await waitForProviderAcp(bb.sdk.plugins, signal);
          }
          const nativeProviderPresent = await hasNativeAntigravityProvider();
          const result = await bootstrapAntigravity(
            await getAntigravityOptions(),
            dataDir,
            {
              registry: bb.sdk?.plugins,
              hasNativeProvider: nativeProviderPresent,
            },
          );
          if (result.skipped) {
            bb.log.info(`antigravity auto-setup skipped (${result.reason ?? "ok"})`);
          } else {
            bb.log.info(`antigravity auto-setup registered ${result.apply?.providerId}`);
          }
          if (result.skipped && result.status.enabled) await syncSkillsToGemini(dataDir);
        } catch (error) {
          if (signal.aborted) return;
          bb.log.warn(`antigravity auto-setup skipped: ${(error as Error).message}`);
        }
      },
    });
  }

  if (typeof bb.background?.schedule === "function") {
    // Daily check at 04:00 server-local time; the schedule row is durable and
    // catches up one missed run after a restart.
    bb.background.schedule("auto-update", "0 4 * * *", async () => {
      const current = await settings.get();
      if (!current.autoUpdate) return;
      await autoUpdate.checkAndUpdate();
    });
  }

  // The bridge appends throughput samples from the host process; the server
  // turns each append into one realtime signal so badges refresh live.
  const speedWatcher = startSpeedStatsWatcher(bb, store.bridgeDataDir);

  bb.onDispose(() => {
    cancelAllAntigravityLogins();
    geminiWeb.dispose();
    speedWatcher.dispose();
    voiceRegistry.disposeAll();
    titleRegistry.disposeAll();
    registry.disposeAll();
  });
}
