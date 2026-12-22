// TypeScript | src/server/gemini-web/runner.ts | Hybrid Gemini Web runner bridge: direct HTTP cookies, CDP Chrome fallback, login, and dimension enforcement

import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  adoptLegacyGeminiWebCookies,
  cookiesCachePath,
  cdpStatePath,
  GEMINI_WEB_PROFILE_DIR_NAME,
  parseExactDimensions,
  resolveGeminiWebPluginDir,
  resolveGeminiWebProfileDir,
  resolveGeminiWebProxy,
  resolveGeminiWebScriptPath,
  type GeminiWebTransport,
} from "./config.ts";

const execFileAsync = promisify(execFile);

export interface GeminiWebImageRequest {
  prompt: string;
  systemPrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  sourceImage?: {
    mimeType: string;
    data: Buffer;
  };
  referenceImages?: Array<{
    mimeType: string;
    data: Buffer;
    name?: string;
  }>;
  timeoutSeconds: number;
  dataDir: string;
  pluginId?: string;
  webProxy?: string;
  webTransport?: GeminiWebTransport;
  headed?: boolean;
  signal?: AbortSignal;
}

export interface GeminiWebImageResult {
  mimeType: string;
  imageData: Buffer;
  responseText: string | null;
  transport: string | null;
}

export interface GeminiWebAvailability {
  available: boolean;
  profileDir: string;
  proxyUrl?: string;
  cookiesCached?: boolean;
  cdpAlive?: boolean;
  chromeExists?: boolean;
  reason?: string;
}

export interface GeminiWebLoginHandle {
  profileDir: string;
  proxyUrl?: string;
  child: ChildProcess;
  done: Promise<void>;
  cancel: () => void;
}

interface RunnerJsonOutput {
  ok?: boolean;
  code?: string;
  error?: string;
  transport?: string;
  mimeType?: string;
  outputPath?: string;
  notes?: string | null;
  chromeExists?: boolean;
  profileExists?: boolean;
  cookiesCached?: boolean;
  cdpAlive?: boolean;
  stopped?: boolean;
  profileDir?: string;
  proxyConfigured?: boolean;
}

export function detectMimeFromBuffer(buf: Buffer, fallbackPath: string): string {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  const ext = path.extname(fallbackPath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

export function extensionForMime(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  return "png";
}

export function parseLastJsonLine(stdout: string): RunnerJsonOutput | null {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith("{")) continue;
    try {
      return JSON.parse(line) as RunnerJsonOutput;
    } catch {
      // continue scanning
    }
  }
  return null;
}

export function buildGeminiWebPrompt(request: {
  prompt: string;
  systemPrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  sourceImage?: unknown;
  referenceImages?: Array<{ name?: string }>;
}): string {
  const dims = parseExactDimensions(request.resolution ?? "auto");
  const parts: string[] = [];
  if (request.systemPrompt?.trim()) {
    parts.push(request.systemPrompt.trim());
  }
  const refList = request.referenceImages ?? [];
  const hasSourceImage = Boolean(request.sourceImage);
  if (hasSourceImage && refList.length > 0) {
    const refNotes = refList
      .map((ref, idx) => {
        const num = idx + 2;
        return `Attached image #${num}${ref.name ? ` (${ref.name})` : ""}: visual reference only.`;
      })
      .join(" ");
    parts.push(
      `Edit the first attached image (the primary source photo). ${refNotes} ${request.prompt.trim()}`,
    );
  } else if (hasSourceImage) {
    parts.push(`Edit the attached image. ${request.prompt.trim()}`);
  } else {
    parts.push(`Generate an image: ${request.prompt.trim()}`);
  }
  const constraints: string[] = [];
  if (request.aspectRatio) {
    constraints.push(`Aspect ratio: ${request.aspectRatio}`);
  }
  if (dims) {
    constraints.push(`Target dimensions: ${dims.width}x${dims.height}px`);
  }
  if (constraints.length > 0) {
    parts.push(`${constraints.join(". ")}.`);
  }
  return parts.join("\n\n");
}

function runPythonRunner(
  scriptPath: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [scriptPath, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (res: {
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(res);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("Image generation aborted"));
      }
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr, timedOut });
    });
  });
}

const profileQueues = new Map<string, Promise<unknown>>();

function enqueueProfileRun<T>(
  profileDir: string,
  signal: AbortSignal | undefined,
  task: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Image generation aborted"));
  }
  const prev = profileQueues.get(profileDir) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    if (signal?.aborted) {
      throw new Error("Image generation aborted");
    }
    return task();
  });
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  profileQueues.set(profileDir, tail);
  void tail.then(() => {
    if (profileQueues.get(profileDir) === tail) {
      profileQueues.delete(profileDir);
    }
  });
  return next;
}

