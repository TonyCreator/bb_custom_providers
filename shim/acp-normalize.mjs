#!/usr/bin/env node
// Cross-platform stdio ACP wrapper for Antigravity (`agy-acp` / `agy-agent-acp`).
// 1. Dynamically groups effort-suffixed model variants into clean families with a native `thought_level` option.
// 2. Normalizes legacy `session/new` model arrays to `{ currentModelId, availableModels }`.
// 3. Optionally continues `agy -p` turns that yield mid-task (`AGY_ACP_AUTO_CONTINUE`).
// 4. Optionally clears inherited proxy env overrides (`AGY_ACP_CLEAR_PROXY=1`).

import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  CONTINUE_PROMPT,
  PromptTurn,
  autoContinueEnabled,
} from "./continue-policy.mjs";

export const EFFORT_TOKENS = [
  ["extra-high", "xhigh"],
  ["minimal", "low"],
  ["xhigh", "xhigh"],
  ["medium", "medium"],
  ["high", "high"],
  ["low", "low"],
  ["max", "max"],
  ["ultra", "ultra"],
  ["none", "none"],
];

export const EFFORT_ORDER = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export const EFFORT_LABELS = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};

const NAME_EFFORT_SUFFIX_RE =
  /\s*(?:\((?:Extra[- ]?High|XHigh|High|Medium|Low|Minimal|Max|Ultra|None)\)|(?:Extra[- ]?High|XHigh|High|Medium|Low|Minimal|Max|Ultra|None))\s*$/i;

function compareEfforts(a, b) {
  const rankA = EFFORT_ORDER.indexOf(a);
  const rankB = EFFORT_ORDER.indexOf(b);
  if (rankA === -1 && rankB === -1) return a.localeCompare(b);
  if (rankA === -1) return 1;
  if (rankB === -1) return -1;
  return rankA - rankB;
}

export function cleanFamilyName(rawName, fallbackId) {
  const trimmed = typeof rawName === "string" ? rawName.trim() : "";
  if (!trimmed) return fallbackId;
  const cleaned = trimmed.replace(NAME_EFFORT_SUFFIX_RE, "").trim();
  return cleaned || trimmed;
}

export function parseRawModelOption(option) {
  const rawId = typeof option?.value === "string" ? option.value : "";
  const rawName =
    typeof option?.name === "string" && option.name.trim() !== ""
      ? option.name.trim()
      : rawId;
  const description =
    typeof option?.description === "string" ? option.description : undefined;

  for (const [token, canonical] of EFFORT_TOKENS) {
    const suffix = `-${token}`;
    if (rawId.endsWith(suffix) && rawId.length > suffix.length) {
      const familyId = rawId.slice(0, -suffix.length);
      return {
        familyId,
        familyName: cleanFamilyName(rawName, familyId),
        effort: canonical,
        rawId,
        rawName,
        description,
      };
    }
  }

  return {
    familyId: rawId,
    familyName: rawName,
    effort: null,
    rawId,
    rawName,
    description,
  };
}

export function buildModelCatalog(rawOptions = []) {
  const groups = new Map();
  for (const opt of rawOptions) {
    if (!opt || typeof opt.value !== "string" || opt.value === "") continue;
    const parsed = parseRawModelOption(opt);
    let group = groups.get(parsed.familyId);
    if (!group) {
      group = {
        id: parsed.familyId,
        name: parsed.familyName,
        description: parsed.description,
        items: [],
      };
      groups.set(parsed.familyId, group);
    }
    group.items.push(parsed);
  }

  const families = [];
  const byFamilyId = new Map();
  const byRawId = new Map();

  for (const group of groups.values()) {
    const hasMultipleVariants =
      group.items.length > 1 && group.items.every((item) => item.effort !== null);

    if (!hasMultipleVariants) {
      for (const item of group.items) {
        const family = {
          id: item.rawId,
          name: item.rawName,
          description: item.description,
          efforts: [],
          defaultEffort: null,
          defaultRawId: item.rawId,
          variantsByEffort: new Map(),
        };
        families.push(family);
        byFamilyId.set(family.id, family);
        byRawId.set(item.rawId, { familyId: family.id, effort: null });
      }
      continue;
    }

    const variantsByEffort = new Map();
    for (const item of group.items) {
      if (!variantsByEffort.has(item.effort)) {
        variantsByEffort.set(item.effort, item.rawId);
      }
    }
    const efforts = [...variantsByEffort.keys()].sort(compareEfforts);
    const defaultEffort = efforts.includes("medium")
      ? "medium"
      : efforts.includes("high")
        ? "high"
        : efforts[0];
    const defaultRawId = variantsByEffort.get(defaultEffort);

    const family = {
      id: group.id,
      name: group.name,
      description: group.description,
      efforts,
      defaultEffort,
      defaultRawId,
      variantsByEffort,
    };
    families.push(family);
    byFamilyId.set(family.id, family);
    for (const item of group.items) {
      byRawId.set(item.rawId, { familyId: family.id, effort: item.effort });
    }
  }

  return { families, byFamilyId, byRawId };
}

