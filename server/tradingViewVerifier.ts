import type {
  BacktestTrade,
  ExecutionAssumptions,
  ExternalTradingViewVerificationReport,
  ParityDiscrepancy,
  ParityMetricsSnapshot,
  ParityTolerances,
  TradingStrategy,
  TradingViewTradeRow,
} from '../src/types/trading';
import {
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
  computeDatasetHash,
  executeCanonicalBacktest,
  roundNum,
} from '../src/lib/canonicalStrategyIR';
import type { OHLCVBar } from '../src/types/trading';

export const TRADINGVIEW_VERIFIER_VERSION = '2b.1';
export const MAX_TV_CSV_CHARS = 2_000_000;
const MAX_TV_CSV_ROWS = 50_000;

export interface TradingViewCsvParseResult {
  rows: TradingViewTradeRow[];
  rawRows: number;
  hasCommissionColumn: boolean;
  errors: string[];
}

export interface TradingViewVerifyOptions {
  assumptions?: Partial<ExecutionAssumptions>;
  tolerances?: Partial<ParityTolerances & { timeToleranceSec: number }>;
}

const DEFAULT_VERIFY_TOLERANCES: ParityTolerances & { timeToleranceSec: number } = {
  priceTolerance: 1e-4,
  qtyTolerance: 1e-3,
  equityTolerance: 0.05,
  pctTolerance: 0.05,
  timeToleranceSec: 60,
};

/**
 * Minimal RFC-4180 CSV parser supporting quoted fields, escaped quotes (""),
 * UTF-8 BOM, CRLF/LF line endings, and strict bounds.
 */
function parseCsvLines(csvText: string): string[][] {
  const cleaned = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
        if (rows.length >= MAX_TV_CSV_ROWS) break;
      }
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
        if (rows.length >= MAX_TV_CSV_ROWS) break;
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0) && rows.length < MAX_TV_CSV_ROWS) {
      rows.push(row);
    }
  }

  return rows;
}

function parseLocaleNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  // Strip currency symbols, % signs, whitespace, and thousands commas safely.
  const stripped = raw.replace(/[$,\s%]/g, '').replace(/\u2212/g, '-');
  if (!stripped || stripped === '-' || stripped === 'N/A' || stripped === 'NaN') return null;
  const num = Number(stripped);
  return Number.isFinite(num) ? num : null;
}

