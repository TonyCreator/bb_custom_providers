// TypeScript | src/server/speed-watcher.ts | Publishes a realtime signal when the bridge writes new throughput samples

import fs from "node:fs";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { speedStatsPath } from "../shared/speed-stats.ts";

export interface SpeedStatsWatcher {
  dispose(): void;
}

/** Poll the stats file; the bridge appends from the host process, so watch by size and mtime. */
export function startSpeedStatsWatcher(
  bb: BbPluginApi,
  bridgeDataDir: string,
  intervalMs = 1500,
): SpeedStatsWatcher {
  const file = speedStatsPath(bridgeDataDir);
  let lastSignature = "";
  let disposed = false;

  const tick = () => {
    if (disposed) return;
    let signature: string;
    try {
      const stat = fs.statSync(file);
      signature = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return;
    }
    if (signature === lastSignature) return;
    lastSignature = signature;
    try {
      bb.realtime.publish("speed-updated", { at: Date.now() });
    } catch {
      // Realtime is best effort.
    }
    try {
      bb.rpc.experimental_invalidate(["speed"]);
    } catch {
      // Ignore if invalidation is unavailable.
    }
  };

  const timer = setInterval(tick, intervalMs);
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    dispose() {
      disposed = true;
      clearInterval(timer);
    },
  };
}
