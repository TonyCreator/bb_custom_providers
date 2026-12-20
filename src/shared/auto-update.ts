// TypeScript | src/shared/auto-update.ts | Auto-update status file and plugin root helpers

import fs from "node:fs";
import path from "node:path";

export const AUTO_UPDATE_STATUS_FILE = "auto-update.json";

export const AUTO_UPDATE_RESULTS = ["updated", "up-to-date", "skipped", "error"] as const;

export type AutoUpdateResult = (typeof AUTO_UPDATE_RESULTS)[number];

export interface AutoUpdateStatusFile {
  lastCheckedAt: string | null;
  lastResult: AutoUpdateResult | null;
  lastMessage: string | null;
  localSha: string | null;
  remoteSha: string | null;
}

export function emptyAutoUpdateStatus(): AutoUpdateStatusFile {
  return {
    lastCheckedAt: null,
    lastResult: null,
    lastMessage: null,
    localSha: null,
    remoteSha: null,
  };
}

export function autoUpdateStatusPath(dataDir: string): string {
  return path.join(dataDir, AUTO_UPDATE_STATUS_FILE);
}

function toResult(value: unknown): AutoUpdateResult | null {
  return typeof value === "string" && (AUTO_UPDATE_RESULTS as readonly string[]).includes(value)
    ? (value as AutoUpdateResult)
    : null;
}

function toNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function readAutoUpdateStatus(dataDir: string): AutoUpdateStatusFile {
  try {
    const file = autoUpdateStatusPath(dataDir);
    if (!fs.existsSync(file)) return emptyAutoUpdateStatus();
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyAutoUpdateStatus();
    }
    const record = parsed as Record<string, unknown>;
    return {
      lastCheckedAt: toNullableString(record.lastCheckedAt),
      lastResult: toResult(record.lastResult),
      lastMessage: toNullableString(record.lastMessage),
      localSha: toNullableString(record.localSha),
      remoteSha: toNullableString(record.remoteSha),
    };
  } catch {
    return emptyAutoUpdateStatus();
  }
}

export function writeAutoUpdateStatus(
  dataDir: string,
  status: AutoUpdateStatusFile,
): AutoUpdateStatusFile {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = autoUpdateStatusPath(dataDir);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // Status is advisory: a failed write must not break the update flow.
  }
  return status;
}

/** Source root of the plugin: a bundled entry runs from `<root>/dist`. */
export function resolvePluginRoot(pluginRoot: string): string {
  return path.basename(pluginRoot) === "dist" ? path.dirname(pluginRoot) : pluginRoot;
}

/** True when the plugin runs from a copy that bb keeps inside its data dir. */
export function isManagedPluginRoot(root: string, dataDir: string, pluginId: string): boolean {
  const managedBase = path.resolve(dataDir, "plugins", pluginId);
  const resolved = path.resolve(root);
  return resolved === managedBase || resolved.startsWith(`${managedBase}${path.sep}`);
}
