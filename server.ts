import 'dotenv/config';
import { randomUUID } from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { analyzeTraderBehavior } from './server/behaviorEngine';
import { computeIndicatorOverlays, runStrategyBacktest } from './server/backtestEngine';
import {
  analyzeKnowledgeSource,
  comprehendPineScriptWithGemini,
  generateOrRectifyPineWithGemini,
  generateStrategyFromMarketAnalysis,
  getGeminiVideoCapabilities,
  synthesizeSpeechWithGemini,
  transcribeAudioWithGemini,
  type ExtractedKnowledgeOutput,
} from './server/geminiService';
import { requireFirebaseAuth, verifyOptionalAnalyzeRequestAuth } from './server/authMiddleware';
import {
  cancelIngestionJob,
  createJobRecord,
  findOrCreateIdempotentJob,
  getEvidenceCacheStats,
  getIngestionJob,
  hydrateJobFromCloudCheckpoints,
  isAbortError,
  isJobExecutionLocked,
  listIngestionJobs,
  startAsyncIngestionJob,
  type CloudCheckpointsHydrationInput,
} from './server/videoIngestion';
import {
  TRADINGVIEW_SYMBOLS,
  analyzeTwoMonthMarket,
  computeCustomIndicators,
  computeMultiMarketScreener,
  fetchTwelveDataBars,
  fetchTwelveDataQuote,
  findSymbolMeta,
  getLiveQuotesBatch,
  getTwelveDataSymbol,
  getTwoMonthBars,
  isTwelveDataConfigured,
  normalizeResolutionToTimeframe,
  runDatafeedComplianceCheck,
  searchSymbolsLive,
} from './server/marketData';
import { runOrchestratedChatTurn, sanitizeAiPlainText } from './server/multiAgentOrchestrator';
import { classifyRequestIntent } from './server/phase2cAgents';
import { auditPineScriptAgainstIR } from './server/pineAuditor';
import {
  buildVisualSpecForStrategy,
  compilePineScriptToStrategy,
  generateCanonicalPineV6,
  generatePineScriptFromStrategy,
} from './server/pineInterpreter';
import { runDeterministicParityTest } from './server/pineParityEvaluator';
import { MAX_TV_CSV_CHARS, verifyAgainstTradingViewCsv } from './server/tradingViewVerifier';
import {
  cancelWorkflowRun,
  executeSequentialWorkflowPipeline,
  getWorkflowRunById,
  listWorkflowRunsForOwner,
  resumeWorkflowRun,
} from './server/workflowManager';
import { REGION_PRESETS, getSessionStatusSnapshot } from './server/sessions';
import {
  buildCanonicalStrategyIR,
  normalizeMintick,
} from './src/lib/canonicalStrategyIR';
import {
  evaluateStrategyOnVisibleBars,
  validateStrategyCausalityAndSequence,
} from './src/lib/strategyExecutor';
import {
  interpretNaturalLanguageBacktestRequest,
  matchSymbolInNaturalLanguage,
  resolveUnifiedBacktestConfig,
} from './src/lib/backtestConfig';
import { DEFAULT_TRADING_SETTINGS } from './src/lib/firestoreStore';
import type {
  AgentStageNumber,
  BacktestResult,
  ChartControlAction,
  ChartIndicatorInstance,
  ExecutionAssumptions,
  OHLCVBar,
  Timeframe,
  TradeRecord,
  TraderBehaviorProfile,
  TraderBehaviorReport,
  TraderMethodologyProfile,
  TraderProfile,
  TradingSettings,
  TradingStrategy,
  WorkflowRun,
} from './src/types/trading';

const app = express();
const PORT = 3000;

const UPLOAD_DIR = path.join(os.tmpdir(), 'stratview-uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

interface PendingUploadEntry {
  filePath: string;
  fileName: string;
  mimeType: string;
  totalSize: number;
  receivedBytes: number;
  nextChunkIndex: number;
  createdAt: number;
}

const uploadRegistry = new Map<string, PendingUploadEntry>();

function removeUploadEntry(uploadId: string): void {
  const entry = uploadRegistry.get(uploadId);
  if (!entry) return;
  uploadRegistry.delete(uploadId);
  fs.unlink(entry.filePath, () => {
    // ignore cleanup error if already deleted
  });
}

function pruneStaleUploads(): void {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, entry] of uploadRegistry.entries()) {
    if (entry.createdAt < cutoff) {
      removeUploadEntry(id);
    }
  }
}

setInterval(pruneStaleUploads, 15 * 60 * 1000).unref();

// Stream raw binary file chunks directly to disk before JSON body parsing runs
app.post('/api/knowledge/upload/chunk', (req, res) => {
  const uploadId = String(req.query.uploadId || '').trim();
  const indexRaw = Number(req.query.index);
  if (!uploadId || !/^[0-9a-f-]{36}$/i.test(uploadId)) {
    req.resume();
    res.status(400).json({ error: 'Invalid uploadId.' });
    return;
  }
  const entry = uploadRegistry.get(uploadId);
  if (!entry) {
    req.resume();
    res.status(404).json({ error: 'Upload session not found or expired.' });
    return;
  }
  if (!Number.isInteger(indexRaw) || indexRaw < 0) {
    req.resume();
    res.status(400).json({ error: 'Invalid chunk index.' });
    return;
  }
  if (indexRaw !== entry.nextChunkIndex) {
    req.resume();
    res.status(409).json({ error: `Unexpected chunk index ${indexRaw}; expected ${entry.nextChunkIndex}.` });
    return;
  }

  let chunkBytes = 0;
  let responded = false;
  const writeStream = fs.createWriteStream(entry.filePath, { flags: 'a' });

  const fail = (status: number, message: string) => {
    if (responded) return;
    responded = true;
    writeStream.destroy();
    res.status(status).json({ error: message });
  };

  req.on('data', (chunk: Buffer) => {
    chunkBytes += chunk.length;
  });

  req.on('aborted', () => {
    fail(499, 'Upload stream aborted by client.');
  });

  req.on('error', (err) => {
    fail(500, err.message || 'Upload stream read error.');
  });

  writeStream.on('error', (err) => {
    fail(500, err.message || 'Disk write failed for upload chunk.');
  });

  writeStream.on('finish', () => {
    if (responded) return;
    responded = true;
    entry.receivedBytes += chunkBytes;
    entry.nextChunkIndex += 1;
    res.json({ ok: true, receivedBytes: entry.receivedBytes });
  });

  req.pipe(writeStream);
});

app.use(express.json({ limit: '50mb' }));

// Initialize a disk-backed chunked upload session for files of any size
app.post('/api/knowledge/upload/init', (req, res) => {
  pruneStaleUploads();
  const { fileName, mimeType, totalSize } = req.body as {
    fileName?: string;
    mimeType?: string;
    totalSize?: number;
  };
  const safeName = path.basename(String(fileName || 'upload.bin')).slice(0, 180) || 'upload.bin';
  const rawExt = path.extname(safeName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const uploadId = randomUUID();
  const filePath = path.join(UPLOAD_DIR, `${uploadId}${rawExt || '.bin'}`);
  try {
    fs.writeFileSync(filePath, Buffer.alloc(0));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to allocate temp file.' });
    return;
  }

  uploadRegistry.set(uploadId, {
    filePath,
    fileName: safeName,
    mimeType: String(mimeType || 'application/octet-stream').slice(0, 120),
    totalSize: Math.max(0, Number(totalSize || 0)),
    receivedBytes: 0,
    nextChunkIndex: 0,
    createdAt: Date.now(),
  });

  res.json({ uploadId, fileName: safeName });
});

// Phase 3A.1.2 / 3A.2: Gemini Video Capabilities & Non-PII Cache Counters
app.get('/api/knowledge/capabilities', (_req, res) => {
  const capabilities = getGeminiVideoCapabilities();
  const rawCache = getEvidenceCacheStats();
  // Do not expose raw source cache keys to unauthenticated callers
  res.json({
    capabilities,
    cache: {
      entries: rawCache.entries,
      totalHits: rawCache.totalHits,
    },
  });
});

function serializeJobSummary(job: ReturnType<typeof getIngestionJob>) {
  if (!job) return null;
  return {
    id: job.id,
    ownerId: job.ownerId,
    idempotencyKey: job.idempotencyKey,
    sourceType: job.sourceType,
    sourceRef: job.sourceRef,
    title: job.title,
    status: job.status,
    progressPct: job.progressPct,
    currentStep: job.currentStep,
    error: job.error,
    metrics: job.metrics,
    checkpoints: {
      hasOverview: Boolean(job.checkpoints.overview),
      durationSeconds: job.checkpoints.overview?.duration_seconds,
      plannedSegmentCount: job.checkpoints.plannedWindows.length,
      completedSegmentIndices: Object.keys(job.checkpoints.completedSegments).map(Number).sort((a, b) => a - b),
      failedSegments: job.checkpoints.failedSegments,
      conflictCount: job.checkpoints.consolidated?.conflicts.length ?? 0,
      segmentCoveragePct: job.checkpoints.consolidated?.segmentCoveragePct ?? 0,
      fallbackAttempts: job.checkpoints.fallbackAttempts,
    },
    hasResult: Boolean(job.result),
    result: job.result,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
  };
}

function serializeCloudJobCheckpoint(job: NonNullable<ReturnType<typeof getIngestionJob>>) {
  return {
    id: job.id,
    idempotencyKey: job.idempotencyKey,
    sourceType: job.sourceType,
    sourceRef: job.sourceRef,
    title: job.title,
    status: job.status,
    progressPct: job.progressPct,
    currentStep: job.currentStep,
    error: job.error,
    checkpoints: {
      overview: job.checkpoints.overview,
      plannedWindows: job.checkpoints.plannedWindows,
      durationSeconds: job.checkpoints.overview?.duration_seconds ?? 0,
      plannedSegmentCount: job.checkpoints.plannedWindows.length,
      completedSegmentIndices: Object.keys(job.checkpoints.completedSegments).map(Number).sort((a, b) => a - b),
      segmentCoveragePct: job.checkpoints.consolidated?.segmentCoveragePct ?? 0,
      conflictCount: job.checkpoints.consolidated?.conflicts.length ?? 0,
    },
    metrics: job.metrics,
  };
}

// Phase 3A.2: Start an async checkpointed ingestion job (strictly authenticated via verified Firebase ID token)
app.post('/api/knowledge/jobs', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const body = (req.body || {}) as {
    sourceType?: 'pdf' | 'book' | 'youtube' | 'notes';
    sourceRef?: string;
    title?: string;
    textContent?: string;
    uploadId?: string;
    idempotencyKey?: string;
    bypassCache?: boolean;
    maxSegmentSec?: number;
    overlapSec?: number;
  };
  const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '')
    .trim()
    .slice(0, 160);
  const sourceType = body.sourceType;
  const sourceRef = String(body.sourceRef || '').trim();
  if (!sourceType || !['pdf', 'book', 'youtube', 'notes'].includes(sourceType) || !sourceRef) {
    res.status(400).json({ error: 'Valid sourceType and sourceRef are required.' });
    return;
  }

  let resolvedFilePath: string | undefined;
  let resolvedSize: number | undefined;
  let resolvedMime: string | undefined;
  let resolvedName: string | undefined;
  if (body.uploadId) {
    const entry = uploadRegistry.get(String(body.uploadId));
    if (!entry || !fs.existsSync(entry.filePath)) {
      res.status(404).json({ error: 'Uploaded file session not found or expired.' });
      return;
    }
    resolvedFilePath = entry.filePath;
    resolvedSize = entry.receivedBytes;
    resolvedMime = entry.mimeType;
    resolvedName = entry.fileName;
  }

  const { job, deduplicated } = findOrCreateIdempotentJob<ExtractedKnowledgeOutput>({
    ownerId,
    idempotencyKey: idempotencyKey || undefined,
    sourceType,
    sourceRef,
    title: body.title ? String(body.title).slice(0, 180) : undefined,
    textContent: body.textContent ? String(body.textContent) : undefined,
  });

  if (deduplicated) {
    res.status(200).json({
      jobId: job.id,
      status: job.status,
      deduplicated: true,
      job: serializeJobSummary(job),
    });
    return;
  }

  startAsyncIngestionJob(job, async (activeJob) => {
    try {
      const extracted = await analyzeKnowledgeSource({
        sourceType,
        title: activeJob.title,
        sourceRef,
        textContent: activeJob.textContent,
        filePath: resolvedFilePath,
        fileSizeBytes: resolvedSize,
        fileMimeType: resolvedMime,
        fileName: resolvedName,
        ownerId,
        bypassCache: Boolean(body.bypassCache),
        jobRecord: activeJob,
        maxSegmentSec: typeof body.maxSegmentSec === 'number' ? body.maxSegmentSec : undefined,
        overlapSec: typeof body.overlapSec === 'number' ? body.overlapSec : undefined,
        onProgress: (step) => {
          activeJob.currentStep = step;
          activeJob.updatedAt = new Date().toISOString();
        },
      });
      activeJob.result = extracted;
      if (activeJob.status !== 'partial' && activeJob.status !== 'cancelled') {
        activeJob.status = 'completed';
        activeJob.progressPct = 100;
        activeJob.completedAt = new Date().toISOString();
      }
      return activeJob;
    } catch (err) {
      if (isAbortError(err)) {
        activeJob.status = 'cancelled';
        return activeJob;
      }
      activeJob.status =
        Object.keys(activeJob.checkpoints.completedSegments).length > 0 ? 'partial' : 'failed';
      activeJob.error = err instanceof Error ? err.message : String(err);
      return activeJob;
    }
  });

  res.status(202).json({
    jobId: job.id,
    status: job.status,
    deduplicated: false,
    job: serializeJobSummary(job),
  });
});

