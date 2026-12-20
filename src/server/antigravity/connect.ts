// TypeScript | src/server/antigravity/connect.ts | Single-account official agy CLI setup, status, doctor, and Gemini skill sync

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type CustomAcpAgent,
  isExecutable,
  readConfig,
  removeAgent,
  resolveConfigPath,
  toProviderId,
  writeConfig,
} from "./config.ts";
import {
  ANTIGRAVITY_DIRECT_ENV,
  AGY_BINARIES,
  findFirstExecutable,
  probeAgy,
  probeOfficialAcpHandshake,
  type AcpHandshakeResult,
  type AgyProbe,
} from "./discover.ts";
import {
  findCustomAgent,
  readProviderAcpAgents,
  removeCustomAgents,
  upsertCustomAgent,
  writeProviderAcpAgents,
  type PluginSettingsClient,
} from "./provider-acp-agents.ts";

export const OFFICIAL_PROVIDER_ID = "acp-antigravity";
export const LEGACY_AGENT_IDS = ["antigravity-native"] as const;
export const OFFICIAL_AGENT_ARGS = ["acp"] as const;
export const OFFICIAL_PERMISSION_FULL = ["--dangerously-skip-permissions"] as const;

const ALLOWED_ENTRY_KEYS = new Set([
  "id",
  "displayName",
  "command",
  "args",
  "env",
  "dialect",
  "permissionCli",
  "supportsManualCompaction",
  "providerUsage",
]);

export interface AntigravityConnectOptions {
  agentId: string;
  displayName: string;
  /** Empty means auto-detect. */
  agyCommand: string;
}

export interface AntigravityStatus {
  providerId: string;
  dataDir: string;
  configPath: string;
  enabled: boolean;
  agyMissing: boolean;
  pickerRegistered?: boolean;
  nativeProviderPresent?: boolean;
  drift?: string;
  agy?: AgyProbe;
  entry?: CustomAcpAgent;
}

export interface EnableContext {
  registry?: PluginSettingsClient;
  hasNativeProvider?: boolean;
}

export async function resolveAgyPath(
  options: AntigravityConnectOptions,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): Promise<string | undefined> {
  const configured = options.agyCommand.trim();
  if (configured) {
    if (!path.isAbsolute(configured) || !/^agy(?:\.exe)?$/i.test(path.basename(configured))) {
      throw new Error("Укажите абсолютный путь к официальному agy или agy.exe.");
    }
    return await isExecutable(configured) ? configured : undefined;
  }
  return findFirstExecutable(AGY_BINARIES, env, home);
}

/** Official ACP entry: `agy acp` in the real HOME with proxy routing cleared. */
export function buildOfficialAgentEntry(
  agyPath: string,
  options: AntigravityConnectOptions,
): CustomAcpAgent {
  return {
    id: options.agentId,
    displayName: options.displayName,
    command: agyPath,
    args: [...OFFICIAL_AGENT_ARGS],
    env: { ...ANTIGRAVITY_DIRECT_ENV },
    dialect: "antigravity",
    providerUsage: true,
    supportsManualCompaction: true,
    permissionCli: {
      full: [...OFFICIAL_PERMISSION_FULL],
      insertAfterArgs: 1,
    },
  };
}

function unexpectedEntryKeys(raw: unknown): string[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.keys(raw as Record<string, unknown>).filter((key) => !ALLOWED_ENTRY_KEYS.has(key));
}

