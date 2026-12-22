// TypeScript | src/bridge/bridge.ts | JSON-RPC 2.0 Provider Bridge with SSE streaming, workspace tools, and dynamicTools

import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import fs from "node:fs";
import path from "node:path";
import {
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  bridgeRequestEnvelopeSchema,
  createBridgeIo,
  createBridgeLineHandler,
  createPendingToolCallTracker,
  decodeBridgeJsonRpcResponse,
  experimental_BridgeRecoveryError,
  experimental_REASONING_PRESENTATION,
  initializeParamsSchema,
  mimeTypeFromExtension,
  modelListParamsSchema,
  reasoningEffortsForLevels,
  runBridgeRequest,
  threadDiscardParamsSchema,
  threadForkParamsSchema,
  threadResumeParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
  type AvailableModel,
  type ModelReasoningEffort,
  type PromptInput,
  type ThreadDelta,
  type ThreadEventTokenUsageBreakdown,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  OpenAiHttpError,
  createFetchOpenAiClient,
  type OpenAiChatMessage,
  type OpenAiClient,
  type OpenAiContentPart,
  type OpenAiModelInfo,
} from "../shared/openai-client.ts";
import {
  pickRateLimitHeaders,
  windowsFromHeaders,
  writeLimitSnapshot,
  readLimitSnapshots,
} from "../shared/rate-limits.ts";
import {
  appendSpeedSample,
  computeTps,
  estimateTokens,
  readSpeedSamples,
} from "../shared/speed-stats.ts";
import { budgetWindow } from "../shared/usage-windows.ts";
import { writeContextUsage } from "../shared/context-usage.ts";
import {
  readModelContextWindow,
  writeModelContextWindow,
} from "../shared/model-context-windows.ts";
import {
  readModelReasoningLevels,
  writeModelReasoningLevelsBatch,
  type ModelReasoningLevelsWrite,
} from "../shared/model-reasoning-levels.ts";
import { isOpenRouterBaseUrl } from "../shared/openrouter-catalog.ts";
import { REQUEST_METRICS_KIND } from "../shared/request-metrics.ts";
import { resolveModelProviderRouting } from "../shared/schemas.ts";
import { readRuntimeProvider, type RuntimeProviderConfig } from "./runtime-config.ts";
import { SessionStore, type BridgeSessionRecord } from "./session-store.ts";
import {
  buildOpenAiTools,
  executeBuiltinTool,
  isBuiltinTool,
  type BuiltinToolExecutionResult,
} from "./tools.ts";

const MAX_TOOL_ITERATIONS = 64;
/** Context windows already read from /models, keyed by provider and model. */
const contextWindowCache = new Map<string, number>();
/** Last failed context-window lookup, keyed by provider and model (epoch ms). */
const contextWindowMissAt = new Map<string, number>();
/** Backoff before the bridge asks /models again for a model without a context window. */
const CONTEXT_WINDOW_RETRY_MS = 5 * 60 * 1000;
/** Fallback when a provider does not advertise reasoning efforts per model. */
const SUPPORTED_REASONING_EFFORTS = reasoningEffortsForLevels(["low", "medium", "high"]);
/** Reasoning levels accepted by BB, in ascending effort order. */
const BB_REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "ultracode", "max", "ultra"];
/** Provider-specific effort names mapped onto the closest BB level. */
const REASONING_LEVEL_ALIASES: Record<string, string> = {
  minimal: "low",
  thinking: "medium",
  extra_high: "xhigh",
  very_high: "max",
};

export interface CreateCustomProvidersBridgeOptions {
  getBridgeDataDir: () => string;
  openAiClient?: OpenAiClient;
  write?: (line: string) => void;
}

export interface CustomProvidersBridgeController {
  handleLine: (line: string) => void;
  dispose: () => void;
}

interface ActiveTurn {
  turnId: string;
  threadId: string;
  providerThreadId: string;
  cwd: string;
  controller: AbortController;
  scope: object;
  steerQueue: Array<string | OpenAiContentPart[]>;
  settled: Promise<void>;
  resolveSettled: () => void;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractProviderId(rawParams: unknown, optionsRecord?: unknown): string | null {
  const opts = asRecord(optionsRecord);
  const optsProviderOpts = asRecord(opts?.providerOptions);
  if (typeof optsProviderOpts?.providerId === "string" && optsProviderOpts.providerId.trim()) {
    return optsProviderOpts.providerId.trim();
  }

  const root = asRecord(rawParams);
  const rootProviderOpts = asRecord(root?.providerOptions);
  if (typeof rootProviderOpts?.providerId === "string" && rootProviderOpts.providerId.trim()) {
    return rootProviderOpts.providerId.trim();
  }

  if (typeof root?.providerId === "string" && root.providerId.trim()) {
    return root.providerId.trim();
  }

  return null;
}

function extractPlanMode(optionsRecord?: unknown): boolean {
  const opts = asRecord(optionsRecord);
  if (!opts) return false;
  if (opts.promptMode === "plan") return true;
  const providerOpts = asRecord(opts.providerOptions);
  return providerOpts?.plan === true;
}

function extractUserContent(
  input: readonly PromptInput[],
  cwd: string,
): string | OpenAiContentPart[] {
  const parts: OpenAiContentPart[] = [];
  const textChunks: string[] = [];

  for (const block of input) {
    const rec = asRecord(block);
    if (!rec) continue;
    if (rec.type === "text" && typeof rec.text === "string") {
      if (rec.text.length > 0) {
        textChunks.push(rec.text);
        parts.push({ type: "text", text: rec.text });
      }
    } else if (rec.type === "image" && typeof rec.url === "string" && rec.url.length > 0) {
      parts.push({ type: "image_url", image_url: { url: rec.url } });
    } else if (rec.type === "localImage" && typeof rec.path === "string" && rec.path.length > 0) {
      const filePath = path.isAbsolute(rec.path) ? rec.path : path.resolve(cwd, rec.path);
      try {
        const bytes = fs.readFileSync(filePath);
        const mime = mimeTypeFromExtension(filePath) || "image/png";
        parts.push({
          type: "image_url",
          image_url: { url: `data:${mime};base64,${bytes.toString("base64")}` },
        });
      } catch {
        const fallback = `[Attached image unreadable: ${rec.path}]`;
        textChunks.push(fallback);
        parts.push({ type: "text", text: fallback });
      }
    } else if (rec.type === "localFile" && typeof rec.path === "string" && rec.path.length > 0) {
      const label = typeof rec.name === "string" && rec.name ? rec.name : rec.path;
      const line = `[Attached file: ${label} (${rec.path})]`;
      textChunks.push(line);
      parts.push({ type: "text", text: line });
    }
  }

  if (parts.some((part) => part.type === "image_url")) {
    return parts;
  }
  return textChunks.join("\n").trim();
}

function hasUserContent(content: string | OpenAiContentPart[]): boolean {
  return content.length > 0;
}

function mergeUserContents(
  items: ReadonlyArray<string | OpenAiContentPart[]>,
): string | OpenAiContentPart[] {
  const hasStructured = items.some((item) => Array.isArray(item));
  if (!hasStructured) {
    return (items as readonly string[]).join("\n\n");
  }
  const merged: OpenAiContentPart[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      if (item.length > 0) {
        merged.push({ type: "text", text: item });
      }
    } else {
      merged.push(...item);
    }
  }
  return merged;
}

