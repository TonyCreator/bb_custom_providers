// TypeScript | src/app/components/composer-status.tsx | Rate and context dial in the composer's action row; on Antigravity, the account's limits on hover

import {
  experimental_useThread,
  useComposer,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import { ANTIGRAVITY_PROVIDER_ID } from "../antigravity-limits.ts";
import {
  formatRate,
  formatTokens,
  latestSample,
  loadSpeedSamples,
  readSpeedCache,
  subscribeSpeedCache,
  type SpeedRpc,
} from "../speed-cache.ts";
import type { CustomProvidersRpcContract } from "../types.ts";
import { AntigravityLimitsHover } from "./antigravity-limits-hover.tsx";

interface ContextFill {
  used: number;
  size: number;
}

const CONTEXT_POLL_MS = 5000;

function toneFor(percent: number): { text: string; stroke: string; label: string } {
  if (percent >= 85) {
    return {
      text: "text-destructive",
      stroke: "text-destructive",
      label: "контекст почти полон",
    };
  }
  if (percent >= 60) {
    return {
      text: "text-amber-600 dark:text-amber-400",
      stroke: "text-amber-500",
      label: "контекст заполнен",
    };
  }
  return {
    text: "text-emerald-600 dark:text-emerald-400",
    stroke: "text-emerald-500",
    label: "контекст свободен",
  };
}

function ContextDial({ percent, title }: { percent: number | null; title: string | undefined }) {
  if (percent === null) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground" title={title}>
        <span className="h-3.5 w-3.5 rounded-full border border-dashed border-muted-foreground/50" />
        <span className="tabular-nums">— %</span>
      </span>
    );
  }
  const clamped = Math.min(100, Math.max(0, percent));
  const size = 14;
  const stroke = 2.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const tone = toneFor(clamped);
  return (
    <span className={`inline-flex items-center gap-1 ${tone.text}`} title={title}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className={`-rotate-90 ${tone.stroke}`}
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.22}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(clamped / 100) * circumference} ${circumference}`}
        />
      </svg>
      <span className="tabular-nums">{Math.round(clamped)} %</span>
    </span>
  );
}

export function ComposerStatus() {
  const composer = useComposer();
  const sdk = useSdk();
  const rpc = useRpc<CustomProvidersRpcContract>();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const threadState = experimental_useThread(threadId ?? "");
  const [context, setContext] = useState<ContextFill | null>(null);
  const [, setVersion] = useState(0);

  useEffect(() => subscribeSpeedCache(() => setVersion((value) => value + 1)), []);

  const refreshContext = useCallback(async () => {
    if (!threadId) {
      setContext(null);
      return;
    }
    // The plugin's own measurement first: it carries the manual context window
    // and works when bb has no size for the session.
    try {
      const own = await rpc.call("context_usage", { threadId });
      if (own && own.size > 0) {
        setContext({ used: own.used, size: own.size });
        return;
      }
    } catch {
      // Fall through to bb's own record.
    }
    try {
      const result = await sdk.threads.context({ threadId });
      const usage = result.usage;
      if (usage && usage.modelContextWindow > 0) {
        setContext({ used: usage.usedTokens, size: usage.modelContextWindow });
      } else {
        setContext(null);
      }
    } catch {
      setContext(null);
    }
  }, [rpc, sdk, threadId]);

  useEffect(() => {
    void refreshContext();
    if (threadId) void loadSpeedSamples(rpc as unknown as SpeedRpc, threadId);
  }, [refreshContext, rpc, threadId]);

  useRealtime("speed-updated", () => {
    void refreshContext();
    if (threadId) void loadSpeedSamples(rpc as unknown as SpeedRpc, threadId, true);
  });

  useEffect(() => {
    const timer = setInterval(() => {
      void refreshContext();
    }, CONTEXT_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshContext]);

  if (!threadId) return null;

  const sample = latestSample(readSpeedCache(threadId));
  const percent = context ? (context.used / context.size) * 100 : null;
  const dialTitle =
    context && percent !== null
      ? `${toneFor(percent).label}: ${formatTokens(context.used)} из ${formatTokens(context.size)} токенов (${Math.round(percent)} %)`
      : "Заполнение контекста ещё не измерено";

  const rateTitle = sample
    ? [
        sample.providerName,
        sample.model ? `модель: ${sample.model}` : null,
        `вывод: ${sample.outputTokens} ток${sample.estimated ? " (оценка)" : ""}`,
        `окно: ${sample.windowBasis === "stream" ? "поток" : "весь запрос"}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Скорость появится после первого ответа";

  // A thread on Antigravity shows its account's limits in a hover card, which
  // carries the context line itself; the native titles stay for other providers.
  const thread = threadState.thread;
  const showsAccountLimits = thread?.providerId === ANTIGRAVITY_PROVIDER_ID;

  const parts = (
    <>
      <span className="tabular-nums" title={showsAccountLimits ? undefined : rateTitle}>
        {formatRate(sample?.tps ?? null)}
      </span>
      <ContextDial percent={percent} title={showsAccountLimits ? undefined : dialTitle} />
    </>
  );

  if (!showsAccountLimits) {
    return <span className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">{parts}</span>;
  }

  return (
    <AntigravityLimitsHover
      key={threadId}
      threadId={threadId}
      contextTitle={dialTitle}
      rateTitle={rateTitle}
    >
      {parts}
    </AntigravityLimitsHover>
  );
}