/** Describes why a provider-acp entry does not match the single-account official launch. */
export function describeOfficialDrift(raw: unknown, agyPath: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return "запись customAgents имеет неверный формат";
  const entry = raw as Record<string, unknown>;
  const parts: string[] = [];
  const extra = unexpectedEntryKeys(raw);
  if (extra.length > 0) parts.push(`лишние поля: ${extra.join(", ")}`);
  if (entry.command !== agyPath) {
    parts.push(`команда ${String(entry.command ?? "не задана")} вместо ${agyPath}`);
  }
  const args = Array.isArray(entry.args) ? entry.args : [];
  if (args.length !== OFFICIAL_AGENT_ARGS.length || args[0] !== OFFICIAL_AGENT_ARGS[0]) {
    parts.push("аргументы должны быть [acp]");
  }
  if (entry.dialect !== "antigravity") parts.push("dialect не antigravity");
  const env = entry.env as Record<string, unknown> | undefined;
  for (const key of Object.keys(ANTIGRAVITY_DIRECT_ENV)) {
    if (env?.[key] !== "") parts.push(`env.${key} не очищен`);
  }
  if (env && Object.keys(env).some((key) => !Object.hasOwn(ANTIGRAVITY_DIRECT_ENV, key))) {
    parts.push("лишние переменные окружения");
  }
  if (entry.providerUsage !== true) parts.push("providerUsage выключен");
  if (entry.supportsManualCompaction !== true) parts.push("supportsManualCompaction выключен");
  const permissionCli = entry.permissionCli;
  const full =
    permissionCli && typeof permissionCli === "object" && !Array.isArray(permissionCli)
      ? (permissionCli as { full?: unknown }).full
      : undefined;
  if (
    !Array.isArray(full) ||
    full.length !== 1 || full[0] !== OFFICIAL_PERMISSION_FULL[0] ||
    (permissionCli as { insertAfterArgs?: unknown }).insertAfterArgs !== 1
  ) {
    parts.push("permissionCli не совпадает с официальным ACP");
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

export async function readAntigravityStatus(
  options: AntigravityConnectOptions,
  dataDir: string,
  {
    probeAuth = true,
    registry,
    hasNativeProvider,
  }: {
    probeAuth?: boolean;
    registry?: PluginSettingsClient;
    hasNativeProvider?: boolean;
  } = {},
): Promise<AntigravityStatus> {
  const agyPath = await resolveAgyPath(options);
  const configPath = resolveConfigPath(dataDir);
  const status: AntigravityStatus = {
    providerId: toProviderId(options.agentId),
    dataDir,
    configPath,
    enabled: false,
    agyMissing: agyPath === undefined,
    ...(hasNativeProvider !== undefined ? { nativeProviderPresent: hasNativeProvider } : {}),
  };

  if (agyPath) {
    status.agy = probeAuth
      ? await probeAgy(agyPath)
      : { path: agyPath, authState: "unknown" };
  }

  if (registry) {
    try {
      const agents = await readProviderAcpAgents(registry);
      const raw = findCustomAgent(agents, options.agentId);
      status.pickerRegistered = raw !== undefined;
      const drift: string[] = [];
      if (!agyPath) drift.push("agy CLI не найден");
      if (agents.length - removeCustomAgents(agents, [options.agentId]).length > 1) {
        drift.push("повторная запись Antigravity");
      }
      if (raw !== undefined) {
        const entryDrift = describeOfficialDrift(raw, agyPath ?? "");
        if (entryDrift) drift.push(entryDrift);
      }
      for (const legacyId of LEGACY_AGENT_IDS) {
        if (findCustomAgent(agents, legacyId) !== undefined) {
          drift.push(`устаревшая запись ${legacyId}`);
        }
      }
      if (raw !== undefined && agyPath && drift.length === 0) {
        status.enabled = true;
        status.entry = raw as CustomAcpAgent;
      }
      if (drift.length > 0) status.drift = drift.join("; ");
    } catch (error) {
      status.pickerRegistered = false;
      status.drift = error instanceof Error ? error.message : String(error);
    }
  }

  return status;
}

export interface ApplyResult {
  providerId: string;
  configPath: string;
  entry: CustomAcpAgent;
  pickerWrote?: boolean;
  reloaded: boolean;
}

async function cleanupLegacyConfig(dataDir: string, agentId: string): Promise<boolean> {
  const configPath = resolveConfigPath(dataDir);
  const config = await readConfig(configPath);
  let next = config;
  for (const id of [agentId, ...LEGACY_AGENT_IDS]) {
    next = removeAgent(next, id);
  }
  if (next !== config) {
    await writeConfig(configPath, next);
    return true;
  }
  return false;
}

export async function enableAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  context: EnableContext = {},
): Promise<ApplyResult> {
  const agyPath = await resolveAgyPath(options);
  if (!agyPath) {
    throw new Error(
      "Не найден agy CLI. Установите Google Antigravity CLI и выполните вход через agy login.",
    );
  }
  const entry = buildOfficialAgentEntry(agyPath, options);
  const configPath = resolveConfigPath(dataDir);

  await syncSkillsToGemini(dataDir);
  await cleanupLegacyConfig(dataDir, options.agentId);

  let pickerWrote: boolean | undefined;
  if (context.registry) {
    const agents = await readProviderAcpAgents(context.registry);
    let next = removeCustomAgents(agents, [options.agentId, ...LEGACY_AGENT_IDS]);
    next = upsertCustomAgent(next, entry);
    const changed = JSON.stringify(agents) !== JSON.stringify(next);
    if (changed) {
      await writeProviderAcpAgents(context.registry, next);
    }
    pickerWrote = changed;
  }

  return {
    providerId: toProviderId(options.agentId),
    configPath,
    entry,
    ...(pickerWrote !== undefined ? { pickerWrote } : {}),
    reloaded: false,
  };
}

export async function disableAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  context: EnableContext = {},
): Promise<{
  removed: boolean;
  pickerRemoved?: boolean;
  configPath: string;
  reloaded: boolean;
}> {
  const configPath = resolveConfigPath(dataDir);
  const configRemoved = await cleanupLegacyConfig(dataDir, options.agentId);

  let pickerRemoved: boolean | undefined;
  if (context.registry) {
    const agents = await readProviderAcpAgents(context.registry);
    const next = removeCustomAgents(agents, [options.agentId, ...LEGACY_AGENT_IDS]);
    const changed = JSON.stringify(agents) !== JSON.stringify(next);
    if (changed) {
      await writeProviderAcpAgents(context.registry, next);
    }
    pickerRemoved = changed;
  }

  return {
    removed: configRemoved || pickerRemoved === true,
    ...(pickerRemoved !== undefined ? { pickerRemoved } : {}),
    configPath,
    reloaded: false,
  };
}

