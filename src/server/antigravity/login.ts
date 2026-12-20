// TypeScript | src/server/antigravity/login.ts | Official agy login --no-browser session flow for the single account

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import { directEnv } from "./discover.ts";

export interface AntigravityLoginStart {
  sessionId: string;
  authUrl: string;
}

interface LoginSession {
  child: ChildProcessWithoutNullStreams;
  exitCode: number | null;
  exitPromise: Promise<void>;
  expiry: NodeJS.Timeout;
  submitted: boolean;
}

const sessions = new Map<string, LoginSession>();
const AUTH_URL_RE = /https:\/\/accounts\.google\.com\/[^\s"'<>\x1b]+/;

export function extractAuthUrl(text: string): string | null {
  const match = text.match(AUTH_URL_RE);
  return match ? match[0].replace(/[).,;]+$/u, "") : null;
}

export function cancelAntigravityLogin(sessionId: string): boolean {
  const session = sessions.get(sessionId);
  if (!session) return false;
  sessions.delete(sessionId);
  clearTimeout(session.expiry);
  try {
    session.child.kill();
  } catch {
    // Ignore kill errors.
  }
  return true;
}

export function cancelAllAntigravityLogins(): void {
  for (const id of [...sessions.keys()]) {
    cancelAntigravityLogin(id);
  }
}

/**
 * Starts `agy login --no-browser` in the real HOME with proxy variables
 * cleared. Returns the Google OAuth URL printed by the official CLI; the
 * session waits for the authorization code on stdin.
 */
export async function startAntigravityLogin(
  agyPath: string,
  timeoutMs = 20_000,
): Promise<AntigravityLoginStart> {
  cancelAllAntigravityLogins();
  const child = spawn(agyPath, ["login", "--no-browser"], {
    env: directEnv(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let resolveExit: () => void = () => {};
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const id = `agylogin_${crypto.randomUUID()}`;
  const session: LoginSession = {
    child,
    exitCode: null,
    exitPromise,
    expiry: setTimeout(() => cancelAntigravityLogin(id), 10 * 60_000),
    submitted: false,
  };
  sessions.set(id, session);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cancelAntigravityLogin(id);
      reject(new Error("agy login не выдал ссылку входа."));
    }, timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      clearTimeout(session.expiry);
      sessions.delete(id);
      session.exitCode = code;
      resolveExit();
      if (!ready) reject(new Error("agy login завершился до получения ссылки. Проверьте статус аккаунта."));
    };
    child.once("error", () => finish(-1));
    child.stdin.on("error", () => cancelAntigravityLogin(id));
    child.once("close", finish);

    // Read complete lines so a URL split over multiple chunks is never truncated.
    // Stop collecting output before forwarding the authorization code.
    let ready = false;
    for (const stream of [child.stdout, child.stderr]) {
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        if (ready || !sessions.has(id)) return;
        const lines = (buffer + chunk).split(/[\r\n]/);
        buffer = (lines.pop() ?? "").slice(-20_000);
        for (const line of lines) {
          const authUrl = extractAuthUrl(line);
          if (!authUrl) continue;
          clearTimeout(timer);
          ready = true;
          resolve({ sessionId: id, authUrl });
          return;
        }
      });
    }
  });
}

/**
 * Sends the authorization code to the waiting CLI and
 * waits for it to finish. The code is never logged or stored.
 */
export async function completeAntigravityLogin(
  sessionId: string,
  code: string,
  timeoutMs = 60_000,
): Promise<{ ok: boolean; message: string }> {
  const session = sessions.get(sessionId);
  if (!session) {
    return { ok: false, message: "Сессия входа не найдена. Начните вход заново." };
  }
  const trimmed = code.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    return { ok: false, message: "Вставьте код авторизации одной строкой." };
  }
  if (session.submitted) return { ok: false, message: "Код уже отправлен." };
  session.submitted = true;
  session.child.stdin.end(`${trimmed}\n`);
  let timer: NodeJS.Timeout | undefined;
  const finished = await Promise.race([
    session.exitPromise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (!finished) {
    cancelAntigravityLogin(sessionId);
    return { ok: false, message: "agy login не завершил вход вовремя." };
  }
  if (session.exitCode !== 0) {
    return { ok: false, message: "agy login не подтвердил вход. Начните вход заново." };
  }
  return { ok: true, message: "Вход выполнен через официальный agy CLI." };
}
