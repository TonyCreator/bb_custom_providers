// TypeScript | src/server/gemini-web/tool.ts | Agent tool executor: workspace file IO, output saving, and inline image result

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { BbPluginApi, PluginAgentToolContentPart, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import {
  extensionForMime,
  detectMimeFromBuffer,
  type GeminiWebImageResult,
} from "./runner.ts";
import { resolveGeminiWebOutputDir, type GeminiWebAspectRatio, type GeminiWebTransport } from "./config.ts";
import type { GeminiWebService } from "./service.ts";

const MAX_INPUT_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_REFERENCE_IMAGES = 4;

export interface GeminiWebToolArgs {
  prompt: string;
  mode?: "generate" | "edit";
  sourceImagePath?: string;
  sourceImageBase64?: string;
  sourceImageMimeType?: "image/png" | "image/jpeg" | "image/webp";
  referenceImagePaths?: string[];
  referenceImages?: Array<{
    mimeType: "image/png" | "image/jpeg" | "image/webp";
    dataBase64: string;
    name?: string;
  }>;
  aspectRatio?: GeminiWebAspectRatio;
  resolution?: string;
  transport?: GeminiWebTransport;
  timeoutSeconds?: number;
  outputPath?: string;
  systemPrompt?: string;
}

export interface GeminiWebToolDeps {
  bb: BbPluginApi;
  service: GeminiWebService;
  dataDir: string;
  pluginId: string;
}

function isImageMime(mime: string): mime is "image/png" | "image/jpeg" | "image/webp" {
  return mime === "image/png" || mime === "image/jpeg" || mime === "image/webp";
}

/** Resolve a path inside the workspace root; absolute paths must stay inside it too. */
export function resolveWorkspaceFilePath(
  target: string,
  workspaceDir: string | null,
): { absPath: string; inWorkspace: boolean } {
  if (workspaceDir === null) {
    const absPath = path.resolve(target);
    return { absPath, inWorkspace: false };
  }
  const root = path.resolve(workspaceDir);
  const absPath = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
  const rel = path.relative(root, absPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Путь "${target}" выходит за пределы рабочей директории.`);
  }
  return { absPath, inWorkspace: true };
}

async function readImageFile(
  target: string,
  workspaceDir: string | null,
): Promise<{ mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Buffer; name: string }> {
  const { absPath } = resolveWorkspaceFilePath(target, workspaceDir);
  let stat;
  try {
    stat = await fs.stat(absPath);
  } catch {
    throw new Error(`Файл изображения не найден: ${target}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Путь не является файлом: ${target}`);
  }
  if (stat.size > MAX_INPUT_IMAGE_BYTES) {
    throw new Error(`Файл изображения больше 24 МБ: ${target}`);
  }
  const data = await fs.readFile(absPath);
  if (data.byteLength === 0) {
    throw new Error(`Файл изображения пуст: ${target}`);
  }
  const detected = detectMimeFromBuffer(data, absPath);
  if (!isImageMime(detected)) {
    throw new Error(`Файл не является PNG, JPEG или WebP: ${target}`);
  }
  return { mimeType: detected, data, name: path.basename(absPath) };
}

function decodeBase64Image(
  dataBase64: string,
  declaredMime: string | undefined,
  label: string,
): { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Buffer } {
  const raw = Buffer.from(dataBase64, "base64");
  if (raw.byteLength === 0) {
    throw new Error(`${label}: пустые данные изображения.`);
  }
  if (raw.byteLength > MAX_INPUT_IMAGE_BYTES) {
    throw new Error(`${label}: изображение больше 24 МБ.`);
  }
  const detected = detectMimeFromBuffer(raw, "");
  const mime = isImageMime(detected) ? detected : declaredMime;
  if (!mime || !isImageMime(mime)) {
    throw new Error(`${label}: поддерживаются только PNG, JPEG и WebP.`);
  }
  return { mimeType: mime, data: raw };
}

export async function resolveThreadWorkspaceDir(
  bb: BbPluginApi,
  threadId: string,
): Promise<string | null> {
  try {
    const thread = (await bb.sdk.threads.get({ threadId })) as { environmentId?: unknown };
    const environmentId = thread.environmentId;
    if (typeof environmentId !== "string" || environmentId.length === 0) return null;
    const environment = (await bb.sdk.environments.get({ environmentId })) as { path?: unknown };
    return typeof environment.path === "string" && environment.path.length > 0
      ? environment.path
      : null;
  } catch {
    return null;
  }
}

function timestampSlug(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export async function saveGeminiWebImage(
  result: GeminiWebImageResult,
  options: {
    dataDir: string;
    pluginId: string;
    workspaceDir: string | null;
    outputPath?: string;
  },
): Promise<{ fileName: string; savedPath: string; workspacePath: string | null }> {
  const ext = extensionForMime(result.mimeType);
  const fileName = `gemini-web-${timestampSlug()}-${randomBytes(3).toString("hex")}.${ext}`;
  const outputDir = resolveGeminiWebOutputDir(options.dataDir, options.pluginId);
  await fs.mkdir(outputDir, { recursive: true });
  const savedPath = path.join(outputDir, fileName);
  await fs.writeFile(savedPath, result.imageData);

  let workspacePath: string | null = null;
  if (options.outputPath?.trim()) {
    const { absPath } = resolveWorkspaceFilePath(options.outputPath.trim(), options.workspaceDir);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, result.imageData);
    workspacePath = absPath;
  }
  return { fileName, savedPath, workspacePath };
}

export async function executeGeminiWebImageTool(
  args: GeminiWebToolArgs,
  ctx: { threadId: string; signal?: AbortSignal },
  deps: GeminiWebToolDeps,
): Promise<PluginAgentToolResult> {
  const workspaceDir = await resolveThreadWorkspaceDir(deps.bb, ctx.threadId);

  if (args.sourceImagePath && args.sourceImageBase64) {
    throw new Error("Передайте только одно: sourceImagePath или sourceImageBase64.");
  }

  let sourceImage: { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: Buffer } | undefined;
  if (args.sourceImagePath) {
    const file = await readImageFile(args.sourceImagePath, workspaceDir);
    sourceImage = { mimeType: file.mimeType, data: file.data };
  } else if (args.sourceImageBase64) {
    sourceImage = decodeBase64Image(
      args.sourceImageBase64,
      args.sourceImageMimeType,
      "sourceImageBase64",
    );
  }

  const referenceImages: Array<{
    mimeType: "image/png" | "image/jpeg" | "image/webp";
    data: Buffer;
    name?: string;
  }> = [];
  for (const refPath of args.referenceImagePaths ?? []) {
    const file = await readImageFile(refPath, workspaceDir);
    referenceImages.push({ mimeType: file.mimeType, data: file.data, name: file.name });
  }
  for (const [idx, ref] of (args.referenceImages ?? []).entries()) {
    const decoded = decodeBase64Image(
      ref.dataBase64,
      ref.mimeType,
      `referenceImages[${idx}]`,
    );
    referenceImages.push({
      mimeType: decoded.mimeType,
      data: decoded.data,
      ...(ref.name ? { name: ref.name } : {}),
    });
  }
  if (referenceImages.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`Допустимо не более ${MAX_REFERENCE_IMAGES} референсных изображений.`);
  }

  const mode = args.mode ?? (sourceImage ? "edit" : "generate");
  const result = await deps.service.generate({
    prompt: args.prompt,
    systemPrompt: args.systemPrompt,
    mode,
    aspectRatio: args.aspectRatio,
    resolution: args.resolution,
    sourceImage,
    referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
    transport: args.transport,
    timeoutSeconds: args.timeoutSeconds,
    signal: ctx.signal,
  });

  const saved = await saveGeminiWebImage(result, {
    dataDir: deps.dataDir,
    pluginId: deps.pluginId,
    workspaceDir,
    outputPath: args.outputPath,
  });

  const imageUrl =
    `/api/v1/plugins/${encodeURIComponent(deps.pluginId)}/http/gemini-web-image` +
    `?file=${encodeURIComponent(saved.fileName)}`;

  const summary = {
    mode,
    mimeType: result.mimeType,
    byteSize: result.imageData.byteLength,
    transport: result.transport,
    responseText: result.responseText,
    imageUrl,
    savedPath: saved.savedPath,
    workspacePath: saved.workspacePath,
  };

  const content: PluginAgentToolContentPart[] = [
    { type: "text", text: JSON.stringify(summary, null, 2) },
    { type: "image", data: result.imageData.toString("base64"), mimeType: result.mimeType },
  ];
  return { content };
}