function mapReasoningLevel(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  const mapped = REASONING_LEVEL_ALIASES[key] ?? key;
  return BB_REASONING_LEVELS.includes(mapped) ? mapped : null;
}

/** Where to read and persist last known per-model reasoning levels. */
interface ReasoningLevelsCacheContext {
  dataDir: string;
  providerId: string;
}

function resolveReasoningEfforts(
  entry: OpenAiModelInfo,
  cache?: ReasoningLevelsCacheContext,
): {
  efforts: ModelReasoningEffort[];
  discovery: "known" | "unknown";
  defaultEffort: string;
  persist?: ModelReasoningLevelsWrite;
} {
  const levels: string[] = [];
  for (const raw of entry.reasoningEfforts ?? []) {
    const level = mapReasoningLevel(raw);
    if (level && !levels.includes(level)) levels.push(level);
  }
  if (levels.length > 0) {
    const efforts = reasoningEffortsForLevels(levels);
    const defaultEffort = resolveDefaultReasoningEffort(entry.defaultReasoningEffort, efforts);
    return {
      efforts,
      discovery: "known",
      defaultEffort,
      ...(cache
        ? {
            persist: {
              providerId: cache.providerId,
              model: entry.id,
              efforts: levels,
              defaultEffort,
            },
          }
        : {}),
    };
  }

  // The catalog listed the model without reasoning metadata. Reuse the last
  // known set for this provider model before falling back to 3 levels.
  const cached = cache
    ? readModelReasoningLevels(cache.dataDir, cache.providerId, entry.id)
    : null;
  if (cached) {
    const cachedLevels: string[] = [];
    for (const raw of cached.efforts) {
      const level = mapReasoningLevel(raw);
      if (level && !cachedLevels.includes(level)) cachedLevels.push(level);
    }
    if (cachedLevels.length > 0) {
      const efforts = reasoningEffortsForLevels(cachedLevels);
      return {
        efforts,
        discovery: "known",
        defaultEffort: resolveDefaultReasoningEffort(cached.defaultEffort, efforts),
      };
    }
  }

  return {
    efforts: SUPPORTED_REASONING_EFFORTS,
    discovery: "unknown",
    defaultEffort: resolveDefaultReasoningEffort(null, SUPPORTED_REASONING_EFFORTS),
  };
}

function resolveDefaultReasoningEffort(
  advertisedRaw: string | null | undefined,
  efforts: readonly ModelReasoningEffort[],
): string {
  const advertised = advertisedRaw ? mapReasoningLevel(advertisedRaw) : null;
  if (advertised && efforts.some((effort) => effort.reasoningEffort === advertised)) {
    return advertised;
  }
  if (efforts.some((effort) => effort.reasoningEffort === "medium")) return "medium";
  return efforts[0]?.reasoningEffort ?? "medium";
}

function mapModelsToAvailable(
  models: readonly OpenAiModelInfo[],
  displayName: string,
  defaultModel: string | null,
  cache?: ReasoningLevelsCacheContext,
): AvailableModel[] {
  const list = [...models];
  if (list.length === 0 && defaultModel) {
    list.push({ id: defaultModel });
  }

  const hasConfiguredDefault =
    defaultModel !== null && list.some((entry) => entry.id === defaultModel);

  const pendingWrites: ModelReasoningLevelsWrite[] = [];
  const available = list.map((entry, idx) => {
    const { efforts, discovery, defaultEffort, persist } = resolveReasoningEfforts(entry, cache);
    if (persist) pendingWrites.push(persist);
    return {
      id: entry.id,
      model: entry.id,
      displayName: entry.id,
      description: entry.ownedBy
        ? `${displayName} (${entry.ownedBy})`
        : `Model served by ${displayName}`,
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort: defaultEffort,
      isDefault: hasConfiguredDefault ? entry.id === defaultModel : idx === 0,
      reasoningDiscovery: discovery,
    };
  });
  if (cache && pendingWrites.length > 0) {
    writeModelReasoningLevelsBatch(cache.dataDir, pendingWrites);
  }
  return available;
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { raw };
  }
}

function toDeltaOpenItem(
  toolName: string,
  args: Record<string, unknown>,
  cwd: string,
): Extract<ThreadDelta, { kind: "item.open" }>["item"] {
  if (toolName === "read_file") {
    return {
      type: "fileRead",
      path: typeof args.path === "string" ? args.path : ".",
    };
  }
  if (toolName === "write_file" || toolName === "edit_file") {
    return {
      type: "fileChange",
      changes: [
        {
          kind: toolName === "write_file" ? "add" : "update",
          path: typeof args.path === "string" ? args.path : ".",
        },
      ],
    };
  }
  if (toolName === "list_dir" || toolName === "search_files") {
    return {
      type: "search",
      mode: toolName === "list_dir" ? "list" : "content",
      query: typeof args.query === "string" ? args.query : typeof args.path === "string" ? args.path : ".",
      path: typeof args.path === "string" ? args.path : ".",
    };
  }
  if (toolName === "bash") {
    return {
      type: "command",
      command: typeof args.command === "string" ? args.command : "",
      cwd,
    };
  }
  return {
    type: "tool",
    tool: toolName,
    args,
  };
}