function parseTradingViewTimestampSec(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Unix timestamp (seconds or milliseconds)
  if (/^\d{9,13}$/.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  }

  // Already has explicit timezone offset (Z or +/-HH:MM)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed.replace(' ', 'T'));
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  // TradingView default format: "YYYY-MM-DD HH:mm" or "YYYY-MM-DD HH:mm:ss" (treated as UTC)
  const tvMatch = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (tvMatch) {
    const [, y, m, d, hh, mm, ss] = tvMatch;
    const ms = Date.UTC(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      ss ? Number(ss) : 0,
    );
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  // Date-only ISO "YYYY-MM-DD"
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00Z`);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  const fallback = Date.parse(trimmed);
  return Number.isFinite(fallback) ? Math.floor(fallback / 1000) : null;
}

function findColumnIndex(headers: string[], patterns: RegExp[]): number {
  for (const pat of patterns) {
    const idx = headers.findIndex((h) => pat.test(h));
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Parses a TradingView Strategy Tester "List of Trades" CSV export into paired
 * round-trip trade rows. Supports both standard two-row-per-trade TradingView
 * exports (Entry/Exit rows keyed by Trade #) and already-paired single-row CSVs.
 */
export function parseTradingViewTradesCsv(csvText: string): TradingViewCsvParseResult {
  const errors: string[] = [];
  if (typeof csvText !== 'string' || !csvText.trim()) {
    return {
      rows: [],
      rawRows: 0,
      hasCommissionColumn: false,
      errors: ['CSV text is empty.'],
    };
  }
  if (csvText.length > MAX_TV_CSV_CHARS) {
    return {
      rows: [],
      rawRows: 0,
      hasCommissionColumn: false,
      errors: [`CSV exceeds maximum allowed size (${MAX_TV_CSV_CHARS} characters).`],
    };
  }

  const table = parseCsvLines(csvText);
  if (table.length < 2) {
    return {
      rows: [],
      rawRows: Math.max(0, table.length - 1),
      hasCommissionColumn: false,
      errors: ['CSV must contain a header row and at least one trade row.'],
    };
  }

  const rawHeaders = table[0];
  const headers = rawHeaders.map((h) => h.toLowerCase().trim());
  const dataRows = table.slice(1);

  const tradeNumCol = findColumnIndex(headers, [/^trade\s*#?$/, /^#$/, /^id$/]);
  const typeCol = findColumnIndex(headers, [/^type$/, /^side$/, /^direction$/]);
  const commCol = findColumnIndex(headers, [/^commission/, /^fees?$/]);
  const hasCommissionColumn = commCol >= 0;

  // Format A: Already-paired single-row CSV (Entry Price + Exit Price columns)
  const entryPricePairedCol = findColumnIndex(headers, [/^entry\s*price/]);
  const exitPricePairedCol = findColumnIndex(headers, [/^exit\s*price/]);
  if (entryPricePairedCol >= 0 && exitPricePairedCol >= 0) {
    const entryTimeCol = findColumnIndex(headers, [/^entry\s*(date|time)/]);
    const exitTimeCol = findColumnIndex(headers, [/^exit\s*(date|time)/]);
    const qtyCol = findColumnIndex(headers, [/^qty/, /^quantity/, /^contracts/, /^position\s*size/, /^size/]);
    const profitCol = findColumnIndex(headers, [/^net\s*p&l(?!\s*%)/, /^profit(?!\s*%)/, /^pnl(?!\s*%)/]);
    const profitPctCol = findColumnIndex(headers, [/^net\s*p&l\s*%/, /^profit\s*%/, /^pnl\s*%/]);
    const signalCol = findColumnIndex(headers, [/^signal$/, /^entry\s*signal/]);
    const exitSignalCol = findColumnIndex(headers, [/^exit\s*signal/]);

    const paired: TradingViewTradeRow[] = [];
    for (let i = 0; i < dataRows.length; i++) {
      const r = dataRows[i];
      const tradeNumber = tradeNumCol >= 0 ? Number(r[tradeNumCol]) || i + 1 : i + 1;
      const sideRaw = (typeCol >= 0 ? r[typeCol] : '').toLowerCase();
      const side: 'LONG' | 'SHORT' | null = sideRaw.includes('short') || sideRaw.includes('sell')
        ? 'SHORT'
        : sideRaw.includes('long') || sideRaw.includes('buy')
          ? 'LONG'
          : null;
      const entryPrice = parseLocaleNumber(r[entryPricePairedCol]);
      const exitPrice = parseLocaleNumber(r[exitPricePairedCol]);
      const quantity = qtyCol >= 0 ? parseLocaleNumber(r[qtyCol]) : null;
      const profit = profitCol >= 0 ? parseLocaleNumber(r[profitCol]) : 0;

      if (!side || entryPrice === null || exitPrice === null || quantity === null || profit === null) {
        errors.push(`Row ${i + 2}: missing or invalid paired trade field(s).`);
        continue;
      }

      const entryTimeRaw = entryTimeCol >= 0 ? r[entryTimeCol] || '' : '';
      const exitTimeRaw = exitTimeCol >= 0 ? r[exitTimeCol] || '' : '';
      const entryTimeSec = entryTimeRaw ? parseTradingViewTimestampSec(entryTimeRaw) : null;
      const exitTimeSec = exitTimeRaw ? parseTradingViewTimestampSec(exitTimeRaw) : null;
      if (entryTimeRaw && entryTimeSec === null) {
        errors.push(`Row ${i + 2}: unparseable entry timestamp "${entryTimeRaw}".`);
      }
      if (exitTimeRaw && exitTimeSec === null) {
        errors.push(`Row ${i + 2}: unparseable exit timestamp "${exitTimeRaw}".`);
      }

      paired.push({
        tradeNumber,
        side,
        entryTimeRaw,
        exitTimeRaw,
        entryTimeSec,
        exitTimeSec,
        entryPrice,
        exitPrice,
        quantity,
        profit,
        profitPct: profitPctCol >= 0 ? (parseLocaleNumber(r[profitPctCol]) ?? undefined) : undefined,
        commission: commCol >= 0 ? (parseLocaleNumber(r[commCol]) ?? undefined) : undefined,
        signal: signalCol >= 0 ? r[signalCol] || undefined : undefined,
        exitSignal: exitSignalCol >= 0 ? r[exitSignalCol] || undefined : undefined,
      });
    }

    return { rows: paired, rawRows: dataRows.length, hasCommissionColumn, errors };
  }

  // Format B: Standard TradingView Strategy Tester "List of Trades" (Entry + Exit rows)
  const signalCol = findColumnIndex(headers, [/^signal$/]);
  const dateCol = findColumnIndex(headers, [/^date\/time$/, /^date\s*and\s*time$/, /^date$/, /^time$/]);
  const priceCol = findColumnIndex(headers, [/^price\b/, /^fill\s*price/]);
  const qtyCol = findColumnIndex(headers, [
    /^position\s*size\s*\(qty\)/,
    /^contracts\b/,
    /^quantity\b/,
    /^qty\b/,
    /^size\b/,
  ]);
  const profitCol = findColumnIndex(headers, [
    /^net\s*p&l\b(?!.*%)/,
    /^profit\b(?!.*%)/,
    /^p&l\b(?!.*%)/,
  ]);
  const profitPctCol = findColumnIndex(headers, [
    /^net\s*p&l\s*%/,
    /^profit\s*%/,
    /^p&l\s*%/,
  ]);

  if (tradeNumCol < 0 || typeCol < 0 || dateCol < 0 || priceCol < 0 || qtyCol < 0) {
    return {
      rows: [],
      rawRows: dataRows.length,
      hasCommissionColumn,
      errors: [
        'CSV header does not match TradingView Strategy Tester "List of Trades" format (expected Trade #, Type, Date/Time, Price, Contracts/Qty).',
      ],
    };
  }

  interface PendingLeg {
    tradeNumber: number;
    side: 'LONG' | 'SHORT';
    entryTimeRaw: string;
    entryTimeSec: number | null;
    entryPrice: number;
    quantity: number;
    commission?: number;
    signal?: string;
  }

  const pendingEntries = new Map<number, PendingLeg>();
  const paired: TradingViewTradeRow[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    const tradeNum = Number(r[tradeNumCol]);
    if (!Number.isInteger(tradeNum) || tradeNum <= 0) {
      errors.push(`Row ${i + 2}: invalid Trade # "${r[tradeNumCol] || ''}".`);
      continue;
    }

    const typeRaw = (r[typeCol] || '').toLowerCase();
    const isEntry = typeRaw.includes('entry');
    const isExit = typeRaw.includes('exit');
    if (!isEntry && !isExit) {
      errors.push(`Row ${i + 2}: unrecognized Type "${r[typeCol] || ''}" (expected Entry/Exit long/short).`);
      continue;
    }

    const side: 'LONG' | 'SHORT' | null = typeRaw.includes('short')
      ? 'SHORT'
      : typeRaw.includes('long')
        ? 'LONG'
        : null;
    if (!side) {
      errors.push(`Row ${i + 2}: could not determine LONG/SHORT side from Type "${r[typeCol] || ''}".`);
      continue;
    }

    const timeRaw = r[dateCol] || '';
    const timeSec = parseTradingViewTimestampSec(timeRaw);
    if (timeSec === null) {
      errors.push(`Row ${i + 2}: unparseable timestamp "${timeRaw}".`);
    }

    const price = parseLocaleNumber(r[priceCol]);
    const qty = parseLocaleNumber(r[qtyCol]);
    const comm = commCol >= 0 ? (parseLocaleNumber(r[commCol]) ?? undefined) : undefined;
    const signal = signalCol >= 0 ? r[signalCol] || undefined : undefined;

    if (price === null || qty === null) {
      errors.push(`Row ${i + 2}: invalid price or quantity.`);
      continue;
    }

    if (isEntry) {
      pendingEntries.set(tradeNum, {
        tradeNumber: tradeNum,
        side,
        entryTimeRaw: timeRaw,
        entryTimeSec: timeSec,
        entryPrice: price,
        quantity: qty,
        commission: comm,
        signal,
      });
    } else {
      const entry = pendingEntries.get(tradeNum);
      if (!entry) {
        errors.push(`Row ${i + 2}: Exit row for Trade #${tradeNum} has no matching Entry row.`);
        continue;
      }
      pendingEntries.delete(tradeNum);

      const profit = profitCol >= 0 ? parseLocaleNumber(r[profitCol]) : null;
      if (profit === null) {
        errors.push(`Row ${i + 2}: Exit row for Trade #${tradeNum} is missing a valid Profit value.`);
        continue;
      }
      const combinedCommission =
        entry.commission !== undefined || comm !== undefined
          ? (entry.commission ?? 0) + (comm ?? 0)
          : undefined;

      paired.push({
        tradeNumber: tradeNum,
        side: entry.side,
        entryTimeRaw: entry.entryTimeRaw,
        exitTimeRaw: timeRaw,
        entryTimeSec: entry.entryTimeSec,
        exitTimeSec: timeSec,
        entryPrice: entry.entryPrice,
        exitPrice: price,
        quantity: entry.quantity,
        profit,
        profitPct: profitPctCol >= 0 ? (parseLocaleNumber(r[profitPctCol]) ?? undefined) : undefined,
        commission: combinedCommission,
        signal: entry.signal,
        exitSignal: signal,
      });
    }
  }

  for (const unmatched of pendingEntries.keys()) {
    errors.push(`Trade #${unmatched}: Entry row has no matching Exit row (open trade not closed in CSV).`);
  }

  paired.sort((a, b) => a.tradeNumber - b.tradeNumber);
  return { rows: paired, rawRows: dataRows.length, hasCommissionColumn, errors };
}

