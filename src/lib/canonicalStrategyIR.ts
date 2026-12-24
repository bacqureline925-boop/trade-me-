import type {
  BacktestEquityPoint,
  BacktestResult,
  BacktestTrade,
  CanonicalConditionSpec,
  CanonicalExecutableIR,
  CanonicalStopLossSpec,
  CanonicalTakeProfitSpec,
  ExecutableConditionType,
  ExecutableEntryCondition,
  ExecutableIndicatorSpec,
  ExecutableStopLossRule,
  ExecutableTakeProfitRule,
  ExecutionAssumptions,
  OHLCVBar,
  Timeframe,
  TradingSessionId,
  TradingStrategy,
} from '../types/trading';

export const CANONICAL_IR_VERSION = '2b.2';
export const DEFAULT_SEQ_MAX_BARS = 40;
export const DEFAULT_CONFIRM_ON_CLOSE = true;

export const DEFAULT_EXECUTION_ASSUMPTIONS: ExecutionAssumptions = {
  fillMode: 'signal_close',
  commissionPct: 0.04,
  slippageBps: 1,
  intrabarAmbiguity: 'stop_first',
  allowPyramiding: false,
  positionSizingMode: 'fixed_risk_pct',
  riskPerTradePct: 1.0,
  initialCapital: 100000,
  pricescale: 100000,
  mintick: 0.00001,
  timezone: 'UTC',
  pointValue: 1,
  qtyStep: 0.0001,
  minQty: 0.0001,
  maxLeverage: 100,
  includeCostsInRisk: false,
  maxTradesPerDay: 5,
  enforceSessionSchedule: false,
  activeSessions: ['asian', 'london', 'new_york'],
};

/**
 * Pure synchronous SHA-256 (FIPS 180-4) so fingerprints are identical in Node and browser.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

export function sha256Hex(input: string): string {
  const bytes = utf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export function normalizePineForHash(code: string): string {
  return String(code || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

export function computeCodeFingerprint(pineCode: string): string {
  return sha256Hex(normalizePineForHash(pineCode));
}

export function computeDatasetHash(bars: OHLCVBar[]): string {
  const payload = bars
    .map((b) => `${b.time},${b.open},${b.high},${b.low},${b.close},${b.volume ?? 0}`)
    .join('\n');
  return sha256Hex(payload);
}

function countStepDecimals(step: number): number {
  if (!Number.isFinite(step) || step >= 1) return 0;
  const s = step.toString();
  if (s.includes('e-')) {
    const exp = Number(s.split('e-')[1]);
    return Math.min(8, Math.max(0, Math.round(exp)));
  }
  return Math.min(8, Math.max(0, (s.split('.')[1] || '').length));
}

/**
 * Single authoritative position sizing formula shared identically between
 * Canonical IR backtester, Pine Script v6 generator, and independent Pine parity evaluator.
 */
export function computeCanonicalOrderQty(
  equity: number,
  entryPrice: number,
  stopLoss: number,
  assumptions: ExecutionAssumptions,
): {
  quantity: number;
  riskDollar: number;
  stopDist: number;
  effectiveRiskPerUnit: number;
  rawQty: number;
  maxQtyByLeverage: number;
  cappedByLeverage: boolean;
} {
  const pointValue =
    Number.isFinite(assumptions.pointValue) && assumptions.pointValue! > 0
      ? Number(assumptions.pointValue)
      : 1;
  const qtyStep =
    Number.isFinite(assumptions.qtyStep) && assumptions.qtyStep! > 0
      ? Number(assumptions.qtyStep)
      : 0.0001;
  const minQty =
    Number.isFinite(assumptions.minQty) && assumptions.minQty! > 0
      ? Number(assumptions.minQty)
      : qtyStep;
  const maxLeverage =
    Number.isFinite(assumptions.maxLeverage) && assumptions.maxLeverage! > 0
      ? Number(assumptions.maxLeverage)
      : 100;
  const includeCostsInRisk = Boolean(assumptions.includeCostsInRisk);

  const safeEquity = Math.max(0, Number.isFinite(equity) ? equity : 0);
  const minRiskDist = assumptions.mintick * 10;
  const stopDist = Math.max(minRiskDist, Math.abs(entryPrice - stopLoss));
  const riskDollar = safeEquity * (assumptions.riskPerTradePct / 100);
  const roundTripCostRate =
    2 * (assumptions.commissionPct / 100) + 2 * (assumptions.slippageBps / 10000);
  const perUnitCost = includeCostsInRisk ? entryPrice * pointValue * roundTripCostRate : 0;
  const effectiveRiskPerUnit = Math.max(minRiskDist * pointValue, stopDist * pointValue + perUnitCost);
  const unitNotional = Math.max(assumptions.mintick, entryPrice * pointValue);

  const rawQty =
    assumptions.positionSizingMode === 'percent_of_equity'
      ? (safeEquity * Math.min(1, assumptions.riskPerTradePct / 100)) / unitNotional
      : riskDollar / effectiveRiskPerUnit;

  const maxQtyByLeverage = (safeEquity * maxLeverage) / unitNotional;
  const cappedByLeverage = rawQty > maxQtyByLeverage;
  const capped = Math.min(rawQty, maxQtyByLeverage);
  const stepDecimals = countStepDecimals(qtyStep);
  const stepped = Math.floor((capped + 1e-12) / qtyStep) * qtyStep;
  const quantity = stepped < minQty ? 0 : roundNum(stepped, stepDecimals);

  return {
    quantity,
    riskDollar,
    stopDist,
    effectiveRiskPerUnit,
    rawQty,
    maxQtyByLeverage,
    cappedByLeverage,
  };
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = stableSortValue(v);
    }
    return out;
  }
  return value;
}

export function computeSpecFingerprint(ir: Omit<CanonicalExecutableIR, 'specFingerprint' | 'compiledAt'>): string {
  const payload = stableSortValue({
    irVersion: ir.irVersion,
    strategyVersion: ir.strategyVersion,
    timeframe: ir.timeframe,
    direction: ir.direction,
    executionMode: ir.executionMode,
    seqMaxBars: ir.seqMaxBars,
    confirmOnClose: ir.confirmOnClose,
    sessionFilter: ir.sessionFilter,
    htfTimeframe: ir.htfTimeframe ?? null,
    indicators: ir.indicators.map((i) => ({ type: i.type, period: i.period })),
    longConditions: ir.longConditions.map((c) => ({
      type: c.type,
      order: c.order,
      lookback: c.lookback,
      recent_window: c.recent_window,
      period: c.period,
      fast: c.fast,
      slow: c.slow,
      signal: c.signal,
      level: c.level,
      std: c.std,
      min_body_pct: c.min_body_pct,
      wick_ratio: c.wick_ratio,
      entry_pct: c.entry_pct,
      tf: c.tf,
      session: c.session ?? null,
      zone_source: c.zone_source ?? null,
      zone_buffer_atr: c.zone_buffer_atr ?? null,
      impulse_atr_mult: c.impulse_atr_mult ?? null,
      pivot_len: c.pivot_len ?? null,
      session_window: c.session_window ?? null,
      session_tz: c.session_tz ?? null,
      touch_tolerance_atr: c.touch_tolerance_atr ?? null,
    })),
    shortConditions: ir.shortConditions.map((c) => ({
      type: c.type,
      order: c.order,
      lookback: c.lookback,
      recent_window: c.recent_window,
      period: c.period,
      fast: c.fast,
      slow: c.slow,
      signal: c.signal,
      level: c.level,
      std: c.std,
      min_body_pct: c.min_body_pct,
      wick_ratio: c.wick_ratio,
      entry_pct: c.entry_pct,
      tf: c.tf,
      session: c.session ?? null,
      zone_source: c.zone_source ?? null,
      zone_buffer_atr: c.zone_buffer_atr ?? null,
      impulse_atr_mult: c.impulse_atr_mult ?? null,
      pivot_len: c.pivot_len ?? null,
      session_window: c.session_window ?? null,
      session_tz: c.session_tz ?? null,
      touch_tolerance_atr: c.touch_tolerance_atr ?? null,
    })),
    stopLoss: {
      mode: ir.stopLoss.mode,
      value: ir.stopLoss.value,
      lookback: ir.stopLoss.lookback,
      zone_source: ir.stopLoss.zone_source ?? null,
      zone_buffer_atr: ir.stopLoss.zone_buffer_atr ?? null,
    },
    takeProfit: {
      mode: ir.takeProfit.mode,
      value: ir.takeProfit.value,
      zone_source: ir.takeProfit.zone_source ?? null,
      session_window: ir.takeProfit.session_window ?? null,
      session_tz: ir.takeProfit.session_tz ?? null,
    },
    riskPerTradePct: ir.riskPerTradePct,
    assumptions: {
      fillMode: ir.assumptions.fillMode,
      commissionPct: ir.assumptions.commissionPct,
      slippageBps: ir.assumptions.slippageBps,
      intrabarAmbiguity: ir.assumptions.intrabarAmbiguity,
      positionSizingMode: ir.assumptions.positionSizingMode,
      riskPerTradePct: ir.assumptions.riskPerTradePct,
      initialCapital: ir.assumptions.initialCapital,
      mintick: ir.assumptions.mintick,
      pointValue: ir.assumptions.pointValue ?? 1,
      qtyStep: ir.assumptions.qtyStep ?? 0.0001,
      minQty: ir.assumptions.minQty ?? 0.0001,
      maxLeverage: ir.assumptions.maxLeverage ?? 100,
      includeCostsInRisk: Boolean(ir.assumptions.includeCostsInRisk),
    },
  });
  return sha256Hex(JSON.stringify(payload));
}

export const EXACT_PARITY_CONDITION_TYPES: ReadonlySet<ExecutableConditionType> = new Set([
  'liquidity_sweep_low',
  'liquidity_sweep_high',
  'bos_bull',
  'bos_bear',
  'choch_bull',
  'choch_bear',
  'fvg_retest_bull',
  'fvg_retest_bear',
  'order_block_retest_bull',
  'order_block_retest_bear',
  'sr_level_bounce_bull',
  'sr_level_bounce_bear',
  'engulfing_bull',
  'engulfing_bear',
  'pin_bar_bull',
  'pin_bar_bear',
  'inside_bar_break_up',
  'inside_bar_break_down',
  'displacement_candle_bull',
  'displacement_candle_bear',
  'trend_structure_bull',
  'trend_structure_bear',
  'ema_cross_up',
  'ema_cross_down',
  'price_above_ema',
  'price_below_ema',
  'sma_cross_up',
  'sma_cross_down',
  'price_above_sma',
  'price_below_sma',
  'price_above_vwap',
  'price_below_vwap',
  'rsi_cross_above',
  'rsi_cross_below',
  'rsi_above',
  'rsi_below',
  'macd_cross_up',
  'macd_cross_down',
  'bb_break_up',
  'bb_break_down',
  'bb_touch_low',
  'bb_touch_high',
  'fib_retracement_bull',
  'fib_retracement_bear',
  'stoch_cross_up',
  'stoch_cross_down',
  'stoch_oversold',
  'stoch_overbought',
  'supertrend_bull',
  'supertrend_bear',
  'volume_spike',
  // Phase 2B.1 definition-driven PA concepts (enforced only when explicit trader definition + source_citation are provided)
  'demand_zone_touch',
  'supply_zone_touch',
  'trendline_bounce_bull',
  'trendline_bounce_bear',
  'trendline_break_up',
  'trendline_break_down',
  'session_range_break_up',
  'session_range_break_down',
  'session_high_sweep',
  'session_low_sweep',
]);

export const STATEFUL_CONDITION_TYPES: ReadonlySet<ExecutableConditionType> = new Set([
  'fvg_retest_bull',
  'fvg_retest_bear',
  'order_block_retest_bull',
  'order_block_retest_bear',
  'demand_zone_touch',
  'supply_zone_touch',
  'trendline_bounce_bull',
  'trendline_bounce_bear',
  'trendline_break_up',
  'trendline_break_down',
  'session_range_break_up',
  'session_range_break_down',
  'session_high_sweep',
  'session_low_sweep',
]);

export const UNSUPPORTED_CONDITION_REASONS: Partial<Record<ExecutableConditionType, string>> = {};

export const EXACT_PARITY_SL_MODES: ReadonlySet<ExecutableStopLossRule['mode']> = new Set([
  'sweep_wick',
  'swing_low_high',
  'zone_edge',
  'prev_candle',
  'atr_multiple',
  'fixed_pct',
]);

export const EXACT_PARITY_TP_MODES: ReadonlySet<ExecutableTakeProfitRule['mode']> = new Set([
  'fixed_rr',
  'opposing_swing',
  'opposing_zone',
  'session_extreme',
  'atr_multiple',
  'fixed_pct',
]);