// Phase 3A.2: List owner-scoped ingestion jobs (strictly verified uid)
app.get('/api/knowledge/jobs', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const jobs = listIngestionJobs(ownerId).map((j) => serializeJobSummary(j));
  res.json({ jobs });
});

// Phase 3A.2: Poll ingestion job status, checkpoints, metrics & result (strictly verified uid)
app.get('/api/knowledge/jobs/:id', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const job = getIngestionJob<ExtractedKnowledgeOutput>(String(req.params.id), ownerId);
  if (!job) {
    res.status(404).json({ error: 'Ingestion job not found for this authenticated user.' });
    return;
  }
  res.json({ job: serializeJobSummary(job) });
});

// Phase 3A.2: Retrieve owner-scoped checkpointed segment evidence artifacts
app.get('/api/knowledge/jobs/:id/artifacts', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const job = getIngestionJob<ExtractedKnowledgeOutput>(String(req.params.id), ownerId);
  if (!job) {
    res.status(404).json({ error: 'Ingestion job not found for this authenticated user.' });
    return;
  }
  res.json({
    jobId: job.id,
    ownerId: job.ownerId,
    plannedWindows: job.checkpoints.plannedWindows,
    completedSegments: job.checkpoints.completedSegments,
    conflicts: job.checkpoints.consolidated?.conflicts ?? [],
  });
});

// Phase 3A.2: Cancel active ingestion job (strictly verified uid)
app.post('/api/knowledge/jobs/:id/cancel', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const job = cancelIngestionJob(String(req.params.id), ownerId);
  if (!job) {
    res.status(404).json({ error: 'Ingestion job not found for this authenticated user.' });
    return;
  }
  res.json({ job: serializeJobSummary(job) });
});

// Phase 3A.2: Resume a partial, failed, or cancelled job from local or cloud checkpoint (strictly verified uid + execution lock)
app.post('/api/knowledge/jobs/:id/resume', requireFirebaseAuth, (req, res) => {
  const ownerId = req.verifiedAuth!.uid;
  const reqId = String(req.params.id);
  const body = (req.body || {}) as {
    cloudJob?: {
      sourceType?: 'pdf' | 'book' | 'youtube' | 'notes';
      sourceRef?: string;
      title?: string;
      textContent?: string;
      idempotencyKey?: string;
    };
    cloudCheckpoints?: CloudCheckpointsHydrationInput;
  };
  let job = getIngestionJob<ExtractedKnowledgeOutput>(reqId, ownerId);
  if (!job && body.cloudJob?.sourceType && body.cloudJob?.sourceRef) {
    job = createJobRecord<ExtractedKnowledgeOutput>({
      id: reqId,
      ownerId,
      idempotencyKey: body.cloudJob.idempotencyKey,
      sourceType: body.cloudJob.sourceType,
      sourceRef: body.cloudJob.sourceRef,
      title: body.cloudJob.title,
      textContent: body.cloudJob.textContent,
    });
  }
  if (!job) {
    res.status(404).json({ error: 'Ingestion job not found for this authenticated user.' });
    return;
  }
  if (body.cloudCheckpoints) {
    hydrateJobFromCloudCheckpoints(job, body.cloudCheckpoints);
  }
  if (job.status === 'completed') {
    res.json({ job: serializeJobSummary(job), resumed: false });
    return;
  }
  if (isJobExecutionLocked(job.id)) {
    res.status(409).json({
      error: 'Ingestion job is already actively processing.',
      resumed: false,
      inProgress: true,
      job: serializeJobSummary(job),
    });
    return;
  }
  job.status = 'queued';
  job.error = undefined;
  job.currentStep = `Resuming from checkpoint (${Object.keys(job.checkpoints.completedSegments).length}/${job.checkpoints.plannedWindows.length} segment(s) retained)...`;
  job.updatedAt = new Date().toISOString();

  startAsyncIngestionJob(job, async (activeJob) => {
    try {
      const extracted = await analyzeKnowledgeSource({
        sourceType: activeJob.sourceType,
        title: activeJob.title,
        sourceRef: activeJob.sourceRef,
        textContent: activeJob.textContent,
        ownerId,
        bypassCache: true,
        jobRecord: activeJob,
      });
      activeJob.result = extracted;
      if (activeJob.status !== 'partial' && activeJob.status !== 'cancelled') {
        activeJob.status = 'completed';
        activeJob.progressPct = 100;
        activeJob.completedAt = new Date().toISOString();
      }
      return activeJob;
    } catch (err) {
      if (isAbortError(err)) {
        activeJob.status = 'cancelled';
        return activeJob;
      }
      activeJob.status =
        Object.keys(activeJob.checkpoints.completedSegments).length > 0 ? 'partial' : 'failed';
      activeJob.error = err instanceof Error ? err.message : String(err);
      return activeJob;
    }
  });

  res.status(202).json({ resumed: true, job: serializeJobSummary(job) });
});

// 1. TradingView UDF-Compliant Datafeed Endpoints
app.get('/api/datafeed/config', (_req, res) => {
  res.json({
    supports_search: true,
    supports_group_request: false,
    supports_marks: true,
    supports_timescale_marks: true,
    supports_time: true,
    supported_resolutions: ['1', '2', '3', '5', '15', '30', '45', '60', '120', '180', '240', '1D', '1W', '1M', '3M', '6M', '12M'],
    exchanges: [
      { value: '', name: 'All Exchanges', desc: '' },
      { value: 'NASDAQ', name: 'NASDAQ', desc: 'US Equities' },
      { value: 'SP', name: 'S&P Indices', desc: 'US Benchmarks' },
      { value: 'CRYPTO', name: 'Crypto Spot', desc: '24/7 Digital Assets' },
      { value: 'FX_IDC', name: 'Forex IDC', desc: 'Major FX Pairs' },
      { value: 'METALS', name: 'Spot Metals', desc: 'Gold, Silver, Platinum, Copper' },
      { value: 'COMEX', name: 'COMEX', desc: 'Metals Futures' },
      { value: 'NYMEX', name: 'NYMEX', desc: 'Energy Futures' },
      { value: 'CME_MINI', name: 'CME Mini', desc: 'Index Futures' },
    ],
    symbols_types: [
      { name: 'All types', value: '' },
      { name: 'Stocks', value: 'stock' },
      { name: 'Crypto', value: 'crypto' },
      { name: 'Forex', value: 'forex' },
      { name: 'Metals', value: 'metals' },
      { name: 'Futures', value: 'futures' },
      { name: 'Indices', value: 'index' },
    ],
  });
});

app.get('/api/datafeed/time', (_req, res) => {
  res.type('text/plain').send(String(Math.floor(Date.now() / 1000)));
});

