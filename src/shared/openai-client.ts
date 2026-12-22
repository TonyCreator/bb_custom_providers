// TypeScript | src/shared/openai-client.ts | Multi-protocol LLM HTTP/SSE client (Chat Completions, Responses API, Anthropic Messages)

import { fetchWithProxy } from "./proxy-transport.ts";
import { normalizeBaseUrl } from "./secret-utils.ts";
import {
  DEFAULT_VOICE_LANGUAGE,
  normalizeProviderNames,
  type ApiMode,
  type ClientProfile,
  type OpenRouterRouting,
  type ProviderRouting,
  type VoiceLanguage,
} from "./schemas.ts";

export class OpenAiHttpError extends Error {
  readonly status: number;
  readonly body: string;
  readonly isAuthError: boolean;

  constructor(status: number, body: string, message?: string) {
    const preview = body.trim().slice(0, 300);
    super(message ?? `HTTP ${status}${preview ? `: ${preview}` : ""}`);
    this.name = "OpenAiHttpError";
    this.status = status;
    this.body = body;
    this.isAuthError = status === 401 || status === 403;
  }
}

export interface OpenAiModelInfo {
  id: string;
  ownedBy?: string;
  contextWindow?: number;
  /** Reasoning effort names advertised by the provider for this model. */
  reasoningEfforts?: string[];
  /** Default reasoning effort advertised by the provider for this model. */
  defaultReasoningEffort?: string;
}

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export type OpenAiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: string } };

export type OpenAiChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | OpenAiContentPart[] }
  | {
      role: "assistant";
      content: string | null;
      reasoning_content?: string;
      tool_calls?: OpenAiToolCall[];
    }
  | { role: "tool"; tool_call_id: string; name?: string; content: string };

export interface OpenAiToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface OpenAiUsage {
  inputTokens: number;
  /** null means the upstream did not report cache usage. */
  cachedInputTokens: number | null;
  /** Subset of outputTokens, never an additional token count. */
  reasoningOutputTokens?: number;
  outputTokens: number;
  totalTokens: number;
}

export type OpenAiStreamEvent =
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | {
      type: "tool_call_delta";
      index: number;
      id?: string;
      name?: string;
      argumentsDelta?: string;
    }
  | { type: "usage"; usage: OpenAiUsage }
  | { type: "finish"; reason: string | null };

export interface EndpointFallbackEvent {
  fromBaseUrl: string;
  toBaseUrl: string;
  reason: string;
}

export interface ListModelsParams {
  baseUrl: string;
  fallbackBaseUrl?: string | null;
  apiKey?: string | null;
  proxyUrl?: string | null;
  apiMode?: ApiMode;
  clientProfile?: ClientProfile;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEndpointFallback?: (event: EndpointFallbackEvent) => void;
}

export interface StreamChatCompletionParams {
  baseUrl: string;
  fallbackBaseUrl?: string | null;
  apiKey?: string | null;
  proxyUrl?: string | null;
  apiMode?: ApiMode;
  clientProfile?: ClientProfile;
  sessionId?: string;
  model: string;
  messages: OpenAiChatMessage[];
  tools?: OpenAiToolDefinition[];
  reasoningEffort?: string | null;
  maxTokens?: number;
  /** OpenRouter provider routing: either OpenRouterRouting config or per-model ProviderRouting. */
  providerRouting?: OpenRouterRouting | ProviderRouting | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: OpenAiStreamEvent) => void;
  /** Receives the transport response headers, for rate-limit telemetry. */
  onResponseHeaders?: (headers: Headers) => void;
  onEndpointFallback?: (event: EndpointFallbackEvent) => void;
}

export interface ChatCompletionResult {
  text: string;
  reasoning: string;
  toolCalls: OpenAiToolCall[];
  usage: OpenAiUsage | null;
  finishReason: string | null;
}

export type AudioTranscoder = (audio: File) => Promise<File | null>;

export interface TranscribeAudioParams {
  baseUrl: string;
  fallbackBaseUrl?: string | null;
  apiKey?: string | null;
  proxyUrl?: string | null;
  model: string;
  audio: File;
  hint?: string | null;
  language?: VoiceLanguage | null;
  customPrompt?: string | null;
  clientProfile?: ClientProfile | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  transcodeToWav?: AudioTranscoder | null;
  onEndpointFallback?: (event: EndpointFallbackEvent) => void;
}

export interface OpenAiClient {
  listModels(params: ListModelsParams): Promise<OpenAiModelInfo[]>;
  streamChatCompletion(params: StreamChatCompletionParams): Promise<ChatCompletionResult>;
  transcribeAudio?(params: TranscribeAudioParams): Promise<string>;
}

const CODEX_CLIENT_ORIGINATOR = "codex_cli_rs";
const CODEX_CLIENT_VERSION = "0.55.0";
const OPENCODE_CLIENT_VERSION = "0.15.0";

function codexPlatformTag(): string {
  const platform =
    process.platform === "darwin"
      ? "Mac OS"
      : process.platform === "win32"
        ? "Windows"
        : process.platform === "linux"
          ? "Linux"
          : process.platform;
  const arch =
    process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x86_64" : process.arch;
  return `${platform}; ${arch}`;
}

export function buildCodexClientHeaders(sessionId: string): Record<string, string> {
  return {
    originator: CODEX_CLIENT_ORIGINATOR,
    version: CODEX_CLIENT_VERSION,
    session_id: sessionId,
    "User-Agent": `${CODEX_CLIENT_ORIGINATOR}/${CODEX_CLIENT_VERSION} (${codexPlatformTag()})`,
  };
}

export function buildOpenCodeClientHeaders(): Record<string, string> {
  return {
    originator: "opencode",
    "x-opencode-version": OPENCODE_CLIENT_VERSION,
    "User-Agent": `opencode/${OPENCODE_CLIENT_VERSION} (${codexPlatformTag()})`,
  };
}

export function buildClientProfileHeaders(
  profile: ClientProfile,
  sessionId: string,
): Record<string, string> {
  if (profile === "codex") return buildCodexClientHeaders(sessionId);
  if (profile === "opencode") return { ...buildOpenCodeClientHeaders(), session_id: sessionId };
  return {};
}

function buildAuthHeaders(
  apiKey: string | null | undefined,
  options?: {
    json?: boolean;
    anthropic?: boolean;
    clientProfile?: ClientProfile;
    sessionId?: string;
  },
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options?.json) {
    headers["Content-Type"] = "application/json";
  }
  const trimmedKey = apiKey?.trim() ?? "";
  if (trimmedKey.length > 0) {
    headers.Authorization = `Bearer ${trimmedKey}`;
    if (options?.anthropic) {
      headers["x-api-key"] = trimmedKey;
    }
  }
  if (options?.anthropic) {
    headers["anthropic-version"] = "2023-06-01";
  }
  if (options?.clientProfile === "codex") {
    Object.assign(headers, buildCodexClientHeaders(options.sessionId ?? randomClientSessionId()));
  } else if (options?.clientProfile === "opencode") {
    Object.assign(headers, buildClientProfileHeaders("opencode", options.sessionId ?? randomClientSessionId()));
  }
  return headers;
}

function randomClientSessionId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractContextWindow(record: Record<string, unknown>): number | undefined {
  const candidates = [
    record.context_length,
    record.context_window,
    record.max_context_length,
    record.max_model_len,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return Math.floor(candidate);
    }
  }
  return undefined;
}

function extractReasoningEfforts(record: Record<string, unknown>): string[] | undefined {
  const raw = record.supported_reasoning_levels ?? record.supportedReasoningLevels;
  if (!Array.isArray(raw)) return undefined;
  const levels: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      levels.push(item.trim());
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const effort =
      typeof rec.effort === "string"
        ? rec.effort
        : typeof rec.reasoning_effort === "string"
          ? rec.reasoning_effort
          : "";
    if (effort.trim()) levels.push(effort.trim());
  }
  return levels.length > 0 ? levels : undefined;
}

