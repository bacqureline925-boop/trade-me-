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
  synthesizeSpeechWithGemini,
  transcribeAudioWithGemini,
} from './server/geminiService';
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
import {
  buildVisualSpecForStrategy,
  compilePineScriptToStrategy,
  generatePineScriptFromStrategy,
} from './server/pineInterpreter';
import { REGION_PRESETS, getSessionStatusSnapshot } from './server/sessions';
import {
  evaluateStrategyOnVisibleBars,
  validateStrategyCausalityAndSequence,
} from './src/lib/strategyExecutor';
import type {
  BacktestResult,
  ChartControlAction,
  ChartIndicatorInstance,
  Timeframe,
  TradeRecord,
  TraderBehaviorProfile,
  TraderBehaviorReport,
  TraderProfile,
  TradingSettings,
  TradingStrategy,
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
    });
    const pineScript = generatePineScriptFromStrategy({
      id: 'preview',
      docId: '',
      sourceLabel: extracted.document.title,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extracted.strategy,
    });
    res.json({
      ...extracted,
      strategy: {
        ...extracted.strategy,
        pineScript,
      },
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

// Helper: detect natural-language backtest request & extract optional date/timeframe
function detectChatBacktestRequest(
  message: string,
  fallbackTf: Timeframe,
): { shouldRun: boolean; timeframe: Timeframe; startDate?: string; endDate?: string } {
  const lower = message.toLowerCase();
  const negated =
    /\b(don't|do not|never|stop|cancel|exit|without)\s+(?:\w+\s+){0,2}(back\s?test|backtesting|replay)\b/i.test(
      lower,
    );
  const shouldRun =
    !negated &&
    (/\b(do|run|execute|perform|start|trigger|begin|launch|show|give me|test|check|evaluate|validate|simulate|apply|replay|watch)\b[\s\S]{0,40}\b(back\s?test(?:ing)?|strategy|trades?|on the charts?|how well|win\s?rate|profitability|play\s?out|live replay)\b/i.test(
      message,
    ) ||
      /\b(back\s?test(?:ing)?|bar replay)\b/i.test(message) ||
      /\bdoes (?:this|the) (?:strategy|trade idea|setup) work\b/i.test(lower));

  let timeframe: Timeframe = fallbackTf;
  if (/\b1\s*m(?:in)?\b/i.test(message) && !/\b1\s*mo(?:nth)?\b/i.test(message)) timeframe = '1m';
  else if (/\b5\s*m(?:in)?\b/i.test(message)) timeframe = '5m';
  else if (/\b15\s*m(?:in)?\b/i.test(message)) timeframe = '15m';
  else if (/\b30\s*m(?:in)?\b/i.test(message)) timeframe = '30m';
  else if (/\b4\s*h(?:our|r)?\b/i.test(message)) timeframe = '4h';
  else if (/\b1\s*h(?:our|r)?\b/i.test(message)) timeframe = '1h';
  else if (/\b(?:daily|1\s*d)\b/i.test(message)) timeframe = '1d';
  else if (/\b(?:weekly|1\s*w)\b/i.test(message)) timeframe = '1w';
  else if (/\b(?:monthly|1\s*M)\b/.test(message)) timeframe = '1M';

  // Extract YYYY-MM-DD or "from YYYY"
  const fullDates = message.match(/\b(199\d|20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g);
  let startDate: string | undefined;
  let endDate: string | undefined;
  if (fullDates && fullDates.length >= 1) {
    startDate = fullDates[0];
    if (fullDates.length >= 2) endDate = fullDates[1];
  } else {
    const yearMatch = message.match(/\b(?:from|since|starting)\s+(199\d|20[0-2]\d)\b/i);
    if (yearMatch) {
      startDate = `${yearMatch[1]}-01-01`;
    }
  }

  return { shouldRun, timeframe, startDate, endDate };
}

function detectChartControlAction(
  message: string,
  fallbackSymbol: string,
  fallbackTf: Timeframe,
): ChartControlAction {
  const action: ChartControlAction = {};
  const upper = message.toUpperCase();

  // Detect explicit chart switch requests to known symbols in catalog
  const wantsSwitch =
    /\b(switch|change|open|load|go to|show|move to|navigate|inspect|check|analyze|backtest|test)\b/i.test(
      message,
    );
  if (wantsSwitch) {
    for (const meta of TRADINGVIEW_SYMBOLS) {
      const bare = meta.symbol.split(':')[1] || meta.symbol;
      const re = new RegExp(`\\b${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(upper)) {
        if (meta.symbol !== fallbackSymbol) {
          action.symbol = meta.symbol;
        }
        break;
      }
    }
  }

  // Detect timeframe shift
  let detectedTf: Timeframe | undefined;
  if (/\b1\s*m(?:in)?\b/i.test(message) && !/\b1\s*mo(?:nth)?\b/i.test(message)) detectedTf = '1m';
  else if (/\b5\s*m(?:in)?\b/i.test(message)) detectedTf = '5m';
  else if (/\b15\s*m(?:in)?\b/i.test(message)) detectedTf = '15m';
  else if (/\b30\s*m(?:in)?\b/i.test(message)) detectedTf = '30m';
  else if (/\b4\s*h(?:our|r)?\b/i.test(message)) detectedTf = '4h';
  else if (/\b1\s*h(?:our|r)?\b/i.test(message)) detectedTf = '1h';
  else if (/\b(?:daily|1\s*d)\b/i.test(message)) detectedTf = '1d';
  else if (/\b(?:weekly|1\s*w)\b/i.test(message)) detectedTf = '1w';
  else if (/\b(?:monthly|1\s*M)\b/.test(message)) detectedTf = '1M';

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

// 4b. Streaming Knowledge Extraction (emits real NDJSON progress steps for YouTube/PDF/Docs)
app.post('/api/knowledge/analyze/stream', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (payload: Record<string, unknown>) => {
    res.write(`${JSON.stringify(payload)}\n`);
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
      onProgress: (step) => sendEvent({ type: 'progress', step }),
    });

    sendEvent({ type: 'progress', step: 'Compiling Pine Script v6 indicator & chart overlays…' });

    const pineScript = generatePineScriptFromStrategy({
      id: 'preview',
      docId: '',
      sourceLabel: extracted.document.title,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extracted.strategy,
    });

    sendEvent({ type: 'progress', step: 'Applying strategy directly onto chart…' });
    sendEvent({
      type: 'result',
      data: {
        ...extracted,
        strategy: {
          ...extracted.strategy,
          pineScript,
        },
      },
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
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    symbol: string;
    timeframe: Timeframe;
    activeStrategy: TradingStrategy | null;
    settings: TradingSettings;
    tradesTodayCount: number;
    openTradesCount: number;
    behaviorReport?: TraderBehaviorReport;
    latestBacktest?: BacktestResult | null;
    traderProfile?: Partial<TraderProfile> | null;
  },
  onProgress?: (step: string) => void,
) {
  const {
    message,
    history,
    symbol,
    timeframe,
    activeStrategy,
    settings,
    tradesTodayCount,
    openTradesCount,
    behaviorReport,
    latestBacktest,
    traderProfile,
  } = body;

  const requestedAction = detectChartControlAction(message, symbol || 'FX_IDC:EURUSD', timeframe || '1h');
  const tf = requestedAction.timeframe || timeframe || '1h';
  const targetSymbol = requestedAction.symbol || symbol || 'FX_IDC:EURUSD';

  onProgress?.(`Analyzing ${targetSymbol} (${tf.toUpperCase()}) market structure and session status...`);
  const marketAnalysis = await analyzeTwoMonthMarket(targetSymbol, tf);
  const sessionStatus = getSessionStatusSnapshot(
    settings.timezone,
    settings.region,
    settings.activeSessions,
  );

  // Detect & execute real backtest directly when requested!
  const btReq = detectChatBacktestRequest(message, tf);
  const autoTradeReq = detectAutonomousTradeRequest(message);
  let executedBacktest: BacktestResult | null = null;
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

  if (btReq.shouldRun) {
    const stratToRun = activeStrategy || buildBaselinePriceActionStrategy(btReq.timeframe);
    const btStart = btReq.startDate || requestedAction.startDate;
    const btEnd = btReq.endDate || requestedAction.endDate;
    onProgress?.(
      `Running backtest for ${stratToRun.name} on ${targetSymbol} (${btReq.timeframe.toUpperCase()}${btStart ? ` from ${btStart}` : ''})...`,
    );
    executedBacktest = await runStrategyBacktest({
      strategy: stratToRun,
      symbol: targetSymbol,
      timeframe: btReq.timeframe,
      initialCapital: Math.max(100, Number(traderProfile?.fictionalCapital || 10000)),
      timezone: settings.timezone || 'America/New_York',
      activeSessions: settings.activeSessions?.length
        ? settings.activeSessions
        : ['asian', 'london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: Math.max(1, Number(settings.maxTradesPerDay || 5)),
      startDate: btStart,
      endDate: btEnd,
    });
    requestedAction.highlightMode = 'backtest';
    requestedAction.startLiveReplay = true;
    onProgress?.(
      executedBacktest.trades.length > 0
        ? `Backtest complete (${executedBacktest.totalTrades} trades, ${executedBacktest.winRate}% win rate). Starting live replay...`
        : `Backtest evaluated ${executedBacktest.barsEvaluated} bars (0 setups triggered). Starting live chart replay...`,
    );
  } else {
    if (autoTradeReq) {
      onProgress?.(`Evaluating live ${activeStrategy?.name || 'Price Action'} setup on ${targetSymbol}...`);
      try {
        const { bars } = await getTwoMonthBars(targetSymbol, tf);
        const evalStrat = activeStrategy || buildBaselinePriceActionStrategy(tf);
        for (let offset = 0; offset < 3 && bars.length - offset >= 35; offset++) {
          const sliceEnd = bars.length - offset;
          const res = evaluateStrategyOnVisibleBars(bars.slice(Math.max(0, sliceEnd - 260), sliceEnd), evalStrat);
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
      } catch {
        // fallback cleanly to orchestrator evaluation
      }
    }
    onProgress?.('Coordinating strategy and risk specialists...');
  }

  const safeBehaviorReport: TraderBehaviorReport = behaviorReport || {
    retentionEnabled: true,
    totalAnalyzedTrades: 0,
    detectedStyle: `${traderProfile?.traderType || settings.tradingFrequency} Trader`,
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
    message: message.trim(),
    history: history || [],
    symbol: targetSymbol,
    timeframe: tf,
    marketAnalysis,
    activeStrategy: activeStrategy || null,
    settings,
    sessionStatus,
    tradesTodayCount: Number(tradesTodayCount || 0),
    openTradesCount: Number(openTradesCount || 0),
    behaviorReport: safeBehaviorReport,
    latestBacktest: latestBacktest ?? null,
    executedBacktest,
    traderProfile: traderProfile ?? null,
    autonomousRequested: autoTradeReq && !btReq.shouldRun,
    autonomousSignal,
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
    backtestResult: executedBacktest,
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

// 7. Historical Strategy Backtesting
app.post('/api/backtest/run', async (req, res) => {
  try {
    const {
      strategy,
      symbol,
      timeframe,
      initialCapital,
      timezone,
      activeSessions,
      enforceSessionSchedule,
      maxTradesPerDay,
      startDate,
      endDate,
    } = req.body as {
      strategy: TradingStrategy;
      symbol: string;
      timeframe: Timeframe;
      initialCapital: number;
      timezone: string;
      activeSessions: ('asian' | 'london' | 'new_york')[];
      enforceSessionSchedule: boolean;
      maxTradesPerDay: number;
      startDate?: string;
      endDate?: string;
    };

    if (!strategy || !symbol) {
      res.status(400).json({ error: 'strategy and symbol are required.' });
      return;
    }

    const result = await runStrategyBacktest({
      strategy,
      symbol,
      timeframe: timeframe || strategy.timeframe || '1h',
      initialCapital: Math.max(100, Number(initialCapital || 100000)),
      timezone: timezone || 'America/New_York',
      activeSessions: activeSessions?.length ? activeSessions : ['asian', 'london', 'new_york'],
      enforceSessionSchedule: Boolean(enforceSessionSchedule),
      maxTradesPerDay: Math.max(1, Number(maxTradesPerDay || 5)),
      startDate,
      endDate,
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

// 9. AI-Comprehended Pine Script v6 <-> Custom Study Translator
app.post('/api/pine/generate', async (req, res) => {
  try {
    const { strategy, rectificationNotes, symbol, timeframe, useAi } = req.body as {
      strategy: TradingStrategy;
      rectificationNotes?: string;
      symbol?: string;
      timeframe?: string;
      useAi?: boolean;
    };
    if (!strategy) {
      res.status(400).json({ error: 'strategy is required.' });
      return;
    }

    const shouldUseAi = useAi !== false && Boolean(process.env.GEMINI_API_KEY);
    if (shouldUseAi) {
      try {
        const aiResult = await generateOrRectifyPineWithGemini({
          strategy,
          rectificationNotes,
          symbol,
          timeframe,
        });
        res.json({
          code: aiResult.pineCode,
          comprehensionSummary: aiResult.comprehensionSummary,
          detectedEngineType: aiResult.detectedEngineType,
          visualSpec: aiResult.visualSpec,
          aiPowered: true,
        });
        return;
      } catch (aiErr) {
        // Only fall back deterministically if not explicitly a user rectification prompt error
        if (rectificationNotes?.trim()) {
          throw aiErr;
        }
      }
    }

    const code = generatePineScriptFromStrategy(strategy);
    const visualSpec = buildVisualSpecForStrategy(
      strategy.engineType,
      strategy.methodology,
      strategy.entryRules,
      strategy.description,
      strategy.params.fastPeriod,
    );
    res.json({
      code,
      comprehensionSummary: visualSpec.comprehensionNote,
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