app.get('/api/datafeed/symbols', (req, res) => {
  const symbolParam = String(req.query.symbol || 'NASDAQ:NVDA');
  const meta = findSymbolMeta(symbolParam);
  res.json({
    name: meta.symbol,
    ticker: meta.ticker,
    description: meta.description,
    type: meta.type,
    session: meta.session,
    timezone: meta.timezone,
    exchange: meta.exchange,
    listed_exchange: meta.exchange,
    minmov: meta.minmov,
    pricescale: meta.pricescale,
    has_intraday: meta.has_intraday,
    supported_resolutions: meta.supported_resolutions,
    volume_precision: meta.market === 'forex' ? 0 : 2,
    data_status: meta.data_status,
    market: meta.market,
  });
});

app.get('/api/datafeed/search', async (req, res) => {
  try {
    const query = String(req.query.query || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    const exchange = String(req.query.exchange || '').trim().toUpperCase();
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 30)));

    const matched = await searchSymbolsLive(query, type, exchange, limit);

    res.json(
      matched.map((s) => ({
        symbol: s.symbol,
        full_name: s.symbol,
        description: s.description,
        exchange: s.exchange,
        ticker: s.ticker,
        type: s.type,
        market: s.market,
        pricescale: s.pricescale,
        minmov: s.minmov,
      })),
    );
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Symbol search failed' });
  }
});

app.get('/api/market/quotes', async (req, res) => {
  try {
    const raw = String(req.query.symbols || '');
    const list = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.length === 0) {
      res.json({ quotes: {} });
      return;
    }
    const quotes = await getLiveQuotesBatch(list);
    res.json({ quotes });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Quotes fetch failed' });
  }
});

// TwelveData Provider Direct Proxy Endpoints
app.get('/api/market/twelvedata/status', (_req, res) => {
  res.json({
    active: true,
    provider: 'TwelveData',
    configured: isTwelveDataConfigured(),
  });
});

app.get('/api/market/twelvedata/time_series', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'EUR/USD');
    const tf = normalizeResolutionToTimeframe(String(req.query.interval || req.query.timeframe || '1h'));
    const meta = findSymbolMeta(symbol);
    const twSymbol = getTwelveDataSymbol(meta) || symbol;
    const bars = await fetchTwelveDataBars(twSymbol, tf, meta.pricescale);
    if (!bars || bars.length === 0) {
      res.status(404).json({ error: `No data returned from TwelveData for ${twSymbol}.` });
      return;
    }
    res.json({ status: 'ok', symbol: twSymbol, timeframe: tf, values: bars });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'TwelveData time series query failed.' });
  }
});

app.get('/api/market/twelvedata/quote', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'EUR/USD');
    const meta = findSymbolMeta(symbol);
    const twSymbol = getTwelveDataSymbol(meta) || symbol;
    const quote = await fetchTwelveDataQuote(twSymbol, meta.pricescale);
    if (!quote) {
      res.status(404).json({ error: `No quote returned from TwelveData for ${twSymbol}.` });
      return;
    }
    res.json({ status: 'ok', symbol: twSymbol, ...quote });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'TwelveData quote query failed.' });
  }
});

app.get('/api/datafeed/history', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'NASDAQ:NVDA');
    const resolution = String(req.query.resolution || '60');
    const tf = normalizeResolutionToTimeframe(resolution);
    const from = req.query.from ? Number(req.query.from) : 0;
    const to = req.query.to ? Number(req.query.to) : Math.floor(Date.now() / 1000) + 86400;

    const { meta, bars, dataSource } = await getTwoMonthBars(symbol, tf);
    const filtered = bars.filter((b) => (!from || b.time >= from) && (!to || b.time <= to));

    if (filtered.length === 0) {
      res.json({ s: 'no_data', nextTime: bars[0]?.time ?? undefined });
      return;
    }

    res.json({
      s: 'ok',
      symbol: meta.symbol,
      timeframe: tf,
      dataSource,
      t: filtered.map((b) => b.time),
      o: filtered.map((b) => b.open),
      h: filtered.map((b) => b.high),
      l: filtered.map((b) => b.low),
      c: filtered.map((b) => b.close),
      v: filtered.map((b) => b.volume),
      bars: filtered,
    });
  } catch (error) {
    res.status(500).json({
      s: 'error',
      errmsg: error instanceof Error ? error.message : 'Failed to fetch historical bars.',
    });
  }
});

app.get('/api/datafeed/compliance', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'NASDAQ:NVDA');
    const report = await runDatafeedComplianceCheck(symbol);
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Compliance check failed' });
  }
});

// 2. Market Analysis & Indicator Overlays
app.get('/api/market/analysis', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'NASDAQ:NVDA');
    const tf = normalizeResolutionToTimeframe(String(req.query.timeframe || '1h'));
    const analysis = await analyzeTwoMonthMarket(symbol, tf);
    res.json(analysis);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Market analysis failed' });
  }
});

app.post('/api/market/overlays', async (req, res) => {
  try {
    const { symbol, timeframe, strategy } = req.body as {
      symbol: string;
      timeframe: Timeframe;
      strategy: TradingStrategy;
    };
    const { bars } = await getTwoMonthBars(symbol || 'NASDAQ:NVDA', timeframe || '1h');
    const overlays = computeIndicatorOverlays(bars, strategy);
    res.json({ overlays });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to compute overlays' });
  }
});

app.post('/api/market/indicators', async (req, res) => {
  try {
    const { symbol, timeframe, indicators } = req.body as {
      symbol: string;
      timeframe: Timeframe;
      indicators: ChartIndicatorInstance[];
    };
    const { bars } = await getTwoMonthBars(symbol || 'NASDAQ:NVDA', timeframe || '1h');
    const studies = computeCustomIndicators(bars, Array.isArray(indicators) ? indicators : []);
    res.json({ studies });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to compute indicators' });
  }
});

app.get('/api/screener', async (req, res) => {
  try {
    const tf = normalizeResolutionToTimeframe(String(req.query.timeframe || '1h'));
    const rows = await computeMultiMarketScreener(tf);
    res.json({ timeframe: tf, rows });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Screener failed' });
  }
});

// 3. Session & Timezone Status
app.post('/api/sessions/status', (req, res) => {
  const { timezone, region, activeSessions } = req.body as {
    timezone?: string;
    region?: string;
    activeSessions?: ('asian' | 'london' | 'new_york')[];
  };
  const snapshot = getSessionStatusSnapshot(
    timezone || 'America/New_York',
    region || 'North America — East (New York)',
    activeSessions?.length ? activeSessions : ['london', 'new_york'],
  );
  res.json({ snapshot, presets: REGION_PRESETS });
});

// 3b. Real-Time IP Address Geolocation (uses ipwho.is; skips private/loopback IPs)
app.get('/api/location/detect', async (req, res) => {
  const isPrivateIp = (ip: string): boolean => {
    const clean = ip.replace(/^::ffff:/, '').trim();
    if (!clean || clean === '::1' || clean === '127.0.0.1' || clean === 'localhost') return true;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|169\.254\.)/.test(clean)) return true;
    return false;
  };

  try {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim();
    const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
    const realIp = String(req.headers['x-real-ip'] || '').trim();
    const remoteIp = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '').trim();
    const candidateIp = [cfIp, forwarded, realIp, remoteIp].find((ip) => ip && !isPrivateIp(ip)) || '';

    const endpoint = candidateIp
      ? `https://ipwho.is/${encodeURIComponent(candidateIp)}`
      : 'https://ipwho.is/';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const geoRes = await fetch(endpoint, { signal: controller.signal });
      const data = (await geoRes.json()) as {
        success?: boolean;
        ip?: string;
        city?: string;
        region?: string;
        country?: string;
        country_code?: string;
        timezone?: { id?: string } | string;
        latitude?: number;
        longitude?: number;
        connection?: { isp?: string; org?: string };
      };
      if (data && data.success !== false && data.ip) {
        const tz =
          typeof data.timezone === 'string'
            ? data.timezone
            : data.timezone?.id || 'UTC';
        res.json({
          location: {
            ip: data.ip,
            city: data.city || '',
            region: data.region || '',
            country: data.country || '',
            countryCode: data.country_code || '',
            timezone: tz,
            latitude: typeof data.latitude === 'number' ? data.latitude : undefined,
            longitude: typeof data.longitude === 'number' ? data.longitude : undefined,
            isp: data.connection?.isp || data.connection?.org || undefined,
            source: candidateIp ? 'server_ip' : 'server_ip',
            detectedAt: new Date().toISOString(),
          },
          usedFallback: !candidateIp,
        });
        return;
      }
    } finally {
      clearTimeout(timer);
    }

    res.status(502).json({ error: 'Unable to resolve IP location.' });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Location lookup failed.' });
  }
});

