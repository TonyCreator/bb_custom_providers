// TypeScript | src/shared/secret-utils.ts | Secret masking, URL credential extraction/sanitization, and slug generation

import crypto from "node:crypto";

export type ProxyProtocol = "http" | "https" | "socks5" | "socks5h";

export const SUPPORTED_PROXY_PROTOCOLS: readonly ProxyProtocol[] = [
  "http",
  "https",
  "socks5",
  "socks5h",
];

const DEFAULT_PROXY_PORTS: Record<ProxyProtocol, number> = {
  http: 80,
  https: 443,
  socks5: 1080,
  socks5h: 1080,
};

export interface SanitizedProxyUrlResult {
  cleanUrl: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  extractedUsername: string | null;
  extractedPassword: string | null;
}

export function maskApiKey(key: string | null | undefined): string | null {
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length >= 8) {
    return `••••${trimmed.slice(-4)}`;
  }
  return "••••";
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function sanitizeProxyUrl(rawUrl: string): SanitizedProxyUrlResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Proxy URL must not be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid proxy URL format.");
  }

  const rawProtocol = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (
    rawProtocol !== "http" &&
    rawProtocol !== "https" &&
    rawProtocol !== "socks5" &&
    rawProtocol !== "socks5h"
  ) {
    throw new Error(
      `Unsupported proxy protocol "${rawProtocol}". Supported: http, https, socks5, socks5h.`,
    );
  }
  const protocol: ProxyProtocol = rawProtocol;

  const host = parsed.hostname;
  if (!host) {
    throw new Error("Proxy URL must include a valid host.");
  }

  let port: number;
  if (parsed.port) {
    const numericPort = Number(parsed.port);
    if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      throw new Error(`Invalid proxy port "${parsed.port}".`);
    }
    port = numericPort;
  } else {
    port = DEFAULT_PROXY_PORTS[protocol];
  }

  const hasEmbeddedUsername = parsed.username.length > 0;
  const hasEmbeddedPassword = parsed.password.length > 0;
  const extractedUsername = hasEmbeddedUsername
    ? safeDecodeURIComponent(parsed.username)
    : null;
  const extractedPassword = hasEmbeddedPassword
    ? safeDecodeURIComponent(parsed.password)
    : null;

  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const cleanUrl = `${protocol}://${formattedHost}:${port}`;

  return {
    cleanUrl,
    protocol,
    host,
    port,
    extractedUsername,
    extractedPassword,
  };
}

export function buildAuthenticatedProxyUrl(
  cleanUrl: string,
  cred: { username: string; password: string } | null | undefined,
): string {
  const sanitized = sanitizeProxyUrl(cleanUrl);
  if (!cred || (!cred.username && !cred.password)) {
    return sanitized.cleanUrl;
  }

  const formattedHost =
    sanitized.host.includes(":") && !sanitized.host.startsWith("[")
      ? `[${sanitized.host}]`
      : sanitized.host;
  const encodedUser = encodeURIComponent(cred.username);
  const encodedPass = encodeURIComponent(cred.password);
  return `${sanitized.protocol}://${encodedUser}:${encodedPass}@${formattedHost}:${sanitized.port}`;
}

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Base URL must not be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Base URL format. Use http:// or https://.");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error('Base URL must start with "http://" or "https://".');
  }

  if (!parsed.hostname) {
    throw new Error("Base URL must include a hostname.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Base URL must not contain embedded credentials; use the API key field.");
  }

  parsed.hash = "";
  const cleanedPath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = cleanedPath;

  return parsed.toString().replace(/\/+$/, "");
}

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

export function slugifyDisplayName(displayName: string): string {
  const lowered = displayName.trim().toLowerCase();
  let transliterated = "";
  for (const ch of lowered) {
    transliterated += CYRILLIC_TO_LATIN[ch] ?? ch;
  }

  const slug = transliterated
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");

  if (slug.length >= 2) {
    return slug;
  }
  if (slug.length === 1) {
    return `${slug}-provider`;
  }
  return `provider-${crypto.randomBytes(3).toString("hex")}`;
}

export function generateProxyId(existingIds?: Iterable<string>): string {
  const existing = new Set<string>(existingIds ?? []);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const id = `prx-${crypto.randomUUID().slice(0, 8)}`;
    if (!existing.has(id)) {
      return id;
    }
  }
  return `prx-${crypto.randomBytes(6).toString("hex")}`;
}
