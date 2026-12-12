import assert from "node:assert/strict";
import { test } from "node:test";
import { createRpcHandlers, type CreateRpcHandlersDeps } from "../src/server/handlers.ts";

test("resolves quota host from the thread, passes CLI override and never bypasses pool errors", async () => {
  const calls: unknown[] = [];
  const poolError = { status: "error" as const, message: "Proxy unavailable" };
  const bb = {
    sdk: {
      threads: { get: async ({ threadId }: { threadId: string }) => {
        assert.equal(threadId, "thr_test");
        return { providerId: "acp-antigravity", environmentId: "env_session" };
      } },
      environments: { get: async ({ environmentId }: { environmentId: string }) => {
        assert.equal(environmentId, "env_session"); return { hostId: "host_session" };
      } },
      system: { usageLimits: async () => assert.fail("must not bypass failed pool") },
    },
    hosts: { experimental_client: () => ({ call: async (...args: unknown[]) => { calls.push(args); return poolError; } }) },
  };
  const handlers = createRpcHandlers({
    bb, store: {}, registry: {}, openAiClient: {},
    antigravityUsageCli: async (hostId: string) => { assert.equal(hostId, "host_session"); return "/bin/agy"; },
  } as unknown as CreateRpcHandlersDeps);
  const result = await handlers.antigravity_usage({ threadId: "thr_test" });
  assert.equal(result, poolError);
  assert.deepEqual(calls, [["routedUsage", { threadId: "thr_test", cliPath: "/bin/agy" }, { hostId: "host_session" }]]);
});