// 4. Knowledge Extraction (Any Document, Image, Book, YouTube -> Strategy)
app.post('/api/knowledge/analyze', async (req, res) => {
  let uploadIdToClean: string | null = null;
  try {
    const authResult = await verifyOptionalAnalyzeRequestAuth(req);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }
    const verifiedOwnerId = authResult.ownerId;
    const {
      sourceType,
      title,
      sourceRef,
      textContent,
      pdfBase64,
      fileBase64,
      fileMimeType,
      fileName,
      uploadId,
      fileSizeBytes,
      symbol: reqSymbol,
      traders: reqTraders,
      settings: reqSettings,
      idempotencyKey,
      jobId: reqJobId,
      cloudCheckpoints,
    } = req.body as {
      sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
      title?: string;
      sourceRef: string;
      textContent?: string;
      pdfBase64?: string;
      fileBase64?: string;
      fileMimeType?: string;
      fileName?: string;
      uploadId?: string;
      fileSizeBytes?: number;
      ownerId?: string;
      symbol?: string;
      traders?: TraderMethodologyProfile[];
      settings?: TradingSettings;
      idempotencyKey?: string;
      jobId?: string;
      cloudCheckpoints?: CloudCheckpointsHydrationInput;
    };
    if (!sourceType || !sourceRef) {
      res.status(400).json({ error: 'sourceType and sourceRef are required.' });
      return;
    }

    let resolvedFilePath: string | undefined;
    let resolvedSize = typeof fileSizeBytes === 'number' ? fileSizeBytes : undefined;
    let resolvedMime = fileMimeType;
    let resolvedName = fileName;

    if (uploadId) {
      const entry = uploadRegistry.get(String(uploadId));
      if (!entry || !fs.existsSync(entry.filePath)) {
        res.status(404).json({ error: 'Uploaded file session not found or expired. Please upload again.' });
        return;
      }
      uploadIdToClean = String(uploadId);
      resolvedFilePath = entry.filePath;
      resolvedSize = entry.receivedBytes;
      resolvedMime = resolvedMime || entry.mimeType;
      resolvedName = resolvedName || entry.fileName;
    }

    const activeJob =
      verifiedOwnerId !== 'guest'
        ? findOrCreateIdempotentJob<ExtractedKnowledgeOutput>({
            id: reqJobId,
            ownerId: verifiedOwnerId,
            idempotencyKey,
            sourceType,
            sourceRef,
            title,
            textContent,
          }).job
        : undefined;
    if (activeJob && cloudCheckpoints) {
      hydrateJobFromCloudCheckpoints(activeJob, cloudCheckpoints);
    }

    const extracted = await analyzeKnowledgeSource({
      sourceType,
      title,
      sourceRef,
      textContent,
      pdfBase64,
      fileBase64,
      fileMimeType: resolvedMime,
      fileName: resolvedName,
      filePath: resolvedFilePath,
      fileSizeBytes: resolvedSize,
      ownerId: verifiedOwnerId,
      jobRecord: activeJob,
    });
    const previewStrat: TradingStrategy = {
      id: 'preview',
      ownerId: verifiedOwnerId,
      docId: '',
      sourceLabel: extracted.document.title,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extracted.strategy,
    };
    const pineScript = generatePineScriptFromStrategy(previewStrat);

    const wfSymbol = reqSymbol || extracted.strategy.preferredSymbols?.[0] || 'FX_IDC:EURUSD';
    const wfTf = extracted.strategy.timeframe || '1h';
    let workflowRun: WorkflowRun | undefined;
    try {
      const { bars } = await getTwoMonthBars(wfSymbol, wfTf);
      const wfRes = await executeSequentialWorkflowPipeline({
        ownerId: verifiedOwnerId,
        idempotencyKey,
        message: `Analyze and compile ${extracted.document.title}`,
        symbol: wfSymbol,
        timeframe: wfTf,
        strategy: { ...previewStrat, pineScript },
        traders: Array.isArray(reqTraders) ? reqTraders : undefined,
        bars,
        settings: reqSettings || {
          maxTradesPerDay: 3,
          tradingFrequency: 'intraday',
          allowedMarkets: ['stocks', 'crypto', 'forex', 'futures'],
          allowedSymbols: [],
          region: 'America/New_York',
          timezone: 'America/New_York',
          activeSessions: ['london', 'new_york'],
          enforceSessionSchedule: true,
          riskPerTradePct: 1,
        },
        sourceType,
        sourceLabel: extracted.document.title,
        rawNotes: textContent,
        forceFullPipeline: true,
      });
      workflowRun = wfRes.workflowRun;
    } catch {
      // Do not fail document extraction if verification telemetry lookup errors
    }

    res.json({
      ...extracted,
      strategy: {
        ...extracted.strategy,
        pineScript,
      },
      workflowRun,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Knowledge extraction failed.';
    res.status(500).json({ error: message });
  } finally {
    if (uploadIdToClean) {
      removeUploadEntry(uploadIdToClean);
    }
  }
});

// 5. Generate Strategy from Independent 2-Month Market Research
app.post('/api/strategy/from-market', async (req, res) => {
  try {
    const { symbol, timeframe, settings } = req.body as {
      symbol: string;
      timeframe: Timeframe;
      settings: TradingSettings;
    };
    const analysis = await analyzeTwoMonthMarket(symbol || 'NASDAQ:NVDA', timeframe || '1h');
    const strategy = await generateStrategyFromMarketAnalysis({ analysis, settings });
    res.json({ strategy, analysis });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Strategy synthesis failed.';
    res.status(500).json({ error: message });
  }
});

function detectChartControlAction(
  message: string,
  fallbackSymbol: string,
  fallbackTf: Timeframe,
): ChartControlAction {
  const action: ChartControlAction = {};

  // Detect explicit chart switch or backtest/analysis requests to known symbols (including EUR/USD, Gold, BTC/USD)
  const wantsSwitch =
    /\b(switch|change|open|load|go to|show|move to|navigate|inspect|check|analyze|back\s?test|test)\b/i.test(
      message,
    );
  if (wantsSwitch) {
    const matched = matchSymbolInNaturalLanguage(message, TRADINGVIEW_SYMBOLS);
    if (matched && matched !== fallbackSymbol) {
      action.symbol = matched;
    }
  }

  // Detect timeframe shift (avoid confusing "6 months" with "6m")
  let detectedTf: Timeframe | undefined;
  if (/\b1\s*m(?:in(?:ute)?s?)?\b/i.test(message) && !/\b1\s*mo/i.test(message)) detectedTf = '1m';
  else if (/\b5\s*m(?:in(?:ute)?s?)?\b/i.test(message) && !/\b5\s*mo/i.test(message)) detectedTf = '5m';
  else if (/\b15\s*m(?:in(?:ute)?s?)?\b/i.test(message)) detectedTf = '15m';
  else if (/\b30\s*m(?:in(?:ute)?s?)?\b/i.test(message)) detectedTf = '30m';
  else if (/\b4\s*h(?:our|r)?s?\b/i.test(message) || /\bh4\b/i.test(message)) detectedTf = '4h';
  else if (/\b1\s*h(?:our|r)?s?\b/i.test(message) || /\bh1\b/i.test(message)) detectedTf = '1h';
  else if (/\b(?:daily|1\s*d(?:ay)?|d1)\b/i.test(message)) detectedTf = '1d';
  else if (/\b(?:weekly|1\s*w(?:eek)?|w1)\b/i.test(message)) detectedTf = '1w';
  else if (/\b1\s*M\b/.test(message) || /\bmonthly\s+(?:timeframe|chart|tf)\b/i.test(message)) detectedTf = '1M';

  if (detectedTf && detectedTf !== fallbackTf && wantsSwitch) {
    action.timeframe = detectedTf;
  }

  // Detect date/year jump
  const fullDates = message.match(/\b(199\d|20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g);
  if (fullDates && fullDates.length >= 1) {
    action.startDate = fullDates[0];
    if (fullDates.length >= 2) action.endDate = fullDates[1];
    const ts = Math.floor(Date.parse(`${fullDates[0]}T00:00:00Z`) / 1000);
    if (Number.isFinite(ts) && ts > 0) action.focusTimestamp = ts;
  } else {
    const yearMatch = message.match(/\b(?:from|since|starting|go to|jump to|in)\s+(199\d|20[0-2]\d)\b/i);
    if (yearMatch) {
      action.startDate = `${yearMatch[1]}-01-01`;
      const ts = Math.floor(Date.parse(`${yearMatch[1]}-01-01T00:00:00Z`) / 1000);
      if (Number.isFinite(ts) && ts > 0) action.focusTimestamp = ts;
    }
  }

  // Detect session visibility toggle
  if (/\b(hide|remove|turn off|disable)\b[\s\S]{0,20}\bsessions?\b/i.test(message)) {
    action.showSessionMarkers = false;
  } else if (/\b(show|display|enable|turn on|mark)\b[\s\S]{0,20}\bsessions?\b/i.test(message)) {
    action.showSessionMarkers = true;
    action.highlightMode = 'sessions';
  }

  // Detect explicit replay requests
  if (/\b(replay|step through|watch.*backtest|live.*backtest)\b/i.test(message)) {
    action.startLiveReplay = true;
    action.highlightMode = 'backtest';
  }

  // Detect explicit auto-trade toggle commands
  if (/\b(stop|disable|pause|turn off)\b[\s\S]{0,20}\b(auto[\s-]?trade|autonomous|auto trading)\b/i.test(message)) {
    action.enableAutoTrade = false;
  } else if (
    /\b(auto[\s-]?trade|autonomous(?:ly)?|trade automatically|take trades? automatically|take control and trade|run auto)\b/i.test(
      message,
    )
  ) {
    action.enableAutoTrade = true;
  }

  return action;
}

function detectAutonomousTradeRequest(message: string): boolean {
  const lower = message.toLowerCase();
  if (/\b(don't|do not|never|stop|cancel|disable|turn off)\b[\s\S]{0,20}\b(trade|auto[\s-]?trade|buy|sell|execute)\b/i.test(lower)) {
    return false;
  }
  return /\b(take\s+(?:the\s+)?trades?|execute\s+(?:the\s+)?(?:trade|setup|strategy)|auto[\s-]?trade|trade\s+automatically|place\s+(?:a\s+|the\s+)?trade|open\s+(?:a\s+)?(?:long|short|buy|sell|position)|buy\s+now|sell\s+now|enter\s+(?:long|short|trade))\b/i.test(
    lower,
  );
}

function buildBaselinePriceActionStrategy(tf: Timeframe): TradingStrategy {
  return {
    id: 'baseline-price-action',
    docId: '',
    name: 'Pure Price Action Baseline (BoS & Liquidity Sweep)',
    sourceLabel: 'Built-in Price Action',
    methodology: 'Pure Price Action & Market Structure',
    timeframe: tf,
    preferredSymbols: [],
    preferredSessions: ['london', 'new_york'],
    engineType: 'price_action',
    params: {
      fastPeriod: 12,
      slowPeriod: 24,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2.0,
      riskPerTradePct: 1.0,
    },
    entryRules: [
      'Identify swing liquidity sweep + rejection wick or displacement Break of Structure (BoS).',
    ],
    exitRules: ['Structural ATR stop-loss and 1:2 R:R take-profit target.'],
    description: 'Clean pure price action baseline used when no custom strategy document is loaded yet.',
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

// 4b. Streaming Knowledge Extraction (emits progress + durable cloud checkpoints for YouTube/PDF/Docs)
app.post('/api/knowledge/analyze/stream', async (req, res) => {
  const authResult = await verifyOptionalAnalyzeRequestAuth(req);
  if (!authResult.ok) {
    res.status(authResult.status).json({ error: authResult.error });
    return;
  }
  const verifiedOwnerId = authResult.ownerId;

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`${JSON.stringify(payload)}\n`);
    }
  };

  let uploadIdToClean: string | null = null;
  try {
    const {
      sourceType,
      title,
      sourceRef,
      textContent,
      pdfBase64,
      fileBase64,
      fileMimeType,
      fileName,
      uploadId,
      fileSizeBytes,
      symbol: reqSymbol,
      traders: reqTraders,
      settings: reqSettings,
      idempotencyKey,
      jobId: reqJobId,
      cloudCheckpoints,
    } = req.body as {
      sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
      title?: string;
      sourceRef: string;
      textContent?: string;
      pdfBase64?: string;
      fileBase64?: string;
      fileMimeType?: string;
      fileName?: string;
      uploadId?: string;
      fileSizeBytes?: number;
      ownerId?: string;
      symbol?: string;
      traders?: TraderMethodologyProfile[];
      settings?: TradingSettings;
      idempotencyKey?: string;
      jobId?: string;
      cloudCheckpoints?: CloudCheckpointsHydrationInput;
    };

    if (!sourceType || !sourceRef) {
      sendEvent({ type: 'error', error: 'sourceType and sourceRef are required.' });
      res.end();
      return;
    }

    let resolvedFilePath: string | undefined;
    let resolvedSize = typeof fileSizeBytes === 'number' ? fileSizeBytes : undefined;
    let resolvedMime = fileMimeType;
    let resolvedName = fileName;

    if (uploadId) {
      const entry = uploadRegistry.get(String(uploadId));
      if (!entry || !fs.existsSync(entry.filePath)) {
        sendEvent({ type: 'error', error: 'Uploaded file session not found or expired. Please upload again.' });
        res.end();
        return;
      }
      uploadIdToClean = String(uploadId);
      resolvedFilePath = entry.filePath;
      resolvedSize = entry.receivedBytes;
      resolvedMime = resolvedMime || entry.mimeType;
      resolvedName = resolvedName || entry.fileName;
    }

    const activeJob =
      verifiedOwnerId !== 'guest'
        ? findOrCreateIdempotentJob<ExtractedKnowledgeOutput>({
            id: reqJobId,
            ownerId: verifiedOwnerId,
            idempotencyKey,
            sourceType,
            sourceRef,
            title,
            textContent,
          }).job
        : undefined;
    if (activeJob && cloudCheckpoints) {
      hydrateJobFromCloudCheckpoints(activeJob, cloudCheckpoints);
    }

    if (sourceType === 'youtube') {
      sendEvent({ type: 'progress', step: 'Opening YouTube video link & reading metadata…' });
    } else {
      sendEvent({ type: 'progress', step: `Reading ${resolvedName || title || 'document'}…` });
    }

    await new Promise((r) => setTimeout(r, 80));

    sendEvent({
      type: 'progress',
      step:
        sourceType === 'youtube'
          ? 'Watching video frames, reading chart annotations, and compiling exact rules…'
          : 'Parsing strategy rules, citations, and golden examples…',
    });

    const extracted = await analyzeKnowledgeSource({
      sourceType,
      title,
      sourceRef,
      textContent,
      pdfBase64,
      fileBase64,
      fileMimeType: resolvedMime,
      fileName: resolvedName,
      filePath: resolvedFilePath,
      fileSizeBytes: resolvedSize,
      ownerId: verifiedOwnerId,
      jobRecord: activeJob,
      onProgress: (step) => sendEvent({ type: 'progress', step }),
      onJobCheckpoint: (j, seg) => {
        if (verifiedOwnerId !== 'guest') {
          sendEvent({ type: 'job_checkpoint', job: serializeCloudJobCheckpoint(j) });
          if (seg) {
            sendEvent({ type: 'segment_checkpoint', jobId: j.id, segment: seg });
          }
        }
      },
    });

    sendEvent({ type: 'progress', step: 'Compiling Pine Script v6 indicator & chart overlays…' });

    const previewStrat: TradingStrategy = {
      id: 'preview',
      ownerId: verifiedOwnerId,
      docId: '',
      sourceLabel: extracted.document.title,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extracted.strategy,
    };
    const pineScript = generatePineScriptFromStrategy(previewStrat);

    const wfSymbol = reqSymbol || extracted.strategy.preferredSymbols?.[0] || 'FX_IDC:EURUSD';
    const wfTf = extracted.strategy.timeframe || '1h';
    let workflowRun: WorkflowRun | undefined;
    try {
      const { bars } = await getTwoMonthBars(wfSymbol, wfTf);
      const wfRes = await executeSequentialWorkflowPipeline({
        ownerId: verifiedOwnerId,
        idempotencyKey,
        message: `Verify & compile ${extracted.document.title}`,
        symbol: wfSymbol,
        timeframe: wfTf,
        strategy: { ...previewStrat, pineScript },
        traders: Array.isArray(reqTraders) ? reqTraders : undefined,
        bars,
        settings: reqSettings || {
          maxTradesPerDay: 3,
          tradingFrequency: 'intraday',
          allowedMarkets: ['stocks', 'crypto', 'forex', 'futures'],
          allowedSymbols: [],
          region: 'America/New_York',
          timezone: 'America/New_York',
          activeSessions: ['london', 'new_york'],
          enforceSessionSchedule: true,
          riskPerTradePct: 1,
        },
        sourceType,
        sourceLabel: extracted.document.title,
        rawNotes: textContent,
        forceFullPipeline: true,
        onProgress: (step) => sendEvent({ type: 'progress', step }),
      });
      workflowRun = wfRes.workflowRun;
    } catch {
      // Keep extracted result available even if downstream workflow step encounters transient data error
    }

    const finalPayload = {
      ...extracted,
      strategy: {
        ...extracted.strategy,
        pineScript,
      },
      workflowRun,
    };

    if (verifiedOwnerId !== 'guest') {
      const ep = extracted.strategy.compilerSpec?.evidence_profile;
      const isEvidenceComplete = ep ? Boolean(ep.is_complete) : true;
      if (isEvidenceComplete) {
        sendEvent({
          type: 'evidence_cache',
          cache: {
            sourceType,
            sourceRef,
            durationSeconds: ep?.duration_seconds ?? 0,
            segmentCount: ep?.segment_count ?? 0,
            payload: finalPayload,
          },
        });
      }
    }

    sendEvent({ type: 'progress', step: 'Applying strategy directly onto chart…' });
    sendEvent({
      type: 'result',
      data: finalPayload,
    });
  } catch (error) {
    sendEvent({
      type: 'error',
      error: error instanceof Error ? error.message : 'Knowledge extraction failed.',
    });
  } finally {
    if (uploadIdToClean) {
      removeUploadEntry(uploadIdToClean);
    }
    res.end();
  }
});

// 6. Multi-Agent AI Copilot Chat & Direct Backtest / Trade Execution
async function processChatRequest(
  body: {
    ownerId?: string;
    idempotencyKey?: string;
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    symbol: string;
    timeframe: Timeframe;
    activeStrategy: TradingStrategy | null;
    strategies?: TradingStrategy[];
    traders?: TraderMethodologyProfile[];
    settings: TradingSettings;
    tradesTodayCount: number;
    openTradesCount: number;
    behaviorReport?: TraderBehaviorReport;
    latestBacktest?: BacktestResult | null;
    traderProfile?: Partial<TraderProfile> | null;
    revisionFromStage?: AgentStageNumber;
    previousWorkflowRun?: WorkflowRun;
    forceFullPipeline?: boolean;
  },
  onProgress?: (step: string) => void,
) {
  const {
    ownerId,
    idempotencyKey,
    message,
    history,
    symbol,
    timeframe,
    activeStrategy,
    strategies,
    traders,
    settings,
    tradesTodayCount,
    openTradesCount,
    behaviorReport,
    latestBacktest,
    traderProfile,
    revisionFromStage,
    previousWorkflowRun,
    forceFullPipeline,
  } = body;

  const resolvedSettings: TradingSettings = {
    ...DEFAULT_TRADING_SETTINGS,
    ...(settings || {}),
  };

  const requestedAction = detectChartControlAction(message, symbol || 'FX_IDC:EURUSD', timeframe || '1h');
  const btPlan = interpretNaturalLanguageBacktestRequest(message, {
    activeStrategy: activeStrategy || null,
    strategies: Array.isArray(strategies) ? strategies : undefined,
    fallbackSymbol: requestedAction.symbol || symbol || 'FX_IDC:EURUSD',
    fallbackTimeframe: requestedAction.timeframe || timeframe || '1h',
    catalogSymbols: TRADINGVIEW_SYMBOLS,
  });

  if (btPlan.symbolExplicit && btPlan.symbol !== symbol) {
    requestedAction.symbol = btPlan.symbol;
  }
  if (btPlan.timeframeExplicit && btPlan.timeframe !== timeframe) {
    requestedAction.timeframe = btPlan.timeframe;
  }
  if (btPlan.startDate && !requestedAction.startDate) {
    requestedAction.startDate = btPlan.startDate;
  }
  if (btPlan.endDate && !requestedAction.endDate) {
    requestedAction.endDate = btPlan.endDate;
  }

  const tf = (btPlan.shouldRun ? btPlan.timeframe : requestedAction.timeframe) || timeframe || '1h';
  const targetSymbol = (btPlan.shouldRun ? btPlan.symbol : requestedAction.symbol) || symbol || 'FX_IDC:EURUSD';

  const sessionStatus = getSessionStatusSnapshot(
    resolvedSettings.timezone,
    resolvedSettings.region,
    resolvedSettings.activeSessions,
  );

  // When a user requests an autonomous backtest without an active/unambiguous strategy,
  // ask for clarification cleanly instead of silently swapping in a synthetic baseline.
  if (btPlan.shouldRun && btPlan.needsClarification) {
    const clarificationText = sanitizeAiPlainText(
      btPlan.clarificationPrompt ||
        `No active strategy is selected to backtest on ${targetSymbol}. Please activate a strategy from your Knowledge Library or specify which saved strategy you want me to test.`,
    );
    return {
      reply: clarificationText,
      intentTier: 'SIMPLE_CONVERSATIONAL' as const,
      agentTrace: [
        {
          agent: 'orchestrator' as const,
          agentLabel: 'Autonomous Backtest Orchestrator',
          status: 'blocked' as const,
          finding: clarificationText,
        },
      ],
      chartAction: requestedAction.symbol || requestedAction.timeframe ? requestedAction : undefined,
      marketAnalysis: undefined,
      sessionStatus,
      backtestResult: null,
      needsClarification: true,
    };
  }

  const resolvedStrategyForTurn = btPlan.targetStrategy || activeStrategy || null;

  const intent = classifyRequestIntent({
    message,
    hasActiveStrategy: Boolean(resolvedStrategyForTurn),
    revisionFromStage,
    forceFullPipeline,
  });

  const autoTradeReq = detectAutonomousTradeRequest(message);

  onProgress?.(
    intent.tier === 'SIMPLE_CONVERSATIONAL' && !btPlan.shouldRun && !autoTradeReq
      ? `Checking ${targetSymbol} context...`
      : `Analyzing ${targetSymbol} (${tf.toUpperCase()}) market structure and session status...`,
  );
  const marketAnalysis = await analyzeTwoMonthMarket(targetSymbol, tf);

  let executedBacktest: BacktestResult | null = null;
  let pipelineBars: OHLCVBar[] = [];
  let autonomousSignal:
    | {
        side: 'LONG' | 'SHORT';
        entryPrice: number;
        stopLoss: number;
        takeProfit: number;
        reason: string;
        riskReward: number;
      }
    | null = null;

  if (btPlan.shouldRun && btPlan.targetStrategy) {
    const stratToRun = btPlan.targetStrategy;
    const btStart = btPlan.startDate || requestedAction.startDate;
    const btEnd = btPlan.endDate || requestedAction.endDate;
    const unifiedCfg = resolveUnifiedBacktestConfig({
      strategy: stratToRun,
      traderProfile: traderProfile ?? null,
      settings: resolvedSettings,
      overrides: {
        initialCapital: btPlan.capitalOverride,
        riskPerTradePct: btPlan.riskOverridePct,
        enforceSessionSchedule: btPlan.enforceSessionOverride,
        startDate: btStart,
        endDate: btEnd,
        sourceKind: btPlan.capitalOverride
          ? 'manual_override'
          : traderProfile?.fictionalCapital
            ? 'user_profile'
            : 'default',
      },
    });
    onProgress?.(
      `Validating ${stratToRun.name} and loading ${targetSymbol} (${btPlan.timeframe.toUpperCase()}${unifiedCfg.startDate ? ` from ${unifiedCfg.startDate}` : ''}) history...`,
    );
    const fetchedBars = await getTwoMonthBars(targetSymbol, btPlan.timeframe, {
      startDate: unifiedCfg.startDate,
      endDate: unifiedCfg.endDate,
    });
    const btResult = await runStrategyBacktest({
      strategy: stratToRun,
      symbol: targetSymbol,
      timeframe: btPlan.timeframe,
      initialCapital: unifiedCfg.initialCapital,
      riskPerTradePct: unifiedCfg.riskPerTradePct,
      timezone: unifiedCfg.timezone,
      activeSessions: unifiedCfg.activeSessions,
      enforceSessionSchedule: unifiedCfg.enforceSessionSchedule,
      maxTradesPerDay: unifiedCfg.maxTradesPerDay,
      startDate: unifiedCfg.startDate,
      endDate: unifiedCfg.endDate,
      executionAssumptions: unifiedCfg.assumptions,
      configSourceOfTruth: unifiedCfg.snapshot.sourceOfTruth,
      barsOverride: fetchedBars.bars,
    });
    pipelineBars = fetchedBars.bars;
    executedBacktest = btResult;
    if (btResult.status === 'COMPLETED') {
      requestedAction.symbol = targetSymbol;
      if (btPlan.timeframe !== timeframe) {
        requestedAction.timeframe = btPlan.timeframe;
      }
      requestedAction.highlightMode = 'backtest';
      requestedAction.startLiveReplay = btPlan.wantsReplay;
      if (btResult.trades.length > 0 && !requestedAction.focusTimestamp) {
        requestedAction.focusTimestamp = btResult.trades[btResult.trades.length - 1].entryTime;
      }
    } else {
      requestedAction.startLiveReplay = false;
    }
    onProgress?.(
      btResult.status === 'BLOCKED'
        ? `Backtest blocked: ${btResult.verdictReason}`
        : btResult.status === 'INSUFFICIENT_DATA'
          ? `Insufficient historical bars on ${targetSymbol} (${btPlan.timeframe.toUpperCase()}) for this backtest window.`
          : executedBacktest.trades.length > 0
            ? `Backtest complete (${executedBacktest.totalTrades} trades, ${executedBacktest.winRate}% win rate, $${unifiedCfg.initialCapital.toLocaleString()} capital). Preparing analysis...`
            : `Backtest evaluated ${executedBacktest.barsEvaluated} bars (0 setups triggered). Generating diagnostic summary...`,
    );
  } else if (
    autoTradeReq ||
    intent.tier === 'FULL_STRATEGY_PIPELINE' ||
    intent.tier === 'TARGETED_REVISION'
  ) {
    try {
      const { bars } = await getTwoMonthBars(targetSymbol, tf);
      pipelineBars = bars;
      if (autoTradeReq) {
        onProgress?.(`Evaluating live ${activeStrategy?.name || 'Price Action'} setup on ${targetSymbol}...`);
        const evalStrat = activeStrategy || buildBaselinePriceActionStrategy(tf);
        for (let offset = 0; offset < 3 && bars.length - offset >= 35; offset++) {
          const sliceEnd = bars.length - offset;
          const res = evaluateStrategyOnVisibleBars(
            bars.slice(Math.max(0, sliceEnd - 260), sliceEnd),
            evalStrat,
          );
          if (res.signal) {
            autonomousSignal = {
              side: res.signal.side,
              entryPrice: marketAnalysis.currentPrice || res.signal.entryPrice,
              stopLoss: res.signal.stopLoss,
              takeProfit: res.signal.takeProfit,
              reason: res.signal.reason,
              riskReward: res.signal.riskReward,
            };
            break;
          }
        }
      }
    } catch {
      // fallback cleanly to orchestrator evaluation
    }
  }

  const safeBehaviorReport: TraderBehaviorReport = behaviorReport || {
    retentionEnabled: true,
    totalAnalyzedTrades: 0,
    detectedStyle: `${traderProfile?.traderType || resolvedSettings.tradingFrequency} Trader`,
    trendAlignmentRatePct: 100,
    avgPlannedRr: traderProfile?.targetRr || 2.0,
    prematureExitRatePct: 0,
    overtradingDaysCount: 0,
    sessionWinRates: {
      asian: { trades: 0, winRate: 0, pnl: 0 },
      london: { trades: 0, winRate: 0, pnl: 0 },
      new_york: { trades: 0, winRate: 0, pnl: 0 },
      off_hours: { trades: 0, winRate: 0, pnl: 0 },
    },
    observations: [],
    recommendedAdjustments: [],
  };

  const result = await runOrchestratedChatTurn({
    ownerId,
    idempotencyKey,
    message: message.trim(),
    history: history || [],
    symbol: targetSymbol,
    timeframe: tf,
    marketAnalysis,
    bars: pipelineBars,
    activeStrategy: resolvedStrategyForTurn,
    traders: Array.isArray(traders) ? traders : undefined,
    settings: resolvedSettings,
    sessionStatus,
    tradesTodayCount: Number(tradesTodayCount || 0),
    openTradesCount: Number(openTradesCount || 0),
    behaviorReport: safeBehaviorReport,
    latestBacktest: latestBacktest ?? null,
    executedBacktest,
    traderProfile: traderProfile ?? null,
    autonomousRequested: autoTradeReq && !btPlan.shouldRun,
    autonomousSignal,
    revisionFromStage,
    previousWorkflowRun,
    forceFullPipeline,
    onProgress: (step) => onProgress?.(step),
  });

  const mergedChartAction: ChartControlAction | undefined = (() => {
    const merged: ChartControlAction = {
      ...(result.chartAction || {}),
      ...requestedAction,
    };
    if (!merged.symbol && result.chartAction?.symbol) merged.symbol = result.chartAction.symbol;
    if (!merged.timeframe && result.chartAction?.timeframe) merged.timeframe = result.chartAction.timeframe;
    if (!merged.focusTimestamp && result.chartAction?.focusTimestamp) {
      merged.focusTimestamp = result.chartAction.focusTimestamp;
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
  })();

  return {
    ...result,
    reply: sanitizeAiPlainText(result.reply),
    chartAction: mergedChartAction,
    marketAnalysis,
    sessionStatus,
    backtestResult: executedBacktest || result.backtestResult || null,
  };
}

app.post('/api/ai/chat', async (req, res) => {
  try {
    if (!req.body?.message || !String(req.body.message).trim()) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }
    const payload = await processChatRequest(req.body);
    res.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'AI strategist chat failed.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/ai/chat/stream', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (payload: Record<string, unknown>) => {
    res.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    if (!req.body?.message || !String(req.body.message).trim()) {
      sendEvent({ type: 'error', error: 'Message is required.' });
      res.end();
      return;
    }
    const payload = await processChatRequest(req.body, (step) => {
      sendEvent({ type: 'progress', step });
    });
    sendEvent({ type: 'result', data: payload });
  } catch (error) {
    sendEvent({
      type: 'error',
      error: error instanceof Error ? error.message : 'AI strategist chat failed.',
    });
  } finally {
    res.end();
  }
});

// High-Accuracy Voice-to-Text Transcription (gemini-3.5-transcribe on v1beta)
app.post('/api/ai/transcribe', async (req, res) => {
  try {
    const { audioBase64, mimeType, hint } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      hint?: string;
    };
    if (!audioBase64 || typeof audioBase64 !== 'string' || audioBase64.length < 16) {
      res.status(400).json({ error: 'Valid audioBase64 recording is required.' });
      return;
    }
    const result = await transcribeAudioWithGemini({
      audioBase64,
      mimeType: mimeType || 'audio/webm',
      hint,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Audio transcription failed.',
    });
  }
});

// AI Read-Aloud Text-to-Speech (gemini-3.8-flash-lite-tts on v1beta -> audio/wav)
app.post('/api/ai/tts', async (req, res) => {
  try {
    const { text, voice } = req.body as {
      text?: string;
      voice?: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
    };
    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    const result = await synthesizeSpeechWithGemini({ text, voice });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Speech synthesis failed.',
    });
  }
});