function extractDefaultReasoningEffort(record: Record<string, unknown>): string | undefined {
  const raw =
    record.default_reasoning_level ??
    record.defaultReasoningEffort ??
    record.default_reasoning_effort;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function parseModelsPayload(payload: unknown): OpenAiModelInfo[] {
  const rawLists: unknown[][] = [];
  if (Array.isArray(payload)) {
    rawLists.push(payload);
  } else {
    const rec = asRecord(payload);
    if (rec) {
      // Providers such as CheapVibeCode return both the OpenAI-style "data"
      // list and a Codex-style "models" catalog. The catalog carries reasoning
      // efforts, so read both lists and merge entries by model id.
      if (Array.isArray(rec.data)) rawLists.push(rec.data);
      if (Array.isArray(rec.models)) rawLists.push(rec.models);
    }
  }

  const byId = new Map<string, OpenAiModelInfo>();
  for (const rawList of rawLists) {
    for (const item of rawList) {
      if (typeof item === "string" && item.trim()) {
        const id = item.trim();
        if (!byId.has(id)) byId.set(id, { id });
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      const rawId =
        typeof rec.id === "string"
          ? rec.id
          : typeof rec.name === "string"
            ? rec.name
            : typeof rec.slug === "string"
              ? rec.slug
              : "";
      const id = rawId.trim();
      if (!id) continue;
      const ownedBy =
        typeof rec.owned_by === "string"
          ? rec.owned_by
          : typeof rec.company === "string"
            ? rec.company
            : undefined;
      const contextWindow = extractContextWindow(rec);
      const reasoningEfforts = extractReasoningEfforts(rec);
      const defaultReasoningEffort = extractDefaultReasoningEffort(rec);
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, { id, ownedBy, contextWindow, reasoningEfforts, defaultReasoningEffort });
        continue;
      }
      if (!existing.ownedBy && ownedBy) existing.ownedBy = ownedBy;
      if (!existing.contextWindow && contextWindow) existing.contextWindow = contextWindow;
      if (!existing.reasoningEfforts && reasoningEfforts) existing.reasoningEfforts = reasoningEfforts;
      if (!existing.defaultReasoningEffort && defaultReasoningEffort) {
        existing.defaultReasoningEffort = defaultReasoningEffort;
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function parseUsageRecord(raw: unknown): OpenAiUsage | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const promptTokens =
    typeof rec.prompt_tokens === "number"
      ? rec.prompt_tokens
      : typeof rec.input_tokens === "number"
        ? rec.input_tokens
        : 0;
  const completionTokens =
    typeof rec.completion_tokens === "number"
      ? rec.completion_tokens
      : typeof rec.output_tokens === "number"
        ? rec.output_tokens
        : 0;
  const totalTokens =
    typeof rec.total_tokens === "number" ? rec.total_tokens : promptTokens + completionTokens;

  const promptDetails = asRecord(rec.prompt_tokens_details) ?? asRecord(rec.input_tokens_details);
  const cachedTokens =
    typeof promptDetails?.cached_tokens === "number"
      ? promptDetails.cached_tokens
      : typeof rec.cache_read_input_tokens === "number"
        ? rec.cache_read_input_tokens
        : typeof rec.cached_tokens === "number"
          ? rec.cached_tokens
          : null;
  const outputDetails = asRecord(rec.completion_tokens_details) ?? asRecord(rec.output_tokens_details);
  const reasoningTokens = outputDetails?.reasoning_tokens;

  return {
    inputTokens: Math.max(0, Math.floor(promptTokens)),
    cachedInputTokens: typeof cachedTokens === "number" && Number.isFinite(cachedTokens) && cachedTokens >= 0
      ? Math.min(Math.max(0, Math.floor(promptTokens)), Math.floor(cachedTokens)) : null,
    reasoningOutputTokens: typeof reasoningTokens === "number" && Number.isFinite(reasoningTokens)
      ? Math.min(Math.max(0, Math.floor(completionTokens)), Math.max(0, Math.floor(reasoningTokens))) : 0,
    outputTokens: Math.max(0, Math.floor(completionTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
  };
}

function extractTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        const rec = asRecord(part);
        if (rec && typeof rec.text === "string") return rec.text;
        return "";
      })
      .join("");
  }
  return "";
}

async function readSseStream(
  bodyStream: ReadableStream<Uint8Array> | null,
  onEvent: (eventType: string | null, data: string) => boolean | void,
): Promise<void> {
  if (!bodyStream) return;
  const reader = bodyStream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let currentEventType: string | null = null;
  let eventDataLines: string[] = [];
  let streamDone = false;

  const flushEvent = () => {
    const evt = currentEventType;
    currentEventType = null;
    if (eventDataLines.length === 0) return;
    const data = eventDataLines.join("\n").trim();
    eventDataLines = [];
    if (!data) return;
    if (data === "[DONE]") {
      streamDone = true;
      return;
    }
    const shouldStop = onEvent(evt, data);
    if (shouldStop === true) {
      streamDone = true;
    }
  };

  const consumeLine = (line: string) => {
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (clean === "") {
      flushEvent();
      return;
    }
    if (clean.startsWith(":")) {
      return;
    }
    if (clean.startsWith("event:")) {
      currentEventType = clean.slice(6).trim();
      return;
    }
    if (clean.startsWith("data:")) {
      eventDataLines.push(clean.slice(5).trimStart());
    }
  };

  try {
    while (!streamDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        consumeLine(line);
        if (streamDone) break;
      }
    }
    buffer += decoder.decode();
    if (!streamDone && buffer.length > 0) {
      for (const line of buffer.split("\n")) {
        consumeLine(line);
        if (streamDone) break;
      }
    }
    flushEvent();
  } finally {
    reader.releaseLock();
  }
}

function finalizeToolCalls(
  toolCallsByIndex: Map<number, { id: string; name: string; arguments: string }>,
): OpenAiToolCall[] {
  return Array.from(toolCallsByIndex.entries())
    .sort(([a], [b]) => a - b)
    .filter(([, entry]) => entry.name.trim().length > 0)
    .map(([index, entry]) => ({
      id: entry.id || `call_${index}`,
      type: "function",
      function: {
        name: entry.name,
        arguments: entry.arguments || "{}",
      },
    }));
}

function splitSystemAndConversation(messages: readonly OpenAiChatMessage[]): {
  instructions: string;
  rest: OpenAiChatMessage[];
} {
  const systemParts: string[] = [];
  const rest: OpenAiChatMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim()) {
        systemParts.push(msg.content);
      }
    } else {
      rest.push(msg);
    }
  }
  return { instructions: systemParts.join("\n\n"), rest };
}

export function toResponsesInput(messages: readonly OpenAiChatMessage[]): {
  instructions: string;
  input: unknown[];
} {
  const { instructions, rest } = splitSystemAndConversation(messages);
  return { instructions, input: buildResponsesInput(rest) };
}

function buildResponsesInput(messages: readonly OpenAiChatMessage[]): unknown[] {
  const input: unknown[] = [];
  for (const msg of messages) {
    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        input.push({
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: msg.content }],
        });
      } else {
        const content = msg.content.map((part) =>
          part.type === "image_url"
            ? { type: "input_image", image_url: part.image_url.url }
            : part.type === "input_audio"
              ? { type: "input_audio", input_audio: part.input_audio }
              : { type: "input_text", text: part.text },
        );
        input.push({ type: "message", role: "user", content });
      }
    } else if (msg.role === "assistant") {
      if (msg.content && msg.content.length > 0) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: msg.content }],
        });
      }
      if (msg.tool_calls) {
        for (const call of msg.tool_calls) {
          input.push({
            type: "function_call",
            call_id: call.id,
            name: call.function.name,
            arguments: call.function.arguments || "{}",
          });
        }
      }
    } else if (msg.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: msg.tool_call_id,
        output: msg.content,
      });
    }
  }
  return input;
}

