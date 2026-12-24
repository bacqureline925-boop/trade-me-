import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { GoogleGenAI } from '@google/genai';
import type {
  CompiledStrategySpec,
  EvidenceAccessLevel,
  EvidenceCompletenessGate,
  ExecutableConditionType,
  ExecutableEntryCondition,
  ExecutableIndicatorSpec,
  ExecutableStrategyLogic,
  ExtractedTradingTool,
  MarketAnalysisReport,
  OperationalConceptDefinition,
  ParameterOrigin,
  RulePreservationLedger,
  RulePreservationLedgerEntry,
  RulePreservationStatus,
  SessionStatusSnapshot,
  StrategyEngineType,
  StrategyImplementationSpec,
  StrategyParameterOrigins,
  StrategyVisualSpec,
  Timeframe,
  TradeRationale,
  TradeRecord,
  TradingSessionId,
  TradingSettings,
  TradingStrategy,
} from '../src/types/trading';
import { evaluateSemanticCompleteness, normalizeTimeframeStrict } from '../src/lib/strategyPersistence';
import { findSymbolMeta } from './marketData';
import { buildVisualSpecForStrategy } from './pineInterpreter';
import {
  OVERVIEW_VIDEO_MODEL,
  PRIMARY_VIDEO_MODEL,
  addTokenUsage,
  createBackgroundInteractionWithPolling,
  createJobRecord,
  emptyTokenUsage,
  extractInteractionUsage,
  extractVideoSegmentEvidence,
  formatConsolidatedEvidenceForCompiler,
  getCachedSourceEvidence,
  isAbortError,
  normalizeSourceCacheKey,
  probeGeminiVideoCapabilities,
  probeVideoOverview,
  runCheckpointedVideoPipeline,
  setCachedSourceEvidence,
  type ConsolidatedVideoEvidence,
  type IngestionJobRecord,
  type SegmentEvidencePayload,
  type VideoOverviewResult,
} from './videoIngestion';
import type { IngestionMechanismAttempt, VideoCapabilitiesReport } from '../src/types/trading';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

let cachedAudioAi: GoogleGenAI | null = null;
let cachedAudioKey: string | null = null;

// Dedicated v1beta client for gemini-3.5-transcribe and gemini-3.8-flash-lite-tts
function getAudioGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    );
  }
  if (!cachedAudioAi || cachedAudioKey !== apiKey) {
    cachedAudioKey = apiKey;
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAudioAi;
}

