// TypeScript | tests/gemini-web.test.ts | Gemini Web runner bridge, RPC status, agent tool, and CLI

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import {
  GEMINI_WEB_SCRIPT_ENV,
  adoptLegacyGeminiWebCookies,
  cookiesCachePath,
  normalizeResolutionInput,
  parseExactDimensions,
  resolveGeminiWebOutputDir,
  resolveGeminiWebProfileDir,
  resolveGeminiWebProxy,
} from "../src/server/gemini-web/config.ts";
import { buildGeminiWebPrompt } from "../src/server/gemini-web/runner.ts";
import type { GeminiWebStatusView } from "../src/server/rpc-contract.ts";
import { ICON_NAMES } from "../src/shared/palette.ts";

const FAKE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const FAKE_RUNNER = `import base64
import json
import os
import sys

args = sys.argv[1:]


def get(name):
    return args[args.index(name) + 1] if name in args else None


if "--check" in args:
    print(json.dumps({
        "ok": True,
        "chromeExists": True,
        "profileExists": True,
        "cookiesCached": True,
        "cdpAlive": False,
        "profileDir": get("--profile-dir"),
        "proxyConfigured": bool(get("--proxy")),
    }))
    sys.exit(0)

if "--stop-daemon" in args:
    print(json.dumps({"ok": True, "stopped": True}))
    sys.exit(0)

if "--login" in args:
    print(json.dumps({"ok": True, "profileDir": get("--profile-dir")}))
    sys.exit(0)

output = get("--output")
prompt_file = get("--prompt-file")
prompt = open(prompt_file, encoding="utf-8").read() if prompt_file else ""
prompt_log = os.environ.get("FAKE_GEMINI_PROMPT_LOG")
if prompt_log:
    with open(prompt_log, "a", encoding="utf-8") as handle:
        handle.write(prompt + chr(10) + "---" + chr(10))
png = base64.b64decode("${FAKE_PNG_BASE64}")
open(output, "wb").write(png)
print(json.dumps({
    "ok": True,
    "mimeType": "image/png",
    "outputPath": output,
    "notes": "fake-runner",
    "transport": "http",
}))
`;

function makeTempDir(prefix = "cp-gemini-web-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFakeRunner(dir: string): string {
  const scriptPath = path.join(dir, "fake_gemini_web_runner.py");
  fs.writeFileSync(scriptPath, FAKE_RUNNER, "utf8");
  return scriptPath;
}

function withRunnerEnv<T>(scriptPath: string, run: () => Promise<T>): Promise<T> {
  const prev = process.env[GEMINI_WEB_SCRIPT_ENV];
  process.env[GEMINI_WEB_SCRIPT_ENV] = scriptPath;
  return run().finally(() => {
    if (prev === undefined) delete process.env[GEMINI_WEB_SCRIPT_ENV];
    else process.env[GEMINI_WEB_SCRIPT_ENV] = prev;
  });
}

describe("gemini-web config helpers", () => {
  it("normalizes and parses exact dimensions", () => {
    assert.equal(normalizeResolutionInput(" 1920 × 1080 "), "1920x1080");
    assert.equal(normalizeResolutionInput("auto"), "auto");
    assert.deepEqual(parseExactDimensions("1920x1080"), { width: 1920, height: 1080 });
    assert.equal(parseExactDimensions("abc"), null);
    assert.equal(parseExactDimensions("10x10"), null);
  });

  it("resolves proxy settings: none, explicit URL, and auto egress.json", async () => {
    const dataDir = makeTempDir();
    assert.equal(await resolveGeminiWebProxy(dataDir, "none"), undefined);
    assert.equal(await resolveGeminiWebProxy(dataDir, ""), undefined);
    assert.equal(
      await resolveGeminiWebProxy(dataDir, "http://127.0.0.1:31280"),
      "http://127.0.0.1:31280",
    );
    assert.equal(await resolveGeminiWebProxy(dataDir, "auto"), undefined);

    const poolDir = path.join(dataDir, "antigravity-pool");
    fs.mkdirSync(poolDir, { recursive: true });
    fs.writeFileSync(
      path.join(poolDir, "egress.json"),
      JSON.stringify({ proxyUrl: "http://185.130.224.27:31280" }),
    );
    assert.equal(
      await resolveGeminiWebProxy(dataDir, "auto"),
      "http://185.130.224.27:31280",
    );
  });

  it("adopts the legacy gemini-images cookie cache once", async () => {
    const dataDir = makeTempDir();
    const legacyDir = path.join(dataDir, "plugins", "gemini-images");
    fs.mkdirSync(legacyDir, { recursive: true });
    const cookies = [{ name: "__Secure-1PSID", value: "x", domain: ".google.com" }];
    fs.writeFileSync(
      path.join(legacyDir, "gemini-web-profile-cookies.json"),
      JSON.stringify(cookies),
    );
    const profileDir = resolveGeminiWebProfileDir(dataDir);

    assert.equal(await adoptLegacyGeminiWebCookies(dataDir, profileDir), true);
    assert.equal(
      fs.readFileSync(cookiesCachePath(profileDir), "utf8"),
      JSON.stringify(cookies),
    );
    assert.equal(await adoptLegacyGeminiWebCookies(dataDir, profileDir), false);
  });
});

