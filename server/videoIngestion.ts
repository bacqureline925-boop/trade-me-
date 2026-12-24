import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import type {
  AudiovisualObservation,
  CrossSegmentConflict,
  IngestionJobMetrics,
  IngestionJobStatus,
  IngestionMechanism,
  IngestionMechanismAttempt,
  IngestionSegmentWindow,
  IngestionTokenUsage,
  VideoCapabilitiesReport,
} from '../src/types/trading';

export const PRIMARY_VIDEO_MODEL = 'gemini-helium';
export const OVERVIEW_VIDEO_MODEL = 'gemini-3.5-flash-lite';

export interface VideoChapter {
  start_sec: number;
  end_sec: number;
  topic: string;
}

export interface VideoOverviewResult {
  duration_seconds: number;
  has_spoken_audio: boolean;
  has_chart_demonstrations: boolean;
  title_on_screen?: string;
  chapters: VideoChapter[];
  durationMs: number;
  modelUsed: string;
  usage: IngestionTokenUsage;
}

export interface SegmentRuleItem {
  category: 'entry' | 'exit' | 'risk' | 'avoid' | 'definition' | 'parameter' | 'checklist';
  description: string;
  source_citation: string;
  status: 'EXPLICIT' | 'UNSPECIFIED_EXPLICIT_RULE';
  concept?: string;
  sequence_step?: number;
}

export interface SegmentGoldenExample {
  pair: string;
  timeframe: string;
  date: string;
  entry_price?: string;
  stop_loss?: string;
  take_profit?: string;
  zone_high?: string;
  zone_low?: string;
  notes: string;
  source_citation: string;
}

export interface SegmentVisualStyle {
  element: string;
  label: string;
  color_hex: string;
  line_style: 'solid' | 'dashed' | 'dotted';
  marker_shape: string;
  source_citation: string;
}

export interface SegmentEvidencePayload {
  window: IngestionSegmentWindow;
  segment_summary: string;
  audiovisual_observations: AudiovisualObservation[];
  rules: SegmentRuleItem[];
  golden_examples: SegmentGoldenExample[];
  visual_style: SegmentVisualStyle[];
  unspecified_gaps: string[];
  detected_model_variants: string[];
  durationMs: number;
  attempts: number;
  modelUsed: string;
  interactionId?: string;
  usage: IngestionTokenUsage;
}

export interface ConsolidatedVideoEvidence {
  totalDurationSec: number;
  segmentsPlanned: number;
  segmentsCompleted: number;
  failedSegmentIndices: number[];
  segmentCoveragePct: number;
  completeCoverage: boolean;
  summaries: Array<{ label: string; startSec: number; endSec: number; summary: string }>;
  audiovisual_observations: AudiovisualObservation[];
  rules: SegmentRuleItem[];
  golden_examples: SegmentGoldenExample[];
  visual_style: SegmentVisualStyle[];
  unspecified_gaps: string[];
  detected_model_variants: string[];
  conflicts: CrossSegmentConflict[];
  totalUsage: IngestionTokenUsage;
  totalDurationMs: number;
  apiCalls: number;
}

export interface InteractionCallResult {
  id?: string;
  status: string;
  output_text?: string;
  usage: IngestionTokenUsage;
  durationMs: number;
  attempts: number;
  modelUsed: string;
}

export interface BackgroundInteractionOptions {
  useBackground?: boolean;
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  onStatus?: (status: string, elapsedMs: number) => void;
  fallbackModel?: string;
}

export function emptyTokenUsage(): IngestionTokenUsage {
  return {
    promptTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    videoTokens: 0,
    textTokens: 0,
    totalTokens: 0,
  };
}

export function addTokenUsage(a: IngestionTokenUsage, b: IngestionTokenUsage): IngestionTokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    thoughtTokens: a.thoughtTokens + b.thoughtTokens,
    videoTokens: a.videoTokens + b.videoTokens,
    textTokens: a.textTokens + b.textTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export function extractInteractionUsage(raw: unknown): IngestionTokenUsage {
  const usage = (raw as { usage?: Record<string, unknown> } | null)?.usage;
  if (!usage || typeof usage !== 'object') return emptyTokenUsage();
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const byMod = Array.isArray(usage.input_tokens_by_modality)
    ? (usage.input_tokens_by_modality as Array<{ modality?: string; tokens?: number }>)
    : [];
  const videoTokens = byMod
    .filter((m) => String(m?.modality || '').toLowerCase() === 'video')
    .reduce((acc, m) => acc + num(m?.tokens), 0);
  const textTokens = byMod
    .filter((m) => String(m?.modality || '').toLowerCase() === 'text')
    .reduce((acc, m) => acc + num(m?.tokens), 0);
  const promptTokens = num(usage.total_input_tokens ?? usage.initial_input_tokens);
  const outputTokens = num(usage.total_output_tokens);
  const thoughtTokens = num(usage.total_thought_tokens);
  const totalTokens = num(usage.total_tokens) || promptTokens + outputTokens + thoughtTokens;
  return {
    promptTokens,
    outputTokens,
    thoughtTokens,
    videoTokens,
    textTokens,
    totalTokens,
  };
}

export function formatSecondsMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseTimestampToSeconds(ts: string): number {
  const match = String(ts || '').match(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const hrs = match[1] ? Number(match[1]) : 0;
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  return hrs * 3600 + mins * 60 + secs;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error && (err.name === 'AbortError' || err.message === 'INGESTION_CANCELLED')) {
    return true;
  }
  return /aborted|INGESTION_CANCELLED|cancelled by user/i.test(String(err));
}

export function isTransientIngestionError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number } | null)?.status;
  if (typeof status === 'number' && [408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  return /429|RESOURCE_EXHAUSTED|500|502|503|504|DEADLINE_EXCEEDED|URL_TIMEOUT|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed|temporarily unavailable|TIMEOUT/i.test(
    msg,
  );
}

export function isMediaOutOfRangeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /empty, corrupted, or malformed|start_offset.*exceed|out of range/i.test(msg);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('INGESTION_CANCELLED');
    err.name = 'AbortError';
    throw err;
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error('INGESTION_CANCELLED');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readInstalledSdkVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'node_modules/@google/genai/package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      return parsed.version || 'unknown';
    }
  } catch {
    // ignore read failure
  }
  return 'unknown';
}

