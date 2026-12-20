// TypeScript | src/server/antigravity/discover.ts | Official agy CLI discovery, direct-environment probing, and ACP handshake

import { execFile, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isExecutable } from "./config.ts";

const run = promisify(execFile);

export const AGY_BINARIES =
  process.platform === "win32" ? (["agy.exe", "agy"] as const) : (["agy"] as const);

/** provider-acp merges env with the parent process, so override each key explicitly. */
export const ANTIGRAVITY_DIRECT_ENV = {
  AG_LS_PROXY: "",
  HTTP_PROXY: "",
  HTTPS_PROXY: "",
  ALL_PROXY: "",
  ag_ls_proxy: "",
  http_proxy: "",
  https_proxy: "",
  all_proxy: "",
};

/** Copy of `env` without any proxy routing variables. */
export function directEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const key of Object.keys(out)) {
    if (Object.hasOwn(ANTIGRAVITY_DIRECT_ENV, key.toUpperCase())) delete out[key];
  }
  return out;
}

function extraSearchDirs(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    return [
      path.join(home, ".local", "bin"),
      path.join(localAppData, "Programs", "agy"),
      path.join(localAppData, "Programs", "antigravity"),
      path.join(programFiles, "Antigravity"),
    ];
  }
  return [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function searchDirs(
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const rawPath = env.PATH ?? env.Path ?? "";
  const fromPath = rawPath.split(path.delimiter).filter(Boolean);
  return dedupe([...fromPath, ...extraSearchDirs(home, env, platform)]);
}

export async function findExecutable(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  for (const dir of searchDirs(env, home, platform)) {
    const candidate = path.join(dir, name);
    if (await isExecutable(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function findFirstExecutable(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  for (const name of names) {
    const found = await findExecutable(name, env, home, platform);
    if (found) return found;
  }
  return undefined;
}

export interface AgyProbe {
  path: string;
  version?: string;
  authState: "ok" | "failed" | "unknown";
  modelCount?: number;
  email?: string;
  error?: string;
}

interface CommandOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: number | string;
  killed?: boolean;
  message?: string;
}

async function runCommand(
  cmd: string,
  args: string[],
  options: { timeout: number; env: NodeJS.ProcessEnv },
): Promise<CommandOutcome> {
  try {
    const { stdout, stderr } = await run(cmd, args, {
      timeout: options.timeout,
      windowsHide: true,
      env: options.env,
    });
    return { ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  } catch (error) {
    const detail = error as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      killed?: boolean;
    };
    return {
      ok: false,
      stdout: String(detail.stdout ?? ""),
      stderr: String(detail.stderr ?? ""),
      code: detail.code,
      killed: detail.killed === true,
      message: detail.message,
    };
  }
}

function describeFailure(outcome: CommandOutcome): string {
  const parts: string[] = [];
  if (outcome.killed) parts.push("таймаут");
  const stderr = outcome.stderr.trim();
  const stdout = outcome.stdout.trim();
  if (stderr) parts.push(stderr);
  if (!stderr && stdout) parts.push(stdout);
  if (parts.length === 0) parts.push(outcome.message ?? "команда завершилась с ошибкой");
  if (outcome.code !== undefined && outcome.code !== null) {
    parts.push(`(exit ${String(outcome.code)})`);
  }
  return parts.join(" ").slice(0, 600);
}

/** Probes the official CLI: version, single-account sign-in status, and model list. */
export async function probeAgy(agyPath: string, timeoutMs = 25_000): Promise<AgyProbe> {
  const env = directEnv();
  const probe: AgyProbe = { path: agyPath, authState: "unknown" };

  const version = await runCommand(agyPath, ["--version"], { timeout: 15_000, env });
  if (!version.ok) {
    probe.authState = "failed";
    probe.error = describeFailure(version);
    return probe;
  }
  probe.version = version.stdout.trim().split(/\r?\n/)[0];

  const login = await runCommand(agyPath, ["login", "--status"], { timeout: 15_000, env });
  if (!login.ok) {
    probe.authState = "failed";
    probe.error =
      login.stdout.trim() || login.stderr.trim() || "Требуется вход через agy login.";
    return probe;
  }

  const match = `${login.stdout}\n${login.stderr}`.match(/Signed in as\s+([^\s(]+)/i);
  if (match) probe.email = match[1];

  const models = await runCommand(agyPath, ["models"], { timeout: timeoutMs, env });
  if (!models.ok) {
    probe.authState = "failed";
    probe.error = describeFailure(models);
    return probe;
  }
  const rows = models.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes("\t"));
  probe.modelCount = rows.length;
  probe.authState = rows.length > 0 ? "ok" : "failed";
  if (rows.length === 0) probe.error = "agy models вернул пустой список.";
  return probe;
}

export interface AcpHandshakeResult {
  ok: boolean;
  agentName?: string;
  version?: string;
  error?: string;
}

/** Official ACP handshake: `agy acp` + JSON-RPC initialize over stdio. */
export async function probeOfficialAcpHandshake(
  agyPath: string,
  timeoutMs = 30_000,
): Promise<AcpHandshakeResult> {
  return await new Promise((resolve) => {
    const env = directEnv();
    const child = spawn(agyPath, ["acp"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: AcpHandshakeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // Ignore kill errors.
      }
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: "Таймаут ACP initialize." });
    }, timeoutMs);

    child.once("error", (error) => {
      finish({ ok: false, error: error.message });
    });
    child.stdin.on("error", (error) => finish({ ok: false, error: error.message }));
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let message: { id?: unknown; result?: { agentInfo?: { name?: string; version?: string } }; error?: { message?: string } };
        try {
          message = JSON.parse(trimmed) as typeof message;
        } catch {
          continue;
        }
        if (message?.id !== 1) continue;
        if (message.error) {
          finish({ ok: false, error: message.error.message ?? JSON.stringify(message.error) });
          return;
        }
        if (!message.result) continue;
        finish({
          ok: true,
          agentName: message.result?.agentInfo?.name,
          version: message.result?.agentInfo?.version,
        });
        return;
      }
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.once("close", (code) => {
      const tail = stderr.trim().slice(-400);
      finish({
        ok: false,
        error: `agy acp завершился (${code ?? "null"})${tail ? `: ${tail}` : ""}`,
      });
    });

    try {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: "bb-custom-providers", version: "0.1.0" },
          },
        })}\n`,
      );
    } catch (error) {
      finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
