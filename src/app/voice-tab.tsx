// TypeScript | src/app/voice-tab.tsx | Voice recognition (STT) provider switcher, Russian transcription config, and live audio tester

import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { iconRef } from "./components/brand-icons.tsx";
import { FieldInput, FieldSelect } from "./components/field.tsx";
import {
  resolveThemeTint,
  useIsDarkTheme,
  type ProviderView,
  type TestProviderResult,
  type TestVoiceResult,
  type VoiceLanguage,
  type VoiceStateView,
} from "./types.ts";

export interface ConfigureVoiceInput {
  mode: "automatic" | "off" | "service";
  pluginId?: string;
  serviceId?: string;
  providerId?: string;
  voiceModel?: string | null;
  voiceFallbackModels?: string[];
  voiceLanguage?: VoiceLanguage;
  voicePrompt?: string | null;
  enableProvider?: boolean;
}

export interface TestVoiceInput {
  providerId: string;
  model?: string;
  language?: VoiceLanguage;
  customPrompt?: string | null;
  audioBase64?: string;
  mimeType?: string;
  fileName?: string;
  hint?: string;
}

export interface VoiceTabProps {
  pluginId: string;
  providers: readonly ProviderView[];
  voiceState: VoiceStateView | null;
  onConfigureVoice: (input: ConfigureVoiceInput) => Promise<void>;
  onSaveProviderVoiceOnly: (
    providerId: string,
    patch: {
      voiceModel: string | null;
      voiceFallbackModels: string[];
      voiceLanguage: VoiceLanguage;
      voicePrompt: string | null;
      enabled?: boolean;
    },
  ) => Promise<void>;
  onRefreshModels: (providerId: string) => Promise<TestProviderResult>;
  onTestVoice: (input: TestVoiceInput) => Promise<TestVoiceResult>;
  onOpenProvidersTab: () => void;
}

const LANGUAGE_LABELS: Record<VoiceLanguage, { title: string; detail: string }> = {
  ru: {
    title: "Русский (ru)",
    detail: "Приоритет русской кириллицы + сохранение латинских IT-терминов.",
  },
  auto: {
    title: "Авто (RU / EN)",
    detail: "Смешанная русско-английская диктовка без фиксации языка.",
  },
  en: {
    title: "English (en)",
    detail: "Приоритет английской речи и терминологии.",
  },
};

const AUDIO_MODEL_PATTERN = /omni|whisper|transcribe|audio|speech|asr|voxtral|stepaudio/i;

function parseCommaList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed);
    }
    if (out.length >= 10) break;
  }
  return out;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function formatSelectionLabel(
  voiceState: VoiceStateView | null,
  pluginId: string,
  providers: readonly ProviderView[],
): string {
  if (!voiceState) return "Загрузка...";
  const sel = voiceState.selection;
  if (sel.mode === "off") return "Отключён (off)";
  if (sel.mode === "automatic") {
    const firstReady = voiceState.services.find((s) => s.ready);
    return firstReady
      ? `Автоматически → ${firstReady.displayName}`
      : "Автоматически (нет готовых сервисов)";
  }
  if (sel.pluginId === pluginId) {
    const p = providers.find((item) => item.id === sel.serviceId);
    if (p) {
      return `${p.displayName}${p.voiceModel ? ` (${p.voiceModel})` : ""}`;
    }
  }
  const matched = voiceState.services.find(
    (s) => s.pluginId === sel.pluginId && s.id === sel.serviceId,
  );
  return matched ? `${matched.displayName} (${sel.pluginId})` : `${sel.pluginId}/${sel.serviceId}`;
}