/**
 * Renders the OpenRouter `provider` request field from stored routing settings.
 * Returns null when routing is off, so nothing is sent to other gateways.
 */
export function buildOpenRouterProviderParams(
  routing: OpenRouterRouting | null | undefined,
): Record<string, unknown> | null {
  if (!routing) return null;
  const names = normalizeProviderNames(routing.order);
  const hasSort = Boolean(routing.sort && routing.sort !== "default");
  const hasRequireParams = Boolean(routing.requireParameters);
  const hasDataCollection = Boolean(
    routing.dataCollection && routing.dataCollection !== "default",
  );

  if (routing.mode === "auto") {
    if (!hasSort && !hasRequireParams && !hasDataCollection) return null;
  } else if (names.length === 0) {
    if (!hasSort && !hasRequireParams && !hasDataCollection) return null;
  }

  const params: Record<string, unknown> = {};
  if (routing.mode === "only" && names.length > 0) {
    params.only = names;
    params.allow_fallbacks = false;
  } else if (routing.mode === "prefer" && names.length > 0) {
    params.order = names;
    if (!routing.allowFallbacks) {
      params.allow_fallbacks = false;
    }
  }
  if (hasSort) {
    params.sort = routing.sort;
  }
  if (hasRequireParams) {
    params.require_parameters = true;
  }
  if (hasDataCollection) {
    params.data_collection = routing.dataCollection;
  }
  return Object.keys(params).length > 0 ? params : null;
}

function renderProviderRoutingPayload(
  routing: OpenRouterRouting | ProviderRouting | null | undefined,
): Record<string, unknown> | null {
  if (!routing) return null;
  if ("mode" in routing) {
    return buildOpenRouterProviderParams(routing);
  }
  if (routing.order.length > 0) {
    return {
      order: routing.order,
      allow_fallbacks: routing.allowFallbacks,
    };
  }
  return null;
}

function parseJsonObjectOrEmpty(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    const rec = asRecord(parsed);
    return rec ?? { value: parsed };
  } catch {
    return {};
  }
}

function toAnthropicImageSource(url: string): Record<string, unknown> {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(url);
  if (match) {
    return {
      type: "base64",
      media_type: match[1] || "image/png",
      data: match[2] || "",
    };
  }
  return { type: "url", url };
}

function buildAnthropicMessages(messages: readonly OpenAiChatMessage[]): unknown[] {
  const out: Array<{ role: "user" | "assistant"; content: unknown[] }> = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      const blocks =
        typeof msg.content === "string"
          ? [{ type: "text", text: msg.content }]
          : msg.content.map((part) =>
              part.type === "image_url"
                ? { type: "image", source: toAnthropicImageSource(part.image_url.url) }
                : part.type === "text"
                  ? { type: "text", text: part.text }
                  : { type: "text", text: "[audio attachment]" },
            );
      out.push({ role: "user", content: blocks });
    } else if (msg.role === "assistant") {
      const blocks: unknown[] = [];
      if (msg.content && msg.content.length > 0) {
        blocks.push({ type: "text", text: msg.content });
      }
      if (msg.tool_calls) {
        for (const call of msg.tool_calls) {
          blocks.push({
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: parseJsonObjectOrEmpty(call.function.arguments || "{}"),
          });
        }
      }
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: "" });
      }
      out.push({ role: "assistant", content: blocks });
    } else if (msg.role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: msg.tool_call_id,
        content: msg.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        prev.content.push(block);
      } else {
        out.push({ role: "user", content: [block] });
      }
    }
  }
  return out;
}

async function streamOpenAiChatCompletions(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = buildAuthHeaders(params.apiKey, {
    json: true,
    clientProfile: params.clientProfile,
    sessionId: params.sessionId,
  });
  headers.Accept = "text/event-stream, application/json";

  const buildBody = (includeOptionalFields: boolean): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      stream: true,
    };
    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools;
    }
    if (params.maxTokens !== undefined) {
      payload.max_tokens = params.maxTokens;
    }
    const providerField = renderProviderRoutingPayload(params.providerRouting);
    if (providerField) {
      payload.provider = providerField;
    }
    if (includeOptionalFields) {
      payload.stream_options = { include_usage: true };
      if (params.reasoningEffort) {
        payload.reasoning_effort = params.reasoningEffort;
      }
    }
    return payload;
  };

  let response = await fetchWithProxy(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify(buildBody(true)),
      signal: params.signal,
    },
    params.proxyUrl,
    params.timeoutMs,
  );
  params.onResponseHeaders?.(response.headers);

  // Single fallback retry without stream_options / reasoning_effort if server rejects with 400
  if (response.status === 400) {
    const firstBody = await response.text().catch(() => "");
    // Don't waste a retry if endpoint explicitly says /chat/completions is disabled
    if (/chat_completions_disabled|use.*\/responses/i.test(firstBody)) {
      throw new OpenAiHttpError(response.status, firstBody);
    }
    response = await fetchWithProxy(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(buildBody(false)),
        signal: params.signal,
      },
      params.proxyUrl,
      params.timeoutMs,
    );
    params.onResponseHeaders?.(response.headers);
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, errBody);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  // Non-SSE JSON fallback
  if (contentType.includes("application/json")) {
    const rawText = await response.text();
    const payload = asRecord(JSON.parse(rawText));
    const choices = Array.isArray(payload?.choices) ? payload.choices : [];
    const firstChoice = asRecord(choices[0]);
    const message = asRecord(firstChoice?.message);

    const reasoning =
      extractTextContent(message?.reasoning_content) ||
      extractTextContent(message?.reasoning);
    const text = extractTextContent(message?.content);
    const finishReason =
      typeof firstChoice?.finish_reason === "string" ? firstChoice.finish_reason : null;
    const usage = parseUsageRecord(payload?.usage);

    if (reasoning) {
      params.onEvent?.({ type: "reasoning_delta", text: reasoning });
    }
    if (text) {
      params.onEvent?.({ type: "text_delta", text });
    }

    const toolCalls: OpenAiToolCall[] = [];
    if (Array.isArray(message?.tool_calls)) {
      message.tool_calls.forEach((rawCall, index) => {
        const rec = asRecord(rawCall);
        const fn = asRecord(rec?.function);
        const id = typeof rec?.id === "string" && rec.id ? rec.id : `call_${index}`;
        const name = typeof fn?.name === "string" ? fn.name : "";
        const args =
          typeof fn?.arguments === "string"
            ? fn.arguments
            : fn?.arguments !== undefined
              ? JSON.stringify(fn.arguments)
              : "{}";
        if (name) {
          toolCalls.push({
            id,
            type: "function",
            function: { name, arguments: args },
          });
          params.onEvent?.({
            type: "tool_call_delta",
            index,
            id,
            name,
            argumentsDelta: args,
          });
        }
      });
    }

    if (usage) {
      params.onEvent?.({ type: "usage", usage });
    }
    params.onEvent?.({ type: "finish", reason: finishReason });

    return { text, reasoning, toolCalls, usage, finishReason };
  }

  // SSE stream parsing
  let fullText = "";
  let fullReasoning = "";
  let finalUsage: OpenAiUsage | null = null;
  let finishReason: string | null = null;
  const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();

  await readSseStream(response.body, (_evt, rawJson) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }
    const rec = asRecord(parsed);
    if (!rec) return;

    const maybeUsage = parseUsageRecord(rec.usage);
    if (maybeUsage) {
      finalUsage = maybeUsage;
      params.onEvent?.({ type: "usage", usage: maybeUsage });
    }

    const choices = Array.isArray(rec.choices) ? rec.choices : [];
    const firstChoice = asRecord(choices[0]);
    if (!firstChoice) return;

    const delta = asRecord(firstChoice.delta);
    if (delta) {
      const reasoningDelta =
        extractTextContent(delta.reasoning_content) || extractTextContent(delta.reasoning);
      if (reasoningDelta) {
        fullReasoning += reasoningDelta;
        params.onEvent?.({ type: "reasoning_delta", text: reasoningDelta });
      }

      const contentDelta = extractTextContent(delta.content);
      if (contentDelta) {
        fullText += contentDelta;
        params.onEvent?.({ type: "text_delta", text: contentDelta });
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const rawToolDelta of delta.tool_calls) {
          const td = asRecord(rawToolDelta);
          if (!td) continue;
          const index = typeof td.index === "number" ? td.index : 0;
          const existing = toolCallsByIndex.get(index) ?? {
            id: "",
            name: "",
            arguments: "",
          };

          const idDelta = typeof td.id === "string" ? td.id : undefined;
          const fn = asRecord(td.function);
          const nameDelta = typeof fn?.name === "string" ? fn.name : undefined;
          const argsDelta = typeof fn?.arguments === "string" ? fn.arguments : undefined;

          if (idDelta) existing.id = idDelta;
          if (nameDelta) existing.name += nameDelta;
          if (argsDelta) existing.arguments += argsDelta;

          toolCallsByIndex.set(index, existing);
          params.onEvent?.({
            type: "tool_call_delta",
            index,
            id: idDelta,
            name: nameDelta,
            argumentsDelta: argsDelta,
          });
        }
      }
    }

    if (typeof firstChoice.finish_reason === "string" && firstChoice.finish_reason) {
      finishReason = firstChoice.finish_reason;
    }
  });

  const toolCalls = finalizeToolCalls(toolCallsByIndex);
  params.onEvent?.({ type: "finish", reason: finishReason });

  return {
    text: fullText,
    reasoning: fullReasoning,
    toolCalls,
    usage: finalUsage,
    finishReason,
  };
}

