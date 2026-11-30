// TypeScript | tests/proxy-transport.test.ts | Integration tests for HTTP, CONNECT, SOCKS5, SOCKS5h proxies, SSE abort, and testProxy

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { describe, it } from "node:test";
import { fetchWithProxy, testProxy } from "../src/shared/proxy-transport.ts";

function listenServer<T extends http.Server | net.Server>(
  server: T,
): Promise<{ server: T; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address."));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: http.Server | net.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

interface MockSocks5Options {
  requireAuth?: { username: string; password: string };
  onConnect?: (info: { atyp: number; host: string; port: number }) => void;
}

function createMockSocks5Server(options: MockSocks5Options = {}): net.Server {
  return net.createServer((client) => {
    let stage: "greeting" | "auth" | "request" | "relay" = "greeting";
    let buf = Buffer.alloc(0);
    let upstream: net.Socket | null = null;

    const handleData = (chunk: Buffer) => {
      if (stage === "relay") {
        upstream?.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);

      while (true) {
        if (stage === "greeting") {
          if (buf.length < 2) return;
          const nmethods = buf[1]!;
          if (buf.length < 2 + nmethods) return;
          const methods = buf.subarray(2, 2 + nmethods);
          buf = buf.subarray(2 + nmethods);

          if (options.requireAuth) {
            if (!methods.includes(0x02)) {
              client.write(Buffer.from([0x05, 0xff]));
              client.end();
              return;
            }
            client.write(Buffer.from([0x05, 0x02]));
            stage = "auth";
          } else {
            client.write(Buffer.from([0x05, 0x00]));
            stage = "request";
          }
          continue;
        }

        if (stage === "auth") {
          if (buf.length < 2) return;
          const ulen = buf[1]!;
          if (buf.length < 2 + ulen + 1) return;
          const plen = buf[2 + ulen]!;
          if (buf.length < 2 + ulen + 1 + plen) return;

          const username = buf.subarray(2, 2 + ulen).toString("utf8");
          const password = buf.subarray(2 + ulen + 1, 2 + ulen + 1 + plen).toString("utf8");
          buf = buf.subarray(2 + ulen + 1 + plen);

          if (
            options.requireAuth &&
            username === options.requireAuth.username &&
            password === options.requireAuth.password
          ) {
            client.write(Buffer.from([0x01, 0x00]));
            stage = "request";
          } else {
            client.write(Buffer.from([0x01, 0x01]));
            client.end();
            return;
          }
          continue;
        }

        if (stage === "request") {
          if (buf.length < 4) return;
          const atyp = buf[3]!;
          let host = "";
          let offset = 4;

          if (atyp === 0x01) {
            if (buf.length < 4 + 4 + 2) return;
            host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
            offset = 8;
          } else if (atyp === 0x03) {
            if (buf.length < 5) return;
            const len = buf[4]!;
            if (buf.length < 5 + len + 2) return;
            host = buf.subarray(5, 5 + len).toString("utf8");
            offset = 5 + len;
          } else {
            client.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            client.end();
            return;
          }

          const port = buf.readUInt16BE(offset);
          const leftover = buf.subarray(offset + 2);
          buf = Buffer.alloc(0);

          options.onConnect?.({ atyp, host, port });

          // Resolve mock domain names to loopback for testing socks5h ATYP 0x03
          const dialHost = host === "mock.socks5h.test" ? "127.0.0.1" : host;
          upstream = net.connect({ host: dialHost, port }, () => {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            stage = "relay";
            if (leftover.length > 0) {
              upstream?.write(leftover);
            }
          });
          upstream.on("data", (d) => client.write(d));
          upstream.on("error", () => client.destroy());
          upstream.on("close", () => client.end());
          client.on("close", () => upstream?.destroy());
          return;
        }
      }
    };

    client.on("data", handleData);
    client.on("error", () => upstream?.destroy());
  });
}

describe("proxy-transport", () => {
  it("routes plain HTTP requests through HTTP proxy with Basic Proxy-Authorization", async () => {
    const seenProxyAuth: string[] = [];
    const seenTargets: string[] = [];

    const upstream = await listenServer(
      http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: req.url }));
      }),
    );

    const proxy = await listenServer(
      http.createServer((req, res) => {
        seenProxyAuth.push(String(req.headers["proxy-authorization"] ?? ""));
        seenTargets.push(String(req.url ?? ""));
        const expected = `Basic ${Buffer.from("user1:pass1").toString("base64")}`;
        if (req.headers["proxy-authorization"] !== expected) {
          res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="test"' });
          res.end("Proxy Auth Required");
          return;
        }
        const targetUrl = new URL(req.url!);
        const fwd = http.request(
          {
            hostname: targetUrl.hostname,
            port: targetUrl.port,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            method: req.method,
            headers: req.headers,
          },
          (upRes) => {
            res.writeHead(upRes.statusCode ?? 200, upRes.headers);
            upRes.pipe(res);
          },
        );
        req.pipe(fwd);
      }),
    );

    try {
      const response = await fetchWithProxy(
        `http://127.0.0.1:${upstream.port}/v1/models`,
        { method: "GET" },
        `http://user1:pass1@127.0.0.1:${proxy.port}`,
        5000,
      );
      assert.equal(response.status, 200);
      const body = (await response.json()) as { ok: boolean; path: string };
      assert.equal(body.ok, true);
      assert.equal(body.path, "/v1/models");
      assert.equal(seenTargets.length, 1);
      assert.ok(seenProxyAuth[0]?.startsWith("Basic "));

      // Test testProxy with valid and invalid credentials
      const okProbe = await testProxy({
        proxyUrl: `http://user1:pass1@127.0.0.1:${proxy.port}`,
        probeUrl: `http://127.0.0.1:${upstream.port}/v1/models`,
        timeoutMs: 3000,
      });
      assert.equal(okProbe.ok, true);

      const badAuthProbe = await testProxy({
        proxyUrl: `http://user1:wrong@127.0.0.1:${proxy.port}`,
        probeUrl: `http://127.0.0.1:${upstream.port}/v1/models`,
        timeoutMs: 3000,
      });
      assert.equal(badAuthProbe.ok, false);
      assert.match(badAuthProbe.error ?? "", /407/);
    } finally {
      await closeServer(proxy.server);
      await closeServer(upstream.server);
    }
  });

  it("handles HTTP CONNECT proxy handshake and detects 407 in testProxy", async () => {
    const connectTargets: string[] = [];
    const proxyServer = http.createServer();
    proxyServer.on("connect", (req, clientSocket) => {
      connectTargets.push(req.url ?? "");
      const expected = `Basic ${Buffer.from("admin:secret").toString("base64")}`;
      if (req.headers["proxy-authorization"] !== expected) {
        clientSocket.write("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
        clientSocket.end();
        return;
      }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      clientSocket.end();
    });

    const proxy = await listenServer(proxyServer);
    try {
      const okRes = await testProxy({
        proxyUrl: `http://admin:secret@127.0.0.1:${proxy.port}`,
        probeUrl: "https://api.example.com:443",
        timeoutMs: 3000,
      });
      assert.equal(okRes.ok, true);
      assert.equal(connectTargets[0], "api.example.com:443");

      const deniedRes = await testProxy({
        proxyUrl: `http://admin:badpass@127.0.0.1:${proxy.port}`,
        probeUrl: "https://api.example.com:443",
        timeoutMs: 3000,
      });
      assert.equal(deniedRes.ok, false);
      assert.match(deniedRes.error ?? "", /407/);
    } finally {
      await closeServer(proxy.server);
    }
  });

  it("supports SOCKS5 (ATYP 0x01 + RFC 1929 auth) and SOCKS5h (ATYP 0x03 remote DNS)", async () => {
    const seenConnects: Array<{ atyp: number; host: string; port: number }> = [];

    const upstream = await listenServer(
      http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ via: "socks", url: req.url }));
      }),
    );

    const socks = await listenServer(
      createMockSocks5Server({
        requireAuth: { username: "socksUser", password: "socksPass" },
        onConnect: (info) => seenConnects.push(info),
      }),
    );

    try {
      // SOCKS5 with IPv4 target -> ATYP 0x01
      const res5 = await fetchWithProxy(
        `http://127.0.0.1:${upstream.port}/v1/models`,
        { method: "GET" },
        `socks5://socksUser:socksPass@127.0.0.1:${socks.port}`,
        5000,
      );
      assert.equal(res5.status, 200);
      const data5 = (await res5.json()) as { via: string };
      assert.equal(data5.via, "socks");
      assert.equal(seenConnects[0]?.atyp, 0x01);

      // SOCKS5h with hostname -> ATYP 0x03 (remote DNS)
      const res5h = await fetchWithProxy(
        `http://mock.socks5h.test:${upstream.port}/v1/models`,
        { method: "GET" },
        `socks5h://socksUser:socksPass@127.0.0.1:${socks.port}`,
        5000,
      );
      assert.equal(res5h.status, 200);
      const data5h = (await res5h.json()) as { via: string };
      assert.equal(data5h.via, "socks");
      assert.equal(seenConnects[1]?.atyp, 0x03);
      assert.equal(seenConnects[1]?.host, "mock.socks5h.test");

      // testProxy for SOCKS5h auth success & failure
      const okTest = await testProxy({
        proxyUrl: `socks5h://socksUser:socksPass@127.0.0.1:${socks.port}`,
        timeoutMs: 3000,
      });
      assert.equal(okTest.ok, true);
      assert.equal(okTest.protocol, "socks5h");

      const failTest = await testProxy({
        proxyUrl: `socks5h://socksUser:wrongPass@127.0.0.1:${socks.port}`,
        timeoutMs: 3000,
      });
      assert.equal(failTest.ok, false);
      assert.match(failTest.error ?? "", /authentication failed/i);
    } finally {
      await closeServer(socks.server);
      await closeServer(upstream.server);
    }
  });

  it("immediately aborts an active proxied SSE stream via AbortSignal without hanging", async () => {
    let upstreamClosed = false;
    const upstream = await listenServer(
      http.createServer((_req, res) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        res.write('data: {"chunk":1}\n\n');
        res.on("close", () => {
          upstreamClosed = true;
        });
      }),
    );

    const proxy = await listenServer(
      http.createServer((req, res) => {
        const target = new URL(req.url!);
        const fwd = http.request(
          {
            hostname: target.hostname,
            port: target.port,
            path: target.pathname,
            method: req.method,
          },
          (upRes) => {
            res.writeHead(upRes.statusCode ?? 200, upRes.headers);
            upRes.pipe(res);
          },
        );
        req.on("close", () => fwd.destroy());
        fwd.end();
      }),
    );

    try {
      const controller = new AbortController();
      const response = await fetchWithProxy(
        `http://127.0.0.1:${upstream.port}/stream`,
        { method: "GET", signal: controller.signal },
        `http://127.0.0.1:${proxy.port}`,
        10_000,
      );

      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const first = await reader.read();
      assert.equal(first.done, false);
      const firstText = new TextDecoder().decode(first.value);
      assert.ok(firstText.includes('"chunk":1'));

      // Abort mid-stream and confirm reader rejects promptly
      controller.abort(new Error("user stopped stream"));
      await assert.rejects(() => reader.read(), /user stopped stream|Abort/i);

      await new Promise((r) => setTimeout(r, 80));
      assert.equal(upstreamClosed, true);
    } finally {
      await closeServer(proxy.server);
      await closeServer(upstream.server);
    }
  });
});