export function VoiceTab({
  pluginId,
  providers,
  voiceState,
  onConfigureVoice,
  onSaveProviderVoiceOnly,
  onRefreshModels,
  onTestVoice,
  onOpenProvidersTab,
}: VoiceTabProps) {
  const isDark = useIsDarkTheme();
  const activeCustomId =
    voiceState?.selection.mode === "service" && voiceState.selection.pluginId === pluginId
      ? voiceState.selection.serviceId
      : null;
  const activeCustomProvider = useMemo(
    () => (activeCustomId ? providers.find((p) => p.id === activeCustomId) ?? null : null),
    [activeCustomId, providers],
  );

  const [selectedProviderId, setSelectedProviderId] = useState<string>(() => {
    if (activeCustomId && providers.some((p) => p.id === activeCustomId)) {
      return activeCustomId;
    }
    return (
      providers.find((p) => p.enabled && p.voiceModel)?.id ??
      providers.find((p) => p.enabled)?.id ??
      providers[0]?.id ??
      ""
    );
  });

  useEffect(() => {
    if (providers.length === 0) {
      if (selectedProviderId !== "") setSelectedProviderId("");
      return;
    }
    if (!providers.some((p) => p.id === selectedProviderId)) {
      const next =
        (activeCustomId && providers.find((p) => p.id === activeCustomId)?.id) ||
        providers.find((p) => p.enabled && p.voiceModel)?.id ||
        providers[0]!.id;
      setSelectedProviderId(next);
    }
  }, [activeCustomId, providers, selectedProviderId]);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) ?? null,
    [providers, selectedProviderId],
  );

  const [voiceModel, setVoiceModel] = useState(selectedProvider?.voiceModel ?? "");
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>(
    selectedProvider?.voiceLanguage ?? "ru",
  );
  const [voiceFallbackText, setVoiceFallbackText] = useState(
    (selectedProvider?.voiceFallbackModels ?? []).join(", "),
  );
  const [voicePrompt, setVoicePrompt] = useState(selectedProvider?.voicePrompt ?? "");
  const [hintInput, setHintInput] = useState("");

  useEffect(() => {
    if (!selectedProvider) return;
    setVoiceModel(selectedProvider.voiceModel ?? "");
    setVoiceLanguage(selectedProvider.voiceLanguage ?? "ru");
    setVoiceFallbackText((selectedProvider.voiceFallbackModels ?? []).join(", "));
    setVoicePrompt(selectedProvider.voicePrompt ?? "");
  }, [
    selectedProvider?.id,
    selectedProvider?.voiceModel,
    selectedProvider?.voiceLanguage,
    selectedProvider?.voicePrompt,
    selectedProvider?.voiceFallbackModels,
  ]);

  const [saving, setSaving] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [testingVoice, setTestingVoice] = useState(false);
  const [recording, setRecording] = useState(false);
  const [testResult, setTestResult] = useState<TestVoiceResult | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      try {
        recorderRef.current?.stop();
      } catch {
        // Ignore cleanup stop errors.
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const prioritizedModels = useMemo(() => {
    const cached = selectedProvider?.verification.cachedModels ?? [];
    const audioFirst = cached.filter((m) => AUDIO_MODEL_PATTERN.test(m));
    const rest = cached.filter((m) => !AUDIO_MODEL_PATTERN.test(m));
    return { audioFirst, all: [...audioFirst, ...rest] };
  }, [selectedProvider]);

  const externalServices = useMemo(
    () => (voiceState?.services ?? []).filter((svc) => svc.pluginId !== pluginId),
    [voiceState, pluginId],
  );

  const handleActivateSelected = async () => {
    if (!selectedProvider) return;
    const trimmedModel = voiceModel.trim();
    if (!trimmedModel) {
      toast.error("Укажите или выберите модель распознавания речи (STT).");
      return;
    }
    setSaving(true);
    try {
      await onConfigureVoice({
        mode: "service",
        providerId: selectedProvider.id,
        voiceModel: trimmedModel,
        voiceFallbackModels: parseCommaList(voiceFallbackText),
        voiceLanguage,
        voicePrompt: voicePrompt.trim() || null,
        enableProvider: !selectedProvider.enabled ? true : undefined,
      });
      toast.success(
        `Голосовой ввод переключён на ${selectedProvider.displayName} (${trimmedModel}).`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProviderOnly = async () => {
    if (!selectedProvider) return;
    setSaving(true);
    try {
      await onSaveProviderVoiceOnly(selectedProvider.id, {
        voiceModel: voiceModel.trim() || null,
        voiceFallbackModels: parseCommaList(voiceFallbackText),
        voiceLanguage,
        voicePrompt: voicePrompt.trim() || null,
      });
      toast.success(`Настройки голоса для «${selectedProvider.displayName}» сохранены.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSwitchMode = async (
    mode: "automatic" | "off" | "service",
    service?: { pluginId: string; id: string; displayName: string },
  ) => {
    setSaving(true);
    try {
      await onConfigureVoice({
        mode,
        ...(service ? { pluginId: service.pluginId, serviceId: service.id } : {}),
      });
      toast.success(
        mode === "automatic"
          ? "Включён автоматический выбор голосового сервиса в BB."
          : mode === "off"
            ? "Голосовой ввод в BB отключён."
            : `Выбран голосовой сервис: ${service?.displayName ?? service?.id}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshModels = async () => {
    if (!selectedProvider) return;
    setRefreshingModels(true);
    try {
      const res = await onRefreshModels(selectedProvider.id);
      if (res.ok) {
        toast.success(`Загружено моделей: ${res.modelCount}`);
      } else {
        toast.error(res.error ?? "Не удалось получить список моделей");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingModels(false);
    }
  };

  const runVoiceTest = async (audio?: {
    audioBase64: string;
    mimeType: string;
    fileName: string;
  }) => {
    if (!selectedProvider) return;
    const trimmedModel = voiceModel.trim() || selectedProvider.voiceModel || "";
    if (!trimmedModel) {
      toast.error("Сначала укажите STT-модель для проверки.");
      return;
    }
    setTestingVoice(true);
    setTestResult(null);
    try {
      const res = await onTestVoice({
        providerId: selectedProvider.id,
        model: trimmedModel,
        language: voiceLanguage,
        customPrompt: voicePrompt.trim() || null,
        hint: hintInput.trim() || undefined,
        ...(audio ?? {}),
      });
      setTestResult(res);
      if (res.ok) {
        toast.success(`Модель ответила за ${res.latencyMs} мс.`);
      } else {
        toast.error(res.error ?? "Ошибка проверки транскрибации");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingVoice(false);
    }
  };

  const handleToggleMicTest = async () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("Браузер не поддерживает запись с микрофона (используйте загрузку файла или HTTPS).");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const preferredMime =
        ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) ??
        "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onerror = () => {
        setRecording(false);
        stream.getTracks().forEach((t) => t.stop());
        toast.error("Ошибка записи с микрофона.");
      };
      recorder.onstop = async () => {
        setRecording(false);
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const mimeType = recorder.mimeType || preferredMime || "audio/webm";
        const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : "webm";
        const blob = new Blob(chunksRef.current, { type: mimeType });
        chunksRef.current = [];
        if (blob.size === 0) {
          toast.error("Запись пустая.");
          return;
        }
        const buf = await blob.arrayBuffer();
        await runVoiceTest({
          audioBase64: arrayBufferToBase64(buf),
          mimeType,
          fileName: `mic-test.${ext}`,
        });
      };

      recorder.start();
      setRecording(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Не удалось открыть микрофон");
    }
  };

  const handleFilePicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      toast.error("Выберите непустой аудиофайл размером до 10 МБ.");
      return;
    }
    const buf = await file.arrayBuffer();
    await runVoiceTest({
      audioBase64: arrayBufferToBase64(buf),
      mimeType: file.type || "audio/wav",
      fileName: file.name,
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Активный сервис голосового ввода BB
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>
                Сейчас для диктовки и <code className="font-mono">bb voice transcribe</code> выбран:
              </span>
              {activeCustomProvider && (
                <span
                  className="inline-flex h-4 w-4 items-center justify-center rounded border border-border bg-background"
                  style={{ color: resolveThemeTint(activeCustomProvider.iconTint, isDark) }}
                >
                  <BbIcon
                    name={iconRef(pluginId, activeCustomProvider.iconName)}
                    className="h-3 w-3"
                    aria-hidden="true"
                  />
                </span>
              )}
              <span className="font-medium text-foreground">
                {formatSelectionLabel(voiceState, pluginId, providers)}
              </span>
            </p>
          </div>

          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              voiceState?.ffmpegAvailable
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            }`}
          >
            {voiceState?.ffmpegAvailable
              ? "ffmpeg активен: WebM/OGG → 16 кГц WAV"
              : "ffmpeg не найден на PATH"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSwitchMode("automatic")}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              voiceState?.selection.mode === "automatic"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            }`}
          >
            Автоматически в BB
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSwitchMode("off")}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              voiceState?.selection.mode === "off"
                ? "border-destructive bg-destructive/10 text-destructive"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            }`}
          >
            Выключить диктовку
          </button>

          {externalServices.map((svc) => {
            const isSelected =
              voiceState?.selection.mode === "service" &&
              voiceState.selection.pluginId === svc.pluginId &&
              voiceState.selection.serviceId === svc.id;
            return (
              <button
                key={`${svc.pluginId}:${svc.id}`}
                type="button"
                disabled={saving || !svc.ready}
                onClick={() => void handleSwitchMode("service", svc)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  isSelected
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground disabled:opacity-50"
                }`}
              >
                {svc.displayName} ({svc.pluginId})
              </button>
            );
          })}
        </div>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center space-y-2">
          <p className="text-sm font-medium text-foreground">Нет добавленных провайдеров</p>
          <p className="text-xs text-muted-foreground">
            Добавьте провайдер (например, OmniRoute http://127.0.0.1:20128/v1) во вкладке
            «Провайдеры».
          </p>
          <button
            type="button"
            onClick={onOpenProvidersTab}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Перейти к провайдерам
          </button>
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-border bg-card p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Провайдер и транскрибация русской речи
                </h3>
                <p className="text-xs text-muted-foreground">
                  Выберите провайдер, модель распознавания и язык, затем нажмите «Сохранить и
                  активировать».
                </p>
              </div>
              {activeCustomId === selectedProvider?.id && (
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  Активен в BB
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <div className="flex min-w-0 items-end gap-2">
                  {selectedProvider && (
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-background"
                      style={{ color: resolveThemeTint(selectedProvider.iconTint, isDark) }}
                      title={selectedProvider.displayName}
                    >
                      <BbIcon
                        name={iconRef(pluginId, selectedProvider.iconName)}
                        className="h-4 w-4"
                        aria-hidden="true"
                      />
                    </span>
                  )}
                  <FieldSelect
                    label="Провайдер (Custom Providers)"
                    value={selectedProviderId}
                    onChange={setSelectedProviderId}
                    className="min-w-0 flex-1"
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName} {!p.enabled ? "(выключен)" : ""} — {p.baseUrl}
                      </option>
                    ))}
                  </FieldSelect>
                  <button
                    type="button"
                    disabled={refreshingModels || !selectedProvider}
                    onClick={() => void handleRefreshModels()}
                    className="shrink-0 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    {refreshingModels ? "..." : "Модели"}
                  </button>
                </div>
              </div>

              <div className="min-w-0">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Язык транскрибации
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(Object.keys(LANGUAGE_LABELS) as VoiceLanguage[]).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setVoiceLanguage(lang)}
                      className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                        voiceLanguage === lang
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {LANGUAGE_LABELS[lang].title}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {LANGUAGE_LABELS[voiceLanguage].detail}
                </p>
              </div>
            </div>

            <div>
              <FieldInput
                label="Модель распознавания речи (STT)"
                list="custom-providers-voice-models"
                value={voiceModel}
                onChange={setVoiceModel}
                placeholder="Например, whisper-1"
                mono
              />
              <datalist id="custom-providers-voice-models">
                {prioritizedModels.all.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>

              {prioritizedModels.audioFirst.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">Аудио/Omni модели:</span>
                  {prioritizedModels.audioFirst.slice(0, 8).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setVoiceModel(m)}
                      className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        voiceModel.trim() === m
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldInput
                label="Резервные модели (через запятую, необязательно)"
                value={voiceFallbackText}
                onChange={setVoiceFallbackText}
                placeholder="Например, whisper-1, gpt-4o-transcribe"
                className="min-w-0"
                mono
                hint="Используются по порядку при 429 / 502 / 503 / 504 или таймауте."
              />

              <FieldInput
                label="Словарь / подсказка терминов (необязательно)"
                value={voicePrompt}
                onChange={setVoicePrompt}
                placeholder="Например, OmniRoute, BB, TypeScript, Docker"
                className="min-w-0"
                hint="Помогает точнее писать специфические имена и термины в русской речи."
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={saving || !selectedProvider}
                onClick={() => void handleActivateSelected()}
                className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {saving ? "Применение..." : "Сохранить и активировать для голоса"}
              </button>
              <button
                type="button"
                disabled={saving || !selectedProvider}
                onClick={() => void handleSaveProviderOnly()}
                className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                Сохранить без переключения BB
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Тест распознавания речи
              </h3>
              <p className="text-xs text-muted-foreground">
                Проверьте выбранный провайдер и модель вживую с микрофона, файла или быстрым
                тестовым сигналом.
              </p>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <button
                type="button"
                disabled={testingVoice || !selectedProvider}
                onClick={() => void handleToggleMicTest()}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  recording
                    ? "bg-destructive text-destructive-foreground"
                    : "border border-border bg-background text-foreground hover:bg-muted"
                } disabled:opacity-50`}
              >
                {recording ? "Остановить запись и распознать" : "Записать с микрофона"}
              </button>

              <button
                type="button"
                disabled={testingVoice || recording || !selectedProvider}
                onClick={() => fileInputRef.current?.click()}
                className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                Загрузить аудиофайл
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                onChange={(e) => void handleFilePicked(e)}
                className="hidden"
              />

              <button
                type="button"
                disabled={testingVoice || recording || !selectedProvider}
                onClick={() => void runVoiceTest()}
                className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                {testingVoice ? "Проверка..." : "Быстрая проверка эндпоинта (WAV)"}
              </button>

              <FieldInput
                label="Тестовый hint курсора (опц.)"
                value={hintInput}
                onChange={setHintInput}
                className="min-w-[180px] flex-1"
              />
            </div>

            {testResult && (
              <div
                className={`rounded-lg border px-3 py-2.5 text-xs space-y-1 ${
                  testResult.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-destructive/30 bg-destructive/10 text-destructive"
                }`}
              >
                <div className="font-medium">
                  {testResult.ok
                    ? `Успех (${testResult.latencyMs} мс) · Модель: ${testResult.model}`
                    : `Ошибка (${testResult.latencyMs} мс) · Модель: ${testResult.model}`}
                </div>
                {testResult.ok ? (
                  <div className="text-foreground">
                    Транскрипт:{" "}
                    {testResult.transcript ? (
                      <span className="font-medium">«{testResult.transcript}»</span>
                    ) : (
                      <span className="text-muted-foreground">(пустой текст — тишина или без слов)</span>
                    )}
                  </div>
                ) : (
                  <div>{testResult.error}</div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