export const UNSUPPORTED_PINE_CONSTRUCTS: ReadonlyArray<{
  label: string;
  pattern: RegExp;
  reason: string;
}> = [
  {
    label: 'request.security_lower_tf',
    pattern: /\brequest\.security_lower_tf\s*\(/i,
    reason: 'Intrabar lower-timeframe requests are unsupported in bar-level deterministic parity testing.',
  },
  {
    label: 'request.financial',
    pattern: /\brequest\.financial\s*\(/i,
    reason: 'Fundamental financial feeds are unavailable in OHLCV parity datasets.',
  },
  {
    label: 'request.earnings',
    pattern: /\brequest\.earnings\s*\(/i,
    reason: 'Earnings event feeds are unavailable in OHLCV parity datasets.',
  },
  {
    label: 'request.dividends',
    pattern: /\brequest\.dividends\s*\(/i,
    reason: 'Dividend feeds are unavailable in OHLCV parity datasets.',
  },
  {
    label: 'request.splits',
    pattern: /\brequest\.splits\s*\(/i,
    reason: 'Split feeds are unavailable in OHLCV parity datasets.',
  },
  {
    label: 'matrix.*',
    pattern: /\bmatrix\.\w+/i,
    reason: 'Pine matrix operations are outside the supported canonical IR subset.',
  },
  {
    label: 'map.*',
    pattern: /\bmap\.\w+/i,
    reason: 'Pine map collections are outside the supported canonical IR subset.',
  },
  {
    label: 'array.new_*',
    pattern: /\barray\.new_\w+/i,
    reason: 'Dynamic mutable Pine arrays are outside the supported canonical IR subset.',
  },
];

export const PINE_TF_CODE_MAP: Record<string, string> = {
  '1m': '1',
  '2m': '2',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '45m': '45',
  '1h': '60',
  '2h': '120',
  '3h': '180',
  '4h': '240',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
};

export function normalizeMintick(pricescale: number): number {
  const ps = Number.isFinite(pricescale) && pricescale > 0 ? pricescale : 100000;
  return 1 / ps;
}

export function roundNum(val: number, decimals: number): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** Math.max(0, Math.min(8, decimals));
  return Math.round(val * f) / f;
}

export function isValidSessionWindow(win?: string): boolean {
  if (!win || !/^\d{4}-\d{4}$/.test(win)) return false;
  const sh = Number(win.slice(0, 2));
  const sm = Number(win.slice(2, 4));
  const eh = Number(win.slice(5, 7));
  const em = Number(win.slice(7, 9));
  return sh >= 0 && sh <= 23 && sm >= 0 && sm <= 59 && eh >= 0 && eh <= 23 && em >= 0 && em <= 59 && win.slice(0, 4) !== win.slice(5, 9);
}

export function isValidIanaTimezone(tz?: string): boolean {
  if (!tz || typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function hasExplicitSourceCitation(citation?: string): boolean {
  const c = String(citation || '').trim();
  return c.length > 0 && c !== 'UNSPECIFIED_EXPLICIT_RULE';
}

export function resolveExecutionAssumptions(
  strategy: TradingStrategy,
  overrides?: Partial<ExecutionAssumptions>,
): ExecutionAssumptions {
  const pricescale = overrides?.pricescale ?? DEFAULT_EXECUTION_ASSUMPTIONS.pricescale;
  const mintick = overrides?.mintick ?? normalizeMintick(pricescale);
  const riskPct = Number.isFinite(overrides?.riskPerTradePct)
    ? Math.max(0.1, Math.min(10, Number(overrides!.riskPerTradePct)))
    : Number.isFinite(strategy.params?.riskPerTradePct)
      ? Math.max(0.1, Math.min(10, Number(strategy.params.riskPerTradePct)))
      : 1.0;

  return {
    fillMode: overrides?.fillMode ?? DEFAULT_EXECUTION_ASSUMPTIONS.fillMode,
    commissionPct:
      overrides?.commissionPct !== undefined && Number.isFinite(overrides.commissionPct)
        ? Math.max(0, Math.min(2, Number(overrides.commissionPct)))
        : DEFAULT_EXECUTION_ASSUMPTIONS.commissionPct,
    slippageBps:
      overrides?.slippageBps !== undefined && Number.isFinite(overrides.slippageBps)
        ? Math.max(0, Math.min(100, Number(overrides.slippageBps)))
        : DEFAULT_EXECUTION_ASSUMPTIONS.slippageBps,
    intrabarAmbiguity: overrides?.intrabarAmbiguity ?? DEFAULT_EXECUTION_ASSUMPTIONS.intrabarAmbiguity,
    allowPyramiding: false,
    positionSizingMode: overrides?.positionSizingMode ?? DEFAULT_EXECUTION_ASSUMPTIONS.positionSizingMode,
    riskPerTradePct: riskPct,
    initialCapital:
      overrides?.initialCapital !== undefined && Number.isFinite(overrides.initialCapital)
        ? Math.max(100, Number(overrides.initialCapital))
        : DEFAULT_EXECUTION_ASSUMPTIONS.initialCapital,
    pricescale,
    mintick,
    timezone: overrides?.timezone || DEFAULT_EXECUTION_ASSUMPTIONS.timezone,
    pointValue:
      overrides?.pointValue !== undefined && Number.isFinite(overrides.pointValue) && overrides.pointValue > 0
        ? Number(overrides.pointValue)
        : DEFAULT_EXECUTION_ASSUMPTIONS.pointValue,
    qtyStep:
      overrides?.qtyStep !== undefined && Number.isFinite(overrides.qtyStep) && overrides.qtyStep > 0
        ? Number(overrides.qtyStep)
        : DEFAULT_EXECUTION_ASSUMPTIONS.qtyStep,
    minQty:
      overrides?.minQty !== undefined && Number.isFinite(overrides.minQty) && overrides.minQty > 0
        ? Number(overrides.minQty)
        : DEFAULT_EXECUTION_ASSUMPTIONS.minQty,
    maxLeverage:
      overrides?.maxLeverage !== undefined && Number.isFinite(overrides.maxLeverage) && overrides.maxLeverage > 0
        ? Number(overrides.maxLeverage)
        : DEFAULT_EXECUTION_ASSUMPTIONS.maxLeverage,
    includeCostsInRisk: Boolean(overrides?.includeCostsInRisk ?? DEFAULT_EXECUTION_ASSUMPTIONS.includeCostsInRisk),
    maxTradesPerDay:
      overrides?.maxTradesPerDay !== undefined && Number.isFinite(overrides.maxTradesPerDay)
        ? Math.max(1, Math.round(Number(overrides.maxTradesPerDay)))
        : undefined,
    enforceSessionSchedule: Boolean(overrides?.enforceSessionSchedule),
    activeSessions: overrides?.activeSessions?.length ? [...overrides.activeSessions] : undefined,
  };
}

function normalizeCondition(
  cond: ExecutableEntryCondition,
  side: 'long' | 'short',
  idx: number,
): CanonicalConditionSpec {
  const isExact = EXACT_PARITY_CONDITION_TYPES.has(cond.type);
  const tf = cond.tf ?? 'current';
  const citationStr = String(cond.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
  const explicitCite = hasExplicitSourceCitation(citationStr);

  let unsupportedReason: string | undefined;
  if (!isExact) {
    unsupportedReason =
      UNSUPPORTED_CONDITION_REASONS[cond.type] ||
      `Condition type "${cond.type}" is not in the exact-parity canonical instruction set.`;
  } else if (tf !== 'current') {
    if (!PINE_TF_CODE_MAP[tf]) {
      unsupportedReason = `Per-condition timeframe override ("${tf}") is not supported.`;
    } else if (STATEFUL_CONDITION_TYPES.has(cond.type)) {
      unsupportedReason = `Per-condition timeframe override ("${tf}") is unsupported for stateful zone/trendline/session tracker condition "${cond.type}". Use top-level htf_timeframe or chart timeframe.`;
    }
  }

  // Strict definition-driven operational checks for Phase 2B.1 advanced PA concepts (NO silent universal assumptions)
  let zone_source = cond.zone_source;
  let zone_buffer_atr =
    typeof cond.zone_buffer_atr === 'number' && Number.isFinite(cond.zone_buffer_atr) && cond.zone_buffer_atr >= 0
      ? roundNum(cond.zone_buffer_atr, 4)
      : undefined;
  let impulse_atr_mult =
    typeof cond.impulse_atr_mult === 'number' && Number.isFinite(cond.impulse_atr_mult) && cond.impulse_atr_mult > 0
      ? roundNum(cond.impulse_atr_mult, 4)
      : undefined;
  let pivot_len =
    typeof cond.pivot_len === 'number' && Number.isInteger(cond.pivot_len) && cond.pivot_len >= 2 && cond.pivot_len <= 30
      ? cond.pivot_len
      : undefined;
  const session_window = cond.session_window;
  const session_tz = cond.session_tz;
  const touch_tolerance_atr =
    typeof cond.touch_tolerance_atr === 'number' && Number.isFinite(cond.touch_tolerance_atr) && cond.touch_tolerance_atr >= 0
      ? roundNum(cond.touch_tolerance_atr, 4)
      : undefined;

  if (!unsupportedReason && (cond.type === 'demand_zone_touch' || cond.type === 'supply_zone_touch')) {
    const missing: string[] = [];
    if (!explicitCite) missing.push('explicit source_citation');
    if (impulse_atr_mult === undefined) missing.push('impulse_atr_mult (> 0)');
    if (!zone_source && pivot_len === undefined) missing.push('zone_source or pivot_len (2..30)');
    if (missing.length > 0) {
      unsupportedReason = `Advanced PA condition "${cond.type}" requires explicit trader-defined parameters: ${missing.join(', ')}. Refusing arbitrary universal zone assumptions.`;
    } else {
      zone_source = zone_source ?? 'pivot_base';
      if (zone_source === 'pivot_base' && pivot_len === undefined) {
        unsupportedReason = `Condition "${cond.type}" with zone_source="pivot_base" requires explicit pivot_len (integer 2..30).`;
      }
    }
  } else if (
    !unsupportedReason &&
    (cond.type === 'trendline_bounce_bull' ||
      cond.type === 'trendline_bounce_bear' ||
      cond.type === 'trendline_break_up' ||
      cond.type === 'trendline_break_down')
  ) {
    const missing: string[] = [];
    if (!explicitCite) missing.push('explicit source_citation');
    if (pivot_len === undefined) missing.push('pivot_len (integer 2..30)');
    if (
      (cond.type === 'trendline_bounce_bull' || cond.type === 'trendline_bounce_bear') &&
      touch_tolerance_atr === undefined
    ) {
      missing.push('touch_tolerance_atr (>= 0)');
    }
    if (missing.length > 0) {
      unsupportedReason = `Causal trendline condition "${cond.type}" requires explicit trader-defined parameters: ${missing.join(', ')}. Refusing arbitrary diagonal trendline assumptions.`;
    }
  } else if (
    !unsupportedReason &&
    (cond.type === 'session_range_break_up' ||
      cond.type === 'session_range_break_down' ||
      cond.type === 'session_high_sweep' ||
      cond.type === 'session_low_sweep')
  ) {
    const missing: string[] = [];
    if (!explicitCite) missing.push('explicit source_citation');
    if (!isValidSessionWindow(session_window)) missing.push('session_window ("HHMM-HHMM")');
    if (!isValidIanaTimezone(session_tz)) missing.push('session_tz (valid IANA timezone)');
    if (missing.length > 0) {
      unsupportedReason = `Session-range condition "${cond.type}" requires explicit trader-defined parameters: ${missing.join(', ')}. Refusing rolling-window fallback.`;
    }
  }

  const fast = Math.max(2, Math.min(100, Math.round(cond.fast ?? 9)));
  const slow = Math.max(fast + 1, Math.min(250, Math.round(cond.slow ?? 21)));
  const period = Math.max(2, Math.min(200, Math.round(cond.period ?? 14)));
  const signal = Math.max(2, Math.min(50, Math.round(cond.signal ?? 9)));
  const lookback = Math.max(5, Math.min(80, Math.round(cond.lookback ?? 14)));
  const recent_window = Math.max(1, Math.min(20, Math.round(cond.recent_window ?? 1)));
  const level =
    typeof cond.level === 'number' && Number.isFinite(cond.level)
      ? roundNum(cond.level, 4)
      : cond.type === 'stoch_oversold'
        ? 25
        : cond.type === 'stoch_overbought'
          ? 75
          : cond.type === 'stoch_cross_up'
            ? 45
            : cond.type === 'stoch_cross_down'
              ? 55
              : cond.type === 'rsi_above' || cond.type === 'rsi_below'
                ? 50
                : side === 'long'
                  ? 30
                  : 70;
  const std =
    typeof cond.std === 'number' && Number.isFinite(cond.std)
      ? roundNum(
          cond.type === 'supertrend_bull' || cond.type === 'supertrend_bear'
            ? Math.max(1, Math.min(10, cond.std))
            : cond.type === 'volume_spike'
              ? Math.max(1.1, Math.min(10, cond.std))
              : Math.max(0.5, Math.min(5, cond.std)),
          4,
        )
      : cond.type === 'supertrend_bull' || cond.type === 'supertrend_bear'
        ? 3.0
        : cond.type === 'volume_spike'
          ? 1.4
          : 2.0;

  const min_body_pct = Math.max(
    10,
    Math.min(
      95,
      roundNum(
        cond.min_body_pct ??
          (cond.type === 'displacement_candle_bull' || cond.type === 'displacement_candle_bear' ? 65 : 50),
        2,
      ),
    ),
  );
  const wick_ratio = Math.max(0.2, Math.min(0.9, roundNum(cond.wick_ratio ?? 0.55, 2)));
  const entry_pct = Math.max(
    0,
    Math.min(
      1,
      roundNum(
        cond.entry_pct ??
          (cond.type === 'fib_retracement_bull' || cond.type === 'fib_retracement_bear' ? 0.618 : 0.5),
        3,
      ),
    ),
  );

  return {
    id: `${side}Cond_${idx + 1}`,
    side,
    order: idx + 1,
    type: cond.type,
    label: String(cond.label || cond.type.replace(/_/g, ' ')).slice(0, 200),
    source_citation: citationStr,
    lookback,
    recent_window,
    period,
    fast,
    slow,
    signal,
    level,
    std,
    min_body_pct,
    wick_ratio,
    entry_pct,
    tf,
    session: cond.session,
    zone_source,
    zone_buffer_atr,
    impulse_atr_mult,
    pivot_len,
    session_window,
    session_tz,
    touch_tolerance_atr,
    supportLevel: unsupportedReason ? 'UNSUPPORTED_BLOCKED' : 'EXACT_PARITY',
    unsupportedReason,
  };
}

/**
 * Builds the single authoritative, versioned, validated CanonicalExecutableIR.
 * Both Pine Script v6 generation and internal backtesting/replay MUST derive strictly from this IR.
 * Zero silent generic fallbacks, zero fabricated defaults for unresolved/blocked strategies.
 */
export function buildCanonicalStrategyIR(
  strategy: TradingStrategy,
  options?: {
    assumptions?: Partial<ExecutionAssumptions>;
    allowPartialDraft?: boolean;
  },
): CanonicalExecutableIR {
  const assumptions = resolveExecutionAssumptions(strategy, options?.assumptions);
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const supportedFeatures: string[] = [];
  const unsupportedFeatures: string[] = [];

  const spec = strategy.compilerSpec;
  const exec = spec?.executable_logic;

  // Phase 1 evidence gate preservation
  if (spec?.evidence_profile) {
    if (
      spec.evidence_profile.access_level === 'thumbnail_only' ||
      spec.evidence_profile.access_level === 'metadata_only'
    ) {
      blockedReasons.push(
        `Evidence gate blocked (${spec.evidence_profile.access_level}): full source rules were not accessible; refusing fabricated execution.`,
      );
    } else if (!spec.evidence_profile.is_complete) {
      blockedReasons.push(
        `Incomplete source evidence (${spec.evidence_profile.access_level}): ${spec.evidence_profile.verification_note}`,
      );
    }
  }

  // Phase 1 unresolved parameter origins gate
  if (spec?.parameter_origins) {
    if (spec.parameter_origins.stop_loss_rule === 'unresolved') {
      blockedReasons.push(
        'Stop-loss rule origin is unresolved (missing from source). Clarify SL placement before execution.',
      );
    }
    if (spec.parameter_origins.take_profit_rule === 'unresolved') {
      blockedReasons.push(
        'Take-profit rule origin is unresolved (missing from source). Clarify TP placement before execution.',
      );
    }
    if (spec.parameter_origins.risk_reward_ratio === 'unresolved') {
      blockedReasons.push(
        'Risk:Reward ratio origin is unresolved (missing from source). Clarify exact R:R before execution.',
      );
    }
  }

  if (!exec) {
    blockedReasons.push(
      `Strategy "${strategy.name}" has no compiled executable_logic specification. Silent generic engine fallbacks (${strategy.engineType}) are disabled in Phase 2B.`,
    );
  }

  if (exec?.fidelity_status === 'PARTIAL_RULES_NEED_CLARIFICATION') {
    blockedReasons.push(
      `Strategy fidelity is PARTIAL_RULES_NEED_CLARIFICATION${exec.missing_details?.length ? `: ${exec.missing_details[0]}` : '.'}`,
    );
  }

  const direction = exec?.direction ?? 'both';
  const executionMode = exec?.execution_mode === 'ordered_sequence' ? 'ordered_sequence' : 'all_conditions';
  const sessionFilter = Array.isArray(exec?.session_filter)
    ? Array.from(new Set(exec!.session_filter.filter((s): s is TradingSessionId => s === 'asian' || s === 'london' || s === 'new_york')))
    : [];
  const htfTimeframe = exec?.htf_timeframe;

  const rawLong = exec?.long_conditions ?? [];
  const rawShort = exec?.short_conditions ?? [];
  const longConditions =
    direction === 'short_only' ? [] : rawLong.map((c, i) => normalizeCondition(c, 'long', i));
  const shortConditions =
    direction === 'long_only' ? [] : rawShort.map((c, i) => normalizeCondition(c, 'short', i));

  // Contradictory direction / empty trigger rules
  if (direction === 'long_only' && rawLong.length === 0) {
    blockedReasons.push('Contradictory rule: direction is "long_only" but long_conditions is empty.');
  }
  if (direction === 'short_only' && rawShort.length === 0) {
    blockedReasons.push('Contradictory rule: direction is "short_only" but short_conditions is empty.');
  }
  if (exec && longConditions.length === 0 && shortConditions.length === 0) {
    blockedReasons.push(
      exec.missing_details?.[0] ||
        'Strategy defines zero executable long or short entry conditions.',
    );
  }

  // Validate condition parameters & exact parity support
  for (const c of [...longConditions, ...shortConditions]) {
    if (c.supportLevel === 'UNSUPPORTED_BLOCKED' && c.unsupportedReason) {
      unsupportedFeatures.push(`${c.id} (${c.type})`);
      blockedReasons.push(`${c.id} (${c.type}): ${c.unsupportedReason}`);
    } else {
      supportedFeatures.push(`${c.id}:${c.type}`);
    }
    const rawMatch = (c.side === 'long' ? rawLong : rawShort)[c.order - 1];
    if (
      rawMatch &&
      (c.type === 'ema_cross_up' ||
        c.type === 'ema_cross_down' ||
        c.type === 'sma_cross_up' ||
        c.type === 'sma_cross_down' ||
        c.type === 'macd_cross_up' ||
        c.type === 'macd_cross_down') &&
      rawMatch.fast !== undefined &&
      rawMatch.slow !== undefined &&
      rawMatch.fast >= rawMatch.slow
    ) {
      blockedReasons.push(
        `Contradictory parameter in ${c.id} (${c.type}): fast (${rawMatch.fast}) must be strictly less than slow (${rawMatch.slow}).`,
      );
    }
  }

  // Check strategy-level contradictory params
  if (
    strategy.params &&
    Number.isFinite(strategy.params.rsiOversold) &&
    Number.isFinite(strategy.params.rsiOverbought) &&
    strategy.params.rsiOversold >= strategy.params.rsiOverbought
  ) {
    blockedReasons.push(
      `Contradictory parameter: rsiOversold (${strategy.params.rsiOversold}) must be strictly less than rsiOverbought (${strategy.params.rsiOverbought}).`,
    );
  }
  if (
    strategy.params &&
    Number.isFinite(strategy.params.fastPeriod) &&
    Number.isFinite(strategy.params.slowPeriod) &&
    strategy.params.fastPeriod >= strategy.params.slowPeriod &&
    (exec?.indicators?.some((i) => i.type === 'ema' || i.type === 'sma') ?? false)
  ) {
    blockedReasons.push(
      `Contradictory parameter: fastPeriod (${strategy.params.fastPeriod}) must be strictly less than slowPeriod (${strategy.params.slowPeriod}).`,
    );
  }

  // Stop-loss normalization & support validation
  const slRaw = exec?.stop_loss_rule;
  const slMode = slRaw?.mode ?? 'atr_multiple';
  const slBaseSupported = EXACT_PARITY_SL_MODES.has(slMode);
  const slCitation = String(slRaw?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
  const slValueRaw = slRaw ? Number(slRaw.value) : NaN;
  const slValue = Number.isFinite(slValueRaw) && slValueRaw > 0
    ? roundNum(slValueRaw, 4)
    : slMode === 'atr_multiple'
      ? 1.5
      : slMode === 'fixed_pct'
        ? 1.0
        : slMode === 'swing_low_high'
          ? 0.15
          : 0.25;
  if (slRaw && slMode !== 'zone_edge' && (!Number.isFinite(slValueRaw) || slValueRaw <= 0)) {
    blockedReasons.push(`Invalid stop_loss_rule.value (${String(slRaw.value)}): must be a positive finite number.`);
  }
  let slUnsupportedReason: string | undefined;
  const slZoneSource = slRaw?.zone_source;
  const slZoneBuf =
    typeof slRaw?.zone_buffer_atr === 'number' && Number.isFinite(slRaw.zone_buffer_atr) && slRaw.zone_buffer_atr >= 0
      ? roundNum(slRaw.zone_buffer_atr, 4)
      : undefined;
  if (!slBaseSupported) {
    slUnsupportedReason = `Stop-loss mode "${slMode}" is not in the exact-parity instruction set.`;
  } else if (slMode === 'zone_edge') {
    const missing: string[] = [];
    if (!hasExplicitSourceCitation(slCitation)) missing.push('explicit source_citation');
    if (!slZoneSource) missing.push('zone_source ("pivot_base" | "order_block" | "fvg")');
    if (slZoneBuf === undefined) missing.push('zone_buffer_atr (>= 0)');
    if (missing.length > 0) {
      slUnsupportedReason = `Stop-loss mode "zone_edge" requires explicit trader-defined parameters: ${missing.join(', ')}.`;
    }
  }
  const slSupported = !slUnsupportedReason;
  const stopLoss: CanonicalStopLossSpec = {
    mode: slMode,
    value: slValue,
    lookback: Math.max(5, Math.min(40, Math.round(slRaw?.lookback ?? 10))),
    zone_source: slZoneSource,
    zone_buffer_atr: slZoneBuf,
    description: String(slRaw?.description || `Stop loss (${slMode})`).slice(0, 200),
    source_citation: slCitation,
    supportLevel: slSupported ? 'EXACT_PARITY' : 'UNSUPPORTED_BLOCKED',
    unsupportedReason: slUnsupportedReason,
  };
  if (!slSupported && stopLoss.unsupportedReason) {
    unsupportedFeatures.push(`stop_loss:${slMode}`);
    blockedReasons.push(stopLoss.unsupportedReason);
  } else if (exec) {
    supportedFeatures.push(`stop_loss:${slMode}`);
  }

  // Take-profit normalization & support validation
  const tpRaw = exec?.take_profit_rule;
  const tpMode = tpRaw?.mode ?? 'fixed_rr';
  const tpBaseSupported = EXACT_PARITY_TP_MODES.has(tpMode);
  const tpCitation = String(tpRaw?.source_citation || 'UNSPECIFIED_EXPLICIT_RULE').slice(0, 120);
  const tpValueRaw = tpRaw ? Number(tpRaw.value) : NaN;
  const tpValue = Number.isFinite(tpValueRaw) && tpValueRaw > 0
    ? roundNum(tpValueRaw, 4)
    : tpMode === 'fixed_rr'
      ? 2.0
      : tpMode === 'atr_multiple'
        ? 3.0
        : tpMode === 'fixed_pct'
          ? 2.0
          : 1.5;
  if (tpRaw && (!Number.isFinite(tpValueRaw) || tpValueRaw <= 0)) {
    blockedReasons.push(`Invalid take_profit_rule.value (${String(tpRaw.value)}): must be a positive finite number.`);
  }
  let tpUnsupportedReason: string | undefined;
  const tpZoneSource = tpRaw?.zone_source;
  const tpSessWindow = tpRaw?.session_window;
  const tpSessTz = tpRaw?.session_tz;
  if (!tpBaseSupported) {
    tpUnsupportedReason = `Take-profit mode "${tpMode}" is not in the exact-parity instruction set.`;
  } else if (tpMode === 'opposing_zone') {
    const missing: string[] = [];
    if (!hasExplicitSourceCitation(tpCitation)) missing.push('explicit source_citation');
    if (!tpZoneSource) missing.push('zone_source ("pivot_base" | "order_block" | "fvg")');
    if (!Number.isFinite(tpValueRaw) || tpValueRaw <= 0) missing.push('value (> 0 R:R fallback floor)');
    if (missing.length > 0) {
      tpUnsupportedReason = `Take-profit mode "opposing_zone" requires explicit trader-defined parameters: ${missing.join(', ')}.`;
    }
  } else if (tpMode === 'session_extreme') {
    const missing: string[] = [];
    if (!hasExplicitSourceCitation(tpCitation)) missing.push('explicit source_citation');
    if (!isValidSessionWindow(tpSessWindow)) missing.push('session_window ("HHMM-HHMM")');
    if (!isValidIanaTimezone(tpSessTz)) missing.push('session_tz (valid IANA timezone)');
    if (!Number.isFinite(tpValueRaw) || tpValueRaw <= 0) missing.push('value (> 0 R:R fallback floor)');
    if (missing.length > 0) {
      tpUnsupportedReason = `Take-profit mode "session_extreme" requires explicit trader-defined parameters: ${missing.join(', ')}.`;
    }
  }
  const tpSupported = !tpUnsupportedReason;
  const takeProfit: CanonicalTakeProfitSpec = {
    mode: tpMode,
    value: tpValue,
    zone_source: tpZoneSource,
    session_window: tpSessWindow,
    session_tz: tpSessTz,
    description: String(tpRaw?.description || `Take profit (${tpMode})`).slice(0, 200),
    source_citation: tpCitation,
    supportLevel: tpSupported ? 'EXACT_PARITY' : 'UNSUPPORTED_BLOCKED',
    unsupportedReason: tpUnsupportedReason,
  };
  if (!tpSupported && takeProfit.unsupportedReason) {
    unsupportedFeatures.push(`take_profit:${tpMode}`);
    blockedReasons.push(takeProfit.unsupportedReason);
  } else if (exec) {
    supportedFeatures.push(`take_profit:${tpMode}`);
  }

  if (htfTimeframe && !PINE_TF_CODE_MAP[htfTimeframe]) {
    unsupportedFeatures.push(`htf_timeframe:${htfTimeframe}`);
    blockedReasons.push(`Unsupported higher timeframe "${htfTimeframe}".`);
  } else if (htfTimeframe) {
    supportedFeatures.push(`htf_filter:${htfTimeframe}`);
  }

  // Flag contradictory indicators in pure PA
  const indicators: ExecutableIndicatorSpec[] = (exec?.indicators ?? []).map((ind) => ({
    ...ind,
    period: Math.max(1, Math.min(250, Math.round(ind.period || 14))),
  }));

  if (sessionFilter.length > 0) {
    supportedFeatures.push(`session_filter:${sessionFilter.join('+')}`);
  }
  if (executionMode === 'ordered_sequence') {
    supportedFeatures.push(`ordered_sequence(maxBars=${DEFAULT_SEQ_MAX_BARS})`);
  }

  // Check if user requested partial draft only (never bypasses blocking for real execution)
  if (options?.allowPartialDraft) {
    warnings.push('Draft inspection mode active: execution remains blocked until all violations are resolved.');
  }

  const baseIr: Omit<CanonicalExecutableIR, 'specFingerprint' | 'compiledAt'> = {
    irVersion: CANONICAL_IR_VERSION,
    strategyId: strategy.id || 'unsaved-strategy',
    strategyName: strategy.name || 'Untitled Strategy',
    strategyVersion: Math.max(1, Math.round(strategy.strategyVersion ?? 1)),
    methodology: strategy.methodology || 'Custom Methodology',
    traderId: strategy.traderId,
    sourceId: strategy.sourceId,
    timeframe: strategy.timeframe || '1h',
    direction,
    executionMode,
    seqMaxBars: DEFAULT_SEQ_MAX_BARS,
    confirmOnClose: DEFAULT_CONFIRM_ON_CLOSE,
    sessionFilter,
    htfTimeframe,
    indicators,
    longConditions,
    shortConditions,
    stopLoss,
    takeProfit,
    riskPerTradePct: assumptions.riskPerTradePct,
    assumptions,
    blocked: blockedReasons.length > 0,
    blockedReasons: Array.from(new Set(blockedReasons)),
    warnings: Array.from(new Set(warnings)),
    supportedFeatures: Array.from(new Set(supportedFeatures)),
    unsupportedFeatures: Array.from(new Set(unsupportedFeatures)),
  };

  return {
    ...baseIr,
    specFingerprint: computeSpecFingerprint(baseIr),
    compiledAt: new Date().toISOString(),
  };
}

// ============================================================================
// Pine-exact mathematical indicator series (strictly causal, zero lookahead)
// ============================================================================

export function pineSma(values: Array<number | null>, period: number): Array<number | null> {
  const len = Math.max(1, Math.round(period));
  const out = new Array<number | null>(values.length).fill(null);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      out[i] = null;
      sum = 0;
      count = 0;
      continue;
    }
    sum += v;
    count += 1;
    if (count > len) {
      const old = values[i - len];
      if (old !== null && Number.isFinite(old)) sum -= old;
      count = len;
    }
    out[i] = count === len ? sum / len : null;
  }
  return out;
}

export function pineRma(values: Array<number | null>, period: number): Array<number | null> {
  const len = Math.max(1, Math.round(period));
  const alpha = 1 / len;
  const out = new Array<number | null>(values.length).fill(null);
  let sum = 0;
  let count = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      out[i] = prev;
      continue;
    }
    if (prev === null) {
      sum += v;
      count += 1;
      if (count === len) {
        prev = sum / len;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export function pineEma(values: Array<number | null>, period: number): Array<number | null> {
  const len = Math.max(1, Math.round(period));
  const alpha = 2 / (len + 1);
  const out = new Array<number | null>(values.length).fill(null);
  let sum = 0;
  let count = 0;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) {
      out[i] = prev;
      continue;
    }
    if (prev === null) {
      sum += v;
      count += 1;
      if (count === len) {
        prev = sum / len;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export function pineAtr(bars: OHLCVBar[], period = 14): Array<number | null> {
  const tr: Array<number | null> = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prevC = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
  });
  return pineRma(tr, period);
}

export function pineRsi(closes: number[], period = 14): Array<number | null> {
  const gains: Array<number | null> = new Array(closes.length).fill(null);
  const losses: Array<number | null> = new Array(closes.length).fill(null);
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const avgGain = pineRma(gains, period);
  const avgLoss = pineRma(losses, period);
  return closes.map((_, i) => {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g === null || l === null) return null;
    if (l === 0) return 100;
    if (g === 0) return 0;
    const rs = g / l;
    return 100 - 100 / (1 + rs);
  });
}

export function pineMacd(
  closes: number[],
  fast = 12,
  slow = 26,
  signalLen = 9,
): { line: Array<number | null>; signal: Array<number | null>; hist: Array<number | null> } {
  const ef = pineEma(closes, fast);
  const es = pineEma(closes, slow);
  const line = closes.map((_, i) =>
    ef[i] !== null && es[i] !== null ? ef[i]! - es[i]! : null,
  );
  const signal = pineEma(line, signalLen);
  const hist = line.map((v, i) =>
    v !== null && signal[i] !== null ? v - signal[i]! : null,
  );
  return { line, signal, hist };
}

export function pineBb(
  closes: number[],
  period = 20,
  mult = 2.0,
): { mid: Array<number | null>; upper: Array<number | null>; lower: Array<number | null> } {
  const len = Math.max(1, Math.round(period));
  const mid = pineSma(closes, len);
  const upper = new Array<number | null>(closes.length).fill(null);
  const lower = new Array<number | null>(closes.length).fill(null);
  for (let i = len - 1; i < closes.length; i++) {
    const m = mid[i];
    if (m === null) continue;
    let sumSq = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const d = closes[j] - m;
      sumSq += d * d;
    }
    const sd = Math.sqrt(sumSq / len); // Population stddev matches TradingView ta.stdev
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { mid, upper, lower };
}

export function pineVwap(bars: OHLCVBar[]): Array<number | null> {
  const out = new Array<number | null>(bars.length).fill(null);
  let curDay = -1;
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const day = Math.floor(b.time / 86400);
    if (day !== curDay) {
      curDay = day;
      pv = 0;
      vol = 0;
    }
    const hlc3 = (b.high + b.low + b.close) / 3;
    const v = b.volume > 0 ? b.volume : 1;
    pv += hlc3 * v;
    vol += v;
    out[i] = vol > 0 ? pv / vol : b.close;
  }
  return out;
}

export function pineStoch(
  bars: OHLCVBar[],
  kLen = 14,
  dLen = 3,
): { k: Array<number | null>; d: Array<number | null> } {
  const len = Math.max(2, Math.round(kLen));
  const rawK = new Array<number | null>(bars.length).fill(null);
  for (let i = len - 1; i < bars.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - len + 1; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    const denom = hi - lo;
    rawK[i] = denom === 0 ? 50 : ((bars[i].close - lo) / denom) * 100;
  }
  const k = pineSma(rawK, 3);
  const d = pineSma(k, dLen);
  return { k, d };
}

export function pineSupertrend(
  bars: OHLCVBar[],
  period = 10,
  mult = 3.0,
): { line: Array<number | null>; dir: Array<number | null> } {
  // Matches Pine ta.supertrend(factor, atrPeriod): dir < 0 => bullish, dir > 0 => bearish
  const atr = pineAtr(bars, period);
  const line = new Array<number | null>(bars.length).fill(null);
  const dir = new Array<number | null>(bars.length).fill(null);
  let prevUpper = NaN;
  let prevLower = NaN;
  let prevDir = 1;
  let prevLine = NaN;

  for (let i = 0; i < bars.length; i++) {
    const a = atr[i];
    if (a === null) continue;
    const hl2 = (bars[i].high + bars[i].low) / 2;
    let upper = hl2 + mult * a;
    let lower = hl2 - mult * a;
    const prevClose = i > 0 ? bars[i - 1].close : bars[i].close;

    lower = Number.isFinite(prevLower) ? (lower > prevLower || prevClose < prevLower ? lower : prevLower) : lower;
    upper = Number.isFinite(prevUpper) ? (upper < prevUpper || prevClose > prevUpper ? upper : prevUpper) : upper;

    let d: number;
    if (!Number.isFinite(prevLine)) {
      d = 1;
    } else if (prevLine === prevUpper) {
      d = bars[i].close > upper ? -1 : 1;
    } else {
      d = bars[i].close < lower ? 1 : -1;
    }
    const ln = d === -1 ? lower : upper;
    line[i] = ln;
    dir[i] = d;
    prevUpper = upper;
    prevLower = lower;
    prevDir = d;
    prevLine = ln;
  }
  void prevDir;
  return { line, dir };
}

function highestAt(arr: number[], endIdx: number, len: number): number | null {
  if (endIdx < len - 1 || endIdx < 0) return null;
  let hi = -Infinity;
  for (let i = endIdx - len + 1; i <= endIdx; i++) {
    if (arr[i] > hi) hi = arr[i];
  }
  return hi;
}

function lowestAt(arr: number[], endIdx: number, len: number): number | null {
  if (endIdx < len - 1 || endIdx < 0) return null;
  let lo = Infinity;
  for (let i = endIdx - len + 1; i <= endIdx; i++) {
    if (arr[i] < lo) lo = arr[i];
  }
  return lo;
}

const dtfSessionCache = new Map<string, Intl.DateTimeFormat>();
const dtfDateKeyCache = new Map<string, Intl.DateTimeFormat>();
const tzHourMemo = new Map<string, { weekend: boolean; hour: number }>();
const dateKeyMemo = new Map<string, string>();

function getTzHourAndWeekend(tsSec: number, timezone: string): { weekend: boolean; hour: number } | null {
  const minuteBucket = Math.floor(tsSec / 60);
  const memoKey = `${timezone}:${minuteBucket}`;
  const cached = tzHourMemo.get(memoKey);
  if (cached !== undefined) return cached;

  try {
    let fmt = dtfSessionCache.get(timezone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour12: false,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      dtfSessionCache.set(timezone, fmt);
    }
    const parts = fmt.formatToParts(new Date(tsSec * 1000));
    const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
    const weekend = wd === 'Sat' || wd === 'Sun';
    const hrRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const hour = hrRaw === 24 ? 0 : hrRaw;
    const val = { weekend, hour };
    if (tzHourMemo.size > 30000) tzHourMemo.clear();
    tzHourMemo.set(memoKey, val);
    return val;
  } catch {
    return null;
  }
}

function isInTzWindow(tsSec: number, timezone: string, startHour: number, endHour: number): boolean {
  const info = getTzHourAndWeekend(tsSec, timezone);
  if (!info || info.weekend) return false;
  return info.hour >= startHour && info.hour < endHour;
}

export function isBarInSessionFilter(tsSec: number, sessionFilter: TradingSessionId[]): boolean {
  if (!sessionFilter || sessionFilter.length === 0) return true;
  if (sessionFilter.includes('asian') && isInTzWindow(tsSec, 'Asia/Tokyo', 9, 18)) return true;
  if (sessionFilter.includes('london') && isInTzWindow(tsSec, 'Europe/London', 8, 17)) return true;
  if (sessionFilter.includes('new_york') && isInTzWindow(tsSec, 'America/New_York', 8, 17)) return true;
  return false;
}

export function getPrimarySessionLocal(tsSec: number): TradingSessionId | 'off_hours' {
  if (isInTzWindow(tsSec, 'America/New_York', 8, 17)) return 'new_york';
  if (isInTzWindow(tsSec, 'Europe/London', 8, 17)) return 'london';
  if (isInTzWindow(tsSec, 'Asia/Tokyo', 9, 18)) return 'asian';
  return 'off_hours';
}

export function getActiveSessionsLocal(tsSec: number): TradingSessionId[] {
  const out: TradingSessionId[] = [];
  if (isInTzWindow(tsSec, 'Asia/Tokyo', 9, 18)) out.push('asian');
  if (isInTzWindow(tsSec, 'Europe/London', 8, 17)) out.push('london');
  if (isInTzWindow(tsSec, 'America/New_York', 8, 17)) out.push('new_york');
  return out;
}

export function getLocalDateKey(tsSec: number, timezone: string): string {
  const minuteBucket = Math.floor(tsSec / 60);
  const memoKey = `${timezone}:${minuteBucket}`;
  const cached = dateKeyMemo.get(memoKey);
  if (cached !== undefined) return cached;

  try {
    let fmt = dtfDateKeyCache.get(timezone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      dtfDateKeyCache.set(timezone, fmt);
    }
    const key = fmt.format(new Date(tsSec * 1000));
    if (dateKeyMemo.size > 30000) dateKeyMemo.clear();
    dateKeyMemo.set(memoKey, key);
    return key;
  } catch {
    return new Date(tsSec * 1000).toISOString().slice(0, 10);
  }
}

/**
 * Strictly causal non-repainting previous completed HTF candle (matches Pine `request.security(..., htf, close[1], lookahead=barmerge.lookahead_off)`).
 */
export function computeCausalHtfPrevCandle(
  bars: OHLCVBar[],
  htf: '1h' | '4h' | '1d' | '1w',
): { prevOpen: Array<number | null>; prevClose: Array<number | null>; prevHigh: Array<number | null>; prevLow: Array<number | null> } {
  const bucketSec = htf === '1h' ? 3600 : htf === '4h' ? 14400 : htf === '1d' ? 86400 : 604800;
  const n = bars.length;
  const prevOpen = new Array<number | null>(n).fill(null);
  const prevClose = new Array<number | null>(n).fill(null);
  const prevHigh = new Array<number | null>(n).fill(null);
  const prevLow = new Array<number | null>(n).fill(null);

  let curBucket = -1;
  let curO = 0;
  let curH = 0;
  let curL = 0;
  let curC = 0;
  let lastDone: { o: number; h: number; l: number; c: number } | null = null;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const bucket = Math.floor(b.time / bucketSec) * bucketSec;
    if (bucket !== curBucket) {
      if (curBucket !== -1) {
        lastDone = { o: curO, h: curH, l: curL, c: curC };
      }
      curBucket = bucket;
      curO = b.open;
      curH = b.high;
      curL = b.low;
      curC = b.close;
    } else {
      if (b.high > curH) curH = b.high;
      if (b.low < curL) curL = b.low;
      curC = b.close;
    }
    if (lastDone) {
      prevOpen[i] = lastDone.o;
      prevHigh[i] = lastDone.h;
      prevLow[i] = lastDone.l;
      prevClose[i] = lastDone.c;
    }
  }
  return { prevOpen, prevClose, prevHigh, prevLow };
}

export function isTimeInSessionWindow(tsSec: number, windowStr: string, timezone: string): boolean {
  if (!isValidSessionWindow(windowStr) || !isValidIanaTimezone(timezone)) return false;
  const startMin = Number(windowStr.slice(0, 2)) * 60 + Number(windowStr.slice(2, 4));
  const endMin = Number(windowStr.slice(5, 7)) * 60 + Number(windowStr.slice(7, 9));
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(tsSec * 1000));
    const hrRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const hr = hrRaw === 24 ? 0 : hrRaw;
    const mn = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const curMin = hr * 60 + mn;
    return startMin < endMin ? curMin >= startMin && curMin < endMin : curMin >= startMin || curMin < endMin;
  } catch {
    return false;
  }
}

/**
 * Strictly causal TradingView-exact `ta.pivotlow(src, left, right)` returning value at confirmation bar `i`.
 */
export function pinePivotLow(lows: number[], left: number, right: number): Array<number | null> {
  const out = new Array<number | null>(lows.length).fill(null);
  const L = Math.max(1, Math.round(left));
  const R = Math.max(1, Math.round(right));
  for (let i = L + R; i < lows.length; i++) {
    const pivotIdx = i - R;
    const val = lows[pivotIdx];
    let ok = true;
    for (let j = pivotIdx - L; j <= i; j++) {
      if (j === pivotIdx) continue;
      if (lows[j] <= val) {
        ok = false;
        break;
      }
    }
    if (ok) out[i] = val;
  }
  return out;
}

/**
 * Strictly causal TradingView-exact `ta.pivothigh(src, left, right)` returning value at confirmation bar `i`.
 */
export function pinePivotHigh(highs: number[], left: number, right: number): Array<number | null> {
  const out = new Array<number | null>(highs.length).fill(null);
  const L = Math.max(1, Math.round(left));
  const R = Math.max(1, Math.round(right));
  for (let i = L + R; i < highs.length; i++) {
    const pivotIdx = i - R;
    const val = highs[pivotIdx];
    let ok = true;
    for (let j = pivotIdx - L; j <= i; j++) {
      if (j === pivotIdx) continue;
      if (highs[j] >= val) {
        ok = false;
        break;
      }
    }
    if (ok) out[i] = val;
  }
  return out;
}

export interface CausalSessionRangeSeries {
  inSession: boolean[];
  prevSessHigh: Array<number | null>;
  prevSessLow: Array<number | null>;
}

export function computeCausalSessionRange(
  bars: OHLCVBar[],
  windowStr: string,
  timezone: string,
): CausalSessionRangeSeries {
  const n = bars.length;
  const inSession = new Array<boolean>(n).fill(false);
  const prevSessHigh = new Array<number | null>(n).fill(null);
  const prevSessLow = new Array<number | null>(n).fill(null);
  let curHi: number | null = null;
  let curLo: number | null = null;
  let lastHi: number | null = null;
  let lastLo: number | null = null;
  let wasIn = false;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const nowIn = isTimeInSessionWindow(b.time, windowStr, timezone);
    inSession[i] = nowIn;
    if (nowIn && !wasIn) {
      curHi = b.high;
      curLo = b.low;
    } else if (nowIn && wasIn) {
      curHi = curHi !== null ? Math.max(curHi, b.high) : b.high;
      curLo = curLo !== null ? Math.min(curLo, b.low) : b.low;
    } else if (!nowIn && wasIn) {
      lastHi = curHi;
      lastLo = curLo;
    }
    prevSessHigh[i] = lastHi;
    prevSessLow[i] = lastLo;
    wasIn = nowIn;
  }
  return { inSession, prevSessHigh, prevSessLow };
}

export interface CausalHtfResampledSeries {
  bars: OHLCVBar[];
  baseIdxToCompletedHtfIdx: number[];
  series: CanonicalPrecomputedSeries;
}

export function computeCausalResampledHtfSeries(
  bars: OHLCVBar[],
  tf: '1h' | '4h' | '1d' | '1w',
  condsForTf: CanonicalConditionSpec[],
): CausalHtfResampledSeries {
  const bucketSec = tf === '1h' ? 3600 : tf === '4h' ? 14400 : tf === '1d' ? 86400 : 604800;
  const htfBars: OHLCVBar[] = [];
  const baseIdxToCompletedHtfIdx = new Array<number>(bars.length).fill(-1);

  let curBucket = -1;
  let curBar: OHLCVBar | null = null;
  let completedIdx = -1;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const bucket = Math.floor(b.time / bucketSec) * bucketSec;
    if (bucket !== curBucket) {
      if (curBar !== null) {
        htfBars.push(curBar);
        completedIdx = htfBars.length - 1;
      }
      curBucket = bucket;
      curBar = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 };
    } else if (curBar !== null) {
      curBar.high = Math.max(curBar.high, b.high);
      curBar.low = Math.min(curBar.low, b.low);
      curBar.close = b.close;
      curBar.volume = (curBar.volume || 0) + (b.volume || 0);
    }
    baseIdxToCompletedHtfIdx[i] = completedIdx;
  }

  const normalizedConds = condsForTf.map((c) => ({ ...c, tf: 'current' as const }));
  const series = precomputeCanonicalSeries(htfBars, normalizedConds, undefined);
  return { bars: htfBars, baseIdxToCompletedHtfIdx, series };
}

