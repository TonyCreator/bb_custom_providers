// TypeScript | src/server/antigravity/discover.ts | Cross-platform agy / adapter / node discovery and probing

import { execFile, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isExecutable } from "./config.ts";

const run = promisify(execFile);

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
      path.join(localAppData, "Programs", "nodejs"),
      path.join(programFiles, "Antigravity"),
      path.join(programFiles, "nodejs"),
    ];
  }
  return [
    path.join(home, ".local", "bin"),
    path.join(home, ".local", "pipx", "venvs", "agy-agent-acp", "bin"),
    path.join(home, "Library", "Application Support", "pipx", "venvs", "agy-agent-acp", "bin"),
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

export async function findNode(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    const stableWin = [
      path.join(programFiles, "nodejs", "node.exe"),
      path.join(localAppData, "Programs", "nodejs", "node.exe"),
    ];
    for (const candidate of stableWin) {
      if (await isExecutable(candidate)) return candidate;
    }
    return await findExecutable("node.exe", env, home, platform);
  }

  const stable = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  for (const candidate of stable) {
    if (await isExecutable(candidate)) return candidate;
  }
  return await findExecutable("node", env, home, platform);
}

export function buildLaunchPath(
  agyPath: string,
  adapterPath: string,
  home: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return dedupe([
    path.dirname(agyPath),
    path.dirname(adapterPath),
    ...extraSearchDirs(home, env, platform),
  ]).join(path.delimiter);
}

export interface AgyProbe {
  path: string;
  version?: string;
  authState: "ok" | "failed" | "unknown";
  modelCount?: number;
  error?: string;
}

function describeExecError(error: unknown): string {
  const detail = error as NodeJS.ErrnoException & {
    stderr?: string;
    stdout?: string;
    code?: unknown;
    killed?: boolean;
  };
  const parts: string[] = [];
  if (detail.killed) parts.push("timed out");
  const stderr = detail.stderr?.trim();
  const stdout = detail.stdout?.trim();
  if (stderr) parts.push(stderr);
  if (!stderr && stdout) parts.push(stdout);
  if (parts.length === 0) parts.push(detail.message ?? String(error));
  if (detail.code !== undefined && detail.code !== null) {
    parts.push(`(exit ${String(detail.code)})`);
  }
  return parts.join(" ").slice(0, 600);
}

export async function probeAgy(
  agyPath: string,
  timeoutMs = 25_000,
): Promise<AgyProbe> {
  const probe: AgyProbe = { path: agyPath, authState: "unknown" };
  const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(agyPath);

  try {
    const { stdout } = await run(agyPath, ["--version"], {
      timeout: 15_000,
      windowsHide: true,
      shell: useShell,
    });
    probe.version = stdout.trim().split(/\r?\n/)[0];
  } catch (error) {
    probe.authState = "failed";
    probe.error = describeExecError(error);
    return probe;
  }

  try {
    const { stdout } = await run(agyPath, ["models"], {
      timeout: timeoutMs,
      windowsHide: true,
      shell: useShell,
    });
    const models = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes("\t"));
    probe.authState = models.length > 0 ? "ok" : "failed";
    probe.modelCount = models.length;
  } catch (error) {
    const killed = (error as { killed?: boolean }).killed === true;
    probe.authState = killed ? "unknown" : "failed";
    probe.error = describeExecError(error);
  }

  return probe;
}

export async function probeAdapterHandshake(
  command: string,
  args: string[],
  launchEnv: Record<string, string>,
  timeoutMs = 45_000,
): Promise<{ ok: boolean; agentName?: string; version?: string; error?: string }> {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...launchEnv },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: {
      ok: boolean;
      agentName?: string;
      version?: string;
      error?: string;
    }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if child already exited.
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        error: `No ACP initialize response within ${Math.round(timeoutMs / 1000)}s. ${stderr.slice(-400)}`,
      });
    }, timeoutMs);

    child.on("error", (error) => {
      finish({ ok: false, error: error.message });
    });

    child.on("exit", (code) => {
      finish({
        ok: false,
        error: `Adapter exited with code ${code ?? "null"}. ${stderr.slice(-400)}`,
      });
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;

      try {
        const message = JSON.parse(stdout.slice(0, newline).replace(/\r$/, "")) as {
          result?: { agentInfo?: { name?: string; version?: string } };
          error?: { message?: string };
        };
        if (message.error) {
          finish({ ok: false, error: message.error.message ?? "ACP error" });
          return;
        }
        finish({
          ok: true,
          agentName: message.result?.agentInfo?.name,
          version: message.result?.agentInfo?.version,
        });
      } catch (error) {
        finish({ ok: false, error: `Unparseable ACP reply: ${String(error)}` });
      }
    });

    child.stdin?.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
          },
        },
      })}\n`,
    );
  });
}