// 6b. Phase 2C Sequential Multi-Agent Workflow Control Endpoints
app.post('/api/workflows/run', async (req, res) => {
  try {
    const {
      ownerId,
      idempotencyKey,
      message,
      symbol,
      timeframe,
      strategy,
      traders,
      settings,
      traderProfile,
      behaviorReport,
      executionAssumptions,
      revisionFromStage,
      previousWorkflowRun,
      revisionNote,
      forceFullPipeline,
    } = req.body as {
      ownerId?: string;
      idempotencyKey?: string;
      message?: string;
      symbol?: string;
      timeframe?: Timeframe;
      strategy?: TradingStrategy;
      traders?: TraderMethodologyProfile[];
      settings?: TradingSettings;
      traderProfile?: Partial<TraderProfile> | null;
      behaviorReport?: TraderBehaviorReport | null;
      executionAssumptions?: Partial<ExecutionAssumptions>;
      revisionFromStage?: AgentStageNumber;
      previousWorkflowRun?: WorkflowRun;
      revisionNote?: string;
      forceFullPipeline?: boolean;
    };

    if (!strategy || typeof strategy !== 'object' || !symbol || typeof symbol !== 'string') {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }
    if (revisionFromStage && !['01', '02', '03', '04', '05', '06', '07', '08'].includes(revisionFromStage)) {
      res.status(400).json({ error: 'Invalid revisionFromStage.' });
      return;
    }

    const targetTf: Timeframe = timeframe || strategy.timeframe || '1h';
    const { meta, bars } = await getTwoMonthBars(symbol, targetTf);
    const pricescale = meta.pricescale || 100000;
    const mergedAssumptions: Partial<ExecutionAssumptions> = {
      pricescale,
      mintick: normalizeMintick(pricescale),
      ...(executionAssumptions && typeof executionAssumptions === 'object' ? executionAssumptions : {}),
    };

    const wfRes = await executeSequentialWorkflowPipeline({
      ownerId: typeof ownerId === 'string' && ownerId.trim() ? ownerId.trim() : 'guest',
      idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
      message: typeof message === 'string' && message.trim() ? message.trim() : `Run verification workflow for ${strategy.name}`,
      symbol: meta.symbol,
      timeframe: targetTf,
      strategy: { ...strategy, timeframe: targetTf },
      traders: Array.isArray(traders) ? traders : undefined,
      bars,
      settings: settings || {
        maxTradesPerDay: 3,
        tradingFrequency: 'intraday',
        allowedMarkets: ['stocks', 'crypto', 'forex', 'futures'],
        allowedSymbols: [],
        region: 'America/New_York',
        timezone: 'America/New_York',
        activeSessions: ['london', 'new_york'],
        enforceSessionSchedule: true,
        riskPerTradePct: 1,
      },
      traderProfile,
      behaviorReport,
      assumptions: mergedAssumptions,
      revisionFromStage,
      previousWorkflowRun,
      revisionNote: typeof revisionNote === 'string' ? revisionNote.slice(0, 1000) : undefined,
      forceFullPipeline: forceFullPipeline ?? true,
    });

    res.json(wfRes);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Workflow execution failed.',
    });
  }
});

