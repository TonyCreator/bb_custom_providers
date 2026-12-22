// TypeScript | src/server/gemini-web/config.ts | Gemini Web profile paths, proxy resolution, and dimension parsing

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GEMINI_WEB_TRANSPORTS = ["auto", "http", "cdp"] as const;
export type GeminiWebTransport = (typeof GEMINI_WEB_TRANSPORTS)[number];

export const GEMINI_WEB_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4"] as const;
export type GeminiWebAspectRatio = (typeof GEMINI_WEB_ASPECT_RATIOS)[number];

export const GEMINI_WEB_MIN_DIMENSION_PX = 64;
export const GEMINI_WEB_MAX_DIMENSION_PX = 8192;

export const GEMINI_WEB_PROFILE_DIR_NAME = "gemini-web-profile";
export const GEMINI_WEB_OUTPUT_DIR_NAME = "gemini-web-output";
export const GEMINI_WEB_SCRIPT_ENV = "CUSTOM_PROVIDERS_GEMINI_WEB_SCRIPT";
export const LEGACY_GEMINI_IMAGES_PLUGIN_ID = "gemini-images";

export function normalizeResolutionInput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "auto") {
    return "auto";
  }
  const match = trimmed.match(/^(\d+)\s*[xх×*:]\s*(\d+)$/i);
  if (!match) {
    return trimmed;
  }
  return `${Number(match[1])}x${Number(match[2])}`;
}

export function parseExactDimensions(
  resolution: string,
): { width: number; height: number } | null {
  const normalized = normalizeResolutionInput(resolution);
  const match = normalized.match(/^(\d+)x(\d+)$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < GEMINI_WEB_MIN_DIMENSION_PX ||
    width > GEMINI_WEB_MAX_DIMENSION_PX ||
    height < GEMINI_WEB_MIN_DIMENSION_PX ||
    height > GEMINI_WEB_MAX_DIMENSION_PX
  ) {
    return null;
  }
  return { width, height };
}

export function isValidGeminiWebResolution(value: string): boolean {
  return value === "auto" || parseExactDimensions(value) !== null;
}

export function resolveGeminiWebPluginDir(
  dataDir: string,
  pluginId = "custom-providers",
): string {
  return path.join(dataDir, "plugins", encodeURIComponent(pluginId));
}

export function resolveGeminiWebProfileDir(
  dataDir: string,
  pluginId = "custom-providers",
): string {
  return path.join(resolveGeminiWebPluginDir(dataDir, pluginId), GEMINI_WEB_PROFILE_DIR_NAME);
}

export function resolveGeminiWebOutputDir(
  dataDir: string,
  pluginId = "custom-providers",
): string {
  return path.join(resolveGeminiWebPluginDir(dataDir, pluginId), GEMINI_WEB_OUTPUT_DIR_NAME);
}

/** The cookie cache sits next to the Chrome profile, as `gemini_web_runner.py` expects. */
export function cookiesCachePath(profileDir: string): string {
  return path.join(path.dirname(profileDir), `${path.basename(profileDir)}-cookies.json`);
}

export function cdpStatePath(profileDir: string): string {
  return path.join(path.dirname(profileDir), `${path.basename(profileDir)}-cdp.json`);
}

export function resolveLegacyGeminiWebCookiesPath(dataDir: string): string {
  return path.join(
    dataDir,
    "plugins",
    LEGACY_GEMINI_IMAGES_PLUGIN_ID,
    `${GEMINI_WEB_PROFILE_DIR_NAME}-cookies.json`,
  );
}

/**
 * The `gemini-images` plugin already stores a signed-in Gemini Web cookie
 * cache. Copy it once into this plugin's data dir so an existing login keeps
 * working after the move.
 */
export async function adoptLegacyGeminiWebCookies(
  dataDir: string,
  profileDir: string,
): Promise<boolean> {
  const target = cookiesCachePath(profileDir);
  if (fs.existsSync(target)) return false;
  const legacy = resolveLegacyGeminiWebCookiesPath(dataDir);
  if (!fs.existsSync(legacy)) return false;
  try {
    const raw = await fsp.readFile(legacy, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return false;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, raw, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the proxy for the Gemini Web runner.
 * `none` (default) runs direct, `auto` reads `antigravity-pool/egress.json`,
 * any other value is used as the proxy URL.
 */
export async function resolveGeminiWebProxy(
  dataDir: string,
  settingValue?: string,
): Promise<string | undefined> {
  const trimmed = (settingValue ?? "").trim();
  if (trimmed === "" || trimmed.toLowerCase() === "none") {
    return undefined;
  }
  if (trimmed.toLowerCase() !== "auto") {
    return trimmed;
  }
  try {
    const egressPath = path.join(dataDir, "antigravity-pool", "egress.json");
    const parsed = JSON.parse(await fsp.readFile(egressPath, "utf8")) as {
      proxyUrl?: unknown;
    };
    if (typeof parsed.proxyUrl === "string" && parsed.proxyUrl.trim() !== "") {
      return parsed.proxyUrl.trim();
    }
  } catch {
    // No egress.json configured; run direct.
  }
  return undefined;
}

/**
 * Find `scripts/gemini_web_runner.py` next to the built `dist/` or the source
 * tree. `CUSTOM_PROVIDERS_GEMINI_WEB_SCRIPT` overrides the lookup.
 */
export function resolveGeminiWebScriptPath(
  startDir: string = path.dirname(fileURLToPath(import.meta.url)),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env[GEMINI_WEB_SCRIPT_ENV]?.trim();
  if (override) return override;
  let dir = startDir;
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(dir, "scripts", "gemini_web_runner.py");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, "../scripts/gemini_web_runner.py");
}
