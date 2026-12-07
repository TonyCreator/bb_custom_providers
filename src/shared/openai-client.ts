// TypeScript | src/shared/openai-client.ts | OpenAI-compatible HTTP/SSE client for /models, /chat/completions, and /responses

import { fetchWithProxy } from "./proxy-transport.ts";
import type { ApiMode, ClientProfile } from "./schemas.ts";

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
  | { type: "image_url"; image_url: { url: string } };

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
  cachedInputTokens: number;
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

export interface ListModelsParams {
  baseUrl: string;
  apiKey?: string | null;
  proxyUrl?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  clientProfile?: ClientProfile | null;
  sessionId?: string | null;
}

export interface StreamChatCompletionParams {
  baseUrl: string;
  apiKey?: string | null;
  proxyUrl?: string | null;
  model: string;
  apiMode?: ApiMode | null;
  clientProfile?: ClientProfile | null;
  sessionId?: string | null;
  messages: OpenAiChatMessage[];
  tools?: OpenAiToolDefinition[];
  reasoningEffort?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: OpenAiStreamEvent) => void;
}

export interface ChatCompletionResult {
  text: string;
  reasoning: string;
  toolCalls: OpenAiToolCall[];
  usage: OpenAiUsage | null;
  finishReason: string | null;
}

export interface OpenAiClient {
  listModels(params: ListModelsParams): Promise<OpenAiModelInfo[]>;
  streamChatCompletion(params: StreamChatCompletionParams): Promise<ChatCompletionResult>;
}

function buildAuthHeaders(
  apiKey: string | null | undefined,
  json = false,
  clientProfile?: ClientProfile | null,
  sessionId?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (json) {
    headers["Content-Type"] = "application/json";
  }
  const trimmedKey = apiKey?.trim() ?? "";
  if (trimmedKey.length > 0) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  Object.assign(headers, buildClientProfileHeaders(clientProfile, sessionId));
  return headers;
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

function parseModelsPayload(payload: unknown): OpenAiModelInfo[] {
  let rawList: unknown[] = [];
  if (Array.isArray(payload)) {
    rawList = payload;
  } else {
    const rec = asRecord(payload);
    if (rec) {
      if (Array.isArray(rec.data)) {
        rawList = rec.data;
      } else if (Array.isArray(rec.models)) {
        rawList = rec.models;
      }
    }
  }

  const byId = new Map<string, OpenAiModelInfo>();
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      const id = item.trim();
      if (!byId.has(id)) byId.set(id, { id });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const rawId = typeof rec.id === "string" ? rec.id : typeof rec.name === "string" ? rec.name : "";
    const id = rawId.trim();
    if (!id || byId.has(id)) continue;
    const ownedBy = typeof rec.owned_by === "string" ? rec.owned_by : undefined;
    const contextWindow = extractContextWindow(rec);
    byId.set(id, { id, ownedBy, contextWindow });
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

  const promptDetails = asRecord(rec.prompt_tokens_details);
  const cachedTokens =
    typeof promptDetails?.cached_tokens === "number"
      ? promptDetails.cached_tokens
      : typeof rec.cached_tokens === "number"
        ? rec.cached_tokens
        : 0;

  return {
    inputTokens: Math.max(0, Math.floor(promptTokens)),
    cachedInputTokens: Math.max(0, Math.floor(cachedTokens)),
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

/* ------------------------------------------------------------------------- *
 * Client profiles
 *
 * Some gateways answer 403 client_not_allowed to plain OpenAI clients and let
 * in only whitelisted coding CLIs. A profile adds the headers those CLIs send.
 * ------------------------------------------------------------------------- */

const CODEX_CLIENT_VERSION = "0.55.0";
const OPENCODE_CLIENT_VERSION = "0.15.0";

function platformTag(): string {
  const os =
    process.platform === "darwin"
      ? "Mac OS"
      : process.platform === "win32"
        ? "Windows"
        : "Linux";
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  return `${os}; ${arch}`;
}

export function buildClientProfileHeaders(
  clientProfile?: ClientProfile | null,
  sessionId?: string | null,
): Record<string, string> {
  if (clientProfile === "codex") {
    const headers: Record<string, string> = {
      originator: "codex_cli_rs",
      "User-Agent": `codex_cli_rs/${CODEX_CLIENT_VERSION} (${platformTag()}) codex_cli_rs/${CODEX_CLIENT_VERSION}`,
      version: CODEX_CLIENT_VERSION,
    };
    if (sessionId) headers.session_id = sessionId;
    return headers;
  }

  if (clientProfile === "opencode") {
    const headers: Record<string, string> = {
      originator: "opencode",
      "User-Agent": `opencode/${OPENCODE_CLIENT_VERSION} (${platformTag()})`,
      "x-opencode-version": OPENCODE_CLIENT_VERSION,
    };
    if (sessionId) headers.session_id = sessionId;
    return headers;
  }

  return {};
}

/* ------------------------------------------------------------------------- *
 * Responses API: request conversion
 * ------------------------------------------------------------------------- */

type ResponsesInputItem = Record<string, unknown>;

export function toResponsesInput(messages: OpenAiChatMessage[]): {
  instructions: string;
  input: ResponsesInputItem[];
} {
  const instructions: string[] = [];
  const input: ResponsesInputItem[] = [];

  for (const message of messages) {
    if (message.role === "system") {
      const text =
        typeof message.content === "string"
          ? message.content
          : extractTextContent(message.content);
      if (text.trim()) instructions.push(text);
      continue;
    }

    if (message.role === "user") {
      const content =
        typeof message.content === "string"
          ? [{ type: "input_text", text: message.content }]
          : message.content.map((part) =>
              part.type === "image_url"
                ? { type: "input_image", image_url: part.image_url.url }
                : { type: "input_text", text: part.text },
            );
      input.push({ type: "message", role: "user", content });
      continue;
    }

    if (message.role === "assistant") {
      const text = typeof message.content === "string" ? message.content : "";
      if (text.trim()) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        });
      }
      for (const call of message.tool_calls ?? []) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
      continue;
    }

    input.push({
      type: "function_call_output",
      call_id: message.tool_call_id,
      output: message.content,
    });
  }

  return { instructions: instructions.join("\n\n"), input };
}