app.post('/api/workflows/resume', async (req, res) => {
  try {
    const { runId, fromStage, updatedStrategy, revisionNote } = req.body as {
      runId?: string;
      fromStage?: AgentStageNumber;
      updatedStrategy?: TradingStrategy;
      revisionNote?: string;
    };
    if (!runId || typeof runId !== 'string' || runId.length > 128) {
      res.status(400).json({ error: 'Valid runId is required.' });
      return;
    }
    if (fromStage && !['01', '02', '03', '04', '05', '06', '07', '08'].includes(fromStage)) {
      res.status(400).json({ error: 'Invalid fromStage.' });
      return;
    }
    if (!getWorkflowRunById(runId)) {
      res.status(404).json({ error: `Workflow run "${runId}" not found.` });
      return;
    }
    const result = await resumeWorkflowRun(runId, {
      fromStage,
      updatedStrategy,
      revisionNote: typeof revisionNote === 'string' ? revisionNote.slice(0, 1000) : undefined,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to resume workflow.',
    });
  }
});

app.post('/api/workflows/cancel', (req, res) => {
  const { runId } = req.body as { runId?: string };
  if (!runId || typeof runId !== 'string' || runId.length > 128) {
    res.status(400).json({ error: 'Valid runId is required.' });
    return;
  }
  const result = cancelWorkflowRun(runId);
  if (!result.cancelled) {
    res.status(404).json({ error: `Workflow run "${runId}" not found.` });
    return;
  }
  res.json(result);
});

