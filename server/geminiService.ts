import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { GoogleGenAI } from '@google/genai';
import type {
  CompiledStrategySpec,
  ExecutableConditionType,
  ExecutableEntryCondition,
  ExecutableIndicatorSpec,
  ExecutableStrategyLogic,
  ExtractedTradingTool,
  MarketAnalysisReport,
  OperationalConceptDefinition,
  SessionStatusSnapshot,
  StrategyEngineType,
  StrategyImplementationSpec,
  StrategyVisualSpec,
  Timeframe,
  TradeRationale,
  TradeRecord,
  TradingSessionId,
  TradingSettings,
  TradingStrategy,
} from '../src/types/trading';
import { findSymbolMeta } from './marketData';
import { buildVisualSpecForStrategy } from './pineInterpreter';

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

async function fetchYouTubeContext(ytUrl: URL): Promise<{
  title?: string;
  author?: string;
  description?: string;
  transcript?: string;
  chapters?: string[];
  frames: CapturedVideoFrame[];
}> {
  const oembed = await fetchYouTubeOEmbed(ytUrl);
  const videoId = extractYouTubeVideoId(ytUrl);
  if (!videoId) {
    return { title: oembed?.title, author: oembed?.author_name, frames: [] };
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

    return {
      title,
      author,
      description: description.slice(0, 8000),
      transcript,
      chapters,
      frames,
    };
  } catch {
    return { title: oembed?.title, author: oembed?.author_name, frames: [] };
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
  const modelsToTry = [params.model, 'gemini-3.5-flash-lite'].filter(
    (m, i, arr) => arr.indexOf(m) === i,
  );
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
        await new Promise((r) => setTimeout(r, 900));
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
    return sanitizeExtractedOutput(parsed, fileLabel);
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
    return sanitizeExtractedOutput(parsed, fileLabel);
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
                      tf: { type: 'string', enum: ['current', '1h', '4h', '1d'] },
                      session: { type: 'string', enum: ['asian', 'london', 'new_york'] },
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
                      tf: { type: 'string', enum: ['current', '1h', '4h', '1d'] },
                      session: { type: 'string', enum: ['asian', 'london', 'new_york'] },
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

function sanitizeExecutableLogic(
  raw: ExecutableStrategyLogic | undefined,
  validSessions: TradingSessionId[],
): ExecutableStrategyLogic | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const cleanConds = (list: ExecutableEntryCondition[] | undefined): ExecutableEntryCondition[] =>
    (Array.isArray(list) ? list : [])
      .filter((c) => c && VALID_EXEC_CONDITION_TYPES.has(c.type))
      .slice(0, 8)
      .map((c) => ({
        type: c.type,
        label: String(c.label || c.type.replace(/_/g, ' ')).slice(0, 120),
        source_citation: String(c.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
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
        tf: c.tf === '1h' || c.tf === '4h' || c.tf === '1d' || c.tf === 'current' ? c.tf : undefined,
        session: c.session && validSessions.includes(c.session) ? c.session : undefined,
      }));

  const validIndicators = new Set<ExecutableIndicatorSpec['type']>([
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
  const indicators: ExecutableIndicatorSpec[] = (Array.isArray(raw.indicators) ? raw.indicators : [])
    .filter((ind) => ind && validIndicators.has(ind.type))
    .slice(0, 8)
    .map((ind) => ({
      type: ind.type,
      period: Math.max(2, Math.min(300, Math.round(Number(ind.period) || 14))),
      label: ind.label ? String(ind.label).slice(0, 60) : undefined,
      color_hex:
        ind.color_hex && /^#[0-9a-f]{3,8}$/i.test(ind.color_hex.trim())
          ? ind.color_hex.trim()
          : undefined,
      source_citation: String(ind.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
    }));

  const longConditions = cleanConds(raw.long_conditions);
  const shortConditions = cleanConds(raw.short_conditions);
  const validSlModes = new Set(['sweep_wick', 'swing_low_high', 'zone_edge', 'prev_candle', 'atr_multiple', 'fixed_pct']);
  const validTpModes = new Set(['fixed_rr', 'opposing_swing', 'opposing_zone', 'session_extreme', 'atr_multiple', 'fixed_pct']);

  const slMode = validSlModes.has(raw.stop_loss_rule?.mode)
    ? raw.stop_loss_rule.mode
    : 'swing_low_high';
  const tpMode = validTpModes.has(raw.take_profit_rule?.mode)
    ? raw.take_profit_rule.mode
    : 'fixed_rr';

  const hasTriggers = longConditions.length > 0 || shortConditions.length > 0;
  return {
    direction:
      raw.direction === 'long_only' || raw.direction === 'short_only' ? raw.direction : 'both',
    execution_mode:
      raw.execution_mode === 'ordered_sequence' ? 'ordered_sequence' : 'all_conditions',
    session_filter: (Array.isArray(raw.session_filter) ? raw.session_filter : []).filter((s) =>
      validSessions.includes(s),
    ),
    htf_timeframe:
      raw.htf_timeframe === '1h' ||
      raw.htf_timeframe === '4h' ||
      raw.htf_timeframe === '1d' ||
      raw.htf_timeframe === '1w'
        ? raw.htf_timeframe
        : undefined,
    indicators,
    long_conditions: longConditions,
    short_conditions: shortConditions,
    stop_loss_rule: {
      mode: slMode,
      value: Number.isFinite(Number(raw.stop_loss_rule?.value)) ? Number(raw.stop_loss_rule.value) : 0.25,
      lookback:
        typeof raw.stop_loss_rule?.lookback === 'number' && Number.isFinite(raw.stop_loss_rule.lookback)
          ? Math.max(5, Math.min(40, Math.round(raw.stop_loss_rule.lookback)))
          : undefined,
      description: String(raw.stop_loss_rule?.description || 'Stop loss per source rule').slice(0, 200),
      source_citation: String(raw.stop_loss_rule?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
    },
    take_profit_rule: {
      mode: tpMode,
      value: Number.isFinite(Number(raw.take_profit_rule?.value)) ? Number(raw.take_profit_rule.value) : 2.0,
      description: String(raw.take_profit_rule?.description || 'Take profit per source rule').slice(0, 200),
      source_citation: String(raw.take_profit_rule?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120),
    },
    fidelity_status:
      hasTriggers && raw.fidelity_status === 'EXACT_COMPILED'
        ? 'EXACT_COMPILED'
        : 'PARTIAL_RULES_NEED_CLARIFICATION',
    missing_details: (Array.isArray(raw.missing_details) ? raw.missing_details : [])
      .slice(0, 12)
      .map((s) => String(s).slice(0, 240)),
  };
}

function sanitizeExtractedOutput(raw: ExtractedKnowledgeOutput, fallbackTitle: string): ExtractedKnowledgeOutput {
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

  const sanitizedExecLogic = sanitizeExecutableLogic(raw.strategy.compilerSpec?.executable_logic, validSessions);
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
      timeframe: validTfs.includes(raw.strategy.timeframe) ? raw.strategy.timeframe : '1h',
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
        ? {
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
            learning_stage: '02_SPEC_PENDING',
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
                  unresolved_gaps: (Array.isArray(raw.strategy.compilerSpec.implementation_spec.unresolved_gaps)
                    ? raw.strategy.compilerSpec.implementation_spec.unresolved_gaps
                    : []
                  )
                    .slice(0, 16)
                    .map((g: string) => String(g).slice(0, 260)),
                  approval_status: 'DRAFT_PENDING_APPROVAL',
                  revision_number: 1,
                  revision_notes: [],
                }
              : undefined,
          }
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
- Map EVERY actionable buy & sell rule in the source directly to executable primitive conditions (long_conditions and short_conditions) so the strategy can execute autonomously on the chart with zero manual intervention:
  * Higher-timeframe zone touch before LTF entry -> demand_zone_touch / supply_zone_touch with tf: "1d"|"4h"|"1h" and recent_window: 8-16.
  * Fair Value Gap 50% (CE) or edge retest -> fvg_retest_bull / fvg_retest_bear with entry_pct: 0.5 (or 0.0 for edge).
  * Order block retest -> order_block_retest_bull / order_block_retest_bear.
  * Fibonacci retracement pullback (e.g. 0.5 / 0.618 golden pocket) -> fib_retracement_bull / fib_retracement_bear with entry_pct: 0.618 (or source level).
  * Trendline / channel bounce or breakout -> trendline_bounce_bull / trendline_bounce_bear / trendline_break_up / trendline_break_down.
  * Liquidity sweep & reclaim -> liquidity_sweep_low / liquidity_sweep_high (with recent_window: 4-14 if preceding confirmation).
  * Displacement candle -> displacement_candle_bull / displacement_candle_bear (with min_body_pct).
  * Break of Structure / CHoCH -> bos_bull / bos_bear / choch_bull / choch_bear (with lookback, recent_window, min_body_pct).
  * Exact session range breakout/sweep -> session_range_break_up/down or session_high_sweep/low_sweep with session: "asian"|"london"|"new_york".
  * Exact indicators (ONLY if stated in source!) -> ema_cross_up/down, price_above_ema/below_ema, sma_*, price_above_vwap/below_vwap, rsi_*, macd_*, stoch_cross_up/down, stoch_oversold/overbought, supertrend_bull/bear, bb_*, volume_spike.
- Populate stop_loss_rule (sweep_wick, swing_low_high, zone_edge, prev_candle, atr_multiple, or fixed_pct) and take_profit_rule (fixed_rr, opposing_swing, opposing_zone, session_extreme, atr_multiple, or fixed_pct).
- Only populate session_filter if the source explicitly restricts entries to specific sessions.
- Whenever the source explains directional setups or entries (even if visual or discretionary), ALWAYS compile faithful long_conditions and/or short_conditions instead of leaving both arrays empty; flag only genuinely omitted details in missing_details.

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
      let uploadedRef: GeminiUploadedFileRef | null = null;
      try {
        uploadedRef = await uploadAndWaitForGeminiFile(ai, input.filePath, videoMime, fileLabel, input.onProgress);
        const interaction = await createInteractionWithRetry(ai, {
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: [
            {
              type: 'video',
              mime_type: uploadedRef.mimeType,
              uri: uploadedRef.uri,
            },
            {
              type: 'text',
              text: `Watch this entire trading video (${fileLabel}) carefully from start to finish (both visuals and spoken audio). ${input.textContent ? `Additional notes: ${input.textContent}\n` : ''}Extract ONLY explicit rules, mathematical conditions, risk management rules, concrete golden_examples (pair, timeframe, date, price levels, zone boundaries), and visual_style (labels, hex colors, line styles, marker shapes) directly visible or stated in the video. Every rule and visual item MUST carry an exact timestamp source_citation like "Video 04:12". Mark anything not explicitly specified as "UNSPECIFIED_EXPLICIT_RULE".`,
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
    const ytCtx = await fetchYouTubeContext(ytUrl);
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
    ]
      .filter(Boolean)
      .join('\n\n');

    // Stage 0: Attempt direct native multimodal YouTube video watching first (watches visual chart frames + audio directly)
    let directVideoOutput: ExtractedKnowledgeOutput | null = null;
    try {
      const directParts: Array<Record<string, unknown>> = [
        {
          type: 'video',
          uri: ytUrl.toString(),
          mime_type: 'video/mp4',
        },
        ...ytCtx.frames.slice(0, 4).map((frame) => ({
          type: 'image',
          mime_type: frame.mimeType,
          data: frame.base64,
        })),
        {
          type: 'text',
          text: `Watch the entire video at ${ytUrl.toString()} from start to finish (both visuals on screen and spoken audio).
${metaLines ? `\nSupplemental Metadata:\n${metaLines}\n` : ''}
Compile ONLY explicit rules, mathematical conditions, risk management rules, concrete golden_examples (pair, timeframe, date, price levels, zone boundaries), and visual_style (labels, hex colors, line styles, marker shapes) directly visible or stated in the video. Every rule and visual item MUST carry an exact timestamp source_citation like "Video 04:12". Mark anything not explicitly specified in the video as "UNSPECIFIED_EXPLICIT_RULE". Do NOT substitute standard SMC/ICT or indicator defaults.`,
        },
      ];
      const directInteraction = await createInteractionWithRetry(ai, {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: directParts,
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
      const parsedDirect = parseJsonResponse<ExtractedKnowledgeOutput>(directInteraction.output_text);
      const explicitRuleCount = (parsedDirect?.strategy?.compilerSpec?.explicit_entry_rules || []).filter(
        (r) => r.status === 'EXPLICIT',
      ).length;
      const execCondCount =
        (parsedDirect?.strategy?.compilerSpec?.executable_logic?.long_conditions?.length || 0) +
        (parsedDirect?.strategy?.compilerSpec?.executable_logic?.short_conditions?.length || 0);
      const hasStrongEvidence =
        Boolean(parsedDirect?.strategy?.entryRules?.length) &&
        (explicitRuleCount > 0 || execCondCount > 0 || !ytCtx.transcript);
      if (hasStrongEvidence) {
        directVideoOutput = sanitizeExtractedOutput(parsedDirect, input.title || ytCtx.title || 'YouTube Strategy');
      }
    } catch {
      // Fallback cleanly to deep storyboard + URL context + transcript multimodal compilation
    }
    if (directVideoOutput) {
      return directVideoOutput;
    }

    // Stage 1 Fallback: Deep multimodal URL + screenshot study turn before strict JSON compilation
    let deepStudyNotes = '';
    if (!ytCtx.transcript || ytCtx.transcript.length < 180) {
      try {
        const stage1Input: Array<Record<string, unknown>> = [
          ...ytCtx.frames.map((frame) => ({
            type: 'image',
            mime_type: frame.mimeType,
            data: frame.base64,
          })),
          {
            type: 'text',
            text: `Open and thoroughly study this trading video URL, its visual chart screenshots, and its exact strategy rules BEFORE compiling JSON:
URL: ${ytUrl.toString()}

${metaLines}

Examine every attached screenshot, timestamp, and timeline frame carefully (exact chart labels, hex colors, line styles, marker shapes, entry trigger, stop loss, take profit, pair, date, price levels). Record exact source citations (e.g. "Video 08:30" or "Frame 25%"). Do NOT invent SMC/ICT rules or moving averages not shown in the video.`,
          },
        ];
        const stage1 = await createInteractionWithRetry(ai, {
          model: 'gemini-helium',
          system_instruction:
            'You are a deterministic trading specification researcher. Inspect the YouTube video URL, metadata, and captured screenshots meticulously to record exact visible and stated rules with timestamps.',
          input: stage1Input,
          tools: [{ type: 'url_context' }, { type: 'google_search' }],
          generation_config: { thinking_level: 'high' },
          store: false,
        });
        if (stage1.output_text?.trim()) {
          deepStudyNotes = stage1.output_text.trim().slice(0, 12000);
        }
      } catch {
        // Proceed cleanly with available metadata + screenshots
      }
    }

    const stage2Parts: Array<Record<string, unknown>> = [
      ...ytCtx.frames.map((frame) => ({
        type: 'image',
        mime_type: frame.mimeType,
        data: frame.base64,
      })),
      {
        type: 'text',
        text: `Compile the deterministic JSON specification from the attached YouTube video screenshots and textual evidence for ${ytUrl.toString()}:

${metaLines || 'No captions/description were accessible directly from YouTube.'}
${deepStudyNotes ? `\n=== DEEP MULTIMODAL VIDEO & URL STUDY NOTES ===\n${deepStudyNotes}` : ''}

STRICT ANTI-HALLUCINATION INSTRUCTIONS:
1. Extract ONLY rules, price coordinates, zone boundaries, labels, colors, line styles, and marker shapes explicitly shown or stated in the source.
2. Every rule and visual item inside compilerSpec MUST include an exact source_citation (timestamp, chapter, or frame label).
3. If any condition (entry trigger, SL, TP, session, risk) is missing or ambiguous, mark status as "UNSPECIFIED_EXPLICIT_RULE" and list it in compilerSpec.unspecified_rules rather than guessing.`,
      },
    ];

    const interaction = await createInteractionWithRetry(ai, {
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: stage2Parts,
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
    return sanitizeExtractedOutput(parsed, input.title || ytCtx.title || 'YouTube Strategy');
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
   - Implement genuine price action logic in Pine v6: ta.pivothigh / ta.pivotlow structural swings, clean Supply/Demand / Order Block / FVG boxes (box.new), untested S&R lines (line.new), liquidity sweeps, engulfing/rejection candles, and structural BOS/CHoCH detection with clean SL/TP exits.
   - Set visualSpec.maxStructureLabels to 2 (so the chart never spams BOS arrows on every minor swing).
2. Indicator-based strategies (EMA, RSI, MACD, Bollinger, VWAP, Session Breakout):
   - Match the exact indicator formulas, periods, and thresholds described in the strategy rules.
3. PINE SCRIPT v6 MASTERY (TradersPost/pinescript-agents & pine-debugger rules):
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
4. Explain concisely in comprehensionSummary every source rule you translated, the exact execution sequence, R:R ratio, HTF filter, avoid conditions, and flag anything left unspecified in the source instead of inventing defaults.`;

  const spec = strategy.compilerSpec;
  const prompt = `Study this complete trading strategy specification carefully and produce an accurate, compilable //@version=6 Pine Script representation + chart visual specification that faithfully mirrors EVERY documented rule:

Strategy Name: ${strategy.name}
Methodology: ${strategy.methodology}
Preferred Timeframe: ${timeframe || strategy.timeframe}
Active Symbol Context: ${symbol || strategy.preferredSymbols?.[0] || 'Multi-market'}
Classified Engine Type: ${strategy.engineType}
Description: ${strategy.description}

Entry Rules:
${strategy.entryRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Exit & Risk Rules:
${strategy.exitRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}

Risk:Reward Ratio: ${spec?.risk_reward_ratio || `1:${strategy.params.takeProfitRr}`}
Parameters: ${JSON.stringify(strategy.params)}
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
  const safeSpec = buildVisualSpecForStrategy(
    parsed.detectedEngineType,
    strategy.methodology,
    strategy.entryRules,
    strategy.description,
    parsed.visualSpec?.swingLookback || 12,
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