function toResponsesTools(tools: OpenAiToolDefinition[]): ResponsesInputItem[] {
  return tools.map((tool) => ({
    type: "function",
    name: tool.function.name,
    description: tool.function.description ?? "",
    parameters: tool.function.parameters ?? { type: "object", properties: {} },
  }));
}

const RESPONSES_REASONING_EFFORTS = new Set(["minimal", "low", "medium", "high"]);

function mapReasoningEffort(level: string | null | undefined): string | null {
  const normalized = level?.trim().toLowerCase() ?? "";
  if (!normalized) return null;
  if (RESPONSES_REASONING_EFFORTS.has(normalized)) return normalized;
  if (normalized === "none") return "minimal";
  if (normalized === "xhigh" || normalized === "max" || normalized === "ultra") return "high";
  return null;
}

function buildResponsesBody(
  params: StreamChatCompletionParams,
  includeOptionalFields: boolean,
): Record<string, unknown> {
  const { instructions, input } = toResponsesInput(params.messages);
  const payload: Record<string, unknown> = {
    model: params.model,
    input,
    stream: true,
    store: false,
  };
  if (instructions.trim()) {
    payload.instructions = instructions;
  }
  if (params.tools && params.tools.length > 0) {
    payload.tools = toResponsesTools(params.tools);
    payload.tool_choice = "auto";
  }
  if (includeOptionalFields) {
    const effort = mapReasoningEffort(params.reasoningEffort);
    if (effort) {
      payload.reasoning = { effort, summary: "auto" };
    }
  }
  return payload;
}