export function decomposeRawId(catalog, rawId) {
  if (typeof rawId !== "string" || rawId === "") {
    const first = catalog.families[0];
    return first
      ? { familyId: first.id, effort: first.defaultEffort }
      : { familyId: "", effort: null };
  }
  const direct = catalog.byRawId.get(rawId);
  if (direct) return direct;
  const family = catalog.byFamilyId.get(rawId);
  if (family) return { familyId: family.id, effort: family.defaultEffort };
  return { familyId: rawId, effort: null };
}

function clampEffort(efforts, preferredEffort, fallbackEffort) {
  if (efforts.length === 0) return null;
  if (preferredEffort && efforts.includes(preferredEffort)) {
    return preferredEffort;
  }
  if (preferredEffort) {
    const targetRank = EFFORT_ORDER.indexOf(preferredEffort);
    if (targetRank !== -1) {
      for (let r = targetRank - 1; r >= 0; r -= 1) {
        if (efforts.includes(EFFORT_ORDER[r])) {
          return EFFORT_ORDER[r];
        }
      }
    }
  }
  return fallbackEffort;
}

export function composeRawId(catalog, targetId, preferredEffort) {
  const existingRaw = catalog.byRawId.get(targetId);
  if (existingRaw && !catalog.byFamilyId.has(targetId)) {
    const family = catalog.byFamilyId.get(existingRaw.familyId);
    return {
      familyId: existingRaw.familyId,
      effort: existingRaw.effort,
      rawId: targetId,
      valid: Boolean(family),
    };
  }

  const family = catalog.byFamilyId.get(targetId);
  if (!family) {
    return {
      familyId: targetId,
      effort: preferredEffort ?? null,
      rawId: targetId,
      valid: false,
    };
  }

  if (family.efforts.length === 0) {
    return {
      familyId: family.id,
      effort: null,
      rawId: family.defaultRawId,
      valid: true,
    };
  }

  const effort = clampEffort(
    family.efforts,
    preferredEffort,
    family.defaultEffort,
  );
  return {
    familyId: family.id,
    effort,
    rawId: family.variantsByEffort.get(effort) ?? family.defaultRawId,
    valid: true,
  };
}

function findModelConfigOption(configOptions) {
  if (!Array.isArray(configOptions)) return undefined;
  const byCategory = configOptions.filter((o) => o?.category === "model");
  if (byCategory.length > 1) {
    return byCategory.find((o) => o?.id === "model") ?? byCategory[0];
  }
  return byCategory[0] ?? configOptions.find((o) => o?.id === "model");
}

function normalizeModelEntry(model) {
  if (typeof model !== "object" || model === null) return undefined;
  const modelId = model.modelId ?? model.value ?? model.id;
  if (typeof modelId !== "string" || modelId.length === 0) return undefined;
  const name = model.name ?? model.label ?? modelId;
  return { ...model, modelId, name };
}