function computeTvMetrics(trades: TradingViewTradeRow[]): {
  tradeCount: number;
  winRate: number;
  netProfit: number;
  profitFactor: number;
  totalCommission: number;
} {
  const tradeCount = trades.length;
  const wins = trades.filter((t) => t.profit > 0);
  const losses = trades.filter((t) => t.profit <= 0);
  const grossWin = wins.reduce((s, t) => s + t.profit, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.profit, 0));
  const netProfit = trades.reduce((s, t) => s + t.profit, 0);
  const totalCommission = trades.reduce((s, t) => s + (t.commission ?? 0), 0);
  const winRate = tradeCount > 0 ? roundNum((wins.length / tradeCount) * 100, 2) : 0;
  const profitFactor =
    grossLoss > 0 ? roundNum(grossWin / grossLoss, 2) : grossWin > 0 ? 99.99 : 0;

  return {
    tradeCount,
    winRate,
    netProfit: roundNum(netProfit, 2),
    profitFactor,
    totalCommission: roundNum(totalCommission, 4),
  };
}

function snapshotCanonicalMetrics(
  trades: BacktestTrade[],
  finalEquity: number,
  initialCapital: number,
  winRate: number,
  profitFactor: number,
  maxDrawdownPct: number,
  totalCommission: number,
): ParityMetricsSnapshot {
  return {
    tradeCount: trades.length,
    winningTrades: trades.filter((t) => t.pnl > 0).length,
    losingTrades: trades.filter((t) => t.pnl <= 0).length,
    finalEquity: roundNum(finalEquity, 2),
    totalReturnPct: roundNum(((finalEquity - initialCapital) / Math.max(1, initialCapital)) * 100, 2),
    winRate: roundNum(winRate, 2),
    profitFactor: roundNum(profitFactor, 2),
    maxDrawdownPct: roundNum(maxDrawdownPct, 2),
    totalCommission: roundNum(totalCommission, 4),
  };
}

