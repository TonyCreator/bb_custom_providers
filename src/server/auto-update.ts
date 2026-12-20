// TypeScript | src/server/auto-update.ts | Daily plugin auto-update from Git: fetch, reset, install, build, reload

import { execFile, spawn } from "node:child_process";
import path from "node:path";
import {
  readAutoUpdateStatus,
  writeAutoUpdateStatus,
  type AutoUpdateStatusFile,
} from "../shared/auto-update.ts";

export interface AutoUpdateExecResult {
  stdout: string;
  stderr: string;
}

export type AutoUpdateExec = (
  cmd: string,
  args: string[],
  options?: { cwd?: string },
) => Promise<AutoUpdateExecResult>;

export interface AutoUpdateLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface AutoUpdateControllerOptions {
  root: string;
  bridgeDataDir: string;
  pluginId: string;
  isManaged: boolean;
  log: AutoUpdateLogger;
  remote?: string;
  branch?: string;
  bbBin?: string;
  onChange?: (status: AutoUpdateStatusFile) => void;
  exec?: AutoUpdateExec;
  reload?: (pluginId: string) => void;
  now?: () => number;
}

interface CommandResult extends AutoUpdateExecResult {
  ok: boolean;
}

function needsShell(cmd: string): boolean {
  if (process.platform !== "win32") return false;
  const base = path.basename(cmd).toLowerCase();
  return base === "npm" || base === "npx" || base.startsWith("bb");
}