function toDeltaCloseItem(
  result: BuiltinToolExecutionResult,
): {
  item: Extract<ThreadDelta, { kind: "item.close" }>["item"];
  exitCode?: number;
  aggregatedOutput?: string;
} {
  switch (result.kind) {
    case "fileRead":
      return {
        item: { type: "fileRead", path: result.path },
        aggregatedOutput: result.output,
      };
    case "fileChange":
      return {
        item: {
          type: "fileChange",
          changes: [
            {
              kind: result.changeKind,
              path: result.path,
              oldText: result.oldText,
              newText: result.newText,
            },
          ],
        },
        aggregatedOutput: result.output,
      };
    case "search":
      return {
        item: {
          type: "search",
          mode: result.mode,
          query: result.query,
          path: result.path,
        },
        aggregatedOutput: result.output,
      };
    case "command":
      return {
        item: {
          type: "command",
          command: result.command,
          cwd: result.cwd,
          durationMs: result.durationMs,
          exitCode: result.exitCode,
          aggregatedOutput: result.output,
        },
        exitCode: result.exitCode,
        aggregatedOutput: result.output,
      };
  }
}

function classifyProviderErrorCategory(
  err: unknown,
): "unauthorized" | "rate-limit" | "bad-request" | "connection-failed" | "internal" | "unknown" {
  if (err instanceof OpenAiHttpError) {
    if (err.status === 401 || err.status === 403) return "unauthorized";
    if (err.status === 429) return "rate-limit";
    if (err.status === 400 || err.status === 422) return "bad-request";
    if (err.status >= 500) return "internal";
    return "unknown";
  }
  if (err instanceof Error && /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|Timeout|SOCKS5|Proxy/i.test(err.message)) {
    return "connection-failed";
  }
  return "unknown";
}