export interface BootstrapResult {
  skipped: boolean;
  reason?: string;
  apply?: ApplyResult;
  status: AntigravityStatus;
}

export async function bootstrapAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  context: EnableContext = {},
): Promise<BootstrapResult> {
  const status = await readAntigravityStatus(options, dataDir, {
    probeAuth: false,
    registry: context.registry,
    hasNativeProvider: context.hasNativeProvider,
  });

  if (status.agyMissing) {
    return {
      skipped: true,
      reason: "agy CLI не найден. Установите Google Antigravity CLI и выполните вход.",
      status,
    };
  }

  if (status.enabled && !status.drift) {
    await cleanupLegacyConfig(dataDir, options.agentId);
    return { skipped: true, reason: "already registered", status };
  }

  const apply = await enableAntigravity(options, dataDir, context);
  return {
    skipped: false,
    apply,
    status: await readAntigravityStatus(options, dataDir, {
      probeAuth: false,
      registry: context.registry,
      hasNativeProvider: context.hasNativeProvider,
    }),
  };
}

export interface DoctorReport {
  status: AntigravityStatus;
  handshake?: AcpHandshakeResult;
}

export async function doctorAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  context: EnableContext = {},
): Promise<DoctorReport> {
  const status = await readAntigravityStatus(options, dataDir, {
    probeAuth: true,
    registry: context.registry,
    hasNativeProvider: context.hasNativeProvider,
  });
  if (!status.agy) return { status };
  const handshake = await probeOfficialAcpHandshake(status.agy.path);
  return { status, handshake };
}