export async function enforceExactDimensions(
  imageData: Buffer,
  mimeType: string,
  resolution: string,
  tmpDir: string,
): Promise<Buffer> {
  const dims = parseExactDimensions(resolution);
  if (!dims || process.platform !== "darwin") return imageData;

  const ext = extensionForMime(mimeType);
  const workPath = path.join(tmpDir, `resize-${Date.now()}.${ext}`);
  try {
    await fs.writeFile(workPath, imageData);
    const { stdout } = await execFileAsync("/usr/bin/sips", [
      "-g",
      "pixelWidth",
      "-g",
      "pixelHeight",
      workPath,
    ]);
    const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
    const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
    const curW = wMatch ? Number(wMatch[1]) : 0;
    const curH = hMatch ? Number(hMatch[1]) : 0;
    if (curW === dims.width && curH === dims.height) {
      return imageData;
    }
    await execFileAsync("/usr/bin/sips", [
      "-z",
      String(dims.height),
      String(dims.width),
      workPath,
    ]);
    const resized = await fs.readFile(workPath);
    return resized.byteLength > 0 ? resized : imageData;
  } catch {
    return imageData;
  }
}

export async function isGeminiWebAvailable(
  dataDir: string,
  webProxySetting?: string,
  pluginId = "custom-providers",
): Promise<GeminiWebAvailability> {
  const profileDir = resolveGeminiWebProfileDir(dataDir, pluginId);
  const proxyUrl = await resolveGeminiWebProxy(dataDir, webProxySetting);
  const scriptPath = resolveGeminiWebScriptPath();

  await adoptLegacyGeminiWebCookies(dataDir, profileDir);

  try {
    await fs.access(scriptPath);
  } catch {
    return {
      available: false,
      profileDir,
      proxyUrl,
      reason: `Gemini Web runner script not found at ${scriptPath}.`,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      "python3",
      [scriptPath, "--profile-dir", profileDir, ...(proxyUrl ? ["--proxy", proxyUrl] : []), "--check"],
      { timeout: 10_000 },
    );
    const parsed = parseLastJsonLine(stdout);
    if (!parsed) {
      return {
        available: false,
        profileDir,
        proxyUrl,
        reason: "Gemini Web check returned invalid output.",
      };
    }
    const cookiesCached = Boolean(parsed.cookiesCached);
    const profileExists = Boolean(parsed.profileExists);
    if (!parsed.chromeExists) {
      return {
        available: false,
        profileDir,
        proxyUrl,
        cookiesCached,
        cdpAlive: Boolean(parsed.cdpAlive),
        chromeExists: false,
        reason: "Google Chrome is not installed at /Applications/Google Chrome.app.",
      };
    }
    if (!profileExists && !cookiesCached) {
      return {
        available: false,
        profileDir,
        proxyUrl,
        cookiesCached: false,
        cdpAlive: Boolean(parsed.cdpAlive),
        chromeExists: true,
        reason:
          "Gemini Web profile is not signed in yet. Run `bb custom-providers gemini-web login`.",
      };
    }
    return {
      available: true,
      profileDir,
      proxyUrl,
      cookiesCached,
      cdpAlive: Boolean(parsed.cdpAlive),
      chromeExists: true,
    };
  } catch (cause) {
    return {
      available: false,
      profileDir,
      proxyUrl,
      reason:
        cause instanceof Error
          ? `Gemini Web environment check failed: ${cause.message}`
          : "Gemini Web environment check failed.",
    };
  }
}

