// TypeScript | src/shared/proxy-transport.ts | Zero-dependency HTTP/HTTPS/SOCKS5/SOCKS5H proxy transport with SSE abort and testProxy

import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { ProxyProtocol } from "./secret-utils.ts";

interface ParsedProxyEndpoint {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string | null;
  password: string | null;
}

export interface TestProxyInput {
  proxyUrl: string;
  probeUrl?: string;
  timeoutMs?: number;
}

export interface TestProxyOutput {
  ok: boolean;
  latencyMs: number;
  protocol: ProxyProtocol;
  details: string | null;
  error: string | null;
}

const DEFAULT_PORTS: Record<ProxyProtocol, number> = {
  http: 80,
  https: 443,
  socks5: 1080,
  socks5h: 1080,
};

const DEFAULT_TEST_TIMEOUT_MS = 8_000;
const DEFAULT_HTTP_PROBE_URL = "https://example.com:443";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseProxyEndpoint(rawUrl: string): ParsedProxyEndpoint {
  const parsed = new URL(rawUrl.trim());
  const rawProtocol = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (
    rawProtocol !== "http" &&
    rawProtocol !== "https" &&
    rawProtocol !== "socks5" &&
    rawProtocol !== "socks5h"
  ) {
    throw new Error(`Unsupported proxy protocol "${rawProtocol}".`);
  }
  const protocol: ProxyProtocol = rawProtocol;
  const host = parsed.hostname;
  if (!host) {
    throw new Error("Proxy URL is missing a hostname.");
  }
  const port = parsed.port ? Number(parsed.port) : DEFAULT_PORTS[protocol];
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid proxy port: ${parsed.port}`);
  }
  const username = parsed.username ? safeDecode(parsed.username) : null;
  const password = parsed.password ? safeDecode(parsed.password) : null;
  return { protocol, host, port, username, password };
}

function makeAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" && reason ? reason : "The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function buildBasicProxyAuthHeader(proxy: ParsedProxyEndpoint): string | null {
  if (proxy.username === null && proxy.password === null) return null;
  const token = Buffer.from(`${proxy.username ?? ""}:${proxy.password ?? ""}`, "utf8").toString(
    "base64",
  );
  return `Basic ${token}`;
}

function createCombinedAbort(
  callerSignal?: AbortSignal | null,
  timeoutMs?: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;

  const onCallerAbort = () => {
    controller.abort(makeAbortError(callerSignal?.reason));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(makeAbortError(callerSignal.reason));
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms.`);
      timeoutErr.name = "TimeoutError";
      controller.abort(timeoutErr);
    }, timeoutMs);
    timer.unref();
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    },
  };
}

class SocketReader {
  private chunks: Buffer[] = [];
  private bufferedLen = 0;
  private closed = false;
  private socketError: Error | null = null;
  private waiters: Array<{
    need: number;
    resolve: (buf: Buffer) => void;
    reject: (err: Error) => void;
  }> = [];

  private readonly socket: net.Socket;

  constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
    socket.on("end", this.onClose);
  }

  private onData = (chunk: Buffer): void => {
    this.chunks.push(chunk);
    this.bufferedLen += chunk.length;
    this.flush();
  };

  private onError = (err: Error): void => {
    this.socketError = err;
    this.closed = true;
    this.flush();
  };

  private onClose = (): void => {
    this.closed = true;
    this.flush();
  };

  private consume(n: number): Buffer {
    const combined = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const out = combined.subarray(0, n);
    const rest = combined.subarray(n);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.bufferedLen = rest.length;
    return out;
  }

  private flush(): void {
    while (this.waiters.length > 0) {
      const next = this.waiters[0]!;
      if (this.bufferedLen >= next.need) {
        this.waiters.shift();
        next.resolve(this.consume(next.need));
        continue;
      }
      if (this.closed) {
        this.waiters.shift();
        next.reject(
          this.socketError ?? new Error("SOCKS5 connection closed unexpectedly during handshake."),
        );
        continue;
      }
      break;
    }
  }

  readExact(n: number, signal?: AbortSignal): Promise<Buffer> {
    if (signal?.aborted) {
      return Promise.reject(makeAbortError(signal.reason));
    }
    if (this.bufferedLen >= n) {
      return Promise.resolve(this.consume(n));
    }
    if (this.closed) {
      return Promise.reject(
        this.socketError ?? new Error("SOCKS5 connection closed unexpectedly during handshake."),
      );
    }

    return new Promise<Buffer>((resolve, reject) => {
      const waiter = {
        need: n,
        resolve: (buf: Buffer) => {
          cleanup();
          resolve(buf);
        },
        reject: (err: Error) => {
          cleanup();
          reject(err);
        },
      };

      const onAbort = () => {
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(makeAbortError(signal?.reason));
      };

      const cleanup = () => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.waiters.push(waiter);
    });
  }

  detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
    this.socket.off("end", this.onClose);
    if (this.bufferedLen > 0) {
      const leftover = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
      this.chunks = [];
      this.bufferedLen = 0;
      this.socket.unshift(leftover);
    }
  }
}

