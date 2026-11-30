// TypeScript | src/shared/bridge-storage.ts | Atomic config.json and 0600 secrets.json persistence under bridge-data

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createEmptyPluginSecrets,
  persistedPluginSecretsSchema,
  persistedPluginStateSchema,
  type PersistedPluginSecrets,
  type PersistedPluginState,
} from "./schemas.ts";

export const CONFIG_FILE_NAME = "config.json";
export const SECRETS_FILE_NAME = "secrets.json";

export function resolveBridgeDataDir(bbDataDir: string, pluginId: string): string {
  return path.join(bbDataDir, "plugins", encodeURIComponent(pluginId), "bridge-data");
}

export function ensureSecureDir(dirPath: string, mode = 0o700): void {
  fs.mkdirSync(dirPath, { recursive: true, mode });
  try {
    fs.chmodSync(dirPath, mode);
  } catch {
    // Ignore chmod failures on filesystems that do not support POSIX permissions.
  }
}

export function atomicWriteFile(filePath: string, content: string, mode: number): void {
  const dir = path.dirname(filePath);
  ensureSecureDir(dir, 0o700);

  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode, flag: "wx" });
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Ignore on unsupported filesystems.
    }
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Ignore on unsupported filesystems.
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err;
  }
}

export function atomicWriteJson(filePath: string, data: unknown, mode: number): void {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  atomicWriteFile(filePath, serialized, mode);
}

export function readBridgeConfig(bridgeDataDir: string): PersistedPluginState | null {
  const configPath = path.join(bridgeDataDir, CONFIG_FILE_NAME);
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }

  const parsedJson: unknown = JSON.parse(raw);
  return persistedPluginStateSchema.parse(parsedJson);
}

export function writeBridgeConfig(bridgeDataDir: string, state: PersistedPluginState): void {
  const validated = persistedPluginStateSchema.parse(state);
  ensureSecureDir(bridgeDataDir, 0o700);
  const configPath = path.join(bridgeDataDir, CONFIG_FILE_NAME);
  atomicWriteJson(configPath, validated, 0o644);
}

export function readBridgeSecrets(bridgeDataDir: string): PersistedPluginSecrets {
  const secretsPath = path.join(bridgeDataDir, SECRETS_FILE_NAME);
  let raw: string;
  try {
    raw = fs.readFileSync(secretsPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return createEmptyPluginSecrets();
    }
    throw err;
  }

  const parsedJson: unknown = JSON.parse(raw);
  return persistedPluginSecretsSchema.parse(parsedJson);
}

export function writeBridgeSecrets(
  bridgeDataDir: string,
  secrets: PersistedPluginSecrets,
): void {
  const validated = persistedPluginSecretsSchema.parse(secrets);
  ensureSecureDir(bridgeDataDir, 0o700);
  const secretsPath = path.join(bridgeDataDir, SECRETS_FILE_NAME);
  atomicWriteJson(secretsPath, validated, 0o600);
}