export async function startGeminiWebLogin(
  dataDir: string,
  webProxySetting?: string,
  timeoutSeconds = 600,
  pluginId = "custom-providers",
): Promise<GeminiWebLoginHandle> {
  const profileDir = resolveGeminiWebProfileDir(dataDir, pluginId);
  const proxyUrl = await resolveGeminiWebProxy(dataDir, webProxySetting);
  const scriptPath = resolveGeminiWebScriptPath();
  await fs.mkdir(path.dirname(profileDir), { recursive: true });

  const child = spawn(
    "python3",
    [
      scriptPath,
      "--profile-dir",
      profileDir,
      ...(proxyUrl ? ["--proxy", proxyUrl] : []),
      "--login",
      "--timeout",
      String(Math.max(60, timeoutSeconds)),
    ],
    { stdio: "ignore" },
  );

  const done = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Gemini Web login exited with code ${code ?? "unknown"}`));
    });
  });
  // Callers that only start the login must not see an unhandled rejection.
  done.catch(() => {});

  return {
    profileDir,
    proxyUrl,
    child,
    done,
    cancel: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already gone.
      }
    },
  };
}

export async function launchGeminiWebLogin(
  dataDir: string,
  webProxySetting?: string,
  timeoutSeconds = 600,
  pluginId = "custom-providers",
): Promise<{ profileDir: string; proxyUrl?: string }> {
  const handle = await startGeminiWebLogin(dataDir, webProxySetting, timeoutSeconds, pluginId);
  await handle.done;
  return { profileDir: handle.profileDir, proxyUrl: handle.proxyUrl };
}

export async function stopGeminiWebDaemon(
  dataDir: string,
  pluginId = "custom-providers",
): Promise<boolean> {
  const scriptPath = resolveGeminiWebScriptPath();
  const profileDir = resolveGeminiWebProfileDir(dataDir, pluginId);
  try {
    const { stdout } = await execFileAsync(
      "python3",
      [scriptPath, "--profile-dir", profileDir, "--stop-daemon"],
      { timeout: 10_000 },
    );
    const parsed = parseLastJsonLine(stdout);
    return Boolean(parsed?.stopped);
  } catch {
    return false;
  }
}

/** True when the CDP daemon state file points at a running port. */
export async function isCdpDaemonAlive(
  dataDir: string,
  pluginId = "custom-providers",
): Promise<boolean> {
  const profileDir = resolveGeminiWebProfileDir(dataDir, pluginId);
  try {
    const raw = await fs.readFile(cdpStatePath(profileDir), "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown; port?: unknown };
    if (typeof parsed.pid !== "number" || typeof parsed.port !== "number") return false;
    try {
      process.kill(parsed.pid, 0);
      return true;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

export async function cookiesCacheExists(
  dataDir: string,
  pluginId = "custom-providers",
): Promise<boolean> {
  const profileDir = resolveGeminiWebProfileDir(dataDir, pluginId);
  try {
    await fs.access(cookiesCachePath(profileDir));
    return true;
  } catch {
    return false;
  }
}

export async function generateImageViaGeminiWeb(
  request: GeminiWebImageRequest,
): Promise<GeminiWebImageResult> {
  const pluginId = request.pluginId ?? "custom-providers";
  const scriptPath = resolveGeminiWebScriptPath();
  const profileDir = resolveGeminiWebProfileDir(request.dataDir, pluginId);
  const proxyUrl = await resolveGeminiWebProxy(request.dataDir, request.webProxy);
  const transport: GeminiWebTransport = request.webTransport ?? "auto";

  await adoptLegacyGeminiWebCookies(request.dataDir, profileDir);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-gemini-web-"));
  try {
    const promptPath = path.join(tmpDir, "prompt.txt");
    const outPath = path.join(tmpDir, "output.png");
    await fs.writeFile(
      promptPath,
      buildGeminiWebPrompt(request),
      "utf8",
    );

    const args = [
      "--profile-dir",
      profileDir,
      "--transport",
      transport,
      "--prompt-file",
      promptPath,
      "--output",
      outPath,
      "--timeout",
      String(Math.max(30, request.timeoutSeconds)),
    ];

    if (proxyUrl) {
      args.push("--proxy", proxyUrl);
    }
    if (request.headed) {
      args.push("--headed");
    }

    if (request.sourceImage) {
      const ext = extensionForMime(request.sourceImage.mimeType);
      const sourcePath = path.join(tmpDir, `source.${ext}`);
      await fs.writeFile(sourcePath, request.sourceImage.data);
      args.push("--source-image", sourcePath);
    }

    if (request.referenceImages && request.referenceImages.length > 0) {
      for (let i = 0; i < request.referenceImages.length; i++) {
        const ref = request.referenceImages[i]!;
        const ext = extensionForMime(ref.mimeType);
        const refPath = path.join(tmpDir, `ref-${i + 1}.${ext}`);
        await fs.writeFile(refPath, ref.data);
        args.push("--ref-image", refPath);
      }
    }

    const timeoutMs = (Math.max(30, request.timeoutSeconds) + 15) * 1000;
    const run =
      transport === "cdp"
        ? await enqueueProfileRun(profileDir, request.signal, () =>
            runPythonRunner(scriptPath, args, timeoutMs, request.signal),
          )
        : await runPythonRunner(scriptPath, args, timeoutMs, request.signal);
    if (run.timedOut) {
      throw new Error(`Gemini Web image generation timed out after ${request.timeoutSeconds}s`);
    }

    const parsed = parseLastJsonLine(run.stdout);
    if (!parsed || !parsed.ok || !parsed.outputPath) {
      const fallbackErr = (run.stderr.trim() || run.stdout.trim()).slice(-800);
      const errMsg = parsed?.error ?? (fallbackErr || `exit code ${run.code ?? "unknown"}`);
      throw new Error(errMsg);
    }

    const rawData = await fs.readFile(parsed.outputPath);
    if (rawData.byteLength === 0) {
      throw new Error("Gemini Web returned an empty image file");
    }

    const mimeType = detectMimeFromBuffer(rawData, parsed.outputPath);
    const finalData = await enforceExactDimensions(
      rawData,
      mimeType,
      request.resolution ?? "auto",
      tmpDir,
    );

    return {
      mimeType,
      imageData: finalData,
      responseText: parsed.notes ?? null,
      transport: parsed.transport ?? null,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export { GEMINI_WEB_PROFILE_DIR_NAME, resolveGeminiWebPluginDir };