app.get('/api/workflows', (req, res) => {
  const ownerId = typeof req.query.ownerId === 'string' ? req.query.ownerId : '';
  const limitRaw = Number(req.query.limit || 25);
  const safeLimit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.round(limitRaw))) : 25;
  res.json({ runs: listWorkflowRunsForOwner(ownerId, safeLimit) });
});

app.get('/api/workflows/:runId', (req, res) => {
  const runId = String(req.params.runId || '');
  if (!runId || runId.length > 128) {
    res.status(400).json({ error: 'Invalid runId.' });
    return;
  }
  const run = getWorkflowRunById(runId);
  if (!run) {
    res.status(404).json({ error: `Workflow run "${runId}" not found.` });
    return;
  }
  res.json({ run });
});

// 7. Historical Strategy Backtesting
app.post('/api/backtest/run', async (req, res) => {
  try {
    const {
      strategy,
      symbol,
      timeframe,
      initialCapital,
      riskPerTradePct,
      timezone,
      activeSessions,
      enforceSessionSchedule,
      maxTradesPerDay,
      startDate,
      endDate,
      executionAssumptions,
      traderProfile,
      settings,
      configSourceOfTruth,
    } = req.body as {
      strategy: TradingStrategy;
      symbol: string;
      timeframe: Timeframe;
      initialCapital?: number;
      riskPerTradePct?: number;
      timezone?: string;
      activeSessions?: ('asian' | 'london' | 'new_york')[];
      enforceSessionSchedule?: boolean;
      maxTradesPerDay?: number;
      startDate?: string;
      endDate?: string;
      executionAssumptions?: Partial<ExecutionAssumptions>;
      traderProfile?: Partial<TraderProfile> | null;
      settings?: Partial<TradingSettings> | null;
      configSourceOfTruth?: 'user_profile' | 'manual_override' | 'chat_override' | 'default';
    };

    if (!strategy || !symbol) {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }

    const unified = resolveUnifiedBacktestConfig({
      strategy,
      traderProfile: traderProfile ?? null,
      settings: settings ?? null,
      overrides: {
        initialCapital:
          typeof initialCapital === 'number' && Number.isFinite(initialCapital)
            ? initialCapital
            : undefined,
        riskPerTradePct:
          typeof riskPerTradePct === 'number' && Number.isFinite(riskPerTradePct)
            ? riskPerTradePct
            : undefined,
        enforceSessionSchedule:
          typeof enforceSessionSchedule === 'boolean' ? enforceSessionSchedule : undefined,
        timezone,
        activeSessions,
        maxTradesPerDay,
        startDate,
        endDate,
        assumptions: executionAssumptions,
        sourceKind: configSourceOfTruth,
      },
    });

    const result = await runStrategyBacktest({
      strategy,
      symbol,
      timeframe: timeframe || strategy.timeframe || '1h',
      initialCapital: unified.initialCapital,
      riskPerTradePct: unified.riskPerTradePct,
      timezone: unified.timezone,
      activeSessions: unified.activeSessions,
      enforceSessionSchedule: unified.enforceSessionSchedule,
      maxTradesPerDay: unified.maxTradesPerDay,
      startDate: unified.startDate,
      endDate: unified.endDate,
      executionAssumptions: unified.assumptions,
      configSourceOfTruth: unified.snapshot.sourceOfTruth,
    });

    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Backtest execution failed.';
    res.status(500).json({ error: message });
  }
});

// 7b. Automated Strategy Validation, Repaint/Lookahead Check & 3-Comparison Audit
app.post('/api/strategies/validate', async (req, res) => {
  try {
    const { strategy, symbol, timeframe } = req.body as {
      strategy?: TradingStrategy;
      symbol?: string;
      timeframe?: Timeframe;
    };
    if (!strategy || !symbol) {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }
    const targetTf = timeframe || strategy.timeframe || '15m';
    const { bars } = await getTwoMonthBars(symbol, targetTf);
    if (bars.length < 30) {
      res.status(400).json({ error: 'Not enough historical bars available to validate this strategy.' });
      return;
    }
    const report = validateStrategyCausalityAndSequence(bars, strategy, symbol, targetTf);
    res.json({ report });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Strategy validation failed.';
    res.status(500).json({ error: message });
  }
});

