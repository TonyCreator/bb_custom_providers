// Cross-platform auto-sync script for bb-plugin-custom-providers (Windows & macOS).
// Pulls fast-forward updates from Git, rebuilds, and reloads the plugin in BB.
// Local API keys and settings live in BB's <dataDir>/plugins/<id>/bridge-data/ and are never touched.

import { spawnSync } from "node:child_process";

const REMOTE = process.env.SYNC_REMOTE || "origin";
const BRANCH = process.env.SYNC_BRANCH || "main";
const PLUGIN_ID = process.env.PLUGIN_ID || "custom-providers";
const IS_WIN = process.platform === "win32";

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

function runOrThrow(cmd, args, options = {}) {
  const res = run(cmd, args, options);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${res.status})${detail ? `: ${detail}` : ""}`);
  }
  return (res.stdout || "").trim();
}

function runBb(args) {
  const bbBin = process.env.BB_CLI || "bb";
  // On Windows, bb may be a .cmd shim; shell: true handles both .exe and .cmd safely.
  return runOrThrow(bbBin, args, { shell: IS_WIN });
}

function main() {
  // 1. Fetch latest remote ref
  runOrThrow("git", ["fetch", "--quiet", REMOTE, BRANCH]);

  const localSha = runOrThrow("git", ["rev-parse", "HEAD"]);
  const remoteSha = runOrThrow("git", ["rev-parse", `${REMOTE}/${BRANCH}`]);

  // 2. Already up to date -> exit 0 with no output (silent skipped tick in BB)
  if (localSha === remoteSha) {
    process.exit(0);
  }

  // 3. Check commit relationship
  const localIsAncestor = run("git", ["merge-base", "--is-ancestor", localSha, remoteSha]).status === 0;
  if (!localIsAncestor) {
    const remoteIsAncestor = run("git", ["merge-base", "--is-ancestor", remoteSha, localSha]).status === 0;
    if (remoteIsAncestor) {
      // Local branch has unpushed commits and remote has nothing newer -> silent skip
      process.exit(0);
    }
    console.log(`${PLUGIN_ID}: local branch diverged from ${REMOTE}/${BRANCH}; skipped auto-sync.`);
    process.exit(0);
  }

  // 4. Never overwrite uncommitted local changes
  const status = runOrThrow("git", ["status", "--porcelain"]);
  if (status.length > 0) {
    console.log(`${PLUGIN_ID}: uncommitted local changes detected; skipped auto-sync.`);
    process.exit(0);
  }

  // 5. Fast-forward pull
  runOrThrow("git", ["pull", "--ff-only", "--quiet", REMOTE, BRANCH]);

  // 6. Install dependencies only when package manifest or lockfile changed
  const changedFiles = runOrThrow("git", ["diff", "--name-only", localSha, remoteSha])
    .split(/\r?\n/)
    .filter(Boolean);
  const depsChanged = changedFiles.some(
    (file) => file === "package.json" || file === "package-lock.json",
  );
  if (depsChanged) {
    runOrThrow("npm", ["install", "--no-audit", "--no-fund"], { shell: IS_WIN });
  }

  // 7. Rebuild and reload plugin (preserves local keys and settings in BB dataDir)
  runBb(["plugin", "build", "."]);
  runBb(["plugin", "reload", PLUGIN_ID]);

  console.log(`Updated ${PLUGIN_ID}: ${localSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