export function createCustomProvidersBridge(
  options: CreateCustomProvidersBridgeOptions,
): CustomProvidersBridgeController {
  const openAiClient = options.openAiClient ?? createFetchOpenAiClient();
  const sessions = new SessionStore(options.getBridgeDataDir);
  const io = createBridgeIo<object>({ write: options.write });
  const activeTurns = new Map<string, ActiveTurn>();

  const pendingToolCalls = createPendingToolCallTracker({
    sendToolCall: (request) => {
      io.send(request);
    },
  });

  const emitThreadIdentity = (threadId: string, providerThreadId: string): void => {
    io.send({
      jsonrpc: "2.0",
      method: BRIDGE_NOTIFICATION_METHODS.threadIdentity,
      params: {
        threadId,
        providerThreadId,
        sessionRestorable: true,
      },
    });
  };

  const emitDeltas = (threadId: string, deltas: ThreadDelta[]): void => {
    if (deltas.length === 0) return;
    io.send({
      jsonrpc: "2.0",
      method: THREAD_DELTA_NOTIFICATION_METHOD,
      params: {
        threadId,
        grammarVersion: THREAD_DELTA_GRAMMAR_V3,
        deltas,
      },
    });
  };

  const emitProviderRecovery = (
    threadId: string,
    kind: "authRequired" | "rateLimited" | "restartRecommended",
    message: string,
    retryable: boolean,
  ): void => {
    io.send({
      jsonrpc: "2.0",
      method: BRIDGE_NOTIFICATION_METHODS.providerRecovery,
      params: {
        threadId,
        kind,
        message,
        retryable,
      },
    });
  };

  const findActiveTurn = (providerThreadId?: string, threadId?: string): ActiveTurn | undefined => {
    if (providerThreadId) {
      const byProvider = activeTurns.get(providerThreadId);
      if (byProvider) return byProvider;
    }
    if (threadId) {
      for (const turn of activeTurns.values()) {
        if (turn.threadId === threadId) return turn;
      }
    }
    return undefined;
  };

  /**
   * Context size for one model. Reads the memory cache filled by model/list
   * first. On a cache miss the bridge asks GET /models once, so the first
   * request of a session reports the real context window to BB. A size from
   * /models persists per provider model across sessions; an equal stored value
   * stays untouched. When /models has no size, the stored value is the
   * fallback. Unknown sizes retry after a short backoff.
   */
  const resolveContextWindow = async (
    runtime: RuntimeProviderConfig,
    model: string,
    signal: AbortSignal,
  ): Promise<number | null> => {
    const key = `${runtime.provider.id}:${model}`;
    const cached = contextWindowCache.get(key);
    if (cached !== undefined) return cached;
    const dataDir = options.getBridgeDataDir();
    const missedAt = contextWindowMissAt.get(key);
    if (missedAt !== undefined && Date.now() - missedAt < CONTEXT_WINDOW_RETRY_MS) {
      return readModelContextWindow(dataDir, runtime.provider.id, model);
    }
    try {
      const models = await openAiClient.listModels({
        baseUrl: runtime.provider.baseUrl,
        fallbackBaseUrl: runtime.provider.fallbackBaseUrl ?? null,
        apiKey: runtime.apiKey,
        proxyUrl: runtime.proxyUrl,
        apiMode: runtime.provider.apiMode,
        timeoutMs: runtime.requestTimeoutMs,
        signal,
        clientProfile: runtime.provider.clientProfile,
      });
      const match = models.find((entry) => entry.id === model);
      const size = match?.contextWindow ?? null;
      if (size === null) {
        contextWindowMissAt.set(key, Date.now());
        return readModelContextWindow(dataDir, runtime.provider.id, model);
      }
      contextWindowMissAt.delete(key);
      // Persist for the next session. writeModelContextWindow skips the write
      // when the stored size already equals this one.
      writeModelContextWindow(dataDir, { providerId: runtime.provider.id, model, size });
      contextWindowCache.set(key, size);
      return size;
    } catch {
      contextWindowMissAt.set(key, Date.now());
      return readModelContextWindow(dataDir, runtime.provider.id, model);
    }
  };

  const recordSpeedSample = (input: {
    providerId: string;
    providerName: string;
    threadId: string;
    providerTurnId: string;
    messageItemId: string | null;
    model: string | null;
    apiMode: string;
    requestStartedAt: number;
    firstTokenAt: number | null;
    endedAt: number;
    outputTokens: number;
    reasoningTokens: number;
    estimated: boolean;
    chars: number;
    text: string;
    contextTokens: number | null;
  }): void => {
    // Gateways that answer with one JSON body emit no deltas: fall back to the
    // whole request window so throughput is still measured.
    const chars = input.chars > 0 ? input.chars : input.text.length;
    const outputTokens =
      input.outputTokens > 0 ? input.outputTokens : estimateTokens(input.text);
    if (outputTokens <= 0 && chars === 0) return;
    const { tps, windowBasis } = computeTps(
      outputTokens,
      input.firstTokenAt,
      input.requestStartedAt,
      input.endedAt,
    );
    appendSpeedSample(options.getBridgeDataDir(), {
      providerId: input.providerId,
      providerName: input.providerName,
      threadId: input.threadId,
      providerTurnId: input.providerTurnId,
      messageItemId: input.messageItemId,
      model: input.model,
      apiMode: input.apiMode,
      startedAt: input.requestStartedAt,
      firstTokenAt: input.firstTokenAt,
      endedAt: input.endedAt,
      outputTokens,
      reasoningTokens: input.reasoningTokens,
      estimated: input.estimated || input.outputTokens <= 0,
      chars,
      tps,
      ttftMs: input.firstTokenAt === null ? null : input.firstTokenAt - input.requestStartedAt,
      windowBasis,
      contextTokens: input.contextTokens,
    });
  };

  const executeTurnLoop = async (
    session: BridgeSessionRecord,
    activeTurn: ActiveTurn,
    clientRequestId: string,
    initialUserContent: string | OpenAiContentPart[],
  ): Promise<void> => {
    const { threadId, providerThreadId, turnId, controller, scope } = activeTurn;

    let totalUsage: ThreadEventTokenUsageBreakdown = { ...ZERO_TOKEN_USAGE };
    let itemSeq = 0;

    try {
      emitDeltas(threadId, [
        {
          kind: "input.accepted",
          clientRequestId,
          providerTurnId: turnId,
        },
        {
          kind: "turn.open",
          providerTurnId: turnId,
        },
        {
          kind: "turn.mainRun",
          state: "running",
        },
      ]);

      const normalizedInitialContent =
        typeof initialUserContent === "string"
          ? initialUserContent || " "
          : initialUserContent.length > 0
            ? initialUserContent
            : " ";

      session.messages.push({
        role: "user",
        content: normalizedInitialContent,
      });
      sessions.persist(session);

      let cachedModelContextWindow: number | null = null;
      let modelContextWindowResolved = false;

      for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration += 1) {
        if (controller.signal.aborted) break;

        const runtime = readRuntimeProvider(options.getBridgeDataDir(), session.providerId);

        let model = session.model ?? runtime.provider.defaultModel;
        if (!model && runtime.provider.discoverModels) {
          const discovered = await openAiClient.listModels({
            baseUrl: runtime.provider.baseUrl,
            fallbackBaseUrl: runtime.provider.fallbackBaseUrl ?? null,
            apiKey: runtime.apiKey,
            proxyUrl: runtime.proxyUrl,
            apiMode: runtime.provider.apiMode,
            clientProfile: runtime.provider.clientProfile,
            timeoutMs: runtime.requestTimeoutMs,
            signal: controller.signal,
          });
          model = discovered[0]?.id ?? null;
          if (cachedModelContextWindow === null && discovered[0]?.contextWindow) {
            cachedModelContextWindow = discovered[0].contextWindow;
          }
        }
        if (!model) {
          throw new Error(
            `No model specified and no default model found for provider "${runtime.provider.displayName}".`,
          );
        }

        if (!modelContextWindowResolved) {
          // First request of the session: resolve the context size of the
          // selected model. The model's own size from /models wins, then the
          // manual provider override, so BB shows the correct fill from turn one.
          if (cachedModelContextWindow === null) {
            cachedModelContextWindow =
              contextWindowCache.get(`${runtime.provider.id}:${model}`) ?? null;
          }
          if (cachedModelContextWindow === null && runtime.provider.discoverModels) {
            cachedModelContextWindow = await resolveContextWindow(
              runtime,
              model,
              controller.signal,
            );
          }
          if (cachedModelContextWindow === null) {
            cachedModelContextWindow = runtime.provider.contextWindow;
          }
          modelContextWindowResolved = true;
        }

        const perModelRouting = resolveModelProviderRouting(runtime.provider, model);
        const providerRouting =
          perModelRouting ??
          (isOpenRouterBaseUrl(runtime.provider.baseUrl)
            ? runtime.provider.openRouterRouting
            : undefined);

        const systemParts: string[] = [];
        if (session.instructions && session.instructions.trim()) {
          systemParts.push(session.instructions.trim());
        }
        if (session.planMode) {
          systemParts.push(
            "You are in plan mode. Do not modify files or execute mutating commands. Provide a clear plan only.",
          );
        }

        const requestMessages: OpenAiChatMessage[] =
          systemParts.length > 0
            ? [{ role: "system", content: systemParts.join("\n\n") }, ...session.messages]
            : [...session.messages];

        const openAiTools = buildOpenAiTools({
          planMode: session.planMode,
          disallowedTools: session.disallowedTools,
          dynamicTools: session.dynamicTools,
        });

        let reasoningItemId: string | null = null;
        let reasoningText = "";
        let messageItemId: string | null = null;
        let messageText = "";

        const requestStartedAt = Date.now();
        let firstTokenAt: number | null = null;
        let visibleChars = 0;
        let lastRateLimitHeaders: Record<string, string> | null = null;

        const closeReasoningIfOpen = () => {
          if (!reasoningItemId) return;
          const id = reasoningItemId;
          reasoningItemId = null;
          emitDeltas(threadId, [
            {
              kind: "item.textClose",
              channel: "reasoningText",
              key: { providerItemId: id },
              providerTurnId: turnId,
              text: reasoningText,
            },
            {
              kind: "item.close",
              key: { providerItemId: id },
              providerTurnId: turnId,
              status: "completed",
              item: {
                type: "reasoning",
                content: reasoningText ? [reasoningText] : [],
                summary: [],
              },
            },
          ]);
        };

        const closeMessageIfOpen = (status: "completed" | "interrupted") => {
          if (!messageItemId) return;
          const id = messageItemId;
          messageItemId = null;
          emitDeltas(threadId, [
            {
              kind: "item.textClose",
              channel: "agentMessage",
              key: { providerItemId: id },
              providerTurnId: turnId,
              text: messageText,
            },
            {
              kind: "item.close",
              key: { providerItemId: id },
              providerTurnId: turnId,
              status,
              item: {
                type: "agentMessage",
                text: messageText,
              },
            },
          ]);
        };

        // One interval per API invocation, including prefill, hidden reasoning,
        // tool-argument generation and transport. Never include tool execution.
        const requestClock = performance.now();
        let firstTokenMs: number | null = null;
        const completion = await openAiClient.streamChatCompletion({
          baseUrl: runtime.provider.baseUrl,
          fallbackBaseUrl: runtime.provider.fallbackBaseUrl ?? null,
          apiKey: runtime.apiKey,
          proxyUrl: runtime.proxyUrl,
          apiMode: runtime.provider.apiMode,
          clientProfile: runtime.provider.clientProfile,
          sessionId: threadId,
          model,
          providerRouting,
          messages: requestMessages,
          tools: openAiTools,
          reasoningEffort: session.reasoningLevel,
          timeoutMs: runtime.requestTimeoutMs,
          signal: controller.signal,
          onResponseHeaders: (headers) => {
            const picked = pickRateLimitHeaders(headers);
            if (Object.keys(picked).length > 0) lastRateLimitHeaders = picked;
          },
          onEvent: (event) => {
            if (controller.signal.aborted) return;
            if (firstTokenMs === null && (
              (event.type === "reasoning_delta" || event.type === "text_delta") && event.text.length > 0 ||
              event.type === "tool_call_delta" && Boolean(event.argumentsDelta)
            )) firstTokenMs = performance.now() - requestClock;
            if (event.type === "reasoning_delta") {
              if (!reasoningItemId) {
                itemSeq += 1;
                reasoningItemId = `${turnId}_reason_${itemSeq}`;
                emitDeltas(threadId, [
                  {
                    kind: "item.open",
                    key: { providerItemId: reasoningItemId },
                    providerTurnId: turnId,
                    presentation: experimental_REASONING_PRESENTATION,
                    item: { type: "reasoning", content: [], summary: [] },
                  },
                ]);
              }
              reasoningText += event.text;
              emitDeltas(threadId, [
                {
                  kind: "item.textDelta",
                  channel: "reasoningText",
                  key: { providerItemId: reasoningItemId },
                  providerTurnId: turnId,
                  text: event.text,
                },
              ]);
            } else if (event.type === "text_delta") {
              if (firstTokenAt === null) firstTokenAt = Date.now();
              visibleChars += event.text.length;
              closeReasoningIfOpen();
              if (!messageItemId) {
                itemSeq += 1;
                messageItemId = `${turnId}_msg_${itemSeq}`;
                emitDeltas(threadId, [
                  {
                    kind: "item.open",
                    key: { providerItemId: messageItemId },
                    providerTurnId: turnId,
                    item: { type: "agentMessage", text: "" },
                  },
                ]);
              }
              messageText += event.text;
              emitDeltas(threadId, [
                {
                  kind: "item.textDelta",
                  channel: "agentMessage",
                  key: { providerItemId: messageItemId },
                  providerTurnId: turnId,
                  text: event.text,
                },
              ]);
            }
          },
        });

        const requestDurationMs = performance.now() - requestClock;
        closeReasoningIfOpen();
        closeMessageIfOpen(controller.signal.aborted ? "interrupted" : "completed");

        recordSpeedSample({
          providerId: runtime.provider.id,
          providerName: runtime.provider.displayName,
          threadId,
          providerTurnId: turnId,
          messageItemId: null,
          model,
          apiMode: runtime.provider.apiMode,
          requestStartedAt,
          firstTokenAt,
          endedAt: Date.now(),
          outputTokens: completion.usage?.outputTokens ?? estimateTokens(messageText),
          reasoningTokens: completion.usage?.reasoningOutputTokens ?? 0,
          estimated: completion.usage === null,
          chars: visibleChars,
          text: messageText,
          contextTokens: completion.usage?.totalTokens ?? null,
        });

        if (lastRateLimitHeaders) {
          const capturedAt = Date.now();
          const windows = windowsFromHeaders(lastRateLimitHeaders, capturedAt);
          if (windows.length > 0) {
            writeLimitSnapshot(options.getBridgeDataDir(), {
              providerId: runtime.provider.id,
              capturedAt,
              windows,
              headers: lastRateLimitHeaders,
            });
          }
        }

        const contextSize = cachedModelContextWindow ?? runtime.provider.contextWindow ?? null;

        if (!controller.signal.aborted) {
          emitDeltas(threadId, [
            {
              kind: "extension.state",
              extensionKind: REQUEST_METRICS_KIND,
              payload: {
                version: 1,
                requestId: `${turnId}-request-${iteration}`,
                providerId: session.providerId,
                providerTurnId: turnId,
                model,
                startedAt: requestStartedAt,
                completedAt: Date.now(),
                durationMs: requestDurationMs,
                ttftMs: firstTokenMs,
                timingSource: "client-request",
                usage: completion.usage
                  ? {
                      ...completion.usage,
                      reasoningOutputTokens: completion.usage.reasoningOutputTokens ?? 0,
                    }
                  : null,
              },
            },
          ]);
        }

        if (completion.usage) {
          const lastBreakdown: ThreadEventTokenUsageBreakdown = {
            inputTokens: completion.usage.inputTokens,
            // Core requires a numeric field. The extension preserves unknown (null).
            cachedInputTokens: completion.usage.cachedInputTokens ?? 0,
            outputTokens: completion.usage.outputTokens,
            reasoningOutputTokens: completion.usage.reasoningOutputTokens ?? 0,
            totalTokens: completion.usage.totalTokens,
          };
          totalUsage = addTokenUsage(totalUsage, lastBreakdown);
          emitDeltas(threadId, [
            {
              kind: "usage",
              providerTurnId: turnId,
              last: lastBreakdown,
              total: totalUsage,
              modelContextWindow: contextSize,
            },
            ...(contextSize === null
              ? []
              : [
                  {
                    kind: "contextWindow" as const,
                    attach: "open" as const,
                    estimated: false,
                    providerTurnId: turnId,
                    used: lastBreakdown.totalTokens,
                    size: contextSize,
                  },
                ]),
          ]);

          if (contextSize !== null) {
            writeContextUsage(options.getBridgeDataDir(), threadId, {
              used: lastBreakdown.totalTokens,
              size: contextSize,
              providerId: runtime.provider.id,
              at: Date.now(),
            });
          }
        }

        if (controller.signal.aborted) {
          if (completion.text || completion.reasoning) {
            session.messages.push({
              role: "assistant",
              content: completion.text || null,
              ...(completion.reasoning ? { reasoning_content: completion.reasoning } : {}),
            });
            sessions.persist(session);
          }
          break;
        }

        session.messages.push({
          role: "assistant",
          content: completion.text || null,
          ...(completion.reasoning ? { reasoning_content: completion.reasoning } : {}),
          ...(completion.toolCalls.length > 0 ? { tool_calls: completion.toolCalls } : {}),
        });
        sessions.persist(session);

        if (completion.toolCalls.length > 0) {
          for (const call of completion.toolCalls) {
            if (controller.signal.aborted) break;

            const toolName = call.function.name;
            const parsedArgs = safeParseJsonObject(call.function.arguments);
            itemSeq += 1;
            const toolItemId = `${turnId}_tool_${itemSeq}`;

            if (isBuiltinTool(toolName)) {
              emitDeltas(threadId, [
                {
                  kind: "item.open",
                  key: { providerItemId: toolItemId },
                  providerTurnId: turnId,
                  item: toDeltaOpenItem(toolName, parsedArgs, session.cwd),
                },
              ]);

              const result = await executeBuiltinTool(toolName, parsedArgs, {
                cwd: session.cwd,
                planMode: session.planMode,
                disallowedTools: session.disallowedTools,
                signal: controller.signal,
              });

              const closed = toDeltaCloseItem(result);
              emitDeltas(threadId, [
                {
                  kind: "item.close",
                  key: { providerItemId: toolItemId },
                  providerTurnId: turnId,
                  status: controller.signal.aborted
                    ? "interrupted"
                    : result.isError
                      ? "failed"
                      : "completed",
                  item: closed.item,
                  exitCode: closed.exitCode,
                  aggregatedOutput: closed.aggregatedOutput,
                },
              ]);

              session.messages.push({
                role: "tool",
                tool_call_id: call.id,
                name: toolName,
                content: result.output,
              });
            } else {
              // Forward dynamic tool via BB inbound item/tool/call
              const startedAt = Date.now();
              emitDeltas(threadId, [
                {
                  kind: "item.open",
                  key: { providerItemId: toolItemId },
                  providerTurnId: turnId,
                  item: {
                    type: "tool",
                    tool: toolName,
                    args: parsedArgs,
                  },
                },
              ]);

              const forwarded = await pendingToolCalls.forwardToolCall({
                arguments: parsedArgs,
                providerThreadId,
                scope,
                threadId,
                toolName,
              });

              emitDeltas(threadId, [
                {
                  kind: "item.close",
                  key: { providerItemId: toolItemId },
                  providerTurnId: turnId,
                  status: forwarded.isError ? "failed" : "completed",
                  item: {
                    type: "tool",
                    tool: toolName,
                    args: parsedArgs,
                    durationMs: Date.now() - startedAt,
                    ...(forwarded.isError
                      ? { error: forwarded.content }
                      : { result: forwarded.content }),
                  },
                },
              ]);

              session.messages.push({
                role: "tool",
                tool_call_id: call.id,
                name: toolName,
                content: forwarded.content,
              });
            }
          }

          sessions.persist(session);
          continue;
        }

        if (activeTurn.steerQueue.length > 0) {
          const nextSteer = mergeUserContents(activeTurn.steerQueue.splice(0));
          session.messages.push({ role: "user", content: nextSteer });
          sessions.persist(session);
          continue;
        }

        break;
      }

      sessions.persist(session);

      if (controller.signal.aborted) {
        emitDeltas(threadId, [
          { kind: "turn.mainRun", state: "idle" },
          { kind: "turn.boundary", status: "interrupted", providerTurnId: turnId },
        ]);
      } else {
        emitDeltas(threadId, [
          { kind: "turn.mainRun", state: "idle" },
          { kind: "turn.boundary", status: "completed", providerTurnId: turnId },
        ]);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        emitDeltas(threadId, [
          { kind: "turn.mainRun", state: "idle" },
          { kind: "turn.boundary", status: "interrupted", providerTurnId: turnId },
        ]);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        const category = classifyProviderErrorCategory(err);
        if (err instanceof OpenAiHttpError && err.isAuthError) {
          emitProviderRecovery(threadId, "authRequired", message, false);
        } else if (err instanceof OpenAiHttpError && err.status === 429) {
          emitProviderRecovery(threadId, "rateLimited", message, true);
        }

        emitDeltas(threadId, [
          {
            kind: "provider.error",
            providerTurnId: turnId,
            message,
            category,
            errorInfo: {
              category,
              httpStatusCode: err instanceof OpenAiHttpError ? err.status : null,
              providerCode: null,
            },
            willRetry: false,
            settlesTurn: true,
          },
          { kind: "turn.mainRun", state: "idle" },
          {
            kind: "turn.boundary",
            status: "failed",
            providerTurnId: turnId,
            error: { message },
          },
        ]);
      }
    } finally {
      pendingToolCalls.resolvePendingToolCalls(scope, "Turn ended before tool call completed.");
      if (activeTurns.get(providerThreadId) === activeTurn) {
        activeTurns.delete(providerThreadId);
      }
      activeTurn.resolveSettled();
    }
  };

  const parseParams = <T>(
    id: string | number,
    schema: { safeParse(input: unknown): { success: true; data: T } | { success: false; error: { message: string } } },
    params: unknown,
  ): T | null => {
    const res = schema.safeParse(params);
    if (!res.success) {
      io.sendError(id, BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS, res.error.message);
      return null;
    }
    return res.data;
  };

  const handleRequest = async (request: {
    id: string | number;
    method: string;
    params?: Record<string, unknown>;
  }): Promise<void> => {
    const params = request.params ?? {};

    switch (request.method) {
      case BRIDGE_REQUEST_METHODS.initialize: {
        if (!parseParams(request.id, initializeParamsSchema, params)) return;
        io.sendResult(request.id, {
          protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
          capabilities: {
            sessionRestore: true,
            fork: "tip",
            grammarVersions: [THREAD_DELTA_GRAMMAR_V3, THREAD_DELTA_GRAMMAR_V3],
            steerMode: "queue",
            approvalEnforcedBy: "runtime",
            commands: { list: false },
            skills: { configure: false },
            threadArchive: false,
            threadRename: false,
            threadGoalClear: false,
          },
        });
        return;
      }

      case BRIDGE_REQUEST_METHODS.modelList: {
        if (!parseParams(request.id, modelListParamsSchema, params)) return;
        const providerId = extractProviderId(params);
        if (!providerId) {
          io.sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
            "model/list requires providerOptions.providerId.",
          );
          return;
        }

        const bridgeDataDir = options.getBridgeDataDir();
        const reasoningCache: ReasoningLevelsCacheContext = {
          dataDir: bridgeDataDir,
          providerId,
        };
        const runtime = readRuntimeProvider(bridgeDataDir, providerId);
        if (!runtime.provider.discoverModels) {
          io.sendResult(request.id, {
            models: mapModelsToAvailable(
              [],
              runtime.provider.displayName,
              runtime.provider.defaultModel,
              reasoningCache,
            ),
            selectedOnlyModels: [],
          });
          return;
        }
        try {
          const models = await openAiClient.listModels({
            baseUrl: runtime.provider.baseUrl,
            fallbackBaseUrl: runtime.provider.fallbackBaseUrl ?? null,
            apiKey: runtime.apiKey,
            proxyUrl: runtime.proxyUrl,
            apiMode: runtime.provider.apiMode,
            clientProfile: runtime.provider.clientProfile,
            timeoutMs: runtime.requestTimeoutMs,
          });
          for (const entry of models) {
            const key = `${providerId}:${entry.id}`;
            if (entry.contextWindow) contextWindowCache.set(key, entry.contextWindow);
            else contextWindowCache.delete(key);
          }
          io.sendResult(request.id, {
            models: mapModelsToAvailable(
              models,
              runtime.provider.displayName,
              runtime.provider.defaultModel,
              reasoningCache,
            ),
            selectedOnlyModels: [],
          });
        } catch (err) {
          if (err instanceof OpenAiHttpError && err.isAuthError) {
            throw new experimental_BridgeRecoveryError({
              code: BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
              message: `Authentication failed for "${runtime.provider.displayName}" (HTTP ${err.status}).`,
              recovery: {
                kind: "authRequired",
                message: `API key for "${runtime.provider.displayName}" was rejected (HTTP ${err.status}).`,
                retryable: false,
              },
              cause: err,
            });
          }

          if (runtime.provider.defaultModel) {
            io.sendResult(request.id, {
              models: mapModelsToAvailable(
                [],
                runtime.provider.displayName,
                runtime.provider.defaultModel,
                reasoningCache,
              ),
              selectedOnlyModels: [],
            });
            return;
          }

          throw err;
        }
        return;
      }

      case BRIDGE_REQUEST_METHODS.providerHealth: {
        io.sendResult(request.id, { supported: false });
        return;
      }

      case BRIDGE_REQUEST_METHODS.providerUsage: {
        const usageProviderId = extractProviderId(params);
        if (!usageProviderId) {
          io.sendResult(request.id, { supported: false });
          return;
        }
        const dataDir = options.getBridgeDataDir();
        const windows = [...(readLimitSnapshots(dataDir)[usageProviderId]?.windows ?? [])];
        try {
          const runtime = readRuntimeProvider(dataDir, usageProviderId);
          const budget = budgetWindow(
            usageProviderId,
            runtime.provider.tokenBudget,
            readSpeedSamples(dataDir, 4000),
          );
          if (budget) windows.push(budget);
        } catch {
          // A disabled or missing provider still reports its header windows.
        }
        if (windows.length === 0) {
          io.sendResult(request.id, { supported: false });
          return;
        }
        io.sendResult(request.id, {
          supported: true,
          usage: {
            status: "ok",
            accountEmail: null,
            planLabel: null,
            windows: windows.map((window) => ({
              label: window.label,
              usedPercent: window.usedPercent,
              resetsAt: window.resetsAt,
            })),
          },
        });
        return;
      }

      case BRIDGE_REQUEST_METHODS.threadStart: {
        const parsed = parseParams(request.id, threadStartParamsSchema, params);
        if (!parsed) return;
        const providerId = extractProviderId(params, parsed.options);
        if (!providerId) {
          io.sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.INVALID_PARAMS,
            "thread/start requires options.providerOptions.providerId.",
          );
          return;
        }

        const session = sessions.create({
          threadId: parsed.threadId,
          providerId,
          cwd: parsed.cwd,
          model: parsed.options.model ?? null,
          instructions: parsed.options.instructions ?? null,
          reasoningLevel: parsed.options.reasoningLevel ?? null,
          planMode: extractPlanMode(parsed.options),
          dynamicTools: parsed.dynamicTools ?? [],
          disallowedTools: parsed.disallowedTools ?? [],
        });

        emitThreadIdentity(parsed.threadId, session.providerThreadId);
        io.sendResult(request.id, {
          providerThreadId: session.providerThreadId,
          sessionRestorable: true,
        });
        return;
      }

      case BRIDGE_REQUEST_METHODS.threadResume: {
        const parsed = parseParams(request.id, threadResumeParamsSchema, params);
        if (!parsed) return;
        const providerId = extractProviderId(params, parsed.options) ?? undefined;
        const session = sessions.resume(parsed.providerThreadId, {
          threadId: parsed.threadId,
          cwd: parsed.cwd,
          providerId,
          model: parsed.options.model ?? undefined,
          instructions: parsed.options.instructions ?? undefined,
          reasoningLevel: parsed.options.reasoningLevel ?? undefined,
          planMode: extractPlanMode(parsed.options),
          dynamicTools: parsed.dynamicTools,
          disallowedTools: parsed.disallowedTools,
        });

        emitThreadIdentity(parsed.threadId, session.providerThreadId);
        io.sendResult(request.id, {
          providerThreadId: session.providerThreadId,
          sessionRestorable: true,
        });
        return;
      }

      case BRIDGE_REQUEST_METHODS.threadFork: {
        const parsed = parseParams(request.id, threadForkParamsSchema, params);
        if (!parsed) return;
        if (parsed.sourceProviderCheckpointId) {
          io.sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.FORK_CHECKPOINT_UNSUPPORTED,
            "Checkpoint fork is not supported; only tip fork is supported.",
          );
          return;
        }

        const forked = sessions.fork(parsed.sourceProviderThreadId, {
          threadId: parsed.threadId,
          cwd: parsed.cwd,
          model: parsed.options.model ?? undefined,
          instructions: parsed.options.instructions ?? undefined,
          reasoningLevel: parsed.options.reasoningLevel ?? undefined,
          planMode: extractPlanMode(parsed.options),
          dynamicTools: parsed.dynamicTools,
          disallowedTools: parsed.disallowedTools,
        });

        emitThreadIdentity(parsed.threadId, forked.providerThreadId);
        io.sendResult(request.id, {
          providerThreadId: forked.providerThreadId,
          sessionRestorable: true,
        });
        return;
      }

      case BRIDGE_REQUEST_METHODS.turnStart: {
        const parsed = parseParams(request.id, turnStartParamsSchema, params);
        if (!parsed) return;
        const session = sessions.get(parsed.providerThreadId);
        if (!session) {
          throw new experimental_BridgeRecoveryError({
            code: BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
            message: `Session "${parsed.providerThreadId}" not found.`,
            recovery: {
              kind: "restartRecommended",
              message: "Session is not active or persisted. Start a new thread.",
              retryable: false,
            },
          });
        }

        const existingActive = activeTurns.get(parsed.providerThreadId);
        if (existingActive) {
          existingActive.controller.abort(new Error("Superseded by a new turn."));
          await existingActive.settled;
        }

        const nextProviderId = extractProviderId(params, parsed.options);
        if (nextProviderId) {
          session.providerId = nextProviderId;
        }
        session.threadId = parsed.threadId;
        if (parsed.options.model !== undefined) {
          session.model = parsed.options.model ?? null;
        }
        if (parsed.options.instructions !== undefined) {
          session.instructions = parsed.options.instructions ?? null;
        }
        if (parsed.options.reasoningLevel !== undefined) {
          session.reasoningLevel = parsed.options.reasoningLevel ?? null;
        }
        session.planMode = extractPlanMode(parsed.options);

        const turnId = `turn_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const controller = new AbortController();
        let resolveSettled!: () => void;
        const settled = new Promise<void>((resolve) => {
          resolveSettled = resolve;
        });

        const activeTurn: ActiveTurn = {
          turnId,
          threadId: parsed.threadId,
          providerThreadId: parsed.providerThreadId,
          cwd: session.cwd,
          controller,
          scope: {},
          steerQueue: [],
          settled,
          resolveSettled,
        };

        activeTurns.set(parsed.providerThreadId, activeTurn);

        io.sendResult(request.id, {
          threadId: parsed.threadId,
          providerTurnId: turnId,
        });

        const promptContent = extractUserContent(parsed.input, session.cwd);
        void executeTurnLoop(session, activeTurn, parsed.clientRequestId, promptContent);
        return;
      }

      case BRIDGE_REQUEST_METHODS.turnSteer: {
        const parsed = parseParams(request.id, turnSteerParamsSchema, params);
        if (!parsed) return;
        const active = findActiveTurn(parsed.providerThreadId, parsed.threadId);
        if (!active) {
          io.sendError(
            request.id,
            BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN,
            "No active turn to steer.",
          );
          return;
        }

        const steerContent = extractUserContent(parsed.input, active.cwd);
        if (hasUserContent(steerContent)) {
          active.steerQueue.push(steerContent);
        }
        emitDeltas(parsed.threadId, [
          {
            kind: "input.accepted",
            clientRequestId: parsed.clientRequestId,
            providerTurnId: active.turnId,
          },
        ]);
        io.sendResult(request.id, { accepted: true });
        return;
      }

      case BRIDGE_REQUEST_METHODS.threadStop: {
        const parsed = parseParams(request.id, threadStopParamsSchema, params);
        if (!parsed) return;
        if (parsed.intent === "interrupt") {
          const active = findActiveTurn(parsed.providerThreadId, parsed.threadId);
          if (active) {
            active.controller.abort(new Error("Interrupted by thread/stop."));
            pendingToolCalls.resolvePendingToolCalls(
              active.scope,
              "Interrupted by thread/stop.",
            );
            await active.settled;
          }
        } else {
          // intent === "release": evict from memory without fabricating interruption or deleting disk state
          sessions.release(parsed.providerThreadId);
        }
        io.sendResult(request.id, { threadId: parsed.threadId });
        return;
      }

      case BRIDGE_REQUEST_METHODS.threadDiscard: {
        const parsed = parseParams(request.id, threadDiscardParamsSchema, params);
        if (!parsed) return;
        const active = findActiveTurn(parsed.providerThreadId, parsed.threadId);
        if (active) {
          active.controller.abort(new Error("Thread discarded."));
          pendingToolCalls.resolvePendingToolCalls(active.scope, "Thread discarded.");
          await active.settled;
        }
        sessions.discard(parsed.providerThreadId);
        io.sendResult(request.id, { threadId: parsed.threadId });
        return;
      }

      default: {
        io.sendError(
          request.id,
          BRIDGE_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          `Unknown bridge method: ${request.method}`,
        );
      }
    }
  };

  const handleLine = createBridgeLineHandler({
    handleParsedMessage: (message: unknown) => {
      const maybeResponse = decodeBridgeJsonRpcResponse(message);
      if (maybeResponse) {
        pendingToolCalls.handleToolCallResponse(maybeResponse);
        return;
      }

      const parsed = bridgeRequestEnvelopeSchema.safeParse(message);
      if (!parsed.success) {
        return;
      }

      runBridgeRequest({
        request: parsed.data,
        handleRequest,
        sendError: io.sendError,
      });
    },
  });

  const dispose = (): void => {
    for (const active of activeTurns.values()) {
      active.controller.abort(new Error("Bridge shutting down."));
      pendingToolCalls.resolvePendingToolCalls(active.scope, "Bridge shutting down.");
    }
  };

  return { handleLine, dispose };
}
