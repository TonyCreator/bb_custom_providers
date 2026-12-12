// TypeScript | src/app/components/openrouter-routing-section.tsx | OpenRouter upstream provider routing editor with live catalog and model endpoint picker

import { useMemo, useState, type KeyboardEvent } from "react";
import { MAX_OPENROUTER_PROVIDERS } from "../../shared/openrouter-constants.ts";
import { FieldInput, FieldSelect } from "./field.tsx";
import type {
  FetchOpenRouterCatalogResult,
  OpenRouterDataCollection,
  OpenRouterRouting,
  OpenRouterRoutingMode,
  OpenRouterSortId,
} from "../types.ts";

export interface OpenRouterRoutingSectionProps {
  value: OpenRouterRouting;
  defaultModel: string;
  discoveredModels: readonly string[];
  embedded?: boolean;
  onChange: (next: OpenRouterRouting) => void;
  onFetchCatalog: (model: string | null) => Promise<FetchOpenRouterCatalogResult>;
}

function formatPricePerMillion(raw: string | null): string | null {
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  const perMillion = num * 1_000_000;
  if (perMillion === 0) return "$0";
  if (perMillion < 0.01) return `$${perMillion.toFixed(4)}/1M`;
  return `$${perMillion.toFixed(2)}/1M`;
}