export interface SdZoneSeries {
  demandTop: Array<number | null>;
  demandBot: Array<number | null>;
  supplyTop: Array<number | null>;
  supplyBot: Array<number | null>;
}

export interface TrendlineSeries {
  bullProj: Array<number | null>;
  bearProj: Array<number | null>;
}

export interface CanonicalPrecomputedSeries {
  opens: number[];
  highs: number[];
  lows: number[];
  closes: number[];
  volumes: number[];
  atr14: Array<number | null>;
  ema: Map<number, Array<number | null>>;
  sma: Map<number, Array<number | null>>;
  rsi: Map<number, Array<number | null>>;
  macd: Map<string, { line: Array<number | null>; signal: Array<number | null>; hist: Array<number | null> }>;
  bb: Map<string, { mid: Array<number | null>; upper: Array<number | null>; lower: Array<number | null> }>;
  stoch: Map<string, { k: Array<number | null>; d: Array<number | null> }>;
  supertrend: Map<string, { line: Array<number | null>; dir: Array<number | null> }>;
  volSmaPrev: Map<number, Array<number | null>>;
  vwap: Array<number | null>;
  bullFvgTop: Array<number | null>;
  bullFvgBot: Array<number | null>;
  bearFvgTop: Array<number | null>;
  bearFvgBot: Array<number | null>;
  bullObTop: Array<number | null>;
  bullObBot: Array<number | null>;
  bearObTop: Array<number | null>;
  bearObBot: Array<number | null>;
  sdZones: Map<string, SdZoneSeries>;
  trendlines: Map<number, TrendlineSeries>;
  sessionRanges: Map<string, CausalSessionRangeSeries>;
  condHtf: Map<string, CausalHtfResampledSeries>;
  htf?: { prevOpen: Array<number | null>; prevClose: Array<number | null>; prevHigh: Array<number | null>; prevLow: Array<number | null> };
}

