// TypeScript | tests/app-rpc-json.test.ts | Regression tests ensuring frontend RPC payloads pass BB JSON value validation

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripUndefinedJson } from "../src/app/rpc-utils.ts";

function assertBbJsonValue(root: unknown): void {
  const seen = new Set<object>();

  function visit(value: unknown, pathLabel: string): void {
    if (value === null || typeof value === "string" || typeof value === "boolean") {
      return;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new Error(`rpc input at ${pathLabel} contains a non-finite number`);
      }
      return;
    }
    if (typeof value !== "object") {
      throw new Error(`rpc input at ${pathLabel} is not a JSON value`);
    }
    if (seen.has(value)) {
      throw new Error(`rpc input at ${pathLabel} is cyclic`);
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        value.forEach((item, idx) => visit(item, `${pathLabel}[${idx}]`));
        return;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new Error(`rpc input at ${pathLabel} must be a plain JSON object`);
      }
      for (const [key, entry] of Object.entries(value)) {
        visit(entry, `${pathLabel}.${key}`);
      }
    } finally {
      seen.delete(value);
    }
  }

  visit(root, "$");
}

describe("stripUndefinedJson", () => {
  it("reproduces BB failure on undefined properties and succeeds after sanitization", () => {
    const rawCreateProvider = {
      id: undefined,
      displayName: "OpenAI Proxy",
      baseUrl: "https://api.openai.com/v1",
      apiMode: "responses",
      apiKey: undefined,
      proxyId: null,
      defaultModel: null,
      contextWindow: null,
      discoverModels: true,
      requestTimeoutSec: 120,
      enabled: true,
    };

    assert.throws(
      () => assertBbJsonValue(rawCreateProvider),
      /rpc input at \$\.id is not a JSON value/,
    );

    const sanitized = stripUndefinedJson(rawCreateProvider);
    assert.doesNotThrow(() => assertBbJsonValue(sanitized));
    assert.equal("id" in sanitized, false);
    assert.equal("apiKey" in sanitized, false);
    assert.equal(sanitized.proxyId, null);
    assert.equal(sanitized.defaultModel, null);
    assert.equal(sanitized.enabled, true);
  });

  it("sanitizes test_provider, create_proxy, update_proxy, and test_proxy payloads recursively", () => {
    const payloads = [
      {
        id: undefined,
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: undefined,
        clearApiKey: false,
        proxyId: null,
        requestTimeoutSec: 120,
        persistResult: false,
      },
      {
        name: "Local SOCKS",
        url: "socks5h://127.0.0.1:1080",
        username: undefined,
        password: undefined,
        enabled: true,
      },
      {
        id: "local-socks",
        name: "Local SOCKS",
        url: "socks5h://127.0.0.1:1080",
        username: "",
        password: undefined,
        clearAuth: false,
        enabled: false,
      },
      {
        id: undefined,
        url: "http://127.0.0.1:8080",
        username: undefined,
        password: undefined,
        clearAuth: false,
        probeUrl: undefined,
      },
      {
        nested: { a: 0, b: undefined, c: [1, undefined, "ok"] },
      },
    ];

    for (const payload of payloads) {
      const cleaned = stripUndefinedJson(payload);
      assert.doesNotThrow(() => assertBbJsonValue(cleaned));
    }
  });
});