function formatContext(tokens: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${Math.round((tokens / 1_000_000) * 10) / 10}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

export function OpenRouterRoutingSection({
  value,
  defaultModel,
  discoveredModels,
  embedded = false,
  onChange,
  onFetchCatalog,
}: OpenRouterRoutingSectionProps) {
  const [manualSlug, setManualSlug] = useState("");
  const [probeModel, setProbeModel] = useState("");
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalog, setCatalog] = useState<FetchOpenRouterCatalogResult | null>(null);
  const [catalogFilter, setCatalogFilter] = useState("");
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const effectiveProbeModel = (probeModel.trim() || defaultModel.trim()) || null;

  const providerNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    if (!catalog) return map;
    for (const entry of catalog.providers) {
      map.set(entry.slug.toLowerCase(), entry.name);
    }
    if (catalog.modelEndpoints) {
      for (const ep of catalog.modelEndpoints) {
        map.set(ep.tag.toLowerCase(), ep.providerName);
        if (!map.has(ep.slug.toLowerCase())) {
          map.set(ep.slug.toLowerCase(), ep.providerName);
        }
      }
    }
    return map;
  }, [catalog]);

  const filteredProviders = useMemo(() => {
    if (!catalog?.providers) return [];
    const q = catalogFilter.trim().toLowerCase();
    const list = q
      ? catalog.providers.filter(
          (p) => p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q),
        )
      : catalog.providers;
    return list.slice(0, 48);
  }, [catalog, catalogFilter]);

  const addProviderSlug = (raw: string) => {
    const slug = raw.trim();
    if (!slug) return;
    if (value.order.includes(slug)) return;
    if (value.order.length >= MAX_OPENROUTER_PROVIDERS) return;
    const nextMode: OpenRouterRoutingMode = value.mode === "auto" ? "only" : value.mode;
    onChange({
      ...value,
      mode: nextMode,
      order: [...value.order, slug],
    });
  };

  const removeProviderAt = (idx: number) => {
    const nextOrder = value.order.filter((_, i) => i !== idx);
    onChange({
      ...value,
      order: nextOrder,
    });
  };

  const moveProvider = (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= value.order.length) return;
    const nextOrder = [...value.order];
    const current = nextOrder[idx]!;
    nextOrder[idx] = nextOrder[targetIdx]!;
    nextOrder[targetIdx] = current;
    onChange({ ...value, order: nextOrder });
  };

  const handleManualAdd = () => {
    const parts = manualSlug
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    let nextOrder = [...value.order];
    for (const part of parts) {
      if (!nextOrder.includes(part) && nextOrder.length < MAX_OPENROUTER_PROVIDERS) {
        nextOrder.push(part);
      }
    }
    const nextMode: OpenRouterRoutingMode = value.mode === "auto" ? "only" : value.mode;
    onChange({
      ...value,
      mode: nextMode,
      order: nextOrder,
    });
    setManualSlug("");
  };

  const handleManualKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleManualAdd();
    }
  };

  const handleLoadCatalog = async () => {
    setCatalogError(null);
    setLoadingCatalog(true);
    try {
      const res = await onFetchCatalog(effectiveProbeModel);
      if (!res.ok) {
        setCatalogError(res.error ?? "Не удалось загрузить каталог провайдеров OpenRouter.");
      } else {
        setCatalog(res);
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingCatalog(false);
    }
  };

  return (
    <div className={embedded ? "space-y-3" : "space-y-3 rounded-lg border border-border bg-muted/20 p-3"}>
      {!embedded && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-foreground">
              Маршрутизация провайдеров OpenRouter
            </h4>
            <p className="text-[11px] text-muted-foreground">
              Зафиксируйте конкретного апстрим-провайдера (slug, например{" "}
              <code className="font-mono">anthropic</code>,{" "}
              <code className="font-mono">google-vertex</code>,{" "}
              <code className="font-mono">deepinfra</code>) или задайте приоритет.
            </p>
          </div>
        </div>
      )}
      {embedded && (
        <p className="text-[11px] text-muted-foreground">
          Зафиксируйте конкретного апстрим-провайдера (slug, например{" "}
          <code className="font-mono">anthropic</code>,{" "}
          <code className="font-mono">google-vertex</code>,{" "}
          <code className="font-mono">deepinfra</code>) или задайте приоритет.
        </p>
      )}

      <FieldSelect
        label="Режим выбора провайдера"
        value={value.mode}
        onChange={(next) =>
          onChange({
            ...value,
            mode: next as OpenRouterRoutingMode,
          })
        }
      >
        <option value="auto">Автоматически (OpenRouter выбирает сам)</option>
        <option value="only">Только выбранные провайдеры (provider.only)</option>
        <option value="prefer">Приоритетный список (provider.order)</option>
      </FieldSelect>

      {value.mode !== "auto" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-muted-foreground">
              {value.mode === "only"
                ? "Разрешённые провайдеры (slug / tag)"
                : "Порядок приоритета провайдеров"}
            </label>
            <span className="text-[11px] text-muted-foreground">
              {value.order.length}/{MAX_OPENROUTER_PROVIDERS}
            </span>
          </div>

          {value.order.length > 0 ? (
            <div className="space-y-1">
              {value.order.map((slug, idx) => {
                const friendly = providerNameBySlug.get(slug.toLowerCase());
                return (
                  <div
                    key={slug}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-muted font-mono text-[10px] text-muted-foreground">
                        {idx + 1}
                      </span>
                      <code className="truncate font-mono text-foreground">{slug}</code>
                      {friendly && friendly.toLowerCase() !== slug.toLowerCase() && (
                        <span className="truncate text-[11px] text-muted-foreground">
                          ({friendly})
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveProvider(idx, -1)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-30"
                        title="Выше"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={idx === value.order.length - 1}
                        onClick={() => moveProvider(idx, 1)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-30"
                        title="Ниже"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => removeProviderAt(idx)}
                        className="rounded px-1.5 py-0.5 text-[11px] text-destructive hover:bg-destructive/10"
                        title="Удалить"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border bg-background/50 px-3 py-2 text-[11px] text-muted-foreground">
              Список пуст: добавьте slug вручную или выберите провайдера из каталога ниже.
            </div>
          )}

          <div className="flex items-end gap-2">
            <FieldInput
              label="Slug провайдера"
              value={manualSlug}
              onChange={setManualSlug}
              onKeyDown={handleManualKeyDown}
              placeholder="anthropic, google-vertex"
              className="min-w-0 flex-1"
              mono
            />
            <button
              type="button"
              disabled={!manualSlug.trim() || value.order.length >= MAX_OPENROUTER_PROVIDERS}
              onClick={handleManualAdd}
              className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              Добавить
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-border/70 pt-2.5">
        <div className="flex flex-wrap items-end gap-2">
          <FieldInput
            label="Модель для эндпоинтов"
            list="openrouter-probe-models-list"
            value={probeModel}
            onChange={setProbeModel}
            placeholder={
              defaultModel.trim()
                ? `Модель по умолчанию: ${defaultModel.trim()}`
                : "Напр. anthropic/claude-sonnet-4.6"
            }
            className="min-w-0 flex-1"
            mono
          />
          <datalist id="openrouter-probe-models-list">
            {discoveredModels.map((modelId) => (
              <option key={modelId} value={modelId} />
            ))}
          </datalist>
          <button
            type="button"
            disabled={loadingCatalog}
            onClick={() => void handleLoadCatalog()}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {loadingCatalog ? "Загрузка..." : "Загрузить провайдеров"}
          </button>
        </div>

        {catalogError && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
            {catalogError}
          </div>
        )}

        {catalog?.modelError && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            Эндпоинты модели: {catalog.modelError}
          </div>
        )}

        {catalog?.modelEndpoints && catalog.modelEndpoints.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">
              Провайдеры для «{effectiveProbeModel}» ({catalog.modelEndpoints.length}):
            </div>
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {catalog.modelEndpoints.map((ep) => {
                const selected = value.order.includes(ep.tag) || value.order.includes(ep.slug);
                const priceIn = formatPricePerMillion(ep.promptPrice);
                const priceOut = formatPricePerMillion(ep.completionPrice);
                const ctx = formatContext(ep.contextLength);
                const meta = [ep.quantization, ctx, priceIn && priceOut ? `${priceIn}/${priceOut}` : null]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <button
                    key={ep.tag}
                    type="button"
                    disabled={selected}
                    onClick={() => addProviderSlug(ep.tag)}
                    title={`Добавить ${ep.tag}`}
                    className={`rounded-md border px-2 py-1 text-left text-[11px] transition-colors ${
                      selected
                        ? "border-primary/50 bg-primary/15 text-primary"
                        : "border-border bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    <span className="font-medium">{ep.providerName}</span>{" "}
                    <code className="font-mono text-[10px] text-muted-foreground">{ep.tag}</code>
                    {meta && (
                      <span className="ml-1 text-[10px] text-muted-foreground">· {meta}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {catalog && catalog.providers.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Все провайдеры OpenRouter ({catalog.providers.length}):
              </span>
              <FieldInput
                label="Фильтр"
                value={catalogFilter}
                onChange={setCatalogFilter}
                placeholder="deepinfra, google, aws..."
                className="w-48"
              />
            </div>
            <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
              {filteredProviders.map((prov) => {
                const selected = value.order.includes(prov.slug);
                return (
                  <button
                    key={prov.slug}
                    type="button"
                    disabled={selected}
                    onClick={() => addProviderSlug(prov.slug)}
                    className={`rounded border px-1.5 py-0.5 text-[11px] ${
                      selected
                        ? "border-primary/50 bg-primary/15 text-primary"
                        : "border-border bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    {prov.name}{" "}
                    <code className="font-mono text-[10px] text-muted-foreground">
                      {prov.slug}
                    </code>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {value.mode === "prefer" && (
        <label className="inline-flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            checked={value.allowFallbacks}
            onChange={(e) => onChange({ ...value, allowFallbacks: e.target.checked })}
          />
          Разрешить fallback на других провайдеров (allow_fallbacks)
        </label>
      )}

      {value.mode === "only" && (
        <p className="text-[11px] text-muted-foreground">
          В режиме «Только выбранные» OpenRouter отправляет запросы строго к указанным провайдерам
          (<code className="font-mono">allow_fallbacks: false</code>).
        </p>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <FieldSelect
          label="Сортировка (sort)"
          value={value.sort}
          onChange={(next) => onChange({ ...value, sort: next as OpenRouterSortId })}
          className="min-w-0"
        >
          <option value="default">По умолчанию</option>
          <option value="price">Минимальная цена (price)</option>
          <option value="throughput">Макс. скорость (throughput)</option>
          <option value="latency">Мин. задержка (latency)</option>
        </FieldSelect>

        <FieldSelect
          label="Сбор данных (data_collection)"
          value={value.dataCollection}
          onChange={(next) =>
            onChange({
              ...value,
              dataCollection: next as OpenRouterDataCollection,
            })
          }
          className="min-w-0"
        >
          <option value="default">По умолчанию</option>
          <option value="allow">Разрешить (allow)</option>
          <option value="deny">Запретить (deny)</option>
        </FieldSelect>
      </div>

      <label className="inline-flex items-center gap-2 text-xs text-foreground">
        <input
          type="checkbox"
          checked={value.requireParameters}
          onChange={(e) => onChange({ ...value, requireParameters: e.target.checked })}
        />
        Только провайдеры с поддержкой всех параметров запроса (require_parameters)
      </label>
    </div>
  );
}