function parseJsonResponse<T>(rawText: string | undefined): T {
  if (!rawText) {
    throw new Error('Model returned an empty response.');
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  return JSON.parse(candidate) as T;
}

function isAllowedYouTubeUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowed = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];
    if (!allowed.includes(host)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractYouTubeVideoId(ytUrl: URL): string | null {
  const host = ytUrl.hostname.toLowerCase();
  if (host === 'youtu.be') {
    return ytUrl.pathname.replace(/^\//, '').split('/')[0] || null;
  }
  const v = ytUrl.searchParams.get('v');
  if (v) return v;
  const shorts = ytUrl.pathname.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/);
  return shorts?.[1] ?? null;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

async function fetchYouTubeOEmbed(ytUrl: URL): Promise<{ title?: string; author_name?: string } | null> {
  const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(ytUrl.toString())}&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(endpoint, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as { title?: string; author_name?: string };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface CapturedVideoFrame {
  label: string;
  mimeType: 'image/jpeg' | 'image/png';
  base64: string;
}

interface YouTubeCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

async function fetchImageAsBase64(url: string, timeoutMs = 4500): Promise<{ mimeType: 'image/jpeg' | 'image/png'; base64: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('image/jpeg') && !ct.includes('image/png') && !ct.includes('image/jpg')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    // Skip YouTube's tiny 120x90 grey placeholder (~1KB) or overly huge payloads
    if (buf.length < 2400 || buf.length > 2_000_000) return null;
    return {
      mimeType: ct.includes('png') ? 'image/png' : 'image/jpeg',
      base64: buf.toString('base64'),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildStoryboardUrlsFromSpec(spec: string): string[] {
  // Format: base_url|w#h#count#cols#rows#interval#name#sigh|...
  const parts = spec.split('|');
  if (parts.length < 2) return [];
  const basePattern = parts[0];
  const levels = parts.slice(1);
  // Prefer level 2 or 1 (larger sprite tiles with sequential frames across the video)
  const targetIdx = levels.length >= 3 ? 2 : levels.length >= 2 ? 1 : 0;
  const levelParts = levels[targetIdx]?.split('#');
  if (!levelParts || levelParts.length < 8) return [];
  const name = levelParts[6] || 'M$M';
  const sigh = levelParts[7] || '';
  const urls: string[] = [];
  for (const sheetIdx of [0, 1]) {
    const resolved = basePattern
      .replace('$L', String(targetIdx))
      .replace('$N', name.replace('$M', String(sheetIdx)))
      .replace('$M', String(sheetIdx));
    const sep = resolved.includes('?') ? '&' : '?';
    urls.push(sigh ? `${resolved}${sep}sigh=${encodeURIComponent(sigh)}` : resolved);
  }
  return urls;
}

async function fetchCaptionText(tracks: YouTubeCaptionTrack[], signal: AbortSignal): Promise<string> {
  if (!Array.isArray(tracks) || tracks.length === 0) return '';
  const preferred =
    tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr') ||
    tracks.find((t) => t.languageCode === 'en') ||
    tracks.find((t) => t.languageCode?.startsWith('en')) ||
    tracks[0];
  if (!preferred?.baseUrl) return '';

  const base = decodeHtmlEntities(
    preferred.baseUrl.replace(/\\u0026/g, '&').replace(/\\\//g, '/'),
  );
  // Try json3 format first (cleaner timestamps & words), then raw XML fallback
  try {
    const jsonUrl = base.includes('fmt=') ? base : `${base}&fmt=json3`;
    const jsonRes = await fetch(jsonUrl, { signal });
    if (jsonRes.ok) {
      const txt = await jsonRes.text();
      if (txt.trim().startsWith('{')) {
        const parsed = JSON.parse(txt) as {
          events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
        };
        const lines: string[] = [];
        for (const ev of parsed.events || []) {
          const phrase = (ev.segs || [])
            .map((s) => s.utf8 || '')
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
          if (phrase && phrase !== '\n') {
            if (typeof ev.tStartMs === 'number') {
              const totalSec = Math.floor(ev.tStartMs / 1000);
              const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
              const ss = String(totalSec % 60).padStart(2, '0');
              lines.push(`[${mm}:${ss}] ${phrase}`);
            } else {
              lines.push(phrase);
            }
          }
        }
        const joined = lines.join(' ').slice(0, 48000);
        if (joined.length >= 40) return joined;
      }
    }
  } catch {
    // fallback to XML below
  }

  try {
    const xmlRes = await fetch(base, { signal });
    if (xmlRes.ok) {
      const xml = await xmlRes.text();
      const textSegments = Array.from(xml.matchAll(/<(?:text|s)[^>]*>([\s\S]*?)<\/(?:text|s)>/g))
        .map((m) => decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      return textSegments.join(' ').slice(0, 48000);
    }
  } catch {
    // optional
  }
  return '';
}

interface YouTubeContextResult {
  title?: string;
  author?: string;
  description?: string;
  transcript?: string;
  chapters?: string[];
  frames: CapturedVideoFrame[];
  hasStoryboard: boolean;
  keyframeCount: number;
  thumbnailOnly: boolean;
}

const TIMESTAMP_CITATION_RE = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/;

function isConcreteCitation(citation?: string): boolean {
  if (!citation) return false;
  const trimmed = citation.trim();
  if (!trimmed) return false;
  if (/^UNSPECIFIED(?:_EXPLICIT_RULE)?$/i.test(trimmed)) return false;
  return true;
}

function collectRuleCitations(raw?: ExtractedKnowledgeOutput | null): string[] {
  const spec = raw?.strategy?.compilerSpec;
  if (!spec) return [];
  const out: string[] = [];
  for (const r of spec.explicit_entry_rules || []) out.push(String(r?.source_citation || ''));
  for (const r of spec.explicit_exit_rules || []) out.push(String(r?.source_citation || ''));
  for (const r of spec.risk_management_rules || []) out.push(String(r?.source_citation || ''));
  for (const r of spec.avoid_conditions || []) out.push(String(r?.source_citation || ''));
  for (const d of spec.operational_definitions || []) out.push(String(d?.source_citation || ''));
  for (const g of spec.golden_examples || []) out.push(String(g?.source_citation || ''));
  return out;
}

interface NativeVideoProfileMeta {
  overview?: VideoOverviewResult;
  consolidated?: ConsolidatedVideoEvidence;
  fallbackAttempts?: IngestionMechanismAttempt[];
  fallbackReason?: string;
  processingDurationMs?: number;
  apiCalls?: number;
  totalTokens?: number;
  fromCache?: boolean;
  ingestionMechanism?: EvidenceCompletenessGate['ingestion_mechanism'];
}

function computeYouTubeEvidenceProfile(
  ytCtx: YouTubeContextResult,
  userNotes: string | undefined,
  parsed: ExtractedKnowledgeOutput | null | undefined,
  directVideoSucceeded: boolean,
  nativeMeta?: NativeVideoProfileMeta,
): EvidenceCompletenessGate {
  const transcriptChars = (ytCtx.transcript || '').trim().length;
  const hasTranscript = transcriptChars >= 180;
  const hasChapters = Boolean(ytCtx.chapters && ytCtx.chapters.length > 0) || Boolean(nativeMeta?.overview?.chapters?.length);
  const hasUserNotes = Boolean(userNotes && userNotes.trim().length >= 80);
  const citations = collectRuleCitations(parsed);
  const concreteCount = citations.filter(isConcreteCitation).length;
  const timestampCount = citations.filter((c) => isConcreteCitation(c) && TIMESTAMP_CITATION_RE.test(c)).length;
  const citationCoveragePct =
    citations.length > 0 ? Math.round((concreteCount / citations.length) * 100) : 0;

  const consolidated = nativeMeta?.consolidated;
  const videoTokensUsed = consolidated?.totalUsage.videoTokens ?? 0;
  const nativeVideoVerified = Boolean(
    directVideoSucceeded &&
      consolidated &&
      videoTokensUsed > 0 &&
      consolidated.segmentsCompleted > 0,
  );
  const fullNativeCoverage = Boolean(nativeVideoVerified && consolidated?.completeCoverage);

  const limitations: string[] = [];
  if (nativeVideoVerified && consolidated && !consolidated.completeCoverage) {
    limitations.push(
      `Only ${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} video segments (${consolidated.segmentCoveragePct}% coverage) completed; failed segments: [${consolidated.failedSegmentIndices.join(', ')}].`,
    );
  }
  if (consolidated?.conflicts?.length) {
    limitations.push(
      `${consolidated.conflicts.length} cross-segment rule conflict(s)/variant(s) detected: ${consolidated.conflicts.map((c) => c.topic).join(', ')}.`,
    );
  }
  if (!nativeVideoVerified && !hasTranscript) {
    limitations.push('Spoken transcript / captions could not be retrieved from YouTube.');
  }
  if (!nativeVideoVerified && !ytCtx.hasStoryboard) {
    limitations.push('Timeline storyboard frames were unavailable from YouTube.');
  }
  if (!nativeVideoVerified && ytCtx.thumbnailOnly) {
    limitations.push('Only the video cover/thumbnail image was retrieved; interior chart frames were inaccessible.');
  } else if (!nativeVideoVerified && ytCtx.frames.length === 0) {
    limitations.push('No video frames or cover images could be retrieved.');
  }
  if (directVideoSucceeded && timestampCount === 0) {
    limitations.push('Direct video analysis produced zero verifiable MM:SS timestamp citations.');
  }
  if (nativeMeta?.fallbackReason) {
    limitations.push(`Native video fallback reason: ${nativeMeta.fallbackReason}`);
  }

  let accessLevel: EvidenceAccessLevel;
  let isComplete = false;
  let verificationNote: string;
  let frameSourceKind: EvidenceCompletenessGate['frame_source_kind'] = 'none';
  let ingestionMechanism: EvidenceCompletenessGate['ingestion_mechanism'] = nativeMeta?.ingestionMechanism;

  if (fullNativeCoverage && timestampCount >= 2) {
    accessLevel = 'full_video_multimodal';
    isComplete = true;
    frameSourceKind = 'native_video_stream';
    ingestionMechanism = ingestionMechanism || 'native_gemini_youtube';
    verificationNote = `Verified native Gemini multimodal video analysis (${consolidated!.segmentsCompleted}/${consolidated!.segmentsPlanned} segments, ${consolidated!.segmentCoveragePct}% coverage, ${videoTokensUsed.toLocaleString()} video tokens, ${timestampCount} timestamped citation(s)).`;
  } else if (nativeVideoVerified && consolidated) {
    accessLevel = 'storyboard_partial';
    isComplete = false;
    frameSourceKind = 'native_video_stream';
    ingestionMechanism = ingestionMechanism || 'native_gemini_youtube';
    verificationNote = `Partial native video analysis (${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} segments, ${consolidated.segmentCoveragePct}% coverage, ${videoTokensUsed.toLocaleString()} video tokens). Resume job or resolve failed segments before treating as complete.`;
  } else if (hasTranscript && (ytCtx.hasStoryboard || ytCtx.keyframeCount >= 1)) {
    accessLevel = 'transcript_and_frames';
    isComplete = citationCoveragePct >= 60;
    frameSourceKind = ytCtx.hasStoryboard ? 'storyboard_mosaic' : 'keyframe';
    ingestionMechanism = ingestionMechanism || 'transcript_and_frames';
    verificationNote = `Extracted from YouTube transcript (${transcriptChars.toLocaleString()} chars) and ${ytCtx.frames.length} captured frame(s)${ytCtx.hasStoryboard ? ' including timeline storyboard sheets' : ''}.`;
  } else if (hasTranscript) {
    accessLevel = 'transcript_only';
    isComplete = false;
    frameSourceKind = ytCtx.frames.length > 0 ? (ytCtx.thumbnailOnly ? 'thumbnail' : 'keyframe') : 'none';
    ingestionMechanism = ingestionMechanism || 'transcript_only';
    verificationNote = `Transcript-only access (${transcriptChars.toLocaleString()} chars). Visual-only chart annotations, hex colors, and on-screen examples may be incomplete.`;
  } else if (ytCtx.hasStoryboard || ytCtx.keyframeCount >= 2) {
    accessLevel = 'storyboard_partial';
    isComplete = false;
    frameSourceKind = ytCtx.hasStoryboard ? 'storyboard_mosaic' : 'keyframe';
    ingestionMechanism = ingestionMechanism || 'storyboard_partial';
    verificationNote = `Partial visual access only (${ytCtx.frames.length} frame(s)${ytCtx.hasStoryboard ? ', storyboard mosaic' : ''}, no spoken transcript). Spoken thresholds and exact rules require verification.`;
  } else if (ytCtx.frames.length > 0 || ytCtx.thumbnailOnly) {
    accessLevel = 'thumbnail_only';
    isComplete = false;
    frameSourceKind = 'thumbnail';
    ingestionMechanism = ingestionMechanism || 'thumbnail_only';
    verificationNote = 'Thumbnail-only access. Full video audio, transcript, and interior chart frames were NOT accessible; extracted output must NOT be treated as a complete strategy.';
  } else {
    accessLevel = 'metadata_only';
    isComplete = false;
    frameSourceKind = 'none';
    ingestionMechanism = ingestionMechanism || 'metadata_only';
    verificationNote = 'Metadata-only access (title/description). Video frames and transcript were unavailable; extracted output must NOT be treated as a complete strategy.';
  }

  if (hasUserNotes && !isComplete && accessLevel !== 'full_video_multimodal') {
    verificationNote += ' User-provided notes/transcript excerpts were included as supplemental evidence.';
  }

  return {
    access_level: accessLevel,
    is_complete: isComplete,
    has_transcript: hasTranscript || Boolean(nativeVideoVerified && nativeMeta?.overview?.has_spoken_audio),
    transcript_chars: transcriptChars,
    has_storyboard: ytCtx.hasStoryboard,
    frame_count: nativeVideoVerified ? consolidated?.audiovisual_observations.length ?? 0 : ytCtx.frames.length,
    keyframe_count: ytCtx.keyframeCount,
    has_chapters: hasChapters,
    has_user_notes: hasUserNotes,
    citation_coverage_pct: citationCoveragePct,
    timestamp_citations_found: timestampCount,
    limitations,
    verification_note: verificationNote,
    ingestion_mechanism: nativeMeta?.fromCache ? 'cache_hit' : ingestionMechanism,
    frame_source_kind: frameSourceKind,
    duration_seconds: nativeMeta?.overview?.duration_seconds ?? consolidated?.totalDurationSec,
    segment_count: consolidated?.segmentsPlanned,
    segments_completed: consolidated?.segmentsCompleted,
    segment_coverage_pct: consolidated?.segmentCoveragePct,
    has_spoken_audio: nativeMeta?.overview?.has_spoken_audio,
    has_chart_demonstrations: nativeMeta?.overview?.has_chart_demonstrations,
    video_tokens_used: videoTokensUsed || undefined,
    audiovisual_observations: consolidated?.audiovisual_observations?.slice(0, 32),
    cross_segment_conflicts: consolidated?.conflicts,
    fallback_reason: nativeMeta?.fallbackReason,
    fallback_attempts: nativeMeta?.fallbackAttempts,
    processing_duration_ms: nativeMeta?.processingDurationMs,
    api_calls: nativeMeta?.apiCalls,
    total_tokens: nativeMeta?.totalTokens,
    from_cache: Boolean(nativeMeta?.fromCache),
  };
}

function computeDocumentEvidenceProfile(
  parsed: ExtractedKnowledgeOutput | null | undefined,
  accessLevel: 'document_full' | 'text_notes',
  sourceChars = 0,
): EvidenceCompletenessGate {
  const citations = collectRuleCitations(parsed);
  const concreteCount = citations.filter(isConcreteCitation).length;
  const citationCoveragePct =
    citations.length > 0 ? Math.round((concreteCount / citations.length) * 100) : 0;

  return {
    access_level: accessLevel,
    is_complete: true,
    has_transcript: accessLevel === 'document_full',
    transcript_chars: sourceChars,
    has_storyboard: false,
    frame_count: 0,
    keyframe_count: 0,
    has_chapters: false,
    has_user_notes: accessLevel === 'text_notes' || sourceChars > 0,
    citation_coverage_pct: citationCoveragePct,
    timestamp_citations_found: 0,
    limitations: [],
    verification_note:
      accessLevel === 'text_notes'
        ? `Extracted from full submitted text notes (${sourceChars.toLocaleString()} chars; ${citationCoveragePct}% rule citation coverage).`
        : `Extracted from full uploaded document (${sourceChars > 0 ? `${sourceChars.toLocaleString()} chars; ` : ''}${citationCoveragePct}% rule citation coverage).`,
  };
}

function evaluateDirectVideoEvidence(
  parsedDirect: ExtractedKnowledgeOutput | null | undefined,
  ytCtx: YouTubeContextResult,
  userNotes?: string,
): { accepted: boolean; reason: string; timestampCitations: number; explicitRuleCount: number } {
  const entryRules = parsedDirect?.strategy?.entryRules || [];
  if (entryRules.length === 0) {
    return { accepted: false, reason: 'No entry rules returned by direct video pass.', timestampCitations: 0, explicitRuleCount: 0 };
  }
  const explicitRules = (parsedDirect?.strategy?.compilerSpec?.explicit_entry_rules || []).filter(
    (r) => r.status === 'EXPLICIT' && isConcreteCitation(r.source_citation),
  );
  const allCitations = collectRuleCitations(parsedDirect);
  const timestampCitations = allCitations.filter(
    (c) => isConcreteCitation(c) && TIMESTAMP_CITATION_RE.test(c),
  ).length;
  const hasRealMediaEvidence =
    (ytCtx.transcript || '').trim().length >= 180 ||
    ytCtx.hasStoryboard ||
    ytCtx.keyframeCount >= 2 ||
    Boolean(userNotes && userNotes.trim().length >= 120);

  // Strict evidence gate: NEVER accept direct output solely because !ytCtx.transcript!
  if (explicitRules.length === 0) {
    return {
      accepted: false,
      reason: 'Zero explicit entry rules carried concrete source citations.',
      timestampCitations,
      explicitRuleCount: 0,
    };
  }
  if (timestampCitations < 2 && !hasRealMediaEvidence) {
    return {
      accepted: false,
      reason: 'Insufficient evidence: no transcript, storyboard, or multi-frame proof and fewer than 2 MM:SS timestamp citations.',
      timestampCitations,
      explicitRuleCount: explicitRules.length,
    };
  }
  if (timestampCitations === 0 && (ytCtx.transcript || '').trim().length < 180) {
    return {
      accepted: false,
      reason: 'Direct video pass returned zero timestamp citations without a corroborating transcript.',
      timestampCitations: 0,
      explicitRuleCount: explicitRules.length,
    };
  }
  return {
    accepted: true,
    reason: `Accepted with ${explicitRules.length} cited explicit rule(s) and ${timestampCitations} timestamp citation(s).`,
    timestampCitations,
    explicitRuleCount: explicitRules.length,
  };
}

async function fetchYouTubeContext(ytUrl: URL): Promise<YouTubeContextResult> {
  const oembed = await fetchYouTubeOEmbed(ytUrl);
  const videoId = extractYouTubeVideoId(ytUrl);
  if (!videoId) {
    return {
      title: oembed?.title,
      author: oembed?.author_name,
      frames: [],
      hasStoryboard: false,
      keyframeCount: 0,
      thumbnailOnly: false,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    let title = oembed?.title;
    let author = oembed?.author_name;
    let description = '';
    let transcript = '';
    let storyboardSpec = '';

    // 1. Try YouTube Innertube Player API for reliable metadata, description, captions, and storyboard screenshots
    try {
      const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        },
        body: JSON.stringify({
          videoId,
          context: {
            client: {
              clientName: 'ANDROID',
              clientVersion: '19.44.38',
              androidSdkVersion: 30,
              hl: 'en',
              gl: 'US',
            },
          },
        }),
      });
      if (playerRes.ok) {
        const playerData = (await playerRes.json()) as {
          videoDetails?: { title?: string; author?: string; shortDescription?: string };
          captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: YouTubeCaptionTrack[] } };
          storyboards?: { playerStoryboardSpecRenderer?: { spec?: string } };
        };
        if (playerData.videoDetails?.title) title = playerData.videoDetails.title;
        if (playerData.videoDetails?.author) author = playerData.videoDetails.author;
        if (playerData.videoDetails?.shortDescription) {
          description = playerData.videoDetails.shortDescription;
        }
        if (playerData.storyboards?.playerStoryboardSpecRenderer?.spec) {
          storyboardSpec = playerData.storyboards.playerStoryboardSpecRenderer.spec;
        }
        const tracks = playerData.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        if (tracks?.length) {
          transcript = await fetchCaptionText(tracks, controller.signal);
        }
      }
    } catch {
      // fall through to watch HTML scrape
    }

    // 2. Fallback / supplement via YouTube Watch HTML if description, transcript, or storyboard is still missing
    if (!description || !transcript || !storyboardSpec) {
      try {
        const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`;
        const res = await fetch(watchUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        });
        if (res.ok) {
          const html = await res.text();
          if (!description) {
            const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
            if (descMatch?.[1]) {
              try {
                description = JSON.parse(`"${descMatch[1]}"`) as string;
              } catch {
                description = descMatch[1].replace(/\\n/g, '\n');
              }
            }
          }
          if (!storyboardSpec) {
            const sbMatch = html.match(/"playerStoryboardSpecRenderer":\{"spec":"((?:\\.|[^"\\])*)"/);
            if (sbMatch?.[1]) {
              try {
                storyboardSpec = JSON.parse(`"${sbMatch[1]}"`) as string;
              } catch {
                storyboardSpec = sbMatch[1];
              }
            }
          }
          if (!transcript) {
            const captionsMatch =
              html.match(/"captionTracks":(\[[\s\S]*?\])\s*,\s*"audioTracks"/) ||
              html.match(/"captionTracks":(\[[\s\S]*?\])\s*}/);
            if (captionsMatch?.[1]) {
              const tracks = JSON.parse(captionsMatch[1]) as YouTubeCaptionTrack[];
              transcript = await fetchCaptionText(tracks, controller.signal);
            }
          }
        }
      } catch {
        // watch HTML optional
      }
    }

    // 3. Extract chapters/timestamps from description
    const chapters = description
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^(?:\d{1,2}:)?\d{1,2}:\d{2}\b/.test(l))
      .slice(0, 25);

    // 4. Capture actual video screenshots: thumbnail + 25%/50%/75% keyframes + storyboard mosaic frames
    const frameCandidates: Array<{ label: string; url: string }> = [
      { label: 'Video cover/title chart frame', url: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg` },
      { label: 'Video keyframe ~25% timestamp', url: `https://i.ytimg.com/vi/${videoId}/1.jpg` },
      { label: 'Video keyframe ~50% timestamp', url: `https://i.ytimg.com/vi/${videoId}/2.jpg` },
      { label: 'Video keyframe ~75% timestamp', url: `https://i.ytimg.com/vi/${videoId}/3.jpg` },
    ];
    if (storyboardSpec) {
      const sbUrls = buildStoryboardUrlsFromSpec(storyboardSpec);
      sbUrls.forEach((sbUrl, idx) => {
        frameCandidates.push({
          label: `Video timeline storyboard mosaic #${idx + 1} (sequential chart screenshots across video)`,
          url: sbUrl,
        });
      });
    }

    const fetchedFrames = await Promise.all(
      frameCandidates.map(async (c) => {
        let img = await fetchImageAsBase64(c.url);
        if (!img && c.url.endsWith('/maxresdefault.jpg')) {
          img = await fetchImageAsBase64(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
        }
        return img ? { label: c.label, mimeType: img.mimeType, base64: img.base64 } : null;
      }),
    );

    const frames = fetchedFrames.filter((f): f is CapturedVideoFrame => f !== null).slice(0, 6);
    const hasStoryboard = frames.some((f) => f.label.toLowerCase().includes('storyboard'));
    const keyframeCount = frames.filter((f) => f.label.toLowerCase().includes('keyframe')).length;
    const thumbnailOnly = frames.length > 0 && !hasStoryboard && keyframeCount === 0;

    return {
      title,
      author,
      description: description.slice(0, 8000),
      transcript,
      chapters,
      frames,
      hasStoryboard,
      keyframeCount,
      thumbnailOnly,
    };
  } catch {
    return {
      title: oembed?.title,
      author: oembed?.author_name,
      frames: [],
      hasStoryboard: false,
      keyframeCount: 0,
      thumbnailOnly: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg);
}

function formatGeminiError(err: unknown): Error {
  if (isQuotaError(err)) {
    return new Error(
      'Gemini API quota limit reached (429). Please wait 30–60 seconds and retry, or select a billing-enabled API key in Settings > Secrets. For YouTube videos, pasting the key rules or transcript notes alongside the link also speeds up analysis.',
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

const serviceModelCooldownUntil = new Map<string, number>();

async function createInteractionWithRetry(
  ai: GoogleGenAI,
  params: {
    model: string;
    system_instruction?: string;
    input: string | Array<Record<string, unknown>>;
    generation_config?: Record<string, unknown>;
    response_format?: Record<string, unknown>;
    tools?: Array<Record<string, unknown>>;
    store?: boolean;
  },
): Promise<{ output_text?: string }> {
  const now = Date.now();
  const candidates = [params.model, 'gemini-3.5-flash-lite'].filter(
    (m, i, arr) => arr.indexOf(m) === i,
  );
  const activeModels = candidates.filter((m) => (serviceModelCooldownUntil.get(m) ?? 0) <= now);
  const modelsToTry = activeModels.length > 0 ? activeModels : candidates;
  let lastErr: unknown;

  for (const modelName of modelsToTry) {
    try {
      const res = await ai.interactions.create({
        ...(params as Parameters<GoogleGenAI['interactions']['create']>[0]),
        model: modelName,
        stream: false,
      } as Parameters<GoogleGenAI['interactions']['create']>[0]);
      return res as { output_text?: string };
    } catch (err) {
      lastErr = err;
      if (isQuotaError(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        const cooldownMs = /per day|daily/i.test(msg) ? 30 * 60_000 : 3 * 60_000;
        serviceModelCooldownUntil.set(modelName, Date.now() + cooldownMs);
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      throw err;
    }
  }
  throw formatGeminiError(lastErr);
}

export interface AnalyzeKnowledgeInput {
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  title?: string;
  sourceRef: string;
  textContent?: string;
  pdfBase64?: string;
  fileBase64?: string;
  fileMimeType?: string;
  fileName?: string;
  filePath?: string;
  fileSizeBytes?: number;
  onProgress?: (step: string) => void;
  onJobCheckpoint?: (
    job: IngestionJobRecord<ExtractedKnowledgeOutput>,
    newlyCompletedSegment?: SegmentEvidencePayload,
  ) => void;
  signal?: AbortSignal;
  bypassCache?: boolean;
  ownerId?: string;
  jobRecord?: IngestionJobRecord<ExtractedKnowledgeOutput>;
  maxSegmentSec?: number;
  overlapSec?: number;
}

const INLINE_BINARY_MAX_BYTES = 10 * 1024 * 1024; // 10 MB inline fast-path; larger files use Gemini Files API
const INLINE_TEXT_MAX_CHARS = 180_000; // ~180k chars inline; larger books upload as text/plain via Files API

interface GeminiUploadedFileRef {
  name: string;
  uri: string;
  mimeType: string;
}

async function uploadAndWaitForGeminiFile(
  ai: GoogleGenAI,
  filePath: string,
  mimeType: string,
  displayName: string,
  onProgress?: (step: string) => void,
): Promise<GeminiUploadedFileRef> {
  onProgress?.(`Uploading ${displayName} for full-document analysis...`);
  const uploaded = await ai.files.upload({
    file: filePath,
    config: {
      mimeType: mimeType || 'application/octet-stream',
      displayName: displayName.slice(0, 120),
    },
  });
  if (!uploaded?.name || !uploaded?.uri) {
    throw new Error('File upload service did not return a valid file reference.');
  }

  let current = uploaded;
  const maxWaitMs = 5 * 60 * 1000;
  const startedAt = Date.now();
  while (current.state === 'PROCESSING') {
    if (Date.now() - startedAt > maxWaitMs) {
      throw new Error(`Timed out waiting for "${displayName}" to finish processing.`);
    }
    onProgress?.(`Processing ${displayName} for deep reading...`);
    await new Promise((r) => setTimeout(r, 2500));
    current = await ai.files.get({ name: uploaded.name });
  }
  if (current.state === 'FAILED') {
    throw new Error(`Processing failed for "${displayName}".`);
  }

  return {
    name: current.name || uploaded.name,
    uri: current.uri || uploaded.uri,
    mimeType: current.mimeType || mimeType || 'application/octet-stream',
  };
}

async function deleteGeminiFileQuietly(ai: GoogleGenAI, name: string | null): Promise<void> {
  if (!name) return;
  try {
    await ai.files.delete({ name });
  } catch {
    // ignore cleanup failures
  }
}

async function runTextOrLargeBookExtraction(
  ai: GoogleGenAI,
  systemInstruction: string,
  fileLabel: string,
  mimeLabel: string,
  fullText: string,
  onProgress?: (step: string) => void,
): Promise<ExtractedKnowledgeOutput> {
  if (fullText.length <= INLINE_TEXT_MAX_CHARS) {
    const interaction = await createInteractionWithRetry(ai, {
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: `Source Document: ${fileLabel} (${mimeLabel})
Content:
${fullText}

Familiarize yourself thoroughly with the entire document first. Extract the EXACT trading concepts, step-by-step rules, confluences, SL/TP, sessions, and timeframes verbatim into structured JSON. Do NOT paraphrase away rules or invent moving averages/indicators not present in the document.`,
      generation_config: {
        thinking_level: 'high',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
      },
      store: false,
    });
    const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
    const accessLevel = mimeLabel === 'notes' ? 'text_notes' : 'document_full';
    return sanitizeExtractedOutput(parsed, fileLabel, undefined, {
      accessLevel,
      sourceChars: fullText.length,
    });
  }

  const tempTxtPath = path.join(os.tmpdir(), `stratview-text-${randomUUID()}.txt`);
  let uploadedRef: GeminiUploadedFileRef | null = null;
  try {
    fs.writeFileSync(tempTxtPath, fullText, 'utf8');
    uploadedRef = await uploadAndWaitForGeminiFile(ai, tempTxtPath, 'text/plain', `${fileLabel}.txt`, onProgress);
    const interaction = await createInteractionWithRetry(ai, {
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: [
        {
          type: 'document',
          mime_type: 'text/plain',
          uri: uploadedRef.uri,
        },
        {
          type: 'text',
          text: `Read this entire trading document (${fileLabel}, ${fullText.length.toLocaleString()} characters) thoroughly. Extract its EXACT trading concepts, step-by-step entry/exit sequence, confluences, invalidation/SL, TP/RR, sessions, and timeframes verbatim into structured JSON with exact source citations. Do NOT invent moving averages or indicators not present in the document.`,
        },
      ],
      generation_config: {
        thinking_level: 'high',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
      },
      store: false,
    });
    const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
    const accessLevel = mimeLabel === 'notes' ? 'text_notes' : 'document_full';
    return sanitizeExtractedOutput(parsed, fileLabel, undefined, {
      accessLevel,
      sourceChars: fullText.length,
    });
  } finally {
    await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
    fs.unlink(tempTxtPath, () => {});
  }
}

function stripDataUrlPrefix(input: string): { mime?: string; data: string } {
  const match = input.match(/^data:([^;,]+)(?:;[^,]*)?,([\s\S]*)$/);
  if (match) {
    return { mime: match[1].toLowerCase(), data: match[2].trim() };
  }
  return { data: input.trim() };
}

function cleanXmlTextPreserveParagraphs(xml: string): string {
  return decodeHtmlEntities(
    xml
      .replace(/<\/(?:w:p|a:p|p|div|li|tr|si|h[1-6])>/gi, '\n')
      .replace(/<(?:w:br|br|w:tab)\b[^>]*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractTextFromZipOfficeBuffer(buf: Buffer): string {
  // Check PKZIP magic bytes
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) return '';

  // Locate End of Central Directory (0x06054b50) near end of file
  let eocdOffset = -1;
  const searchStart = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return '';

  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buf.length) return '';

  const extractedEntries: Array<{ name: string; text: string }> = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (cursor + 46 <= cdEnd) {
    if (
      buf[cursor] !== 0x50 ||
      buf[cursor + 1] !== 0x4b ||
      buf[cursor + 2] !== 0x01 ||
      buf[cursor + 3] !== 0x02
    ) {
      break;
    }
    const compression = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const entryName = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const isReadableEntry =
      /(?:^word\/(?:document|header\d*|footer\d*|footnotes)\.xml$|^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$|^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$|^content\.xml$|\.(?:xhtml|html?|txt|md)$)/i.test(
        entryName,
      );
    if (!isReadableEntry) continue;
    if (localOffset + 30 > buf.length) continue;
    if (
      buf[localOffset] !== 0x50 ||
      buf[localOffset + 1] !== 0x4b ||
      buf[localOffset + 2] !== 0x03 ||
      buf[localOffset + 3] !== 0x04
    ) {
      continue;
    }

    const lfhNameLen = buf.readUInt16LE(localOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = Math.min(buf.length, dataStart + compressedSize);
    if (dataEnd <= dataStart) continue;

    try {
      const slice = buf.subarray(dataStart, dataEnd);
      const rawContent =
        compression === 0 ? slice : compression === 8 ? inflateRawSync(slice) : null;
      if (!rawContent) continue;
      const cleaned = cleanXmlTextPreserveParagraphs(rawContent.toString('utf8'));
      if (cleaned) extractedEntries.push({ name: entryName, text: cleaned });
    } catch {
      // skip corrupt zip entry
    }
  }

  extractedEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return extractedEntries
    .map((e) => `[${e.name}]\n${e.text}`)
    .join('\n\n');
}

function extractReadableTextFromBuffer(buf: Buffer): string {
  // 1. Decompress Office / EPUB / ODT ZIP XML files properly (.docx, .pptx, .xlsx, .epub, .odt)
  const zipText = extractTextFromZipOfficeBuffer(buf);
  if (zipText.length >= 40) {
    return zipText;
  }

  // 2. Plain UTF-8 / legacy doc fallback
  const utf8 = buf.toString('utf8');
  const cleanedXml = cleanXmlTextPreserveParagraphs(utf8).replace(/[^\x20-\x7E\n\r\t]/g, ' ');
  if (cleanedXml.length >= 60) {
    return cleanedXml;
  }
  const asciiMatches = utf8.match(/[A-Za-z0-9.,:;!?()/%$\-+'"\s]{8,}/g);
  return (asciiMatches ? asciiMatches.join(' ') : '').replace(/\s{2,}/g, ' ').trim();
}

export interface ExtractedKnowledgeOutput {
  document: {
    title: string;
    summary: string;
    concepts: string[];
    indicators: string[];
    rulesSummary: string;
  };
  strategy: {
    name: string;
    methodology: string;
    timeframe: Timeframe;
    preferredSymbols: string[];
    preferredSessions: TradingSessionId[];
    engineType: StrategyEngineType;
    params: {
      fastPeriod: number;
      slowPeriod: number;
      rsiPeriod: number;
      rsiOverbought: number;
      rsiOversold: number;
      stopLossAtrMult: number;
      takeProfitRr: number;
      riskPerTradePct: number;
    };
    entryRules: string[];
    exitRules: string[];
    description: string;
    visualSpec?: StrategyVisualSpec;
    compilerSpec?: CompiledStrategySpec;
  };
}

const KNOWLEDGE_EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    document: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        concepts: { type: 'array', items: { type: 'string' } },
        indicators: { type: 'array', items: { type: 'string' } },
        rulesSummary: { type: 'string' },
      },
      required: ['title', 'summary', 'concepts', 'indicators', 'rulesSummary'],
    },
    strategy: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        methodology: { type: 'string' },
        timeframe: {
          type: 'string',
          enum: ['1m', '2m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M', '3M', '6M', '12M'],
        },
        preferredSymbols: { type: 'array', items: { type: 'string' } },
        preferredSessions: {
          type: 'array',
          items: { type: 'string', enum: ['asian', 'london', 'new_york'] },
        },
        engineType: {
          type: 'string',
          enum: [
            'price_action',
            'ema_crossover',
            'rsi_reversion',
            'macd_trend',
            'bollinger_breakout',
            'vwap_pullback',
            'session_breakout',
          ],
        },
        params: {
          type: 'object',
          properties: {
            fastPeriod: { type: 'integer' },
            slowPeriod: { type: 'integer' },
            rsiPeriod: { type: 'integer' },
            rsiOverbought: { type: 'number' },
            rsiOversold: { type: 'number' },
            stopLossAtrMult: { type: 'number' },
            takeProfitRr: { type: 'number' },
            riskPerTradePct: { type: 'number' },
          },
          required: [
            'fastPeriod',
            'slowPeriod',
            'rsiPeriod',
            'rsiOverbought',
            'rsiOversold',
            'stopLossAtrMult',
            'takeProfitRr',
            'riskPerTradePct',
          ],
        },
        entryRules: { type: 'array', items: { type: 'string' } },
        exitRules: { type: 'array', items: { type: 'string' } },
        description: { type: 'string' },
        compilerSpec: {
          type: 'object',
          properties: {
            explicit_entry_rules: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  description: { type: 'string' },
                  source_citation: { type: 'string' },
                  status: { type: 'string', enum: ['EXPLICIT', 'UNSPECIFIED_EXPLICIT_RULE'] },
                },
                required: ['id', 'description', 'source_citation', 'status'],
              },
            },
            explicit_exit_rules: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  description: { type: 'string' },
                  source_citation: { type: 'string' },
                  status: { type: 'string', enum: ['EXPLICIT', 'UNSPECIFIED_EXPLICIT_RULE'] },
                },
                required: ['id', 'description', 'source_citation', 'status'],
              },
            },
            risk_management_rules: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  description: { type: 'string' },
                  source_citation: { type: 'string' },
                  status: { type: 'string', enum: ['EXPLICIT', 'UNSPECIFIED_EXPLICIT_RULE'] },
                },
                required: ['id', 'description', 'source_citation', 'status'],
              },
            },
            avoid_conditions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  description: { type: 'string' },
                  source_citation: { type: 'string' },
                  status: { type: 'string', enum: ['EXPLICIT', 'UNSPECIFIED_EXPLICIT_RULE'] },
                },
                required: ['id', 'description', 'source_citation', 'status'],
              },
            },
            pre_entry_checklist: { type: 'array', items: { type: 'string' } },
            risk_reward_ratio: { type: 'string' },
            unspecified_rules: { type: 'array', items: { type: 'string' } },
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
            executable_logic: {
              type: 'object',
              properties: {
                direction: { type: 'string', enum: ['both', 'long_only', 'short_only'] },
                execution_mode: { type: 'string', enum: ['all_conditions', 'ordered_sequence'] },
                session_filter: {
                  type: 'array',
                  items: { type: 'string', enum: ['asian', 'london', 'new_york'] },
                },
                htf_timeframe: { type: 'string', enum: ['1h', '4h', '1d', '1w'] },
                indicators: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      type: { type: 'string', enum: ['ema', 'sma', 'bb', 'rsi', 'macd', 'vwap', 'stoch', 'supertrend', 'atr'] },
                      period: { type: 'integer' },
                      label: { type: 'string' },
                      color_hex: { type: 'string' },
                      source_citation: { type: 'string' },
                    },
                    required: ['type', 'period', 'source_citation'],
                  },
                },
                long_conditions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      type: {
                        type: 'string',
                        enum: [
                          'liquidity_sweep_low', 'liquidity_sweep_high',
                          'bos_bull', 'bos_bear', 'choch_bull', 'choch_bear',
                          'fvg_retest_bull', 'fvg_retest_bear',
                          'order_block_retest_bull', 'order_block_retest_bear',
                          'supply_zone_touch', 'demand_zone_touch',
                          'sr_level_bounce_bull', 'sr_level_bounce_bear',
                          'fib_retracement_bull', 'fib_retracement_bear',
                          'trendline_bounce_bull', 'trendline_bounce_bear',
                          'trendline_break_up', 'trendline_break_down',
                          'engulfing_bull', 'engulfing_bear',
                          'pin_bar_bull', 'pin_bar_bear',
                          'inside_bar_break_up', 'inside_bar_break_down',
                          'displacement_candle_bull', 'displacement_candle_bear',
                          'trend_structure_bull', 'trend_structure_bear',
                          'ema_cross_up', 'ema_cross_down', 'price_above_ema', 'price_below_ema',
                          'sma_cross_up', 'sma_cross_down', 'price_above_sma', 'price_below_sma',
                          'price_above_vwap', 'price_below_vwap',
                          'rsi_cross_above', 'rsi_cross_below', 'rsi_above', 'rsi_below',
                          'macd_cross_up', 'macd_cross_down',
                          'stoch_cross_up', 'stoch_cross_down', 'stoch_oversold', 'stoch_overbought',
                          'supertrend_bull', 'supertrend_bear',
                          'bb_break_up', 'bb_break_down', 'bb_touch_low', 'bb_touch_high',
                          'session_range_break_up', 'session_range_break_down',
                          'session_high_sweep', 'session_low_sweep',
                          'volume_spike',
                        ],
                      },
                      label: { type: 'string' },
                      source_citation: { type: 'string' },
                      lookback: { type: 'integer' },
                      recent_window: { type: 'integer' },
                      period: { type: 'integer' },
                      fast: { type: 'integer' },
                      slow: { type: 'integer' },
                      signal: { type: 'integer' },
                      level: { type: 'number' },
                      std: { type: 'number' },
                      min_body_pct: { type: 'number' },
                      wick_ratio: { type: 'number' },
                      entry_pct: { type: 'number' },
                      tf: { type: 'string', enum: ['current', '1h', '4h', '1d', '1w'] },
                      session: { type: 'string', enum: ['asian', 'london', 'new_york'] },
                      zone_source: { type: 'string', enum: ['pivot_base', 'order_block', 'fvg'] },
                      zone_buffer_atr: { type: 'number' },
                      impulse_atr_mult: { type: 'number' },
                      pivot_len: { type: 'integer' },
                      session_window: { type: 'string' },
                      session_tz: { type: 'string' },
                      touch_tolerance_atr: { type: 'number' },
                    },
                    required: ['type', 'label', 'source_citation'],
                  },
                },
                short_conditions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      type: {
                        type: 'string',
                        enum: [
                          'liquidity_sweep_low', 'liquidity_sweep_high',
                          'bos_bull', 'bos_bear', 'choch_bull', 'choch_bear',
                          'fvg_retest_bull', 'fvg_retest_bear',
                          'order_block_retest_bull', 'order_block_retest_bear',
                          'supply_zone_touch', 'demand_zone_touch',
                          'sr_level_bounce_bull', 'sr_level_bounce_bear',
                          'fib_retracement_bull', 'fib_retracement_bear',
                          'trendline_bounce_bull', 'trendline_bounce_bear',
                          'trendline_break_up', 'trendline_break_down',
                          'engulfing_bull', 'engulfing_bear',
                          'pin_bar_bull', 'pin_bar_bear',
                          'inside_bar_break_up', 'inside_bar_break_down',
                          'displacement_candle_bull', 'displacement_candle_bear',
                          'trend_structure_bull', 'trend_structure_bear',
                          'ema_cross_up', 'ema_cross_down', 'price_above_ema', 'price_below_ema',
                          'sma_cross_up', 'sma_cross_down', 'price_above_sma', 'price_below_sma',
                          'price_above_vwap', 'price_below_vwap',
                          'rsi_cross_above', 'rsi_cross_below', 'rsi_above', 'rsi_below',
                          'macd_cross_up', 'macd_cross_down',
                          'stoch_cross_up', 'stoch_cross_down', 'stoch_oversold', 'stoch_overbought',
                          'supertrend_bull', 'supertrend_bear',
                          'bb_break_up', 'bb_break_down', 'bb_touch_low', 'bb_touch_high',
                          'session_range_break_up', 'session_range_break_down',
                          'session_high_sweep', 'session_low_sweep',
                          'volume_spike',
                        ],
                      },
                      label: { type: 'string' },
                      source_citation: { type: 'string' },
                      lookback: { type: 'integer' },
                      recent_window: { type: 'integer' },
                      period: { type: 'integer' },
                      fast: { type: 'integer' },
                      slow: { type: 'integer' },
                      signal: { type: 'integer' },
                      level: { type: 'number' },
                      std: { type: 'number' },
                      min_body_pct: { type: 'number' },
                      wick_ratio: { type: 'number' },
                      entry_pct: { type: 'number' },
                      tf: { type: 'string', enum: ['current', '1h', '4h', '1d', '1w'] },
                      session: { type: 'string', enum: ['asian', 'london', 'new_york'] },
                      zone_source: { type: 'string', enum: ['pivot_base', 'order_block', 'fvg'] },
                      zone_buffer_atr: { type: 'number' },
                      impulse_atr_mult: { type: 'number' },
                      pivot_len: { type: 'integer' },
                      session_window: { type: 'string' },
                      session_tz: { type: 'string' },
                      touch_tolerance_atr: { type: 'number' },
                    },
                    required: ['type', 'label', 'source_citation'],
                  },
                },
                stop_loss_rule: {
                  type: 'object',
                  properties: {
                    mode: {
                      type: 'string',
                      enum: ['sweep_wick', 'swing_low_high', 'zone_edge', 'prev_candle', 'atr_multiple', 'fixed_pct'],
                    },
                    value: { type: 'number' },
                    lookback: { type: 'integer' },
                    zone_source: { type: 'string', enum: ['pivot_base', 'order_block', 'fvg'] },
                    zone_buffer_atr: { type: 'number' },
                    description: { type: 'string' },
                    source_citation: { type: 'string' },
                  },
                  required: ['mode', 'value', 'description', 'source_citation'],
                },
                take_profit_rule: {
                  type: 'object',
                  properties: {
                    mode: {
                      type: 'string',
                      enum: ['fixed_rr', 'opposing_swing', 'opposing_zone', 'session_extreme', 'atr_multiple', 'fixed_pct'],
                    },
                    value: { type: 'number' },
                    zone_source: { type: 'string', enum: ['pivot_base', 'order_block', 'fvg'] },
                    session_window: { type: 'string' },
                    session_tz: { type: 'string' },
                    description: { type: 'string' },
                    source_citation: { type: 'string' },
                  },
                  required: ['mode', 'value', 'description', 'source_citation'],
                },
                fidelity_status: {
                  type: 'string',
                  enum: ['EXACT_COMPILED', 'PARTIAL_RULES_NEED_CLARIFICATION'],
                },
                missing_details: { type: 'array', items: { type: 'string' } },
              },
              required: [
                'direction',
                'session_filter',
                'indicators',
                'long_conditions',
                'short_conditions',
                'stop_loss_rule',
                'take_profit_rule',
                'fidelity_status',
                'missing_details',
              ],
            },
            operational_definitions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  concept: { type: 'string' },
                  operational_definition: { type: 'string' },
                  required_sequence_step: { type: 'integer' },
                  source_citation: { type: 'string' },
                  status: { type: 'string', enum: ['DEFINED', 'GAP_UNSPECIFIED'] },
                },
                required: ['concept', 'operational_definition', 'source_citation', 'status'],
              },
            },
            implementation_spec: {
              type: 'object',
              properties: {
                strategy_identification: { type: 'string' },
                market_conditions: { type: 'string' },
                market_structure: { type: 'string' },
                liquidity: { type: 'string' },
                confirmation: { type: 'string' },
                entry_conditions: { type: 'string' },
                risk_management: { type: 'string' },
                trade_invalidation: { type: 'string' },
                chart_representation: { type: 'string' },
                backtesting_conditions: { type: 'string' },
                unresolved_gaps: { type: 'array', items: { type: 'string' } },
              },
              required: [
                'strategy_identification',
                'market_conditions',
                'market_structure',
                'liquidity',
                'confirmation',
                'entry_conditions',
                'risk_management',
                'trade_invalidation',
                'chart_representation',
                'backtesting_conditions',
                'unresolved_gaps',
              ],
            },
            trading_tools: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  tool: {
                    type: 'string',
                    enum: [
                      'fibonacci',
                      'trendline',
                      'channel',
                      'supply_demand',
                      'order_block',
                      'fvg',
                      'liquidity_sweep',
                      'bos_choch',
                      'support_resistance',
                      'session_box',
                      'long_short_position',
                    ],
                  },
                  role: { type: 'string' },
                  levels: { type: 'array', items: { type: 'number' } },
                  color_hex: { type: 'string' },
                  source_citation: { type: 'string' },
                },
                required: ['tool', 'role', 'source_citation'],
              },
            },
          },
          required: [
            'explicit_entry_rules',
            'explicit_exit_rules',
            'risk_management_rules',
            'avoid_conditions',
            'pre_entry_checklist',
            'risk_reward_ratio',
            'unspecified_rules',
            'golden_examples',
            'visual_style',
            'executable_logic',
            'operational_definitions',
            'implementation_spec',
          ],
        },
      },
      required: [
        'name',
        'methodology',
        'timeframe',
        'preferredSymbols',
        'preferredSessions',
        'engineType',
        'params',
        'entryRules',
        'exitRules',
        'description',
        'compilerSpec',
      ],
    },
  },
  required: ['document', 'strategy'],
} as const;