export function probeGeminiVideoCapabilities(
  ai?: GoogleGenAI | null,
  extra?: { nativeYouTubeVerified?: boolean; lastProbeError?: string },
): VideoCapabilitiesReport {
  const sdkVersion = readInstalledSdkVersion();
  const major = Number(String(sdkVersion).split('.')[0]);
  const defaultApiVersion = Number.isFinite(major) && major >= 3 ? 'v1' : 'v1beta';
  const apiKey = process.env.GEMINI_API_KEY;
  const apiKeyConfigured = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
  const interactionsObj = ai?.interactions as Record<string, unknown> | undefined;
  const filesObj = ai?.files as Record<string, unknown> | undefined;
  const hasCreate = ai ? typeof interactionsObj?.create === 'function' : true;
  const hasGet = ai ? typeof interactionsObj?.get === 'function' : true;
  const hasCancel = ai ? typeof interactionsObj?.cancel === 'function' : true;
  const hasFiles = ai ? typeof filesObj?.upload === 'function' && typeof filesObj?.get === 'function' : true;

  return {
    sdkPackage: '@google/genai',
    sdkVersion,
    defaultApiVersion,
    primaryModel: PRIMARY_VIDEO_MODEL,
    overviewModel: OVERVIEW_VIDEO_MODEL,
    apiKeyConfigured,
    interactionsCreateSupported: hasCreate,
    interactionsGetSupported: hasGet,
    interactionsCancelSupported: hasCancel,
    interactionsBackgroundSupported: hasCreate && hasGet,
    staticMediaOffsetSegmentationSupported: hasCreate,
    filesApiSupported: hasFiles,
    nativeYouTubeVerified: extra?.nativeYouTubeVerified,
    lastProbeError: extra?.lastProbeError,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Runs a Gemini Interactions API call using `store: true, background: true` + adaptive polling
 * when enabled, supporting server-side cancellation via `ai.interactions.cancel(id)` and
 * bounded exponential backoff retries on transient errors.
 */
export async function createBackgroundInteractionWithPolling(
  ai: GoogleGenAI,
  params: {
    model: string;
    system_instruction?: string;
    input: string | Array<Record<string, unknown>>;
    generation_config?: Record<string, unknown>;
    response_format?: Record<string, unknown>;
    tools?: Array<Record<string, unknown>>;
  },
  opts: BackgroundInteractionOptions = {},
): Promise<InteractionCallResult> {
  const useBackground = opts.useBackground !== false && typeof ai.interactions?.get === 'function';
  const initialPollMs = Math.max(500, opts.pollIntervalMs ?? 2500);
  const maxPollMs = Math.max(initialPollMs, opts.maxPollIntervalMs ?? 6000);
  const timeoutMs = Math.max(5000, opts.timeoutMs ?? 180_000);
  const maxRetries = Math.max(0, Math.min(4, opts.maxRetries ?? 2));
  const retryBaseDelayMs = Math.max(200, opts.retryBaseDelayMs ?? 1500);
  const overallStart = Date.now();
  let totalAttempts = 0;
  let lastErr: unknown;

  const modelQueue = [params.model, opts.fallbackModel]
    .filter((m): m is string => Boolean(m))
    .filter((m, i, arr) => arr.indexOf(m) === i);

  for (const modelName of modelQueue) {
    for (let retry = 0; retry <= maxRetries; retry++) {
      throwIfAborted(opts.signal);
      totalAttempts += 1;
      const attemptStart = Date.now();
      let activeInteractionId: string | undefined;
      let cancelRequested = false;

      const cancelRemote = async () => {
        if (!activeInteractionId || cancelRequested) return;
        cancelRequested = true;
        try {
          const canceller = (ai.interactions as unknown as { cancel?: (id: string) => Promise<unknown> }).cancel;
          if (typeof canceller === 'function') {
            await canceller.call(ai.interactions, activeInteractionId);
          }
        } catch {
          // Best-effort remote cancellation
        }
      };

      const onAbort = () => {
        void cancelRemote();
      };
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const remainingTimeoutMs = Math.max(10_000, timeoutMs - (Date.now() - attemptStart));
        let rawRes: Record<string, unknown>;

        if (useBackground) {
          const submitPromise = ai.interactions.create({
            ...(params as Parameters<GoogleGenAI['interactions']['create']>[0]),
            model: modelName,
            store: true,
            background: true,
            stream: false,
          } as Parameters<GoogleGenAI['interactions']['create']>[0]) as Promise<Record<string, unknown>>;

          rawRes = await Promise.race([
            submitPromise,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`INTERACTION_SUBMIT_TIMEOUT_${Math.min(45_000, remainingTimeoutMs)}ms`)), Math.min(45_000, remainingTimeoutMs)),
            ),
          ]);
          activeInteractionId = typeof rawRes?.id === 'string' ? rawRes.id : undefined;

          let pollDelay = initialPollMs;
          while (
            activeInteractionId &&
            (rawRes?.status === 'in_progress' || rawRes?.status === 'queued' || (!rawRes?.output_text && rawRes?.status !== 'completed' && rawRes?.status !== 'failed' && rawRes?.status !== 'cancelled'))
          ) {
            throwIfAborted(opts.signal);
            const elapsed = Date.now() - attemptStart;
            if (elapsed >= timeoutMs) {
              await cancelRemote();
              throw new Error(`INTERACTION_POLL_TIMEOUT_${timeoutMs}ms`);
            }
            opts.onStatus?.(String(rawRes?.status || 'in_progress'), elapsed);
            await sleepWithAbort(Math.min(pollDelay, timeoutMs - elapsed), opts.signal);
            pollDelay = Math.min(maxPollMs, Math.round(pollDelay * 1.35));
            rawRes = (await ai.interactions.get(activeInteractionId)) as unknown as Record<string, unknown>;
          }
        } else {
          const syncPromise = ai.interactions.create({
            ...(params as Parameters<GoogleGenAI['interactions']['create']>[0]),
            model: modelName,
            store: false,
            stream: false,
          } as Parameters<GoogleGenAI['interactions']['create']>[0]) as Promise<Record<string, unknown>>;
          rawRes = await Promise.race([
            syncPromise,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`INTERACTION_SYNC_TIMEOUT_${timeoutMs}ms`)), timeoutMs),
            ),
          ]);
        }

        const status = String(rawRes?.status || 'completed');
        if (status === 'cancelled') {
          const err = new Error('INGESTION_CANCELLED');
          err.name = 'AbortError';
          throw err;
        }
        if (status === 'failed') {
          const errPayload = rawRes?.error ? JSON.stringify(rawRes.error) : 'Gemini background interaction failed.';
          throw new Error(errPayload);
        }

        const outputText = typeof rawRes?.output_text === 'string' ? rawRes.output_text : undefined;
        return {
          id: activeInteractionId ?? (typeof rawRes?.id === 'string' ? rawRes.id : undefined),
          status,
          output_text: outputText,
          usage: extractInteractionUsage(rawRes),
          durationMs: Date.now() - overallStart,
          attempts: totalAttempts,
          modelUsed: modelName,
        };
      } catch (err) {
        lastErr = err;
        if (isAbortError(err)) {
          await cancelRemote();
          throw err;
        }
        // If background mode is rejected explicitly by an endpoint, retry synchronously once on same model
        const msg = err instanceof Error ? err.message : String(err);
        if (
          useBackground &&
          /background.*(unsupported|not supported|unknown|invalid)|unknown field.*background/i.test(msg) &&
          retry === 0
        ) {
          opts.onStatus?.('fallback_sync', Date.now() - overallStart);
          return createBackgroundInteractionWithPolling(ai, params, {
            ...opts,
            useBackground: false,
            maxRetries: 1,
          });
        }
        if (retry < maxRetries && isTransientIngestionError(err)) {
          const backoffMs = retryBaseDelayMs * Math.pow(2, retry) + Math.floor(Math.random() * 250);
          opts.onStatus?.(`retrying_${retry + 1}`, Date.now() - overallStart);
          await sleepWithAbort(backoffMs, opts.signal);
          continue;
        }
        break;
      } finally {
        opts.signal?.removeEventListener('abort', onAbort);
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'Interaction failed'));
}

const OVERVIEW_SCHEMA = {
  type: 'object',
  properties: {
    duration_mm_ss: { type: 'string' },
    duration_seconds: { type: 'integer' },
    has_spoken_audio: { type: 'boolean' },
    has_chart_demonstrations: { type: 'boolean' },
    title_on_screen: { type: 'string' },
    chapters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start_mm_ss: { type: 'string' },
          end_mm_ss: { type: 'string' },
          topic: { type: 'string' },
        },
        required: ['start_mm_ss', 'end_mm_ss', 'topic'],
      },
    },
  },
  required: ['duration_mm_ss', 'has_spoken_audio', 'has_chart_demonstrations', 'chapters'],
};

const SEGMENT_EVIDENCE_SCHEMA = {
  type: 'object',
  properties: {
    segment_summary: { type: 'string' },
    audiovisual_observations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          timestamp: { type: 'string' },
          spoken: { type: 'string' },
          visual: { type: 'string' },
          relevance: { type: 'string' },
        },
        required: ['timestamp', 'spoken', 'visual'],
      },
    },
    rules: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['entry', 'exit', 'risk', 'avoid', 'definition', 'parameter', 'checklist'],
          },
          description: { type: 'string' },
          source_citation: { type: 'string' },
          status: { type: 'string', enum: ['EXPLICIT', 'UNSPECIFIED_EXPLICIT_RULE'] },
          concept: { type: 'string' },
          sequence_step: { type: 'integer' },
        },
        required: ['category', 'description', 'source_citation', 'status'],
      },
    },
    golden_examples: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          pair: { type: 'string' },
          timeframe: { type: 'string' },
          date: { type: 'string' },
          entry_price: { type: 'string' },
          stop_loss: { type: 'string' },
          take_profit: { type: 'string' },
          zone_high: { type: 'string' },
          zone_low: { type: 'string' },
          notes: { type: 'string' },
          source_citation: { type: 'string' },
        },
        required: ['pair', 'timeframe', 'date', 'notes', 'source_citation'],
      },
    },
    visual_style: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          element: { type: 'string' },
          label: { type: 'string' },
          color_hex: { type: 'string' },
          line_style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
          marker_shape: { type: 'string' },
          source_citation: { type: 'string' },
        },
        required: ['element', 'label', 'color_hex', 'line_style', 'marker_shape', 'source_citation'],
      },
    },
    unspecified_gaps: { type: 'array', items: { type: 'string' } },
    detected_model_variants: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'segment_summary',
    'audiovisual_observations',
    'rules',
    'golden_examples',
    'visual_style',
    'unspecified_gaps',
    'detected_model_variants',
  ],
};

function parseJsonSafe<T>(rawText?: string): T {
  if (!rawText) throw new Error('Model returned an empty response.');
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return JSON.parse(fenced ? fenced[1].trim() : trimmed) as T;
}

/**
 * Probes a video's real duration, audio/chart presence, and chapter structure via native Gemini
 * at low fps (0.1 fps). IMPORTANT: Do NOT pass `mime_type` for YouTube watch URLs — only for
 * direct/Files API uploaded video URIs.
 */