export function sdZoneKey(pivotLen: number, impulseMult: number): string {
  return `${pivotLen}_${impulseMult}`;
}

export function sessionRangeKey(windowStr: string, tz: string): string {
  return `${windowStr}@${tz}`;
}

export function precomputeCanonicalSeries(
  bars: OHLCVBar[],
  allConds: CanonicalConditionSpec[],
  htfTimeframe?: '1h' | '4h' | '1d' | '1w',
  extra?: { stopLoss?: CanonicalStopLossSpec; takeProfit?: CanonicalTakeProfitSpec },
): CanonicalPrecomputedSeries {
  const opens = bars.map((b) => b.open);
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const closes = bars.map((b) => b.close);
  const volumes = bars.map((b) => b.volume || 0);
  const atr14 = pineAtr(bars, 14);

  const ema = new Map<number, Array<number | null>>();
  const sma = new Map<number, Array<number | null>>();
  const rsi = new Map<number, Array<number | null>>();
  const macd = new Map<string, { line: Array<number | null>; signal: Array<number | null>; hist: Array<number | null> }>();
  const bb = new Map<string, { mid: Array<number | null>; upper: Array<number | null>; lower: Array<number | null> }>();
  const stoch = new Map<string, { k: Array<number | null>; d: Array<number | null> }>();
  const supertrend = new Map<string, { line: Array<number | null>; dir: Array<number | null> }>();
  const volSmaPrev = new Map<number, Array<number | null>>();

  const ensureEma = (p: number) => {
    if (!ema.has(p)) ema.set(p, pineEma(closes, p));
  };
  const ensureSma = (p: number) => {
    if (!sma.has(p)) sma.set(p, pineSma(closes, p));
  };
  const ensureRsi = (p: number) => {
    if (!rsi.has(p)) rsi.set(p, pineRsi(closes, p));
  };
  const ensureMacd = (f: number, s: number, sig: number) => {
    const k = `${f}_${s}_${sig}`;
    if (!macd.has(k)) macd.set(k, pineMacd(closes, f, s, sig));
  };
  const ensureBb = (p: number, mult: number) => {
    const k = `${p}_${mult}`;
    if (!bb.has(k)) bb.set(k, pineBb(closes, p, mult));
  };
  const ensureStoch = (p: number, sig: number) => {
    const k = `${p}_${sig}`;
    if (!stoch.has(k)) stoch.set(k, pineStoch(bars, p, sig));
  };
  const ensureSt = (p: number, mult: number) => {
    const k = `${p}_${mult}`;
    if (!supertrend.has(k)) supertrend.set(k, pineSupertrend(bars, p, mult));
  };
  const ensureVolSmaPrev = (p: number) => {
    if (!volSmaPrev.has(p)) {
      const shifted: Array<number | null> = volumes.map((_, idx) => (idx === 0 ? null : volumes[idx - 1]));
      volSmaPrev.set(p, pineSma(shifted, p));
    }
  };

  const condsByHtf = new Map<'1h' | '4h' | '1d' | '1w', CanonicalConditionSpec[]>();
  const sdZoneSpecs = new Map<string, { pivotLen: number; impulseMult: number }>();
  const tlPivotLens = new Set<number>();
  const sessRangeSpecs = new Map<string, { windowStr: string; tz: string }>();

  for (const c of allConds) {
    if (c.tf && c.tf !== 'current') {
      const list = condsByHtf.get(c.tf) ?? [];
      list.push(c);
      condsByHtf.set(c.tf, list);
      continue;
    }
    if (c.type === 'ema_cross_up' || c.type === 'ema_cross_down') {
      ensureEma(c.fast);
      ensureEma(c.slow);
    } else if (c.type === 'price_above_ema' || c.type === 'price_below_ema') {
      ensureEma(c.period);
    } else if (c.type === 'sma_cross_up' || c.type === 'sma_cross_down') {
      ensureSma(c.fast);
      ensureSma(c.slow);
    } else if (c.type === 'price_above_sma' || c.type === 'price_below_sma') {
      ensureSma(c.period);
    } else if (
      c.type === 'rsi_cross_above' ||
      c.type === 'rsi_cross_below' ||
      c.type === 'rsi_above' ||
      c.type === 'rsi_below'
    ) {
      ensureRsi(c.period);
    } else if (c.type === 'macd_cross_up' || c.type === 'macd_cross_down') {
      ensureMacd(c.fast, c.slow, c.signal);
    } else if (
      c.type === 'bb_break_up' ||
      c.type === 'bb_break_down' ||
      c.type === 'bb_touch_low' ||
      c.type === 'bb_touch_high'
    ) {
      ensureBb(c.period, c.std);
    } else if (
      c.type === 'stoch_cross_up' ||
      c.type === 'stoch_cross_down' ||
      c.type === 'stoch_oversold' ||
      c.type === 'stoch_overbought'
    ) {
      ensureStoch(c.period, Math.max(2, c.signal === 9 ? 3 : c.signal));
    } else if (c.type === 'supertrend_bull' || c.type === 'supertrend_bear') {
      ensureSt(Math.max(5, c.period), Math.max(1, c.std));
    } else if (c.type === 'volume_spike') {
      ensureVolSmaPrev(c.period);
    } else if (
      (c.type === 'demand_zone_touch' || c.type === 'supply_zone_touch') &&
      c.zone_source === 'pivot_base' &&
      c.pivot_len &&
      c.impulse_atr_mult
    ) {
      sdZoneSpecs.set(sdZoneKey(c.pivot_len, c.impulse_atr_mult), {
        pivotLen: c.pivot_len,
        impulseMult: c.impulse_atr_mult,
      });
    } else if (
      (c.type === 'trendline_bounce_bull' ||
        c.type === 'trendline_bounce_bear' ||
        c.type === 'trendline_break_up' ||
        c.type === 'trendline_break_down') &&
      c.pivot_len
    ) {
      tlPivotLens.add(c.pivot_len);
    } else if (
      (c.type === 'session_range_break_up' ||
        c.type === 'session_range_break_down' ||
        c.type === 'session_high_sweep' ||
        c.type === 'session_low_sweep') &&
      c.session_window &&
      c.session_tz
    ) {
      sessRangeSpecs.set(sessionRangeKey(c.session_window, c.session_tz), {
        windowStr: c.session_window,
        tz: c.session_tz,
      });
    }
  }

  if (extra?.takeProfit?.mode === 'session_extreme' && extra.takeProfit.session_window && extra.takeProfit.session_tz) {
    sessRangeSpecs.set(sessionRangeKey(extra.takeProfit.session_window, extra.takeProfit.session_tz), {
      windowStr: extra.takeProfit.session_window,
      tz: extra.takeProfit.session_tz,
    });
  }

  const vwap = pineVwap(bars);

  // Single causal tracked FVG & OB states (mirrors Pine `var float` line-for-line)
  const n = bars.length;
  const bullFvgTop = new Array<number | null>(n).fill(null);
  const bullFvgBot = new Array<number | null>(n).fill(null);
  const bearFvgTop = new Array<number | null>(n).fill(null);
  const bearFvgBot = new Array<number | null>(n).fill(null);
  const bullObTop = new Array<number | null>(n).fill(null);
  const bullObBot = new Array<number | null>(n).fill(null);
  const bearObTop = new Array<number | null>(n).fill(null);
  const bearObBot = new Array<number | null>(n).fill(null);

  let curBullFvgT: number | null = null;
  let curBullFvgB: number | null = null;
  let curBearFvgT: number | null = null;
  let curBearFvgB: number | null = null;
  let curBullObT: number | null = null;
  let curBullObB: number | null = null;
  let curBearObT: number | null = null;
  let curBearObB: number | null = null;

  for (let i = 0; i < n; i++) {
    const a = atr14[i];
    if (i >= 2 && a !== null) {
      if (lows[i] > highs[i - 2] && lows[i] - highs[i - 2] > a * 0.15) {
        curBullFvgT = lows[i];
        curBullFvgB = highs[i - 2];
      }
      if (highs[i] < lows[i - 2] && lows[i - 2] - highs[i] > a * 0.15) {
        curBearFvgT = lows[i - 2];
        curBearFvgB = highs[i];
      }
    }
    if (i >= 1 && a !== null) {
      const obBullImpulse =
        closes[i - 1] < opens[i - 1] &&
        closes[i] > opens[i] &&
        closes[i] - opens[i] > a * 0.65;
      const obBearImpulse =
        closes[i - 1] > opens[i - 1] &&
        closes[i] < opens[i] &&
        opens[i] - closes[i] > a * 0.65;
      if (obBullImpulse) {
        curBullObT = Math.max(opens[i - 1], closes[i - 1]);
        curBullObB = lows[i - 1];
      }
      if (obBearImpulse) {
        curBearObB = Math.min(opens[i - 1], closes[i - 1]);
        curBearObT = highs[i - 1];
      }
    }
    if (curBullFvgB !== null && lows[i] < curBullFvgB) {
      curBullFvgT = null;
      curBullFvgB = null;
    }
    if (curBearFvgT !== null && highs[i] > curBearFvgT) {
      curBearFvgT = null;
      curBearFvgB = null;
    }
    if (curBullObB !== null && closes[i] < curBullObB) {
      curBullObT = null;
      curBullObB = null;
    }
    if (curBearObT !== null && closes[i] > curBearObT) {
      curBearObT = null;
      curBearObB = null;
    }
    bullFvgTop[i] = curBullFvgT;
    bullFvgBot[i] = curBullFvgB;
    bearFvgTop[i] = curBearFvgT;
    bearFvgBot[i] = curBearFvgB;
    bullObTop[i] = curBullObT;
    bullObBot[i] = curBullObB;
    bearObTop[i] = curBearObT;
    bearObBot[i] = curBearObB;
  }

  // Causal pivot-base Supply & Demand zone trackers (matches Pine v6 line-for-line)
  const sdZones = new Map<string, SdZoneSeries>();
  for (const [key, spec] of sdZoneSpecs.entries()) {
    const pLo = pinePivotLow(lows, spec.pivotLen, spec.pivotLen);
    const pHi = pinePivotHigh(highs, spec.pivotLen, spec.pivotLen);
    const demandTop = new Array<number | null>(n).fill(null);
    const demandBot = new Array<number | null>(n).fill(null);
    const supplyTop = new Array<number | null>(n).fill(null);
    const supplyBot = new Array<number | null>(n).fill(null);
    let dT: number | null = null;
    let dB: number | null = null;
    let sT: number | null = null;
    let sB: number | null = null;

    for (let i = 0; i < n; i++) {
      const a = atr14[i];
      if (a !== null && i >= spec.pivotLen) {
        if (pLo[i] !== null && closes[i] - pLo[i]! >= a * spec.impulseMult) {
          dT = Math.max(opens[i - spec.pivotLen], closes[i - spec.pivotLen]);
          dB = lows[i - spec.pivotLen];
        }
        if (pHi[i] !== null && pHi[i]! - closes[i] >= a * spec.impulseMult) {
          sB = Math.min(opens[i - spec.pivotLen], closes[i - spec.pivotLen]);
          sT = highs[i - spec.pivotLen];
        }
      }
      if (dB !== null && closes[i] < dB) {
        dT = null;
        dB = null;
      }
      if (sT !== null && closes[i] > sT) {
        sT = null;
        sB = null;
      }
      demandTop[i] = dT;
      demandBot[i] = dB;
      supplyTop[i] = sT;
      supplyBot[i] = sB;
    }
    sdZones.set(key, { demandTop, demandBot, supplyTop, supplyBot });
  }

  // Causal 2-confirmed-pivot trendlines (matches Pine v6 line-for-line)
  const trendlines = new Map<number, TrendlineSeries>();
  for (const pLen of tlPivotLens) {
    const pLo = pinePivotLow(lows, pLen, pLen);
    const pHi = pinePivotHigh(highs, pLen, pLen);
    const bullProj = new Array<number | null>(n).fill(null);
    const bearProj = new Array<number | null>(n).fill(null);
    let lo1Bar: number | null = null;
    let lo1Price: number | null = null;
    let lo2Bar: number | null = null;
    let lo2Price: number | null = null;
    let hi1Bar: number | null = null;
    let hi1Price: number | null = null;
    let hi2Bar: number | null = null;
    let hi2Price: number | null = null;

    for (let i = 0; i < n; i++) {
      if (pLo[i] !== null) {
        lo2Bar = lo1Bar;
        lo2Price = lo1Price;
        lo1Bar = i - pLen;
        lo1Price = pLo[i]!;
      }
      if (pHi[i] !== null) {
        hi2Bar = hi1Bar;
        hi2Price = hi1Price;
        hi1Bar = i - pLen;
        hi1Price = pHi[i]!;
      }
      if (lo1Bar !== null && lo2Bar !== null && lo1Price !== null && lo2Price !== null && lo1Bar > lo2Bar) {
        const slope = (lo1Price - lo2Price) / (lo1Bar - lo2Bar);
        bullProj[i] = lo1Price + slope * (i - lo1Bar);
      }
      if (hi1Bar !== null && hi2Bar !== null && hi1Price !== null && hi2Price !== null && hi1Bar > hi2Bar) {
        const slope = (hi1Price - hi2Price) / (hi1Bar - hi2Bar);
        bearProj[i] = hi1Price + slope * (i - hi1Bar);
      }
    }
    trendlines.set(pLen, { bullProj, bearProj });
  }

  // Timezone-anchored causal session ranges
  const sessionRanges = new Map<string, CausalSessionRangeSeries>();
  for (const [key, spec] of sessRangeSpecs.entries()) {
    sessionRanges.set(key, computeCausalSessionRange(bars, spec.windowStr, spec.tz));
  }

  // Per-condition causal completed-bar HTF resampled series
  const condHtf = new Map<string, CausalHtfResampledSeries>();
  for (const [tf, list] of condsByHtf.entries()) {
    condHtf.set(tf, computeCausalResampledHtfSeries(bars, tf, list));
  }

  return {
    opens,
    highs,
    lows,
    closes,
    volumes,
    atr14,
    ema,
    sma,
    rsi,
    macd,
    bb,
    stoch,
    supertrend,
    volSmaPrev,
    vwap,
    bullFvgTop,
    bullFvgBot,
    bearFvgTop,
    bearFvgBot,
    bullObTop,
    bullObBot,
    bearObTop,
    bearObBot,
    sdZones,
    trendlines,
    sessionRanges,
    condHtf,
    htf: htfTimeframe ? computeCausalHtfPrevCandle(bars, htfTimeframe) : undefined,
  };
}