function writeSocket(socket: net.Socket, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(buf, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function connectTcpSocket(
  host: string,
  port: number,
  signal: AbortSignal,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError(signal.reason));
      return;
    }

    const socket = net.connect({ host, port });

    const onAbort = () => {
      cleanup();
      socket.destroy();
      reject(makeAbortError(signal.reason));
    };

    const onConnect = () => {
      cleanup();
      resolve(socket);
    };

    const onError = (err: Error) => {
      cleanup();
      socket.destroy();
      reject(err);
    };

    const cleanup = () => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };

    socket.once("connect", onConnect);
    socket.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function ipv4ToBuffer(ip: string): Buffer {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid IPv4 address: ${ip}`);
  }
  return Buffer.from(parts);
}

function ipv6ToBuffer(ip: string): Buffer {
  const normalized = ip.replace(/%.+$/, "");
  const halves = normalized.split("::");
  if (halves.length > 2) {
    throw new Error(`Invalid IPv6 address: ${ip}`);
  }

  const expandHalf = (part: string): number[] => {
    if (!part) return [];
    const tokens = part.split(":");
    const groups: number[] = [];
    for (const token of tokens) {
      if (token.includes(".")) {
        const v4 = ipv4ToBuffer(token);
        groups.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = expandHalf(halves[0] ?? "");
  const right = halves.length === 2 ? expandHalf(halves[1] ?? "") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0) {
    throw new Error(`Invalid IPv6 address: ${ip}`);
  }
  const all = [...left, ...new Array<number>(missing).fill(0), ...right];
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    buf.writeUInt16BE(all[i]!, i * 2);
  }
  return buf;
}

const SOCKS5_REPLY_ERRORS: Record<number, string> = {
  0x01: "General SOCKS server failure",
  0x02: "Connection not allowed by ruleset",
  0x03: "Network unreachable",
  0x04: "Host unreachable",
  0x05: "Connection refused by destination",
  0x06: "TTL expired",
  0x07: "Command not supported",
  0x08: "Address type not supported",
};

async function performSocks5Auth(
  socket: net.Socket,
  reader: SocketReader,
  proxy: ParsedProxyEndpoint,
  signal: AbortSignal,
): Promise<void> {
  const hasAuth = proxy.username !== null || proxy.password !== null;
  const greeting = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
  await writeSocket(socket, greeting);

  const methodChoice = await reader.readExact(2, signal);
  if (methodChoice[0] !== 0x05) {
    throw new Error(`Invalid SOCKS5 version byte: 0x${methodChoice[0]?.toString(16)}`);
  }

  const method = methodChoice[1]!;
  if (method === 0xff) {
    throw new Error("SOCKS5 proxy rejected authentication methods.");
  }

  if (method === 0x02) {
    if (!hasAuth) {
      throw new Error("SOCKS5 proxy requires username/password authentication.");
    }
    const userBuf = Buffer.from(proxy.username ?? "", "utf8");
    const passBuf = Buffer.from(proxy.password ?? "", "utf8");
    if (userBuf.length > 255 || passBuf.length > 255) {
      throw new Error("SOCKS5 username/password exceeds 255 bytes.");
    }
    const authReq = Buffer.concat([
      Buffer.from([0x01, userBuf.length]),
      userBuf,
      Buffer.from([passBuf.length]),
      passBuf,
    ]);
    await writeSocket(socket, authReq);

    const authResp = await reader.readExact(2, signal);
    if (authResp[1] !== 0x00) {
      throw new Error("SOCKS5 proxy authentication failed (invalid username or password).");
    }
  } else if (method !== 0x00) {
    throw new Error(`Unsupported SOCKS5 authentication method: 0x${method.toString(16)}`);
  }
}

async function performSocks5Connect(
  socket: net.Socket,
  reader: SocketReader,
  proxy: ParsedProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<void> {
  let atyp: number;
  let addrBuf: Buffer;

  const ipVersion = net.isIP(targetHost);
  if (ipVersion === 4) {
    atyp = 0x01;
    addrBuf = ipv4ToBuffer(targetHost);
  } else if (ipVersion === 6) {
    atyp = 0x04;
    addrBuf = ipv6ToBuffer(targetHost);
  } else if (proxy.protocol === "socks5h") {
    const domainBuf = Buffer.from(targetHost, "utf8");
    if (domainBuf.length > 255) {
      throw new Error("Target hostname exceeds 255 bytes for SOCKS5h.");
    }
    atyp = 0x03;
    addrBuf = Buffer.concat([Buffer.from([domainBuf.length]), domainBuf]);
  } else {
    // socks5: resolve DNS locally with fallback to ATYP 0x03 if local resolution fails
    try {
      const resolved = await dns.lookup(targetHost);
      if (resolved.family === 4) {
        atyp = 0x01;
        addrBuf = ipv4ToBuffer(resolved.address);
      } else {
        atyp = 0x04;
        addrBuf = ipv6ToBuffer(resolved.address);
      }
    } catch {
      const domainBuf = Buffer.from(targetHost, "utf8");
      if (domainBuf.length > 255) {
        throw new Error("Target hostname exceeds 255 bytes for SOCKS5.");
      }
      atyp = 0x03;
      addrBuf = Buffer.concat([Buffer.from([domainBuf.length]), domainBuf]);
    }
  }

  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(targetPort, 0);

  const connectReq = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, atyp]), addrBuf, portBuf]);
  await writeSocket(socket, connectReq);

  const replyHead = await reader.readExact(4, signal);
  if (replyHead[0] !== 0x05) {
    throw new Error(`Invalid SOCKS5 reply version: 0x${replyHead[0]?.toString(16)}`);
  }
  const rep = replyHead[1]!;
  const repAtyp = replyHead[3]!;

  if (repAtyp === 0x01) {
    await reader.readExact(4 + 2, signal);
  } else if (repAtyp === 0x04) {
    await reader.readExact(16 + 2, signal);
  } else if (repAtyp === 0x03) {
    const lenBuf = await reader.readExact(1, signal);
    await reader.readExact(lenBuf[0]! + 2, signal);
  } else {
    throw new Error(`Unknown SOCKS5 reply ATYP: 0x${repAtyp.toString(16)}`);
  }

  if (rep !== 0x00) {
    const reason = SOCKS5_REPLY_ERRORS[rep] ?? `SOCKS5 error code 0x${rep.toString(16)}`;
    throw new Error(`SOCKS5 CONNECT failed: ${reason}`);
  }
}

async function openSocks5Tunnel(
  proxy: ParsedProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<net.Socket> {
  const socket = await connectTcpSocket(proxy.host, proxy.port, signal);
  const reader = new SocketReader(socket);
  try {
    await performSocks5Auth(socket, reader, proxy, signal);
    await performSocks5Connect(socket, reader, proxy, targetHost, targetPort, signal);
    reader.detach();
    return socket;
  } catch (err) {
    reader.detach();
    socket.destroy();
    throw err;
  }
}

function openHttpConnectTunnel(
  proxy: ParsedProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<{ socket: net.Socket; statusCode: number; statusMessage: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError(signal.reason));
      return;
    }

    const authority = `${targetHost.includes(":") ? `[${targetHost}]` : targetHost}:${targetPort}`;
    const headers: http.OutgoingHttpHeaders = {
      Host: authority,
      "Proxy-Connection": "Keep-Alive",
    };
    const proxyAuth = buildBasicProxyAuthHeader(proxy);
    if (proxyAuth) {
      headers["Proxy-Authorization"] = proxyAuth;
    }

    const transport = proxy.protocol === "https" ? https : http;
    const req = transport.request({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: authority,
      headers,
      agent: false,
    });

    let settled = false;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      req.destroy();
      reject(makeAbortError(signal.reason));
    };

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    signal.addEventListener("abort", onAbort, { once: true });

    req.once("connect", (res, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      cleanup();
      const statusCode = res.statusCode ?? 0;
      const statusMessage = res.statusMessage ?? "";
      if (statusCode === 407) {
        socket.destroy();
        reject(new Error("Proxy authentication required (HTTP 407)."));
        return;
      }
      if (statusCode < 200 || statusCode >= 300) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed with HTTP ${statusCode} ${statusMessage}`.trim()));
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      resolve({ socket, statusCode, statusMessage });
    });

    req.once("response", (res) => {
      if (settled) return;
      settled = true;
      cleanup();
      const statusCode = res.statusCode ?? 0;
      res.resume();
      req.destroy();
      if (statusCode === 407) {
        reject(new Error("Proxy authentication required (HTTP 407)."));
      } else {
        reject(
          new Error(
            `Proxy rejected CONNECT with HTTP ${statusCode} ${res.statusMessage ?? ""}`.trim(),
          ),
        );
      }
    });

    req.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    req.end();
  });
}

