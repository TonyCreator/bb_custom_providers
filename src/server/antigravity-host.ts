import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { AntigravityUsage } from "../shared/antigravity-usage-contract.ts";

const exec = promisify(execFile);
const cliResult = z.object({ status: z.literal("SUCCESS"), command: z.object({ name: z.literal("usage"), data: z.object({
  groups: z.array(z.object({ name: z.string(), buckets: z.array(z.object({
    name: z.string(), window: z.string(), remaining_fraction: z.number().min(0).max(1), reset_time: z.string().nullish(),
  })) })),
}) }) });
const poolSchema = z.object({
  enabled: z.boolean().optional(),
  activeAccountId: z.string().nullish(),
  accounts: z.array(z.object({ id: z.string(), label: z.string().optional(), email: z.string().nullish() })),
});

export function parseAntigravityUsage(stdout: string): AntigravityUsage {
  const data = cliResult.parse(JSON.parse(stdout)).command.data;
  return { status: "ok", windows: data.groups.flatMap(({ name, buckets }) => buckets.map((bucket) => ({
    label: `${name}: ${bucket.name.replace(/\s+remaining$/iu, "")}`,
    model: name.replace(/\s+models$/iu, ""),
    kind: bucket.window === "5h" ? "five-hour" : bucket.window === "weekly" ? "weekly" : "custom",
    usedPercent: Math.round((1 - bucket.remaining_fraction) * 10_000) / 100,
    resetsAt: bucket.reset_time && Date.parse(bucket.reset_time) > 0 ? bucket.reset_time : null,
  }))) };
}

async function optionalJson(file: string): Promise<unknown> {
  return readFile(file, "utf8").then(JSON.parse, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function resolvePoolAccount(root: string, threadId: string, env: NodeJS.ProcessEnv) {
  const dir = join(root, "antigravity-pool");
  const config = poolSchema.parse(await optionalJson(join(dir, "pool.json")));
  const bindings = z.record(z.string(), z.string()).parse(await optionalJson(join(dir, "thread-accounts.json")) ?? {});
  const selector = env.AGY_POOL_ACCOUNT?.trim() || bindings[threadId]?.trim() || (config.enabled ? config.activeAccountId : null);
  const account = selector && config.accounts.find(({ id, label, email }) =>
    id === selector || label?.toLowerCase() === selector.toLowerCase() || email?.toLowerCase() === selector.toLowerCase());
  if ((selector || config.enabled) && !account) throw new Error("No matching pool account");
  return account || null;
}

/** Run on the session host. Never substitute the default CLI if a configured route fails. */
export async function readRoutedAntigravityUsage(
  threadId: string, signal: AbortSignal, cliPath?: string, env = process.env,
): Promise<AntigravityUsage | null> {
  const home = env.AGY_REAL_HOME || homedir();
  const roots = new Set([env.BB_DATA_DIR, join(home, ".bb")]);
  const args = ["usage", "--json"];
  let poolFound = false;
  try {
    for (const root of roots) {
      if (!root) continue;
      try {
        await stat(join(root, "antigravity-pool"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      poolFound = true;
      // Pin the mapped or active account; hovering must not select another account by model quota.
      const account = await resolvePoolAccount(root, threadId, env);
      const launcher = join(root, "agy-pool-bin.mjs");
      const { stdout } = await exec(process.execPath, [launcher, ...args], {
        cwd: home, env: { ...env, BB_DATA_DIR: root, BB_THREAD_ID: threadId, AGY_POOL_ACCOUNT: account?.id ?? "" },
        signal, timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true,
      });
      return { ...parseAntigravityUsage(stdout), accountEmail: account?.email ?? null };
    }
    if (!cliPath) return null;
    if (!isAbsolute(cliPath) || !/^agy(?:\.exe)?$/i.test(basename(cliPath))) throw new Error("Invalid CLI path");
    const { stdout } = await exec(cliPath, args, {
      cwd: home, env, signal, timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true,
    });
    return parseAntigravityUsage(stdout);
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    if (/please sign in|not logged into Antigravity/i.test(stderr)) return { status: "unauthenticated" };
    // Subprocess diagnostics may contain proxy credentials; keep them on the host.
    return { status: "error", message: poolFound && /Bad Gateway|all proxies failed/i.test(stderr)
      ? "Прокси Antigravity не вернул квоты. Другой маршрут не использовался."
      : "Не удалось прочитать квоты через настроенный маршрут Antigravity." };
  }
}