/**
 * Single exact condition evaluation at bar index `i` (identical 1-to-1 to generated Pine v6 expression).
 */
export function evaluateCanonicalConditionRaw(
  series: CanonicalPrecomputedSeries,
  cond: CanonicalConditionSpec,
  i: number,
  mintick: number,
): boolean {
  // Per-condition HTF completed-bar evaluation (strictly causal, zero lookahead)
  if (cond.tf && cond.tf !== 'current') {
    const htfCtx = series.condHtf.get(cond.tf);
    if (!htfCtx) return false;
    const htfIdx = htfCtx.baseIdxToCompletedHtfIdx[i];
    if (htfIdx === undefined || htfIdx < 0) return false;
    return evaluateCanonicalConditionRaw(htfCtx.series, { ...cond, tf: 'current' }, htfIdx, mintick);
  }
  if (i < 2) return false;
  const { opens, highs, lows, closes, volumes, atr14 } = series;
  const o = opens[i];
  const h = highs[i];
  const l = lows[i];
  const c = closes[i];
  const atr = atr14[i];
  const range = Math.max(mintick, h - l);
  const body = Math.abs(c - o);
  const lb = cond.lookback;
  const bodyPct = cond.min_body_pct / 100;

  switch (cond.type) {
    case 'liquidity_sweep_low': {
      const prevLow = lowestAt(lows, i - 1, lb);
      return prevLow !== null && l < prevLow && c > prevLow && c >= o;
    }
    case 'liquidity_sweep_high': {
      const prevHigh = highestAt(highs, i - 1, lb);
      return prevHigh !== null && h > prevHigh && c < prevHigh && c <= o;
    }
    case 'bos_bull': {
      const hi1 = highestAt(highs, i - 1, lb);
      const hi2 = highestAt(highs, i - 2, lb);
      return hi1 !== null && hi2 !== null && closes[i - 1] <= hi2 && c > hi1 && body >= range * bodyPct;
    }
    case 'choch_bull': {
      const hi1 = highestAt(highs, i - 1, lb);
      const hi2 = highestAt(highs, i - 2, lb);
      const half = Math.max(2, Math.floor(lb / 2));
      const loRecent = lowestAt(lows, i - 1, half);
      const loPrior = lowestAt(lows, i - 1 - half, half);
      return (
        hi1 !== null &&
        hi2 !== null &&
        loRecent !== null &&
        loPrior !== null &&
        loRecent <= loPrior &&
        closes[i - 1] <= hi2 &&
        c > hi1 &&
        body >= range * bodyPct
      );
    }
    case 'bos_bear': {
      const lo1 = lowestAt(lows, i - 1, lb);
      const lo2 = lowestAt(lows, i - 2, lb);
      return lo1 !== null && lo2 !== null && closes[i - 1] >= lo2 && c < lo1 && body >= range * bodyPct;
    }
    case 'choch_bear': {
      const lo1 = lowestAt(lows, i - 1, lb);
      const lo2 = lowestAt(lows, i - 2, lb);
      const half = Math.max(2, Math.floor(lb / 2));
      const hiRecent = highestAt(highs, i - 1, half);
      const hiPrior = highestAt(highs, i - 1 - half, half);
      return (
        lo1 !== null &&
        lo2 !== null &&
        hiRecent !== null &&
        hiPrior !== null &&
        hiRecent >= hiPrior &&
        closes[i - 1] >= lo2 &&
        c < lo1 &&
        body >= range * bodyPct
      );
    }
    case 'fvg_retest_bull': {
      const t = series.bullFvgTop[i];
      const b = series.bullFvgBot[i];
      return t !== null && b !== null && l <= t - (t - b) * cond.entry_pct && c >= b;
    }
    case 'fvg_retest_bear': {
      const t = series.bearFvgTop[i];
      const b = series.bearFvgBot[i];
      return t !== null && b !== null && h >= b + (t - b) * cond.entry_pct && c <= t;
    }
    case 'order_block_retest_bull': {
      const t = series.bullObTop[i];
      const b = series.bullObBot[i];
      return t !== null && b !== null && l <= t && c >= b && c >= o;
    }
    case 'order_block_retest_bear': {
      const t = series.bearObTop[i];
      const b = series.bearObBot[i];
      return t !== null && b !== null && h >= b && c <= t && c <= o;
    }
    case 'sr_level_bounce_bull': {
      if (atr === null) return false;
      const sup = lowestAt(lows, i - 1, lb);
      return sup !== null && l <= sup + atr * 0.35 && c > sup && c > o;
    }
    case 'sr_level_bounce_bear': {
      if (atr === null) return false;
      const res = highestAt(highs, i - 1, lb);
      return res !== null && h >= res - atr * 0.35 && c < res && c < o;
    }
    case 'engulfing_bull':
      return c > o && closes[i - 1] < opens[i - 1] && c >= opens[i - 1] && o <= closes[i - 1];
    case 'engulfing_bear':
      return c < o && closes[i - 1] > opens[i - 1] && c <= opens[i - 1] && o >= closes[i - 1];
    case 'pin_bar_bull':
      return Math.min(o, c) - l >= range * cond.wick_ratio && c >= o;
    case 'pin_bar_bear':
      return h - Math.max(o, c) >= range * cond.wick_ratio && c <= o;
    case 'inside_bar_break_up':
      return i >= 3 && highs[i - 1] <= highs[i - 2] && lows[i - 1] >= lows[i - 2] && c > highs[i - 2];
    case 'inside_bar_break_down':
      return i >= 3 && highs[i - 1] <= highs[i - 2] && lows[i - 1] >= lows[i - 2] && c < lows[i - 2];
    case 'displacement_candle_bull':
      return atr !== null && c > o && body >= range * bodyPct && h - l >= atr * 0.9;
    case 'displacement_candle_bear':
      return atr !== null && c < o && body >= range * bodyPct && h - l >= atr * 0.9;
    case 'trend_structure_bull': {
      const half = Math.max(2, Math.round(lb / 2));
      const h1 = highestAt(highs, i, half);
      const h2 = highestAt(highs, i - half, half);
      const l1 = lowestAt(lows, i, half);
      const l2 = lowestAt(lows, i - half, half);
      return h1 !== null && h2 !== null && l1 !== null && l2 !== null && h1 > h2 && l1 >= l2;
    }
    case 'trend_structure_bear': {
      const half = Math.max(2, Math.round(lb / 2));
      const h1 = highestAt(highs, i, half);
      const h2 = highestAt(highs, i - half, half);
      const l1 = lowestAt(lows, i, half);
      const l2 = lowestAt(lows, i - half, half);
      return h1 !== null && h2 !== null && l1 !== null && l2 !== null && l1 < l2 && h1 <= h2;
    }
    case 'ema_cross_up': {
      const f = series.ema.get(cond.fast);
      const s = series.ema.get(cond.slow);
      return Boolean(f && s && f[i - 1] !== null && s[i - 1] !== null && f[i] !== null && s[i] !== null && f[i - 1]! <= s[i - 1]! && f[i]! > s[i]!);
    }
    case 'ema_cross_down': {
      const f = series.ema.get(cond.fast);
      const s = series.ema.get(cond.slow);
      return Boolean(f && s && f[i - 1] !== null && s[i - 1] !== null && f[i] !== null && s[i] !== null && f[i - 1]! >= s[i - 1]! && f[i]! < s[i]!);
    }
    case 'price_above_ema': {
      const e = series.ema.get(cond.period);
      return Boolean(e && e[i] !== null && c > e[i]!);
    }
    case 'price_below_ema': {
      const e = series.ema.get(cond.period);
      return Boolean(e && e[i] !== null && c < e[i]!);
    }
    case 'sma_cross_up': {
      const f = series.sma.get(cond.fast);
      const s = series.sma.get(cond.slow);
      return Boolean(f && s && f[i - 1] !== null && s[i - 1] !== null && f[i] !== null && s[i] !== null && f[i - 1]! <= s[i - 1]! && f[i]! > s[i]!);
    }
    case 'sma_cross_down': {
      const f = series.sma.get(cond.fast);
      const s = series.sma.get(cond.slow);
      return Boolean(f && s && f[i - 1] !== null && s[i - 1] !== null && f[i] !== null && s[i] !== null && f[i - 1]! >= s[i - 1]! && f[i]! < s[i]!);
    }
    case 'price_above_sma': {
      const s = series.sma.get(cond.period);
      return Boolean(s && s[i] !== null && c > s[i]!);
    }
    case 'price_below_sma': {
      const s = series.sma.get(cond.period);
      return Boolean(s && s[i] !== null && c < s[i]!);
    }
    case 'price_above_vwap':
      return series.vwap[i] !== null && c > series.vwap[i]!;
    case 'price_below_vwap':
      return series.vwap[i] !== null && c < series.vwap[i]!;
    case 'rsi_cross_above': {
      const r = series.rsi.get(cond.period);
      return Boolean(r && r[i - 1] !== null && r[i] !== null && r[i - 1]! <= cond.level && r[i]! > cond.level);
    }
    case 'rsi_cross_below': {
      const r = series.rsi.get(cond.period);
      return Boolean(r && r[i - 1] !== null && r[i] !== null && r[i - 1]! >= cond.level && r[i]! < cond.level);
    }
    case 'rsi_above': {
      const r = series.rsi.get(cond.period);
      return Boolean(r && r[i] !== null && r[i]! > cond.level);
    }
    case 'rsi_below': {
      const r = series.rsi.get(cond.period);
      return Boolean(r && r[i] !== null && r[i]! < cond.level);
    }
    case 'macd_cross_up': {
      const m = series.macd.get(`${cond.fast}_${cond.slow}_${cond.signal}`);
      return Boolean(m && m.line[i - 1] !== null && m.signal[i - 1] !== null && m.line[i] !== null && m.signal[i] !== null && m.line[i - 1]! <= m.signal[i - 1]! && m.line[i]! > m.signal[i]!);
    }
    case 'macd_cross_down': {
      const m = series.macd.get(`${cond.fast}_${cond.slow}_${cond.signal}`);
      return Boolean(m && m.line[i - 1] !== null && m.signal[i - 1] !== null && m.line[i] !== null && m.signal[i] !== null && m.line[i - 1]! >= m.signal[i - 1]! && m.line[i]! < m.signal[i]!);
    }
    case 'bb_break_up': {
      const b = series.bb.get(`${cond.period}_${cond.std}`);
      return Boolean(b && b.upper[i - 1] !== null && b.upper[i] !== null && closes[i - 1] <= b.upper[i - 1]! && c > b.upper[i]!);
    }
    case 'bb_break_down': {
      const b = series.bb.get(`${cond.period}_${cond.std}`);
      return Boolean(b && b.lower[i - 1] !== null && b.lower[i] !== null && closes[i - 1] >= b.lower[i - 1]! && c < b.lower[i]!);
    }
    case 'bb_touch_low': {
      const b = series.bb.get(`${cond.period}_${cond.std}`);
      return Boolean(b && b.lower[i] !== null && l <= b.lower[i]! && c >= b.lower[i]!);
    }
    case 'bb_touch_high': {
      const b = series.bb.get(`${cond.period}_${cond.std}`);
      return Boolean(b && b.upper[i] !== null && h >= b.upper[i]! && c <= b.upper[i]!);
    }
    case 'fib_retracement_bull': {
      const fibLen = Math.max(24, lb * 2);
      const fibHi = highestAt(highs, i - 1, fibLen);
      const fibLo = lowestAt(lows, i - 1, fibLen);
      if (fibHi === null || fibLo === null) return false;
      const hiBand = Math.max(0.35, cond.entry_pct - 0.12);
      const loBand = Math.min(0.82, cond.entry_pct + 0.12);
      return l <= fibHi - (fibHi - fibLo) * hiBand && c >= fibHi - (fibHi - fibLo) * loBand && c >= o;
    }
    case 'fib_retracement_bear': {
      const fibLen = Math.max(24, lb * 2);
      const fibHi = highestAt(highs, i - 1, fibLen);
      const fibLo = lowestAt(lows, i - 1, fibLen);
      if (fibHi === null || fibLo === null) return false;
      const loBand = Math.max(0.35, cond.entry_pct - 0.12);
      const hiBand = Math.min(0.82, cond.entry_pct + 0.12);
      return h >= fibLo + (fibHi - fibLo) * loBand && c <= fibLo + (fibHi - fibLo) * hiBand && c <= o;
    }
    case 'stoch_cross_up': {
      const sig = Math.max(2, cond.signal === 9 ? 3 : cond.signal);
      const st = series.stoch.get(`${cond.period}_${sig}`);
      return Boolean(st && st.k[i - 1] !== null && st.d[i - 1] !== null && st.k[i] !== null && st.d[i] !== null && st.k[i - 1]! <= st.d[i - 1]! && st.k[i]! > st.d[i]! && st.k[i]! <= cond.level + 25);
    }
    case 'stoch_cross_down': {
      const sig = Math.max(2, cond.signal === 9 ? 3 : cond.signal);
      const st = series.stoch.get(`${cond.period}_${sig}`);
      return Boolean(st && st.k[i - 1] !== null && st.d[i - 1] !== null && st.k[i] !== null && st.d[i] !== null && st.k[i - 1]! >= st.d[i - 1]! && st.k[i]! < st.d[i]! && st.k[i]! >= cond.level - 25);
    }
    case 'stoch_oversold': {
      const sig = Math.max(2, cond.signal === 9 ? 3 : cond.signal);
      const st = series.stoch.get(`${cond.period}_${sig}`);
      return Boolean(st && st.k[i] !== null && st.k[i]! < cond.level);
    }
    case 'stoch_overbought': {
      const sig = Math.max(2, cond.signal === 9 ? 3 : cond.signal);
      const st = series.stoch.get(`${cond.period}_${sig}`);
      return Boolean(st && st.k[i] !== null && st.k[i]! > cond.level);
    }
    case 'supertrend_bull': {
      const st = series.supertrend.get(`${Math.max(5, cond.period)}_${Math.max(1, cond.std)}`);
      return Boolean(st && st.dir[i] !== null && st.dir[i]! < 0);
    }
    case 'supertrend_bear': {
      const st = series.supertrend.get(`${Math.max(5, cond.period)}_${Math.max(1, cond.std)}`);
      return Boolean(st && st.dir[i] !== null && st.dir[i]! > 0);
    }
    case 'volume_spike': {
      const vs = series.volSmaPrev.get(cond.period);
      return Boolean(vs && vs[i] !== null && vs[i]! > 0 && volumes[i] >= vs[i]! * Math.max(1.1, cond.std));
    }
    case 'demand_zone_touch': {
      if (atr === null) return false;
      const tol = cond.touch_tolerance_atr ?? 0;
      let t: number | null = null;
      let b: number | null = null;
      if (cond.zone_source === 'order_block') {
        t = series.bullObTop[i];
        b = series.bullObBot[i];
      } else if (cond.zone_source === 'fvg') {
        t = series.bullFvgTop[i];
        b = series.bullFvgBot[i];
      } else if (cond.pivot_len && cond.impulse_atr_mult) {
        const z = series.sdZones.get(sdZoneKey(cond.pivot_len, cond.impulse_atr_mult));
        t = z?.demandTop[i] ?? null;
        b = z?.demandBot[i] ?? null;
      }
      return t !== null && b !== null && l <= t + atr * tol && c >= b && c >= o;
    }
    case 'supply_zone_touch': {
      if (atr === null) return false;
      const tol = cond.touch_tolerance_atr ?? 0;
      let t: number | null = null;
      let b: number | null = null;
      if (cond.zone_source === 'order_block') {
        t = series.bearObTop[i];
        b = series.bearObBot[i];
      } else if (cond.zone_source === 'fvg') {
        t = series.bearFvgTop[i];
        b = series.bearFvgBot[i];
      } else if (cond.pivot_len && cond.impulse_atr_mult) {
        const z = series.sdZones.get(sdZoneKey(cond.pivot_len, cond.impulse_atr_mult));
        t = z?.supplyTop[i] ?? null;
        b = z?.supplyBot[i] ?? null;
      }
      return t !== null && b !== null && h >= b - atr * tol && c <= t && c <= o;
    }
    case 'trendline_bounce_bull': {
      if (atr === null || !cond.pivot_len) return false;
      const tl = series.trendlines.get(cond.pivot_len)?.bullProj[i] ?? null;
      const tol = cond.touch_tolerance_atr ?? 0;
      return tl !== null && l <= tl + atr * tol && c > tl && c >= o;
    }
    case 'trendline_bounce_bear': {
      if (atr === null || !cond.pivot_len) return false;
      const tl = series.trendlines.get(cond.pivot_len)?.bearProj[i] ?? null;
      const tol = cond.touch_tolerance_atr ?? 0;
      return tl !== null && h >= tl - atr * tol && c < tl && c <= o;
    }
    case 'trendline_break_up': {
      if (!cond.pivot_len) return false;
      const arr = series.trendlines.get(cond.pivot_len)?.bearProj;
      const cur = arr?.[i] ?? null;
      const prev = arr?.[i - 1] ?? null;
      return cur !== null && prev !== null && closes[i - 1] <= prev && c > cur;
    }
    case 'trendline_break_down': {
      if (!cond.pivot_len) return false;
      const arr = series.trendlines.get(cond.pivot_len)?.bullProj;
      const cur = arr?.[i] ?? null;
      const prev = arr?.[i - 1] ?? null;
      return cur !== null && prev !== null && closes[i - 1] >= prev && c < cur;
    }
    case 'session_range_break_up': {
      if (!cond.session_window || !cond.session_tz) return false;
      const sr = series.sessionRanges.get(sessionRangeKey(cond.session_window, cond.session_tz));
      if (!sr || sr.inSession[i] || sr.prevSessHigh[i] === null) return false;
      return closes[i - 1] <= sr.prevSessHigh[i]! && c > sr.prevSessHigh[i]!;
    }
    case 'session_range_break_down': {
      if (!cond.session_window || !cond.session_tz) return false;
      const sr = series.sessionRanges.get(sessionRangeKey(cond.session_window, cond.session_tz));
      if (!sr || sr.inSession[i] || sr.prevSessLow[i] === null) return false;
      return closes[i - 1] >= sr.prevSessLow[i]! && c < sr.prevSessLow[i]!;
    }
    case 'session_high_sweep': {
      if (!cond.session_window || !cond.session_tz) return false;
      const sr = series.sessionRanges.get(sessionRangeKey(cond.session_window, cond.session_tz));
      if (!sr || sr.inSession[i] || sr.prevSessHigh[i] === null) return false;
      return h > sr.prevSessHigh[i]! && c < sr.prevSessHigh[i]! && c <= o;
    }
    case 'session_low_sweep': {
      if (!cond.session_window || !cond.session_tz) return false;
      const sr = series.sessionRanges.get(sessionRangeKey(cond.session_window, cond.session_tz));
      if (!sr || sr.inSession[i] || sr.prevSessLow[i] === null) return false;
      return l < sr.prevSessLow[i]! && c > sr.prevSessLow[i]! && c >= o;
    }
    default:
      return false;
  }
}