export async function probeVideoOverview(
  ai: GoogleGenAI,
  videoUri: string,
  opts: {
    mimeType?: string;
    fps?: number;
    model?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    useBackground?: boolean;
  } = {},
): Promise<VideoOverviewResult> {
  const videoBlock: Record<string, unknown> = {
    type: 'video',
    uri: videoUri,
    processing: { type: 'static', fps: opts.fps ?? 0.1 },
  };
  if (opts.mimeType) {
    videoBlock.mime_type = opts.mimeType;
  }

  const res = await createBackgroundInteractionWithPolling(
    ai,
    {
      model: opts.model || OVERVIEW_VIDEO_MODEL,
      input: [
        videoBlock,
        {
          type: 'text',
          text: `Inspect this entire video timeline and return JSON with:
- duration_mm_ss: exact total length formatted as "MM:SS" or "HH:MM:SS" (for example "12:41" for 12 minutes 41 seconds)
- duration_seconds: exact total seconds (verify: minutes * 60 + seconds; do NOT concatenate digits!)
- has_spoken_audio: true if spoken narration/explanation is present
- has_chart_demonstrations: true if trading charts or diagrams are shown
- title_on_screen: main visible title if shown
- chapters: ordered chronological chapters [{start_mm_ss, end_mm_ss, topic}] spanning "00:00" to duration_mm_ss.
If you cannot access the video at all, return duration_mm_ss: "00:00", duration_seconds: 0, has_spoken_audio: false, has_chart_demonstrations: false, chapters: [].`,
        },
      ],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: OVERVIEW_SCHEMA,
      },
    },
    {
      useBackground: opts.useBackground ?? false,
      timeoutMs: opts.timeoutMs ?? 90_000,
      maxRetries: 2,
      signal: opts.signal,
      fallbackModel: PRIMARY_VIDEO_MODEL,
    },
  );

  const parsed = parseJsonSafe<{
    duration_mm_ss?: string;
    duration_seconds?: number;
    has_spoken_audio?: boolean;
    has_chart_demonstrations?: boolean;
    title_on_screen?: string;
    chapters?: Array<{ start_mm_ss?: string; end_mm_ss?: string; start_sec?: number; end_sec?: number; topic?: string }>;
  }>(res.output_text);

  // Compute exact duration deterministically from MM:SS / HH:MM:SS first to avoid LLM base-60 typos (e.g. 12:41 -> 1241)
  const parsedFromClock = parsed.duration_mm_ss ? parseTimestampToSeconds(parsed.duration_mm_ss) : Number.MAX_SAFE_INTEGER;
  const durationSec =
    parsedFromClock < Number.MAX_SAFE_INTEGER && parsedFromClock >= 0
      ? parsedFromClock
      : Math.max(0, Math.round(Number(parsed.duration_seconds) || 0));

  const chapters = (Array.isArray(parsed.chapters) ? parsed.chapters : [])
    .map((c) => {
      const sClock = c?.start_mm_ss ? parseTimestampToSeconds(c.start_mm_ss) : Number.MAX_SAFE_INTEGER;
      const eClock = c?.end_mm_ss ? parseTimestampToSeconds(c.end_mm_ss) : Number.MAX_SAFE_INTEGER;
      const rawS = sClock < Number.MAX_SAFE_INTEGER ? sClock : Number(c?.start_sec) || 0;
      const rawE = eClock < Number.MAX_SAFE_INTEGER ? eClock : Number(c?.end_sec) || 0;
      return {
        start_sec: Math.max(0, Math.min(durationSec || rawS, Math.round(rawS))),
        end_sec: Math.max(0, Math.min(durationSec || rawE, Math.round(rawE))),
        topic: String(c?.topic || 'Section').slice(0, 140),
      };
    })
    .filter((c) => c.end_sec > c.start_sec)
    .sort((a, b) => a.start_sec - b.start_sec);

  return {
    duration_seconds: durationSec,
    has_spoken_audio: Boolean(parsed.has_spoken_audio),
    has_chart_demonstrations: Boolean(parsed.has_chart_demonstrations),
    title_on_screen: parsed.title_on_screen ? String(parsed.title_on_screen).slice(0, 180) : undefined,
    chapters,
    durationMs: res.durationMs,
    modelUsed: res.modelUsed,
    usage: res.usage,
  };
}

/**
 * Splits a video of arbitrary length into chronological analysis windows preserving chapter
 * boundaries when helpful and applying overlap so rules spanning boundaries are never severed.
 */
export function segmentTimelineWindows(
  durationSec: number,
  chapters: VideoChapter[] = [],
  opts: { maxWindowSec?: number; minWindowSec?: number; overlapSec?: number; maxSegments?: number } = {},
): IngestionSegmentWindow[] {
  const safeDuration = Math.max(1, Math.round(durationSec));
  const maxWindowSec = Math.max(60, opts.maxWindowSec ?? 360);
  const minWindowSec = Math.max(30, Math.min(maxWindowSec / 2, opts.minWindowSec ?? 90));
  const overlapSec = Math.max(0, Math.min(60, opts.overlapSec ?? 25));
  const maxSegments = Math.max(1, opts.maxSegments ?? 24);

  if (safeDuration <= maxWindowSec + 30) {
    return [
      {
        index: 0,
        startSec: 0,
        endSec: safeDuration,
        overlapFromPrevSec: 0,
        label: `Segment 1 (${formatSecondsMmSs(0)}-${formatSecondsMmSs(safeDuration)})`,
        chapterTopics: chapters.map((c) => c.topic).slice(0, 6),
      },
    ];
  }

  // Prefer natural chapter breakpoints where they stay under maxWindowSec
  const rawRanges: Array<{ startSec: number; endSec: number }> = [];
  const validChapters = chapters
    .filter((c) => c.end_sec > c.start_sec && c.start_sec < safeDuration)
    .map((c) => ({ start_sec: Math.max(0, c.start_sec), end_sec: Math.min(safeDuration, c.end_sec), topic: c.topic }))
    .sort((a, b) => a.start_sec - b.start_sec);

  if (validChapters.length >= 2) {
    let curStart = 0;
    let curEnd = 0;
    for (const ch of validChapters) {
      const chEnd = Math.min(safeDuration, Math.max(curEnd, ch.end_sec));
      if (chEnd - curStart <= maxWindowSec) {
        curEnd = chEnd;
        continue;
      }
      if (curEnd - curStart >= minWindowSec) {
        rawRanges.push({ startSec: curStart, endSec: curEnd });
        curStart = Math.max(0, curEnd - overlapSec);
      }
      // Subdivide any single oversized chapter cleanly
      while (chEnd - curStart > maxWindowSec) {
        const nextEnd = Math.min(safeDuration, curStart + maxWindowSec);
        rawRanges.push({ startSec: curStart, endSec: nextEnd });
        if (nextEnd >= safeDuration) {
          curStart = safeDuration;
          break;
        }
        curStart = Math.max(curStart + 30, nextEnd - overlapSec);
      }
      curEnd = chEnd;
    }
    if (curStart < safeDuration) {
      const tailLen = safeDuration - curStart;
      if (tailLen < minWindowSec && rawRanges.length > 0) {
        const prev = rawRanges[rawRanges.length - 1];
        if (safeDuration - prev.startSec <= maxWindowSec + minWindowSec) {
          prev.endSec = safeDuration;
        } else {
          rawRanges.push({ startSec: curStart, endSec: safeDuration });
        }
      } else {
        rawRanges.push({ startSec: curStart, endSec: safeDuration });
      }
    }
  } else {
    let cursor = 0;
    while (cursor < safeDuration) {
      const end = Math.min(safeDuration, cursor + maxWindowSec);
      rawRanges.push({ startSec: cursor, endSec: end });
      if (end >= safeDuration) break;
      cursor = Math.max(cursor + 30, end - overlapSec);
    }
  }

  // Respect maxSegments cap by merging adjacent windows proportionally if needed (never dropping tail coverage!)
  let merged = rawRanges.slice();
  while (merged.length > maxSegments) {
    const next: Array<{ startSec: number; endSec: number }> = [];
    for (let i = 0; i < merged.length; i += 2) {
      if (i + 1 < merged.length) {
        next.push({ startSec: merged[i].startSec, endSec: merged[i + 1].endSec });
      } else {
        next.push(merged[i]);
      }
    }
    merged = next;
  }

  return merged.map((range, idx) => {
    const prevEnd = idx > 0 ? merged[idx - 1].endSec : 0;
    const overlapFromPrevSec = idx > 0 ? Math.max(0, prevEnd - range.startSec) : 0;
    const topics = validChapters
      .filter((c) => c.end_sec > range.startSec && c.start_sec < range.endSec)
      .map((c) => c.topic)
      .slice(0, 5);
    return {
      index: idx,
      startSec: range.startSec,
      endSec: range.endSec,
      overlapFromPrevSec,
      label: `Segment ${idx + 1} (${formatSecondsMmSs(range.startSec)}-${formatSecondsMmSs(range.endSec)})`,
      chapterTopics: topics,
    };
  });
}

export function computeSegmentCoveragePct(
  totalDurationSec: number,
  completedWindows: Array<{ startSec: number; endSec: number }>,
): number {
  const safeTotal = Math.max(1, totalDurationSec);
  if (completedWindows.length === 0) return 0;
  const sorted = completedWindows
    .map((w) => ({ s: Math.max(0, w.startSec), e: Math.min(safeTotal, w.endSec) }))
    .filter((w) => w.e > w.s)
    .sort((a, b) => a.s - b.s);
  if (sorted.length === 0) return 0;
  let covered = 0;
  let curS = sorted[0].s;
  let curE = sorted[0].e;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].s <= curE) {
      curE = Math.max(curE, sorted[i].e);
    } else {
      covered += curE - curS;
      curS = sorted[i].s;
      curE = sorted[i].e;
    }
  }
  covered += curE - curS;
  return Math.min(100, Math.round((covered / safeTotal) * 100));
}