const AUDIO_MIME_TO_FORMAT: Record<string, string> = {
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/mp4": "mp4",
  "audio/x-m4a": "mp4",
  "audio/m4a": "mp4",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
};

const AUDIO_EXT_TO_FORMAT: Record<string, string> = {
  webm: "webm",
  ogg: "ogg",
  oga: "ogg",
  opus: "ogg",
  mp4: "mp4",
  m4a: "mp4",
  aac: "aac",
  mp3: "mp3",
  wav: "wav",
  flac: "flac",
};

export function detectAudioFormat(audio: File): string | null {
  const mime = audio.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime && AUDIO_MIME_TO_FORMAT[mime]) {
    return AUDIO_MIME_TO_FORMAT[mime];
  }
  const ext = audio.name.split(".").pop()?.trim().toLowerCase() ?? "";
  return AUDIO_EXT_TO_FORMAT[ext] ?? null;
}

export function isAudioTranscriptionsModel(model: string): boolean {
  return /^(whisper[-_]|gpt-4o-.*transcribe|distil-whisper)/i.test(model.trim());
}

export function cleanTranscriptText(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("«") && text.endsWith("»")))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text.replace(/\s+/g, " ").trim();
}

const VOICE_TRANSCRIPTION_SYSTEM_PROMPTS: Record<VoiceLanguage, string> = {
  ru:
    "You are an accurate Russian speech-to-text transcriber. Transcribe spoken Russian audio verbatim in Cyrillic Russian, preserving English technical terms, product names, punctuation, and capitalization accurately. Output ONLY the raw transcript text with no quotes, markdown, or commentary. If there is no intelligible speech, output an empty string.",
  auto:
    "You are an accurate speech-to-text transcriber. Transcribe the user's audio verbatim in the original spoken language (Russian, English, or mixed speech). Preserve technical terms, punctuation, and capitalization accurately. Output ONLY the raw transcript text with no quotes, markdown, or commentary. If there is no intelligible speech, output an empty string.",
  en:
    "You are an accurate English speech-to-text transcriber. Transcribe the user's audio verbatim in English, preserving technical terms, punctuation, and capitalization accurately. Output ONLY the raw transcript text with no quotes, markdown, or commentary. If there is no intelligible speech, output an empty string.",
};

function buildVoiceChatPrompts(
  language: VoiceLanguage,
  hint: string | null,
  customPrompt: string | null,
): { systemPrompt: string; userPrompt: string } {
  let systemPrompt = VOICE_TRANSCRIPTION_SYSTEM_PROMPTS[language];
  if (customPrompt) {
    systemPrompt = `${systemPrompt} Vocabulary and domain guidance: ${customPrompt}`;
  }

  if (language === "ru") {
    const userPrompt = hint
      ? `Транскрибируй русскую речь на аудио дословно. Контекст у курсора (только для точного написания терминов, не повторяй его): ${hint}`
      : "Транскрибируй русскую речь на аудио дословно.";
    return { systemPrompt, userPrompt };
  }

  const baseInstruction =
    language === "en" ? "Transcribe this English audio verbatim." : "Transcribe this audio verbatim.";
  const userPrompt = hint
    ? `${baseInstruction} Context near cursor (for spelling of terms only, do not repeat it): ${hint}`
    : baseInstruction;
  return { systemPrompt, userPrompt };
}

let cachedFfmpegAvailable: boolean | null = null;

