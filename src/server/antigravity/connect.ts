// TypeScript | src/server/antigravity/connect.ts | Antigravity ACP setup, status, doctor, shim/logo installation, and Gemini skill sync

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { installAdapter, type AdapterInstallResult } from "./adapter-install.ts";
import {
  type CustomAcpAgent,
  type RawConfig,
  findAgent,
  readConfig,
  removeAgent,
  resolveConfigPath,
  toProviderId,
  upsertAgent,
  writeConfig,
} from "./config.ts";
import {
  type AgyProbe,
  buildLaunchPath,
  findExecutable,
  findFirstExecutable,
  findNode,
  probeAdapterHandshake,
  probeAgy,
} from "./discover.ts";
import {
  type PluginSettingsClient,
  customAgentsHas,
  readProviderAcpAgents,
  removeProviderAcpAgent,
  upsertProviderAcpAgent,
} from "./provider-acp-agents.ts";

export const AGY_BINARIES =
  process.platform === "win32" ? (["agy.exe", "agy.cmd", "agy"] as const) : (["agy"] as const);
export const ADAPTER_BINARIES =
  process.platform === "win32"
    ? (["agy-acp.exe", "agy-acp", "agy-agent-acp.exe", "agy-agent-acp"] as const)
    : (["agy-acp", "agy-agent-acp"] as const);
export const ADAPTER_INSTALL_HINT =
  "Плагин автоматически скачивает agy-acp в ~/.local/bin при подключении (источник: github.com/shubzkothekar/antigravity-acp).";
export const LOGO_FILE_NAME = "antigravity-acp.svg";
export const SHIM_FILE_NAME = "antigravity-acp-shim.mjs";

export type Transport = "connect" | "cli";

export interface AntigravityConnectOptions {
  agentId: string;
  displayName: string;
  transport: Transport;
  agyCommand: string;
  adapterCommand: string;
  compatibilityShim: boolean;
  autoContinue: boolean;
  clearProxyEnv: boolean;
}

export interface ResolvedExecutables {
  agyPath?: string;
  adapterPath?: string;
  nodePath?: string;
  launchEnv: Record<string, string>;
}

export async function resolveExecutables(
  options: AntigravityConnectOptions,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): Promise<ResolvedExecutables> {
  const [foundAgy, foundAdapter, foundNode] = await Promise.all([
    options.agyCommand.trim() ? undefined : findFirstExecutable(AGY_BINARIES, env, home),
    options.adapterCommand.trim() ? undefined : findFirstExecutable(ADAPTER_BINARIES, env, home),
    options.compatibilityShim ? findNode(env, home) : undefined,
  ]);
  const agyPath = options.agyCommand.trim() || foundAgy;
  const adapterPath = options.adapterCommand.trim() || foundAdapter;

  const launchEnv: Record<string, string> = {
    AGY_ACP_TRANSPORT: options.transport,
    AGY_ACP_AUTO_CONTINUE: options.autoContinue === false ? "0" : "1",
    AGY_ACP_CLEAR_PROXY: options.clearProxyEnv ? "1" : "0",
    AGY_EXTRA_ARGS: "--print-timeout 60m",
  };
  if (agyPath && adapterPath) {
    launchEnv.PATH = buildLaunchPath(agyPath, adapterPath, home, env);
    launchEnv.AGY_BIN = agyPath;
  } else if (agyPath) {
    launchEnv.AGY_BIN = agyPath;
  }

  return {
    ...(agyPath ? { agyPath } : {}),
    ...(adapterPath ? { adapterPath } : {}),
    ...(foundNode ? { nodePath: foundNode } : {}),
    launchEnv,
  };
}

export function buildLaunchCommand(
  options: AntigravityConnectOptions,
  resolved: ResolvedExecutables,
  shimPath: string | undefined,
): { command: string; args: string[] } {
  const adapterPath = resolved.adapterPath ?? "";
  if (!options.compatibilityShim) {
    return { command: adapterPath, args: [] };
  }
  if (!shimPath) {
    throw new Error("compatibilityShim is on but the shim is not installed.");
  }
  // Invoke via Node binary explicitly so `.mjs` launches reliably on Windows and macOS alike.
  return {
    command: resolved.nodePath || "node",
    args: [shimPath, adapterPath],
  };
}