export async function extractVideoSegmentEvidence(
  ai: GoogleGenAI,
  videoUri: string,
  window: IngestionSegmentWindow,
  opts: {
    mimeType?: string;
    fps?: number;
    model?: string;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
    timeoutMs?: number;
    signal?: AbortSignal;
    onStatus?: (status: string, elapsedMs: number) => void;
    videoTitle?: string;
    userNotes?: string;
  } = {},
): Promise<SegmentEvidencePayload> {
  const fps = opts.fps ?? (window.endSec - window.startSec > 300 ? 0.35 : 0.5);
  const videoBlock: Record<string, unknown> = {
    type: 'video',
    uri: videoUri,
    processing: {
      type: 'static',
      start_offset: `${window.startSec}s`,
      end_offset: `${window.endSec}s`,
      fps,
    },
  };
  if (opts.mimeType) {
    videoBlock.mime_type = opts.mimeType;
  }

  const chapterHint =
    window.chapterTopics.length > 0 ? `Expected topics in this section: ${window.chapterTopics.join('; ')}.` : '';
  const modelName = opts.model || PRIMARY_VIDEO_MODEL;
  const genConfig =
    modelName === 'gemini-helium'
      ? { thinking_level: opts.thinkingLevel ?? 'low' }
      : undefined;

  const res = await createBackgroundInteractionWithPolling(
    ai,
    {
      model: modelName,
      system_instruction:
        'You are a precision audiovisual trading-strategy analyst. Watch AND listen to the specified video segment carefully. Correlate exact spoken quotes with on-screen chart demonstrations, labels, hex colors, zone boundaries, timeframes, entry/SL/TP levels, and rules. Every rule and observation MUST cite an exact MM:SS timestamp inside the segment. Never invent textbook SMC/ICT defaults or missing parameters.',
      input: [
        videoBlock,
        {
          type: 'text',
          text: `Analyze ${window.label}${opts.videoTitle ? ` of "${opts.videoTitle}"` : ''} (${formatSecondsMmSs(window.startSec)} to ${formatSecondsMmSs(window.endSec)}).
${chapterHint}
${opts.userNotes ? `User-supplied supplemental notes: ${opts.userNotes.slice(0, 1500)}\n` : ''}
Extract:
1. segment_summary: concise factual summary of what is taught in this window.
2. audiovisual_observations: 3-8 timestamped entries pairing exact spoken explanation with what is visually shown on the chart (markers, rectangles, BOS/CHoCH, pair, timeframe, arrows, text).
3. rules: every explicit entry, exit, risk, avoid, definition, parameter, or checklist rule taught in this segment (with exact MM:SS source_citation). Mark missing thresholds/formulas as status "UNSPECIFIED_EXPLICIT_RULE".
4. golden_examples: any concrete chart trade example shown on screen (pair, timeframe, date, entry/SL/TP/zone prices, notes, MM:SS source_citation).
5. visual_style: chart indicator colors (hex), line styles, labels, and marker shapes visibly demonstrated.
6. unspecified_gaps: any required trading rule, threshold, lookback, or formula mentioned vaguely without exact definition.
7. detected_model_variants: names of distinct trading models/variants taught here (e.g., "Aggressive Trading Model", "Conservative Trading Model").`,
        },
      ],
      generation_config: genConfig,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SEGMENT_EVIDENCE_SCHEMA,
      },
    },
    {
      useBackground: true,
      timeoutMs: opts.timeoutMs ?? 150_000,
      maxRetries: 2,
      signal: opts.signal,
      onStatus: opts.onStatus,
      fallbackModel: OVERVIEW_VIDEO_MODEL,
    },
  );

  const parsed = parseJsonSafe<Partial<SegmentEvidencePayload>>(res.output_text);

  return {
    window,
    segment_summary: String(parsed.segment_summary || '').slice(0, 1600),
    audiovisual_observations: (Array.isArray(parsed.audiovisual_observations) ? parsed.audiovisual_observations : [])
      .slice(0, 12)
      .map((o) => ({
        timestamp: String(o?.timestamp || formatSecondsMmSs(window.startSec)).slice(0, 40),
        spoken: String(o?.spoken || '').slice(0, 450),
        visual: String(o?.visual || '').slice(0, 450),
        relevance: o?.relevance ? String(o.relevance).slice(0, 200) : undefined,
      })),
    rules: (Array.isArray(parsed.rules) ? parsed.rules : [])
      .slice(0, 32)
      .map((r) => ({
        category: (['entry', 'exit', 'risk', 'avoid', 'definition', 'parameter', 'checklist'].includes(
          String(r?.category || ''),
        )
          ? r.category
          : 'entry') as SegmentRuleItem['category'],
        description: String(r?.description || '').slice(0, 420),
        source_citation: String(r?.source_citation || `Video ${formatSecondsMmSs(window.startSec)}`).slice(0, 120),
        status: (r?.status === 'UNSPECIFIED_EXPLICIT_RULE'
          ? 'UNSPECIFIED_EXPLICIT_RULE'
          : 'EXPLICIT') as SegmentRuleItem['status'],
        concept: r?.concept ? String(r.concept).slice(0, 80) : undefined,
        sequence_step:
          typeof r?.sequence_step === 'number' && Number.isFinite(r.sequence_step)
            ? Math.max(1, Math.min(20, Math.round(r.sequence_step)))
            : undefined,
      }))
      .filter((r) => r.description.length > 0),
    golden_examples: (Array.isArray(parsed.golden_examples) ? parsed.golden_examples : [])
      .slice(0, 8)
      .map((g) => ({
        pair: String(g?.pair || '').slice(0, 40),
        timeframe: String(g?.timeframe || '').slice(0, 20),
        date: String(g?.date || '').slice(0, 40),
        entry_price: g?.entry_price ? String(g.entry_price).slice(0, 32) : undefined,
        stop_loss: g?.stop_loss ? String(g.stop_loss).slice(0, 32) : undefined,
        take_profit: g?.take_profit ? String(g.take_profit).slice(0, 32) : undefined,
        zone_high: g?.zone_high ? String(g.zone_high).slice(0, 32) : undefined,
        zone_low: g?.zone_low ? String(g.zone_low).slice(0, 32) : undefined,
        notes: String(g?.notes || '').slice(0, 420),
        source_citation: String(g?.source_citation || `Video ${formatSecondsMmSs(window.startSec)}`).slice(0, 120),
      })),
    visual_style: (Array.isArray(parsed.visual_style) ? parsed.visual_style : [])
      .slice(0, 10)
      .map((v) => ({
        element: String(v?.element || '').slice(0, 60),
        label: String(v?.label || '').slice(0, 60),
        color_hex: /^#[0-9a-f]{3,8}$/i.test(String(v?.color_hex || '').trim())
          ? String(v.color_hex).trim()
          : '#2962FF',
        line_style: v?.line_style === 'dashed' || v?.line_style === 'dotted' ? v.line_style : 'solid',
        marker_shape: String(v?.marker_shape || 'none').slice(0, 40),
        source_citation: String(v?.source_citation || `Video ${formatSecondsMmSs(window.startSec)}`).slice(0, 120),
      })),
    unspecified_gaps: (Array.isArray(parsed.unspecified_gaps) ? parsed.unspecified_gaps : [])
      .slice(0, 16)
      .map((g) => String(g).slice(0, 280))
      .filter(Boolean),
    detected_model_variants: (Array.isArray(parsed.detected_model_variants) ? parsed.detected_model_variants : [])
      .slice(0, 6)
      .map((m) => String(m).slice(0, 100))
      .filter(Boolean),
    durationMs: res.durationMs,
    attempts: res.attempts,
    modelUsed: res.modelUsed,
    interactionId: res.id,
    usage: res.usage,
  };
}

