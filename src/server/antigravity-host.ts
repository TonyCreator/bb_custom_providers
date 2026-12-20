import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { basename, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { AGY_BINARIES, directEnv, findFirstExecutable } from "./antigravity/discover.ts";
import type { AntigravityUsage } from "../shared/antigravity-usage-contract.ts";

const exec = promisify(execFile);
const cliResult = z.object({ status: z.literal("SUCCESS"), command: z.object({ name: z.literal("usage"), data: z.object({
  groups: z.array(z.object({ name: z.string(), buckets: z.array(z.object({
    name: z.string(), window: z.string(), remaining_fraction: z.number().min(0).max(1), reset_time: z.string().nullish(),
  })) })),
}) }) });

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

/** Read the signed-in account's quotas directly on the thread's machine. */
export async function readRoutedAntigravityUsage(
  _threadId: string,
  signal: AbortSignal,
  cliPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AntigravityUsage | null> {
  cliPath ??= await findFirstExecutable(AGY_BINARIES, env, env.HOME || homedir());
  if (!cliPath) return { status: "not_installed" };
  if (!isAbsolute(cliPath) || !/^agy(?:\.exe)?$/i.test(basename(cliPath))) {
    throw new Error("Invalid CLI path");
  }
  try {
    const { stdout } = await exec(cliPath, ["usage", "--json"], {
      cwd: env.HOME || homedir(),
      env: directEnv(env),
      signal,
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return parseAntigravityUsage(stdout);
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    if (/please sign in|not logged into Antigravity/i.test(stderr)) {
      return { status: "unauthenticated" };
    }
    return { status: "error", message: "Не удалось прочитать квоты через agy CLI." };
  }
}