function getActiveZoneBounds(
  series: CanonicalPrecomputedSeries,
  zoneSource: 'pivot_base' | 'order_block' | 'fvg' | undefined,
  allConds: CanonicalConditionSpec[],
  side: 'LONG' | 'SHORT',
  i: number,
): { top: number | null; bot: number | null } {
  if (zoneSource === 'order_block') {
    return side === 'LONG'
      ? { top: series.bullObTop[i], bot: series.bullObBot[i] }
      : { top: series.bearObTop[i], bot: series.bearObBot[i] };
  }
  if (zoneSource === 'fvg') {
    return side === 'LONG'
      ? { top: series.bullFvgTop[i], bot: series.bullFvgBot[i] }
      : { top: series.bearFvgTop[i], bot: series.bearFvgBot[i] };
  }
  // pivot_base — pick first matching S/D zone spec from conditions
  const sdCond = allConds.find((c) => c.zone_source === 'pivot_base' && c.pivot_len && c.impulse_atr_mult);
  if (sdCond && sdCond.pivot_len && sdCond.impulse_atr_mult) {
    const z = series.sdZones.get(sdZoneKey(sdCond.pivot_len, sdCond.impulse_atr_mult));
    if (z) {
      return side === 'LONG'
        ? { top: z.demandTop[i], bot: z.demandBot[i] }
        : { top: z.supplyTop[i], bot: z.supplyBot[i] };
    }
  }
  return { top: null, bot: null };
}