/** Probes once whether `ffmpeg` is available on PATH for browser audio conversion. */
export async function isFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegAvailable !== null) {
    return cachedFfmpegAvailable;
  }
  try {
    const { spawn } = await import("node:child_process");
    cachedFfmpegAvailable = await new Promise<boolean>((resolve) => {
      const proc = spawn("ffmpeg", ["-version"], { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(() => {
        proc.kill();
        resolve(false);
      }, 4000);
      proc.once("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

/** Transcodes WebM/Ogg/MP4/AAC/FLAC audio into seekable 16 kHz mono PCM WAV via `ffmpeg`. */
export async function transcodeAudioToWavWithFfmpeg(audio: File): Promise<File | null> {
  let tempDir: string | null = null;
  let fsMod: typeof import("node:fs") | null = null;
  try {
    const [cpMod, loadedFs, osMod, pathMod] = await Promise.all([
      import("node:child_process"),
      import("node:fs"),
      import("node:os"),
      import("node:path"),
    ]);
    fsMod = loadedFs;

    const inputBytes = Buffer.from(await audio.arrayBuffer());
    if (inputBytes.length === 0) return null;

    tempDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), "cp-wav-"));
    const ext = detectAudioFormat(audio) ?? "bin";
    const inPath = pathMod.join(tempDir, `in.${ext}`);
    const outPath = pathMod.join(tempDir, "out.wav");
    fsMod.writeFileSync(inPath, inputBytes);

    const ok = await new Promise<boolean>((resolve) => {
      const proc = cpMod.spawn(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          inPath,
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "wav",
          outPath,
        ],
        { stdio: "ignore", windowsHide: true },
      );
      let settled = false;
      const done = (res: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        proc.kill();
        done(false);
      }, 15_000);
      proc.once("error", () => done(false));
      proc.once("exit", (code: number | null) => done(code === 0));
    });

    if (!ok || !fsMod.existsSync(outPath)) return null;
    const wav = fsMod.readFileSync(outPath);
    if (wav.length <= 44) return null;
    const stem = (audio.name || "recording").replace(/\.[^./\\]+$/, "") || "recording";
    return new File([wav], `${stem}.wav`, { type: "audio/wav" });
  } catch {
    return null;
  } finally {
    if (tempDir && fsMod) {
      try {
        fsMod.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failures.
      }
    }
  }
}

async function normalizeAudioToWav(
  source: File,
  format: string,
  transcoder: AudioTranscoder | null,
): Promise<{ file: File; format: string; converted: boolean }> {
  if (format === "wav" || !transcoder) {
    return { file: source, format, converted: false };
  }
  const converted = await transcoder(source).catch(() => null);
  if (!converted || converted.size === 0) {
    return { file: source, format, converted: false };
  }
  return { file: converted, format: "wav", converted: true };
}

async function streamOpenAiResponsesApi(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/responses`;
  const headers = buildAuthHeaders(params.apiKey, {
    json: true,
    clientProfile: params.clientProfile,
    sessionId: params.sessionId,
  });
  headers.Accept = "text/event-stream, application/json";

  const { instructions, rest } = splitSystemAndConversation(params.messages);
  const input = buildResponsesInput(rest);

  const buildBody = (includeOptionalFields: boolean): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      model: params.model,
      input,
      stream: true,
      store: false,
    };
    if (instructions) {
      payload.instructions = instructions;
    }
    if (params.tools && params.tools.length > 0) {
      payload.tool_choice = "auto";
      payload.tools = params.tools.map((t) => ({
        type: "function",
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
      }));
    }
    if (params.maxTokens !== undefined) {
      payload.max_output_tokens = params.maxTokens;
    }
    if (includeOptionalFields && params.reasoningEffort) {
      payload.reasoning = { effort: params.reasoningEffort };
    }
    return payload;
  };

  let response = await fetchWithProxy(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify(buildBody(true)),
      signal: params.signal,
    },
    params.proxyUrl,
    params.timeoutMs,
  );
  params.onResponseHeaders?.(response.headers);

  if (response.status === 400 && params.reasoningEffort) {
    await response.body?.cancel().catch(() => {});
    response = await fetchWithProxy(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(buildBody(false)),
        signal: params.signal,
      },
      params.proxyUrl,
      params.timeoutMs,
    );
    params.onResponseHeaders?.(response.headers);
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, errBody);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  // Non-SSE JSON fallback
  if (contentType.includes("application/json")) {
    const rawText = await response.text();
    const payload = asRecord(JSON.parse(rawText));
    const output = Array.isArray(payload?.output) ? payload.output : [];
    let text = "";
    let reasoning = "";
    const toolCalls: OpenAiToolCall[] = [];

    for (const rawItem of output) {
      const item = asRecord(rawItem);
      if (!item) continue;
      if (item.type === "message") {
        text += extractTextContent(item.content);
      } else if (item.type === "reasoning") {
        reasoning +=
          extractTextContent(item.summary) || extractTextContent(item.content);
      } else if (item.type === "function_call") {
        const name = typeof item.name === "string" ? item.name : "";
        const callId =
          typeof item.call_id === "string" && item.call_id
            ? item.call_id
            : typeof item.id === "string" && item.id
              ? item.id
              : `call_${toolCalls.length}`;
        const args =
          typeof item.arguments === "string"
            ? item.arguments
            : item.arguments !== undefined
              ? JSON.stringify(item.arguments)
              : "{}";
        if (name) {
          const idx = toolCalls.length;
          toolCalls.push({
            id: callId,
            type: "function",
            function: { name, arguments: args },
          });
          params.onEvent?.({
            type: "tool_call_delta",
            index: idx,
            id: callId,
            name,
            argumentsDelta: args,
          });
        }
      }
    }

    if (!text && typeof payload?.output_text === "string") {
      text = payload.output_text;
    }
    if (reasoning) params.onEvent?.({ type: "reasoning_delta", text: reasoning });
    if (text) params.onEvent?.({ type: "text_delta", text });

    const usage = parseUsageRecord(payload?.usage);
    if (usage) params.onEvent?.({ type: "usage", usage });
    const finishReason =
      typeof payload?.status === "string" ? payload.status : toolCalls.length > 0 ? "tool_calls" : "completed";
    params.onEvent?.({ type: "finish", reason: finishReason });

    return { text, reasoning, toolCalls, usage, finishReason };
  }

  let fullText = "";
  let fullReasoning = "";
  let finalUsage: OpenAiUsage | null = null;
  let finishReason: string | null = null;
  let streamError: OpenAiHttpError | null = null;
  const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();
  const itemIdToIndex = new Map<string, number>();
  let nextToolIdx = 0;

  const resolveToolIndex = (rec: Record<string, unknown>): number => {
    if (typeof rec.output_index === "number") return rec.output_index;
    const itemId = typeof rec.item_id === "string" ? rec.item_id : "";
    if (itemId && itemIdToIndex.has(itemId)) return itemIdToIndex.get(itemId)!;
    const idx = nextToolIdx++;
    if (itemId) itemIdToIndex.set(itemId, idx);
    return idx;
  };

  await readSseStream(response.body, (evtName, rawJson) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }
    const rec = asRecord(parsed);
    if (!rec) return;
    const eventType = typeof rec.type === "string" ? rec.type : evtName ?? "";

    if (eventType === "response.output_text.delta") {
      const delta = typeof rec.delta === "string" ? rec.delta : "";
      if (delta) {
        fullText += delta;
        params.onEvent?.({ type: "text_delta", text: delta });
      }
      return;
    }

    if (
      eventType === "response.reasoning_summary_text.delta" ||
      eventType === "response.reasoning_text.delta" ||
      eventType === "response.reasoning.delta"
    ) {
      const delta = typeof rec.delta === "string" ? rec.delta : "";
      if (delta) {
        fullReasoning += delta;
        params.onEvent?.({ type: "reasoning_delta", text: delta });
      }
      return;
    }

    if (eventType === "response.output_item.added") {
      const item = asRecord(rec.item);
      if (item?.type === "function_call") {
        const idx =
          typeof rec.output_index === "number" ? rec.output_index : nextToolIdx++;
        const itemId = typeof item.id === "string" ? item.id : "";
        if (itemId) itemIdToIndex.set(itemId, idx);
        const callId =
          typeof item.call_id === "string" && item.call_id
            ? item.call_id
            : itemId || `call_${idx}`;
        const name = typeof item.name === "string" ? item.name : "";
        const initialArgs = typeof item.arguments === "string" ? item.arguments : "";
        toolCallsByIndex.set(idx, { id: callId, name, arguments: initialArgs });
        if (name || callId) {
          params.onEvent?.({
            type: "tool_call_delta",
            index: idx,
            id: callId,
            name: name || undefined,
            argumentsDelta: initialArgs || undefined,
          });
        }
      }
      return;
    }

    if (eventType === "response.function_call_arguments.delta") {
      const idx = resolveToolIndex(rec);
      const delta = typeof rec.delta === "string" ? rec.delta : "";
      const existing = toolCallsByIndex.get(idx) ?? {
        id: `call_${idx}`,
        name: "",
        arguments: "",
      };
      existing.arguments += delta;
      toolCallsByIndex.set(idx, existing);
      if (delta) {
        params.onEvent?.({
          type: "tool_call_delta",
          index: idx,
          argumentsDelta: delta,
        });
      }
      return;
    }

    if (eventType === "response.function_call_arguments.done") {
      const idx = resolveToolIndex(rec);
      const fullArgs = typeof rec.arguments === "string" ? rec.arguments : undefined;
      const existing = toolCallsByIndex.get(idx);
      if (existing && fullArgs !== undefined && existing.arguments.length === 0) {
        existing.arguments = fullArgs;
        params.onEvent?.({
          type: "tool_call_delta",
          index: idx,
          argumentsDelta: fullArgs,
        });
      }
      return;
    }

    if (eventType === "response.output_item.done") {
      const item = asRecord(rec.item);
      if (!item) return;
      if (item.type === "function_call") {
        const idx =
          typeof rec.output_index === "number" ? rec.output_index : resolveToolIndex(rec);
        const existing = toolCallsByIndex.get(idx) ?? {
          id: "",
          name: "",
          arguments: "",
        };
        const callId =
          typeof item.call_id === "string" && item.call_id
            ? item.call_id
            : typeof item.id === "string" && item.id
              ? item.id
              : existing.id || `call_${idx}`;
        const name = typeof item.name === "string" && item.name ? item.name : existing.name;
        const args =
          existing.arguments.length > 0
            ? existing.arguments
            : typeof item.arguments === "string"
              ? item.arguments
              : "{}";
        toolCallsByIndex.set(idx, { id: callId, name, arguments: args });
      } else if (item.type === "message" && fullText.length === 0) {
        const fallbackText = extractTextContent(item.content);
        if (fallbackText) {
          fullText += fallbackText;
          params.onEvent?.({ type: "text_delta", text: fallbackText });
        }
      } else if (item.type === "reasoning" && fullReasoning.length === 0) {
        const fallbackReason =
          extractTextContent(item.summary) || extractTextContent(item.content);
        if (fallbackReason) {
          fullReasoning += fallbackReason;
          params.onEvent?.({ type: "reasoning_delta", text: fallbackReason });
        }
      }
      return;
    }

    if (eventType === "response.completed" || eventType === "response.done") {
      const resp = asRecord(rec.response) ?? rec;
      const maybeUsage = parseUsageRecord(resp.usage);
      if (maybeUsage) {
        finalUsage = maybeUsage;
        params.onEvent?.({ type: "usage", usage: maybeUsage });
      }
      if (typeof resp.status === "string" && resp.status) {
        finishReason = resp.status;
      }
      return true;
    }

    if (eventType === "response.failed" || eventType === "error") {
      const resp = asRecord(rec.response);
      const errObj = asRecord(resp?.error) ?? asRecord(rec.error) ?? rec;
      const errMsg =
        typeof errObj?.message === "string"
          ? errObj.message
          : "Responses API stream returned an error.";
      streamError = new OpenAiHttpError(500, rawJson, errMsg);
      return true;
    }
  });

  if (streamError) {
    throw streamError;
  }

  const toolCalls = finalizeToolCalls(toolCallsByIndex);
  params.onEvent?.({ type: "finish", reason: finishReason });

  return {
    text: fullText,
    reasoning: fullReasoning,
    toolCalls,
    usage: finalUsage,
    finishReason,
  };
}

async function streamAnthropicMessagesApi(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/messages`;
  const headers = buildAuthHeaders(params.apiKey, {
    json: true,
    anthropic: true,
    clientProfile: params.clientProfile,
    sessionId: params.sessionId,
  });
  headers.Accept = "text/event-stream, application/json";

  const { instructions, rest } = splitSystemAndConversation(params.messages);
  const messages = buildAnthropicMessages(rest);

  const payload: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxTokens ?? 8192,
    messages,
    stream: true,
  };
  if (instructions) {
    payload.system = instructions;
  }
  if (params.tools && params.tools.length > 0) {
    payload.tools = params.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters ?? { type: "object", properties: {} },
    }));
  }

  const response = await fetchWithProxy(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: params.signal,
    },
    params.proxyUrl,
    params.timeoutMs,
  );
  params.onResponseHeaders?.(response.headers);

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, errBody);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  if (contentType.includes("application/json")) {
    const rawText = await response.text();
    const respPayload = asRecord(JSON.parse(rawText));
    const blocks = Array.isArray(respPayload?.content) ? respPayload.content : [];
    let text = "";
    let reasoning = "";
    const toolCalls: OpenAiToolCall[] = [];

    for (const rawBlock of blocks) {
      const block = asRecord(rawBlock);
      if (!block) continue;
      if (block.type === "text" && typeof block.text === "string") {
        text += block.text;
      } else if (block.type === "thinking" && typeof block.thinking === "string") {
        reasoning += block.thinking;
      } else if (block.type === "tool_use") {
        const name = typeof block.name === "string" ? block.name : "";
        const id =
          typeof block.id === "string" && block.id ? block.id : `call_${toolCalls.length}`;
        const args = block.input !== undefined ? JSON.stringify(block.input) : "{}";
        if (name) {
          const idx = toolCalls.length;
          toolCalls.push({
            id,
            type: "function",
            function: { name, arguments: args },
          });
          params.onEvent?.({
            type: "tool_call_delta",
            index: idx,
            id,
            name,
            argumentsDelta: args,
          });
        }
      }
    }

    if (reasoning) params.onEvent?.({ type: "reasoning_delta", text: reasoning });
    if (text) params.onEvent?.({ type: "text_delta", text });
    const usage = parseUsageRecord(respPayload?.usage);
    if (usage) params.onEvent?.({ type: "usage", usage });
    const finishReason =
      typeof respPayload?.stop_reason === "string" ? respPayload.stop_reason : null;
    params.onEvent?.({ type: "finish", reason: finishReason });

    return { text, reasoning, toolCalls, usage, finishReason };
  }

  let fullText = "";
  let fullReasoning = "";
  let finalUsage: OpenAiUsage | null = null;
  let finishReason: string | null = null;
  let streamError: OpenAiHttpError | null = null;
  const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();

  await readSseStream(response.body, (evtName, rawJson) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }
    const rec = asRecord(parsed);
    if (!rec) return;
    const eventType = typeof rec.type === "string" ? rec.type : evtName ?? "";

    if (eventType === "message_start") {
      const msg = asRecord(rec.message);
      const usage = parseUsageRecord(msg?.usage);
      if (usage) {
        finalUsage = usage;
      }
      return;
    }

    if (eventType === "content_block_start") {
      const index = typeof rec.index === "number" ? rec.index : 0;
      const block = asRecord(rec.content_block);
      if (block?.type === "tool_use") {
        const id = typeof block.id === "string" && block.id ? block.id : `call_${index}`;
        const name = typeof block.name === "string" ? block.name : "";
        toolCallsByIndex.set(index, { id, name, arguments: "" });
        params.onEvent?.({
          type: "tool_call_delta",
          index,
          id,
          name: name || undefined,
        });
      }
      return;
    }

    if (eventType === "content_block_delta") {
      const index = typeof rec.index === "number" ? rec.index : 0;
      const delta = asRecord(rec.delta);
      if (!delta) return;

      if (delta.type === "text_delta" && typeof delta.text === "string") {
        fullText += delta.text;
        params.onEvent?.({ type: "text_delta", text: delta.text });
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        fullReasoning += delta.thinking;
        params.onEvent?.({ type: "reasoning_delta", text: delta.thinking });
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        const existing = toolCallsByIndex.get(index) ?? {
          id: `call_${index}`,
          name: "",
          arguments: "",
        };
        existing.arguments += delta.partial_json;
        toolCallsByIndex.set(index, existing);
        params.onEvent?.({
          type: "tool_call_delta",
          index,
          argumentsDelta: delta.partial_json,
        });
      }
      return;
    }

    if (eventType === "message_delta") {
      const delta = asRecord(rec.delta);
      if (typeof delta?.stop_reason === "string") {
        finishReason = delta.stop_reason;
      }
      const usagePatch = parseUsageRecord(rec.usage);
      if (usagePatch) {
        const prevInput = finalUsage?.inputTokens ?? 0;
        const prevCached = finalUsage?.cachedInputTokens ?? null;
        const input = usagePatch.inputTokens > 0 ? usagePatch.inputTokens : prevInput;
        const output = usagePatch.outputTokens;
        finalUsage = {
          inputTokens: input,
          cachedInputTokens: usagePatch.cachedInputTokens ?? prevCached,
          reasoningOutputTokens: usagePatch.reasoningOutputTokens ?? finalUsage?.reasoningOutputTokens ?? 0,
          outputTokens: output,
          totalTokens: input + output,
        };
        params.onEvent?.({ type: "usage", usage: finalUsage });
      }
      return;
    }

    if (eventType === "message_stop") {
      if (finalUsage) {
        params.onEvent?.({ type: "usage", usage: finalUsage });
      }
      return true;
    }

    if (eventType === "error") {
      const errObj = asRecord(rec.error) ?? rec;
      const errMsg =
        typeof errObj?.message === "string"
          ? errObj.message
          : "Anthropic Messages stream returned an error.";
      streamError = new OpenAiHttpError(500, rawJson, errMsg);
      return true;
    }
  });

  if (streamError) {
    throw streamError;
  }

  const toolCalls = finalizeToolCalls(toolCallsByIndex);
  params.onEvent?.({ type: "finish", reason: finishReason });

  return {
    text: fullText,
    reasoning: fullReasoning,
    toolCalls,
    usage: finalUsage,
    finishReason,
  };
}