function upgradeToTls(
  socket: net.Socket,
  servername: string,
  signal: AbortSignal,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      socket.destroy();
      reject(makeAbortError(signal.reason));
      return;
    }

    const tlsSocket = tls.connect({
      socket,
      servername: net.isIP(servername) ? undefined : servername,
    });

    const onAbort = () => {
      cleanup();
      tlsSocket.destroy();
      reject(makeAbortError(signal.reason));
    };

    const onSecureConnect = () => {
      cleanup();
      resolve(tlsSocket);
    };

    const onError = (err: Error) => {
      cleanup();
      tlsSocket.destroy();
      reject(err);
    };

    const cleanup = () => {
      tlsSocket.off("secureConnect", onSecureConnect);
      tlsSocket.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };

    tlsSocket.once("secureConnect", onSecureConnect);
    tlsSocket.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function bodyToBuffer(body: BodyInit | null | undefined): Promise<Buffer | null> {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  const response = new Response(body);
  return Buffer.from(await response.arrayBuffer());
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const h = new Headers(headers);
  h.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function buildWebResponseFromIncoming(
  req: http.ClientRequest,
  res: http.IncomingMessage,
  signal: AbortSignal,
  cleanupAbort: () => void,
): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry);
      }
    } else {
      headers.set(key, value);
    }
  }

  const status = res.statusCode ?? 200;
  const statusText = res.statusMessage ?? "";

  if (status === 204 || status === 205 || status === 304) {
    res.resume();
    cleanupAbort();
    return new Response(null, { status, statusText, headers });
  }

  let finished = false;
  let onAbort: (() => void) | null = null;

  const finalize = () => {
    if (finished) return;
    finished = true;
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
      onAbort = null;
    }
    cleanupAbort();
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onAbort = () => {
        const err = makeAbortError(signal.reason);
        finalize();
        try {
          controller.error(err);
        } catch {
          // Stream may already be closed/errored.
        }
        res.destroy();
        req.destroy();
      };

      if (signal.aborted) {
        onAbort();
        return;
      }

      signal.addEventListener("abort", onAbort, { once: true });

      res.on("data", (chunk: Buffer | string) => {
        if (finished) return;
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        try {
          controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        } catch {
          // Ignore if already closed.
        }
      });

      res.once("end", () => {
        if (finished) return;
        finalize();
        try {
          controller.close();
        } catch {
          // Ignore if already closed.
        }
        req.socket?.destroy();
      });

      res.once("error", (err) => {
        if (finished) return;
        finalize();
        try {
          controller.error(err);
        } catch {
          // Ignore if already closed.
        }
      });

      res.once("close", () => {
        if (finished) return;
        if (!res.complete) {
          finalize();
          try {
            controller.error(new Error("Upstream connection closed before stream completed."));
          } catch {
            // Ignore if already closed.
          }
        } else {
          finalize();
          try {
            controller.close();
          } catch {
            // Ignore if already closed.
          }
        }
      });
    },
    cancel() {
      finalize();
      res.destroy();
      req.destroy();
    },
  });

  return new Response(stream, { status, statusText, headers });
}