describe("gemini-web prompt builder", () => {
  it("builds generate prompts with aspect ratio and exact dimensions", () => {
    const prompt = buildGeminiWebPrompt({
      prompt: "a red cube",
      aspectRatio: "16:9",
      resolution: "1920x1080",
    });
    assert.match(prompt, /Generate an image: a red cube/);
    assert.match(prompt, /Aspect ratio: 16:9/);
    assert.match(prompt, /Target dimensions: 1920x1080px/);
  });

  it("builds edit prompts with source and reference images", () => {
    const prompt = buildGeminiWebPrompt({
      prompt: "make it blue",
      sourceImage: {},
      referenceImages: [{ name: "logo.png" }],
      systemPrompt: "Be precise.",
    });
    assert.match(prompt, /^Be precise\./);
    assert.match(prompt, /Edit the first attached image/);
    assert.match(prompt, /Attached image #2 \(logo\.png\)/);
    assert.match(prompt, /make it blue/);
  });
});

describe("gemini-web plugin integration", () => {
  it("reports status, registers the tool, generates via the runner, serves the file, and runs the CLI", async () => {
    const dataDir = makeTempDir();
    const runnerDir = makeTempDir("cp-gemini-web-runner-");
    const scriptPath = writeFakeRunner(runnerDir);
    const promptLog = path.join(runnerDir, "prompts.log");
    process.env.FAKE_GEMINI_PROMPT_LOG = promptLog;

    await withRunnerEnv(scriptPath, async () => {
      const { bb, harness } = createFakePluginHost({
        pluginId: "custom-providers",
        dataDir,
        experimental_hostEntry: true,
        experimental_declaredIconNames: [...ICON_NAMES],
        settings: { geminiWebTransport: "http" },
      });

      await plugin(bb);

      // 1. Status RPC reports the fake runner as ready.
      const status = (await harness.callRpc("gemini_web_status", null)) as GeminiWebStatusView;
      assert.equal(status.available, true);
      assert.equal(status.cookiesCached, true);
      assert.equal(status.transport, "http");
      assert.equal(status.profileDir, resolveGeminiWebProfileDir(dataDir));
      assert.equal(status.reason, null);

      // 2. Tool registration.
      const tool = harness.registrations.agentTools.find(
        (entry) => entry.name === "gemini_web_image_generate",
      );
      assert.ok(tool, "gemini_web_image_generate must be registered");

      // 3. Generate an image.
      const result = await tool.execute(
        { prompt: "a red cube", aspectRatio: "16:9" },
        { threadId: "thr_test", projectId: "prj_test", signal: new AbortController().signal },
      );
      assert.ok(typeof result === "object" && !("isError" in result && result.isError));
      const content = (result as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }).content;
      const textPart = content.find((part) => part.type === "text");
      const imagePart = content.find((part) => part.type === "image");
      assert.ok(textPart?.text);
      assert.ok(imagePart);
      assert.equal(imagePart?.mimeType, "image/png");
      assert.equal(imagePart?.data, FAKE_PNG_BASE64);

      const summary = JSON.parse(textPart!.text!) as {
        mode: string;
        mimeType: string;
        imageUrl: string;
        savedPath: string;
        transport: string;
      };
      assert.equal(summary.mode, "generate");
      assert.equal(summary.mimeType, "image/png");
      assert.equal(summary.transport, "http");
      assert.ok(fs.existsSync(summary.savedPath));
      assert.ok(summary.savedPath.startsWith(resolveGeminiWebOutputDir(dataDir)));
      assert.equal(
        fs.readFileSync(summary.savedPath).toString("base64"),
        FAKE_PNG_BASE64,
      );

      const loggedPrompt = fs.readFileSync(promptLog, "utf8");
      assert.match(loggedPrompt, /Generate an image: a red cube/);
      assert.match(loggedPrompt, /Aspect ratio: 16:9/);

      // 4. HTTP route serves the saved image.
      const fileName = path.basename(summary.savedPath);
      const response = await harness.fetchHttp(
        "GET",
        `/gemini-web-image?file=${encodeURIComponent(fileName)}`,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString("base64"), FAKE_PNG_BASE64);

      // 5. CLI status and generate.
      const cliStatus = await harness.runCli(["gemini-web", "status", "--json"]);
      assert.equal(cliStatus.exitCode, 0);
      const cliPayload = JSON.parse(cliStatus.stdout) as GeminiWebStatusView;
      assert.equal(cliPayload.available, true);

      const cliGenerate = await harness.runCli([
        "gemini-web",
        "generate",
        "cli prompt",
        "--aspect",
        "1:1",
        "--json",
      ]);
      assert.equal(cliGenerate.exitCode, 0);
      const generated = JSON.parse(cliGenerate.stdout) as { savedPath: string };
      assert.ok(fs.existsSync(generated.savedPath));
    });
    delete process.env.FAKE_GEMINI_PROMPT_LOG;
  });

  it("edits a workspace image and saves the result to outputPath", async () => {
    const dataDir = makeTempDir();
    const workspaceDir = makeTempDir("cp-gemini-web-workspace-");
    const runnerDir = makeTempDir("cp-gemini-web-runner-");
    const scriptPath = writeFakeRunner(runnerDir);

    const sourcePath = path.join(workspaceDir, "source.png");
    fs.writeFileSync(sourcePath, Buffer.from(FAKE_PNG_BASE64, "base64"));

    await withRunnerEnv(scriptPath, async () => {
      const { bb, harness } = createFakePluginHost({
        pluginId: "custom-providers",
        dataDir,
        experimental_hostEntry: true,
        experimental_declaredIconNames: [...ICON_NAMES],
        sdk: {
          threads: {
            get: async () => ({ environmentId: "env_1" }),
          },
          environments: {
            get: async () => ({ path: workspaceDir }),
          },
        },
      });

      await plugin(bb);

      const tool = harness.registrations.agentTools.find(
        (entry) => entry.name === "gemini_web_image_generate",
      );
      assert.ok(tool);

      const result = await tool.execute(
        {
          prompt: "make it blue",
          sourceImagePath: "source.png",
          outputPath: "out/edited.png",
        },
        { threadId: "thr_test", projectId: "prj_test", signal: new AbortController().signal },
      );
      const content = (result as { content: Array<{ type: string; text?: string }> }).content;
      const summary = JSON.parse(content.find((part) => part.type === "text")!.text!) as {
        mode: string;
        workspacePath: string;
      };
      assert.equal(summary.mode, "edit");
      assert.equal(summary.workspacePath, path.join(workspaceDir, "out", "edited.png"));
      assert.ok(fs.existsSync(summary.workspacePath));
      assert.equal(
        fs.readFileSync(summary.workspacePath).toString("base64"),
        FAKE_PNG_BASE64,
      );
    });
  });

  it("starts and cancels the login flow and stops the CDP daemon", async () => {
    const dataDir = makeTempDir();
    const runnerDir = makeTempDir("cp-gemini-web-runner-");
    const scriptPath = writeFakeRunner(runnerDir);

    await withRunnerEnv(scriptPath, async () => {
      const { bb, harness } = createFakePluginHost({
        pluginId: "custom-providers",
        dataDir,
        experimental_hostEntry: true,
        experimental_declaredIconNames: [...ICON_NAMES],
      });

      await plugin(bb);

      const started = (await harness.callRpc("gemini_web_login_start", null)) as {
        started: boolean;
        profileDir: string;
      };
      assert.equal(started.started, true);
      assert.equal(started.profileDir, resolveGeminiWebProfileDir(dataDir));

      const cancelled = (await harness.callRpc("gemini_web_login_cancel", null)) as {
        ok: boolean;
      };
      assert.equal(typeof cancelled.ok, "boolean");

      const stopped = (await harness.callRpc("gemini_web_stop_daemon", null)) as {
        stopped: boolean;
      };
      assert.equal(stopped.stopped, true);

      const cliStop = await harness.runCli(["gemini-web", "stop"]);
      assert.equal(cliStop.exitCode, 0);
      assert.match(cliStop.stdout, /CDP/);
    });
  });

  it("rejects edit mode without a source image and paths outside the workspace", async () => {
    const dataDir = makeTempDir();
    const workspaceDir = makeTempDir("cp-gemini-web-workspace-");
    const runnerDir = makeTempDir("cp-gemini-web-runner-");
    const scriptPath = writeFakeRunner(runnerDir);

    await withRunnerEnv(scriptPath, async () => {
      const { bb, harness } = createFakePluginHost({
        pluginId: "custom-providers",
        dataDir,
        experimental_hostEntry: true,
        experimental_declaredIconNames: [...ICON_NAMES],
        sdk: {
          threads: { get: async () => ({ environmentId: "env_1" }) },
          environments: { get: async () => ({ path: workspaceDir }) },
        },
      });

      await plugin(bb);

      const tool = harness.registrations.agentTools.find(
        (entry) => entry.name === "gemini_web_image_generate",
      );
      assert.ok(tool);
      const ctx = {
        threadId: "thr_test",
        projectId: "prj_test",
        signal: new AbortController().signal,
      };

      await assert.rejects(async () => {
        await tool.execute({ prompt: "edit", mode: "edit" }, ctx);
      }, /edit/i);

      await assert.rejects(async () => {
        await tool.execute({ prompt: "x", sourceImagePath: "../escape.png" }, ctx);
      }, /пределы рабочей директории/i);
    });
  });
});