function normalizeForDedup(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractRrRatios(text: string): string[] {
  const matches = text.match(/\b1\s*:\s*\d+(?:\.\d+)?\b/g) || [];
  return matches.map((m) => m.replace(/\s+/g, ''));
}

/**
 * Pure deterministic consolidation of chronological video segment evidence.
 * Preserves order, deduplicates overlapping rules/definitions, and EXPLICITLY flags
 * contradictions or multiple strategy variants instead of silently overwriting.
 */
export function consolidateSegmentEvidence(
  completedSegments: SegmentEvidencePayload[],
  plannedWindows: IngestionSegmentWindow[],
  totalDurationSec: number,
): ConsolidatedVideoEvidence {
  const ordered = completedSegments.slice().sort((a, b) => a.window.startSec - b.window.startSec);
  const completedIdxSet = new Set(ordered.map((s) => s.window.index));
  const failedSegmentIndices = plannedWindows
    .filter((w) => !completedIdxSet.has(w.index))
    .map((w) => w.index);

  const segmentCoveragePct = computeSegmentCoveragePct(
    totalDurationSec,
    ordered.map((s) => ({ startSec: s.window.startSec, endSec: s.window.endSec })),
  );

  const summaries = ordered.map((s) => ({
    label: s.window.label,
    startSec: s.window.startSec,
    endSec: s.window.endSec,
    summary: s.segment_summary,
  }));

  // Deduplicate audiovisual observations & sort chronologically
  const obsSeen = new Set<string>();
  const audiovisual_observations: AudiovisualObservation[] = [];
  for (const seg of ordered) {
    for (const obs of seg.audiovisual_observations) {
      const key = `${obs.timestamp}|${normalizeForDedup(obs.spoken).slice(0, 60)}|${normalizeForDedup(obs.visual).slice(0, 60)}`;
      if (obsSeen.has(key)) continue;
      obsSeen.add(key);
      audiovisual_observations.push(obs);
    }
  }
  audiovisual_observations.sort(
    (a, b) => parseTimestampToSeconds(a.timestamp) - parseTimestampToSeconds(b.timestamp),
  );

  // Deduplicate rules while keeping EXPLICIT over UNSPECIFIED_EXPLICIT_RULE on duplicates
  const ruleMap = new Map<string, SegmentRuleItem>();
  for (const seg of ordered) {
    for (const rule of seg.rules) {
      const key = `${rule.category}|${normalizeForDedup(rule.description)}`;
      const existing = ruleMap.get(key);
      if (!existing || (existing.status !== 'EXPLICIT' && rule.status === 'EXPLICIT')) {
        ruleMap.set(key, rule);
      }
    }
  }
  const rules = Array.from(ruleMap.values());

  // Deduplicate golden examples
  const exampleSeen = new Set<string>();
  const golden_examples: SegmentGoldenExample[] = [];
  for (const seg of ordered) {
    for (const ex of seg.golden_examples) {
      const key = `${normalizeForDedup(ex.pair)}|${normalizeForDedup(ex.timeframe)}|${normalizeForDedup(ex.entry_price || '')}|${normalizeForDedup(ex.notes).slice(0, 48)}`;
      if (exampleSeen.has(key)) continue;
      exampleSeen.add(key);
      golden_examples.push(ex);
    }
  }

  // Deduplicate visual styles
  const styleSeen = new Set<string>();
  const visual_style: SegmentVisualStyle[] = [];
  for (const seg of ordered) {
    for (const st of seg.visual_style) {
      const key = `${normalizeForDedup(st.element)}|${normalizeForDedup(st.label)}|${st.color_hex.toLowerCase()}`;
      if (styleSeen.has(key)) continue;
      styleSeen.add(key);
      visual_style.push(st);
    }
  }

  // Deduplicate gaps & model variants
  const gapSeen = new Set<string>();
  const unspecified_gaps: string[] = [];
  for (const seg of ordered) {
    for (const g of seg.unspecified_gaps) {
      const key = normalizeForDedup(g);
      if (!key || gapSeen.has(key)) continue;
      gapSeen.add(key);
      unspecified_gaps.push(g);
    }
  }

  const variantSeen = new Set<string>();
  const detected_model_variants: string[] = [];
  for (const seg of ordered) {
    for (const v of seg.detected_model_variants) {
      const key = normalizeForDedup(v);
      if (!key || variantSeen.has(key)) continue;
      variantSeen.add(key);
      detected_model_variants.push(v);
    }
  }

  // Cross-segment contradiction detection (never silently overwrite conflicting rules!)
  const conflicts: CrossSegmentConflict[] = [];
  const conflictSeen = new Set<string>();
  const pushConflict = (c: CrossSegmentConflict) => {
    const k = `${normalizeForDedup(c.topic)}|${c.segmentA}|${c.segmentB}`;
    if (conflictSeen.has(k)) return;
    conflictSeen.add(k);
    conflicts.push(c);
  };

  // 1. Conflicting Risk:Reward ratios across different segments
  const rrObservations: Array<{ rr: string; segLabel: string; citation: string }> = [];
  for (const seg of ordered) {
    for (const r of seg.rules) {
      if (r.category !== 'risk' && r.category !== 'exit' && r.category !== 'parameter') continue;
      for (const rr of extractRrRatios(r.description)) {
        rrObservations.push({ rr, segLabel: seg.window.label, citation: r.source_citation });
      }
    }
  }
  if (rrObservations.length >= 2) {
    const uniqueRr = new Set(rrObservations.map((o) => o.rr));
    if (uniqueRr.size > 1) {
      const first = rrObservations[0];
      const diff = rrObservations.find((o) => o.rr !== first.rr)!;
      pushConflict({
        topic: 'risk_reward_ratio',
        segmentA: `${first.segLabel} (${first.citation})`,
        segmentB: `${diff.segLabel} (${diff.citation})`,
        description: `Different Risk:Reward ratios specified across video sections: ${Array.from(uniqueRr).join(' vs ')}.`,
      });
    }
  }

  // 2. Conflicting Stop-Loss placement rules across different segments
  const slBySeg = ordered.map((seg) => ({
    label: seg.window.label,
    text: seg.rules
      .filter((r) => /\b(stop\s*loss|sl\b|invalidation)\b/i.test(r.description) && r.status === 'EXPLICIT')
      .map((r) => r.description)
      .join(' '),
  }));
  const slStrategies = slBySeg
    .map((s) => {
      const kinds: string[] = [];
      if (/\b(above|below)\s+(?:the\s+)?(?:zone|supply|demand|order block)\b/i.test(s.text)) kinds.push('zone_edge');
      if (/\b(swing\s+high|swing\s+low|structure)\b/i.test(s.text)) kinds.push('swing');
      if (/\b(atr|average true range)\b/i.test(s.text)) kinds.push('atr');
      if (/\b(\d+\s*pips?)\b/i.test(s.text)) kinds.push('fixed_pips');
      return { label: s.label, kinds };
    })
    .filter((s) => s.kinds.length > 0);
  if (slStrategies.length >= 2) {
    const base = slStrategies[0];
    const diff = slStrategies.find((s) => s.kinds.join(',') !== base.kinds.join(','));
    if (diff) {
      pushConflict({
        topic: 'stop_loss_rule',
        segmentA: base.label,
        segmentB: diff.label,
        description: `Stop-loss placement method varies across sections (${base.kinds.join('/')} vs ${diff.kinds.join('/')}). Clarify which execution model applies.`,
      });
    }
  }

  // 3. Multiple distinct trading models detected (e.g., Aggressive vs Conservative)
  if (detected_model_variants.length >= 2) {
    const firstSeg = ordered.find((s) => s.detected_model_variants.length > 0)?.window.label || 'earlier segment';
    const lastSeg = [...ordered].reverse().find((s) => s.detected_model_variants.length > 0)?.window.label || 'later segment';
    pushConflict({
      topic: 'multiple_strategy_models',
      segmentA: firstSeg,
      segmentB: lastSeg,
      description: `Source teaches multiple distinct strategy variants: ${detected_model_variants.join(', ')}. Verify which model should govern automated execution.`,
    });
  }

  // Aggregate usage & timing
  let totalUsage = emptyTokenUsage();
  let totalDurationMs = 0;
  let apiCalls = 0;
  for (const seg of ordered) {
    totalUsage = addTokenUsage(totalUsage, seg.usage);
    totalDurationMs += seg.durationMs;
    apiCalls += seg.attempts;
  }

  return {
    totalDurationSec,
    segmentsPlanned: plannedWindows.length,
    segmentsCompleted: ordered.length,
    failedSegmentIndices,
    segmentCoveragePct,
    completeCoverage: failedSegmentIndices.length === 0 && segmentCoveragePct >= 80,
    summaries,
    audiovisual_observations,
    rules,
    golden_examples,
    visual_style,
    unspecified_gaps,
    detected_model_variants,
    conflicts,
    totalUsage,
    totalDurationMs,
    apiCalls,
  };
}

export function formatConsolidatedEvidenceForCompiler(consolidated: ConsolidatedVideoEvidence): string {
  const sections: string[] = [];
  sections.push(
    `VERIFIED NATIVE VIDEO COVERAGE: ${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} segments (${consolidated.segmentCoveragePct}% of ${formatSecondsMmSs(consolidated.totalDurationSec)}).`,
  );
  if (consolidated.detected_model_variants.length > 0) {
    sections.push(`MODEL VARIANTS TAUGHT: ${consolidated.detected_model_variants.join(' | ')}`);
  }
  if (consolidated.summaries.length > 0) {
    sections.push(
      `=== CHRONOLOGICAL SECTION SUMMARIES ===\n${consolidated.summaries.map((s) => `[${s.label}] ${s.summary}`).join('\n')}`,
    );
  }
  if (consolidated.audiovisual_observations.length > 0) {
    sections.push(
      `=== TIMESTAMPED AUDIOVISUAL OBSERVATIONS (SPOKEN + VISUAL) ===\n${consolidated.audiovisual_observations
        .slice(0, 48)
        .map((o) => `[${o.timestamp}] SPOKEN: "${o.spoken}" | VISUAL: ${o.visual}${o.relevance ? ` (${o.relevance})` : ''}`)
        .join('\n')}`,
    );
  }
  if (consolidated.rules.length > 0) {
    sections.push(
      `=== EXTRACTED RULES & DEFINITIONS ===\n${consolidated.rules
        .map((r) => `- [${r.category.toUpperCase()} | ${r.status} | ${r.source_citation}]${r.sequence_step ? ` (Step ${r.sequence_step})` : ''} ${r.description}`)
        .join('\n')}`,
    );
  }
  if (consolidated.golden_examples.length > 0) {
    sections.push(
      `=== GOLDEN CHART EXAMPLES ===\n${consolidated.golden_examples
        .map((g) => `- ${g.pair} ${g.timeframe} ${g.date} | Entry=${g.entry_price ?? 'n/a'} SL=${g.stop_loss ?? 'n/a'} TP=${g.take_profit ?? 'n/a'} Zone=[${g.zone_low ?? 'n/a'}, ${g.zone_high ?? 'n/a'}] | ${g.notes} (${g.source_citation})`)
        .join('\n')}`,
    );
  }
  if (consolidated.visual_style.length > 0) {
    sections.push(
      `=== VISUAL STYLE OBSERVATIONS ===\n${consolidated.visual_style
        .map((v) => `- ${v.element}: "${v.label}" ${v.color_hex} ${v.line_style} marker=${v.marker_shape} (${v.source_citation})`)
        .join('\n')}`,
    );
  }
  if (consolidated.conflicts.length > 0) {
    sections.push(
      `=== CROSS-SEGMENT CONFLICTS / VARIANTS (FLAG IN unresolved_gaps, DO NOT SILENTLY OVERWRITE) ===\n${consolidated.conflicts
        .map((c) => `- [${c.topic}] ${c.segmentA} vs ${c.segmentB}: ${c.description}`)
        .join('\n')}`,
    );
  }
  if (consolidated.unspecified_gaps.length > 0) {
    sections.push(
      `=== UNSPECIFIED / MISSING DETAILS ===\n${consolidated.unspecified_gaps.map((g) => `- ${g}`).join('\n')}`,
    );
  }
  return sections.join('\n\n');
}

// ============================================================================
// Source Evidence Cache (reuse validated source evidence across agents & calls)
// ============================================================================

interface EvidenceCacheEntry<T = unknown> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt: number;
  hits: number;
  sourceType: string;
}