export async function syncSkillsToGemini(dataDir: string): Promise<number> {
  const symlinkType = process.platform === "win32" ? "junction" : "dir";
  const geminiConfigSkillsDir = path.join(os.homedir(), ".gemini", "config", "skills");
  const geminiSkillsDir = path.join(os.homedir(), ".gemini", "skills");

  try {
    await fs.mkdir(geminiConfigSkillsDir, { recursive: true });
  } catch {
    return 0;
  }

  try {
    const stat = await fs.lstat(geminiSkillsDir);
    if (!stat.isSymbolicLink()) {
      if (stat.isDirectory()) {
        const entries = await fs.readdir(geminiSkillsDir);
        for (const entry of entries) {
          const src = path.join(geminiSkillsDir, entry);
          const dst = path.join(geminiConfigSkillsDir, entry);
          const s = await fs.lstat(src);
          if (s.isDirectory() && !s.isSymbolicLink()) {
            try {
              await fs.access(dst);
            } catch {
              await fs.rename(src, dst);
            }
          }
        }
        // Never delete conflicting skills or user files to make room for a link.
        await fs.rmdir(geminiSkillsDir);
        await fs.symlink(geminiConfigSkillsDir, geminiSkillsDir, symlinkType);
      }
    }
  } catch {
    try {
      await fs.symlink(geminiConfigSkillsDir, geminiSkillsDir, symlinkType);
    } catch {
      // Ignore symlink restrictions on locked filesystems.
    }
  }

  let synced = 0;
  const candidateDirs = [
    path.join(os.homedir(), ".codex", "skills"),
    path.join(os.homedir(), ".codex", "skills", ".system"),
    path.join(os.homedir(), ".agents", "skills"),
    path.join(dataDir, "skills"),
  ];

  const globalSkillsRoot = path.join(dataDir, "runtime", "global-skills");
  try {
    const subdirs = await fs.readdir(globalSkillsRoot, { withFileTypes: true });
    for (const subdir of subdirs) {
      if (subdir.isDirectory()) {
        candidateDirs.push(path.join(globalSkillsRoot, subdir.name, "skills"));
      }
    }
  } catch {
    // No global-skills directory yet.
  }

  let realConfigDir: string;
  try {
    realConfigDir = await fs.realpath(geminiConfigSkillsDir);
  } catch {
    realConfigDir = geminiConfigSkillsDir;
  }

  for (const dir of candidateDirs) {
    try {
      let realDir: string;
      try {
        realDir = await fs.realpath(dir);
      } catch {
        realDir = dir;
      }
      if (realDir === realConfigDir) continue;

      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const skillPath = path.join(dir, entry.name);
        const skillMd = path.join(skillPath, "SKILL.md");
        try {
          await fs.access(skillMd);
          const targetLink = path.join(geminiConfigSkillsDir, entry.name);
          let targetReal: string | null = null;
          try {
            targetReal = await fs.realpath(targetLink);
          } catch {
            targetReal = null;
          }
          let sourceReal: string | null = null;
          try {
            sourceReal = await fs.realpath(skillPath);
          } catch {
            sourceReal = null;
          }
          if (targetReal && sourceReal && targetReal === sourceReal) continue;

          try {
            const stat = await fs.lstat(targetLink);
            if (stat.isSymbolicLink()) await fs.unlink(targetLink);
          } catch {
            // Destination does not exist yet.
          }
          try {
            await fs.symlink(skillPath, targetLink, symlinkType);
            synced += 1;
          } catch {
            // Ignore per-skill symlink failure.
          }
        } catch {
          // Not a valid skill directory.
        }
      }
    } catch {
      // Candidate directory missing.
    }
  }

  return synced;
}