// 7c. Independent Pine Script v6 Code-to-Spec Audit
app.post('/api/strategies/audit', (req, res) => {
  try {
    const { strategy, pineCode, executionAssumptions } = req.body as {
      strategy?: TradingStrategy;
      pineCode?: string;
      executionAssumptions?: Partial<ExecutionAssumptions>;
    };
    if (!strategy) {
      res.status(400).json({ error: 'strategy is required.' });
      return;
    }
    const generated = generateCanonicalPineV6(strategy, executionAssumptions);
    const codeToAudit = typeof pineCode === 'string' && pineCode.trim().length > 0
      ? pineCode
      : generated.pineCode;
    const ir = buildCanonicalStrategyIR(strategy, { assumptions: executionAssumptions });
    const audit = auditPineScriptAgainstIR(codeToAudit, ir);
    res.json({
      ir,
      audit,
      pineCode: codeToAudit,
      blocked: ir.blocked,
      blockedReasons: ir.blockedReasons,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Strategy audit failed.' });
  }
});

// 7d. 3-Way Deterministic Execution Parity Test (Canonical IR vs Parsed Pine v6 vs Live Replay)
app.post('/api/strategies/parity', async (req, res) => {
  try {
    const { strategy, pineCode, symbol, timeframe, executionAssumptions } = req.body as {
      strategy?: TradingStrategy;
      pineCode?: string;
      symbol?: string;
      timeframe?: Timeframe;
      executionAssumptions?: Partial<ExecutionAssumptions>;
    };
    if (!strategy || !symbol) {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }
    const targetTf = timeframe || strategy.timeframe || '1h';
    const { meta, bars } = await getTwoMonthBars(symbol, targetTf);
    if (bars.length < 35) {
      res.status(400).json({ error: 'At least 35 historical bars are required for parity verification.' });
      return;
    }
    const pricescale = meta.pricescale || 100000;
    const mergedAssumptions: Partial<ExecutionAssumptions> = {
      pricescale,
      mintick: normalizeMintick(pricescale),
      ...executionAssumptions,
    };
    const scopedStrategy: TradingStrategy = { ...strategy, timeframe: targetTf };
    const generated = generateCanonicalPineV6(scopedStrategy, mergedAssumptions);
    const codeToVerify =
      typeof pineCode === 'string' && pineCode.trim().length > 0
        ? pineCode
        : generated.pineCode;
    const ir = buildCanonicalStrategyIR(scopedStrategy, { assumptions: mergedAssumptions });
    const audit = auditPineScriptAgainstIR(codeToVerify, ir);
    const parity = runDeterministicParityTest(
      scopedStrategy,
      codeToVerify,
      bars,
      meta.symbol,
      targetTf,
      { assumptions: mergedAssumptions },
    );
    res.json({
      ir,
      audit,
      parity,
      pineCode: codeToVerify,
      blocked: ir.blocked,
      blockedReasons: ir.blockedReasons,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Parity test failed.' });
  }
});

// 7e. External TradingView Strategy Tester CSV Verification
app.post('/api/strategies/verify-tradingview', async (req, res) => {
  try {
    const { strategy, pineCode, symbol, timeframe, csvText, executionAssumptions } = req.body as {
      strategy?: TradingStrategy;
      pineCode?: string;
      symbol?: string;
      timeframe?: Timeframe;
      csvText?: unknown;
      executionAssumptions?: Partial<ExecutionAssumptions>;
    };
    if (!strategy || typeof strategy !== 'object' || !symbol || typeof symbol !== 'string') {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }
    if (csvText !== undefined && typeof csvText !== 'string') {
      res.status(400).json({ error: 'csvText must be a string.' });
      return;
    }
    const safeCsvText = typeof csvText === 'string' ? csvText : '';
    if (safeCsvText.length > MAX_TV_CSV_CHARS) {
      res.status(413).json({
        error: `TradingView CSV exceeds maximum allowed size (${MAX_TV_CSV_CHARS} characters).`,
      });
      return;
    }
    const targetTf = timeframe || strategy.timeframe || '1h';
    const { meta, bars } = await getTwoMonthBars(symbol, targetTf);
    if (bars.length < 35) {
      res.status(400).json({ error: 'At least 35 historical bars are required for TradingView CSV verification.' });
      return;
    }
    const pricescale = meta.pricescale || 100000;
    const mergedAssumptions: Partial<ExecutionAssumptions> = {
      pricescale,
      mintick: normalizeMintick(pricescale),
      ...(executionAssumptions && typeof executionAssumptions === 'object' ? executionAssumptions : {}),
    };
    const scopedStrategy: TradingStrategy = { ...strategy, timeframe: targetTf };
    const generated = generateCanonicalPineV6(scopedStrategy, mergedAssumptions);
    const codeToVerify =
      typeof pineCode === 'string' && pineCode.trim().length > 0
        ? pineCode
        : generated.pineCode;
    const report = verifyAgainstTradingViewCsv(
      scopedStrategy,
      codeToVerify,
      bars,
      meta.symbol,
      targetTf,
      safeCsvText,
      { assumptions: mergedAssumptions },
    );
    res.json({ report });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'TradingView CSV verification failed.',
    });
  }
});

// 8. Adaptive Trader Behavior & Performance Analysis
app.post('/api/behavior/analyze', (req, res) => {
  try {
    const { trades, backtests, settings, activeStrategy, profile } = req.body as {
      trades: TradeRecord[];
      backtests: BacktestResult[];
      settings: TradingSettings;
      activeStrategy: TradingStrategy | null;
      profile: TraderBehaviorProfile;
    };
    const report = analyzeTraderBehavior({
      trades: Array.isArray(trades) ? trades : [],
      backtests: Array.isArray(backtests) ? backtests : [],
      settings,
      activeStrategy: activeStrategy || null,
      profile,
    });
    res.json(report);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Behavior analysis failed.' });
  }
});

// 9. Canonical IR-Driven Pine Script v6 Generator & Independent Auditor
app.post('/api/pine/generate', async (req, res) => {
  try {
    const { strategy, rectificationNotes, symbol, timeframe, useAi, executionAssumptions } = req.body as {
      strategy: TradingStrategy;
      rectificationNotes?: string;
      symbol?: string;
      timeframe?: string;
      useAi?: boolean;
      executionAssumptions?: Partial<ExecutionAssumptions>;
    };
    if (!strategy) {
      res.status(400).json({ error: 'strategy is required.' });
      return;
    }

    const generated = generateCanonicalPineV6(strategy, executionAssumptions);
    const canonicalAudit = auditPineScriptAgainstIR(generated.pineCode, generated.ir);

    // If the canonical IR is blocked, NEVER call Gemini to improvise executable Pine code.
    if (generated.blocked) {
      res.json({
        code: generated.pineCode,
        ir: generated.ir,
        audit: canonicalAudit,
        blocked: true,
        blockedReasons: generated.blockedReasons,
        codeFingerprint: generated.codeFingerprint,
        specFingerprint: generated.specFingerprint,
        comprehensionSummary: `Blocked by Phase 2B Canonical IR gate: ${generated.blockedReasons[0] || 'Unresolved or unsupported rules.'}`,
        detectedEngineType: strategy.engineType,
        visualSpec: strategy.visualSpec,
        aiPowered: false,
      });
      return;
    }

    // Only invoke Gemini when the user explicitly supplied rectificationNotes; even then, audit output strictly against Canonical IR.
    const shouldUseAi =
      Boolean(rectificationNotes?.trim()) &&
      useAi !== false &&
      Boolean(process.env.GEMINI_API_KEY);
    if (shouldUseAi) {
      const aiResult = await generateOrRectifyPineWithGemini({
        strategy,
        rectificationNotes,
        symbol,
        timeframe,
      });
      const aiAudit = auditPineScriptAgainstIR(aiResult.pineCode, generated.ir);
      if (aiAudit.passed) {
        res.json({
          code: aiResult.pineCode,
          ir: generated.ir,
          audit: aiAudit,
          blocked: false,
          blockedReasons: [],
          codeFingerprint: aiAudit.codeFingerprint,
          specFingerprint: generated.specFingerprint,
          comprehensionSummary: aiResult.comprehensionSummary,
          detectedEngineType: aiResult.detectedEngineType,
          visualSpec: aiResult.visualSpec,
          aiPowered: true,
        });
        return;
      }
      // Reject unverified AI Pine code instead of silently serving diverging logic
      res.status(422).json({
        error: `AI-generated Pine Script failed independent code-to-spec audit (${aiAudit.findings.length} finding(s)). Refusing unverified execution code.`,
        audit: aiAudit,
        ir: generated.ir,
        canonicalFallbackCode: generated.pineCode,
        blocked: true,
      });
      return;
    }

    const visualSpec = buildVisualSpecForStrategy(
      strategy.engineType,
      strategy.methodology,
      strategy.entryRules,
      strategy.description,
      strategy.params.fastPeriod,
      undefined,
      strategy.compilerSpec?.executable_logic?.indicators,
      strategy.compilerSpec?.trading_tools,
    );
    res.json({
      code: generated.pineCode,
      ir: generated.ir,
      audit: canonicalAudit,
      blocked: false,
      blockedReasons: [],
      codeFingerprint: generated.codeFingerprint,
      specFingerprint: generated.specFingerprint,
      comprehensionSummary: `Derived deterministically from Canonical IR v${generated.ir.irVersion} (spec ${generated.specFingerprint.slice(0, 12)}). Audit: ${canonicalAudit.status}.`,
      detectedEngineType: strategy.engineType,
      visualSpec,
      aiPowered: false,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Pine generation failed.' });
  }
});

app.post('/api/pine/compile', async (req, res) => {
  try {
    const { code, timeframe, symbol } = req.body as {
      code: string;
      timeframe?: Timeframe;
      symbol?: string;
    };
    if (!code || !code.trim()) {
      res.status(400).json({ error: 'Pine Script source code is required.' });
      return;
    }

    const tf = timeframe || '1h';
    const sym = symbol || 'NASDAQ:NVDA';

    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
      try {
        const aiCompiled = await comprehendPineScriptWithGemini({
          code,
          timeframe: tf,
          symbol: sym,
        });
        const deterministic = compilePineScriptToStrategy(code, tf, sym);
        res.json({
          strategy: {
            ...aiCompiled.strategy,
            compilerSpec: aiCompiled.strategy.compilerSpec ?? deterministic.compilerSpec,
          },
          comprehensionSummary: aiCompiled.comprehensionSummary,
          aiPowered: true,
        });
        return;
      } catch {
        // Fall through to deterministic parser when rate-limited so editor remains responsive
      }
    }

    const strategy = compilePineScriptToStrategy(code, tf, sym);
    res.json({
      strategy,
      comprehensionSummary: strategy.visualSpec?.comprehensionNote || strategy.methodology,
      aiPowered: false,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Pine compile failed.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const httpServer = http.createServer(app);

  if (!isProd) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ws: { server: httpServer },
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    const hasDist = fs.existsSync(path.resolve(process.cwd(), 'dist'));
    console.log(`StratView server running on http://0.0.0.0:${PORT} (mode=${isProd ? 'prod' : 'dev'}, dist=${hasDist})`);
  });
}

startServer();