function createOneShotHttpAgent(socket: net.Socket): http.Agent {
  const agent = new http.Agent({ keepAlive: false });
  (agent as unknown as { createConnection: () => net.Socket }).createConnection = () => socket;
  return agent;
}

function createOneShotHttpsAgent(socket: tls.TLSSocket): https.Agent {
  const agent = new https.Agent({ keepAlive: false });
  (agent as unknown as { createConnection: () => tls.TLSSocket }).createConnection = () => socket;
  return agent;
}

function sendNodeHttpRequest(
  transport: typeof http | typeof https,
  options: http.RequestOptions,
  body: Buffer | null,
  signal: AbortSignal,
  cleanupAbort: () => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      cleanupAbort();
      reject(makeAbortError(signal.reason));
      return;
    }

    const req = transport.request(options);
    let headersReceived = false;

    const onAbortBeforeResponse = () => {
      if (headersReceived) return;
      cleanupAbort();
      req.destroy();
      reject(makeAbortError(signal.reason));
    };

    signal.addEventListener("abort", onAbortBeforeResponse, { once: true });

    req.once("response", (res) => {
      headersReceived = true;
      signal.removeEventListener("abort", onAbortBeforeResponse);
      resolve(buildWebResponseFromIncoming(req, res, signal, cleanupAbort));
    });

    req.once("error", (err) => {
      if (headersReceived) return;
      signal.removeEventListener("abort", onAbortBeforeResponse);
      cleanupAbort();
      reject(err);
    });

    if (body && body.length > 0) {
      req.end(body);
    } else {
      req.end();
    }
  });
}