function shouldFallbackFromChatCompletions(err: unknown): "responses" | "anthropic" | null {
  if (!(err instanceof OpenAiHttpError) || err.isAuthError) {
    return null;
  }
  const body = err.body.toLowerCase();
  if (
    err.status === 400 ||
    err.status === 404 ||
    err.status === 405 ||
    err.status === 501
  ) {
    if (body.includes("anthropic") || body.includes("/messages")) {
      return "anthropic";
    }
    if (
      err.status === 404 ||
      err.status === 405 ||
      err.status === 501 ||
      body.includes("/responses") ||
      body.includes("responses api") ||
      body.includes("chat_completions_disabled")
    ) {
      return "responses";
    }
  }
  return null;
}

async function streamAutoDetect(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  if (/anthropic/i.test(params.baseUrl)) {
    try {
      return await streamAnthropicMessagesApi(params);
    } catch (err) {
      if (err instanceof OpenAiHttpError && !err.isAuthError && (err.status === 404 || err.status === 405)) {
        return streamOpenAiChatCompletions(params);
      }
      throw err;
    }
  }

  try {
    return await streamOpenAiChatCompletions(params);
  } catch (err) {
    const next = shouldFallbackFromChatCompletions(err);
    if (next === "responses") {
      try {
        return await streamOpenAiResponsesApi(params);
      } catch (respErr) {
        if (
          respErr instanceof OpenAiHttpError &&
          !respErr.isAuthError &&
          (respErr.status === 404 || respErr.status === 405)
        ) {
          return streamAnthropicMessagesApi(params);
        }
        throw respErr;
      }
    }
    if (next === "anthropic") {
      return streamAnthropicMessagesApi(params);
    }
    throw err;
  }
}

class NonRetryableEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableEndpointError";
  }
}

function canonicalizeEndpointUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    return normalizeBaseUrl(trimmed);
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

export function resolveDistinctFallbackBaseUrl(
  baseUrl: string,
  fallbackBaseUrl?: string | null,
): string | null {
  if (typeof fallbackBaseUrl !== "string") return null;
  const canonicalFallback = canonicalizeEndpointUrl(fallbackBaseUrl);
  if (!canonicalFallback) return null;
  const canonicalPrimary = canonicalizeEndpointUrl(baseUrl);
  if (canonicalFallback === canonicalPrimary) return null;
  return canonicalFallback;
}

export function shouldFallbackEndpoint(
  err: unknown,
  callerSignal?: AbortSignal,
): boolean {
  if (callerSignal?.aborted) return false;
  if (err instanceof NonRetryableEndpointError) return false;
  if (err instanceof OpenAiHttpError) {
    return err.status === 408 || err.status === 429 || err.status >= 500;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return false;
  }
  return true;
}

function formatEndpointFailure(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function combineFallbackErrors(primaryErr: unknown, fallbackErr: unknown): Error {
  const combinedMessage = `Primary endpoint failed (${formatEndpointFailure(primaryErr)}); fallback endpoint failed (${formatEndpointFailure(fallbackErr)})`;
  if (fallbackErr instanceof OpenAiHttpError) {
    return new OpenAiHttpError(fallbackErr.status, fallbackErr.body, combinedMessage);
  }
  const error = new Error(combinedMessage, { cause: fallbackErr });
  if (fallbackErr instanceof Error && fallbackErr.name === "TimeoutError") {
    error.name = "TimeoutError";
  }
  return error;
}

async function listModelsSingleEndpoint(params: ListModelsParams): Promise<OpenAiModelInfo[]> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/models`;
  const isAnthropic =
    params.apiMode === "anthropic-messages" ||
    (params.apiMode === "auto" && /anthropic/i.test(params.baseUrl));
  const response = await fetchWithProxy(
    endpoint,
    {
      method: "GET",
      headers: buildAuthHeaders(params.apiKey, {
        anthropic: isAnthropic,
        clientProfile: params.clientProfile,
      }),
      signal: params.signal,
    },
    params.proxyUrl,
    params.timeoutMs,
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, body);
  }

  const rawText = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON returned by /models endpoint.");
  }

  return parseModelsPayload(payload);
}

async function streamChatCompletionSingleEndpoint(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  const mode = params.apiMode ?? "chat-completions";
  switch (mode) {
    case "responses":
      return streamOpenAiResponsesApi(params);
    case "anthropic-messages":
      return streamAnthropicMessagesApi(params);
    case "auto":
      return streamAutoDetect(params);
    case "chat-completions":
    default:
      return streamOpenAiChatCompletions(params);
  }
}

async function transcribeAudioSingleEndpoint(params: TranscribeAudioParams): Promise<string> {
  const initialFormat = detectAudioFormat(params.audio);
  if (!initialFormat) {
    throw new NonRetryableEndpointError(
      `Unsupported audio format "${params.audio.type || params.audio.name}". Use WebM, Ogg, MP4/M4A, MP3, WAV, FLAC, or AAC.`,
    );
  }

  const base = params.baseUrl.replace(/\/+$/, "");
  const language: VoiceLanguage = params.language ?? DEFAULT_VOICE_LANGUAGE;
  const hint = params.hint?.trim() ? params.hint.trim().slice(-300) : null;
  const customPrompt = params.customPrompt?.trim()
    ? params.customPrompt.trim().slice(0, 1000)
    : null;
  const transcoder =
    params.transcodeToWav === undefined
      ? transcodeAudioToWavWithFfmpeg
      : params.transcodeToWav;

  if (isAudioTranscriptionsModel(params.model)) {
    const postMultipart = async (audioFile: File, fmt: string) => {
      const form = new FormData();
      form.append("file", audioFile, audioFile.name || `recording.${fmt}`);
      form.append("model", params.model);
      if (language === "ru" || language === "en") {
        form.append("language", language);
      }
      const combinedPrompt = [customPrompt, hint].filter(Boolean).join(". ");
      if (combinedPrompt) {
        form.append("prompt", combinedPrompt.slice(0, 600));
      }
      const serialized = new Response(form);
      const contentType = serialized.headers.get("content-type");
      const bodyBuf = Buffer.from(await serialized.arrayBuffer());
      const headers = buildAuthHeaders(params.apiKey, {
        json: false,
        clientProfile: params.clientProfile ?? undefined,
      });
      if (contentType) {
        headers["Content-Type"] = contentType;
      }

      return fetchWithProxy(
        `${base}/audio/transcriptions`,
        {
          method: "POST",
          headers,
          body: bodyBuf,
          signal: params.signal,
        },
        params.proxyUrl,
        params.timeoutMs,
      );
    };

    let response = await postMultipart(params.audio, initialFormat);
    if ((response.status === 400 || response.status === 415) && initialFormat !== "wav") {
      const errBody = await response.text().catch(() => "");
      if (
        /format|codec|decode|unsupported|wav|webm|ogg|mp4|invalid_audio|invalid or damaged|corrupt/i.test(
          errBody,
        )
      ) {
        const converted = await normalizeAudioToWav(params.audio, initialFormat, transcoder);
        if (converted.converted) {
          response = await postMultipart(converted.file, converted.format);
        } else {
          throw new OpenAiHttpError(response.status, errBody);
        }
      } else {
        throw new OpenAiHttpError(response.status, errBody);
      }
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new OpenAiHttpError(response.status, body);
    }

    const rawBody = await response.text();
    try {
      const parsed = JSON.parse(rawBody) as { text?: unknown };
      if (typeof parsed.text === "string") {
        return cleanTranscriptText(parsed.text);
      }
    } catch {
      // Plain text response format fallback.
    }
    return cleanTranscriptText(rawBody);
  }

  // Most OpenAI Chat Completions and Omni gateways only accept `wav` or `mp3`
  // inside `input_audio`, whereas browsers record `webm`/`ogg`/`mp4`.
  let activeAudio = params.audio;
  let activeFormat = initialFormat;
  if (initialFormat !== "wav" && initialFormat !== "mp3") {
    const preConverted = await normalizeAudioToWav(params.audio, initialFormat, transcoder);
    activeAudio = preConverted.file;
    activeFormat = preConverted.format;
  }

  const { systemPrompt, userPrompt } = buildVoiceChatPrompts(language, hint, customPrompt);
  const headers = buildAuthHeaders(params.apiKey, {
    json: true,
    clientProfile: params.clientProfile ?? undefined,
  });
  const endpoint = `${base}/chat/completions`;

  const postChat = async (
    audioFile: File,
    fmt: string,
    includeReasoningEffort: boolean,
  ) => {
    const audioBase64 = Buffer.from(await audioFile.arrayBuffer()).toString("base64");
    const body = JSON.stringify({
      model: params.model,
      ...(includeReasoningEffort ? { reasoning_effort: "none" } : {}),
      temperature: 0,
      max_tokens: 4096,
      stream: false,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: [
            { type: "text", text: userPrompt },
            {
              type: "input_audio",
              input_audio: { data: audioBase64, format: fmt },
            },
          ],
        },
      ],
    });
    return fetchWithProxy(
      endpoint,
      {
        method: "POST",
        headers,
        body,
        signal: params.signal,
      },
      params.proxyUrl,
      params.timeoutMs,
    );
  };

  let includeReasoning = true;
  let response = await postChat(activeAudio, activeFormat, includeReasoning);

  for (let attempt = 0; attempt < 2 && response.status === 400; attempt += 1) {
    const errBody = await response.text().catch(() => "");
    if (
      includeReasoning &&
      /reasoning_effort|unsupported|unknown.*parameter/i.test(errBody)
    ) {
      includeReasoning = false;
      response = await postChat(activeAudio, activeFormat, includeReasoning);
      continue;
    }
    if (
      activeFormat !== "wav" &&
      /deserialize|variant|format|audio|wav|ChatCompletionRequestUserMessageContent|unsupported/i.test(
        errBody,
      )
    ) {
      const converted = await normalizeAudioToWav(activeAudio, activeFormat, transcoder);
      if (converted.converted) {
        activeAudio = converted.file;
        activeFormat = converted.format;
        response = await postChat(activeAudio, activeFormat, includeReasoning);
        continue;
      }
    }
    throw new OpenAiHttpError(response.status, errBody);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, body);
  }

  const rawText = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON returned by transcription endpoint.");
  }

  const rec = asRecord(payload);
  const choices = Array.isArray(rec?.choices) ? rec.choices : [];
  const firstChoice = asRecord(choices[0]);
  const message = asRecord(firstChoice?.message);
  const content = cleanTranscriptText(
    extractTextContent(message?.content ?? firstChoice?.text),
  );
  if (!content && firstChoice?.finish_reason === "length") {
    throw new NonRetryableEndpointError(
      "Voice model exhausted completion tokens during reasoning before emitting a transcript.",
    );
  }
  return content;
}

export function createFetchOpenAiClient(): OpenAiClient {
  return {
    async listModels(params: ListModelsParams): Promise<OpenAiModelInfo[]> {
      const fallbackUrl = resolveDistinctFallbackBaseUrl(params.baseUrl, params.fallbackBaseUrl);
      try {
        return await listModelsSingleEndpoint(params);
      } catch (primaryErr) {
        if (!fallbackUrl || !shouldFallbackEndpoint(primaryErr, params.signal)) {
          throw primaryErr;
        }
        params.onEndpointFallback?.({
          fromBaseUrl: params.baseUrl,
          toBaseUrl: fallbackUrl,
          reason: formatEndpointFailure(primaryErr),
        });
        try {
          return await listModelsSingleEndpoint({
            ...params,
            baseUrl: fallbackUrl,
            fallbackBaseUrl: null,
          });
        } catch (fallbackErr) {
          if (params.signal?.aborted) throw fallbackErr;
          throw combineFallbackErrors(primaryErr, fallbackErr);
        }
      }
    },

    async streamChatCompletion(
      params: StreamChatCompletionParams,
    ): Promise<ChatCompletionResult> {
      const fallbackUrl = resolveDistinctFallbackBaseUrl(params.baseUrl, params.fallbackBaseUrl);
      if (!fallbackUrl) {
        return streamChatCompletionSingleEndpoint(params);
      }

      let emittedOutput = false;
      let capturedHeaders: Headers | null = null;
      const trackedOnEvent: StreamChatCompletionParams["onEvent"] = params.onEvent
        ? (event) => {
            if (
              event.type === "text_delta" ||
              event.type === "reasoning_delta" ||
              event.type === "tool_call_delta"
            ) {
              emittedOutput = true;
            }
            params.onEvent?.(event);
          }
        : undefined;

      try {
        const result = await streamChatCompletionSingleEndpoint({
          ...params,
          onEvent: trackedOnEvent,
          onResponseHeaders: params.onResponseHeaders
            ? (headers) => {
                capturedHeaders = headers;
              }
            : undefined,
        });
        if (capturedHeaders) {
          params.onResponseHeaders?.(capturedHeaders);
        }
        return result;
      } catch (primaryErr) {
        if (emittedOutput || !shouldFallbackEndpoint(primaryErr, params.signal)) {
          if (capturedHeaders) {
            params.onResponseHeaders?.(capturedHeaders);
          }
          throw primaryErr;
        }
        params.onEndpointFallback?.({
          fromBaseUrl: params.baseUrl,
          toBaseUrl: fallbackUrl,
          reason: formatEndpointFailure(primaryErr),
        });
        try {
          return await streamChatCompletionSingleEndpoint({
            ...params,
            baseUrl: fallbackUrl,
            fallbackBaseUrl: null,
          });
        } catch (fallbackErr) {
          if (params.signal?.aborted) throw fallbackErr;
          throw combineFallbackErrors(primaryErr, fallbackErr);
        }
      }
    },

    async transcribeAudio(params: TranscribeAudioParams): Promise<string> {
      if (!detectAudioFormat(params.audio)) {
        throw new NonRetryableEndpointError(
          `Unsupported audio format "${params.audio.type || params.audio.name}". Use WebM, Ogg, MP4/M4A, MP3, WAV, FLAC, or AAC.`,
        );
      }
      const fallbackUrl = resolveDistinctFallbackBaseUrl(params.baseUrl, params.fallbackBaseUrl);
      try {
        return await transcribeAudioSingleEndpoint(params);
      } catch (primaryErr) {
        if (!fallbackUrl || !shouldFallbackEndpoint(primaryErr, params.signal)) {
          throw primaryErr;
        }
        params.onEndpointFallback?.({
          fromBaseUrl: params.baseUrl,
          toBaseUrl: fallbackUrl,
          reason: formatEndpointFailure(primaryErr),
        });
        try {
          return await transcribeAudioSingleEndpoint({
            ...params,
            baseUrl: fallbackUrl,
            fallbackBaseUrl: null,
          });
        } catch (fallbackErr) {
          if (params.signal?.aborted) throw fallbackErr;
          throw combineFallbackErrors(primaryErr, fallbackErr);
        }
      }
    },
  };
}