export function createAcpModelWrapper() {
  const sessions = new Map();
  const pendingSetRequests = new Map();
  let lastCatalog = buildModelCatalog([]);
  let lastFamilyId = null;
  let lastEffort = null;

  function getOrCreateSession(sessionId) {
    const key = sessionId ?? "__default__";
    let state = sessions.get(key);
    if (!state) {
      state = {
        catalog: lastCatalog,
        rawModelConfigId: "model",
        familyId: lastFamilyId,
        effort: lastEffort,
        rawModelId: null,
      };
      sessions.set(key, state);
    }
    return state;
  }

  function transformConfigOptions(configOptions, sessionId, forceRawCurrent) {
    if (!Array.isArray(configOptions)) return configOptions;
    const rawModelOpt = findModelConfigOption(configOptions);
    if (!rawModelOpt || !Array.isArray(rawModelOpt.options)) {
      return configOptions;
    }

    const state = getOrCreateSession(sessionId);
    const catalog = buildModelCatalog(rawModelOpt.options);
    state.catalog = catalog;
    lastCatalog = catalog;
    if (typeof rawModelOpt.id === "string" && rawModelOpt.id !== "") {
      state.rawModelConfigId = rawModelOpt.id;
    }

    if (forceRawCurrent || !state.familyId || !catalog.byFamilyId.has(state.familyId)) {
      const dec = decomposeRawId(catalog, rawModelOpt.currentValue);
      state.familyId = dec.familyId;
      state.effort = dec.effort;
      state.rawModelId =
        typeof rawModelOpt.currentValue === "string"
          ? rawModelOpt.currentValue
          : composeRawId(catalog, dec.familyId, dec.effort).rawId;
    }

    const active = composeRawId(catalog, state.familyId, state.effort);
    state.familyId = active.familyId;
    state.effort = active.effort;
    state.rawModelId = active.rawId;
    lastFamilyId = state.familyId;
    lastEffort = state.effort;

    const activeFamily = catalog.byFamilyId.get(state.familyId);

    const cleanModelOpt = {
      ...rawModelOpt,
      id: rawModelOpt.id ?? "model",
      name: rawModelOpt.name ?? "Model",
      category: "model",
      type: "select",
      currentValue: state.familyId,
      options: catalog.families.map((f) => ({
        value: f.id,
        name: f.name,
        ...(f.description ? { description: f.description } : {}),
      })),
    };

    const nextOptions = [cleanModelOpt];

    if (activeFamily && activeFamily.efforts.length > 1) {
      nextOptions.push({
        id: "thought_level",
        name: "Reasoning Effort",
        category: "thought_level",
        type: "select",
        currentValue: active.effort,
        options: activeFamily.efforts.map((eff) => ({
          value: eff,
          name: EFFORT_LABELS[eff] ?? eff,
        })),
      });
    }

    for (const opt of configOptions) {
      if (!opt) continue;
      if (
        opt === rawModelOpt ||
        opt.id === "thought_level" ||
        opt.category === "thought_level"
      ) {
        continue;
      }
      nextOptions.push(opt);
    }

    return nextOptions;
  }

  function handleInboundMessage(message) {
    if (!message || typeof message !== "object") return message;
    const { method, params, id } = message;

    if (method === "session/set_config_option" && params) {
      const sessionId = params.sessionId;
      const state = getOrCreateSession(sessionId);
      const { configId, value } = params;

      if (configId === "thought_level" || configId === "thoughtLevel") {
        const resolved = composeRawId(state.catalog, state.familyId, value);
        if (id !== undefined) {
          pendingSetRequests.set(String(id), {
            sessionId,
            familyId: resolved.familyId,
            effort: resolved.effort,
            rawModelId: resolved.rawId,
          });
        }
        return {
          ...message,
          params: {
            ...params,
            configId: state.rawModelConfigId,
            value: resolved.rawId,
          },
        };
      }

      if (configId === state.rawModelConfigId || configId === "model") {
        const resolved =
          state.catalog.byRawId.has(value) && !state.catalog.byFamilyId.has(value)
            ? composeRawId(state.catalog, value, null)
            : composeRawId(state.catalog, value, state.effort);
        if (id !== undefined) {
          pendingSetRequests.set(String(id), {
            sessionId,
            familyId: resolved.familyId,
            effort: resolved.effort,
            rawModelId: resolved.rawId,
          });
        }
        return {
          ...message,
          params: {
            ...params,
            configId: state.rawModelConfigId,
            value: resolved.rawId,
          },
        };
      }
    }

    if (
      (method === "session/new" ||
        method === "session/load" ||
        method === "session/resume" ||
        method === "session/fork") &&
      params &&
      typeof params.model === "string"
    ) {
      const state = getOrCreateSession(params.sessionId);
      const resolved = composeRawId(state.catalog, params.model, state.effort);
      return {
        ...message,
        params: {
          ...params,
          model: resolved.rawId,
        },
      };
    }

    if (
      method === "session/set_model" &&
      params &&
      typeof params.modelId === "string"
    ) {
      const state = getOrCreateSession(params.sessionId);
      const resolved = composeRawId(state.catalog, params.modelId, state.effort);
      if (id !== undefined) {
        pendingSetRequests.set(String(id), {
          sessionId: params.sessionId,
          familyId: resolved.familyId,
          effort: resolved.effort,
          rawModelId: resolved.rawId,
        });
      }
      return {
        ...message,
        params: {
          ...params,
          modelId: resolved.rawId,
        },
      };
    }

    return message;
  }

  function handleOutboundMessage(message) {
    if (!message || typeof message !== "object") return message;

    if (message.id !== undefined && message.result && typeof message.result === "object") {
      const reqKey = String(message.id);
      const pending = pendingSetRequests.get(reqKey);
      if (pending) {
        pendingSetRequests.delete(reqKey);
        const state = getOrCreateSession(pending.sessionId);
        if (!message.error) {
          state.familyId = pending.familyId;
          state.effort = pending.effort;
          state.rawModelId = pending.rawModelId;
          lastFamilyId = state.familyId;
          lastEffort = state.effort;
        }
      }

      const sessionId =
        typeof message.result.sessionId === "string"
          ? message.result.sessionId
          : pending?.sessionId;
      const forceRawCurrent = typeof message.result.sessionId === "string" && !pending;
      const nextResult = { ...message.result };

      if (Array.isArray(nextResult.configOptions)) {
        nextResult.configOptions = transformConfigOptions(
          nextResult.configOptions,
          sessionId,
          forceRawCurrent,
        );
      }

      if (Array.isArray(nextResult.models)) {
        const availableModels = nextResult.models
          .map(normalizeModelEntry)
          .filter((m) => m !== undefined);
        if (availableModels.length > 0) {
          const currentModelId =
            typeof nextResult.activeModelId === "string"
              ? nextResult.activeModelId
              : typeof nextResult.currentModelId === "string"
                ? nextResult.currentModelId
                : availableModels[0].modelId;
          nextResult.models = { currentModelId, availableModels };
        }
      }

      return { ...message, result: nextResult };
    }

    if (message.id !== undefined && message.error) {
      pendingSetRequests.delete(String(message.id));
      return message;
    }

    if (
      message.method === "session/update" &&
      message.params?.update &&
      Array.isArray(message.params.update.configOptions)
    ) {
      const sessionId = message.params.sessionId;
      const state = getOrCreateSession(sessionId);
      const forceRawCurrent = !state.familyId;
      return {
        ...message,
        params: {
          ...message.params,
          update: {
            ...message.params.update,
            configOptions: transformConfigOptions(
              message.params.update.configOptions,
              sessionId,
              forceRawCurrent,
            ),
          },
        },
      };
    }

    return message;
  }

  return {
    handleInboundMessage,
    handleOutboundMessage,
  };
}

