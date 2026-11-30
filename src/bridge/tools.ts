// TypeScript | src/bridge/tools.ts | Built-in workspace tools and dynamicTools OpenAI schema assembly

import fs from "node:fs";
import path from "node:path";
import {
  experimental_killPortableProcess,
  experimental_spawnPortableProcess,
  sanitizeInheritedChildProcessEnv,
  type DynamicTool,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { OpenAiToolDefinition } from "../shared/openai-client.ts";

export const BUILTIN_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "search_files",
  "bash",
] as const;

export type BuiltinToolName = (typeof BUILTIN_TOOL_NAMES)[number];

const MUTATING_TOOLS = new Set<BuiltinToolName>(["write_file", "edit_file", "bash"]);
const BUILTIN_SET = new Set<string>(BUILTIN_TOOL_NAMES);

const MAX_READ_BYTES = 100 * 1024;
const MAX_BASH_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_BASH_TIMEOUT_MS = 30_000;
const MAX_BASH_TIMEOUT_MS = 120_000;
const SKIP_SEARCH_DIRS = new Set([".git", "node_modules", "dist", ".next", "build"]);

export function isBuiltinTool(name: string): name is BuiltinToolName {
  return BUILTIN_SET.has(name);
}

const BUILTIN_DEFINITIONS: Record<BuiltinToolName, OpenAiToolDefinition> = {
  read_file: {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative or workspace-contained file path." },
          start_line: { type: "integer", description: "Optional 1-based start line." },
          end_line: { type: "integer", description: "Optional 1-based inclusive end line." },
        },
        required: ["path"],
      },
    },
  },
  write_file: {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a UTF-8 file inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative or workspace-contained file path." },
          content: { type: "string", description: "Full file content to write." },
        },
        required: ["path", "content"],
      },
    },
  },
  edit_file: {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace an exact substring in a file inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative or workspace-contained file path." },
          old_text: { type: "string", description: "Exact existing text to replace." },
          new_text: { type: "string", description: "Replacement text." },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  list_dir: {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files and subdirectories inside a workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path relative to workspace (default '.')." },
          max_entries: { type: "integer", description: "Maximum entries to return (default 200)." },
        },
      },
    },
  },
  search_files: {
    type: "function",
    function: {
      name: "search_files",
      description: "Search for a text substring recursively across workspace files.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Substring to search for." },
          path: { type: "string", description: "Subdirectory to search under (default '.')." },
          max_results: { type: "integer", description: "Maximum matching lines (default 100)." },
        },
        required: ["query"],
      },
    },
  },
  bash: {
    type: "function",
    function: {
      name: "bash",
      description: "Execute a shell command inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command string to run." },
          timeout_ms: { type: "integer", description: "Optional timeout in milliseconds." },
        },
        required: ["command"],
      },
    },
  },
};

export function buildOpenAiTools(options: {
  planMode: boolean;
  disallowedTools: readonly string[];
  dynamicTools: readonly DynamicTool[];
}): OpenAiToolDefinition[] {
  const disallowed = new Set(options.disallowedTools.map((t) => t.toLowerCase()));
  const result: OpenAiToolDefinition[] = [];

  for (const name of BUILTIN_TOOL_NAMES) {
    if (disallowed.has(name.toLowerCase())) continue;
    if (options.planMode && MUTATING_TOOLS.has(name)) continue;
    result.push(BUILTIN_DEFINITIONS[name]);
  }

  for (const tool of options.dynamicTools) {
    if (disallowed.has(tool.name.toLowerCase())) continue;
    const parameters =
      tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema)
        ? (tool.inputSchema as Record<string, unknown>)
        : { type: "object", properties: {} };
    result.push({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters,
      },
    });
  }

  return result;
}

export interface BuiltinToolExecutionContext {
  cwd: string;
  planMode: boolean;
  disallowedTools: readonly string[];
  signal: AbortSignal;
}

export type BuiltinToolExecutionResult =
  | {
      kind: "fileRead";
      path: string;
      output: string;
      isError: boolean;
    }
  | {
      kind: "fileChange";
      path: string;
      changeKind: "add" | "update";
      oldText?: string;
      newText?: string;
      output: string;
      isError: boolean;
    }
  | {
      kind: "search";
      mode: "list" | "content";
      query: string;
      path?: string;
      output: string;
      isError: boolean;
    }
  | {
      kind: "command";
      command: string;
      cwd: string;
      exitCode: number;
      durationMs: number;
      output: string;
      isError: boolean;
    };