export function buildAgentEntry(
  options: AntigravityConnectOptions,
  resolved: ResolvedExecutables,
  shimPath: string | undefined,
  logoFileName?: string,
): CustomAcpAgent {
  if (!resolved.adapterPath) {
    throw new Error(
      `Could not find an ACP adapter (${ADAPTER_BINARIES.join(" or ")}). ${ADAPTER_INSTALL_HINT}`,
    );
  }
  if (!resolved.agyPath) {
    throw new Error(
      "Could not find the agy CLI. Install Google Antigravity CLI and sign in, or set agyCommand in plugin settings.",
    );
  }

  const launch = buildLaunchCommand(options, resolved, shimPath);

  return {
    id: options.agentId,
    displayName: options.displayName,
    command: launch.command,
    args: launch.args,
    env: resolved.launchEnv,
    nativeSkillRoots: {
      user: [
        { path: ".gemini/skills", recursive: true },
        { path: ".agents/skills", recursive: true },
      ],
      project: [{ path: ".agents/skills", recursive: true, ancestors: true }],
    },
    ...(logoFileName ? { logo: logoFileName } : {}),
  };
}

async function copyAsset(
  pluginRoot: string,
  relativePath: string,
  destination: string,
): Promise<boolean> {
  const candidates = [
    pluginRoot,
    path.join(pluginRoot, ".."),
    path.join(pluginRoot, "..", ".."),
    path.join(pluginRoot, "..", "..", ".."),
  ];
  for (const root of candidates) {
    try {
      await fs.copyFile(path.join(root, relativePath), destination);
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function installLogo(
  dataDir: string,
  pluginRoot: string,
): Promise<string | undefined> {
  const destination = path.join(dataDir, LOGO_FILE_NAME);
  const copied = await copyAsset(pluginRoot, path.join("icons", "antigravity.svg"), destination);
  return copied ? LOGO_FILE_NAME : undefined;
}

export async function installShim(
  dataDir: string,
  pluginRoot: string,
): Promise<string> {
  await fs.mkdir(dataDir, { recursive: true });
  const destination = path.join(dataDir, SHIM_FILE_NAME);
  const copied = await copyAsset(pluginRoot, path.join("shim", "acp-normalize.mjs"), destination);
  if (!copied) {
    throw new Error(`Could not install the ACP compatibility shim into ${destination}.`);
  }
  const policyCopied = await copyAsset(
    pluginRoot,
    path.join("shim", "continue-policy.mjs"),
    path.join(dataDir, "continue-policy.mjs"),
  );
  if (!policyCopied) {
    throw new Error(`Could not install continue-policy.mjs next to ${destination}.`);
  }
  return destination;
}

export interface AntigravityStatus {
  providerId: string;
  dataDir: string;
  configPath: string;
  enabled: boolean;
  transport: Transport;
  agy?: AgyProbe;
  agyMissing: boolean;
  adapterPath?: string;
  adapterMissing: boolean;
  pickerRegistered?: boolean;
  nativeProviderPresent?: boolean;
  entry?: CustomAcpAgent;
  drift?: string;
}

export interface EnableContext {
  registry?: PluginSettingsClient;
  hasNativeProvider?: boolean;
}

function registeredAdapterFromEntry(entry: CustomAcpAgent): string | undefined {
  if (entry.args && entry.args.length >= 2 && entry.args[0]?.includes(SHIM_FILE_NAME)) {
    return entry.args[1];
  }
  if (entry.command.includes(SHIM_FILE_NAME)) {
    return entry.args?.[0];
  }
  return entry.command;
}

function isShimRegistered(entry: CustomAcpAgent): boolean {
  return (
    entry.command.includes(SHIM_FILE_NAME) ||
    Boolean(entry.args?.some((arg) => arg.includes(SHIM_FILE_NAME)))
  );
}

export async function readAntigravityStatus(
  options: AntigravityConnectOptions,
  dataDir: string,
  {
    probeAuth = true,
    registry,
    hasNativeProvider,
  }: { probeAuth?: boolean; registry?: PluginSettingsClient; hasNativeProvider?: boolean } = {},
): Promise<AntigravityStatus> {
  const configPath = resolveConfigPath(dataDir);
  const config = await readConfig(configPath);
  const entry = findAgent(config, options.agentId);
  const resolved = await resolveExecutables(options);

  let pickerRegistered: boolean | undefined;
  if (registry) {
    try {
      const agents = await readProviderAcpAgents(registry);
      pickerRegistered = customAgentsHas(agents, options.agentId);
    } catch {
      pickerRegistered = false;
    }
  }

  const status: AntigravityStatus = {
    providerId: toProviderId(options.agentId),
    dataDir,
    configPath,
    enabled: entry !== undefined || pickerRegistered === true,
    transport: options.transport,
    agyMissing: resolved.agyPath === undefined,
    adapterMissing: resolved.adapterPath === undefined,
    ...(pickerRegistered !== undefined ? { pickerRegistered } : {}),
    ...(hasNativeProvider !== undefined ? { nativeProviderPresent: hasNativeProvider } : {}),
    ...(resolved.adapterPath ? { adapterPath: resolved.adapterPath } : {}),
    ...(entry ? { entry } : {}),
  };

  if (resolved.agyPath && probeAuth) {
    status.agy = await probeAgy(resolved.agyPath);
  } else if (resolved.agyPath) {
    status.agy = { path: resolved.agyPath, authState: "unknown" };
  }

  if (entry) {
    const drift: string[] = [];
    const registeredAdapter = registeredAdapterFromEntry(entry);
    if (resolved.adapterPath && registeredAdapter !== resolved.adapterPath) {
      drift.push(
        `registered adapter is ${registeredAdapter ?? "unset"}, resolved adapter is ${resolved.adapterPath}`,
      );
    }
    const shimRegistered = isShimRegistered(entry);
    if (shimRegistered !== options.compatibilityShim) {
      drift.push(
        `compatibility shim is ${shimRegistered ? "registered" : "absent"}, setting is ${options.compatibilityShim}`,
      );
    }
    if (entry.env?.AGY_BIN !== resolved.agyPath) {
      drift.push(
        `registered AGY_BIN is ${entry.env?.AGY_BIN ?? "unset"}, resolved agy is ${resolved.agyPath ?? "missing"}`,
      );
    }
    if (entry.env?.AGY_ACP_TRANSPORT !== options.transport) {
      drift.push(
        `transport is ${entry.env?.AGY_ACP_TRANSPORT ?? "unset"}, setting is ${options.transport}`,
      );
    }
    if (entry.displayName !== options.displayName) {
      drift.push(`displayName is ${entry.displayName}, setting is ${options.displayName}`);
    }
    if (drift.length > 0) {
      status.drift = drift.join("; ");
    }
  }

  return status;
}

export interface ApplyResult {
  providerId: string;
  configPath: string;
  entry: CustomAcpAgent;
  reloaded: boolean;
  reloadError?: string;
  adapterInstall?: AdapterInstallResult;
  pickerWrote?: boolean;
}

async function resolveOrInstallAdapter(
  options: AntigravityConnectOptions,
): Promise<{ resolved: ResolvedExecutables; adapterInstall?: AdapterInstallResult }> {
  let resolved = await resolveExecutables(options);
  if (resolved.adapterPath || options.adapterCommand.trim()) {
    return { resolved };
  }
  const adapterInstall = await installAdapter();
  resolved = await resolveExecutables(options);
  if (!resolved.adapterPath) {
    resolved = {
      ...resolved,
      adapterPath: adapterInstall.path,
    };
  }
  return { resolved, adapterInstall };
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
        await fs.rm(geminiSkillsDir, { recursive: true, force: true });
      } else {
        await fs.unlink(geminiSkillsDir);
      }
      await fs.symlink(geminiConfigSkillsDir, geminiSkillsDir, symlinkType);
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

async function tryReload(
  reload: () => Promise<void>,
): Promise<{ reloaded: boolean; reloadError?: string }> {
  try {
    await reload();
    return { reloaded: true };
  } catch (error) {
    return { reloaded: false, reloadError: (error as Error).message };
  }
}

export async function enableAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  pluginRoot: string,
  reload: () => Promise<void>,
  context: EnableContext = {},
): Promise<ApplyResult> {
  const { resolved, adapterInstall } = await resolveOrInstallAdapter(options);
  const shimPath = options.compatibilityShim
    ? await installShim(dataDir, pluginRoot)
    : undefined;
  const logo = await installLogo(dataDir, pluginRoot);
  const entry = buildAgentEntry(options, resolved, shimPath, logo);

  await syncSkillsToGemini(dataDir);

  const configPath = resolveConfigPath(dataDir);
  const config = await readConfig(configPath);
  await writeConfig(configPath, upsertAgent(config, entry));

  let pickerWrote: boolean | undefined;
  if (context.registry) {
    const result = await upsertProviderAcpAgent(context.registry, entry);
    pickerWrote = result.wrote;
  }

  const { reloaded, reloadError } = await tryReload(reload);
  return {
    providerId: toProviderId(options.agentId),
    configPath,
    entry,
    reloaded,
    ...(reloadError ? { reloadError } : {}),
    ...(adapterInstall ? { adapterInstall } : {}),
    ...(pickerWrote !== undefined ? { pickerWrote } : {}),
  };
}

export async function disableAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  reload: () => Promise<void>,
  context: EnableContext = {},
): Promise<{
  removed: boolean;
  pickerRemoved?: boolean;
  configPath: string;
  reloaded: boolean;
  reloadError?: string;
}> {
  const configPath = resolveConfigPath(dataDir);
  const config = await readConfig(configPath);
  const next: RawConfig = removeAgent(config, options.agentId);

  const removed = next !== config;
  if (removed) {
    await writeConfig(configPath, next);
  }

  let pickerRemoved: boolean | undefined;
  if (context.registry) {
    const result = await removeProviderAcpAgent(context.registry, options.agentId);
    pickerRemoved = result.removed;
  }

  const changed = removed || pickerRemoved === true;
  const { reloaded, reloadError } = changed
    ? await tryReload(reload)
    : { reloaded: false, reloadError: undefined };
  return {
    removed: changed,
    ...(pickerRemoved !== undefined ? { pickerRemoved } : {}),
    configPath,
    reloaded,
    ...(reloadError ? { reloadError } : {}),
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
  pluginRoot: string,
  reload: () => Promise<void>,
  context: EnableContext = {},
): Promise<BootstrapResult> {
  const status = await readAntigravityStatus(options, dataDir, {
    probeAuth: false,
    registry: context.registry,
    hasNativeProvider: context.hasNativeProvider,
  });

  // Never override BB's built-in acp-antigravity unless custom-providers already manages it.
  if (context.hasNativeProvider && !status.enabled) {
    return { skipped: true, reason: "already provided natively by BB", status };
  }

  if (status.agyMissing) {
    return {
      skipped: true,
      reason: "agy CLI is missing. Install Google Antigravity CLI and sign in, or configure agy path in Custom Providers.",
      status,
    };
  }

  if (status.enabled && !status.drift && status.pickerRegistered !== false) {
    if (options.compatibilityShim) {
      await installShim(dataDir, pluginRoot);
    }
    return { skipped: true, reason: "already registered", status };
  }

  const apply = await enableAntigravity(options, dataDir, pluginRoot, reload, context);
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
  handshake?: { ok: boolean; agentName?: string; version?: string; error?: string };
}

export async function doctorAntigravity(
  options: AntigravityConnectOptions,
  dataDir: string,
  pluginRoot: string,
  context: EnableContext = {},
): Promise<DoctorReport> {
  const status = await readAntigravityStatus(options, dataDir, {
    registry: context.registry,
    hasNativeProvider: context.hasNativeProvider,
  });
  const resolved = await resolveExecutables(options);
  if (!resolved.adapterPath) {
    return { status };
  }
  const shimPath = options.compatibilityShim
    ? await installShim(dataDir, pluginRoot)
    : undefined;
  const launch = buildLaunchCommand(options, resolved, shimPath);
  const handshake = await probeAdapterHandshake(
    launch.command,
    launch.args,
    resolved.launchEnv,
  );
  return { status, handshake };
}

export { findExecutable, findFirstExecutable };