export function computeCanonicalSlTpAtBar(
  series: CanonicalPrecomputedSeries,
  ir: CanonicalExecutableIR,
  side: 'LONG' | 'SHORT',
  i: number,
  entryPrice: number,
  lastAnchorLow: number | null,
  lastAnchorHigh: number | null,
): { stopLoss: number; takeProfit: number; riskDist: number; riskReward: number } | null {
  const atr = series.atr14[i];
  if (atr === null || !Number.isFinite(atr) || atr <= 0) return null;
  const mintick = ir.assumptions.mintick;
  const sl = ir.stopLoss;
  const tp = ir.takeProfit;
  const allConds = [...ir.longConditions, ...ir.shortConditions];

  let rawSl: number;
  if (sl.mode === 'prev_candle') {
    const prevL = i > 0 ? series.lows[i - 1] : series.lows[i];
    const prevH = i > 0 ? series.highs[i - 1] : series.highs[i];
    rawSl = side === 'LONG' ? prevL - atr * Math.min(1.0, sl.value) : prevH + atr * Math.min(1.0, sl.value);
  } else if (sl.mode === 'atr_multiple') {
    rawSl = side === 'LONG' ? entryPrice - atr * sl.value : entryPrice + atr * sl.value;
  } else if (sl.mode === 'fixed_pct') {
    rawSl = side === 'LONG' ? entryPrice * (1 - sl.value / 100) : entryPrice * (1 + sl.value / 100);
  } else if (sl.mode === 'sweep_wick') {
    const buf = atr * Math.min(1.5, sl.value);
    const anc = side === 'LONG' ? (lastAnchorLow ?? series.lows[i]) : (lastAnchorHigh ?? series.highs[i]);
    rawSl = side === 'LONG' ? anc - buf : anc + buf;
  } else if (sl.mode === 'zone_edge') {
    const buf = atr * (sl.zone_buffer_atr ?? 0);
    const bounds = getActiveZoneBounds(series, sl.zone_source, allConds, side, i);
    rawSl =
      side === 'LONG'
        ? (bounds.bot ?? series.lows[i]) - buf
        : (bounds.top ?? series.highs[i]) + buf;
  } else {
    // swing_low_high (matches Pine verbatim: math.min(low, ta.lowest(low[1], slLookback)) - atrVal * buf)
    const buf = atr * Math.min(1.0, sl.value);
    const lo = lowestAt(series.lows, i - 1, sl.lookback);
    const hi = highestAt(series.highs, i - 1, sl.lookback);
    rawSl =
      side === 'LONG'
        ? Math.min(series.lows[i], lo ?? series.lows[i]) - buf
        : Math.max(series.highs[i], hi ?? series.highs[i]) + buf;
  }

  const rawRisk = side === 'LONG' ? entryPrice - rawSl : rawSl - entryPrice;
  const riskDist = Math.max(mintick * 10, Number.isFinite(rawRisk) ? rawRisk : mintick * 10);
  const stopLoss = side === 'LONG' ? entryPrice - riskDist : entryPrice + riskDist;

  let takeProfit: number;
  if (tp.mode === 'atr_multiple') {
    takeProfit = side === 'LONG' ? entryPrice + atr * tp.value : entryPrice - atr * tp.value;
  } else if (tp.mode === 'fixed_pct') {
    takeProfit = side === 'LONG' ? entryPrice * (1 + tp.value / 100) : entryPrice * (1 - tp.value / 100);
  } else if (tp.mode === 'opposing_swing') {
    const hi30 = highestAt(series.highs, i - 1, 30);
    const lo30 = lowestAt(series.lows, i - 1, 30);
    takeProfit =
      side === 'LONG'
        ? Math.max(hi30 ?? entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(lo30 ?? entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else if (tp.mode === 'opposing_zone') {
    const oppBounds = getActiveZoneBounds(
      series,
      tp.zone_source,
      allConds,
      side === 'LONG' ? 'SHORT' : 'LONG',
      i,
    );
    takeProfit =
      side === 'LONG'
        ? Math.max(oppBounds.bot ?? entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(oppBounds.top ?? entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else if (tp.mode === 'session_extreme') {
    const sr =
      tp.session_window && tp.session_tz
        ? series.sessionRanges.get(sessionRangeKey(tp.session_window, tp.session_tz))
        : undefined;
    takeProfit =
      side === 'LONG'
        ? Math.max(sr?.prevSessHigh[i] ?? entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(sr?.prevSessLow[i] ?? entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else {
    // fixed_rr
    takeProfit = side === 'LONG' ? entryPrice + riskDist * tp.value : entryPrice - riskDist * tp.value;
  }

  const riskReward = Math.abs(takeProfit - entryPrice) / Math.max(1e-12, riskDist);
  return { stopLoss, takeProfit, riskDist, riskReward };
}

export interface CanonicalSignalEvent {
  barIndex: number;
  barTime: number;
  side: 'LONG' | 'SHORT';
  entryRefPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskDist: number;
  riskReward: number;
  matchedRules: string[];
  sourceCitations: string[];
  reason: string;
}

/**
 * Evaluates canonical IR causally across every bar in `bars`.
 * Used identically by backtesting, live replay, and parity testing.
 */
export function evaluateCanonicalSignalsAcrossBars(
  bars: OHLCVBar[],
  ir: CanonicalExecutableIR,
): CanonicalSignalEvent[] {
  if (ir.blocked || bars.length === 0) return [];
  const allConds = [...ir.longConditions, ...ir.shortConditions];
  const series = precomputeCanonicalSeries(bars, allConds, ir.htfTimeframe, {
    stopLoss: ir.stopLoss,
    takeProfit: ir.takeProfit,
  });
  const events: CanonicalSignalEvent[] = [];

  const isOrdered = ir.executionMode === 'ordered_sequence';
  const longLastRaw = new Array<number | null>(ir.longConditions.length).fill(null);
  const shortLastRaw = new Array<number | null>(ir.shortConditions.length).fill(null);
  const longStepBar = new Array<number | null>(ir.longConditions.length).fill(null);
  const shortStepBar = new Array<number | null>(ir.shortConditions.length).fill(null);

  let lastAnchorLow: number | null = null;
  let lastAnchorHigh: number | null = null;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const inSession = isBarInSessionFilter(bar.time, ir.sessionFilter);

    const htfBullBias =
      !ir.htfTimeframe ||
      (series.htf?.prevClose[i] !== null &&
        series.htf?.prevOpen[i] !== null &&
        series.htf!.prevClose[i]! >= series.htf!.prevOpen[i]!);
    const htfBearBias =
      !ir.htfTimeframe ||
      (series.htf?.prevClose[i] !== null &&
        series.htf?.prevOpen[i] !== null &&
        series.htf!.prevClose[i]! <= series.htf!.prevOpen[i]!);

    // Evaluate raw booleans and update causal state trackers on EVERY bar
    const longRawNow = ir.longConditions.map((cond, idx) => {
      const ok = evaluateCanonicalConditionRaw(series, cond, i, ir.assumptions.mintick);
      if (ok) {
        longLastRaw[idx] = i;
        longStepBar[idx] = i;
        lastAnchorLow = bar.low;
      }
      return ok;
    });
    const shortRawNow = ir.shortConditions.map((cond, idx) => {
      const ok = evaluateCanonicalConditionRaw(series, cond, i, ir.assumptions.mintick);
      if (ok) {
        shortLastRaw[idx] = i;
        shortStepBar[idx] = i;
        lastAnchorHigh = bar.high;
      }
      return ok;
    });

    if (series.atr14[i] === null) continue;

    const checkSide = (
      side: 'long' | 'short',
      conds: CanonicalConditionSpec[],
      rawNow: boolean[],
      lastRaw: Array<number | null>,
      stepBar: Array<number | null>,
    ): boolean => {
      if (conds.length === 0) return false;
      if (side === 'long' && ir.direction === 'short_only') return false;
      if (side === 'short' && ir.direction === 'long_only') return false;
      if (!inSession) return false;
      if (side === 'long' && !htfBullBias) return false;
      if (side === 'short' && !htfBearBias) return false;

      if (!isOrdered || conds.length <= 1) {
        for (let k = 0; k < conds.length; k++) {
          const w = conds[k].recent_window;
          const ok =
            w > 1 ? lastRaw[k] !== null && i - lastRaw[k]! < w : rawNow[k];
          if (!ok) return false;
        }
        return true;
      }

      // Strict causal chronological order matching Pine v6 state machine
      if (!rawNow[conds.length - 1]) return false;
      for (let k = 1; k < stepBar.length; k++) {
        if (stepBar[k - 1] === null || stepBar[k] === null || stepBar[k - 1]! > stepBar[k]!) {
          return false;
        }
      }
      return stepBar[0] !== null && i - stepBar[0]! <= ir.seqMaxBars;
    };

    const longOk = checkSide('long', ir.longConditions, longRawNow, longLastRaw, longStepBar);
    const shortOk = !longOk && checkSide('short', ir.shortConditions, shortRawNow, shortLastRaw, shortStepBar);

    if (longOk || shortOk) {
      const side: 'LONG' | 'SHORT' = longOk ? 'LONG' : 'SHORT';
      const conds = longOk ? ir.longConditions : ir.shortConditions;
      const levels = computeCanonicalSlTpAtBar(
        series,
        ir,
        side,
        i,
        bar.close,
        lastAnchorLow,
        lastAnchorHigh,
      );
      if (!levels) continue;
      events.push({
        barIndex: i,
        barTime: bar.time,
        side,
        entryRefPrice: bar.close,
        stopLoss: levels.stopLoss,
        takeProfit: levels.takeProfit,
        riskDist: levels.riskDist,
        riskReward: levels.riskReward,
        matchedRules: conds.map((c) => c.label),
        sourceCitations: Array.from(
          new Set(conds.map((c) => c.source_citation).filter((s) => s && s !== 'UNSPECIFIED_EXPLICIT_RULE')),
        ),
        reason: conds.map((c) => c.label).join(' + '),
      });
    }
  }
  return events;
}

export interface CanonicalSimulationOutput {
  trades: BacktestTrade[];
  equityCurve: BacktestEquityPoint[];
  finalEquity: number;
  totalReturnPct: number;
  winRate: number;
  profitFactor: number;
  profitFactorNote?: string;
  maxDrawdownPct: number;
  sharpeRatio: number;
  expectancyDollar: number;
  totalCommission: number;
  skippedBySession: number;
  skippedByDailyCap: number;
}

function applyAdverseSlippage(price: number, isBuy: boolean, slippageBps: number): number {
  const frac = Math.max(0, slippageBps) / 10000;
  return isBuy ? price * (1 + frac) : price * (1 - frac);
}

/**
 * Pure deterministic execution simulator shared by backtester AND independent Pine parity tester.
 * Explicitly accounts for: commissionPct (both sides), slippageBps, intrabarAmbiguity, fillMode, and sizing.
 */
export function simulateOrdersFromSignals(
  bars: OHLCVBar[],
  signalByBarIdx: Map<number, { side: 'LONG' | 'SHORT'; stopLoss: number; takeProfit: number; reason: string }>,
  assumptions: ExecutionAssumptions,
  options?: { startSec?: number | null; endSec?: number | null; timeframe?: Timeframe },
): CanonicalSimulationOutput {
  const decimals = assumptions.pricescale > 1000 ? 5 : 2;
  const startSec = options?.startSec ?? null;
  const endSec = options?.endSec ?? null;
  const timeframe = options?.timeframe ?? '1h';
  const higherTf = ['1d', '1w', '1M', '3M', '6M', '12M'].includes(timeframe);

  let equity = assumptions.initialCapital;
  let peakEquity = equity;
  let maxDrawdownPct = 0;
  let totalCommission = 0;
  let skippedBySession = 0;
  let skippedByDailyCap = 0;

  interface OpenPos {
    side: 'LONG' | 'SHORT';
    entryTime: number;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    quantity: number;
    riskDollar: number;
    entryCommission: number;
    session: TradingSessionId | 'off_hours';
    signalRule: string;
  }

  let openPos: OpenPos | null = null;
  let pendingEntry: {
    side: 'LONG' | 'SHORT';
    stopLoss: number;
    takeProfit: number;
    reason: string;
    signalTime: number;
    signalRefPrice: number;
    precomputedQty: number;
    precomputedRiskDollar: number;
  } | null = null;

  const pointValue =
    Number.isFinite(assumptions.pointValue) && assumptions.pointValue! > 0
      ? Number(assumptions.pointValue)
      : 1;

  const trades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];
  const tradesCountByDate = new Map<string, number>();

  const enterPosition = (
    barTime: number,
    rawPrice: number,
    side: 'LONG' | 'SHORT',
    rawSl: number,
    rawTp: number,
    reason: string,
    overrideSizing?: { quantity: number; riskDollar: number },
  ) => {
    const entryPrice = roundNum(
      applyAdverseSlippage(rawPrice, side === 'LONG', assumptions.slippageBps),
      decimals,
    );
    const stopLoss = roundNum(rawSl, decimals);
    const takeProfit = roundNum(rawTp, decimals);
    const sizing =
      overrideSizing ??
      computeCanonicalOrderQty(equity, entryPrice, stopLoss, assumptions);
    const quantity = sizing.quantity;
    if (quantity <= 0) return;
    const riskDollar = sizing.riskDollar;
    const entryCommission = roundNum(
      entryPrice * quantity * pointValue * (assumptions.commissionPct / 100),
      2,
    );
    totalCommission = roundNum(totalCommission + entryCommission, 2);
    equity = roundNum(equity - entryCommission, 2);

    openPos = {
      side,
      entryTime: barTime,
      entryPrice,
      stopLoss,
      takeProfit,
      quantity,
      riskDollar,
      entryCommission,
      session: getPrimarySessionLocal(barTime),
      signalRule: reason,
    };
  };

  const closePosition = (
    barTime: number,
    rawExitPrice: number,
    exitReason: BacktestTrade['exitReason'],
  ) => {
    if (!openPos) return;
    // Limit take-profit fills at limit price; stop/market exits pay adverse slippage
    const exitPrice =
      exitReason === 'TAKE_PROFIT'
        ? roundNum(rawExitPrice, decimals)
        : roundNum(
            applyAdverseSlippage(rawExitPrice, openPos.side === 'SHORT', assumptions.slippageBps),
            decimals,
          );
    const exitCommission = roundNum(
      exitPrice * openPos.quantity * pointValue * (assumptions.commissionPct / 100),
      2,
    );
    totalCommission = roundNum(totalCommission + exitCommission, 2);

    const diff =
      openPos.side === 'LONG'
        ? exitPrice - openPos.entryPrice
        : openPos.entryPrice - exitPrice;
    const grossPnl = diff * openPos.quantity * pointValue;
    const netPnl = roundNum(grossPnl - openPos.entryCommission - exitCommission, 2);
    const notional = openPos.entryPrice * openPos.quantity * pointValue;
    const pnlPct = roundNum((netPnl / Math.max(1, notional)) * 100, 2);
    const rMultiple = roundNum(netPnl / Math.max(1, openPos.riskDollar), 2);
    equity = roundNum(equity + grossPnl - exitCommission, 2);

    trades.push({
      id: `bt-${trades.length + 1}`,
      side: openPos.side,
      entryTime: openPos.entryTime,
      exitTime: barTime,
      entryPrice: openPos.entryPrice,
      exitPrice,
      stopLoss: openPos.stopLoss,
      takeProfit: openPos.takeProfit,
      quantity: openPos.quantity,
      pnl: netPnl,
      pnlPct,
      rMultiple,
      session: openPos.session,
      exitReason,
      signalRule: openPos.signalRule,
    });
    openPos = null;
  };

  let lastEvaluatedBar: OHLCVBar | null = null;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (startSec && Number.isFinite(startSec) && bar.time < startSec) continue;
    if (endSec && Number.isFinite(endSec) && bar.time > endSec) break;
    lastEvaluatedBar = bar;

    // 1. Fill pending next-bar-open order if fillMode === 'next_bar_open'
    // Order qty was computed on signal bar close to match Pine Script v6 `strategy.entry(..., qty=orderQty)` exactly.
    if (pendingEntry && !openPos) {
      enterPosition(
        bar.time,
        bar.open,
        pendingEntry.side,
        pendingEntry.stopLoss,
        pendingEntry.takeProfit,
        pendingEntry.reason,
        {
          quantity: pendingEntry.precomputedQty,
          riskDollar: pendingEntry.precomputedRiskDollar,
        },
      );
      pendingEntry = null;
    }

    // 2. Check intrabar SL/TP exit with explicit ambiguity policy
    const activePos = openPos as OpenPos | null;
    if (activePos) {
      const hitSl =
        activePos.side === 'LONG' ? bar.low <= activePos.stopLoss : bar.high >= activePos.stopLoss;
      const hitTp =
        activePos.side === 'LONG' ? bar.high >= activePos.takeProfit : bar.low <= activePos.takeProfit;

      if (hitSl && hitTp) {
        if (assumptions.intrabarAmbiguity === 'target_first') {
          closePosition(bar.time, activePos.takeProfit, 'TAKE_PROFIT');
        } else if (assumptions.intrabarAmbiguity === 'open_proximity') {
          const distSl = Math.abs(bar.open - activePos.stopLoss);
          const distTp = Math.abs(bar.open - activePos.takeProfit);
          if (distTp < distSl) closePosition(bar.time, activePos.takeProfit, 'TAKE_PROFIT');
          else closePosition(bar.time, activePos.stopLoss, 'STOP_LOSS');
        } else {
          // Conservative default: stop_first
          closePosition(bar.time, activePos.stopLoss, 'STOP_LOSS');
        }
      } else if (hitSl) {
        closePosition(bar.time, activePos.stopLoss, 'STOP_LOSS');
      } else if (hitTp) {
        closePosition(bar.time, activePos.takeProfit, 'TAKE_PROFIT');
      }
    }

    // 3. Evaluate entry signal on bar close
    const sig = signalByBarIdx.get(i);
    if (!openPos && !pendingEntry && sig && i < bars.length - 1) {
      const barSessions = getActiveSessionsLocal(bar.time);
      const localDate = getLocalDateKey(bar.time, assumptions.timezone);
      const usedToday = tradesCountByDate.get(localDate) ?? 0;

      const sessionAllowed =
        !assumptions.enforceSessionSchedule ||
        higherTf ||
        !assumptions.activeSessions?.length ||
        barSessions.some((s) => assumptions.activeSessions!.includes(s));

      if (!sessionAllowed) {
        skippedBySession += 1;
      } else if (assumptions.maxTradesPerDay && usedToday >= assumptions.maxTradesPerDay) {
        skippedByDailyCap += 1;
      } else {
        const sigSizing = computeCanonicalOrderQty(equity, bar.close, sig.stopLoss, assumptions);
        if (sigSizing.quantity > 0) {
          tradesCountByDate.set(localDate, usedToday + 1);
          if (assumptions.fillMode === 'next_bar_open') {
            pendingEntry = {
              side: sig.side,
              stopLoss: sig.stopLoss,
              takeProfit: sig.takeProfit,
              reason: sig.reason,
              signalTime: bar.time,
              signalRefPrice: bar.close,
              precomputedQty: sigSizing.quantity,
              precomputedRiskDollar: sigSizing.riskDollar,
            };
          } else {
            enterPosition(bar.time, bar.close, sig.side, sig.stopLoss, sig.takeProfit, sig.reason, {
              quantity: sigSizing.quantity,
              riskDollar: sigSizing.riskDollar,
            });
          }
        }
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    equityCurve.push({ time: bar.time, equity, drawdownPct: roundNum(dd, 2) });
  }

  if (openPos && lastEvaluatedBar) {
    closePosition(lastEvaluatedBar.time, lastEvaluatedBar.close, 'END_OF_WINDOW');
  }

  const winning = trades.filter((t) => t.pnl > 0);
  const losing = trades.filter((t) => t.pnl <= 0);
  const grossProfit = winning.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losing.reduce((s, t) => s + t.pnl, 0));
  const profitFactor =
    grossLoss === 0
      ? grossProfit > 0
        ? 99.99
        : 0
      : roundNum(grossProfit / grossLoss, 2);
  const profitFactorNote =
    grossLoss === 0 && grossProfit > 0
      ? 'Zero losing trades in sample; Profit Factor capped at 99.99 (finite representation).'
      : undefined;
  const totalReturnPct = roundNum(
    ((equity - assumptions.initialCapital) / Math.max(1, assumptions.initialCapital)) * 100,
    2,
  );
  const winRate = trades.length > 0 ? roundNum((winning.length / trades.length) * 100, 1) : 0;
  const expectancyDollar =
    trades.length > 0
      ? roundNum((equity - assumptions.initialCapital) / trades.length, 2)
      : 0;

  const returns = trades.map((t) => t.pnl / Math.max(1, assumptions.initialCapital));
  const meanR = returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const stdR =
    returns.length > 1
      ? Math.sqrt(returns.reduce((s, r) => s + (r - meanR) ** 2, 0) / (returns.length - 1))
      : 0;
  const sharpeRatio =
    stdR > 0 ? roundNum((meanR / stdR) * Math.sqrt(Math.max(1, trades.length)), 2) : 0;

  return {
    trades,
    equityCurve,
    finalEquity: equity,
    totalReturnPct,
    winRate,
    profitFactor,
    profitFactorNote,
    maxDrawdownPct: roundNum(maxDrawdownPct, 2),
    sharpeRatio,
    expectancyDollar,
    totalCommission,
    skippedBySession,
    skippedByDailyCap,
  };
}

export function executeCanonicalBacktest(
  bars: OHLCVBar[],
  ir: CanonicalExecutableIR,
  symbol: string,
  options?: { startDate?: string; endDate?: string; dataSource?: 'live_feed' | 'historical_model' },
): BacktestResult {
  const startSec = options?.startDate ? Math.floor(Date.parse(`${options.startDate}T00:00:00Z`) / 1000) : null;
  const endSec = options?.endDate ? Math.floor(Date.parse(`${options.endDate}T23:59:59Z`) / 1000) : null;
  const windowBars = bars.filter(
    (b) => (!startSec || b.time >= startSec) && (!endSec || b.time <= endSec),
  );
  const windowStart = windowBars.length > 0 ? new Date(windowBars[0].time * 1000).toISOString().slice(0, 10) : undefined;
  const windowEnd = windowBars.length > 0 ? new Date(windowBars[windowBars.length - 1].time * 1000).toISOString().slice(0, 10) : undefined;

  const emptyStats = {
    asian: { trades: 0, winRate: 0, pnl: 0 },
    london: { trades: 0, winRate: 0, pnl: 0 },
    new_york: { trades: 0, winRate: 0, pnl: 0 },
    off_hours: { trades: 0, winRate: 0, pnl: 0 },
  };

  if (ir.blocked) {
    return {
      id: `bt-blocked-${Date.now()}`,
      strategyId: ir.strategyId,
      strategyName: ir.strategyName,
      symbol,
      timeframe: ir.timeframe,
      initialCapital: ir.assumptions.initialCapital,
      finalEquity: ir.assumptions.initialCapital,
      totalReturnPct: 0,
      winRate: 0,
      profitFactor: 0,
      maxDrawdownPct: 0,
      sharpeRatio: 0,
      expectancyDollar: 0,
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      verdict: 'NEEDS_REFINEMENT',
      verdictReason: `BLOCKED: ${ir.blockedReasons[0] || 'Strategy cannot be executed until canonical IR issues are resolved.'}`,
      sessionRespect: Boolean(ir.assumptions.enforceSessionSchedule),
      maxTradesPerDay: ir.assumptions.maxTradesPerDay ?? 5,
      skippedBySession: 0,
      skippedByDailyCap: 0,
      sessionBreakdown: emptyStats,
      windowStart,
      windowEnd,
      barsEvaluated: windowBars.length,
      dataSource: options?.dataSource,
      equityCurve: [],
      trades: [],
      createdAt: new Date().toISOString(),
      status: 'BLOCKED',
      blockedReasons: ir.blockedReasons,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      assumptions: ir.assumptions,
      totalCommission: 0,
    };
  }

  const events = evaluateCanonicalSignalsAcrossBars(bars, ir);
  const sigMap = new Map<number, { side: 'LONG' | 'SHORT'; stopLoss: number; takeProfit: number; reason: string }>();
  for (const ev of events) {
    if (!sigMap.has(ev.barIndex)) {
      sigMap.set(ev.barIndex, {
        side: ev.side,
        stopLoss: ev.stopLoss,
        takeProfit: ev.takeProfit,
        reason: ev.reason,
      });
    }
  }

  const sim = simulateOrdersFromSignals(bars, sigMap, ir.assumptions, {
    startSec,
    endSec,
    timeframe: ir.timeframe,
  });

  const winning = sim.trades.filter((t) => t.pnl > 0);
  const losing = sim.trades.filter((t) => t.pnl <= 0);
  const sessionStats = (sid: TradingSessionId | 'off_hours') => {
    const sub = sim.trades.filter((t) => t.session === sid);
    const wins = sub.filter((t) => t.pnl > 0).length;
    return {
      trades: sub.length,
      winRate: sub.length ? roundNum((wins / sub.length) * 100, 1) : 0,
      pnl: roundNum(sub.reduce((s, t) => s + t.pnl, 0), 2),
    };
  };

  const rangeLabel = windowStart && windowEnd ? `${windowStart} to ${windowEnd}` : 'the selected window';
  let verdict: BacktestResult['verdict'] = 'NEEDS_REFINEMENT';
  let verdictReason =
    sim.trades.length === 0
      ? `No setups triggered across ${rangeLabel} (${windowBars.length} bars) matching every canonical rule in "${ir.strategyName}".`
      : `Low edge over ${rangeLabel}: ${sim.winRate}% win rate, ${sim.totalReturnPct}% return, PF ${sim.profitFactor} (after ${ir.assumptions.commissionPct}% commission & ${ir.assumptions.slippageBps} bps slippage).`;

  if (sim.trades.length >= 4 && sim.profitFactor >= 1.35 && sim.totalReturnPct > 0 && sim.maxDrawdownPct < 15) {
    verdict = 'RELIABLE';
    verdictReason = `Strong edge over ${rangeLabel}: ${sim.winRate}% win rate, +${sim.totalReturnPct}% return, PF ${sim.profitFactor}, $${sim.expectancyDollar}/trade expectancy, and ${sim.maxDrawdownPct.toFixed(1)}% max drawdown (IR ${ir.irVersion}).`;
  } else if (sim.trades.length >= 2 && (sim.profitFactor >= 1.0 || sim.totalReturnPct >= 0)) {
    verdict = 'MODERATE';
    verdictReason = `Marginal positive edge over ${rangeLabel}: ${sim.winRate}% win rate, ${sim.totalReturnPct >= 0 ? '+' : ''}${sim.totalReturnPct}% return, PF ${sim.profitFactor} (IR ${ir.irVersion}).`;
  }

  return {
    id: `bt-${Date.now()}`,
    strategyId: ir.strategyId,
    strategyName: ir.strategyName,
    symbol,
    timeframe: ir.timeframe,
    initialCapital: ir.assumptions.initialCapital,
    finalEquity: sim.finalEquity,
    totalReturnPct: sim.totalReturnPct,
    winRate: sim.winRate,
    profitFactor: sim.profitFactor,
    maxDrawdownPct: sim.maxDrawdownPct,
    sharpeRatio: sim.sharpeRatio,
    expectancyDollar: sim.expectancyDollar,
    totalTrades: sim.trades.length,
    winningTrades: winning.length,
    losingTrades: losing.length,
    verdict,
    verdictReason,
    sessionRespect: Boolean(ir.assumptions.enforceSessionSchedule),
    maxTradesPerDay: ir.assumptions.maxTradesPerDay ?? 5,
    skippedBySession: sim.skippedBySession,
    skippedByDailyCap: sim.skippedByDailyCap,
    sessionBreakdown: {
      asian: sessionStats('asian'),
      london: sessionStats('london'),
      new_york: sessionStats('new_york'),
      off_hours: sessionStats('off_hours'),
    },
    windowStart,
    windowEnd,
    barsEvaluated: windowBars.length,
    dataSource: options?.dataSource,
    equityCurve: sim.equityCurve,
    trades: sim.trades,
    createdAt: new Date().toISOString(),
    status: 'COMPLETED',
    irVersion: ir.irVersion,
    specFingerprint: ir.specFingerprint,
    assumptions: ir.assumptions,
    totalCommission: sim.totalCommission,
    profitFactorNote: sim.profitFactorNote,
  };
}