function resolveWorkspacePath(cwd: string, targetPath: string): {
  absPath: string;
  relPath: string;
} {
  const root = path.resolve(cwd);
  const candidate = path.resolve(root, targetPath || ".");
  const rel = path.relative(root, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path "${targetPath}" escapes the workspace root.`);
  }
  return { absPath: candidate, relPath: rel || "." };
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asOptionalInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.floor(value);
  }
  return undefined;
}

async function runBashCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ exitCode: number; output: string; durationMs: number; isError: boolean }> {
  const startedAt = Date.now();
  if (signal.aborted) {
    return {
      exitCode: 130,
      output: "Command aborted before execution.",
      durationMs: 0,
      isError: true,
    };
  }

  const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
  const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
  const env = sanitizeInheritedChildProcessEnv({ env: process.env });

  const child = experimental_spawnPortableProcess({
    command: shell,
    args,
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new Promise((resolve) => {
    let chunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let settled = false;

    const appendChunk = (data: Buffer | string) => {
      const buf = typeof data === "string" ? Buffer.from(data) : data;
      if (totalBytes >= MAX_BASH_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_BASH_OUTPUT_BYTES - totalBytes;
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(buf);
        totalBytes += buf.length;
      }
    };

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);

    let killEscalationTimer: NodeJS.Timeout | null = null;
    const terminateChild = () => {
      try {
        experimental_killPortableProcess(child, "SIGTERM");
      } catch {
        // Ignore if already dead.
      }
      killEscalationTimer = setTimeout(() => {
        try {
          experimental_killPortableProcess(child, "SIGKILL");
        } catch {
          // Ignore.
        }
      }, 1500);
      killEscalationTimer.unref();
    };

    const onAbort = () => {
      terminateChild();
    };

    const timeout = setTimeout(() => {
      terminateChild();
    }, timeoutMs);
    timeout.unref();

    signal.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number, extraNote?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      signal.removeEventListener("abort", onAbort);

      let output = Buffer.concat(chunks).toString("utf8");
      if (truncated) {
        output += "\n[output truncated]";
      }
      if (extraNote) {
        output = output ? `${output}\n${extraNote}` : extraNote;
      }
      resolve({
        exitCode,
        output,
        durationMs: Date.now() - startedAt,
        isError: exitCode !== 0,
      });
    };

    child.once("error", (err) => {
      finish(1, `Failed to spawn command: ${err.message}`);
    });

    child.once("close", (code, sig) => {
      if (signal.aborted) {
        finish(130, "Command interrupted.");
      } else if (sig) {
        finish(128, `Command terminated by signal ${sig}.`);
      } else {
        finish(code ?? 0);
      }
    });
  });
}

export async function executeBuiltinTool(
  name: BuiltinToolName,
  args: Record<string, unknown>,
  ctx: BuiltinToolExecutionContext,
): Promise<BuiltinToolExecutionResult> {
  const disallowed = new Set(ctx.disallowedTools.map((t) => t.toLowerCase()));
  if (disallowed.has(name.toLowerCase())) {
    const msg = `Tool "${name}" is disallowed in this session.`;
    if (name === "bash") {
      return {
        kind: "command",
        command: asString(args.command),
        cwd: ctx.cwd,
        exitCode: 1,
        durationMs: 0,
        output: msg,
        isError: true,
      };
    }
    if (name === "write_file" || name === "edit_file") {
      return {
        kind: "fileChange",
        path: asString(args.path, "."),
        changeKind: "update",
        output: msg,
        isError: true,
      };
    }
    if (name === "list_dir" || name === "search_files") {
      return {
        kind: "search",
        mode: name === "list_dir" ? "list" : "content",
        query: asString(args.query),
        path: asString(args.path, "."),
        output: msg,
        isError: true,
      };
    }
    return { kind: "fileRead", path: asString(args.path, "."), output: msg, isError: true };
  }

  if (ctx.planMode && MUTATING_TOOLS.has(name)) {
    const msg = `Tool "${name}" is disabled in plan mode (read-only).`;
    if (name === "bash") {
      return {
        kind: "command",
        command: asString(args.command),
        cwd: ctx.cwd,
        exitCode: 1,
        durationMs: 0,
        output: msg,
        isError: true,
      };
    }
    return {
      kind: "fileChange",
      path: asString(args.path, "."),
      changeKind: "update",
      output: msg,
      isError: true,
    };
  }

  switch (name) {
    case "read_file": {
      const requested = asString(args.path);
      try {
        const { absPath, relPath } = resolveWorkspacePath(ctx.cwd, requested);
        const stat = fs.statSync(absPath);
        if (!stat.isFile()) {
          return {
            kind: "fileRead",
            path: relPath,
            output: `Error: "${relPath}" is not a regular file.`,
            isError: true,
          };
        }
        const rawBuf = fs.readFileSync(absPath);
        const sliced = rawBuf.length > MAX_READ_BYTES ? rawBuf.subarray(0, MAX_READ_BYTES) : rawBuf;
        const lines = sliced.toString("utf8").split("\n");
        const start = Math.max(1, asOptionalInt(args.start_line) ?? 1);
        const end = Math.min(lines.length, asOptionalInt(args.end_line) ?? lines.length);
        const content = lines.slice(start - 1, end).join("\n");
        const suffix = rawBuf.length > MAX_READ_BYTES ? "\n[truncated at 100KB]" : "";
        return {
          kind: "fileRead",
          path: relPath,
          output: `${content}${suffix}`,
          isError: false,
        };
      } catch (err) {
        return {
          kind: "fileRead",
          path: requested || ".",
          output: `Error reading file: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }

    case "write_file": {
      const requested = asString(args.path);
      const content = asString(args.content);
      try {
        const { absPath, relPath } = resolveWorkspacePath(ctx.cwd, requested);
        const existed = fs.existsSync(absPath);
        const oldText = existed ? fs.readFileSync(absPath, "utf8") : undefined;
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        fs.writeFileSync(absPath, content, "utf8");
        return {
          kind: "fileChange",
          path: relPath,
          changeKind: existed ? "update" : "add",
          oldText,
          newText: content,
          output: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${relPath}.`,
          isError: false,
        };
      } catch (err) {
        return {
          kind: "fileChange",
          path: requested || ".",
          changeKind: "update",
          output: `Error writing file: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }

    case "edit_file": {
      const requested = asString(args.path);
      const oldText = asString(args.old_text);
      const newText = asString(args.new_text);
      try {
        const { absPath, relPath } = resolveWorkspacePath(ctx.cwd, requested);
        const current = fs.readFileSync(absPath, "utf8");
        if (!oldText || !current.includes(oldText)) {
          return {
            kind: "fileChange",
            path: relPath,
            changeKind: "update",
            output: `Error: target old_text was not found in ${relPath}.`,
            isError: true,
          };
        }
        const updated = current.replace(oldText, newText);
        fs.writeFileSync(absPath, updated, "utf8");
        return {
          kind: "fileChange",
          path: relPath,
          changeKind: "update",
          oldText: current,
          newText: updated,
          output: `Edited ${relPath}.`,
          isError: false,
        };
      } catch (err) {
        return {
          kind: "fileChange",
          path: requested || ".",
          changeKind: "update",
          output: `Error editing file: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }

    case "list_dir": {
      const requested = asString(args.path, ".");
      const maxEntries = Math.max(1, Math.min(500, asOptionalInt(args.max_entries) ?? 200));
      try {
        const { absPath, relPath } = resolveWorkspacePath(ctx.cwd, requested);
        const entries = fs
          .readdirSync(absPath, { withFileTypes: true })
          .slice(0, maxEntries)
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
        return {
          kind: "search",
          mode: "list",
          query: relPath,
          path: relPath,
          output: entries.join("\n") || "(empty directory)",
          isError: false,
        };
      } catch (err) {
        return {
          kind: "search",
          mode: "list",
          query: requested,
          path: requested,
          output: `Error listing directory: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }

    case "search_files": {
      const query = asString(args.query);
      const requested = asString(args.path, ".");
      const maxResults = Math.max(1, Math.min(200, asOptionalInt(args.max_results) ?? 100));
      if (!query) {
        return {
          kind: "search",
          mode: "content",
          query: "",
          path: requested,
          output: "Error: query must not be empty.",
          isError: true,
        };
      }
      try {
        const { absPath, relPath } = resolveWorkspacePath(ctx.cwd, requested);
        const matches: string[] = [];

        const walk = (dir: string) => {
          if (matches.length >= maxResults) return;
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          for (const entry of entries) {
            if (matches.length >= maxResults) return;
            if (SKIP_SEARCH_DIRS.has(entry.name)) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              walk(full);
            } else if (entry.isFile()) {
              const stat = fs.statSync(full);
              if (stat.size > 512 * 1024) continue;
              const content = fs.readFileSync(full, "utf8");
              if (content.includes("\0")) continue;
              const lines = content.split("\n");
              const fileRel = path.relative(path.resolve(ctx.cwd), full);
              for (let i = 0; i < lines.length; i += 1) {
                if (lines[i]!.includes(query)) {
                  matches.push(`${fileRel}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
                  if (matches.length >= maxResults) return;
                }
              }
            }
          }
        };

        const stat = fs.statSync(absPath);
        if (stat.isDirectory()) {
          walk(absPath);
        } else if (stat.isFile()) {
          const lines = fs.readFileSync(absPath, "utf8").split("\n");
          for (let i = 0; i < lines.length && matches.length < maxResults; i += 1) {
            if (lines[i]!.includes(query)) {
              matches.push(`${relPath}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
            }
          }
        }

        return {
          kind: "search",
          mode: "content",
          query,
          path: relPath,
          output: matches.length > 0 ? matches.join("\n") : "No matches found.",
          isError: false,
        };
      } catch (err) {
        return {
          kind: "search",
          mode: "content",
          query,
          path: requested,
          output: `Error searching files: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }

    case "bash": {
      const command = asString(args.command);
      if (!command.trim()) {
        return {
          kind: "command",
          command: "",
          cwd: ctx.cwd,
          exitCode: 1,
          durationMs: 0,
          output: "Error: command must not be empty.",
          isError: true,
        };
      }
      const timeoutMs = Math.max(
        1_000,
        Math.min(MAX_BASH_TIMEOUT_MS, asOptionalInt(args.timeout_ms) ?? DEFAULT_BASH_TIMEOUT_MS),
      );
      const res = await runBashCommand(command, ctx.cwd, timeoutMs, ctx.signal);
      return {
        kind: "command",
        command,
        cwd: ctx.cwd,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        output: res.output,
        isError: res.isError,
      };
    }
  }
}