function handleModelsCliInvocation() {
  try {
    const agyBin = process.env.AGY_BIN || (process.platform === "win32" ? "agy.exe" : "agy");
    const stdout = execFileSync(agyBin, ["models"], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    });
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("Fetching")) continue;
      const parts = trimmed.split("\t");
      if (parts.length >= 2) {
        process.stdout.write(`${parts[0]} - ${parts[1]}\n`);
      } else {
        process.stdout.write(`${trimmed}\n`);
      }
    }
    process.exit(0);
  } catch (err) {
    process.stderr.write(`Failed to list models: ${err.message}\n`);
    process.exit(1);
  }
}

function runBridge() {
  const args = process.argv.slice(2);
  if (args[0] === "models") {
    handleModelsCliInvocation();
    return;
  }

  const adapterPath = args[0] || process.env.AGY_ACP_BIN || "agy-acp";
  const adapterArgs = args.length > 0 ? args.slice(1) : [];

  const wrapper = createAcpModelWrapper();
  const childEnv = { ...process.env };
  if (process.env.AGY_ACP_CLEAR_PROXY === "1") {
    const proxyKeys = new Set(["AG_LS_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);
    for (const key of Object.keys(childEnv)) {
      if (proxyKeys.has(key.toUpperCase())) delete childEnv[key];
    }
  }

  const child = spawn(adapterPath, adapterArgs, {
    env: childEnv,
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });

  child.on("error", (error) => {
    process.stderr.write(`acp-normalize: failed to spawn ${adapterPath}: ${error.message}\n`);
    process.exit(127);
  });

  // Auto-continue tracker for print-mode `agy -p` turns that exit mid-task
  const CONTINUE_ID_PREFIX = "cp_agy_cont_";
  const CANCEL_REPLY_GRACE_MS = 2000;
  let promptOrigin = null;
  let promptTurn = null;
  let continueSeq = 0;
  let cancelGuard = null;

  function isContinueId(id) {
    return typeof id === "string" && id.startsWith(CONTINUE_ID_PREFIX);
  }

  function clearCancelGuard() {
    if (cancelGuard !== null) {
      clearTimeout(cancelGuard);
      cancelGuard = null;
    }
  }

  function writeToChild(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function sendContinue(sessionId) {
    continueSeq += 1;
    writeToChild({
      jsonrpc: "2.0",
      id: `${CONTINUE_ID_PREFIX}${continueSeq}`,
      method: "session/prompt",
      params: {
        sessionId,
        prompt: [{ type: "text", text: CONTINUE_PROMPT }],
      },
    });
  }

  function trackInbound(message) {
    if (!message || typeof message !== "object") return;
    if (message.method === "session/prompt" && message.id !== undefined) {
      clearCancelGuard();
      promptOrigin = { id: message.id, sessionId: message.params?.sessionId, cancelled: false };
      promptTurn = new PromptTurn();
    } else if (message.method === "session/cancel" && promptOrigin) {
      promptOrigin.cancelled = true;
      if (promptOrigin.continuing && cancelGuard === null) {
        const origin = promptOrigin;
        cancelGuard = setTimeout(() => {
          cancelGuard = null;
          if (promptOrigin !== origin) return;
          promptTurn = null;
          promptOrigin = null;
          process.stdout.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: origin.id, result: { stopReason: "cancelled" } })}\n`,
          );
        }, CANCEL_REPLY_GRACE_MS);
      }
    }
  }

  function rewriteOutbound(message) {
    if (!message || typeof message !== "object") return message;
    const update = message.params?.update;
    if (message.method === "session/update" && update) {
      if (update.sessionUpdate === "tool_call") {
        promptTurn?.onToolCall();
      }
      const text = update.content?.text;
      if (update.sessionUpdate === "agent_message_chunk" && typeof text === "string") {
        promptTurn?.onAgentText(text);
      }
      if (typeof text === "string" && text.includes(CONTINUE_PROMPT)) {
        return null;
      }
    }

    const isResponse = message.id !== undefined && message.method === undefined;
    if (isResponse && promptOrigin === null && isContinueId(message.id)) {
      return null;
    }
    const isPromptReply =
      isResponse &&
      promptOrigin !== null &&
      (message.id === promptOrigin.id || isContinueId(message.id));
    if (!isPromptReply) return message;

    const stopReason = message.result?.stopReason;
    const resultError = message.result?.error || message.error;
    if (
      autoContinueEnabled() &&
      !promptOrigin.cancelled &&
      promptTurn &&
      promptOrigin.sessionId &&
      promptTurn.shouldContinue(stopReason, resultError)
    ) {
      promptTurn.markContinued();
      promptOrigin.continuing = true;
      sendContinue(promptOrigin.sessionId);
      return null;
    }

    clearCancelGuard();
    const id = promptOrigin.id;
    const exhausted =
      autoContinueEnabled() &&
      !promptOrigin.cancelled &&
      !resultError &&
      promptTurn?.shouldContinue(stopReason, null, Infinity);
    promptTurn = null;
    promptOrigin = null;
    if (exhausted) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message:
            "Antigravity stopped repeatedly without a final reply after automatic continuation. Send a follow-up to resume the task.",
        },
      };
    }
    return { ...message, id };
  }

  function handleInboundLine(line) {
    if (line.length === 0) {
      child.stdin.write("\n");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      child.stdin.write(`${line}\n`);
      return;
    }
    const next = wrapper.handleInboundMessage(parsed);
    trackInbound(next);
    writeToChild(next);
  }

  function handleOutboundLine(line) {
    if (line.length === 0) {
      process.stdout.write("\n");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      process.stdout.write(`${line}\n`);
      return;
    }
    const wrapped = wrapper.handleOutboundMessage(parsed);
    const rewritten = rewriteOutbound(wrapped);
    if (rewritten !== null) {
      process.stdout.write(`${JSON.stringify(rewritten)}\n`);
    }
  }

  let inBuffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    inBuffer += chunk;
    let newline = inBuffer.indexOf("\n");
    while (newline !== -1) {
      const line = inBuffer.slice(0, newline).replace(/\r$/, "");
      inBuffer = inBuffer.slice(newline + 1);
      handleInboundLine(line);
      newline = inBuffer.indexOf("\n");
    }
  });
  process.stdin.on("end", () => {
    if (inBuffer.length > 0) {
      handleInboundLine(inBuffer.replace(/\r$/, ""));
      inBuffer = "";
    }
    child.stdin.end();
  });

  child.stdin.on("error", () => {});

  let outBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    outBuffer += chunk;
    let newline = outBuffer.indexOf("\n");
    while (newline !== -1) {
      const line = outBuffer.slice(0, newline).replace(/\r$/, "");
      outBuffer = outBuffer.slice(newline + 1);
      handleOutboundLine(line);
      newline = outBuffer.indexOf("\n");
    }
  });
  child.stdout.on("end", () => {
    if (outBuffer.length > 0) {
      handleOutboundLine(outBuffer.replace(/\r$/, ""));
      outBuffer = "";
    }
  });

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // Ignore if child already exited.
      }
    });
  }

  child.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runBridge();
}