function defaultExec(
  cmd: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<AutoUpdateExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd: options.cwd,
        env: process.env,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        shell: needsShell(cmd),
      },
      (error, stdout, stderr) => {
        if (error) {
          const enriched = error as Error & { stdout?: string; stderr?: string };
          enriched.stdout = String(stdout ?? "");
          enriched.stderr = String(stderr ?? "");
          reject(enriched);
          return;
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function spawnReload(bbBin: string, pluginId: string, root: string): void {
  const child = spawn(bbBin, ["plugin", "reload", pluginId], {
    cwd: root,
    env: process.env,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    shell: needsShell(bbBin),
  });
  child.unref();
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const detail = (err as Error & { stderr?: string }).stderr;
    const text = typeof detail === "string" && detail.trim() ? detail.trim() : err.message;
    return text;
  }
  return String(err);
}

export class AutoUpdateController {
  private readonly root: string;
  private readonly bridgeDataDir: string;
  private readonly pluginId: string;
  private readonly isManaged: boolean;
  private readonly remote: string;
  private readonly branch: string;
  private readonly bbBin: string;
  private readonly log: AutoUpdateLogger;
  private readonly onChange?: (status: AutoUpdateStatusFile) => void;
  private readonly exec: AutoUpdateExec;
  private readonly reload: (pluginId: string) => void;
  private readonly now: () => number;
  private running: Promise<AutoUpdateStatusFile> | null = null;

  constructor(options: AutoUpdateControllerOptions) {
    this.root = options.root;
    this.bridgeDataDir = options.bridgeDataDir;
    this.pluginId = options.pluginId;
    this.isManaged = options.isManaged;
    this.remote = options.remote ?? process.env.SYNC_REMOTE ?? "origin";
    this.branch = options.branch ?? process.env.SYNC_BRANCH ?? "main";
    this.bbBin = options.bbBin ?? process.env.BB_CLI ?? "bb";
    this.log = options.log;
    this.onChange = options.onChange;
    this.exec = options.exec ?? defaultExec;
    this.reload = options.reload ?? ((pluginId) => spawnReload(this.bbBin, pluginId, this.root));
    this.now = options.now ?? (() => Date.now());
  }

  getStatus(): AutoUpdateStatusFile {
    return readAutoUpdateStatus(this.bridgeDataDir);
  }

  /** Runs one check; concurrent callers share the same run. */
  checkAndUpdate(): Promise<AutoUpdateStatusFile> {
    if (this.running) return this.running;
    const run = this.runCheck().finally(() => {
      this.running = null;
    });
    this.running = run;
    return run;
  }

  private async runCheck(): Promise<AutoUpdateStatusFile> {
    const checkedAt = new Date(this.now()).toISOString();
    const base: AutoUpdateStatusFile = {
      lastCheckedAt: checkedAt,
      lastResult: null,
      lastMessage: null,
      localSha: null,
      remoteSha: null,
    };

    try {
      const fetched = await this.git(["fetch", "--quiet", this.remote, this.branch]);
      if (!fetched.ok) {
        throw new Error(`git fetch failed: ${fetched.stderr.trim() || "unknown error"}`);
      }

      const localResult = await this.git(["rev-parse", "HEAD"]);
      const remoteResult = await this.git(["rev-parse", `${this.remote}/${this.branch}`]);
      if (!localResult.ok || !remoteResult.ok) {
        throw new Error("Cannot resolve local or remote git revision.");
      }
      const localSha = localResult.stdout.trim();
      const remoteSha = remoteResult.stdout.trim();
      if (!localSha || !remoteSha) {
        throw new Error("Cannot resolve local or remote git revision.");
      }

      const withShas = { ...base, localSha, remoteSha };
      if (localSha === remoteSha) {
        return this.record({
          ...withShas,
          lastResult: "up-to-date",
          lastMessage: "Обновлений нет.",
        });
      }

      const localIsAncestor = await this.git([
        "merge-base",
        "--is-ancestor",
        localSha,
        remoteSha,
      ]);
      if (!localIsAncestor.ok) {
        const remoteIsAncestor = await this.git([
          "merge-base",
          "--is-ancestor",
          remoteSha,
          localSha,
        ]);
        return this.record({
          ...withShas,
          lastResult: "skipped",
          lastMessage: remoteIsAncestor.ok
            ? "Локальная ветка впереди origin."
            : "Ветки разошлись, обновление пропущено.",
        });
      }

      if (!this.isManaged) {
        const status = await this.git(["status", "--porcelain"]);
        if (!status.ok) {
          throw new Error(`git status failed: ${status.stderr.trim() || "unknown error"}`);
        }
        if (status.stdout.trim().length > 0) {
          return this.record({
            ...withShas,
            lastResult: "skipped",
            lastMessage: "Есть незакоммиченные изменения, обновление пропущено.",
          });
        }
      }

      const applied = this.isManaged
        ? await this.git(["reset", "--hard", `${this.remote}/${this.branch}`])
        : await this.git(["pull", "--ff-only", "--quiet", this.remote, this.branch]);
      if (!applied.ok) {
        throw new Error(`git update failed: ${applied.stderr.trim() || "unknown error"}`);
      }

      const diff = await this.git(["diff", "--name-only", localSha, remoteSha]);
      const changedFiles = diff.ok
        ? diff.stdout.split(/\r?\n/).filter((file) => file.length > 0)
        : [];
      const depsChanged = changedFiles.some(
        (file) => file === "package.json" || file === "package-lock.json",
      );
      if (depsChanged) {
        const install = await this.run("npm", ["install", "--no-audit", "--no-fund"], this.root);
        if (!install.ok) {
          throw new Error(`npm install failed: ${install.stderr.trim() || "unknown error"}`);
        }
      }

      const build = await this.run(this.bbBin, ["plugin", "build", "."], this.root);
      if (!build.ok) {
        throw new Error(`bb plugin build failed: ${build.stderr.trim() || "unknown error"}`);
      }

      const updated = this.record({
        ...withShas,
        lastResult: "updated",
        lastMessage: `Обновлено: ${localSha.slice(0, 7)} → ${remoteSha.slice(0, 7)}`,
      });
      this.log.info(`auto-update applied: ${localSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}`);
      this.reload(this.pluginId);
      return updated;
    } catch (err) {
      const message = errorText(err);
      this.log.warn(`auto-update failed: ${message}`);
      return this.record({
        ...base,
        lastResult: "error",
        lastMessage: message,
      });
    }
  }

  private record(status: AutoUpdateStatusFile): AutoUpdateStatusFile {
    const written = writeAutoUpdateStatus(this.bridgeDataDir, status);
    try {
      this.onChange?.(written);
    } catch {
      // A notification failure must not change the recorded outcome.
    }
    return written;
  }

  private async git(args: string[]): Promise<CommandResult> {
    return this.run("git", ["-C", this.root, ...args], this.root);
  }

  private async run(cmd: string, args: string[], cwd: string): Promise<CommandResult> {
    try {
      const res = await this.exec(cmd, args, { cwd });
      return { ok: true, stdout: res.stdout, stderr: res.stderr };
    } catch (err) {
      const detail = err as Error & { stdout?: string; stderr?: string };
      return {
        ok: false,
        stdout: typeof detail.stdout === "string" ? detail.stdout : "",
        stderr:
          typeof detail.stderr === "string" && detail.stderr.trim()
            ? detail.stderr
            : errorText(err),
      };
    }
  }
}