export async function fetchWithProxy(
  url: string,
  init: RequestInit = {},
  proxyUrl?: string | null,
  timeoutMs?: number,
): Promise<Response> {
  const { signal, cleanup } = createCombinedAbort(init.signal, timeoutMs);

  if (!proxyUrl || !proxyUrl.trim()) {
    try {
      const response = await fetch(url, { ...init, signal });
      if (!response.body) {
        cleanup();
        return response;
      }
      // Keep abort timer/listener alive until body stream finishes or cancels
      const reader = response.body.getReader();
      const wrappedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              cleanup();
              controller.close();
              return;
            }
            controller.enqueue(value);
          } catch (err) {
            cleanup();
            controller.error(err);
          }
        },
        async cancel(reason) {
          cleanup();
          try {
            await reader.cancel(reason);
          } catch {
            // Ignore cancel errors.
          }
        },
      });
      return new Response(wrappedStream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  let proxy: ParsedProxyEndpoint;
  let target: URL;
  try {
    proxy = parseProxyEndpoint(proxyUrl);
    target = new URL(url);
  } catch (err) {
    cleanup();
    throw err;
  }

  const targetProtocol = target.protocol.toLowerCase();
  if (targetProtocol !== "http:" && targetProtocol !== "https:") {
    cleanup();
    throw new Error(`Unsupported target URL protocol: ${targetProtocol}`);
  }

  const targetIsHttps = targetProtocol === "https:";
  const targetPort = target.port ? Number(target.port) : targetIsHttps ? 443 : 80;
  const method = (init.method ?? "GET").toUpperCase();
  const body = await bodyToBuffer(init.body);
  const headers = normalizeHeaders(init.headers);
  if (body && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
    headers["content-length"] = String(body.length);
  }
  if (!Object.keys(headers).some((k) => k.toLowerCase() === "connection")) {
    headers.connection = "close";
  }

  // Case 1: HTTP/HTTPS proxy for plain HTTP target -> direct proxy request with absolute URI
  if ((proxy.protocol === "http" || proxy.protocol === "https") && !targetIsHttps) {
    const proxyAuth = buildBasicProxyAuthHeader(proxy);
    if (proxyAuth) {
      headers["proxy-authorization"] = proxyAuth;
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "host")) {
      headers.host = target.host;
    }

    const transport = proxy.protocol === "https" ? https : http;
    return sendNodeHttpRequest(
      transport,
      {
        host: proxy.host,
        port: proxy.port,
        method,
        path: target.toString(),
        headers,
        agent: false,
      },
      body,
      signal,
      cleanup,
    );
  }

  // Case 2: HTTP/HTTPS proxy for HTTPS target -> CONNECT tunnel + TLS upgrade
  if (proxy.protocol === "http" || proxy.protocol === "https") {
    let tunnelSocket: net.Socket;
    try {
      const tunnel = await openHttpConnectTunnel(proxy, target.hostname, targetPort, signal);
      tunnelSocket = tunnel.socket;
    } catch (err) {
      cleanup();
      throw err;
    }

    let tlsSocket: tls.TLSSocket;
    try {
      tlsSocket = await upgradeToTls(tunnelSocket, target.hostname, signal);
    } catch (err) {
      cleanup();
      throw err;
    }

    return sendNodeHttpRequest(
      https,
      {
        host: target.hostname,
        port: targetPort,
        method,
        path: `${target.pathname}${target.search}`,
        headers,
        agent: createOneShotHttpsAgent(tlsSocket),
      },
      body,
      signal,
      cleanup,
    );
  }

  // Case 3: SOCKS5 / SOCKS5h proxy for HTTP or HTTPS target
  let socksSocket: net.Socket;
  try {
    socksSocket = await openSocks5Tunnel(proxy, target.hostname, targetPort, signal);
  } catch (err) {
    cleanup();
    throw err;
  }

  if (targetIsHttps) {
    let tlsSocket: tls.TLSSocket;
    try {
      tlsSocket = await upgradeToTls(socksSocket, target.hostname, signal);
    } catch (err) {
      cleanup();
      throw err;
    }

    return sendNodeHttpRequest(
      https,
      {
        host: target.hostname,
        port: targetPort,
        method,
        path: `${target.pathname}${target.search}`,
        headers,
        agent: createOneShotHttpsAgent(tlsSocket),
      },
      body,
      signal,
      cleanup,
    );
  }

  return sendNodeHttpRequest(
    http,
    {
      host: target.hostname,
      port: targetPort,
      method,
      path: `${target.pathname}${target.search}`,
      headers,
      agent: createOneShotHttpAgent(socksSocket),
    },
    body,
    signal,
    cleanup,
  );
}

