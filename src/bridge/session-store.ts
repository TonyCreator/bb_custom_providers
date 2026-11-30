// TypeScript | src/bridge/session-store.ts | Persistent 0600 session storage for Provider Bridge threads

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BRIDGE_JSON_RPC_ERRORS,
  experimental_BridgeRecoveryError,
  type DynamicTool,
} from "@get-bb/plugin-sdk/provider-bridge";
import { atomicWriteJson, ensureSecureDir } from "../shared/bridge-storage.ts";
import type { OpenAiChatMessage } from "../shared/openai-client.ts";

export interface BridgeSessionRecord {
  providerThreadId: string;
  threadId: string;
  providerId: string;
  cwd: string;
  model: string | null;
  instructions: string | null;
  reasoningLevel: string | null;
  planMode: boolean;
  dynamicTools: DynamicTool[];
  disallowedTools: string[];
  messages: OpenAiChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateSessionArgs {
  threadId: string;
  providerId: string;
  cwd: string;
  model?: string | null;
  instructions?: string | null;
  reasoningLevel?: string | null;
  planMode?: boolean;
  dynamicTools?: DynamicTool[];
  disallowedTools?: string[];
}

export interface ResumeSessionUpdates {
  threadId: string;
  cwd?: string;
  providerId?: string;
  model?: string | null;
  instructions?: string | null;
  reasoningLevel?: string | null;
  planMode?: boolean;
  dynamicTools?: DynamicTool[];
  disallowedTools?: string[];
}

export interface ForkSessionArgs {
  threadId: string;
  cwd?: string;
  model?: string | null;
  instructions?: string | null;
  reasoningLevel?: string | null;
  planMode?: boolean;
  dynamicTools?: DynamicTool[];
  disallowedTools?: string[];
}

const SAFE_SESSION_ID_REGEX = /^[A-Za-z0-9_-]{4,128}$/;

function generateProviderThreadId(): string {
  return `cp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function validateSessionId(providerThreadId: string): string {
  if (!SAFE_SESSION_ID_REGEX.test(providerThreadId)) {
    throw new experimental_BridgeRecoveryError({
      code: BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
      message: `Invalid provider session id "${providerThreadId}".`,
      recovery: {
        kind: "restartRecommended",
        message: "The saved session identifier is invalid. Start a new session.",
        retryable: false,
      },
    });
  }
  return providerThreadId;
}

export class SessionStore {
  private readonly getBridgeDataDir: () => string;
  private readonly sessions = new Map<string, BridgeSessionRecord>();

  constructor(getBridgeDataDir: () => string) {
    this.getBridgeDataDir = getBridgeDataDir;
  }

  private getSessionsDir(): string {
    const dir = path.join(this.getBridgeDataDir(), "sessions");
    ensureSecureDir(dir, 0o700);
    return dir;
  }

  private getSessionPath(providerThreadId: string): string {
    const safeId = validateSessionId(providerThreadId);
    return path.join(this.getSessionsDir(), `${safeId}.json`);
  }

  private loadFromDisk(providerThreadId: string): BridgeSessionRecord | null {
    const filePath = this.getSessionPath(providerThreadId);
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return null;
      }
      throw err;
    }

    try {
      const parsed = JSON.parse(raw) as BridgeSessionRecord;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.providerThreadId !== "string" ||
        typeof parsed.providerId !== "string" ||
        !Array.isArray(parsed.messages)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  create(args: CreateSessionArgs): BridgeSessionRecord {
    const now = new Date().toISOString();
    const providerThreadId = generateProviderThreadId();
    const session: BridgeSessionRecord = {
      providerThreadId,
      threadId: args.threadId,
      providerId: args.providerId,
      cwd: args.cwd,
      model: args.model ?? null,
      instructions: args.instructions ?? null,
      reasoningLevel: args.reasoningLevel ?? null,
      planMode: args.planMode ?? false,
      dynamicTools: args.dynamicTools ? [...args.dynamicTools] : [],
      disallowedTools: args.disallowedTools ? [...args.disallowedTools] : [],
      messages: [],
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(providerThreadId, session);
    this.persist(session);
    return session;
  }

  get(providerThreadId: string): BridgeSessionRecord | undefined {
    const cached = this.sessions.get(providerThreadId);
    if (cached) return cached;
    try {
      const loaded = this.loadFromDisk(providerThreadId);
      if (loaded) {
        this.sessions.set(providerThreadId, loaded);
        return loaded;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  resume(providerThreadId: string, updates: ResumeSessionUpdates): BridgeSessionRecord {
    const existing = this.sessions.get(providerThreadId) ?? this.loadFromDisk(providerThreadId);
    if (!existing) {
      throw new experimental_BridgeRecoveryError({
        code: BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
        message: `Session "${providerThreadId}" could not be found on disk.`,
        recovery: {
          kind: "restartRecommended",
          message: "Saved session transcript is no longer available. Start a new thread.",
          retryable: false,
        },
      });
    }

    const updated: BridgeSessionRecord = {
      ...existing,
      threadId: updates.threadId,
      cwd: updates.cwd ?? existing.cwd,
      providerId: updates.providerId ?? existing.providerId,
      model: updates.model !== undefined ? updates.model : existing.model,
      instructions:
        updates.instructions !== undefined ? updates.instructions : existing.instructions,
      reasoningLevel:
        updates.reasoningLevel !== undefined ? updates.reasoningLevel : existing.reasoningLevel,
      planMode: updates.planMode !== undefined ? updates.planMode : existing.planMode,
      dynamicTools:
        updates.dynamicTools !== undefined ? [...updates.dynamicTools] : existing.dynamicTools,
      disallowedTools:
        updates.disallowedTools !== undefined
          ? [...updates.disallowedTools]
          : existing.disallowedTools,
      updatedAt: new Date().toISOString(),
    };

    this.sessions.set(providerThreadId, updated);
    this.persist(updated);
    return updated;
  }

  fork(sourceProviderThreadId: string, args: ForkSessionArgs): BridgeSessionRecord {
    const source =
      this.sessions.get(sourceProviderThreadId) ?? this.loadFromDisk(sourceProviderThreadId);
    if (!source) {
      throw new experimental_BridgeRecoveryError({
        code: BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
        message: `Source session "${sourceProviderThreadId}" could not be found for fork.`,
        recovery: {
          kind: "restartRecommended",
          message: "Source session transcript is no longer available to fork.",
          retryable: false,
        },
      });
    }

    const now = new Date().toISOString();
    const providerThreadId = generateProviderThreadId();
    const forked: BridgeSessionRecord = {
      providerThreadId,
      threadId: args.threadId,
      providerId: source.providerId,
      cwd: args.cwd ?? source.cwd,
      model: args.model !== undefined ? args.model : source.model,
      instructions: args.instructions !== undefined ? args.instructions : source.instructions,
      reasoningLevel:
        args.reasoningLevel !== undefined ? args.reasoningLevel : source.reasoningLevel,
      planMode: args.planMode !== undefined ? args.planMode : source.planMode,
      dynamicTools:
        args.dynamicTools !== undefined ? [...args.dynamicTools] : [...source.dynamicTools],
      disallowedTools:
        args.disallowedTools !== undefined
          ? [...args.disallowedTools]
          : [...source.disallowedTools],
      messages: structuredClone(source.messages),
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(providerThreadId, forked);
    this.persist(forked);
    return forked;
  }

  persist(session: BridgeSessionRecord): void {
    session.updatedAt = new Date().toISOString();
    const filePath = this.getSessionPath(session.providerThreadId);
    atomicWriteJson(filePath, session, 0o600);
  }

  release(providerThreadId: string): void {
    this.sessions.delete(providerThreadId);
  }

  discard(providerThreadId: string): void {
    this.sessions.delete(providerThreadId);
    try {
      const filePath = this.getSessionPath(providerThreadId);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore missing or invalid session id on discard.
    }
  }
}