const EVIDENCE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const EVIDENCE_CACHE_MAX_ENTRIES = 64;
const evidenceCache = new Map<string, EvidenceCacheEntry>();

function resolveIngestionStoreDir(): string {
  if (process.env.INGESTION_STORE_DIR && process.env.INGESTION_STORE_DIR.trim()) {
    const custom = path.resolve(process.env.INGESTION_STORE_DIR.trim());
    try {
      fs.mkdirSync(custom, { recursive: true });
      return custom;
    } catch {
      // fall through
    }
  }
  const durableWorkspaceDir = path.resolve(process.cwd(), '.data', 'ingestion-jobs');
  try {
    fs.mkdirSync(durableWorkspaceDir, { recursive: true });
    return durableWorkspaceDir;
  } catch {
    const fallback = path.join(os.tmpdir(), 'stratview-ingestion-jobs');
    try {
      fs.mkdirSync(fallback, { recursive: true });
    } catch {
      // ignore
    }
    return fallback;
  }
}

let JOBS_DIR = resolveIngestionStoreDir();

function safePathInsideDir(baseDir: string, fileName: string): string | null {
  const safeBase = path.resolve(baseDir);
  const candidate = path.resolve(safeBase, fileName);
  if (!candidate.startsWith(safeBase + path.sep)) return null;
  return candidate;
}

function writeFileAtomically(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some filesystems do not support fsync on tmpfs; rename remains atomic
    }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

function evidenceCacheFilePath(): string {
  return path.join(JOBS_DIR, 'evidence-cache.json');
}

function persistEvidenceCacheToDisk(): void {
  try {
    const entries = Array.from(evidenceCache.entries()).map(([key, val]) => [key, val]);
    writeFileAtomically(evidenceCacheFilePath(), JSON.stringify({ version: 1, entries }));
  } catch {
    // Non-fatal in read-only environments
  }
}

function hydrateEvidenceCacheFromDisk(): void {
  try {
    const file = evidenceCacheFilePath();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      entries?: Array<[string, EvidenceCacheEntry]>;
    };
    const now = Date.now();
    if (!Array.isArray(raw?.entries)) return;
    for (const [k, v] of raw.entries) {
      if (typeof k === 'string' && v && typeof v.expiresAt === 'number' && v.expiresAt > now) {
        evidenceCache.set(k, v);
      }
    }
  } catch {
    // Ignore corrupt cache file on boot
  }
}

export function normalizeSourceCacheKey(
  sourceType: string,
  sourceRef: string,
  textContent?: string,
): string {
  let normalizedRef = String(sourceRef || '').trim().toLowerCase();
  if (sourceType === 'youtube') {
    const match =
      sourceRef.match(/[?&]v=([A-Za-z0-9_-]{6,})/) ||
      sourceRef.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/) ||
      sourceRef.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/);
    if (match?.[1]) {
      normalizedRef = `yt:${match[1]}`;
    }
  }
  const notesHash = textContent?.trim()
    ? createHash('sha256').update(textContent.trim()).digest('hex').slice(0, 12)
    : 'none';
  return `${sourceType}:${normalizedRef}:notes=${notesHash}`;
}

export function getCachedSourceEvidence<T>(key: string): T | null {
  const entry = evidenceCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    evidenceCache.delete(key);
    persistEvidenceCacheToDisk();
    return null;
  }
  entry.hits += 1;
  persistEvidenceCacheToDisk();
  return entry.value as T;
}

export function setCachedSourceEvidence<T>(
  key: string,
  value: T,
  sourceType = 'youtube',
  ttlMs = EVIDENCE_CACHE_TTL_MS,
): void {
  if (evidenceCache.size >= EVIDENCE_CACHE_MAX_ENTRIES) {
    const oldestKey = evidenceCache.keys().next().value;
    if (oldestKey) evidenceCache.delete(oldestKey);
  }
  const now = Date.now();
  evidenceCache.set(key, {
    key,
    value,
    createdAt: now,
    expiresAt: now + ttlMs,
    hits: 0,
    sourceType,
  });
  persistEvidenceCacheToDisk();
}

export function clearSourceEvidenceCache(): void {
  evidenceCache.clear();
  persistEvidenceCacheToDisk();
}

export function getEvidenceCacheStats(ownerId?: string): { entries: number; totalHits: number; keys: string[] } {
  let totalHits = 0;
  const keys: string[] = [];
  for (const [k, entry] of evidenceCache.entries()) {
    if (ownerId && !k.startsWith(`owner=${ownerId}:`) && !k.includes(`:${ownerId}:`)) {
      continue;
    }
    totalHits += entry.hits;
    keys.push(k);
  }
  return {
    entries: ownerId ? keys.length : evidenceCache.size,
    totalHits,
    keys,
  };
}

// ============================================================================
// Disk-Checkpointed Async Ingestion Job Manager
// ============================================================================

export interface IngestionJobCheckpoints {
  overview?: VideoOverviewResult;
  plannedWindows: IngestionSegmentWindow[];
  completedSegments: Record<number, SegmentEvidencePayload>;
  failedSegments: Record<number, string>;
  consolidated?: ConsolidatedVideoEvidence;
  fallbackAttempts: IngestionMechanismAttempt[];
}