export async function testProxy(input: TestProxyInput): Promise<TestProxyOutput> {
  const startedAt = Date.now();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;

  let proxy: ParsedProxyEndpoint;
  try {
    proxy = parseProxyEndpoint(input.proxyUrl);
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      protocol: "http",
      details: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const { signal, cleanup } = createCombinedAbort(undefined, timeoutMs);

  try {
    if (proxy.protocol === "socks5" || proxy.protocol === "socks5h") {
      const socket = await connectTcpSocket(proxy.host, proxy.port, signal);
      const reader = new SocketReader(socket);
      try {
        await performSocks5Auth(socket, reader, proxy, signal);

        let details = `${proxy.protocol.toUpperCase()} handshake OK`;
        if (input.probeUrl && input.probeUrl.trim()) {
          const probe = new URL(input.probeUrl.trim());
          const probePort = probe.port
            ? Number(probe.port)
            : probe.protocol === "https:"
              ? 443
              : 80;
          await performSocks5Connect(socket, reader, proxy, probe.hostname, probePort, signal);
          details = `${proxy.protocol.toUpperCase()} CONNECT ${probe.hostname}:${probePort} OK`;
        }

        reader.detach();
        socket.destroy();
        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          protocol: proxy.protocol,
          details,
          error: null,
        };
      } catch (err) {
        reader.detach();
        socket.destroy();
        throw err;
      }
    }

    // HTTP / HTTPS proxy probe
    const probeRaw = input.probeUrl?.trim() || DEFAULT_HTTP_PROBE_URL;
    const probe = new URL(probeRaw);
    const probeIsHttps = probe.protocol === "https:";
    const probePort = probe.port ? Number(probe.port) : probeIsHttps ? 443 : 80;

    if (probeIsHttps) {
      const tunnel = await openHttpConnectTunnel(proxy, probe.hostname, probePort, signal);
      tunnel.socket.destroy();
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        protocol: proxy.protocol,
        details: `HTTP CONNECT ${probe.hostname}:${probePort} (${tunnel.statusCode})`,
        error: null,
      };
    }

    const response = await fetchWithProxy(
      probe.toString(),
      { method: "HEAD", signal },
      input.proxyUrl,
      timeoutMs,
    );
    await response.body?.cancel().catch(() => {});

    if (response.status === 407) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        protocol: proxy.protocol,
        details: null,
        error: "Proxy authentication required (HTTP 407).",
      };
    }

    if (response.status >= 500) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        protocol: proxy.protocol,
        details: null,
        error: `Proxy returned HTTP ${response.status} ${response.statusText}`.trim(),
      };
    }

    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      protocol: proxy.protocol,
      details: `HEAD ${probe.host} (${response.status})`,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      protocol: proxy.protocol,
      details: null,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    cleanup();
  }
}