const VALID_EXEC_CONDITION_TYPES = new Set<ExecutableConditionType>([
  'liquidity_sweep_low', 'liquidity_sweep_high',
  'bos_bull', 'bos_bear', 'choch_bull', 'choch_bear',
  'fvg_retest_bull', 'fvg_retest_bear',
  'order_block_retest_bull', 'order_block_retest_bear',
  'supply_zone_touch', 'demand_zone_touch',
  'sr_level_bounce_bull', 'sr_level_bounce_bear',
  'fib_retracement_bull', 'fib_retracement_bear',
  'trendline_bounce_bull', 'trendline_bounce_bear',
  'trendline_break_up', 'trendline_break_down',
  'engulfing_bull', 'engulfing_bear',
  'pin_bar_bull', 'pin_bar_bear',
  'inside_bar_break_up', 'inside_bar_break_down',
  'displacement_candle_bull', 'displacement_candle_bear',
  'trend_structure_bull', 'trend_structure_bear',
  'ema_cross_up', 'ema_cross_down', 'price_above_ema', 'price_below_ema',
  'sma_cross_up', 'sma_cross_down', 'price_above_sma', 'price_below_sma',
  'price_above_vwap', 'price_below_vwap',
  'rsi_cross_above', 'rsi_cross_below', 'rsi_above', 'rsi_below',
  'macd_cross_up', 'macd_cross_down',
  'stoch_cross_up', 'stoch_cross_down', 'stoch_oversold', 'stoch_overbought',
  'supertrend_bull', 'supertrend_bear',
  'bb_break_up', 'bb_break_down', 'bb_touch_low', 'bb_touch_high',
  'session_range_break_up', 'session_range_break_down',
  'session_high_sweep', 'session_low_sweep',
  'volume_spike',
]);

const VALID_ZONE_SOURCES = new Set<'pivot_base' | 'order_block' | 'fvg'>([
  'pivot_base',
  'order_block',
  'fvg',
]);
const VALID_COND_TFS = new Set<'current' | '1h' | '4h' | '1d' | '1w'>([
  'current',
  '1h',
  '4h',
  '1d',
  '1w',
]);
const VALID_INDICATOR_TYPES = new Set<ExecutableIndicatorSpec['type']>([
  'ema',
  'sma',
  'bb',
  'rsi',
  'macd',
  'vwap',
  'stoch',
  'supertrend',
  'atr',
]);
const VALID_SL_MODES = new Set([
  'sweep_wick',
  'swing_low_high',
  'zone_edge',
  'prev_candle',
  'atr_multiple',
  'fixed_pct',
]);
const VALID_TP_MODES = new Set([
  'fixed_rr',
  'opposing_swing',
  'opposing_zone',
  'session_extreme',
  'atr_multiple',
  'fixed_pct',
]);

function roundLedgerNum(val: number, decimals = 4): number {
  const f = 10 ** Math.max(0, Math.min(8, decimals));
  return Math.round(val * f) / f;
}

function isValidSessionWindowStr(win?: unknown): win is string {
  if (typeof win !== 'string') return false;
  const trimmed = win.trim();
  if (!/^\d{4}-\d{4}$/.test(trimmed)) return false;
  const sh = Number(trimmed.slice(0, 2));
  const sm = Number(trimmed.slice(2, 4));
  const eh = Number(trimmed.slice(5, 7));
  const em = Number(trimmed.slice(7, 9));
  return (
    sh >= 0 &&
    sh <= 23 &&
    sm >= 0 &&
    sm <= 59 &&
    eh >= 0 &&
    eh <= 23 &&
    em >= 0 &&
    em <= 59 &&
    trimmed.slice(0, 4) !== trimmed.slice(5, 9)
  );
}

