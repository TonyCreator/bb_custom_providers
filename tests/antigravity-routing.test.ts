import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("runs agy usage --json directly with the inherited home and no proxy variables",
  { skip: process.platform === "win32" }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "bb-agy-usage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cli = join(root, "agy");
    const observed = join(root, "observed.json");
    await writeFile(cli, `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({
  args: process.argv.slice(2), home: process.env.HOME,
  keys: Object.keys(process.env).filter(key => /^(ag_ls|http|https|all)_proxy$/i.test(key)),
}));
console.log(${JSON.stringify(JSON.stringify(answer))});`, { mode: 0o755 });
    const env = {
      HOME: root, PATH: root, HTTP_PROXY: "x", HTTPS_PROXY: "x", AG_LS_PROXY: "x", ALL_PROXY: "x",
      http_proxy: "x", https_proxy: "x", ag_ls_proxy: "x", all_proxy: "x",
    };
    const signal = new AbortController().signal;
    for (const command of [cli, undefined]) {
      const result = await readRoutedAntigravityUsage("thr_test", signal, command, env);
      assert.deepEqual(result, parseAntigravityUsage(JSON.stringify(answer)));
      assert.deepEqual(JSON.parse(await readFile(observed, "utf8")), {
        args: ["usage", "--json"], home: root, keys: [],
      });
    }
    await writeFile(cli, "#!/bin/sh\necho sensitive >&2\nexit 1\n");
    const failure = await readRoutedAntigravityUsage("thr_test", signal, cli, env);
    assert.equal(failure?.status, "error");
    assert.doesNotMatch(JSON.stringify(failure), /sensitive/);
    await assert.rejects(readRoutedAntigravityUsage("thr_test", signal, "other", env), /Invalid CLI path/);
  });
