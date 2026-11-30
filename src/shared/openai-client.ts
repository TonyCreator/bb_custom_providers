// TypeScript | src/shared/openai-client.ts | OpenAI-compatible HTTP/SSE client for /models and /chat/completions

import { fetchWithProxy } from "./proxy-transport.ts";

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
}

export interface StreamChatCompletionParams {
  baseUrl: string;
  apiKey?: string | null;
  proxyUrl?: string | null;
  model: string;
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

function buildAuthHeaders(apiKey: string | null | undefined, json = false): Record<string, string> {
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

export function createFetchOpenAiClient(): OpenAiClient {
  return {
    async listModels(params: ListModelsParams): Promise<OpenAiModelInfo[]> {
      const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/models`;
      const response = await fetchWithProxy(
        endpoint,
        {
          method: "GET",
          headers: buildAuthHeaders(params.apiKey, false),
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
      const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const headers = buildAuthHeaders(params.apiKey, true);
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
