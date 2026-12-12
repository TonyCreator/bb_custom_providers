import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseAntigravityUsage, readRoutedAntigravityUsage } from "../src/server/antigravity-host.ts";

const answer = { status: "SUCCESS", command: { name: "usage", data: { groups: [{
  name: "Gemini Models", buckets: [{ name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.3377, reset_time: "2026-12-15T06:57:42Z" },
    { name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }],
}] } } };

test("parses actual CLI quotas and removes epoch reset placeholders", () => {
  const result = parseAntigravityUsage(JSON.stringify(answer));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.windows?.map(({ usedPercent, resetsAt }) => ({ usedPercent, resetsAt })), [
    { usedPercent: 66.23, resetsAt: "2026-12-15T06:57:42Z" },
    { usedPercent: 0, resetsAt: null },
  ]);
});

test("pins the session account and delegates all routing to the installed launcher", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-agy-route-"));
  const pool = join(root, "antigravity-pool");
  try {
    await mkdir(pool);
    await writeFile(join(pool, "pool.json"), JSON.stringify({ enabled: true, activeAccountId: "active", accounts: [
      { id: "active", email: "active@example.test" }, { id: "session", email: "session@example.test" },
    ] }));
    await writeFile(join(pool, "thread-accounts.json"), JSON.stringify({ thr_test: "session" }));
    await writeFile(join(root, "agy-pool-bin.mjs"), `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(join(root, "observed.json"))}, JSON.stringify({ args: process.argv.slice(2), account: process.env.AGY_POOL_ACCOUNT, thread: process.env.BB_THREAD_ID, proxy: process.env.HTTPS_PROXY }));
console.log(${JSON.stringify(JSON.stringify(answer))});`);
    const env = { ...process.env, AGY_REAL_HOME: root, BB_DATA_DIR: root, AGY_POOL_ACCOUNT: "", HTTPS_PROXY: "http://test-route.invalid:8123" };
    const result = await readRoutedAntigravityUsage("thr_test", new AbortController().signal, undefined, env);
    assert.equal(result?.accountEmail, "session@example.test");
    assert.deepEqual(JSON.parse(await readFile(join(root, "observed.json"), "utf8")), {
      args: ["usage", "--json"], account: "session", thread: "thr_test", proxy: env.HTTPS_PROXY,
    });
    await writeFile(join(root, "agy-pool-bin.mjs"), "console.error('Bad Gateway http://secret:password@proxy.invalid'); process.exit(1);");
    const failure = await readRoutedAntigravityUsage("thr_test", new AbortController().signal, "unused-fallback", env);
    assert.equal(failure?.status, "error");
    assert.doesNotMatch(JSON.stringify(failure), /secret|password|proxy.invalid/);
    assert.match(failure?.message ?? "", /Другой маршрут не использовался/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