/**
 * Compares a real exported TradingView Strategy Tester CSV against the canonical
 * IR backtest on the exact same OHLCV dataset.
 *
 * `tradingViewVerified` is set to `true` ONLY when:
 * - IR is not blocked
 * - CSV parses with 0 errors and >= 1 paired trade
 * - Trade counts match identically
 * - Every trade matches side, timestamps, entry/exit prices, quantity, and profit within tolerance
 * - Aggregate metrics (win rate, profit factor, net profit, and commission when present) match
 */
export function verifyAgainstTradingViewCsv(
  strategy: TradingStrategy,
  pineCode: string,
  bars: OHLCVBar[],
  symbol: string,
  timeframe: string,
  csvText: string,
  options?: TradingViewVerifyOptions,
): ExternalTradingViewVerificationReport {
  const ir = buildCanonicalStrategyIR(strategy, { assumptions: options?.assumptions });
  const datasetHash = computeDatasetHash(bars);
  const codeFingerprint = computeCodeFingerprint(pineCode);
  const tolerances: ParityTolerances & { timeToleranceSec: number } = {
    ...DEFAULT_VERIFY_TOLERANCES,
    ...options?.tolerances,
  };
  const disclaimer =
    'External TradingView verification requires a Strategy Tester CSV export generated on the exact same OHLCV dataset (matching datasetHash), symbol, timeframe, and execution assumptions.';

  const emptyTvMetrics = {
    tradeCount: 0,
    winRate: 0,
    netProfit: 0,
    profitFactor: 0,
    totalCommission: 0,
  };

  if (ir.blocked) {
    return {
      verificationVersion: TRADINGVIEW_VERIFIER_VERSION,
      verifiedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      datasetHash,
      symbol,
      timeframe,
      barsEvaluated: bars.length,
      tradingViewVerified: false,
      verificationScope: csvText?.trim() ? 'EXTERNAL_TRADINGVIEW_CSV' : 'INTERNAL_ONLY_NO_CSV',
      status: 'BLOCKED',
      csvRowsParsed: 0,
      tvTradesPaired: 0,
      canonicalTradeCount: 0,
      matchedTrades: 0,
      tolerances,
      tvMetrics: emptyTvMetrics,
      canonicalMetrics: snapshotCanonicalMetrics([], ir.assumptions.initialCapital, ir.assumptions.initialCapital, 0, 0, 0, 0),
      discrepancies: [],
      parseErrors: [],
      disclaimer,
      summary: `BLOCKED: Strategy IR cannot be executed (${ir.blockedReasons[0] || 'unresolved specification issues'}).`,
    };
  }

  const bt = executeCanonicalBacktest(bars, ir, symbol);
  const canonicalTrades = bt.trades;
  const canonicalMetrics = snapshotCanonicalMetrics(
    canonicalTrades,
    bt.finalEquity,
    ir.assumptions.initialCapital,
    bt.winRate,
    bt.profitFactor,
    bt.maxDrawdownPct,
    bt.totalCommission ?? 0,
  );
  const canonicalNetProfit = roundNum(bt.finalEquity - ir.assumptions.initialCapital, 2);

  if (typeof csvText !== 'string' || !csvText.trim()) {
    return {
      verificationVersion: TRADINGVIEW_VERIFIER_VERSION,
      verifiedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      datasetHash,
      symbol,
      timeframe,
      barsEvaluated: bars.length,
      tradingViewVerified: false,
      verificationScope: 'INTERNAL_ONLY_NO_CSV',
      status: 'INCOMPLETE',
      csvRowsParsed: 0,
      tvTradesPaired: 0,
      canonicalTradeCount: canonicalTrades.length,
      matchedTrades: 0,
      tolerances,
      tvMetrics: emptyTvMetrics,
      canonicalMetrics,
      discrepancies: [],
      parseErrors: [],
      disclaimer,
      summary: 'INCOMPLETE: No TradingView Strategy Tester CSV was uploaded. External TradingView execution parity remains unverified.',
    };
  }

  const parsed = parseTradingViewTradesCsv(csvText);
  const tvTrades = parsed.rows;
  const tvMetrics = computeTvMetrics(tvTrades);

  if (tvTrades.length === 0) {
    return {
      verificationVersion: TRADINGVIEW_VERIFIER_VERSION,
      verifiedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      datasetHash,
      symbol,
      timeframe,
      barsEvaluated: bars.length,
      tradingViewVerified: false,
      verificationScope: 'EXTERNAL_TRADINGVIEW_CSV',
      status: 'INCOMPLETE',
      csvRowsParsed: parsed.rawRows,
      tvTradesPaired: 0,
      canonicalTradeCount: canonicalTrades.length,
      matchedTrades: 0,
      tolerances,
      tvMetrics,
      canonicalMetrics,
      discrepancies: [],
      parseErrors: parsed.errors.length > 0 ? parsed.errors : ['CSV contained zero completed round-trip trades; zero-trade CSV cannot verify execution parity.'],
      disclaimer,
      summary:
        parsed.errors.length > 0
          ? `INCOMPLETE: Could not pair any TradingView trades (${parsed.errors[0]}).`
          : 'INCOMPLETE: TradingView CSV contains zero completed trades; at least 1 matched trade is required for external verification.',
    };
  }

  const discrepancies: ParityDiscrepancy[] = [];
  if (tvTrades.length !== canonicalTrades.length) {
    discrepancies.push({
      type: 'trade_count',
      field: 'tradeCount',
      canonicalValue: String(canonicalTrades.length),
      pineValue: String(tvTrades.length),
      delta: tvTrades.length - canonicalTrades.length,
      detail: `Canonical backtest produced ${canonicalTrades.length} trades while TradingView CSV contains ${tvTrades.length} paired trades.`,
    });
  }

  const compareCount = Math.min(tvTrades.length, canonicalTrades.length);
  let matchedTrades = 0;

  for (let i = 0; i < compareCount; i++) {
    const c = canonicalTrades[i];
    const t = tvTrades[i];
    let tradeMatches = true;

    if (c.side !== t.side) {
      tradeMatches = false;
      discrepancies.push({
        type: 'signal_side',
        tradeIndex: i,
        barTime: c.entryTime,
        field: 'side',
        canonicalValue: c.side,
        pineValue: t.side,
        detail: `Trade #${i + 1}: side mismatch (canonical ${c.side} vs TradingView ${t.side}).`,
      });
    }

    if (t.entryTimeSec !== null) {
      const entryTimeDelta = Math.abs(c.entryTime - t.entryTimeSec);
      if (entryTimeDelta > tolerances.timeToleranceSec) {
        tradeMatches = false;
        discrepancies.push({
          type: 'signal_timestamp',
          tradeIndex: i,
          barTime: c.entryTime,
          field: 'entryTime',
          canonicalValue: String(c.entryTime),
          pineValue: String(t.entryTimeSec),
          delta: entryTimeDelta,
          tolerance: tolerances.timeToleranceSec,
          detail: `Trade #${i + 1}: entry timestamp differs by ${entryTimeDelta}s (tolerance ${tolerances.timeToleranceSec}s).`,
        });
      }
    } else {
      tradeMatches = false;
      discrepancies.push({
        type: 'signal_timestamp',
        tradeIndex: i,
        barTime: c.entryTime,
        field: 'entryTime',
        canonicalValue: String(c.entryTime),
        pineValue: t.entryTimeRaw || 'MISSING',
        detail: `Trade #${i + 1}: TradingView entry timestamp could not be parsed.`,
      });
    }

    if (t.exitTimeSec !== null) {
      const exitTimeDelta = Math.abs(c.exitTime - t.exitTimeSec);
      if (exitTimeDelta > tolerances.timeToleranceSec) {
        tradeMatches = false;
        discrepancies.push({
          type: 'exit_time',
          tradeIndex: i,
          barTime: c.exitTime,
          field: 'exitTime',
          canonicalValue: String(c.exitTime),
          pineValue: String(t.exitTimeSec),
          delta: exitTimeDelta,
          tolerance: tolerances.timeToleranceSec,
          detail: `Trade #${i + 1}: exit timestamp differs by ${exitTimeDelta}s (tolerance ${tolerances.timeToleranceSec}s).`,
        });
      }
    } else {
      tradeMatches = false;
      discrepancies.push({
        type: 'exit_time',
        tradeIndex: i,
        barTime: c.exitTime,
        field: 'exitTime',
        canonicalValue: String(c.exitTime),
        pineValue: t.exitTimeRaw || 'MISSING',
        detail: `Trade #${i + 1}: TradingView exit timestamp could not be parsed.`,
      });
    }

    const entryPriceDelta = Math.abs(c.entryPrice - t.entryPrice);
    if (entryPriceDelta > tolerances.priceTolerance) {
      tradeMatches = false;
      discrepancies.push({
        type: 'entry_price',
        tradeIndex: i,
        barTime: c.entryTime,
        field: 'entryPrice',
        canonicalValue: String(c.entryPrice),
        pineValue: String(t.entryPrice),
        delta: entryPriceDelta,
        tolerance: tolerances.priceTolerance,
        detail: `Trade #${i + 1}: entry price mismatch (canonical ${c.entryPrice} vs TradingView ${t.entryPrice}).`,
      });
    }

    const exitPriceDelta = Math.abs(c.exitPrice - t.exitPrice);
    if (exitPriceDelta > tolerances.priceTolerance) {
      tradeMatches = false;
      discrepancies.push({
        type: 'exit_price',
        tradeIndex: i,
        barTime: c.exitTime,
        field: 'exitPrice',
        canonicalValue: String(c.exitPrice),
        pineValue: String(t.exitPrice),
        delta: exitPriceDelta,
        tolerance: tolerances.priceTolerance,
        detail: `Trade #${i + 1}: exit price mismatch (canonical ${c.exitPrice} vs TradingView ${t.exitPrice}).`,
      });
    }

    const qtyDelta = Math.abs(c.quantity - t.quantity);
    if (qtyDelta > tolerances.qtyTolerance) {
      tradeMatches = false;
      discrepancies.push({
        type: 'position_size',
        tradeIndex: i,
        barTime: c.entryTime,
        field: 'quantity',
        canonicalValue: String(c.quantity),
        pineValue: String(t.quantity),
        delta: qtyDelta,
        tolerance: tolerances.qtyTolerance,
        detail: `Trade #${i + 1}: position size mismatch (canonical ${c.quantity} vs TradingView ${t.quantity}).`,
      });
    }

    const pnlDelta = Math.abs(c.pnl - t.profit);
    if (pnlDelta > tolerances.equityTolerance) {
      tradeMatches = false;
      discrepancies.push({
        type: 'metric_mismatch',
        tradeIndex: i,
        barTime: c.exitTime,
        field: 'tradePnl',
        canonicalValue: String(c.pnl),
        pineValue: String(t.profit),
        delta: pnlDelta,
        tolerance: tolerances.equityTolerance,
        detail: `Trade #${i + 1}: profit mismatch (canonical ${c.pnl} vs TradingView ${t.profit}).`,
      });
    }

    if (tradeMatches) matchedTrades++;
  }

  const netProfitDelta = Math.abs(canonicalNetProfit - tvMetrics.netProfit);
  if (netProfitDelta > tolerances.equityTolerance) {
    discrepancies.push({
      type: 'metric_mismatch',
      field: 'netProfit',
      canonicalValue: String(canonicalNetProfit),
      pineValue: String(tvMetrics.netProfit),
      delta: netProfitDelta,
      tolerance: tolerances.equityTolerance,
      detail: `Net profit mismatch (canonical ${canonicalNetProfit} vs TradingView ${tvMetrics.netProfit}).`,
    });
  }

  const winRateDelta = Math.abs(canonicalMetrics.winRate - tvMetrics.winRate);
  if (winRateDelta > tolerances.pctTolerance) {
    discrepancies.push({
      type: 'metric_mismatch',
      field: 'winRate',
      canonicalValue: String(canonicalMetrics.winRate),
      pineValue: String(tvMetrics.winRate),
      delta: winRateDelta,
      tolerance: tolerances.pctTolerance,
      detail: `Win rate mismatch (canonical ${canonicalMetrics.winRate}% vs TradingView ${tvMetrics.winRate}%).`,
    });
  }

  const pfDelta = Math.abs(canonicalMetrics.profitFactor - tvMetrics.profitFactor);
  if (pfDelta > tolerances.pctTolerance) {
    discrepancies.push({
      type: 'metric_mismatch',
      field: 'profitFactor',
      canonicalValue: String(canonicalMetrics.profitFactor),
      pineValue: String(tvMetrics.profitFactor),
      delta: pfDelta,
      tolerance: tolerances.pctTolerance,
      detail: `Profit factor mismatch (canonical ${canonicalMetrics.profitFactor} vs TradingView ${tvMetrics.profitFactor}).`,
    });
  }

  if (parsed.hasCommissionColumn) {
    const commDelta = Math.abs(canonicalMetrics.totalCommission - tvMetrics.totalCommission);
    if (commDelta > tolerances.equityTolerance) {
      discrepancies.push({
        type: 'metric_mismatch',
        field: 'totalCommission',
        canonicalValue: String(canonicalMetrics.totalCommission),
        pineValue: String(tvMetrics.totalCommission),
        delta: commDelta,
        tolerance: tolerances.equityTolerance,
        detail: `Total commission mismatch (canonical ${canonicalMetrics.totalCommission} vs TradingView ${tvMetrics.totalCommission}).`,
      });
    }
  }

  const tradingViewVerified =
    tvTrades.length >= 1 &&
    matchedTrades === tvTrades.length &&
    tvTrades.length === canonicalTrades.length &&
    discrepancies.length === 0 &&
    parsed.errors.length === 0;

  const status = tradingViewVerified ? 'VERIFIED' : 'FAILED';
  const summary = tradingViewVerified
    ? `VERIFIED: All ${matchedTrades} TradingView CSV trades and summary metrics matched canonical IR on dataset ${datasetHash.slice(0, 12)}… within tolerance.`
    : `FAILED: ${matchedTrades}/${tvTrades.length} trades matched canonical IR (${discrepancies.length} discrepancy(ies), ${parsed.errors.length} parse error(s)). External TradingView parity is NOT verified.`;

  return {
    verificationVersion: TRADINGVIEW_VERIFIER_VERSION,
    verifiedAt: new Date().toISOString(),
    strategyId: ir.strategyId,
    strategyVersion: ir.strategyVersion,
    irVersion: ir.irVersion,
    specFingerprint: ir.specFingerprint,
    codeFingerprint,
    datasetHash,
    symbol,
    timeframe,
    barsEvaluated: bars.length,
    tradingViewVerified,
    verificationScope: 'EXTERNAL_TRADINGVIEW_CSV',
    status,
    csvRowsParsed: parsed.rawRows,
    tvTradesPaired: tvTrades.length,
    canonicalTradeCount: canonicalTrades.length,
    matchedTrades,
    tolerances,
    tvMetrics,
    canonicalMetrics,
    discrepancies,
    parseErrors: parsed.errors,
    disclaimer,
    summary,
  };
}
