// TypeScript | src/server/antigravity/config.ts | Read/write BB data-dir config.json customAcpAgents safely

import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** A provider-acp `customAgents` entry, as BB's strict customAcpAgentSchema validates it. */
export interface CustomAcpAgent {
  id: string;
  displayName: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  dialect?: string;
  providerUsage?: boolean;
  supportsManualCompaction?: boolean;
  permissionCli?: {
    full?: string[];
    workspaceWrite?: string[];
    insertAfterArgs?: number;
  };
  nativeSkillRoots?: {
    user?: Array<{ path: string; recursive?: boolean }>;
    project?: Array<{ path: string; recursive?: boolean; ancestors?: boolean }>;
  };
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.BB_DATA_DIR?.trim();
  return configured && configured.length > 0
    ? configured
    : path.join(os.homedir(), ".bb");
}

export function resolveConfigPath(dataDir: string): string {
  return path.join(dataDir, "config.json");
}

export function toProviderId(agentId: string): string {
  return `acp-${agentId}`;
}

export type RawConfig = Record<string, unknown> & {
  customAcpAgents?: unknown[];
};

export async function readConfig(configPath: string): Promise<RawConfig> {
  let text: string;
  try {
    text = await fs.readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }

  if (text.trim().length === 0) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${configPath} is not valid JSON (${(error as Error).message}). Fix or remove the file, then retry.`,
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${configPath} must contain a JSON object.`);
  }
  return parsed as RawConfig;
}

export async function writeConfig(
  configPath: string,
  config: RawConfig,
): Promise<void> {
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const temp = `${configPath}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fs.rename(temp, configPath);
}

function readAgentId(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const id = (entry as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

export function findAgent(
  config: RawConfig,
  agentId: string,
): CustomAcpAgent | undefined {
  const agents = config.customAcpAgents ?? [];
  const match = agents.find((entry) => readAgentId(entry) === agentId);
  return match as CustomAcpAgent | undefined;
}

export function upsertAgent(
  config: RawConfig,
  agent: CustomAcpAgent,
): RawConfig {
  const agents = config.customAcpAgents ?? [];
  const index = agents.findIndex((entry) => readAgentId(entry) === agent.id);
  const next = [...agents];
  if (index === -1) {
    next.push(agent);
  } else {
    next[index] = agent;
  }
  return { ...config, customAcpAgents: next };
}

export function removeAgent(config: RawConfig, agentId: string): RawConfig {
  const agents = config.customAcpAgents ?? [];
  const next = agents.filter((entry) => readAgentId(entry) !== agentId);
  if (next.length === agents.length) {
    return config;
  }
  if (next.length === 0) {
    const { customAcpAgents: _dropped, ...rest } = config;
    return rest;
  }
  return { ...config, customAcpAgents: next };
}

export async function isExecutable(candidate: string): Promise<boolean> {
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") {
      await fs.access(candidate, constants.F_OK);
      return true;
    }
    await fs.access(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
