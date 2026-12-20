import assert from "node:assert/strict";
import { test } from "node:test";
import { createRpcHandlers, type CreateRpcHandlersDeps } from "../src/server/handlers.ts";

test("resolves quota host from the thread, passes CLI override and returns direct CLI errors", async () => {
  const calls: unknown[] = [];
  const cliError = { status: "error" as const, message: "agy unavailable" };
  const bb = {
    sdk: {
      threads: { get: async ({ threadId }: { threadId: string }) => {
        assert.equal(threadId, "thr_test");
        return { providerId: "acp-antigravity", environmentId: "env_session" };
      } },
      environments: { get: async ({ environmentId }: { environmentId: string }) => {
        assert.equal(environmentId, "env_session"); return { hostId: "host_session" };
      } },
      system: { usageLimits: async () => assert.fail("must not retry through BB") },
    },
    hosts: { experimental_client: () => ({ call: async (...args: unknown[]) => { calls.push(args); return cliError; } }) },
  };
  const handlers = createRpcHandlers({
    bb, store: {}, registry: {}, openAiClient: {},
    antigravityUsageCli: async (hostId: string) => { assert.equal(hostId, "host_session"); return "/bin/agy"; },
  } as unknown as CreateRpcHandlersDeps);
  const result = await handlers.antigravity_usage({ threadId: "thr_test" });
  assert.equal(result, cliError);
  assert.deepEqual(calls, [["routedUsage", { threadId: "thr_test", cliPath: "/bin/agy" }, { hostId: "host_session" }]]);
});

test("login RPC returns the link, forwards the code only to the CLI and invalidates status on success", async () => {
  const login = { sessionId: "session", authUrl: "https://accounts.google.com/login" };
  const changes: unknown[] = [];
  const handlers = createRpcHandlers({
    bb: { realtime: { publish: (_topic: string, event: unknown) => changes.push(event) } },
    antigravityConnect: {
      loginStart: async () => login,
      loginComplete: async (sessionId: string, code: string) => {
        assert.equal(sessionId, login.sessionId);
        assert.equal(code, "test-code");
        return { ok: true, message: "ok" };
      },
      loginCancel: async (sessionId: string) => ({ ok: sessionId === login.sessionId }),
    },
  } as unknown as CreateRpcHandlersDeps);
  assert.deepEqual(await handlers.antigravity_login_start(null), login);
  assert.equal((await handlers.antigravity_login_complete({ sessionId: login.sessionId, code: "test-code" })).ok, true);
  assert.equal(changes.length, 1);
  assert.doesNotMatch(JSON.stringify(changes), /test-code|accounts.google.com/);
  assert.deepEqual(await handlers.antigravity_login_cancel({ sessionId: login.sessionId }), { ok: true });
});