function parseResponsesUsage(raw: unknown): OpenAiUsage | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const inputTokens = typeof rec.input_tokens === "number" ? rec.input_tokens : 0;
  const outputTokens = typeof rec.output_tokens === "number" ? rec.output_tokens : 0;
  const totalTokens =
    typeof rec.total_tokens === "number" ? rec.total_tokens : inputTokens + outputTokens;
  const details = asRecord(rec.input_tokens_details);
  const cachedTokens = typeof details?.cached_tokens === "number" ? details.cached_tokens : 0;

  return {
    inputTokens: Math.max(0, Math.floor(inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(cachedTokens)),
    outputTokens: Math.max(0, Math.floor(outputTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
  };
}

/* ------------------------------------------------------------------------- *
 * Responses API: SSE transport
 * ------------------------------------------------------------------------- */

async function streamResponsesCompletion(
  params: StreamChatCompletionParams,
): Promise<ChatCompletionResult> {
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/responses`;
  const headers = buildAuthHeaders(
    params.apiKey,
    true,
    params.clientProfile,
    params.sessionId,
  );
  headers.Accept = "text/event-stream, application/json";

  const post = (includeOptionalFields: boolean) =>
    fetchWithProxy(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(buildResponsesBody(params, includeOptionalFields)),
        signal: params.signal,
      },
      params.proxyUrl,
      params.timeoutMs,
    );

  let response = await post(true);

  // Gateways may reject reasoning/optional fields; retry once with the bare body.
  if (response.status === 400) {
    const firstBody = await response.text().catch(() => "");
    let retryable = true;
    try {
      const parsed = asRecord(JSON.parse(firstBody));
      const error = asRecord(parsed?.error);
      const code = typeof error?.code === "string" ? error.code : "";
      if (code === "chat_completions_disabled") retryable = false;
    } catch {
      // Unparsable body: still retry with the minimal payload.
    }
    if (retryable) {
      response = await post(false);
    } else {
      throw new OpenAiHttpError(response.status, firstBody);
    }
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new OpenAiHttpError(response.status, errBody);
  }

  let fullText = "";
  let fullReasoning = "";
  let finalUsage: OpenAiUsage | null = null;
  let finishReason: string | null = null;
  const callsByIndex = new Map<number, { id: string; name: string; arguments: string }>();

  const indexOf = (event: Record<string, unknown>): number => {
    const raw = event.output_index;
    return typeof raw === "number" ? raw : callsByIndex.size;
  };

  const handleEvent = (event: Record<string, unknown>): void => {
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "response.output_text.delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) {
        fullText += delta;
        params.onEvent?.({ type: "text_delta", text: delta });
      }
      return;
    }

    if (
      type === "response.reasoning_summary_text.delta" ||
      type === "response.reasoning_text.delta"
    ) {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) {
        fullReasoning += delta;
        params.onEvent?.({ type: "reasoning_delta", text: delta });
      }
      return;
    }

    if (type === "response.output_item.added") {
      const item = asRecord(event.item);
      if (item?.type !== "function_call") return;
      const index = indexOf(event);
      const id = typeof item.call_id === "string" ? item.call_id : "";
      const name = typeof item.name === "string" ? item.name : "";
      callsByIndex.set(index, { id, name, arguments: "" });
      params.onEvent?.({
        type: "tool_call_delta",
        index,
        id: id || undefined,
        name: name || undefined,
      });
      return;
    }

    if (type === "response.function_call_arguments.delta") {
      const index = indexOf(event);
      const delta = typeof event.delta === "string" ? event.delta : "";
      const entry = callsByIndex.get(index) ?? { id: "", name: "", arguments: "" };
      entry.arguments += delta;
      callsByIndex.set(index, entry);
      params.onEvent?.({ type: "tool_call_delta", index, argumentsDelta: delta });
      return;
    }

    if (type === "response.function_call_arguments.done") {
      const index = indexOf(event);
      const args = typeof event.arguments === "string" ? event.arguments : "";
      const entry = callsByIndex.get(index) ?? { id: "", name: "", arguments: "" };
      entry.arguments = args;
      callsByIndex.set(index, entry);
      return;
    }

    if (type === "response.output_item.done") {
      const item = asRecord(event.item);
      if (item?.type !== "function_call") return;
      const index = indexOf(event);
      const entry = callsByIndex.get(index) ?? { id: "", name: "", arguments: "" };
      if (typeof item.call_id === "string" && item.call_id) entry.id = item.call_id;
      if (typeof item.name === "string" && item.name) entry.name = item.name;
      if (typeof item.arguments === "string") entry.arguments = item.arguments;
      callsByIndex.set(index, entry);
      return;
    }

    if (type === "response.completed" || type === "response.incomplete") {
      const resp = asRecord(event.response);
      const usage = parseResponsesUsage(resp?.usage);
      if (usage) {
        finalUsage = usage;
        params.onEvent?.({ type: "usage", usage });
      }
      const status = typeof resp?.status === "string" ? resp.status : "";
      finishReason = type === "response.incomplete" || status === "incomplete" ? "length" : "stop";
      return;
    }

    if (type === "response.failed") {
      const resp = asRecord(event.response);
      const error = asRecord(resp?.error);
      const message =
        typeof error?.message === "string" ? error.message : "Upstream response failed.";
      throw new Error(message);
    }

    if (type === "error") {
      const error = asRecord(event.error);
      const message =
        typeof error?.message === "string"
          ? error.message
          : typeof event.message === "string"
            ? event.message
            : "Upstream stream error.";
      throw new Error(message);
    }
  };

  const applyJsonPayload = (payload: Record<string, unknown> | null): void => {
    const output = Array.isArray(payload?.output) ? payload.output : [];
    for (const rawItem of output) {
      const item = asRecord(rawItem);
      if (!item) continue;
      if (item.type === "message") {
        const text = extractTextContent(item.content);
        if (text) {
          fullText += text;
          params.onEvent?.({ type: "text_delta", text });
        }
      } else if (item.type === "reasoning") {
        const text = extractTextContent(item.summary) || extractTextContent(item.content);
        if (text) {
          fullReasoning += text;
          params.onEvent?.({ type: "reasoning_delta", text });
        }
      } else if (item.type === "function_call") {
        const index = callsByIndex.size;
        const id = typeof item.call_id === "string" ? item.call_id : "";
        const name = typeof item.name === "string" ? item.name : "";
        const args = typeof item.arguments === "string" ? item.arguments : "{}";
        callsByIndex.set(index, { id, name, arguments: args });
        params.onEvent?.({
          type: "tool_call_delta",
          index,
          id: id || undefined,
          name: name || undefined,
          argumentsDelta: args,
        });
      }
    }
    const usage = parseResponsesUsage(payload?.usage);
    if (usage) {
      finalUsage = usage;
      params.onEvent?.({ type: "usage", usage });
    }
  };

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  if (contentType.includes("application/json")) {
    const rawText = await response.text();
    const payload = asRecord(JSON.parse(rawText));
    applyJsonPayload(payload);
    if (!finishReason) {
      const status = typeof payload?.status === "string" ? payload.status : "";
      finishReason = status === "incomplete" ? "length" : "stop";
    }
  } else if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let eventDataLines: string[] = [];
    let streamDone = false;

    const flushEvent = () => {
      if (eventDataLines.length === 0) return;
      const data = eventDataLines.join("\n").trim();
      eventDataLines = [];
      if (!data) return;
      if (data === "[DONE]") {
        streamDone = true;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const event = asRecord(parsed);
      if (event) handleEvent(event);
    };

    const consumeLine = (line: string) => {
      const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (clean === "") {
        flushEvent();
        return;
      }
      if (clean.startsWith(":") || clean.startsWith("event:")) {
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

  const toolCalls: OpenAiToolCall[] = Array.from(callsByIndex.entries())
    .sort(([a], [b]) => a - b)
    .filter(([, entry]) => entry.name.trim().length > 0)
    .map(([index, entry]) => ({
      id: entry.id || `call_${index}`,
      type: "function" as const,
      function: {
        name: entry.name,
        arguments: entry.arguments || "{}",
      },
    }));

  params.onEvent?.({ type: "finish", reason: finishReason });

  return {
    text: fullText,
    reasoning: fullReasoning,
    toolCalls,
    usage: finalUsage,
    finishReason,
  };
}

export function createFetchOpenAiClient(): OpenAiClient {
  return {
    async listModels(params: ListModelsParams): Promise<OpenAiModelInfo[]> {
      const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/models`;
      const response = await fetchWithProxy(
        endpoint,
        {
          method: "GET",
          headers: buildAuthHeaders(params.apiKey, false, params.clientProfile, params.sessionId),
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
    },

    async streamChatCompletion(
      params: StreamChatCompletionParams,
    ): Promise<ChatCompletionResult> {
      if (params.apiMode === "responses") {
        return streamResponsesCompletion(params);
      }

      const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const headers = buildAuthHeaders(
        params.apiKey,
        true,
        params.clientProfile,
        params.sessionId,
      );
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

      // Single fallback retry without stream_options / reasoning_effort if server rejects with 400
      if (response.status === 400) {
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
      const toolCallsByIndex = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();

      const processJsonPayload = (rawJson: string): void => {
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
      };

      const bodyStream = response.body;
      if (bodyStream) {
        const reader = bodyStream.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let eventDataLines: string[] = [];
        let streamDone = false;

        const flushEvent = () => {
          if (eventDataLines.length === 0) return;
          const data = eventDataLines.join("\n").trim();
          eventDataLines = [];
          if (!data) return;
          if (data === "[DONE]") {
            streamDone = true;
            return;
          }
          processJsonPayload(data);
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
          if (clean.startsWith("data:")) {
            const payload = clean.slice(5).trimStart();
            eventDataLines.push(payload);
            return;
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

      const toolCalls: OpenAiToolCall[] = Array.from(toolCallsByIndex.entries())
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

      params.onEvent?.({ type: "finish", reason: finishReason });

      return {
        text: fullText,
        reasoning: fullReasoning,
        toolCalls,
        usage: finalUsage,
        finishReason,
      };
    },
  };
}