export interface IngestionJobRecord<TResult = unknown> {
  id: string;
  ownerId: string;
  idempotencyKey?: string;
  normalizedSourceKey?: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  title?: string;
  textContent?: string;
  status: IngestionJobStatus;
  progressPct: number;
  currentStep: string;
  error?: string;
  checkpoints: IngestionJobCheckpoints;
  metrics: IngestionJobMetrics;
  result?: TResult;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

const IN_FLIGHT_JOB_STATUSES = new Set<IngestionJobStatus>([
  'queued',
  'probing',
  'segmenting',
  'analyzing_segments',
  'consolidating',
  'sanitizing',
]);

const activeJobs = new Map<string, IngestionJobRecord>();
const activeAbortControllers = new Map<string, AbortController>();
const activeJobLocks = new Set<string>();
const activeSegmentLocks = new Set<string>();
const activeIdempotencyIndex = new Map<string, string>(); // `${ownerId}:${idempotencyKey}` -> jobId

function jobFilePath(jobId: string): string | null {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  return safePathInsideDir(JOBS_DIR, `${safeId}.json`);
}

function persistJobCheckpoint(job: IngestionJobRecord): void {
  try {
    const file = jobFilePath(job.id);
    if (!file) return;
    writeFileAtomically(file, JSON.stringify(job));
  } catch {
    // Non-fatal in memory-only environments
  }
}

function loadJobFromDisk(jobId: string): IngestionJobRecord | null {
  try {
    const file = jobFilePath(jobId);
    if (!file || !fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as IngestionJobRecord;
  } catch {
    return null;
  }
}

function indexJobIdempotency(job: IngestionJobRecord): void {
  if (job.idempotencyKey) {
    activeIdempotencyIndex.set(`${job.ownerId}:${job.idempotencyKey}`, job.id);
  }
}

/**
 * Hydrates all durable checkpointed jobs and evidence cache from disk.
 * Automatically marks orphaned in-flight jobs (from a prior process crash/restart)
 * as 'partial' (if completed segments exist) or 'failed' so they can resume cleanly
 * without re-running completed Gemini segment calls!
 */
export function hydrateJobsFromDisk(): { loaded: number; recoveredInterrupted: number } {
  let loaded = 0;
  let recoveredInterrupted = 0;
  try {
    fs.mkdirSync(JOBS_DIR, { recursive: true });
    const files = fs.readdirSync(JOBS_DIR);
    for (const fileName of files) {
      if (!fileName.endsWith('.json') || fileName === 'evidence-cache.json') continue;
      const fullPath = safePathInsideDir(JOBS_DIR, fileName);
      if (!fullPath) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as IngestionJobRecord;
        if (!parsed || typeof parsed.id !== 'string' || typeof parsed.ownerId !== 'string') continue;
        if (IN_FLIGHT_JOB_STATUSES.has(parsed.status) && !activeJobLocks.has(parsed.id)) {
          const completedCount = Object.keys(parsed.checkpoints?.completedSegments || {}).length;
          const plannedCount = parsed.checkpoints?.plannedWindows?.length || 0;
          parsed.status = completedCount > 0 ? 'partial' : 'failed';
          parsed.error = 'Interrupted by server restart — completed checkpoints retained for resumption.';
          parsed.currentStep =
            completedCount > 0
              ? `Recovered after restart (${completedCount}/${plannedCount} segment(s) retained). Ready to resume.`
              : 'Interrupted by server restart before completing any segment. Ready to retry.';
          parsed.updatedAt = new Date().toISOString();
          writeFileAtomically(fullPath, JSON.stringify(parsed));
          recoveredInterrupted += 1;
        }
        activeJobs.set(parsed.id, parsed);
        indexJobIdempotency(parsed);
        loaded += 1;
      } catch {
        // Skip corrupt job file rather than crashing server startup
      }
    }
  } catch {
    // Ignore directory read error in restricted environments
  }
  hydrateEvidenceCacheFromDisk();
  return { loaded, recoveredInterrupted };
}

// Hydrate durable jobs & evidence cache automatically on server boot
hydrateJobsFromDisk();

/**
 * Simulates a full process restart for Acceptance Test (E): clears ALL in-memory
 * maps/locks and re-hydrates jobs & evidence cache purely from durable disk storage.
 */
export function simulateServerRestartForTests(storeDir?: string): { loaded: number; recoveredInterrupted: number } {
  if (storeDir) {
    JOBS_DIR = path.resolve(storeDir);
  }
  activeJobs.clear();
  activeAbortControllers.clear();
  activeJobLocks.clear();
  activeSegmentLocks.clear();
  activeIdempotencyIndex.clear();
  evidenceCache.clear();
  return hydrateJobsFromDisk();
}

export function getIngestionStoreDir(): string {
  return JOBS_DIR;
}

export function isJobExecutionLocked(jobId: string): boolean {
  return activeJobLocks.has(jobId);
}

export function createJobRecord<TResult = unknown>(input: {
  id?: string;
  ownerId: string;
  idempotencyKey?: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  title?: string;
  textContent?: string;
}): IngestionJobRecord<TResult> {
  const now = new Date().toISOString();
  const normalizedSourceKey = normalizeSourceCacheKey(input.sourceType, input.sourceRef, input.textContent);
  const job: IngestionJobRecord<TResult> = {
    id: input.id || `ing-${randomUUID()}`,
    ownerId: input.ownerId,
    idempotencyKey: input.idempotencyKey ? input.idempotencyKey.trim().slice(0, 160) : undefined,
    normalizedSourceKey,
    sourceType: input.sourceType,
    sourceRef: input.sourceRef,
    title: input.title,
    textContent: input.textContent,
    status: 'queued',
    progressPct: 0,
    currentStep: 'Queued for ingestion.',
    checkpoints: {
      plannedWindows: [],
      completedSegments: {},
      failedSegments: {},
      fallbackAttempts: [],
    },
    metrics: {
      durationMs: 0,
      apiCalls: 0,
      retries: 0,
      cacheHits: 0,
      tokens: emptyTokenUsage(),
      mechanismUsed: 'pending',
      segmentDurationsMs: {},
    },
    createdAt: now,
    updatedAt: now,
  };
  activeJobs.set(job.id, job);
  indexJobIdempotency(job);
  persistJobCheckpoint(job);
  return job;
}

/**
 * Finds an existing job matching (ownerId, idempotencyKey) OR an active in-flight job
 * for the exact same (ownerId, normalizedSourceKey) to prevent duplicate concurrent processing.
 */
export function findOrCreateIdempotentJob<TResult = unknown>(input: {
  id?: string;
  ownerId: string;
  idempotencyKey?: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  title?: string;
  textContent?: string;
}): { job: IngestionJobRecord<TResult>; deduplicated: boolean } {
  const cleanIdem = input.idempotencyKey ? input.idempotencyKey.trim().slice(0, 160) : '';
  if (cleanIdem) {
    const existingId = activeIdempotencyIndex.get(`${input.ownerId}:${cleanIdem}`);
    if (existingId) {
      const existing = getIngestionJob<TResult>(existingId, input.ownerId);
      if (existing) return { job: existing, deduplicated: true };
    }
  }
  const normalizedSourceKey = normalizeSourceCacheKey(input.sourceType, input.sourceRef, input.textContent);
  for (const job of activeJobs.values()) {
    if (
      job.ownerId === input.ownerId &&
      job.normalizedSourceKey === normalizedSourceKey &&
      IN_FLIGHT_JOB_STATUSES.has(job.status)
    ) {
      return { job: job as IngestionJobRecord<TResult>, deduplicated: true };
    }
  }
  return {
    job: createJobRecord<TResult>({ ...input, idempotencyKey: cleanIdem || undefined }),
    deduplicated: false,
  };
}

export function getIngestionJob<TResult = unknown>(
  jobId: string,
  ownerId: string,
): IngestionJobRecord<TResult> | null {
  if (!ownerId) return null;
  const job = (activeJobs.get(jobId) || loadJobFromDisk(jobId)) as IngestionJobRecord<TResult> | null;
  if (!job) return null;
  if (job.ownerId !== ownerId) return null;
  activeJobs.set(job.id, job);
  indexJobIdempotency(job);
  return job;
}

export function listIngestionJobs(ownerId: string, limit = 25): IngestionJobRecord[] {
  if (!ownerId) return [];
  const out: IngestionJobRecord[] = [];
  for (const job of activeJobs.values()) {
    if (job.ownerId === ownerId) out.push(job);
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out.slice(0, Math.max(1, Math.min(100, limit)));
}

export function cancelIngestionJob(jobId: string, ownerId: string): IngestionJobRecord | null {
  const job = getIngestionJob(jobId, ownerId);
  if (!job) return null;
  const ctrl = activeAbortControllers.get(job.id);
  if (ctrl && !ctrl.signal.aborted) {
    ctrl.abort();
  }
  if (job.status !== 'completed' && job.status !== 'partial' && job.status !== 'failed') {
    job.status = 'cancelled';
    job.currentStep = 'Cancelled by user. Completed checkpoints retained for resumption.';
    job.updatedAt = new Date().toISOString();
    persistJobCheckpoint(job);
  }
  return job;
}

export interface CloudCheckpointsHydrationInput {
  overview?: VideoOverviewResult;
  plannedWindows?: IngestionSegmentWindow[];
  completedSegments?: SegmentEvidencePayload[];
}

/**
 * Hydrates an IngestionJobRecord from Firestore-persisted checkpoints when a fresh server
 * instance has no local disk state. Preserves existing local checkpoints if already present.
 */
export function hydrateJobFromCloudCheckpoints<TResult>(
  job: IngestionJobRecord<TResult>,
  cloud?: CloudCheckpointsHydrationInput | null,
): IngestionJobRecord<TResult> {
  if (!cloud) return job;
  let changed = false;
  if (!job.checkpoints.overview && cloud.overview && typeof cloud.overview.duration_seconds === 'number') {
    job.checkpoints.overview = cloud.overview;
    changed = true;
  }
  if (
    job.checkpoints.plannedWindows.length === 0 &&
    Array.isArray(cloud.plannedWindows) &&
    cloud.plannedWindows.length > 0
  ) {
    job.checkpoints.plannedWindows = cloud.plannedWindows;
    changed = true;
  }
  if (Array.isArray(cloud.completedSegments)) {
    for (const seg of cloud.completedSegments) {
      const idx = seg?.window?.index;
      if (typeof idx === 'number' && !job.checkpoints.completedSegments[idx]) {
        job.checkpoints.completedSegments[idx] = seg;
        delete job.checkpoints.failedSegments[idx];
        changed = true;
      }
    }
  }
  if (changed) {
    job.updatedAt = new Date().toISOString();
    persistJobCheckpoint(job);
  }
  return job;
}

export interface CheckpointedVideoPipelineCallbacks<TResult> {
  probeOverview: (signal: AbortSignal) => Promise<VideoOverviewResult>;
  analyzeSegment: (window: IngestionSegmentWindow, signal: AbortSignal) => Promise<SegmentEvidencePayload>;
  finalize: (consolidated: ConsolidatedVideoEvidence, overview: VideoOverviewResult, signal: AbortSignal) => Promise<{
    result: TResult;
    usage?: IngestionTokenUsage;
    apiCalls?: number;
    mechanism?: IngestionMechanism;
  }>;
  onProgress?: (job: IngestionJobRecord<TResult>) => void;
  onSegmentCompleted?: (job: IngestionJobRecord<TResult>, segment: SegmentEvidencePayload) => void;
  segmentOpts?: { maxWindowSec?: number; overlapSec?: number; maxSegments?: number };
  concurrency?: number;
}

/**
 * Executes a video ingestion job with full stage checkpointing, resumability, cancellation,
 * partial-evidence retention, and exact metrics tracking.
 * When resumed, skips any already-completed overview or segment checkpoints!
 */
export async function runCheckpointedVideoPipeline<TResult>(
  job: IngestionJobRecord<TResult>,
  callbacks: CheckpointedVideoPipelineCallbacks<TResult>,
): Promise<IngestionJobRecord<TResult>> {
  // Per-job execution lease prevents concurrent duplicate pipeline runs on the same job
  if (activeJobLocks.has(job.id)) {
    return job;
  }
  activeJobLocks.add(job.id);
  const startedAt = Date.now();
  const baseDurationMs = job.metrics.durationMs || 0;
  const ctrl = new AbortController();
  activeAbortControllers.set(job.id, ctrl);

  const emit = () => {
    job.updatedAt = new Date().toISOString();
    job.metrics.durationMs = baseDurationMs + (Date.now() - startedAt);
    persistJobCheckpoint(job);
    callbacks.onProgress?.(job);
  };

  try {
    throwIfAborted(ctrl.signal);

    // Stage 1: Overview probe (skip if checkpointed!)
    if (!job.checkpoints.overview) {
      job.status = 'probing';
      job.progressPct = 8;
      job.currentStep = 'Probing video duration, audio stream, and chapters...';
      emit();

      const overview = await callbacks.probeOverview(ctrl.signal);
      job.checkpoints.overview = overview;
      job.metrics.apiCalls += 1;
      job.metrics.tokens = addTokenUsage(job.metrics.tokens, overview.usage);
      job.checkpoints.fallbackAttempts.push({
        mechanism: 'native_gemini_overview_probe',
        attempted: true,
        succeeded: overview.duration_seconds > 0,
        durationMs: overview.durationMs,
        note: `duration=${overview.duration_seconds}s chapters=${overview.chapters.length} audio=${overview.has_spoken_audio} charts=${overview.has_chart_demonstrations}`,
      });
      emit();
    }

    const overview = job.checkpoints.overview!;
    if (overview.duration_seconds <= 0) {
      throw new Error('Native video probe reported 0s duration — video stream may be inaccessible or private.');
    }

    // Stage 2: Timeline segmentation (skip if checkpointed!)
    if (job.checkpoints.plannedWindows.length === 0) {
      job.status = 'segmenting';
      job.progressPct = 15;
      job.currentStep = 'Segmenting video timeline into chronological audiovisual windows...';
      job.checkpoints.plannedWindows = segmentTimelineWindows(
        overview.duration_seconds,
        overview.chapters,
        callbacks.segmentOpts,
      );
      emit();
    }

    // Stage 3: Per-segment audiovisual extraction (skip already-completed checkpoints & lock per segment!)
    const planned = job.checkpoints.plannedWindows;
    job.status = 'analyzing_segments';
    job.currentStep = `Analyzing ${planned.length} video segment(s)...`;
    emit();

    const pending = planned.filter((w) => !job.checkpoints.completedSegments[w.index]);
    for (const window of pending) {
      throwIfAborted(ctrl.signal);
      const segLockKey = `${job.id}:${window.index}`;
      if (activeSegmentLocks.has(segLockKey) || job.checkpoints.completedSegments[window.index]) {
        continue;
      }
      activeSegmentLocks.add(segLockKey);
      const completedCount = Object.keys(job.checkpoints.completedSegments).length;
      job.progressPct = 15 + Math.round((completedCount / Math.max(1, planned.length)) * 65);
      job.currentStep = `Studying ${window.label} (${completedCount + 1}/${planned.length})...`;
      emit();

      try {
        const seg = await callbacks.analyzeSegment(window, ctrl.signal);
        job.checkpoints.completedSegments[window.index] = seg;
        delete job.checkpoints.failedSegments[window.index];
        job.metrics.apiCalls += seg.attempts;
        job.metrics.retries += Math.max(0, seg.attempts - 1);
        job.metrics.tokens = addTokenUsage(job.metrics.tokens, seg.usage);
        job.metrics.segmentDurationsMs[window.index] = seg.durationMs;
        emit();
        callbacks.onSegmentCompleted?.(job, seg);
      } catch (err) {
        if (isAbortError(err)) {
          throw err;
        }
        // If a trailing window starts past real EOF after earlier segment(s) succeeded, trim phantom tail cleanly
        if (
          window.index > 0 &&
          Object.keys(job.checkpoints.completedSegments).length > 0 &&
          isMediaOutOfRangeError(err)
        ) {
          const prevEnd = Math.max(
            ...Object.values(job.checkpoints.completedSegments).map((s) => {
              const obsMax = Math.max(
                0,
                ...s.audiovisual_observations
                  .map((o) => parseTimestampToSeconds(o.timestamp))
                  .filter((n) => n < Number.MAX_SAFE_INTEGER),
              );
              return Math.max(obsMax, s.window.startSec + 30);
            }),
          );
          const trimmedDuration = Math.min(overview.duration_seconds, Math.max(prevEnd, window.startSec));
          job.checkpoints.plannedWindows = job.checkpoints.plannedWindows.filter((w) => w.index < window.index);
          overview.duration_seconds = trimmedDuration;
          job.checkpoints.fallbackAttempts.push({
            mechanism: 'eof_tail_trim',
            attempted: true,
            succeeded: true,
            durationMs: 0,
            note: `Trimmed phantom trailing segment ${window.label}; inferred real EOF ~${formatSecondsMmSs(trimmedDuration)}`,
          });
          emit();
          break;
        }
        job.checkpoints.failedSegments[window.index] =
          err instanceof Error ? err.message : String(err);
        job.metrics.apiCalls += 1;
        emit();
      } finally {
        activeSegmentLocks.delete(segLockKey);
      }
    }

    const completedList = Object.values(job.checkpoints.completedSegments);
    if (completedList.length === 0) {
      const firstErr = Object.values(job.checkpoints.failedSegments)[0] || 'All video segments failed.';
      throw new Error(firstErr);
    }

    // Stage 4: Cross-segment consolidation
    job.status = 'consolidating';
    job.progressPct = 85;
    job.currentStep = `Consolidating ${completedList.length}/${planned.length} segment(s) chronologically...`;
    emit();

    const consolidated = consolidateSegmentEvidence(
      completedList,
      planned,
      overview.duration_seconds,
    );
    job.checkpoints.consolidated = consolidated;
    emit();

    // Stage 5: Compile & pass through Phase 3A.1 / 3A.1.1 sanitizer + rule ledger + semantic gate
    job.status = 'sanitizing';
    job.progressPct = 92;
    job.currentStep = 'Compiling rules through preservation ledger and semantic completeness gate...';
    emit();

    const finalized = await callbacks.finalize(consolidated, overview, ctrl.signal);
    if (finalized.usage) {
      job.metrics.tokens = addTokenUsage(job.metrics.tokens, finalized.usage);
    }
    job.metrics.apiCalls += finalized.apiCalls ?? 1;
    job.metrics.mechanismUsed = finalized.mechanism ?? 'native_gemini_youtube';
    job.result = finalized.result;

    if (consolidated.failedSegmentIndices.length > 0 || !consolidated.completeCoverage) {
      job.status = 'partial';
      job.progressPct = 100;
      job.currentStep = `Partial completion: ${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} segment(s) (${consolidated.segmentCoveragePct}% coverage). Resume to finish remaining segments.`;
      job.error = `Incomplete segment coverage: failed segment index/indices [${consolidated.failedSegmentIndices.join(', ')}].`;
    } else {
      job.status = 'completed';
      job.progressPct = 100;
      job.currentStep = `Completed full video analysis (${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} segments, ${consolidated.segmentCoveragePct}% coverage).`;
      job.error = undefined;
    }
    job.completedAt = new Date().toISOString();
    emit();
    return job;
  } catch (err) {
    if (isAbortError(err) || ctrl.signal.aborted) {
      job.status = 'cancelled';
      job.currentStep = `Cancelled with ${Object.keys(job.checkpoints.completedSegments).length}/${job.checkpoints.plannedWindows.length} segment(s) checkpointed.`;
      job.error = undefined;
      emit();
      return job;
    }
    job.status = Object.keys(job.checkpoints.completedSegments).length > 0 ? 'partial' : 'failed';
    job.error = err instanceof Error ? err.message : String(err);
    job.currentStep =
      job.status === 'partial'
        ? `Interrupted with partial checkpoints retained (${Object.keys(job.checkpoints.completedSegments).length}/${job.checkpoints.plannedWindows.length} segments).`
        : `Ingestion failed: ${job.error}`;
    emit();
    return job;
  } finally {
    activeAbortControllers.delete(job.id);
    activeJobLocks.delete(job.id);
  }
}

export function startAsyncIngestionJob<TResult>(
  job: IngestionJobRecord<TResult>,
  runner: (job: IngestionJobRecord<TResult>) => Promise<IngestionJobRecord<TResult>>,
): boolean {
  if (activeJobLocks.has(job.id)) {
    return false;
  }
  void runner(job).catch((err) => {
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : String(err);
    job.updatedAt = new Date().toISOString();
    persistJobCheckpoint(job);
  });
  return true;
}

export function deleteJobRecord(jobId: string, ownerId: string): boolean {
  const job = getIngestionJob(jobId, ownerId);
  if (!job) return false;
  cancelIngestionJob(jobId, ownerId);
  activeJobs.delete(jobId);
  if (job.idempotencyKey) {
    activeIdempotencyIndex.delete(`${ownerId}:${job.idempotencyKey}`);
  }
  try {
    const file = jobFilePath(jobId);
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // ignore cleanup failure
  }
  return true;
}
