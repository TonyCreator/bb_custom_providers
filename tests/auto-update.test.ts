// TypeScript | tests/auto-update.test.ts | Auto-update controller, status file, and RPC toggle tests

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { AutoUpdateController, type AutoUpdateExec } from "../src/server/auto-update.ts";
import {
  emptyAutoUpdateStatus,
  isManagedPluginRoot,
  readAutoUpdateStatus,
  resolvePluginRoot,
  writeAutoUpdateStatus,
} from "../src/shared/auto-update.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";
import { resolveBridgeDataDir } from "../src/shared/bridge-storage.ts";

interface FakeResponse {
  ok?: boolean;
  stdout?: string;
  stderr?: string;
}

function createFakeExec(handler: (cmd: string, args: string[]) => FakeResponse) {
  const calls: string[] = [];
  const exec: AutoUpdateExec = async (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    const res = handler(cmd, args);
    if (res.ok === false) {
      const err = new Error(res.stderr ?? "command failed") as Error & {
        stdout?: string;
        stderr?: string;
        code?: number;
      };
      err.stdout = res.stdout ?? "";
      err.stderr = res.stderr ?? "command failed";
      err.code = 1;
      throw err;
    }
    return { stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  };
  return { exec, calls };
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cp-auto-update-test-"));
}

const OLD_SHA = "1111111111111111111111111111111111111111";
const NEW_SHA = "2222222222222222222222222222222222222222";

describe("auto-update shared helpers", () => {
  it("resolves the plugin root from bundled and source entry paths", () => {
    assert.equal(resolvePluginRoot("/opt/plugin/dist"), "/opt/plugin");
    assert.equal(resolvePluginRoot("/opt/plugin"), "/opt/plugin");
  });

  it("detects a bb-managed plugin copy under the data dir", () => {
    assert.equal(
      isManagedPluginRoot(
        "/data/plugins/custom-providers/preserved-source",
        "/data",
        "custom-providers",
      ),
      true,
    );
    assert.equal(
      isManagedPluginRoot("/Users/dev/bb_custom_providers", "/data", "custom-providers"),
      false,
    );
  });

  it("round-trips the status file and falls back to an empty status", () => {
    const tmp = makeTempDir();
    try {
      assert.deepEqual(readAutoUpdateStatus(tmp), emptyAutoUpdateStatus());
      const written = writeAutoUpdateStatus(tmp, {
        lastCheckedAt: "2026-12-20T04:00:00.000Z",
        lastResult: "updated",
        lastMessage: "Обновлено: 1111111 → 2222222",
        localSha: OLD_SHA,
        remoteSha: NEW_SHA,
      });
      assert.deepEqual(readAutoUpdateStatus(tmp), written);

      fs.writeFileSync(path.join(tmp, "auto-update.json"), "{broken", "utf8");
      assert.deepEqual(readAutoUpdateStatus(tmp), emptyAutoUpdateStatus());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("AutoUpdateController", () => {
  it("resets a managed copy, rebuilds, and schedules a reload", async () => {
    const tmp = makeTempDir();
    try {
      const root = path.join(tmp, "preserved-source");
      const bridgeDataDir = path.join(tmp, "bridge-data");
      const reloaded: string[] = [];
      const infos: string[] = [];
      const { exec, calls } = createFakeExec((cmd, args) => {
        if (cmd === "git") {
          const gitArgs = args.slice(2);
          if (gitArgs[0] === "fetch") return { ok: true };
          if (gitArgs[0] === "rev-parse") {
            return { ok: true, stdout: gitArgs[1] === "HEAD" ? `${OLD_SHA}\n` : `${NEW_SHA}\n` };
          }
          if (gitArgs[0] === "merge-base") return { ok: true };
          if (gitArgs[0] === "reset") return { ok: true };
          if (gitArgs[0] === "diff") return { ok: true, stdout: "src/bridge/bridge.ts\n" };
          if (gitArgs[0] === "status") return { ok: true, stdout: " M src/bridge/bridge.ts\n" };
        }
        if (cmd === "bb") return { ok: true };
        return { ok: false, stderr: `unexpected command ${cmd}` };
      });

      const controller = new AutoUpdateController({
        root,
        bridgeDataDir,
        pluginId: "custom-providers",
        isManaged: true,
        bbBin: "bb",
        log: { info: (m) => infos.push(m), warn: () => {} },
        exec,
        reload: (id) => reloaded.push(id),
      });

      const status = await controller.checkAndUpdate();
      assert.equal(status.lastResult, "updated");
      assert.equal(status.lastMessage, "Обновлено: 1111111 → 2222222");
      assert.equal(status.localSha, OLD_SHA);
      assert.equal(status.remoteSha, NEW_SHA);
      assert.deepEqual(reloaded, ["custom-providers"]);
      assert.equal(infos.length, 1);
      assert.ok(calls.includes(`git -C ${root} reset --hard origin/main`));
      assert.ok(calls.includes("bb plugin build ."));
      assert.equal(calls.some((call) => call.includes("pull --ff-only")), false);
      assert.equal(calls.some((call) => call.includes("status --porcelain")), false);
      assert.equal(calls.some((call) => call.startsWith("npm ")), false);
      assert.deepEqual(readAutoUpdateStatus(bridgeDataDir), status);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("skips an unmanaged checkout with uncommitted changes", async () => {
    const tmp = makeTempDir();
    try {
      const { exec, calls } = createFakeExec((cmd, args) => {
        if (cmd !== "git") return { ok: false, stderr: "unexpected" };
        const gitArgs = args.slice(2);
        if (gitArgs[0] === "fetch") return { ok: true };
        if (gitArgs[0] === "rev-parse") {
          return { ok: true, stdout: gitArgs[1] === "HEAD" ? `${OLD_SHA}\n` : `${NEW_SHA}\n` };
        }
        if (gitArgs[0] === "merge-base") return { ok: true };
        if (gitArgs[0] === "status") return { ok: true, stdout: " M README.md\n" };
        return { ok: true };
      });
      const reloaded: string[] = [];
      const controller = new AutoUpdateController({
        root: tmp,
        bridgeDataDir: path.join(tmp, "bridge-data"),
        pluginId: "custom-providers",
        isManaged: false,
        log: { info: () => {}, warn: () => {} },
        exec,
        reload: (id) => reloaded.push(id),
      });

      const status = await controller.checkAndUpdate();
      assert.equal(status.lastResult, "skipped");
      assert.match(status.lastMessage ?? "", /незакоммиченные изменения/);
      assert.deepEqual(reloaded, []);
      assert.equal(calls.some((call) => call.includes("pull --ff-only")), false);
      assert.equal(calls.some((call) => call.includes("plugin build")), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("installs dependencies and pulls a clean unmanaged checkout", async () => {
    const tmp = makeTempDir();
    try {
      const { exec, calls } = createFakeExec((cmd, args) => {
        if (cmd === "git") {
          const gitArgs = args.slice(2);
          if (gitArgs[0] === "fetch") return { ok: true };
          if (gitArgs[0] === "rev-parse") {
            return { ok: true, stdout: gitArgs[1] === "HEAD" ? `${OLD_SHA}\n` : `${NEW_SHA}\n` };
          }
          if (gitArgs[0] === "merge-base") return { ok: true };
          if (gitArgs[0] === "status") return { ok: true, stdout: "" };
          if (gitArgs[0] === "pull") return { ok: true };
          if (gitArgs[0] === "diff") return { ok: true, stdout: "package.json\nsrc/a.ts\n" };
        }
        if (cmd === "npm") return { ok: true };
        if (cmd === "bb") return { ok: true };
        return { ok: false, stderr: `unexpected ${cmd}` };
      });
      const reloaded: string[] = [];
      const controller = new AutoUpdateController({
        root: tmp,
        bridgeDataDir: path.join(tmp, "bridge-data"),
        pluginId: "custom-providers",
        isManaged: false,
        bbBin: "bb",
        log: { info: () => {}, warn: () => {} },
        exec,
        reload: (id) => reloaded.push(id),
      });

      const status = await controller.checkAndUpdate();
      assert.equal(status.lastResult, "updated");
      assert.ok(calls.includes("npm install --no-audit --no-fund"));
      assert.ok(calls.includes("bb plugin build ."));
      assert.deepEqual(reloaded, ["custom-providers"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports up-to-date, ahead, diverged, and fetch failures", async () => {
    const tmp = makeTempDir();
    try {
      const makeController = (handler: (cmd: string, args: string[]) => FakeResponse) => {
        const { exec } = createFakeExec(handler);
        const reloaded: string[] = [];
        const controller = new AutoUpdateController({
          root: tmp,
          bridgeDataDir: path.join(tmp, "bridge-data"),
          pluginId: "custom-providers",
          isManaged: true,
          log: { info: () => {}, warn: () => {} },
          exec,
          reload: (id) => reloaded.push(id),
        });
        return { controller, reloaded };
      };

      const upToDate = makeController((cmd, args) => {
        if (cmd !== "git") return { ok: false };
        const gitArgs = args.slice(2);
        if (gitArgs[0] === "fetch") return { ok: true };
        if (gitArgs[0] === "rev-parse") return { ok: true, stdout: `${OLD_SHA}\n` };
        return { ok: true };
      });
      assert.equal((await upToDate.controller.checkAndUpdate()).lastResult, "up-to-date");
      assert.deepEqual(upToDate.reloaded, []);

      const ahead = makeController((cmd, args) => {
        if (cmd !== "git") return { ok: false };
        const gitArgs = args.slice(2);
        if (gitArgs[0] === "fetch") return { ok: true };
        if (gitArgs[0] === "rev-parse") {
          return { ok: true, stdout: gitArgs[1] === "HEAD" ? `${NEW_SHA}\n` : `${OLD_SHA}\n` };
        }
        if (gitArgs[0] === "merge-base") {
          return { ok: gitArgs[2] === OLD_SHA && gitArgs[3] === NEW_SHA };
        }
        return { ok: true };
      });
      const aheadStatus = await ahead.controller.checkAndUpdate();
      assert.equal(aheadStatus.lastResult, "skipped");
      assert.match(aheadStatus.lastMessage ?? "", /впереди origin/);

      const diverged = makeController((cmd, args) => {
        if (cmd !== "git") return { ok: false };
        const gitArgs = args.slice(2);
        if (gitArgs[0] === "fetch") return { ok: true };
        if (gitArgs[0] === "rev-parse") {
          return { ok: true, stdout: gitArgs[1] === "HEAD" ? `${OLD_SHA}\n` : `${NEW_SHA}\n` };
        }
        if (gitArgs[0] === "merge-base") return { ok: false };
        return { ok: true };
      });
      const divergedStatus = await diverged.controller.checkAndUpdate();
      assert.equal(divergedStatus.lastResult, "skipped");
      assert.match(divergedStatus.lastMessage ?? "", /разошлись/);

      const failed = makeController(() => ({ ok: false, stderr: "fatal: network down" }));
      const failedStatus = await failed.controller.checkAndUpdate();
      assert.equal(failedStatus.lastResult, "error");
      assert.match(failedStatus.lastMessage ?? "", /git fetch failed: fatal: network down/);
      assert.deepEqual(failed.reloaded, []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("server auto-update wiring", () => {
  it("registers the daily schedule and toggles the autoUpdate setting over RPC", async () => {
    const tmp = makeTempDir();
    const previousRoot = process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT;
    process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT = tmp;
    const { bb, harness } = createFakePluginHost({
      pluginId: "custom-providers",
      dataDir: tmp,
      experimental_hostEntry: true,
      experimental_declaredIconNames: [...ICON_NAMES],
    });
    try {
      await plugin(bb);
      const schedule = harness.registrations.schedules.find((s) => s.name === "auto-update");
      assert.ok(schedule, "auto-update schedule is registered");
      assert.equal(schedule.cron, "0 4 * * *");
      assert.equal(harness.registrations.settingsDescriptors.autoUpdate?.type, "boolean");
      assert.equal(harness.registrations.settingsDescriptors.autoUpdate?.default, false);

      const initial = (await harness.callRpc("auto_update_status", null)) as {
        enabled: boolean;
        lastResult: string | null;
      };
      assert.equal(initial.enabled, false);

      const enabled = (await harness.callRpc("set_auto_update", { enabled: true })) as {
        enabled: boolean;
      };
      assert.equal(enabled.enabled, true);

      const after = (await harness.callRpc("auto_update_status", null)) as { enabled: boolean };
      assert.equal(after.enabled, true);

      // Enabling starts one check; the temp root is not a git repository, so
      // the controller records a clean error instead of touching the network.
      const bridgeDir = resolveBridgeDataDir(tmp, "custom-providers");
      const deadline = Date.now() + 3000;
      while (readAutoUpdateStatus(bridgeDir).lastCheckedAt === null && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(readAutoUpdateStatus(bridgeDir).lastResult, "error");

      // Disabled schedule run must leave the recorded status untouched.
      const disabled = (await harness.callRpc("set_auto_update", { enabled: false })) as {
        enabled: boolean;
      };
      assert.equal(disabled.enabled, false);
      const sentinel = {
        lastCheckedAt: "2026-01-01T00:00:00.000Z",
        lastResult: "up-to-date" as const,
        lastMessage: "sentinel",
        localSha: null,
        remoteSha: null,
      };
      writeAutoUpdateStatus(bridgeDir, sentinel);
      await harness.runSchedule("auto-update");
      assert.deepEqual(readAutoUpdateStatus(bridgeDir), sentinel);
    } finally {
      if (previousRoot === undefined) {
        delete process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT;
      } else {
        process.env.CUSTOM_PROVIDERS_AUTO_UPDATE_ROOT = previousRoot;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