function isValidIanaTzStr(tz?: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

function hasExplicitRuleCitation(citation?: unknown): boolean {
  const c = String(citation || '').trim();
  return c.length > 0 && c !== 'UNSPECIFIED_EXPLICIT_RULE';
}

function isBlockingLedgerStatus(status: RulePreservationStatus): boolean {
  return (
    status === 'unsupported' ||
    status === 'unresolved' ||
    status === 'invalid' ||
    status === 'unexpectedly_dropped'
  );
}

export function summarizeRulePreservationLedger(
  entries: RulePreservationLedgerEntry[],
): RulePreservationLedger {
  const bounded = entries.slice(0, 64);
  let preservedCount = 0;
  let normalizedCount = 0;
  let unsupportedCount = 0;
  let unresolvedCount = 0;
  let invalidCount = 0;
  let droppedCount = 0;
  let hasBlockingIssues = false;

  for (const e of bounded) {
    if (e.status === 'preserved') preservedCount++;
    else if (e.status === 'equivalently_normalized') normalizedCount++;
    else if (e.status === 'unsupported') unsupportedCount++;
    else if (e.status === 'unresolved') unresolvedCount++;
    else if (e.status === 'invalid') invalidCount++;
    else if (e.status === 'unexpectedly_dropped') droppedCount++;
    if (e.required && isBlockingLedgerStatus(e.status)) {
      hasBlockingIssues = true;
    }
  }

  return {
    version: '1.0',
    totalRules: bounded.length,
    preservedCount,
    normalizedCount,
    unsupportedCount,
    unresolvedCount,
    invalidCount,
    droppedCount,
    hasBlockingIssues,
    entries: bounded,
  };
}

/**
 * Optionally enriches a RulePreservationLedger with downstream canonical IR and Pine Script
 * representations without modifying canonicalStrategyIR.ts or pineInterpreter.ts.
 */
export function enrichRuleLedgerWithCanonicalAndPine(
  ledger: RulePreservationLedger,
  canonicalIR: {
    timeframe?: string;
    htfTimeframe?: string;
    longConditions?: Array<{ type: string; tf?: string; zone_source?: string; zone_buffer_atr?: number; impulse_atr_mult?: number; pivot_len?: number; session_window?: string; session_tz?: string; touch_tolerance_atr?: number; supportLevel?: string }>;
    shortConditions?: Array<{ type: string; tf?: string; zone_source?: string; zone_buffer_atr?: number; impulse_atr_mult?: number; pivot_len?: number; session_window?: string; session_tz?: string; touch_tolerance_atr?: number; supportLevel?: string }>;
    stopLoss?: { mode: string; value: number; zone_source?: string; zone_buffer_atr?: number; supportLevel?: string };
    takeProfit?: { mode: string; value: number; zone_source?: string; session_window?: string; session_tz?: string; supportLevel?: string };
  },
  pineCode?: string,
): RulePreservationLedger {
  const code = pineCode || '';
  const entries = ledger.entries.map((entry) => {
    const next: RulePreservationLedgerEntry = { ...entry };
    if (entry.category === 'timeframe' && canonicalIR.timeframe) {
      next.canonicalRepresentation = `timeframe=${canonicalIR.timeframe}`;
    } else if (entry.category === 'htf_timeframe' && canonicalIR.htfTimeframe) {
      next.canonicalRepresentation = `htfTimeframe=${canonicalIR.htfTimeframe}`;
      if (code && code.includes(canonicalIR.htfTimeframe.toUpperCase().replace('H', '').replace('D', 'D').replace('W', 'W'))) {
        next.pineRepresentation = `request.security(..., "${canonicalIR.htfTimeframe}", ...)`;
      }
    } else if (entry.category === 'long_condition' && typeof entry.sanitizedValue === 'string') {
      const match = canonicalIR.longConditions?.find((c) => c.type === entry.sanitizedValue);
      if (match) {
        next.canonicalRepresentation = `${match.type} [${match.supportLevel || 'UNKNOWN'}]`;
        if (code && code.includes(match.type.replace(/_bull$|_bear$/, ''))) {
          next.pineRepresentation = `matched condition token for ${match.type}`;
        }
        if (
          match.pivot_len !== undefined &&
          match.impulse_atr_mult !== undefined &&
          code.includes(`sd_${match.pivot_len}_${String(match.impulse_atr_mult).replace('.', '_')}`)
        ) {
          next.pineRepresentation = `sd_${match.pivot_len}_${String(match.impulse_atr_mult).replace('.', '_')}`;
        }
        if (
          match.session_window &&
          code.includes(`sr_${match.session_window.replace('-', '_')}`)
        ) {
          next.pineRepresentation = `sr_${match.session_window.replace('-', '_')}`;
        }
      }
    } else if (entry.category === 'short_condition' && typeof entry.sanitizedValue === 'string') {
      const match = canonicalIR.shortConditions?.find((c) => c.type === entry.sanitizedValue);
      if (match) {
        next.canonicalRepresentation = `${match.type} [${match.supportLevel || 'UNKNOWN'}]`;
        if (
          match.pivot_len !== undefined &&
          match.impulse_atr_mult !== undefined &&
          code.includes(`sd_${match.pivot_len}_${String(match.impulse_atr_mult).replace('.', '_')}`)
        ) {
          next.pineRepresentation = `sd_${match.pivot_len}_${String(match.impulse_atr_mult).replace('.', '_')}`;
        }
        if (
          match.session_window &&
          code.includes(`sr_${match.session_window.replace('-', '_')}`)
        ) {
          next.pineRepresentation = `sr_${match.session_window.replace('-', '_')}`;
        }
      }
    } else if (entry.category === 'condition_parameter' && entry.sanitizedValue !== null && entry.sanitizedValue !== undefined) {
      const paramName = entry.ruleId.split('.').pop() || '';
      const side = entry.ruleId.startsWith('short_') ? canonicalIR.shortConditions : canonicalIR.longConditions;
      const idxMatch = entry.ruleId.match(/^(?:long|short)_cond\[(\d+)\]/);
      const idx = idxMatch ? Number(idxMatch[1]) : -1;
      const cond = idx >= 0 && side ? side[idx] : undefined;
      if (cond && paramName in cond) {
        const val = (cond as Record<string, unknown>)[paramName];
        next.canonicalRepresentation = `${paramName}=${JSON.stringify(val)}`;
        if (code && paramName === 'session_window' && typeof val === 'string' && code.includes(val)) {
          next.pineRepresentation = `session_window="${val}"`;
        } else if (code && paramName === 'session_tz' && typeof val === 'string' && code.includes(val)) {
          next.pineRepresentation = `session_tz="${val}"`;
        } else if (code && paramName === 'pivot_len' && cond.impulse_atr_mult !== undefined && code.includes(`sd_${val}_${String(cond.impulse_atr_mult).replace('.', '_')}`)) {
          next.pineRepresentation = `sd_${val}_${String(cond.impulse_atr_mult).replace('.', '_')}`;
        } else if (code && paramName === 'impulse_atr_mult' && cond.pivot_len !== undefined && code.includes(`sd_${cond.pivot_len}_${String(val).replace('.', '_')}`)) {
          next.pineRepresentation = `sd_${cond.pivot_len}_${String(val).replace('.', '_')}`;
        } else if (code && paramName === 'touch_tolerance_atr' && code.includes(String(val))) {
          next.pineRepresentation = `touch_tolerance_atr=${String(val)}`;
        } else if (code && paramName === 'zone_buffer_atr' && code.includes(String(val))) {
          next.pineRepresentation = `zone_buffer_atr=${String(val)}`;
        } else if (code && paramName === 'tf' && typeof val === 'string' && (val === 'current' || code.includes('request.security'))) {
          next.pineRepresentation = `tf=${val}`;
        }
      }
    } else if (entry.category === 'stop_loss' && canonicalIR.stopLoss) {
      next.canonicalRepresentation = `mode=${canonicalIR.stopLoss.mode}, value=${canonicalIR.stopLoss.value}, zone_source=${canonicalIR.stopLoss.zone_source ?? 'none'}, zone_buffer_atr=${canonicalIR.stopLoss.zone_buffer_atr ?? 'none'} [${canonicalIR.stopLoss.supportLevel || 'UNKNOWN'}]`;
      if (code && code.includes(canonicalIR.stopLoss.mode)) {
        next.pineRepresentation = `SL mode=${canonicalIR.stopLoss.mode}`;
      }
    } else if (entry.category === 'take_profit' && canonicalIR.takeProfit) {
      next.canonicalRepresentation = `mode=${canonicalIR.takeProfit.mode}, value=${canonicalIR.takeProfit.value}, zone_source=${canonicalIR.takeProfit.zone_source ?? 'none'}, session_window=${canonicalIR.takeProfit.session_window ?? 'none'}, session_tz=${canonicalIR.takeProfit.session_tz ?? 'none'} [${canonicalIR.takeProfit.supportLevel || 'UNKNOWN'}]`;
      if (code && code.includes(canonicalIR.takeProfit.mode)) {
        next.pineRepresentation = `TP mode=${canonicalIR.takeProfit.mode}`;
      }
    }
    return next;
  });
  return summarizeRulePreservationLedger(entries);
}

export function sanitizeExecutableLogic(
  raw: ExecutableStrategyLogic | undefined,
  validSessions: TradingSessionId[],
  ledgerOut?: RulePreservationLedgerEntry[],
): ExecutableStrategyLogic | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const ledger: RulePreservationLedgerEntry[] = ledgerOut ?? [];
  const missingDetails: string[] = (Array.isArray(raw.missing_details) ? raw.missing_details : [])
    .slice(0, 16)
    .map((s) => String(s).slice(0, 240));
  const addMissing = (msg: string) => {
    const clean = msg.slice(0, 240);
    if (clean && !missingDetails.includes(clean)) {
      missingDetails.push(clean);
    }
  };
  let hasBlockingRuleIssue = false;
  const pushLedger = (entry: RulePreservationLedgerEntry) => {
    ledger.push(entry);
    if (entry.required && isBlockingLedgerStatus(entry.status)) {
      hasBlockingRuleIssue = true;
    }
  };

  const validateNumericParam = (
    ruleId: string,
    paramName: string,
    rawVal: unknown,
    sourceRef: string,
    opts: { min: number; max?: number; exclusiveMin?: boolean; integer?: boolean; roundDecimals?: number },
  ): number | undefined => {
    if (rawVal === undefined || rawVal === null) return undefined;
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
      const reason = `Invalid ${paramName} (${JSON.stringify(rawVal)}): must be a finite number.`;
      pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      return undefined;
    }
    if (opts.integer && !Number.isInteger(rawVal)) {
      const reason = `Invalid ${paramName} (${rawVal}): must be an integer between ${opts.min} and ${opts.max}.`;
      pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      return undefined;
    }
    const minFail = opts.exclusiveMin ? rawVal <= opts.min : rawVal < opts.min;
    const maxFail = opts.max !== undefined && rawVal > opts.max;
    if (minFail || maxFail) {
      const rangeStr = opts.max !== undefined
        ? `${opts.exclusiveMin ? '>' : '>='} ${opts.min} and <= ${opts.max}`
        : `${opts.exclusiveMin ? '>' : '>='} ${opts.min}`;
      const reason = `Invalid ${paramName} (${rawVal}): must be ${rangeStr}.`;
      pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      return undefined;
    }
    const finalVal = opts.roundDecimals !== undefined ? roundLedgerNum(rawVal, opts.roundDecimals) : rawVal;
    pushLedger({
      ruleId,
      category: 'condition_parameter',
      sourceRef,
      originalValue: rawVal,
      sanitizedValue: finalVal,
      status: finalVal === rawVal ? 'preserved' : 'equivalently_normalized',
      reason: finalVal === rawVal ? undefined : `Rounded to ${opts.roundDecimals} decimal places`,
      required: true,
    });
    return finalVal;
  };

  const validateZoneSource = (
    ruleId: string,
    rawVal: unknown,
    sourceRef: string,
  ): 'pivot_base' | 'order_block' | 'fvg' | undefined => {
    if (rawVal === undefined || rawVal === null) return undefined;
    if (typeof rawVal === 'string' && VALID_ZONE_SOURCES.has(rawVal as 'pivot_base' | 'order_block' | 'fvg')) {
      pushLedger({
        ruleId,
        category: 'condition_parameter',
        sourceRef,
        originalValue: rawVal,
        sanitizedValue: rawVal,
        status: 'preserved',
        required: true,
      });
      return rawVal as 'pivot_base' | 'order_block' | 'fvg';
    }
    const reason = `Invalid zone_source (${JSON.stringify(rawVal)}): expected 'pivot_base' | 'order_block' | 'fvg'.`;
    pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
    addMissing(reason);
    return undefined;
  };

  const validateSessionWindow = (
    ruleId: string,
    rawVal: unknown,
    sourceRef: string,
  ): string | undefined => {
    if (rawVal === undefined || rawVal === null) return undefined;
    if (isValidSessionWindowStr(rawVal)) {
      const trimmed = rawVal.trim();
      pushLedger({
        ruleId,
        category: 'condition_parameter',
        sourceRef,
        originalValue: rawVal,
        sanitizedValue: trimmed,
        status: trimmed === rawVal ? 'preserved' : 'equivalently_normalized',
        reason: trimmed === rawVal ? undefined : 'Trimmed whitespace',
        required: true,
      });
      return trimmed;
    }
    const reason = `Invalid session_window (${JSON.stringify(rawVal)}): expected "HHMM-HHMM" with distinct start/end.`;
    pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
    addMissing(reason);
    return undefined;
  };

  const validateSessionTz = (
    ruleId: string,
    rawVal: unknown,
    sourceRef: string,
  ): string | undefined => {
    if (rawVal === undefined || rawVal === null) return undefined;
    if (isValidIanaTzStr(rawVal)) {
      const trimmed = rawVal.trim();
      pushLedger({
        ruleId,
        category: 'condition_parameter',
        sourceRef,
        originalValue: rawVal,
        sanitizedValue: trimmed,
        status: trimmed === rawVal ? 'preserved' : 'equivalently_normalized',
        reason: trimmed === rawVal ? undefined : 'Trimmed whitespace',
        required: true,
      });
      return trimmed;
    }
    const reason = `Invalid session_tz (${JSON.stringify(rawVal)}): must be a valid IANA timezone.`;
    pushLedger({ ruleId, category: 'condition_parameter', sourceRef, originalValue: rawVal, sanitizedValue: null, status: 'invalid', reason, required: true });
    addMissing(reason);
    return undefined;
  };

  const cleanConds = (
    list: ExecutableEntryCondition[] | undefined,
    side: 'long' | 'short',
  ): ExecutableEntryCondition[] => {
    const arr = Array.isArray(list) ? list : [];
    const results: ExecutableEntryCondition[] = [];
    const category = side === 'long' ? 'long_condition' : 'short_condition';

    arr.forEach((c, idx) => {
      const ruleId = `${side}_cond[${idx}]`;
      const rawCite = String(c?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
      if (!c || typeof c !== 'object') {
        const reason = `Malformed ${side} condition at index ${idx}.`;
        pushLedger({ ruleId, category, sourceRef: rawCite, originalValue: c, sanitizedValue: null, status: 'invalid', reason, required: true });
        addMissing(reason);
        return;
      }
      if (!VALID_EXEC_CONDITION_TYPES.has(c.type)) {
        const reason = `Unsupported ${side} condition type "${String((c as { type?: unknown }).type)}".`;
        pushLedger({ ruleId, category, sourceRef: rawCite, evidence: c.label, originalValue: (c as { type?: unknown }).type, sanitizedValue: null, status: 'unsupported', reason, required: true });
        addMissing(reason);
        return;
      }
      if (results.length >= 8) {
        const reason = `Exceeded max 8 ${side} conditions; "${c.type}" was truncated.`;
        pushLedger({ ruleId, category, sourceRef: rawCite, evidence: c.label, originalValue: c.type, sanitizedValue: null, status: 'unexpectedly_dropped', reason, required: true });
        addMissing(reason);
        return;
      }

      const condId = ruleId;

      pushLedger({
        ruleId: condId,
        category,
        sourceRef: rawCite,
        evidence: c.label,
        originalValue: c.type,
        sanitizedValue: c.type,
        status: 'preserved',
        required: true,
      });

      // Timeframe override validation (now supports '1w' + strict alias/unsupported handling)
      let tf: ExecutableEntryCondition['tf'] = undefined;
      if (c.tf !== undefined && c.tf !== null) {
        if (typeof c.tf === 'string' && VALID_COND_TFS.has(c.tf as 'current' | '1h' | '4h' | '1d' | '1w')) {
          tf = c.tf as ExecutableEntryCondition['tf'];
          pushLedger({ ruleId: `${condId}.tf`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.tf, sanitizedValue: tf, status: 'preserved', required: true });
        } else {
          const norm = normalizeTimeframeStrict(c.tf);
          if (norm.timeframe && (norm.timeframe === '1h' || norm.timeframe === '4h' || norm.timeframe === '1d' || norm.timeframe === '1w')) {
            tf = norm.timeframe;
            pushLedger({
              ruleId: `${condId}.tf`,
              category: 'condition_parameter',
              sourceRef: rawCite,
              originalValue: c.tf,
              sanitizedValue: tf,
              status: 'equivalently_normalized',
              reason: `Normalized timeframe alias "${String(c.tf)}" -> "${tf}"`,
              required: true,
            });
          } else {
            const reason = `Unsupported condition timeframe "${String(c.tf)}" on "${c.type}".`;
            pushLedger({ ruleId: `${condId}.tf`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.tf, sanitizedValue: null, status: 'unsupported', reason, required: true });
            addMissing(reason);
          }
        }
      }

      // Session filter validation
      let session: TradingSessionId | undefined = undefined;
      if (c.session !== undefined && c.session !== null) {
        if (validSessions.includes(c.session)) {
          session = c.session;
          pushLedger({ ruleId: `${condId}.session`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.session, sanitizedValue: session, status: 'preserved', required: true });
        } else {
          const reason = `Unsupported session "${String(c.session)}" on "${c.type}".`;
          pushLedger({ ruleId: `${condId}.session`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.session, sanitizedValue: null, status: 'unsupported', reason, required: true });
          addMissing(reason);
        }
      }

      // Preserve & validate all Phase 2B.1 operational fields
      const zone_source = validateZoneSource(`${condId}.zone_source`, c.zone_source, rawCite);
      const zone_buffer_atr = validateNumericParam(`${condId}.zone_buffer_atr`, 'zone_buffer_atr', c.zone_buffer_atr, rawCite, { min: 0, roundDecimals: 4 });
      const impulse_atr_mult = validateNumericParam(`${condId}.impulse_atr_mult`, 'impulse_atr_mult', c.impulse_atr_mult, rawCite, { min: 0, exclusiveMin: true, roundDecimals: 4 });
      const pivot_len = validateNumericParam(`${condId}.pivot_len`, 'pivot_len', c.pivot_len, rawCite, { min: 2, max: 30, integer: true });
      const session_window = validateSessionWindow(`${condId}.session_window`, c.session_window, rawCite);
      const session_tz = validateSessionTz(`${condId}.session_tz`, c.session_tz, rawCite);
      const touch_tolerance_atr = validateNumericParam(`${condId}.touch_tolerance_atr`, 'touch_tolerance_atr', c.touch_tolerance_atr, rawCite, { min: 0, roundDecimals: 4 });

      // Check missing required source-derived evidence (distinguished from invalid/unsupported)
      const explicitCite = hasExplicitRuleCitation(rawCite);
      if (c.type === 'demand_zone_touch' || c.type === 'supply_zone_touch') {
        if (!explicitCite) {
          const reason = `Condition "${c.type}" requires an explicit source_citation.`;
          pushLedger({ ruleId: `${condId}.source_citation`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.source_citation ?? null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if (c.impulse_atr_mult === undefined || c.impulse_atr_mult === null) {
          const reason = `Condition "${c.type}" is missing required trader-defined parameter impulse_atr_mult (> 0).`;
          pushLedger({ ruleId: `${condId}.impulse_atr_mult`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if ((c.zone_source === undefined || c.zone_source === null) && (c.pivot_len === undefined || c.pivot_len === null)) {
          const reason = `Condition "${c.type}" is missing required zone_source or pivot_len (integer 2..30).`;
          pushLedger({ ruleId: `${condId}.zone_definition`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        } else if (c.zone_source === 'pivot_base' && (c.pivot_len === undefined || c.pivot_len === null)) {
          const reason = `Condition "${c.type}" with zone_source="pivot_base" is missing required pivot_len (integer 2..30).`;
          pushLedger({ ruleId: `${condId}.pivot_len`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
      } else if (
        c.type === 'trendline_bounce_bull' ||
        c.type === 'trendline_bounce_bear' ||
        c.type === 'trendline_break_up' ||
        c.type === 'trendline_break_down'
      ) {
        if (!explicitCite) {
          const reason = `Condition "${c.type}" requires an explicit source_citation.`;
          pushLedger({ ruleId: `${condId}.source_citation`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.source_citation ?? null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if (c.pivot_len === undefined || c.pivot_len === null) {
          const reason = `Condition "${c.type}" is missing required pivot_len (integer 2..30).`;
          pushLedger({ ruleId: `${condId}.pivot_len`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if (
          (c.type === 'trendline_bounce_bull' || c.type === 'trendline_bounce_bear') &&
          (c.touch_tolerance_atr === undefined || c.touch_tolerance_atr === null)
        ) {
          const reason = `Condition "${c.type}" is missing required touch_tolerance_atr (>= 0).`;
          pushLedger({ ruleId: `${condId}.touch_tolerance_atr`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
      } else if (
        c.type === 'session_range_break_up' ||
        c.type === 'session_range_break_down' ||
        c.type === 'session_high_sweep' ||
        c.type === 'session_low_sweep'
      ) {
        if (!explicitCite) {
          const reason = `Condition "${c.type}" requires an explicit source_citation.`;
          pushLedger({ ruleId: `${condId}.source_citation`, category: 'condition_parameter', sourceRef: rawCite, originalValue: c.source_citation ?? null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if (c.session_window === undefined || c.session_window === null) {
          const reason = `Condition "${c.type}" is missing required session_window ("HHMM-HHMM").`;
          pushLedger({ ruleId: `${condId}.session_window`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
        if (c.session_tz === undefined || c.session_tz === null) {
          const reason = `Condition "${c.type}" is missing required session_tz (valid IANA timezone).`;
          pushLedger({ ruleId: `${condId}.session_tz`, category: 'condition_parameter', sourceRef: rawCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
          addMissing(reason);
        }
      }

      results.push({
        type: c.type,
        label: String(c.label || c.type.replace(/_/g, ' ')).slice(0, 120),
        source_citation: rawCite,
        lookback: typeof c.lookback === 'number' && Number.isFinite(c.lookback) ? Math.max(5, Math.min(80, Math.round(c.lookback))) : undefined,
        recent_window: typeof c.recent_window === 'number' && Number.isFinite(c.recent_window) ? Math.max(1, Math.min(20, Math.round(c.recent_window))) : undefined,
        period: typeof c.period === 'number' && Number.isFinite(c.period) ? Math.max(2, Math.min(200, Math.round(c.period))) : undefined,
        fast: typeof c.fast === 'number' && Number.isFinite(c.fast) ? Math.max(2, Math.min(100, Math.round(c.fast))) : undefined,
        slow: typeof c.slow === 'number' && Number.isFinite(c.slow) ? Math.max(3, Math.min(250, Math.round(c.slow))) : undefined,
        signal: typeof c.signal === 'number' && Number.isFinite(c.signal) ? Math.max(2, Math.min(50, Math.round(c.signal))) : undefined,
        level: typeof c.level === 'number' && Number.isFinite(c.level) ? c.level : undefined,
        std: typeof c.std === 'number' && Number.isFinite(c.std) ? Math.max(0.5, Math.min(5, c.std)) : undefined,
        min_body_pct: typeof c.min_body_pct === 'number' && Number.isFinite(c.min_body_pct) ? Math.max(10, Math.min(95, c.min_body_pct)) : undefined,
        wick_ratio: typeof c.wick_ratio === 'number' && Number.isFinite(c.wick_ratio) ? Math.max(0.2, Math.min(0.9, c.wick_ratio)) : undefined,
        entry_pct: typeof c.entry_pct === 'number' && Number.isFinite(c.entry_pct) ? Math.max(0, Math.min(1, c.entry_pct)) : undefined,
        tf,
        session,
        zone_source,
        zone_buffer_atr,
        impulse_atr_mult,
        pivot_len,
        session_window,
        session_tz,
        touch_tolerance_atr,
      });
    });

    return results;
  };

  // Indicators — never silently drop unsupported indicators
  const indicators: ExecutableIndicatorSpec[] = [];
  (Array.isArray(raw.indicators) ? raw.indicators : []).forEach((ind, idx) => {
    const ruleId = `indicator[${idx}]`;
    const rawCite = String(ind?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
    if (!ind || typeof ind !== 'object') {
      const reason = `Malformed indicator entry at index ${idx}.`;
      pushLedger({ ruleId, category: 'indicator', sourceRef: rawCite, originalValue: ind, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      return;
    }
    if (!VALID_INDICATOR_TYPES.has(ind.type)) {
      const reason = `Unsupported indicator type "${String((ind as { type?: unknown }).type)}".`;
      pushLedger({ ruleId, category: 'indicator', sourceRef: rawCite, evidence: ind.label, originalValue: (ind as { type?: unknown }).type, sanitizedValue: null, status: 'unsupported', reason, required: true });
      addMissing(reason);
      return;
    }
    if (indicators.length >= 8) {
      const reason = `Exceeded max 8 indicators; "${ind.type}" was truncated.`;
      pushLedger({ ruleId, category: 'indicator', sourceRef: rawCite, originalValue: ind.type, sanitizedValue: null, status: 'unexpectedly_dropped', reason, required: true });
      addMissing(reason);
      return;
    }
    const rawPeriod = Number(ind.period);
    if (!Number.isFinite(rawPeriod) || rawPeriod < 2 || rawPeriod > 300) {
      const reason = `Invalid period (${JSON.stringify(ind.period)}) on indicator "${ind.type}".`;
      pushLedger({ ruleId, category: 'indicator', sourceRef: rawCite, originalValue: ind.period, sanitizedValue: null, status: ind.period === undefined ? 'unresolved' : 'invalid', reason, required: true });
      addMissing(reason);
      return;
    }
    const cleanPeriod = Math.round(rawPeriod);
    pushLedger({
      ruleId,
      category: 'indicator',
      sourceRef: rawCite,
      evidence: ind.label,
      originalValue: { type: ind.type, period: ind.period },
      sanitizedValue: { type: ind.type, period: cleanPeriod },
      status: cleanPeriod === rawPeriod ? 'preserved' : 'equivalently_normalized',
      required: true,
    });
    indicators.push({
      type: ind.type,
      period: cleanPeriod,
      label: ind.label ? String(ind.label).slice(0, 60) : undefined,
      color_hex:
        ind.color_hex && /^#[0-9a-f]{3,8}$/i.test(ind.color_hex.trim())
          ? ind.color_hex.trim()
          : undefined,
      source_citation: rawCite,
    });
  });

  // Top-level HTF timeframe validation
  let htfTimeframe: ExecutableStrategyLogic['htf_timeframe'] = undefined;
  if (raw.htf_timeframe !== undefined && raw.htf_timeframe !== null) {
    if (raw.htf_timeframe === '1h' || raw.htf_timeframe === '4h' || raw.htf_timeframe === '1d' || raw.htf_timeframe === '1w') {
      htfTimeframe = raw.htf_timeframe;
      pushLedger({ ruleId: 'htf_timeframe', category: 'htf_timeframe', originalValue: raw.htf_timeframe, sanitizedValue: htfTimeframe, status: 'preserved', required: true });
    } else {
      const norm = normalizeTimeframeStrict(raw.htf_timeframe);
      if (norm.timeframe && (norm.timeframe === '1h' || norm.timeframe === '4h' || norm.timeframe === '1d' || norm.timeframe === '1w')) {
        htfTimeframe = norm.timeframe;
        pushLedger({ ruleId: 'htf_timeframe', category: 'htf_timeframe', originalValue: raw.htf_timeframe, sanitizedValue: htfTimeframe, status: 'equivalently_normalized', reason: `Normalized "${String(raw.htf_timeframe)}" -> "${htfTimeframe}"`, required: true });
      } else {
        const reason = `Unsupported htf_timeframe "${String(raw.htf_timeframe)}".`;
        pushLedger({ ruleId: 'htf_timeframe', category: 'htf_timeframe', originalValue: raw.htf_timeframe, sanitizedValue: null, status: 'unsupported', reason, required: true });
        addMissing(reason);
      }
    }
  }

  const longConditions = cleanConds(raw.long_conditions, 'long');
  const shortConditions = cleanConds(raw.short_conditions, 'short');

  // Stop-loss validation & Phase 2B.1 parameter preservation
  const rawSl = raw.stop_loss_rule;
  const slCite = String(rawSl?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
  const rawSlMode = rawSl?.mode;
  const slModeValid = typeof rawSlMode === 'string' && VALID_SL_MODES.has(rawSlMode);
  const slMode: ExecutableStrategyLogic['stop_loss_rule']['mode'] = slModeValid
    ? (rawSlMode as ExecutableStrategyLogic['stop_loss_rule']['mode'])
    : 'swing_low_high';

  const slZoneSource = validateZoneSource('stop_loss_rule.zone_source', rawSl?.zone_source, slCite);
  const slZoneBufferAtr = validateNumericParam('stop_loss_rule.zone_buffer_atr', 'zone_buffer_atr', rawSl?.zone_buffer_atr, slCite, { min: 0, roundDecimals: 4 });

  let slValueValid = true;
  const rawSlVal = rawSl?.value;
  const slValNum = rawSlVal !== undefined && rawSlVal !== null ? Number(rawSlVal) : NaN;
  if (!slModeValid) {
    const reason = rawSlMode === undefined || rawSlMode === null
      ? 'Stop-loss mode is missing/unspecified.'
      : `Unsupported stop_loss_rule.mode "${String(rawSlMode)}".`;
    pushLedger({
      ruleId: 'stop_loss_rule',
      category: 'stop_loss',
      sourceRef: slCite,
      originalValue: rawSlMode ?? null,
      sanitizedValue: null,
      status: rawSlMode === undefined || rawSlMode === null ? 'unresolved' : 'unsupported',
      reason,
      required: true,
    });
    addMissing(reason);
    slValueValid = false;
  } else if (slMode === 'zone_edge') {
    const missing: string[] = [];
    if (!hasExplicitRuleCitation(slCite)) missing.push('explicit source_citation');
    if (rawSl?.zone_source === undefined || rawSl?.zone_source === null) missing.push('zone_source ("pivot_base" | "order_block" | "fvg")');
    if (rawSl?.zone_buffer_atr === undefined || rawSl?.zone_buffer_atr === null) missing.push('zone_buffer_atr (>= 0)');
    if (missing.length > 0) {
      const reason = `Stop-loss mode "zone_edge" is missing required parameters: ${missing.join(', ')}.`;
      pushLedger({ ruleId: 'stop_loss_rule', category: 'stop_loss', sourceRef: slCite, originalValue: rawSl, sanitizedValue: null, status: 'unresolved', reason, required: true });
      addMissing(reason);
    } else if (slZoneSource && slZoneBufferAtr !== undefined) {
      pushLedger({ ruleId: 'stop_loss_rule', category: 'stop_loss', sourceRef: slCite, originalValue: { mode: slMode, zone_source: rawSl?.zone_source, zone_buffer_atr: rawSl?.zone_buffer_atr }, sanitizedValue: { mode: slMode, zone_source: slZoneSource, zone_buffer_atr: slZoneBufferAtr }, status: 'preserved', required: true });
    }
  } else {
    if (rawSlVal === undefined || rawSlVal === null) {
      const reason = `Stop-loss rule "${slMode}" is missing required numeric value.`;
      pushLedger({ ruleId: 'stop_loss_rule', category: 'stop_loss', sourceRef: slCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
      addMissing(reason);
      slValueValid = false;
    } else if (!Number.isFinite(slValNum) || slValNum <= 0) {
      const reason = `Invalid stop_loss_rule.value (${JSON.stringify(rawSlVal)}): must be a positive finite number.`;
      pushLedger({ ruleId: 'stop_loss_rule', category: 'stop_loss', sourceRef: slCite, originalValue: rawSlVal, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      slValueValid = false;
    } else {
      pushLedger({ ruleId: 'stop_loss_rule', category: 'stop_loss', sourceRef: slCite, originalValue: { mode: slMode, value: rawSlVal }, sanitizedValue: { mode: slMode, value: slValNum }, status: 'preserved', required: true });
    }
  }

  // Take-profit validation & Phase 2B.1 parameter preservation
  const rawTp = raw.take_profit_rule;
  const tpCite = String(rawTp?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
  const rawTpMode = rawTp?.mode;
  const tpModeValid = typeof rawTpMode === 'string' && VALID_TP_MODES.has(rawTpMode);
  const tpMode: ExecutableStrategyLogic['take_profit_rule']['mode'] = tpModeValid
    ? (rawTpMode as ExecutableStrategyLogic['take_profit_rule']['mode'])
    : 'fixed_rr';

  const tpZoneSource = validateZoneSource('take_profit_rule.zone_source', rawTp?.zone_source, tpCite);
  const tpSessionWindow = validateSessionWindow('take_profit_rule.session_window', rawTp?.session_window, tpCite);
  const tpSessionTz = validateSessionTz('take_profit_rule.session_tz', rawTp?.session_tz, tpCite);

  let tpValueValid = true;
  const rawTpVal = rawTp?.value;
  const tpValNum = rawTpVal !== undefined && rawTpVal !== null ? Number(rawTpVal) : NaN;
  if (!tpModeValid) {
    const reason = rawTpMode === undefined || rawTpMode === null
      ? 'Take-profit mode is missing/unspecified.'
      : `Unsupported take_profit_rule.mode "${String(rawTpMode)}".`;
    pushLedger({
      ruleId: 'take_profit_rule',
      category: 'take_profit',
      sourceRef: tpCite,
      originalValue: rawTpMode ?? null,
      sanitizedValue: null,
      status: rawTpMode === undefined || rawTpMode === null ? 'unresolved' : 'unsupported',
      reason,
      required: true,
    });
    addMissing(reason);
    tpValueValid = false;
  } else {
    if (rawTpVal === undefined || rawTpVal === null) {
      const reason = `Take-profit rule "${tpMode}" is missing required numeric value.`;
      pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: null, sanitizedValue: null, status: 'unresolved', reason, required: true });
      addMissing(reason);
      tpValueValid = false;
    } else if (!Number.isFinite(tpValNum) || tpValNum <= 0) {
      const reason = `Invalid take_profit_rule.value (${JSON.stringify(rawTpVal)}): must be a positive finite number.`;
      pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: rawTpVal, sanitizedValue: null, status: 'invalid', reason, required: true });
      addMissing(reason);
      tpValueValid = false;
    }

    if (tpMode === 'opposing_zone') {
      const missing: string[] = [];
      if (!hasExplicitRuleCitation(tpCite)) missing.push('explicit source_citation');
      if (rawTp?.zone_source === undefined || rawTp?.zone_source === null) missing.push('zone_source ("pivot_base" | "order_block" | "fvg")');
      if (missing.length > 0) {
        const reason = `Take-profit mode "opposing_zone" is missing required parameters: ${missing.join(', ')}.`;
        pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: rawTp, sanitizedValue: null, status: 'unresolved', reason, required: true });
        addMissing(reason);
      } else if (tpValueValid && tpZoneSource) {
        pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: { mode: tpMode, value: rawTpVal, zone_source: rawTp?.zone_source }, sanitizedValue: { mode: tpMode, value: tpValNum, zone_source: tpZoneSource }, status: 'preserved', required: true });
      }
    } else if (tpMode === 'session_extreme') {
      const missing: string[] = [];
      if (!hasExplicitRuleCitation(tpCite)) missing.push('explicit source_citation');
      if (rawTp?.session_window === undefined || rawTp?.session_window === null) missing.push('session_window ("HHMM-HHMM")');
      if (rawTp?.session_tz === undefined || rawTp?.session_tz === null) missing.push('session_tz (valid IANA timezone)');
      if (missing.length > 0) {
        const reason = `Take-profit mode "session_extreme" is missing required parameters: ${missing.join(', ')}.`;
        pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: rawTp, sanitizedValue: null, status: 'unresolved', reason, required: true });
        addMissing(reason);
      } else if (tpValueValid && tpSessionWindow && tpSessionTz) {
        pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: { mode: tpMode, value: rawTpVal, session_window: rawTp?.session_window, session_tz: rawTp?.session_tz }, sanitizedValue: { mode: tpMode, value: tpValNum, session_window: tpSessionWindow, session_tz: tpSessionTz }, status: 'preserved', required: true });
      }
    } else if (tpValueValid) {
      pushLedger({ ruleId: 'take_profit_rule', category: 'take_profit', sourceRef: tpCite, originalValue: { mode: tpMode, value: rawTpVal }, sanitizedValue: { mode: tpMode, value: tpValNum }, status: 'preserved', required: true });
    }
  }

  // Record unsupported session_filter entries instead of silently dropping
  const sessionFilter: TradingSessionId[] = [];
  (Array.isArray(raw.session_filter) ? raw.session_filter : []).forEach((s, idx) => {
    if (validSessions.includes(s)) {
      sessionFilter.push(s);
    } else {
      const reason = `Unsupported session_filter value "${String(s)}".`;
      pushLedger({ ruleId: `session_filter[${idx}]`, category: 'session_filter', originalValue: s, sanitizedValue: null, status: 'unsupported', reason, required: true });
      addMissing(reason);
    }
  });

  const hasTriggers = longConditions.length > 0 || shortConditions.length > 0;
  const finalSlValue = slValueValid && Number.isFinite(slValNum)
    ? slValNum
    : slMode === 'zone_edge' && Number.isFinite(slValNum)
      ? slValNum
      : 0;
  const finalTpValue = tpValueValid && Number.isFinite(tpValNum) ? tpValNum : 0;

  return {
    direction:
      raw.direction === 'long_only' || raw.direction === 'short_only' ? raw.direction : 'both',
    execution_mode:
      raw.execution_mode === 'ordered_sequence' ? 'ordered_sequence' : 'all_conditions',
    session_filter: sessionFilter,
    htf_timeframe: htfTimeframe,
    indicators,
    long_conditions: longConditions,
    short_conditions: shortConditions,
    stop_loss_rule: {
      mode: slMode,
      value: finalSlValue,
      lookback:
        typeof rawSl?.lookback === 'number' && Number.isFinite(rawSl.lookback)
          ? Math.max(5, Math.min(40, Math.round(rawSl.lookback)))
          : undefined,
      zone_source: slZoneSource,
      zone_buffer_atr: slZoneBufferAtr,
      description: String(rawSl?.description || 'Stop loss per source rule').slice(0, 200),
      source_citation: slCite,
    },
    take_profit_rule: {
      mode: tpMode,
      value: finalTpValue,
      zone_source: tpZoneSource,
      session_window: tpSessionWindow,
      session_tz: tpSessionTz,
      description: String(rawTp?.description || 'Take profit per source rule').slice(0, 200),
      source_citation: tpCite,
    },
    fidelity_status:
      hasTriggers && !hasBlockingRuleIssue && raw.fidelity_status === 'EXACT_COMPILED'
        ? 'EXACT_COMPILED'
        : 'PARTIAL_RULES_NEED_CLARIFICATION',
    missing_details: missingDetails.slice(0, 24),
  };
}

export function sanitizeExtractedOutput(
  raw: ExtractedKnowledgeOutput,
  fallbackTitle: string,
  evidenceProfile?: EvidenceCompletenessGate,
  defaultMeta?: { accessLevel?: 'document_full' | 'text_notes'; sourceChars?: number },
): ExtractedKnowledgeOutput {
  const resolvedEvidenceProfile =
    evidenceProfile ??
    computeDocumentEvidenceProfile(
      raw,
      defaultMeta?.accessLevel || 'document_full',
      defaultMeta?.sourceChars || 0,
    );
  const clamp = (n: number, min: number, max: number, dflt: number) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;

  const validEngines: StrategyEngineType[] = [
    'price_action',
    'ema_crossover',
    'rsi_reversion',
    'macd_trend',
    'bollinger_breakout',
    'vwap_pullback',
    'session_breakout',
  ];
  const validTfs: Timeframe[] = [
    '1m', '2m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M', '3M', '6M', '12M',
  ];
  const validSessions: TradingSessionId[] = ['asian', 'london', 'new_york'];

  const ledgerEntries: RulePreservationLedgerEntry[] = [];
  const tfCheck = normalizeTimeframeStrict(raw.strategy.timeframe);
  const tfIsValid = tfCheck.timeframe !== null && validTfs.includes(tfCheck.timeframe);
  const resolvedTimeframe: Timeframe = tfIsValid ? (tfCheck.timeframe as Timeframe) : '1h';
  if (tfCheck.status === 'preserved') {
    ledgerEntries.push({
      ruleId: 'strategy.timeframe',
      category: 'timeframe',
      originalValue: raw.strategy.timeframe,
      sanitizedValue: resolvedTimeframe,
      status: 'preserved',
      required: true,
    });
  } else if (tfCheck.status === 'equivalently_normalized' && tfIsValid) {
    ledgerEntries.push({
      ruleId: 'strategy.timeframe',
      category: 'timeframe',
      originalValue: raw.strategy.timeframe,
      sanitizedValue: resolvedTimeframe,
      status: 'equivalently_normalized',
      reason: `Normalized unambiguous timeframe alias "${String(raw.strategy.timeframe)}" -> "${resolvedTimeframe}".`,
      required: true,
    });
  } else {
    ledgerEntries.push({
      ruleId: 'strategy.timeframe',
      category: 'timeframe',
      originalValue: raw.strategy.timeframe,
      sanitizedValue: null,
      status: 'unsupported',
      reason: `Unsupported strategy timeframe "${String(raw.strategy.timeframe)}"; refusing silent substitution.`,
      required: true,
    });
  }

  const fast = Math.round(clamp(raw.strategy.params.fastPeriod, 2, 100, 12));
  const slow = Math.round(clamp(raw.strategy.params.slowPeriod, Math.max(fast + 2, 5), 200, 26));

  const cleanIndicators = (raw.document.indicators || [])
    .slice(0, 12)
    .map((s) => String(s).slice(0, 120));
  const indicatorText = cleanIndicators.join(' ').toLowerCase();
  const bodyText = [
    raw.strategy.name,
    raw.strategy.methodology,
    raw.document.summary,
    raw.document.rulesSummary,
    ...(raw.strategy.entryRules || []),
    raw.strategy.description,
  ]
    .join(' ')
    .toLowerCase();

  const explicitlyForbidsMa =
    /\b(no|without|avoid|zero|pure|naked)\s+(?:\w+\s+){0,2}(ema|sma|moving average|ma|indicator)/i.test(
      bodyText,
    ) || /\bpure price action\b|\bnaked chart\b/.test(bodyText);
  const indicatorsHaveMa = /\b(ema|sma|wma|moving average|ma\s*\d+|ribbon|crossover)\b/i.test(
    indicatorText,
  );
  const isPriceActionConcept =
    /\b(price action|smc|smart money|ict|order block|fair value gap|fvg|break of structure|bos|choch|change of character|liquidity sweep|supply and demand|support and resistance|support\/resistance|key level|candlestick|pin bar|engulfing|doji|market structure|trendline|double top|double bottom|head and shoulders|breaker block|mitigation)\b/i.test(
      bodyText,
    );

  let chosenEngine: StrategyEngineType = validEngines.includes(raw.strategy.engineType)
    ? raw.strategy.engineType
    : 'price_action';
  if (
    chosenEngine === 'ema_crossover' &&
    (explicitlyForbidsMa || (!indicatorsHaveMa && isPriceActionConcept))
  ) {
    chosenEngine = 'price_action';
  }

  const safeEntryRules =
    raw.strategy.entryRules?.length > 0
      ? raw.strategy.entryRules.slice(0, 12).map((s) => String(s).slice(0, 320))
      : ['Wait for full confirmation of the source rules before entering.'];
  const safeMethodology = (raw.strategy.methodology || 'Price Action Strategy').slice(0, 280);
  const safeDescription = (
    raw.strategy.description || 'Actionable strategy faithfully extracted from source material.'
  ).slice(0, 3800);

  const sanitizedExecLogic = sanitizeExecutableLogic(
    raw.strategy.compilerSpec?.executable_logic,
    validSessions,
    ledgerEntries,
  );
  const rulePreservationLedger = summarizeRulePreservationLedger(ledgerEntries);
  if (sanitizedExecLogic && !tfIsValid) {
    const tfMsg = `Unsupported strategy timeframe "${String(raw.strategy.timeframe)}"; refusing silent substitution.`;
    if (!sanitizedExecLogic.missing_details.includes(tfMsg) && sanitizedExecLogic.missing_details.length < 24) {
      sanitizedExecLogic.missing_details.push(tfMsg);
    }
    sanitizedExecLogic.fidelity_status = 'PARTIAL_RULES_NEED_CLARIFICATION';
  }
  if (sanitizedExecLogic && rulePreservationLedger.hasBlockingIssues) {
    sanitizedExecLogic.fidelity_status = 'PARTIAL_RULES_NEED_CLARIFICATION';
  }
  const validToolNames = new Set<ExtractedTradingTool['tool']>([
    'fibonacci',
    'trendline',
    'channel',
    'supply_demand',
    'order_block',
    'fvg',
    'liquidity_sweep',
    'bos_choch',
    'support_resistance',
    'session_box',
    'long_short_position',
  ]);
  const sanitizedTradingTools: ExtractedTradingTool[] = (
    Array.isArray(raw.strategy.compilerSpec?.trading_tools)
      ? raw.strategy.compilerSpec.trading_tools
      : []
  )
    .filter((t) => t && validToolNames.has(t.tool))
    .slice(0, 12)
    .map((t) => {
      const item = t as ExtractedTradingTool & { role?: string; levels?: unknown[] };
      const levels = Array.isArray(item.levels)
        ? item.levels.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, 10)
        : undefined;
      const roleStr = item.role ? String(item.role).slice(0, 220) : undefined;
      const labelStr = String(item.label || roleStr || item.tool.replace(/_/g, ' ')).slice(0, 220);
      return {
        tool: item.tool,
        label: labelStr,
        role: roleStr,
        params: levels && levels.length > 0 ? levels.join(', ') : item.params,
        levels: levels && levels.length > 0 ? levels : undefined,
        color_hex:
          item.color_hex && /^#[0-9a-f]{3,8}$/i.test(item.color_hex.trim())
            ? item.color_hex.trim()
            : undefined,
        source_citation: String(item.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
      };
    });

  return {
    document: {
      title: (raw.document.title || fallbackTitle).slice(0, 190),
      summary: (raw.document.summary || 'Extracted trading concepts and strategy blueprint.').slice(0, 3800),
      concepts: (raw.document.concepts || []).slice(0, 15).map((s) => String(s).slice(0, 280)),
      indicators: cleanIndicators,
      rulesSummary: (raw.document.rulesSummary || raw.strategy.description || 'Structured entry and exit rules.').slice(0, 3800),
    },
    strategy: {
      name: (raw.strategy.name || fallbackTitle).slice(0, 150),
      methodology: safeMethodology,
      timeframe: resolvedTimeframe,
      preferredSymbols:
        raw.strategy.preferredSymbols?.length > 0
          ? raw.strategy.preferredSymbols.slice(0, 10).map((s) => String(s).slice(0, 40))
          : ['FX_IDC:EURUSD', 'METALS:XAUUSD', 'CRYPTO:BTCUSD'],
      preferredSessions:
        raw.strategy.preferredSessions?.filter((s) => validSessions.includes(s)).length > 0
          ? raw.strategy.preferredSessions.filter((s) => validSessions.includes(s)).slice(0, 3)
          : ['london', 'new_york'],
      engineType: chosenEngine,
      params: {
        fastPeriod: fast,
        slowPeriod: slow,
        rsiPeriod: Math.round(clamp(raw.strategy.params.rsiPeriod, 2, 50, 14)),
        rsiOverbought: clamp(raw.strategy.params.rsiOverbought, 55, 90, 70),
        rsiOversold: clamp(raw.strategy.params.rsiOversold, 10, 45, 30),
        stopLossAtrMult: clamp(raw.strategy.params.stopLossAtrMult, 0.5, 6, 1.5),
        takeProfitRr:
          sanitizedExecLogic?.take_profit_rule?.mode === 'fixed_rr' &&
          Number.isFinite(sanitizedExecLogic.take_profit_rule.value)
            ? clamp(sanitizedExecLogic.take_profit_rule.value, 1, 10, 2.0)
            : clamp(raw.strategy.params.takeProfitRr, 1, 10, 2.0),
        riskPerTradePct: clamp(raw.strategy.params.riskPerTradePct, 0.25, 5, 1.0),
      },
      entryRules: safeEntryRules,
      exitRules:
        raw.strategy.exitRules?.length > 0
          ? raw.strategy.exitRules.slice(0, 10).map((s) => String(s).slice(0, 320))
          : ['Place stop loss at structural invalidation and target the stated Risk:Reward.'],
      description: safeDescription,
      visualSpec: buildVisualSpecForStrategy(
        chosenEngine,
        safeMethodology,
        safeEntryRules,
        safeDescription,
        fast,
        undefined,
        sanitizedExecLogic?.indicators,
        sanitizedTradingTools,
      ),
      compilerSpec: raw.strategy.compilerSpec
        ? (() => {
          const baseSpec: CompiledStrategySpec = {
            explicit_entry_rules: (raw.strategy.compilerSpec.explicit_entry_rules || [])
              .slice(0, 16)
              .map((r, i) => ({
                id: String(r.id || `E${i + 1}`).slice(0, 24),
                description: String(r.description || '').slice(0, 360),
                source_citation: String(r.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
                status:
                  r.status === 'UNSPECIFIED_EXPLICIT_RULE'
                    ? 'UNSPECIFIED_EXPLICIT_RULE'
                    : 'EXPLICIT',
              })),
            explicit_exit_rules: (raw.strategy.compilerSpec.explicit_exit_rules || [])
              .slice(0, 16)
              .map((r, i) => ({
                id: String(r.id || `X${i + 1}`).slice(0, 24),
                description: String(r.description || '').slice(0, 360),
                source_citation: String(r.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
                status:
                  r.status === 'UNSPECIFIED_EXPLICIT_RULE'
                    ? 'UNSPECIFIED_EXPLICIT_RULE'
                    : 'EXPLICIT',
              })),
            risk_management_rules: (raw.strategy.compilerSpec.risk_management_rules || [])
              .slice(0, 12)
              .map((r, i) => ({
                id: String(r.id || `R${i + 1}`).slice(0, 24),
                description: String(r.description || '').slice(0, 360),
                source_citation: String(r.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
                status:
                  r.status === 'UNSPECIFIED_EXPLICIT_RULE'
                    ? 'UNSPECIFIED_EXPLICIT_RULE'
                    : 'EXPLICIT',
              })),
            avoid_conditions: (Array.isArray(raw.strategy.compilerSpec.avoid_conditions)
              ? raw.strategy.compilerSpec.avoid_conditions
              : []
            )
              .slice(0, 12)
              .map((r, i) => ({
                id: String(r.id || `AV${i + 1}`).slice(0, 24),
                description: String(r.description || '').slice(0, 360),
                source_citation: String(r.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
                status:
                  r.status === 'UNSPECIFIED_EXPLICIT_RULE'
                    ? 'UNSPECIFIED_EXPLICIT_RULE'
                    : 'EXPLICIT',
              })),
            pre_entry_checklist: (Array.isArray(raw.strategy.compilerSpec.pre_entry_checklist)
              ? raw.strategy.compilerSpec.pre_entry_checklist
              : []
            )
              .slice(0, 12)
              .map((s) => String(s).slice(0, 260))
              .filter(Boolean),
            risk_reward_ratio: raw.strategy.compilerSpec.risk_reward_ratio
              ? String(raw.strategy.compilerSpec.risk_reward_ratio).slice(0, 60)
              : undefined,
            unspecified_rules: (raw.strategy.compilerSpec.unspecified_rules || [])
              .slice(0, 16)
              .map((s) => String(s).slice(0, 280)),
            golden_examples: (raw.strategy.compilerSpec.golden_examples || [])
              .slice(0, 12)
              .map((g) => ({
                pair: String(g.pair || '').slice(0, 40),
                timeframe: String(g.timeframe || '').slice(0, 20),
                date: String(g.date || '').slice(0, 40),
                entry_price: g.entry_price ? String(g.entry_price).slice(0, 32) : undefined,
                stop_loss: g.stop_loss ? String(g.stop_loss).slice(0, 32) : undefined,
                take_profit: g.take_profit ? String(g.take_profit).slice(0, 32) : undefined,
                zone_high: g.zone_high ? String(g.zone_high).slice(0, 32) : undefined,
                zone_low: g.zone_low ? String(g.zone_low).slice(0, 32) : undefined,
                notes: String(g.notes || '').slice(0, 360),
                source_citation: String(g.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
              })),
            visual_style: (raw.strategy.compilerSpec.visual_style || [])
              .slice(0, 16)
              .map((v) => ({
                element: String(v.element || '').slice(0, 60),
                label: String(v.label || '').slice(0, 60),
                color_hex: /^#[0-9a-f]{3,8}$/i.test(String(v.color_hex || '').trim())
                  ? String(v.color_hex).trim()
                  : '#2962FF',
                line_style:
                  v.line_style === 'dashed' || v.line_style === 'dotted' ? v.line_style : 'solid',
                marker_shape: String(v.marker_shape || 'none').slice(0, 40),
                source_citation: String(v.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
              })),
            trading_tools: sanitizedTradingTools,
            executable_logic: sanitizedExecLogic,
            learning_stage:
              !resolvedEvidenceProfile.is_complete ? '01_EXTRACTED' : '02_SPEC_PENDING',
            operational_definitions: (Array.isArray(raw.strategy.compilerSpec.operational_definitions)
              ? raw.strategy.compilerSpec.operational_definitions
              : []
            )
              .slice(0, 16)
              .map((d: OperationalConceptDefinition) => ({
                concept: String(d?.concept || 'Concept').slice(0, 60),
                operational_definition: String(d?.operational_definition || 'Not explicitly specified in source.').slice(0, 420),
                required_sequence_step:
                  typeof d?.required_sequence_step === 'number' && Number.isFinite(d.required_sequence_step)
                    ? Math.max(1, Math.min(20, Math.round(d.required_sequence_step)))
                    : undefined,
                source_citation: String(d?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
                status: d?.status === 'GAP_UNSPECIFIED' ? 'GAP_UNSPECIFIED' : 'DEFINED',
              })),
            implementation_spec: raw.strategy.compilerSpec.implementation_spec
              ? {
                  strategy_identification: String(raw.strategy.compilerSpec.implementation_spec.strategy_identification || '').slice(0, 600),
                  market_conditions: String(raw.strategy.compilerSpec.implementation_spec.market_conditions || '').slice(0, 600),
                  market_structure: String(raw.strategy.compilerSpec.implementation_spec.market_structure || '').slice(0, 600),
                  liquidity: String(raw.strategy.compilerSpec.implementation_spec.liquidity || '').slice(0, 600),
                  confirmation: String(raw.strategy.compilerSpec.implementation_spec.confirmation || '').slice(0, 600),
                  entry_conditions: String(raw.strategy.compilerSpec.implementation_spec.entry_conditions || '').slice(0, 600),
                  risk_management: String(raw.strategy.compilerSpec.implementation_spec.risk_management || '').slice(0, 600),
                  trade_invalidation: String(raw.strategy.compilerSpec.implementation_spec.trade_invalidation || '').slice(0, 600),
                  chart_representation: String(raw.strategy.compilerSpec.implementation_spec.chart_representation || '').slice(0, 600),
                  backtesting_conditions: String(raw.strategy.compilerSpec.implementation_spec.backtesting_conditions || '').slice(0, 600),
                  unresolved_gaps: Array.from(
                    new Set([
                      ...(Array.isArray(raw.strategy.compilerSpec.implementation_spec.unresolved_gaps)
                        ? raw.strategy.compilerSpec.implementation_spec.unresolved_gaps
                        : []
                      ).map((g: string) => String(g).slice(0, 260)),
                      ...(!resolvedEvidenceProfile.is_complete
                        ? resolvedEvidenceProfile.limitations.map((l) => `[Evidence Gate: ${resolvedEvidenceProfile.access_level}] ${l}`)
                        : []),
                    ]),
                  ).slice(0, 18),
                  approval_status: 'DRAFT_PENDING_APPROVAL',
                  revision_number: 1,
                  revision_notes: [],
                }
              : undefined,
            evidence_profile: resolvedEvidenceProfile,
            parameter_origins: (() => {
              const rawRr = raw.strategy.compilerSpec?.risk_reward_ratio?.trim() || '';
              const rrOrigin: ParameterOrigin =
                rawRr && !/UNSPECIFIED/i.test(rawRr) && /\d/.test(rawRr)
                  ? 'source_derived'
                  : 'unresolved';
              const slOrigin: ParameterOrigin = isConcreteCitation(
                sanitizedExecLogic?.stop_loss_rule?.source_citation,
              )
                ? 'source_derived'
                : 'unresolved';
              const tpOrigin: ParameterOrigin = isConcreteCitation(
                sanitizedExecLogic?.take_profit_rule?.source_citation,
              )
                ? 'source_derived'
                : 'unresolved';
              const sessionOrigin: ParameterOrigin =
                sanitizedExecLogic && sanitizedExecLogic.session_filter.length > 0
                  ? 'source_derived'
                  : 'unresolved';
              const tfOrigin: ParameterOrigin = tfIsValid
                ? 'source_derived'
                : 'unresolved';
              return {
                risk_reward_ratio: rrOrigin,
                stop_loss_rule: slOrigin,
                take_profit_rule: tpOrigin,
                session_filter: sessionOrigin,
                timeframe: tfOrigin,
              } satisfies StrategyParameterOrigins;
            })(),
            rule_preservation_ledger: rulePreservationLedger,
          } satisfies CompiledStrategySpec;

          const semanticCompleteness = evaluateSemanticCompleteness(baseSpec);
          if (semanticCompleteness.hasExecutionCriticalGaps) {
            const existingTexts = new Set(
              ledgerEntries.map((e) => `${e.category}:${String(e.originalValue || '').toLowerCase()}`),
            );
            for (const gap of semanticCompleteness.assessments) {
              if (!gap.blocksExecution) continue;
              const dedupKey = `semantic_gap:${gap.text.toLowerCase()}`;
              if (existingTexts.has(dedupKey)) continue;
              existingTexts.add(dedupKey);
              ledgerEntries.push({
                ruleId: `semantic_gap.${gap.id}`,
                category: 'semantic_gap',
                sourceRef: gap.evidenceRef || gap.sourceArray,
                evidence: gap.domain,
                originalValue: gap.text,
                sanitizedValue: null,
                status: 'unresolved',
                reason: gap.justification,
                required: true,
              });
            }
            if (baseSpec.executable_logic) {
              baseSpec.executable_logic.fidelity_status = 'PARTIAL_RULES_NEED_CLARIFICATION';
            }
          }
          baseSpec.rule_preservation_ledger = summarizeRulePreservationLedger(ledgerEntries);
          baseSpec.semantic_completeness = semanticCompleteness;
          return baseSpec;
        })()
        : undefined,
    },
  };
}

export async function analyzeKnowledgeSource(input: AnalyzeKnowledgeInput): Promise<ExtractedKnowledgeOutput> {
  const ai = getGeminiClient();

  const systemInstruction = `ROLE:
You are a deterministic Trading Rule, Strategy Implementation Specification, and Pine Script Compiler. Treat the provided document, video, transcript, or reference chart screenshots as the PRIMARY SOURCE OF TRUTH.

MANDATORY FOUR-STAGE STRATEGY LEARNING, EXTRACTION, AND IMPLEMENTATION PROTOCOL:
STAGE 01 - COMPREHENSIVE SOURCE ANALYSIS & OPERATIONAL DEFINITIONS:
- Never merely list trading terminology (e.g., "BOS, CHOCH, FVG, Order Block").
- For EVERY relevant concept (BOS, CHOCH, MSS, Liquidity Sweep, FVG, Order Block, Supply/Demand, Entry, Stop Loss, Take Profit), write an OPERATIONAL DEFINITION in compilerSpec.operational_definitions explaining the EXACT price action conditions from the source that qualify it.
- Record required_sequence_step (1, 2, 3...) whenever the source requires concepts to happen in a specific chronological order (for example: Step 1 SSL Sweep -> Step 2 Displacement & CHoCH -> Step 3 FVG Formation -> Step 4 FVG Retest Entry).
- If the source fails to explain a concept sufficiently, mark status: "GAP_UNSPECIFIED" and state what is missing instead of inventing standard SMC/ICT rules.

STAGE 02 - STRATEGY IMPLEMENTATION SPECIFICATION (10 REQUIRED SECTIONS):
Populate compilerSpec.implementation_spec with all 10 explicit sections before the indicator is approved for deployment:
1. strategy_identification (methodology taught)
2. market_conditions (required context/bias/session before strategy applies)
3. market_structure (how swing highs/lows, BOS, CHOCH, MSS are identified)
4. liquidity (how liquidity pools, BSL/SSL, grabs, sweeps are identified)
5. confirmation (required sequence of events, dependencies, confirmations)
6. entry_conditions (exact trigger price action / candle confirmation)
7. risk_management (exact SL, TP, and R:R placement)
8. trade_invalidation (what cancels or voids the setup)
9. chart_representation (how each concept appears visually with colors/labels)
10. backtesting_conditions (how historical setups must be evaluated causally with zero repainting)
List every missing, ambiguous, or conflicting rule in unresolved_gaps.

STAGE 03 - EXECUTABLE RULE, INDICATOR & TRADING TOOL COMPILATION:
- ZERO ASSUMPTIONS: Strictly ignore pre-trained SMC/ICT/indicator defaults. NEVER add EMAs, SMAs, RSI, MACD, Stochastic, Supertrend, or Bollinger Bands unless explicitly stated or shown in the source.
- Record EVERY chart drawing tool or framework taught in the source inside compilerSpec.trading_tools ("fibonacci", "trendline", "channel", "supply_demand", "order_block", "fvg", "liquidity_sweep", "bos_choch", "support_resistance", "session_box", "long_short_position"), including exact levels (e.g. Fibonacci [0.382, 0.5, 0.618, 0.786]), hex colors, and source citations!
- Record EVERY technical indicator explicitly taught or drawn in the source inside executable_logic.indicators ("ema", "sma", "bb", "rsi", "macd", "vwap", "stoch", "supertrend", "atr") with its exact period. Leave executable_logic.indicators EMPTY [] for pure price action strategies.
- Set executable_logic.execution_mode to "ordered_sequence" whenever the source teaches a multi-step chronological sequence (e.g., sweep BEFORE CHoCH BEFORE FVG retest), or "all_conditions" when rules are simultaneous.
- DEFINITION-FIRST PRIMITIVE MAPPING (NO MANDATORY SEMANTIC ASSUMPTIONS):
  * Do NOT assume textbook SMC/ICT definitions for trader-specific acronyms or shorthand (e.g., NEVER assume "CE" means FVG 50% midpoint, NEVER assume "golden pocket" means 0.618, NEVER assume "sweep" or "displacement" uses a default threshold or candle-body percentage unless the source explicitly defines it).
  * FIRST record the trader's own operational definition verbatim in compilerSpec.operational_definitions with an exact source_citation.
  * ONLY map a rule to an executable primitive in long_conditions / short_conditions AFTER the source explicitly establishes both the concept AND its operational meaning/threshold:
    - Available structural/price-action primitives (use ONLY when the source actually defines that mechanic): demand_zone_touch, supply_zone_touch, fvg_retest_bull, fvg_retest_bear, order_block_retest_bull, order_block_retest_bear, fib_retracement_bull, fib_retracement_bear, trendline_bounce_bull, trendline_bounce_bear, trendline_break_up, trendline_break_down, liquidity_sweep_low, liquidity_sweep_high, displacement_candle_bull, displacement_candle_bear, bos_bull, bos_bear, choch_bull, choch_bear, session_range_break_up, session_range_break_down, session_high_sweep, session_low_sweep.
    - Available indicator primitives (ONLY if explicitly stated in the source!): ema_cross_up/down, price_above_ema/below_ema, sma_*, price_above_vwap/below_vwap, rsi_*, macd_*, stoch_cross_up/down, stoch_oversold/overbought, supertrend_bull/bear, bb_*, volume_spike.
  * If the source mentions a term (e.g. "CE", "OB", "FVG", "golden pocket", "displacement") WITHOUT stating how to measure it numerically, mark that concept status: "GAP_UNSPECIFIED" in operational_definitions, add it to unresolved_gaps / missing_details, and DO NOT invent entry_pct, lookback, or min_body_pct thresholds!
  * When the source explicitly specifies operational parameters for Supply/Demand, Trendlines, or Session ranges, preserve them verbatim in the schema fields: zone_source ("pivot_base" | "order_block" | "fvg"), zone_buffer_atr (>= 0), impulse_atr_mult (> 0), pivot_len (integer 2..30), session_window ("HHMM-HHMM"), session_tz (valid IANA timezone), touch_tolerance_atr (>= 0), and tf ("current" | "1h" | "4h" | "1d" | "1w"). Include zone_source/zone_buffer_atr on zone_edge stop_loss_rule and zone_source/session_window/session_tz on opposing_zone/session_extreme take_profit_rule.
- Populate stop_loss_rule and take_profit_rule ONLY from explicit source rules with source_citation. If SL, TP, or Risk:Reward is omitted from the source, mark source_citation as "UNSPECIFIED_EXPLICIT_RULE" and record it in unresolved_gaps rather than inventing a number.
- Only populate session_filter if the source explicitly restricts entries to specific sessions.
- Whenever the source provides verified, cited directional setups, compile faithful long_conditions and/or short_conditions matching ONLY what the source establishes. If the source lacks concrete rules (e.g. thumbnail-only or incomplete video), leave unverified conditions empty rather than fabricating setups and set fidelity_status: "PARTIAL_RULES_NEED_CLARIFICATION".

STAGE 04 - CITATIONS, AVOID RULES, PRE-ENTRY CHECKLIST, RISK:REWARD & EXACT VISUAL MATCHING:
- NEVER paraphrase away thresholds, weaken rules, or distort the indicator design/logic taught in the source.
- Populate compilerSpec.risk_reward_ratio with the exact R:R stated in the source (e.g. "1:3", "1:2.5", or "UNSPECIFIED_EXPLICIT_RULE"). Mirror that exact number in executable_logic.take_profit_rule.value and strategy.params.takeProfitRr when fixed R:R is used.
- Populate compilerSpec.avoid_conditions with EVERY rule stating when NOT to trade, what invalidates a setup, low-probability conditions, news/session blackouts, or prohibited entries.
- Populate compilerSpec.pre_entry_checklist with the exact ordered checklist a trader must verify BEFORE entering a trade.
- Every single rule, operational definition, condition, indicator, avoid condition, and visual style element MUST include an exact source_citation (e.g. "Doc Page 3, Para 2" or "Video 12:45" or "Chart Example 1"). Mark missing items "UNSPECIFIED_EXPLICIT_RULE".
- Extract every concrete trade example (pair, timeframe, date, price levels, zone boundaries, sequence notes) into compilerSpec.golden_examples.
- Extract exact labels, colors (hex codes), line styles (solid, dashed, dotted), and marker shapes into compilerSpec.visual_style.
- For YouTube videos without accessible transcripts or frames, NEVER claim to have watched unaccessible content; explicitly list what could not be accessed in unresolved_gaps.
- Output ONLY valid JSON adhering strictly to the provided schema.

ENGINE SELECTION:
- price_action (DEFAULT for pure price action, market structure, BOS/CHoCH, OB, FVG, liquidity sweeps, S&R, supply/demand, chart/candlestick patterns with no moving averages)
- ema_crossover / rsi_reversion / macd_trend / bollinger_breakout / vwap_pullback / session_breakout (ONLY if explicitly stated in the source)`;

  // Disk-streamed file upload path (supports files of ANY size via Gemini Files API)
  if (input.filePath && fs.existsSync(input.filePath)) {
    const fileLabel = input.title || input.fileName || input.sourceRef;
    const lowerName = (input.fileName || input.sourceRef || input.filePath).toLowerCase();
    const detectedMime = (input.fileMimeType || '').toLowerCase();
    const sizeBytes = input.fileSizeBytes ?? fs.statSync(input.filePath).size;

    const isVideo =
      detectedMime.startsWith('video/') ||
      /\.(mp4|mov|webm|mkv|avi|m4v|flv|wmv|3gp|mpeg|mpg)$/i.test(lowerName);
    const isAudio =
      detectedMime.startsWith('audio/') ||
      /\.(mp3|wav|m4a|ogg|aac|flac|opus|wma)$/i.test(lowerName);
    const isImage =
      detectedMime.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(lowerName);
    const isPdf =
      detectedMime === 'application/pdf' || lowerName.endsWith('.pdf');
    const isBinaryArchiveDoc =
      detectedMime.includes('openxmlformats') ||
      detectedMime.includes('oasis.opendocument') ||
      detectedMime.includes('epub') ||
      detectedMime.includes('zip') ||
      /\.(docx|pptx|xlsx|odt|ods|odp|epub|zip|doc|ppt|xls)$/i.test(lowerName);
    const isTextLike =
      !isVideo &&
      !isAudio &&
      !isImage &&
      !isPdf &&
      !isBinaryArchiveDoc &&
      (detectedMime.startsWith('text/') ||
        detectedMime.includes('json') ||
        detectedMime.includes('csv') ||
        detectedMime === 'application/xml' ||
        detectedMime.endsWith('+xml') ||
        /\.(txt|md|markdown|csv|json|pine|rtf|html?|xml|yaml|yml|log|ini|sql|tsv)$/i.test(lowerName));

    if (isVideo) {
      const videoMime = detectedMime.startsWith('video/')
        ? detectedMime
        : lowerName.endsWith('.webm')
          ? 'video/webm'
          : lowerName.endsWith('.mov')
            ? 'video/quicktime'
            : lowerName.endsWith('.mkv')
              ? 'video/x-matroska'
              : 'video/mp4';
      const uploadStart = Date.now();
      let uploadedRef: GeminiUploadedFileRef | null = null;
      try {
        uploadedRef = await uploadAndWaitForGeminiFile(ai, input.filePath, videoMime, fileLabel, input.onProgress);
        const videoJob =
          input.jobRecord ||
          createJobRecord<ExtractedKnowledgeOutput>({
            ownerId: input.ownerId || 'guest',
            sourceType: 'pdf',
            sourceRef: input.sourceRef || fileLabel,
            title: fileLabel,
            textContent: input.textContent,
          });
        const finished = await runCheckpointedVideoPipeline<ExtractedKnowledgeOutput>(videoJob, {
          segmentOpts: {
            maxWindowSec: input.maxSegmentSec ?? 360,
            overlapSec: input.overlapSec ?? 25,
            maxSegments: 20,
          },
          onProgress: (j) => {
            input.onProgress?.(j.currentStep);
            input.onJobCheckpoint?.(j);
          },
          onSegmentCompleted: (j, seg) => {
            input.onJobCheckpoint?.(j, seg);
          },
          probeOverview: async (jobSignal) =>
            probeVideoOverview(ai, uploadedRef!.uri, {
              mimeType: uploadedRef!.mimeType,
              model: OVERVIEW_VIDEO_MODEL,
              fps: 0.1,
              timeoutMs: 90_000,
              signal: input.signal ? AbortSignal.any([jobSignal, input.signal]) : jobSignal,
            }),
          analyzeSegment: async (window, jobSignal) =>
            extractVideoSegmentEvidence(ai, uploadedRef!.uri, window, {
              mimeType: uploadedRef!.mimeType,
              model: PRIMARY_VIDEO_MODEL,
              thinkingLevel: 'low',
              timeoutMs: 150_000,
              signal: input.signal ? AbortSignal.any([jobSignal, input.signal]) : jobSignal,
              videoTitle: fileLabel,
              userNotes: input.textContent,
            }),
          finalize: async (consolidated, overview, jobSignal) => {
            const compileRes = await createBackgroundInteractionWithPolling(
              ai,
              {
                model: PRIMARY_VIDEO_MODEL,
                system_instruction: systemInstruction,
                input: `Compile the deterministic JSON strategy specification strictly from the verified uploaded video evidence for "${fileLabel}".\n\n${input.textContent ? `Notes: ${input.textContent}\n\n` : ''}${formatConsolidatedEvidenceForCompiler(consolidated)}`,
                generation_config: { thinking_level: 'low' },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
                },
              },
              {
                useBackground: true,
                timeoutMs: 150_000,
                maxRetries: 2,
                signal: input.signal ? AbortSignal.any([jobSignal, input.signal]) : jobSignal,
                fallbackModel: OVERVIEW_VIDEO_MODEL,
              },
            );
            const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(compileRes.output_text);
            const mergedUsage = addTokenUsage(
              addTokenUsage(overview.usage, consolidated.totalUsage),
              compileRes.usage,
            );
            const profile = computeYouTubeEvidenceProfile(
              {
                title: fileLabel,
                frames: [],
                hasStoryboard: false,
                keyframeCount: 0,
                thumbnailOnly: false,
                chapters: overview.chapters.map(
                  (c) => `${Math.floor(c.start_sec / 60)}:${String(c.start_sec % 60).padStart(2, '0')} ${c.topic}`,
                ),
              },
              input.textContent,
              parsed,
              true,
              {
                overview,
                consolidated,
                processingDurationMs: Date.now() - uploadStart,
                apiCalls: videoJob.metrics.apiCalls + compileRes.attempts,
                totalTokens: mergedUsage.totalTokens,
                ingestionMechanism: 'native_gemini_uploaded_video',
              },
            );
            if ((!profile.is_complete || consolidated.conflicts.length > 0) && parsed?.strategy?.compilerSpec?.executable_logic) {
              parsed.strategy.compilerSpec.executable_logic.fidelity_status = 'PARTIAL_RULES_NEED_CLARIFICATION';
            }
            return {
              result: sanitizeExtractedOutput(parsed, fileLabel, profile),
              usage: compileRes.usage,
              apiCalls: compileRes.attempts,
              mechanism: 'native_gemini_uploaded_video',
            };
          },
        });
        if (finished.status === 'cancelled') {
          const err = new Error('INGESTION_CANCELLED');
          err.name = 'AbortError';
          throw err;
        }
        if (finished.result) {
          return finished.result;
        }
        throw new Error(finished.error || 'Uploaded video ingestion failed.');
      } finally {
        await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
      }
    }

    if (isAudio) {
      const audioMime = detectedMime.startsWith('audio/')
        ? detectedMime
        : lowerName.endsWith('.wav')
          ? 'audio/wav'
          : lowerName.endsWith('.m4a')
            ? 'audio/mp4'
            : lowerName.endsWith('.ogg')
              ? 'audio/ogg'
              : 'audio/mpeg';
      let uploadedRef: GeminiUploadedFileRef | null = null;
      try {
        uploadedRef = await uploadAndWaitForGeminiFile(ai, input.filePath, audioMime, fileLabel, input.onProgress);
        const interaction = await createInteractionWithRetry(ai, {
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: [
            {
              type: 'audio',
              mime_type: uploadedRef.mimeType,
              uri: uploadedRef.uri,
            },
            {
              type: 'text',
              text: `Listen thoroughly to this entire trading audio recording (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Extract every explicit trading rule, condition, risk management rule, and example verbatim into structured JSON with timestamp citations.`,
            },
          ],
          generation_config: { thinking_level: 'high' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
          },
          store: false,
        });
        const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
        return sanitizeExtractedOutput(parsed, fileLabel);
      } finally {
        await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
      }
    }

    if (isImage) {
      const imageMime = detectedMime.startsWith('image/')
        ? detectedMime
        : lowerName.endsWith('.png')
          ? 'image/png'
          : lowerName.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
      if (sizeBytes > INLINE_BINARY_MAX_BYTES) {
        let uploadedRef: GeminiUploadedFileRef | null = null;
        try {
          uploadedRef = await uploadAndWaitForGeminiFile(ai, input.filePath, imageMime, fileLabel, input.onProgress);
          const interaction = await createInteractionWithRetry(ai, {
            model: 'gemini-helium',
            system_instruction: systemInstruction,
            input: [
              { type: 'image', mime_type: uploadedRef.mimeType, uri: uploadedRef.uri },
              {
                type: 'text',
                text: `Carefully examine this trading chart/strategy image (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Identify every visual annotation, setup, zone, structure shift, entry/exit rule, stop loss, take profit, and timeframe shown. Do NOT add moving averages or indicators not drawn or taught in the image.`,
              },
            ],
            generation_config: { thinking_level: 'medium' },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
            },
            store: false,
          });
          const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
          return sanitizeExtractedOutput(parsed, fileLabel);
        } finally {
          await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
        }
      }
      const data = fs.readFileSync(input.filePath).toString('base64');
      const interaction = await createInteractionWithRetry(ai, {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: [
          {
            type: 'image',
            mime_type: imageMime as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
            data,
          },
          {
            type: 'text',
            text: `Carefully examine this trading chart/strategy image (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Identify every visual annotation, setup, zone, structure shift, entry/exit rule, stop loss, take profit, and timeframe shown. Do NOT add moving averages or indicators that are not actually drawn or taught in the image.`,
          },
        ],
        generation_config: { thinking_level: 'medium' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
      return sanitizeExtractedOutput(parsed, fileLabel);
    }

    if (isPdf) {
      if (sizeBytes > INLINE_BINARY_MAX_BYTES) {
        let uploadedRef: GeminiUploadedFileRef | null = null;
        try {
          uploadedRef = await uploadAndWaitForGeminiFile(ai, input.filePath, 'application/pdf', fileLabel, input.onProgress);
          const interaction = await createInteractionWithRetry(ai, {
            model: 'gemini-helium',
            system_instruction: systemInstruction,
            input: [
              { type: 'document', mime_type: 'application/pdf', uri: uploadedRef.uri },
              {
                type: 'text',
                text: `Deeply read EVERY page, diagram, and rule in this trading PDF (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Familiarize yourself completely with the exact methodology before extracting anything. Extract its EXACT verbatim trading concepts, step-by-step entry sequence, confluences, invalidation/SL, TP/RR, sessions, and timeframes into structured JSON without paraphrasing away critical conditions or adding moving averages.`,
              },
            ],
            generation_config: { thinking_level: 'high' },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
            },
            store: false,
          });
          const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
          return sanitizeExtractedOutput(parsed, fileLabel);
        } finally {
          await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
        }
      }
      const data = fs.readFileSync(input.filePath).toString('base64');
      const interaction = await createInteractionWithRetry(ai, {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: [
          { type: 'document', mime_type: 'application/pdf', data },
          {
            type: 'text',
            text: `Deeply read EVERY page, diagram, and rule in this trading PDF (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Familiarize yourself completely with the exact methodology before extracting anything. Extract its EXACT verbatim trading concepts, step-by-step entry sequence, confluences, invalidation/SL, TP/RR, sessions, and timeframes into structured JSON without paraphrasing away critical conditions or adding moving averages.`,
          },
        ],
        generation_config: { thinking_level: 'high' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
      return sanitizeExtractedOutput(parsed, fileLabel);
    }

    if (isTextLike) {
      const textData = fs.readFileSync(input.filePath, 'utf8');
      const combined = `${textData}\n${input.textContent || ''}`.trim();
      if (combined.length < 15) {
        throw new Error('The uploaded text document appears empty.');
      }
      return runTextOrLargeBookExtraction(
        ai,
        systemInstruction,
        fileLabel,
        detectedMime || 'text document',
        combined,
        input.onProgress,
      );
    }

    // Binary / Office / Book documents (.docx, .pptx, .xlsx, .epub, .odt, .doc)
    const buf = fs.readFileSync(input.filePath);
    const extractedText = `${input.textContent || ''}\n${extractReadableTextFromBuffer(buf)}`.trim();
    if (extractedText.length < 20) {
      // Fallback: attempt direct Gemini Files API upload for unrecognized binary formats
      let uploadedRef: GeminiUploadedFileRef | null = null;
      try {
        uploadedRef = await uploadAndWaitForGeminiFile(
          ai,
          input.filePath,
          detectedMime || 'application/octet-stream',
          fileLabel,
          input.onProgress,
        );
        const interaction = await createInteractionWithRetry(ai, {
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: [
            { type: 'document', mime_type: uploadedRef.mimeType, uri: uploadedRef.uri },
            {
              type: 'text',
              text: `Read this entire uploaded trading document (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Extract its exact trading rules, conditions, risk management rules, golden examples, and visual styling into structured JSON with exact source citations.`,
            },
          ],
          generation_config: { thinking_level: 'high' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
          },
          store: false,
        });
        const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
        return sanitizeExtractedOutput(parsed, fileLabel);
      } catch {
        throw new Error(
          `Could not read readable content from "${fileLabel}". Try uploading as PDF, DOCX, PPTX, TXT, MD, CSV, JSON, video, audio, or image.`,
        );
      } finally {
        await deleteGeminiFileQuietly(ai, uploadedRef?.name ?? null);
      }
    }
    return runTextOrLargeBookExtraction(
      ai,
      systemInstruction,
      fileLabel,
      detectedMime || 'document',
      extractedText,
      input.onProgress,
    );
  }

  const rawFileBase64 = input.fileBase64 || input.pdfBase64;
  if (rawFileBase64) {
    const parsedData = stripDataUrlPrefix(rawFileBase64);
    const detectedMime = (input.fileMimeType || parsedData.mime || '').toLowerCase();
    const fileLabel = input.title || input.fileName || input.sourceRef;
    const lowerName = (input.fileName || input.sourceRef || '').toLowerCase();

    const isImage =
      detectedMime.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp)$/i.test(lowerName);
    const isPdf =
      detectedMime === 'application/pdf' || lowerName.endsWith('.pdf');
    const isBinaryArchiveDoc =
      detectedMime.includes('openxmlformats') ||
      detectedMime.includes('oasis.opendocument') ||
      detectedMime.includes('epub') ||
      detectedMime.includes('zip') ||
      /\.(docx|pptx|xlsx|odt|ods|odp|epub|zip|doc|ppt|xls)$/i.test(lowerName);
    const isTextLike =
      !isImage &&
      !isPdf &&
      !isBinaryArchiveDoc &&
      (detectedMime.startsWith('text/') ||
        detectedMime.includes('json') ||
        detectedMime.includes('csv') ||
        detectedMime === 'application/xml' ||
        detectedMime.endsWith('+xml') ||
        /\.(txt|md|markdown|csv|json|pine|rtf|html?|xml|yaml|yml|log|ini)$/i.test(lowerName));

    if (isImage) {
      const imageMime = detectedMime.startsWith('image/')
        ? detectedMime
        : lowerName.endsWith('.png')
          ? 'image/png'
          : lowerName.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
      const interaction = await createInteractionWithRetry(ai, {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: [
          {
            type: 'image',
            mime_type: imageMime as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
            data: parsedData.data,
          },
          {
            type: 'text',
            text: `Carefully examine this trading chart/strategy image (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Identify every visual annotation, setup, zone, structure shift, entry/exit rule, stop loss, take profit, and timeframe shown. Do NOT add moving averages or indicators that are not actually drawn or taught in the image.`,
          },
        ],
        generation_config: {
          thinking_level: 'medium',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
      return sanitizeExtractedOutput(parsed, fileLabel);
    }

    if (isPdf) {
      const interaction = await createInteractionWithRetry(ai, {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: [
          {
            type: 'document',
            mime_type: 'application/pdf',
            data: parsedData.data,
          },
          {
            type: 'text',
            text: `Deeply read EVERY page, diagram, and rule in this trading PDF (${fileLabel}). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Familiarize yourself completely with the exact methodology before extracting anything. Extract its EXACT verbatim trading concepts, step-by-step entry sequence, confluences, invalidation/SL, TP/RR, sessions, and timeframes into structured JSON without paraphrasing away critical conditions or adding moving averages.`,
          },
        ],
        generation_config: {
          thinking_level: 'high',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(interaction.output_text);
      return sanitizeExtractedOutput(parsed, fileLabel);
    }

    if (isTextLike) {
      const decodedText = Buffer.from(parsedData.data, 'base64').toString('utf8');
      const combined = `${decodedText}\n${input.textContent || ''}`.trim();
      if (combined.length < 15) {
        throw new Error('The uploaded text document appears empty.');
      }
      return runTextOrLargeBookExtraction(
        ai,
        systemInstruction,
        fileLabel,
        detectedMime || 'text document',
        combined,
        input.onProgress,
      );
    }

    const buf = Buffer.from(parsedData.data, 'base64');
    const extractedText = `${input.textContent || ''}\n${extractReadableTextFromBuffer(buf)}`.trim();
    if (extractedText.length < 20) {
      throw new Error(
        `Could not read readable text from "${fileLabel}". Try uploading as PDF, DOCX, PPTX, TXT, MD, CSV, JSON, image, or paste the key rules.`,
      );
    }
    return runTextOrLargeBookExtraction(
      ai,
      systemInstruction,
      fileLabel,
      detectedMime || 'document',
      extractedText,
      input.onProgress,
    );
  }

  if (input.sourceType === 'pdf' && !rawFileBase64 && !input.filePath) {
    throw new Error('Document file payload is required.');
  }

  if (input.sourceType === 'youtube') {
    const ytUrl = isAllowedYouTubeUrl(input.sourceRef);
    if (!ytUrl) {
      throw new Error('Please provide a valid YouTube URL (youtube.com or youtu.be).');
    }
    const pipelineStart = Date.now();
    const cacheKey = normalizeSourceCacheKey('youtube', ytUrl.toString(), input.textContent);
    if (!input.bypassCache && !input.jobRecord) {
      const cached = getCachedSourceEvidence<ExtractedKnowledgeOutput>(cacheKey);
      if (cached) {
        const cachedProfile = cached.strategy.compilerSpec?.evidence_profile;
        if (cachedProfile) {
          cachedProfile.from_cache = true;
          cachedProfile.ingestion_mechanism = 'cache_hit';
        }
        input.onProgress?.('Loaded validated source evidence from cache (0 redundant video API calls).');
        return cached;
      }
    }

    const fallbackAttempts: IngestionMechanismAttempt[] = [];
    let nativeFallbackReason: string | undefined;
    let totalTokensAcc = emptyTokenUsage();
    let totalApiCalls = 0;

    // Fetch lightweight oEmbed title/author quickly (no blocking on fragile InnerTube during native path)
    input.onProgress?.('Fetching YouTube metadata...');
    const oembedStart = Date.now();
    const oembed = await fetchYouTubeOEmbed(ytUrl);
    fallbackAttempts.push({
      mechanism: 'youtube_oembed',
      attempted: true,
      succeeded: Boolean(oembed?.title),
      durationMs: Date.now() - oembedStart,
      note: oembed?.title ? `title="${oembed.title}"` : 'oEmbed unavailable',
    });

    const baseYtCtx: YouTubeContextResult = {
      title: oembed?.title,
      author: oembed?.author_name,
      frames: [],
      hasStoryboard: false,
      keyframeCount: 0,
      thumbnailOnly: false,
    };

    // STAGE 0 (PRIMARY): Segmented Native Gemini YouTube Video Pipeline
    // IMPORTANT: Do NOT pass mime_type: 'video/mp4' for YouTube URLs, and DO use background polling + segmentation!
    const job =
      input.jobRecord ||
      createJobRecord<ExtractedKnowledgeOutput>({
        ownerId: input.ownerId || 'guest',
        sourceType: 'youtube',
        sourceRef: ytUrl.toString(),
        title: input.title || oembed?.title,
        textContent: input.textContent,
      });

    const externalAbortHandler = () => {
      // External AbortSignal is forwarded cleanly inside callbacks
    };
    input.signal?.addEventListener('abort', externalAbortHandler, { once: true });

    let nativeResult: ExtractedKnowledgeOutput | null = null;
    try {
      const finishedJob = await runCheckpointedVideoPipeline<ExtractedKnowledgeOutput>(job, {
        segmentOpts: {
          maxWindowSec: input.maxSegmentSec ?? 360,
          overlapSec: input.overlapSec ?? 25,
          maxSegments: 20,
        },
        onProgress: (j) => {
          input.onProgress?.(j.currentStep);
          input.onJobCheckpoint?.(j);
        },
        onSegmentCompleted: (j, seg) => {
          input.onJobCheckpoint?.(j, seg);
        },
        probeOverview: async (jobSignal) => {
          const mergedSignal = input.signal
            ? AbortSignal.any([jobSignal, input.signal])
            : jobSignal;
          return probeVideoOverview(ai, ytUrl.toString(), {
            model: OVERVIEW_VIDEO_MODEL,
            fps: 0.1,
            timeoutMs: 90_000,
            signal: mergedSignal,
            useBackground: false,
          });
        },
        analyzeSegment: async (window, jobSignal) => {
          const mergedSignal = input.signal
            ? AbortSignal.any([jobSignal, input.signal])
            : jobSignal;
          return extractVideoSegmentEvidence(ai, ytUrl.toString(), window, {
            model: PRIMARY_VIDEO_MODEL,
            thinkingLevel: 'low',
            timeoutMs: 150_000,
            signal: mergedSignal,
            videoTitle: input.title || oembed?.title,
            userNotes: input.textContent,
            onStatus: (status, elapsedMs) => {
              input.onProgress?.(
                `Studying ${window.label} (${status}, ${Math.round(elapsedMs / 1000)}s)...`,
              );
            },
          });
        },
        finalize: async (consolidated, overview, jobSignal) => {
          const mergedSignal = input.signal
            ? AbortSignal.any([jobSignal, input.signal])
            : jobSignal;
          const compiledPrompt = `Compile the deterministic JSON trading strategy specification strictly from the VERIFIED NATIVE VIDEO EVIDENCE below for "${input.title || oembed?.title || overview.title_on_screen || 'YouTube Strategy'}" (${ytUrl.toString()}).

${input.textContent?.trim() ? `=== USER SUPPLEMENTAL NOTES ===\n${input.textContent.trim()}\n\n` : ''}${formatConsolidatedEvidenceForCompiler(consolidated)}

STRICT ANTI-HALLUCINATION & RULE PRESERVATION INSTRUCTIONS:
1. Reuse ONLY the verified spoken + visual rules, definitions, parameters, golden examples, and visual styles captured from the video above. Do NOT invent textbook SMC/ICT defaults or add indicators not present in the video.
2. Preserve EVERY exact source_citation (MM:SS timestamp) on explicit rules, operational definitions, golden examples, visual styles, stop_loss_rule, and take_profit_rule.
3. Preserve ALL cross-segment conflicts and missing thresholds in compilerSpec.unspecified_rules AND compilerSpec.implementation_spec.unresolved_gaps.
4. If multiple distinct models (e.g., Aggressive vs Conservative) are taught or critical parameters are missing, flag them clearly and set executable_logic.fidelity_status = "PARTIAL_RULES_NEED_CLARIFICATION".
5. If operational parameters (zone_source, zone_buffer_atr, impulse_atr_mult, pivot_len, session_window, session_tz, touch_tolerance_atr, tf) are explicitly stated in the video, preserve them verbatim.`;

          const compileRes = await createBackgroundInteractionWithPolling(
            ai,
            {
              model: PRIMARY_VIDEO_MODEL,
              system_instruction: systemInstruction,
              input: compiledPrompt,
              generation_config: { thinking_level: 'low' },
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
              },
            },
            {
              useBackground: true,
              timeoutMs: 150_000,
              maxRetries: 2,
              signal: mergedSignal,
              fallbackModel: OVERVIEW_VIDEO_MODEL,
            },
          );

          const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(compileRes.output_text);
          const mergedUsage = addTokenUsage(
            addTokenUsage(overview.usage, consolidated.totalUsage),
            compileRes.usage,
          );
          const nativeAttempts: IngestionMechanismAttempt[] = [
            ...fallbackAttempts,
            ...job.checkpoints.fallbackAttempts,
            {
              mechanism: 'native_gemini_segmented_analysis',
              attempted: true,
              succeeded: consolidated.completeCoverage,
              durationMs: consolidated.totalDurationMs,
              note: `segments=${consolidated.segmentsCompleted}/${consolidated.segmentsPlanned} coverage=${consolidated.segmentCoveragePct}% videoTokens=${consolidated.totalUsage.videoTokens}`,
              error:
                consolidated.failedSegmentIndices.length > 0
                  ? `Failed segment indices: ${consolidated.failedSegmentIndices.join(', ')}`
                  : undefined,
            },
            {
              mechanism: 'evidence_reuse_compilation',
              attempted: true,
              succeeded: true,
              durationMs: compileRes.durationMs,
              note: `model=${compileRes.modelUsed} totalTokens=${compileRes.usage.totalTokens} (0 raw video re-uploads)`,
            },
          ];

          const nativeProfile = computeYouTubeEvidenceProfile(
            {
              ...baseYtCtx,
              chapters: overview.chapters.map(
                (c) => `${Math.floor(c.start_sec / 60)}:${String(c.start_sec % 60).padStart(2, '0')} ${c.topic}`,
              ),
            },
            input.textContent,
            parsed,
            true,
            {
              overview,
              consolidated,
              fallbackAttempts: nativeAttempts,
              processingDurationMs: Date.now() - pipelineStart,
              apiCalls: job.metrics.apiCalls + compileRes.attempts,
              totalTokens: mergedUsage.totalTokens,
              ingestionMechanism: 'native_gemini_youtube',
            },
          );

          if (
            (!nativeProfile.is_complete || consolidated.conflicts.length > 0) &&
            parsed?.strategy?.compilerSpec?.executable_logic
          ) {
            parsed.strategy.compilerSpec.executable_logic.fidelity_status =
              'PARTIAL_RULES_NEED_CLARIFICATION';
          }
          if (parsed?.strategy?.compilerSpec) {
            const existingUnsp = Array.isArray(parsed.strategy.compilerSpec.unspecified_rules)
              ? parsed.strategy.compilerSpec.unspecified_rules
              : [];
            const conflictNotes = consolidated.conflicts.map(
              (c) => `[Cross-Segment Conflict: ${c.topic}] ${c.description}`,
            );
            parsed.strategy.compilerSpec.unspecified_rules = Array.from(
              new Set([
                ...conflictNotes,
                ...(!nativeProfile.is_complete ? [nativeProfile.verification_note] : []),
                ...existingUnsp,
              ]),
            ).slice(0, 18);
          }

          const sanitized = sanitizeExtractedOutput(
            parsed,
            input.title || oembed?.title || overview.title_on_screen || 'YouTube Strategy',
            nativeProfile,
          );
          return {
            result: sanitized,
            usage: compileRes.usage,
            apiCalls: compileRes.attempts,
            mechanism: 'native_gemini_youtube',
          };
        },
      });

      totalTokensAcc = addTokenUsage(totalTokensAcc, finishedJob.metrics.tokens);
      totalApiCalls += finishedJob.metrics.apiCalls;

      if (finishedJob.status === 'cancelled') {
        const cancelErr = new Error('INGESTION_CANCELLED');
        cancelErr.name = 'AbortError';
        throw cancelErr;
      }
      if (finishedJob.result && (finishedJob.status === 'completed' || finishedJob.status === 'partial')) {
        nativeResult = finishedJob.result;
        if (finishedJob.status === 'completed') {
          setCachedSourceEvidence(cacheKey, nativeResult, 'youtube');
        }
      } else {
        nativeFallbackReason = finishedJob.error || 'Native Gemini video analysis returned no result.';
        fallbackAttempts.push({
          mechanism: 'native_gemini_youtube',
          attempted: true,
          succeeded: false,
          durationMs: Date.now() - pipelineStart,
          error: nativeFallbackReason,
        });
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      nativeFallbackReason = err instanceof Error ? err.message : String(err);
      fallbackAttempts.push({
        mechanism: 'native_gemini_youtube',
        attempted: true,
        succeeded: false,
        durationMs: Date.now() - pipelineStart,
        error: nativeFallbackReason,
      });
    } finally {
      input.signal?.removeEventListener('abort', externalAbortHandler);
    }

    if (nativeResult) {
      return nativeResult;
    }

    // FALLBACK CHAIN (only when native Gemini video genuinely fails — NEVER hides the failure reason!)
    input.onProgress?.(`Native video unavailable (${nativeFallbackReason?.slice(0, 80)}). Checking transcript & frame fallbacks...`);
    const fbStart = Date.now();
    const ytCtx = await fetchYouTubeContext(ytUrl);
    fallbackAttempts.push({
      mechanism: 'youtube_captions_and_frames_fallback',
      attempted: true,
      succeeded: Boolean((ytCtx.transcript && ytCtx.transcript.length >= 180) || ytCtx.frames.length > 0),
      durationMs: Date.now() - fbStart,
      note: `transcriptChars=${(ytCtx.transcript || '').length} frames=${ytCtx.frames.length} storyboard=${ytCtx.hasStoryboard} thumbnailOnly=${ytCtx.thumbnailOnly}`,
    });

    const metaLines = [
      ytCtx.title ? `Video Title: "${ytCtx.title}"` : '',
      ytCtx.author ? `Channel / Author: ${ytCtx.author}` : '',
      ytCtx.chapters && ytCtx.chapters.length > 0
        ? `Video Chapters / Sections:\n${ytCtx.chapters.join('\n')}`
        : '',
      ytCtx.description ? `Video Description:\n${ytCtx.description}` : '',
      ytCtx.transcript ? `Video Spoken Transcript:\n${ytCtx.transcript}` : '',
      ytCtx.frames.length > 0
        ? `Captured Video Screenshots & Timeline Storyboard Sheets Attached: ${ytCtx.frames.map((f) => f.label).join('; ')}`
        : '',
      input.textContent?.trim() ? `User Notes / Transcript Excerpt:\n${input.textContent.trim()}` : '',
      nativeFallbackReason ? `NOTE: Native video streaming was unavailable (${nativeFallbackReason}).` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const stage2Parts: Array<Record<string, unknown>> = [
      ...ytCtx.frames.map((frame) => ({
        type: 'image',
        mime_type: frame.mimeType,
        data: frame.base64,
      })),
      {
        type: 'text',
        text: `Compile the deterministic JSON specification strictly from the accessible fallback evidence below for ${ytUrl.toString()}:

${metaLines || 'No captions/description/video stream were accessible.'}

STRICT ANTI-HALLUCINATION INSTRUCTIONS:
1. Extract ONLY rules, price coordinates, zone boundaries, labels, colors, line styles, and marker shapes explicitly shown or stated in the accessible evidence.
2. Every rule and visual item inside compilerSpec MUST include an exact source_citation.
3. Do NOT pretend to have watched video segments you could not access. Mark missing rules as "UNSPECIFIED_EXPLICIT_RULE" and list them in compilerSpec.unspecified_rules.`,
      },
    ];

    const fallbackRes = await createBackgroundInteractionWithPolling(
      ai,
      {
        model: PRIMARY_VIDEO_MODEL,
        system_instruction: systemInstruction,
        input: stage2Parts,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: KNOWLEDGE_EXTRACTION_SCHEMA as unknown as Record<string, unknown>,
        },
      },
      {
        useBackground: true,
        timeoutMs: 150_000,
        maxRetries: 1,
        signal: input.signal,
        fallbackModel: OVERVIEW_VIDEO_MODEL,
      },
    );
    totalTokensAcc = addTokenUsage(totalTokensAcc, fallbackRes.usage);
    totalApiCalls += fallbackRes.attempts;

    const parsed = parseJsonResponse<ExtractedKnowledgeOutput>(fallbackRes.output_text);
    const fallbackProfile = computeYouTubeEvidenceProfile(ytCtx, input.textContent, parsed, false, {
      fallbackAttempts,
      fallbackReason: nativeFallbackReason,
      processingDurationMs: Date.now() - pipelineStart,
      apiCalls: totalApiCalls,
      totalTokens: totalTokensAcc.totalTokens,
    });
    if (!fallbackProfile.is_complete && parsed?.strategy?.compilerSpec?.executable_logic) {
      parsed.strategy.compilerSpec.executable_logic.fidelity_status = 'PARTIAL_RULES_NEED_CLARIFICATION';
    }
    if (!fallbackProfile.is_complete && parsed?.strategy?.compilerSpec) {
      const existingUnsp = Array.isArray(parsed.strategy.compilerSpec.unspecified_rules)
        ? parsed.strategy.compilerSpec.unspecified_rules
        : [];
      parsed.strategy.compilerSpec.unspecified_rules = Array.from(
        new Set([
          fallbackProfile.verification_note,
          ...fallbackProfile.limitations.map((l) => `[Evidence Gate: ${fallbackProfile.access_level}] ${l}`),
          ...existingUnsp,
        ]),
      ).slice(0, 18);
    }
    return sanitizeExtractedOutput(
      parsed,
      input.title || ytCtx.title || 'YouTube Strategy',
      fallbackProfile,
    );
  }

  // Book / Text Notes (no 60 KB truncation — large books automatically stream via Files API)
  if (!input.textContent || input.textContent.trim().length < 20) {
    throw new Error('Please provide book text or trading strategy notes (at least 20 characters).');
  }

  return runTextOrLargeBookExtraction(
    ai,
    systemInstruction,
    input.title || input.sourceRef || 'Book Strategy',
    input.sourceType,
    input.textContent.trim(),
    input.onProgress,
  );
}

export interface GenerateMarketStrategyInput {
  analysis: MarketAnalysisReport;
  settings: TradingSettings;
}

export async function generateStrategyFromMarketAnalysis(
  input: GenerateMarketStrategyInput,
): Promise<ExtractedKnowledgeOutput['strategy']> {
  const ai = getGeminiClient();
  const interaction = await ai.interactions.create({
    model: 'gemini-3.5-flash-lite',
    system_instruction:
      'You are an institutional quantitative strategist. Given a 2-month historical market analysis report and user trading settings, design a tailored, backtestable trading strategy optimized for the observed trend, ATR volatility, RSI regime, and session liquidity.',
    input: `2-Month Historical Market Analysis for ${input.analysis.symbol} (${input.analysis.timeframe}):
${JSON.stringify(input.analysis, null, 2)}

User Trading Settings:
- Frequency: ${input.settings.tradingFrequency}
- Active Sessions: ${input.settings.activeSessions.join(', ')}
- Max Trades/Day: ${input.settings.maxTradesPerDay}
- Risk/Trade: ${input.settings.riskPerTradePct}%

Return a structured trading strategy JSON matching the schema.`,
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: (KNOWLEDGE_EXTRACTION_SCHEMA.properties.strategy as unknown) as Record<string, unknown>,
    },
    store: false,
  });

  const rawStrategy = parseJsonResponse<ExtractedKnowledgeOutput['strategy']>(interaction.output_text);
  const sanitized = sanitizeExtractedOutput(
    {
      document: {
        title: `${input.analysis.symbol} 2M Research`,
        summary: input.analysis.opportunitySummary,
        concepts: input.analysis.detectedPatterns,
        indicators: ['EMA-20', 'EMA-50', 'RSI-14', 'ATR-14'],
        rulesSummary: rawStrategy.description,
      },
      strategy: rawStrategy,
    },
    `${input.analysis.symbol} ${input.analysis.trend} Strategy`,
  );
  return sanitized.strategy;
}

export interface ChatTurnInput {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  symbol: string;
  timeframe: Timeframe;
  marketAnalysis: MarketAnalysisReport;
  activeStrategy: TradingStrategy | null;
  settings: TradingSettings;
  sessionStatus: SessionStatusSnapshot;
  tradesTodayCount: number;
  openTradesCount: number;
}

interface GeminiChatStructuredOutput {
  reply: string;
  executionIntent: 'NONE' | 'PROPOSE_ONLY' | 'EXECUTE_CONFIRMED';
  orderSpec?: {
    symbol?: string;
    side?: 'LONG' | 'SHORT';
    stopLoss?: number;
    takeProfit?: number;
    rationale?: TradeRationale;
  };
}

const CHAT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    executionIntent: {
      type: 'string',
      enum: ['NONE', 'PROPOSE_ONLY', 'EXECUTE_CONFIRMED'],
    },
    orderSpec: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        side: { type: 'string', enum: ['LONG', 'SHORT'] },
        stopLoss: { type: 'number' },
        takeProfit: { type: 'number' },
        rationale: {
          type: 'object',
          properties: {
            whyConsidered: { type: 'string' },
            marketConditions: { type: 'string' },
            prevailingTrend: { type: 'string' },
            entryReasoning: { type: 'string' },
          },
          required: ['whyConsidered', 'marketConditions', 'prevailingTrend', 'entryReasoning'],
        },
      },
    },
  },
  required: ['reply', 'executionIntent'],
} as const;

export async function runTradingChatTurn(input: ChatTurnInput): Promise<{
  reply: string;
  tradeTicket?: {
    executed: boolean;
    blockedReason?: string;
    proposedTrade?: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'>;
  };
}> {
  const ai = getGeminiClient();

  const systemInstruction = `You are the StratView AI Trading Strategist integrated into a TradingView charting and execution desk.
You must:
1. Ground every answer in the active 2-month historical market analysis, the loaded document/video strategy (if present), and the user's session & risk settings.
2. NEVER execute a trade unless the user explicitly commands or confirms executing/placing/opening/buying/selling a trade in their latest message.
   - If the user asks for ideas or asks "should I enter?", set executionIntent = "PROPOSE_ONLY" (or "NONE") and explain the setup.
   - ONLY set executionIntent = "EXECUTE_CONFIRMED" when the user explicitly requests to execute/place/open/enter a trade now.
3. Whenever proposing or executing a trade, populate orderSpec with realistic symbol, side ("LONG" or "SHORT"), stopLoss, takeProfit, and all 4 required rationale fields:
   - whyConsidered: concise reason the trade is considered
   - marketConditions: current volatility, RSI/ATR, support/resistance, and session liquidity
   - prevailingTrend: trend direction from the 2-month historical market data
   - entryReasoning: strategic trigger connecting the active strategy rules or price action to the entry price
4. Keep "reply" concise, actionable, and transparent.`;

  const historySnippet = input.history
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'User' : 'Strategist'}: ${h.content}`)
    .join('\n');

  const prompt = `=== ACTIVE MARKET CONTEXT (PRECEDING 2 MONTHS) ===
${JSON.stringify(input.marketAnalysis, null, 2)}

=== ACTIVE DOCUMENT / AI STRATEGY ===
${input.activeStrategy ? JSON.stringify(input.activeStrategy, null, 2) : 'None selected (using independent 2-month technical & structure analysis).'}

=== USER TRADING SETTINGS & SESSION STATUS ===
- Region / Timezone: ${input.settings.region} (${input.sessionStatus.timezone})
- Local Time: ${input.sessionStatus.localTimeFormatted}
- Active Market Sessions Now: ${input.sessionStatus.activeSessionIds.join(', ') || 'Off-Hours'}
- User Allowed Sessions: ${input.settings.activeSessions.join(', ')} (Schedule Enforced: ${input.settings.enforceSessionSchedule})
- Within User Schedule Right Now: ${input.sessionStatus.isWithinUserSchedule}
- Allowed Markets: ${input.settings.allowedMarkets.join(', ')}
- Max Trades Per Day: ${input.settings.maxTradesPerDay} (Used Today: ${input.tradesTodayCount})
- Open Positions: ${input.openTradesCount}
- Risk Per Trade: ${input.settings.riskPerTradePct}%

=== RECENT CHAT HISTORY ===
${historySnippet || '(New conversation)'}

=== USER MESSAGE ===
${input.message}`;

  const interaction = await ai.interactions.create({
    model: 'gemini-3.5-flash-lite',
    system_instruction: systemInstruction,
    input: prompt,
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: CHAT_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
    },
    store: false,
  });

  const parsed = parseJsonResponse<GeminiChatStructuredOutput>(interaction.output_text);

  if (parsed.executionIntent === 'NONE' || !parsed.orderSpec?.side) {
    return { reply: parsed.reply };
  }

  const targetMeta = findSymbolMeta(parsed.orderSpec.symbol || input.symbol);
  const side: 'LONG' | 'SHORT' = parsed.orderSpec.side === 'SHORT' ? 'SHORT' : 'LONG';
  const entryPrice = input.marketAnalysis.currentPrice;
  const atr = Math.max(input.marketAnalysis.atr14, entryPrice * 0.004);
  const slMult = input.activeStrategy?.params.stopLossAtrMult ?? 1.5;
  const rr = input.activeStrategy?.params.takeProfitRr ?? 2.2;
  const decimals = Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, targetMeta.pricescale)))));

  let stopLoss = Number(parsed.orderSpec.stopLoss ?? 0);
  let takeProfit = Number(parsed.orderSpec.takeProfit ?? 0);
  if (side === 'LONG') {
    if (!(stopLoss > 0 && stopLoss < entryPrice)) {
      stopLoss = Number((entryPrice - atr * slMult).toFixed(decimals));
    }
    if (!(takeProfit > entryPrice)) {
      takeProfit = Number((entryPrice + (entryPrice - stopLoss) * rr).toFixed(decimals));
    }
  } else {
    if (!(stopLoss > entryPrice)) {
      stopLoss = Number((entryPrice + atr * slMult).toFixed(decimals));
    }
    if (!(takeProfit > 0 && takeProfit < entryPrice)) {
      takeProfit = Number((entryPrice - (stopLoss - entryPrice) * rr).toFixed(decimals));
    }
  }

  const accountEquity = 100000;
  const riskDollars = accountEquity * (input.settings.riskPerTradePct / 100);
  const stopDist = Math.max(1e-6, Math.abs(entryPrice - stopLoss));
  const quantity = Number((riskDollars / stopDist).toFixed(targetMeta.market === 'forex' ? 0 : 4));

  const rationale: TradeRationale = {
    whyConsidered: (
      parsed.orderSpec.rationale?.whyConsidered ||
      `${side} setup aligned with ${input.activeStrategy?.name ?? '2-month market structure'}.`
    ).slice(0, 1100),
    marketConditions: (
      parsed.orderSpec.rationale?.marketConditions ||
      `RSI(14)=${input.marketAnalysis.rsi14}, ATR=${input.marketAnalysis.atr14} (${input.marketAnalysis.atrPct}%), active session=${input.sessionStatus.currentPrimarySession}.`
    ).slice(0, 1100),
    prevailingTrend: (
      parsed.orderSpec.rationale?.prevailingTrend ||
      `${input.marketAnalysis.trend} (${input.marketAnalysis.trendStrength}, 2M change ${input.marketAnalysis.periodChangePct}%).`
    ).slice(0, 580),
    entryReasoning: (
      parsed.orderSpec.rationale?.entryReasoning ||
      `Entry at ${entryPrice} targeting ${takeProfit} with stop loss at ${stopLoss}.`
    ).slice(0, 1100),
  };

  if (parsed.executionIntent !== 'EXECUTE_CONFIRMED') {
    return { reply: parsed.reply };
  }

  // Enforce user trading guardrails before confirming execution
  const blocks: string[] = [];
  if (!input.settings.allowedMarkets.includes(targetMeta.market)) {
    blocks.push(`Market "${targetMeta.market}" is disabled in your Trading Settings.`);
  }
  if (
    input.settings.allowedSymbols.length > 0 &&
    !input.settings.allowedSymbols.includes(targetMeta.symbol)
  ) {
    blocks.push(`${targetMeta.symbol} is not in your permitted instruments list.`);
  }
  if (input.tradesTodayCount >= input.settings.maxTradesPerDay) {
    blocks.push(
      `Daily limit reached (${input.tradesTodayCount}/${input.settings.maxTradesPerDay} trades executed today in ${input.sessionStatus.timezone}).`,
    );
  }
  if (input.settings.enforceSessionSchedule && !input.sessionStatus.isWithinUserSchedule) {
    blocks.push(
      `Current time (${input.sessionStatus.localTimeFormatted}) is outside your selected sessions (${input.settings.activeSessions.join(', ')}).`,
    );
  }

  if (blocks.length > 0) {
    return {
      reply: `${parsed.reply}\n\nExecution paused by your trading settings: ${blocks.join(' ')}`,
      tradeTicket: {
        executed: false,
        blockedReason: blocks.join(' '),
      },
    };
  }

  return {
    reply: parsed.reply,
    tradeTicket: {
      executed: true,
      proposedTrade: {
        symbol: targetMeta.symbol,
        market: targetMeta.market,
        side,
        entryPrice,
        exitPrice: 0,
        quantity,
        stopLoss,
        takeProfit,
        status: 'OPEN',
        pnl: 0,
        pnlPct: 0,
        session: input.sessionStatus.currentPrimarySession,
        strategyId: input.activeStrategy?.id ?? '',
        strategyName: input.activeStrategy?.name ?? '2-Month Market Research',
        rationale,
        tradeDate: input.sessionStatus.tradeDateLocal,
      },
    },
  };
}

export interface PineSynthesisOutput {
  pineCode: string;
  comprehensionSummary: string;
  detectedEngineType: StrategyEngineType;
  visualSpec: StrategyVisualSpec;
}

const PINE_SYNTHESIS_SCHEMA = {
  type: 'object',
  properties: {
    pineCode: { type: 'string' },
    comprehensionSummary: { type: 'string' },
    detectedEngineType: {
      type: 'string',
      enum: [
        'price_action',
        'ema_crossover',
        'rsi_reversion',
        'macd_trend',
        'bollinger_breakout',
        'vwap_pullback',
        'session_breakout',
      ],
    },
    visualSpec: {
      type: 'object',
      properties: {
        style: {
          type: 'string',
          enum: [
            'clean_price_action',
            'ema_trend',
            'rsi_oscillator',
            'macd_trend',
            'bollinger',
            'vwap',
            'session_box',
          ],
        },
        showKeyLevels: { type: 'boolean' },
        showZones: { type: 'boolean' },
        showBosMarkers: { type: 'boolean' },
        showLiquiditySweeps: { type: 'boolean' },
        showEmaLines: { type: 'boolean' },
        maxStructureLabels: { type: 'integer' },
        swingLookback: { type: 'integer' },
        comprehensionNote: { type: 'string' },
      },
      required: [
        'style',
        'showKeyLevels',
        'showZones',
        'showBosMarkers',
        'showLiquiditySweeps',
        'showEmaLines',
        'maxStructureLabels',
        'swingLookback',
      ],
    },
  },
  required: ['pineCode', 'comprehensionSummary', 'detectedEngineType', 'visualSpec'],
} as const;

function ensurePineV6Header(code: string): string {
  const trimmed = code.trim();
  if (/\/\/@version=\d+/i.test(trimmed)) {
    return trimmed.replace(/\/\/@version=\d+/i, '//@version=6');
  }
  return `//@version=6\n${trimmed}`;
}

export async function generateOrRectifyPineWithGemini(input: {
  strategy: TradingStrategy;
  rectificationNotes?: string;
  symbol?: string;
  timeframe?: string;
}): Promise<PineSynthesisOutput> {
  const ai = getGeminiClient();
  const { strategy, rectificationNotes, symbol, timeframe } = input;

  const systemInstruction = `You are a Principal TradingView Pine Script v6 Engineer and Quantitative Strategy Architect.
Before writing a single line of code, you must DEEPLY STUDY the entire strategy specification, its methodology, top-down structure, entry rules, exit rules, and any user rectification notes.

CRITICAL FIDELITY RULES:
1. Pure Price Action / Top-Down / ICT / SMC / S&R / Supply-Demand / Candlestick strategies:
   - Set detectedEngineType = "price_action" and visualSpec.style = "clean_price_action", visualSpec.showEmaLines = false.
   - Do NOT write ta.ema(), ta.sma(), ta.rsi(), or moving average crossovers in the Pine Script unless explicitly required by the user's strategy rules!
   - Implement ONLY the specific price-action concepts explicitly established in compilerSpec.explicit_entry_rules, compilerSpec.operational_definitions, compilerSpec.trading_tools, and compilerSpec.executable_logic! Do NOT add generic pivot highs/lows, Supply/Demand boxes, Order Blocks, FVGs, liquidity sweeps, or BOS/CHoCH unless the strategy specification actually requires them.
   - Set visualSpec.maxStructureLabels to 2 only when structural BOS/CHoCH labels are explicitly part of the strategy (otherwise 0).
2. Indicator-based strategies (EMA, RSI, MACD, Bollinger, VWAP, Session Breakout):
   - Match the exact indicator formulas, periods, and thresholds described in the strategy rules.
3. Parameter Origin Hygiene (ZERO SILENT DEFAULTS):
   - Treat every parameter as strictly one of three categories: SOURCE-DERIVED, USER-CONFIGURED, or UNRESOLVED.
   - NEVER silently substitute a hardcoded Risk:Reward ratio, swing lookback, FVG midpoint, or Fibonacci level when marked UNRESOLVED; expose unresolved values as clearly commented input.* parameters labeled "(UNRESOLVED IN SOURCE — user configurable)" and explicitly flag them in comprehensionSummary.
4. PINE SCRIPT v6 MASTERY (TradersPost/pinescript-agents & pine-debugger rules):
   - Always begin with //@version=6 on line 1. Never emit v4/v5 syntax (transp=, study(), security()).
   - For strategy() scripts, place //@strategy_alert_message {{strategy.order.alert_message}} on the line immediately after strategy(...).
   - CHRONOLOGICAL MULTI-STEP SEQUENCING (CRITICAL): When executable_logic.execution_mode is "ordered_sequence" (e.g., Liquidity Sweep -> BOS/CHOCH -> FVG Retracement), NEVER AND all steps on the exact same single candle (step1 and step2 and step3). Instead, hoist every step's raw boolean to global scope and record its last true bar_index (var int step1Bar = na; if step1Raw => step1Bar := bar_index), then verify strict causal ordering (not na(step1Bar) and step1Bar <= step2Bar and ... and (bar_index - step1Bar <= seqMaxBars)) triggered on the final confirmation/entry step!
   - HIGHER TIMEFRAME ALIGNMENT (NON-REPAINTING): Whenever htf_timeframe or top-down HTF rules are specified in the source (4H, Daily, Weekly), emit hoisted request.security(syminfo.tickerid, htfTf, expr[1], lookahead=barmerge.lookahead_off) — ZERO repainting, never inside if/for blocks!
   - AVOID / INVALIDATION CONDITIONS & PRE-ENTRY CHECKLIST: Encode measurable avoid/no-trade conditions as explicit runtime boolean guards (not avoidCond) and document any subjective avoid rules and the full pre-entry checklist in header comments and an optional table.new(...) status monitor gated by input.bool(false, "Show Rules & Status Table").
   - SESSION FILTERS: Use DST-aware exchange timezones ("Asia/Tokyo" 0900-1800, "Europe/London" 0800-1700, "America/New_York" 0800-1700) — never hardcode fixed UTC offsets.
   - SAFE SL/TP & R:R MATH: Guard stop distance with math.max(syminfo.mintick * 10, math.abs(close - sl)) so stop loss can never invert or equal entry price, and derive Take Profit directly from the source Risk:Reward ratio or stated exit target.
   - For-loop breaking change (March 2025): NEVER mutate a collection inside a traditional for i = 0 to array.size(arr) loop. Always prefer for...in or cache the loop bound before the loop.
   - Single-line ternaries whenever possible; keep line-continuation indentation odd (not multiples of 4) outside parentheses.
   - Hoist ALL ta.*, request.security(), plot(), plotshape(), and alertcondition() calls to top-level global scope (never inside if/for blocks).
   - Never pass force_overlay=true to barcolor(). Use explicit xloc=xloc.bar_time when projecting zones across timeframe shifts.
5. Explain concisely in comprehensionSummary every source rule you translated, the exact execution sequence, R:R origin (SOURCE-DERIVED vs UNRESOLVED), HTF filter, avoid conditions, and flag anything left unspecified in the source instead of inventing defaults.`;

  const spec = strategy.compilerSpec;
  const rawRrLabel = spec?.risk_reward_ratio?.trim();
  const hasSourceRr = Boolean(rawRrLabel && !/UNSPECIFIED/i.test(rawRrLabel) && /\d/.test(rawRrLabel));
  const rrPromptLine = hasSourceRr
    ? `SOURCE-DERIVED (${rawRrLabel})`
    : `UNRESOLVED — NOT STATED IN SOURCE (do NOT substitute a hardcoded source R:R; expose as an explicitly labeled user-configurable input with a comment noting the source omitted R:R)`;
  const evidenceGateLine = spec?.evidence_profile
    ? `${spec.evidence_profile.access_level} (${spec.evidence_profile.is_complete ? 'COMPLETE' : 'INCOMPLETE — DO NOT CLAIM FULL FIDELITY'}) — ${spec.evidence_profile.verification_note}`
    : 'Legacy strategy (no evidence_profile recorded)';

  const prompt = `Study this complete trading strategy specification carefully and produce an accurate, compilable //@version=6 Pine Script representation + chart visual specification that faithfully mirrors EVERY documented rule:

Strategy Name: ${strategy.name}
Methodology: ${strategy.methodology}
Preferred Timeframe: ${timeframe || strategy.timeframe}
Active Symbol Context: ${symbol || strategy.preferredSymbols?.[0] || 'Multi-market'}
Classified Engine Type: ${strategy.engineType}
Description: ${strategy.description}
Evidence Completeness Gate: ${evidenceGateLine}

Entry Rules:
${strategy.entryRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Exit & Risk Rules:
${strategy.exitRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Risk:Reward Ratio: ${rrPromptLine}
Parameter Origins: ${spec?.parameter_origins ? JSON.stringify(spec.parameter_origins) : 'UNSPECIFIED'}
User-Configured UI Params (ONLY use where source left parameter UNRESOLVED and mark clearly as user-configurable): ${JSON.stringify(strategy.params)}
${spec?.explicit_entry_rules?.length ? `\nExplicit Entry Rules With Source Citations:\n${JSON.stringify(spec.explicit_entry_rules, null, 2)}` : ''}
${spec?.explicit_exit_rules?.length ? `\nExplicit Exit Rules With Source Citations:\n${JSON.stringify(spec.explicit_exit_rules, null, 2)}` : ''}
${spec?.risk_management_rules?.length ? `\nRisk Management Rules With Source Citations:\n${JSON.stringify(spec.risk_management_rules, null, 2)}` : ''}
${spec?.pre_entry_checklist?.length ? `\nPre-Entry Confirmation Checklist:\n${spec.pre_entry_checklist.map((item, i) => `${i + 1}. ${item}`).join('\n')}` : ''}
${spec?.avoid_conditions?.length ? `\nAvoid / No-Trade / Invalidation Conditions (MUST guard or document):\n${JSON.stringify(spec.avoid_conditions, null, 2)}` : ''}
${spec?.operational_definitions?.length ? `\nAuthor Operational Definitions (DO NOT replace with generic textbook definitions):\n${JSON.stringify(spec.operational_definitions, null, 2)}` : ''}
${spec?.trading_tools?.length ? `\nTrading Tools Referenced In Source:\n${JSON.stringify(spec.trading_tools, null, 2)}` : ''}
${spec?.implementation_spec ? `\n10-Section Strategy Implementation Specification:\n${JSON.stringify(spec.implementation_spec, null, 2)}` : ''}
${spec?.executable_logic ? `\nExact Compiled Executable Logic (MUST mirror verbatim — do NOT add unlisted indicators or rules):\n${JSON.stringify(spec.executable_logic, null, 2)}` : ''}
${spec?.visual_style?.length ? `\nExact Visual Styling From Source (MUST reuse exact labels & hex colors):\n${JSON.stringify(spec.visual_style, null, 2)}` : ''}
${spec?.golden_examples?.length ? `\nGolden Reference Examples From Source:\n${JSON.stringify(spec.golden_examples, null, 2)}` : ''}
${strategy.pineScript ? `\nExisting Pine Script Draft:\n${strategy.pineScript.slice(0, 8000)}` : ''}
${rectificationNotes?.trim() ? `\nUser Rectification Request:\n${rectificationNotes.trim()}` : ''}

Return strictly conforming JSON with clean, working //@version=6 Pine Script that implements ONLY the exact documented rules, sequence, HTF alignment, R:R, avoid conditions, indicators, colors, and labels above.`;

  const interaction = await createInteractionWithRetry(ai, {
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: prompt,
    generation_config: { thinking_level: 'high' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: PINE_SYNTHESIS_SCHEMA as unknown as Record<string, unknown>,
    },
    store: false,
  });

  const parsed = parseJsonResponse<PineSynthesisOutput>(interaction.output_text);
  const resolvedSwingLookback =
    typeof parsed.visualSpec?.swingLookback === 'number' &&
    Number.isFinite(parsed.visualSpec.swingLookback) &&
    parsed.visualSpec.swingLookback > 0
      ? Math.round(parsed.visualSpec.swingLookback)
      : spec?.executable_logic?.long_conditions?.find((c) => typeof c.lookback === 'number' && c.lookback > 0)
          ?.lookback ??
        spec?.executable_logic?.short_conditions?.find((c) => typeof c.lookback === 'number' && c.lookback > 0)
          ?.lookback ??
        strategy.visualSpec?.swingLookback ??
        10;
  const safeSpec = buildVisualSpecForStrategy(
    parsed.detectedEngineType,
    strategy.methodology,
    strategy.entryRules,
    strategy.description,
    resolvedSwingLookback,
    parsed.comprehensionSummary,
  );
  return {
    pineCode: ensurePineV6Header(parsed.pineCode),
    comprehensionSummary: parsed.comprehensionSummary.trim(),
    detectedEngineType: parsed.detectedEngineType,
    visualSpec: {
      ...safeSpec,
      ...parsed.visualSpec,
      maxStructureLabels: Math.max(0, Math.min(3, parsed.visualSpec?.maxStructureLabels ?? 2)),
      comprehensionNote: parsed.comprehensionSummary.trim(),
    },
  };
}

interface PineComprehensionSchemaOutput {
  name: string;
  methodology: string;
  engineType: StrategyEngineType;
  params: {
    fastPeriod: number;
    slowPeriod: number;
    rsiPeriod: number;
    rsiOverbought: number;
    rsiOversold: number;
    stopLossAtrMult: number;
    takeProfitRr: number;
    riskPerTradePct: number;
  };
  entryRules: string[];
  exitRules: string[];
  description: string;
  comprehensionSummary: string;
  visualSpec: StrategyVisualSpec;
}

const PINE_COMPREHENSION_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    methodology: { type: 'string' },
    engineType: {
      type: 'string',
      enum: [
        'price_action',
        'ema_crossover',
        'rsi_reversion',
        'macd_trend',
        'bollinger_breakout',
        'vwap_pullback',
        'session_breakout',
      ],
    },
    params: KNOWLEDGE_EXTRACTION_SCHEMA.properties.strategy.properties.params,
    entryRules: { type: 'array', items: { type: 'string' } },
    exitRules: { type: 'array', items: { type: 'string' } },
    description: { type: 'string' },
    comprehensionSummary: { type: 'string' },
    visualSpec: PINE_SYNTHESIS_SCHEMA.properties.visualSpec,
  },
  required: [
    'name',
    'methodology',
    'engineType',
    'params',
    'entryRules',
    'exitRules',
    'description',
    'comprehensionSummary',
    'visualSpec',
  ],
} as const;

export async function comprehendPineScriptWithGemini(input: {
  code: string;
  timeframe: Timeframe;
  symbol: string;
}): Promise<{
  strategy: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  comprehensionSummary: string;
}> {
  const ai = getGeminiClient();

  const systemInstruction = `You are an expert TradingView Pine Script v6 analyst.
Deeply read and comprehend the user's Pine Script (including //@version=6) indicator or strategy source code before classifying or compiling it.
Determine the TRUE methodology taught by the script:
- If the script detects Swing Pivots (ta.pivothigh/ta.pivotlow), Support/Resistance lines, Fair Value Gaps (FVG), Order Blocks, Supply & Demand zones (box.new), Break of Structure (BOS), Change of Character (CHoCH), Liquidity Sweeps, Candlestick patterns, or Session Ranges WITHOUT using Moving Average crossovers as the primary trigger -> classify engineType = "price_action" and visualSpec.showEmaLines = false.
- ONLY choose ema_crossover, rsi_reversion, macd_trend, bollinger_breakout, vwap_pullback, or session_breakout when the Pine Script actually implements that logic.
- Flag Pine v6 compliance details (for...in vs cached bounds, lookahead=barmerge.lookahead_off, hoisted global ta.* calls, force_overlay misuse on barcolor(), missing //@strategy_alert_message) when relevant to comprehensionSummary.
- Extract accurate step-by-step entryRules, exitRules, numeric parameters, and visualSpec so the chart renders the exact intended strategy cleanly (maxStructureLabels <= 2 for clean uncluttered charts).`;

  const interaction = await createInteractionWithRetry(ai, {
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: `Chart Symbol: ${input.symbol} | Timeframe: ${input.timeframe}

Pine Script Code to Comprehend:
\`\`\`pinescript
${input.code.slice(0, 35000)}
\`\`\`

Analyze the script thoroughly and return the exact compiled TradingStrategy configuration as JSON.`,
    generation_config: { thinking_level: 'high' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: PINE_COMPREHENSION_SCHEMA as unknown as Record<string, unknown>,
    },
    store: false,
  });

  const parsed = parseJsonResponse<PineComprehensionSchemaOutput>(interaction.output_text);
  const clamp = (n: number, min: number, max: number, dflt: number) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;

  const fastPeriod = Math.round(clamp(parsed.params?.fastPeriod, 2, 100, 10));
  const slowPeriod = Math.round(clamp(parsed.params?.slowPeriod, Math.max(fastPeriod + 2, 5), 200, 21));

  const fallbackVisual = buildVisualSpecForStrategy(
    parsed.engineType,
    parsed.methodology,
    parsed.entryRules || [],
    parsed.description || '',
    fastPeriod,
    parsed.comprehensionSummary,
  );

  return {
    comprehensionSummary: (parsed.comprehensionSummary || parsed.methodology).trim(),
    strategy: {
      docId: '',
      name: (parsed.name || 'Pine Custom Strategy').slice(0, 150),
      sourceLabel: 'Pine Editor Study',
      methodology: (parsed.methodology || 'Compiled Pine Script v6 Strategy').slice(0, 280),
      timeframe: input.timeframe,
      preferredSymbols: [input.symbol],
      preferredSessions: ['london', 'new_york'],
      engineType: parsed.engineType,
      params: {
        fastPeriod,
        slowPeriod,
        rsiPeriod: Math.round(clamp(parsed.params?.rsiPeriod, 2, 50, 14)),
        rsiOverbought: clamp(parsed.params?.rsiOverbought, 55, 90, 70),
        rsiOversold: clamp(parsed.params?.rsiOversold, 10, 45, 30),
        stopLossAtrMult: clamp(parsed.params?.stopLossAtrMult, 0.4, 6, 1.5),
        takeProfitRr: clamp(parsed.params?.takeProfitRr, 1, 8, 2.0),
        riskPerTradePct: clamp(parsed.params?.riskPerTradePct, 0.25, 5, 1.0),
      },
      entryRules:
        parsed.entryRules?.length > 0
          ? parsed.entryRules.slice(0, 10).map((r) => String(r).slice(0, 280))
          : ['Follow the compiled Pine Script v6 structural conditions.'],
      exitRules:
        parsed.exitRules?.length > 0
          ? parsed.exitRules.slice(0, 8).map((r) => String(r).slice(0, 280))
          : ['Structural Stop Loss and stated Risk:Reward target.'],
      description: (parsed.description || parsed.comprehensionSummary || 'Compiled Pine Script v6 strategy.').slice(0, 3800),
      isActive: true,
      pineScript: ensurePineV6Header(input.code),
      visualSpec: {
        ...fallbackVisual,
        ...parsed.visualSpec,
        maxStructureLabels: Math.max(0, Math.min(3, parsed.visualSpec?.maxStructureLabels ?? 2)),
        comprehensionNote: (parsed.comprehensionSummary || parsed.methodology).trim(),
      },
    },
  };
}

export async function transcribeAudioWithGemini(input: {
  audioBase64: string;
  mimeType: string;
  hint?: string;
}): Promise<{ transcript: string }> {
  const audioAi = getAudioGeminiClient();
  const cleanMime = (input.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
  const promptText = input.hint?.trim()
    ? `Transcribe this spoken trading request verbatim and accurately. Domain vocabulary hint: ${input.hint.trim()}. Return ONLY the clean spoken transcript with proper punctuation, no explanations or markdown.`
    : 'Transcribe this spoken trading request verbatim and accurately. Preserve trading terms faithfully (such as BOS, CHOCH, MSS, FVG, Order Block, Supply, Demand, Liquidity Sweep, Stop Loss, Take Profit, Risk to Reward, Pine Script, Asian, London, New York session, timeframes like 5m/15m/30m/1h/4h/1D, and ticker/currency pair names). Return ONLY the clean spoken transcript with proper punctuation.';

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: input.audioBase64,
        mime_type: cleanMime,
      },
      {
        type: 'text',
        text: promptText,
      },
    ],
    store: false,
  });

  const transcript = (interaction.output_text || '').trim();
  return { transcript };
}

function stripForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`+/g, '')
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_]+)_{1,3}/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-•▪▸►◆◇★☆✓✔✕✖✗→⇒⟶]+\s+/gm, '')
    .replace(/\b(\d+):(\d+)\b/g, '$1 to $2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3200);
}

export async function synthesizeSpeechWithGemini(input: {
  text: string;
  voice?: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
}): Promise<{ audioBase64: string; mimeType: string }> {
  const cleanText = stripForSpeech(input.text);
  if (!cleanText) {
    throw new Error('No readable text provided for speech synthesis.');
  }
  const audioAi = getAudioGeminiClient();
  const voice = input.voice || 'Kore';

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.8-flash-lite-tts',
    input: [
      {
        type: 'text',
        text: cleanText,
        annotations: [
          {
            type: 'speech_metadata',
            style: 'Clear, calm, articulate trading analyst reading a concise briefing',
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: 'en-US',
          voice,
        },
      ],
    },
    store: false,
  });

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Speech synthesis returned empty audio.');
  }
  return {
    audioBase64: audio.data,
    mimeType: audio.mime_type || 'audio/wav',
  };
}

export function getGeminiVideoCapabilities(): VideoCapabilitiesReport {
  let ai: GoogleGenAI | null = null;
  try {
    ai = getGeminiClient();
  } catch {
    ai = null;
  }
  return probeGeminiVideoCapabilities(ai);
}
