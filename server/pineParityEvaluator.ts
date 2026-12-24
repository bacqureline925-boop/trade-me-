import type {
  BacktestTrade,
  CanonicalConditionSpec,
  CanonicalExecutableIR,
  CanonicalStopLossSpec,
  CanonicalTakeProfitSpec,
  ExecutionAssumptions,
  OHLCVBar,
  ParityDiscrepancy,
  ParityMetricsSnapshot,
  ParityTolerances,
  StrategyParityReport,
  Timeframe,
  TradingSessionId,
  TradingStrategy,
} from '../src/types/trading';
import {
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
  evaluateCanonicalConditionRaw,
  executeCanonicalBacktest,
  isBarInSessionFilter,
  precomputeCanonicalSeries,
  roundNum,
  simulateOrdersFromSignals,
} from '../src/lib/canonicalStrategyIR';
import type { CanonicalPrecomputedSeries } from '../src/lib/canonicalStrategyIR';
import {
  evaluateStrategyOnVisibleBars,
  runFutureMutationCausalityTest,
} from '../src/lib/strategyExecutor';
import { auditPineScriptAgainstIR, stripPineCommentsAndStrings } from './pineAuditor';

export const PARITY_EVALUATOR_VERSION = '2b.2';

export interface ParsedPineProgram {
  ok: boolean;
  errors: string[];
  pineVersion: number | null;
  fillMode: 'signal_close' | 'next_bar_open';
  commissionPct: number;
  slippageBps: number;
  positionSizingMode: 'fixed_risk_pct' | 'percent_of_equity';
  riskPerTradePct: number;
  pointValue: number;
  qtyStep: number;
  minQty: number;
  maxLeverage: number;
  includeCostsInRisk: boolean;
  confirmOnClose: boolean;
  seqMaxBars: number;
  executionMode: 'all_conditions' | 'ordered_sequence';
  sessionFilter: TradingSessionId[];
  htfTimeframe?: '1h' | '4h' | '1d' | '1w';
  longConditions: CanonicalConditionSpec[];
  shortConditions: CanonicalConditionSpec[];
  stopLoss: CanonicalStopLossSpec;
  takeProfit: CanonicalTakeProfitSpec;
}

const REVERSE_TF_MAP: Record<string, '1h' | '4h' | '1d' | '1w'> = {
  '60': '1h',
  '240': '4h',
  D: '1d',
  W: '1w',
};

function makeParsedCond(
  id: string,
  side: 'long' | 'short',
  order: number,
  partial: Partial<CanonicalConditionSpec> & Pick<CanonicalConditionSpec, 'type'>,
): CanonicalConditionSpec {
  return {
    id,
    side,
    order,
    type: partial.type,
    label: partial.type,
    source_citation: 'PARSED_FROM_PINE',
    lookback: partial.lookback ?? 14,
    recent_window: partial.recent_window ?? 1,
    period: partial.period ?? 14,
    fast: partial.fast ?? 9,
    slow: partial.slow ?? 21,
    signal: partial.signal ?? 9,
    level: partial.level ?? 50,
    std: partial.std ?? 2.0,
    min_body_pct: partial.min_body_pct ?? 50,
    wick_ratio: partial.wick_ratio ?? 0.55,
    entry_pct: partial.entry_pct ?? 0.5,
    tf: partial.tf ?? 'current',
    zone_source: partial.zone_source,
    zone_buffer_atr: partial.zone_buffer_atr,
    impulse_atr_mult: partial.impulse_atr_mult,
    pivot_len: partial.pivot_len,
    session_window: partial.session_window,
    session_tz: partial.session_tz,
    touch_tolerance_atr: partial.touch_tolerance_atr,
    supportLevel: 'EXACT_PARITY',
  };
}

interface ParsedPineMaps {
  declaredStochSig: Map<number, number>;
  declaredStParams: Map<string, { period: number; mult: number }>;
  declaredBbParams: Map<string, { period: number; mult: number }>;
  declaredSdParams: Map<string, { pivotLen: number; impulseMult: number }>;
  declaredSrParams: Map<string, { windowStr: string; tz: string }>;
}

/**
 * Independently infers a CanonicalConditionSpec strictly from an executable Pine v6 expression
 * (comments and string literals already stripped — never reads IR metadata).
 */
function parsePineConditionExpr(
  id: string,
  side: 'long' | 'short',
  order: number,
  expr: string,
  recentWindow: number,
  maps: ParsedPineMaps,
  tfOverride: 'current' | '1h' | '4h' | '1d' | '1w' = 'current',
): CanonicalConditionSpec | null {
  const { declaredStochSig, declaredStParams, declaredBbParams, declaredSdParams, declaredSrParams } = maps;
  const e = expr.trim();
  let m: RegExpMatchArray | null;

  if ((m = e.match(/^low < ta\.lowest\(low\[1\], (\d+)\) and close > ta\.lowest\(low\[1\], \d+\) and close >= open$/))) {
    return makeParsedCond(id, side, order, { type: 'liquidity_sweep_low', lookback: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^high > ta\.highest\(high\[1\], (\d+)\) and close < ta\.highest\(high\[1\], \d+\) and close <= open$/))) {
    return makeParsedCond(id, side, order, { type: 'liquidity_sweep_high', lookback: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.lowest\(low\[1\], (\d+)\) <= ta\.lowest\(low\[\d+\], \d+\) and close\[1\] <= ta\.highest\(high\[2\], (\d+)\) and close > ta\.highest\(high\[1\], \d+\) and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'choch_bull', lookback: Number(m[2]), min_body_pct: roundNum(Number(m[3]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.highest\(high\[1\], (\d+)\) >= ta\.highest\(high\[\d+\], \d+\) and close\[1\] >= ta\.lowest\(low\[2\], (\d+)\) and close < ta\.lowest\(low\[1\], \d+\) and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'choch_bear', lookback: Number(m[2]), min_body_pct: roundNum(Number(m[3]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^close\[1\] <= ta\.highest\(high\[2\], (\d+)\) and close > ta\.highest\(high\[1\], \d+\) and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'bos_bull', lookback: Number(m[1]), min_body_pct: roundNum(Number(m[2]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^close\[1\] >= ta\.lowest\(low\[2\], (\d+)\) and close < ta\.lowest\(low\[1\], \d+\) and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'bos_bear', lookback: Number(m[1]), min_body_pct: roundNum(Number(m[2]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^not na\(bullFvgTop\) and low <= bullFvgTop - \(bullFvgTop - bullFvgBot\) \* ([\d.]+) and close >= bullFvgBot$/))) {
    return makeParsedCond(id, side, order, { type: 'fvg_retest_bull', entry_pct: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^not na\(bearFvgBot\) and high >= bearFvgBot \+ \(bearFvgTop - bearFvgBot\) \* ([\d.]+) and close <= bearFvgTop$/))) {
    return makeParsedCond(id, side, order, { type: 'fvg_retest_bear', entry_pct: Number(m[1]), recent_window: recentWindow });
  }
  if (e === 'not na(bullObTop) and low <= bullObTop and close >= bullObBot and close >= open') {
    return makeParsedCond(id, side, order, { type: 'order_block_retest_bull', recent_window: recentWindow });
  }
  if (e === 'not na(bearObBot) and high >= bearObBot and close <= bearObTop and close <= open') {
    return makeParsedCond(id, side, order, { type: 'order_block_retest_bear', recent_window: recentWindow });
  }
  if ((m = e.match(/^low <= ta\.lowest\(low\[1\], (\d+)\) \+ atrVal \* 0\.35 and close > ta\.lowest\(low\[1\], \d+\) and close > open$/))) {
    return makeParsedCond(id, side, order, { type: 'sr_level_bounce_bull', lookback: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^high >= ta\.highest\(high\[1\], (\d+)\) - atrVal \* 0\.35 and close < ta\.highest\(high\[1\], \d+\) and close < open$/))) {
    return makeParsedCond(id, side, order, { type: 'sr_level_bounce_bear', lookback: Number(m[1]), recent_window: recentWindow });
  }
  if (e === 'close > open and close[1] < open[1] and close >= open[1] and open <= close[1]') {
    return makeParsedCond(id, side, order, { type: 'engulfing_bull', recent_window: recentWindow });
  }
  if (e === 'close < open and close[1] > open[1] and close <= open[1] and open >= close[1]') {
    return makeParsedCond(id, side, order, { type: 'engulfing_bear', recent_window: recentWindow });
  }
  if ((m = e.match(/^\(math\.min\(open, close\) - low\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and close >= open$/))) {
    return makeParsedCond(id, side, order, { type: 'pin_bar_bull', wick_ratio: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^\(high - math\.max\(open, close\)\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and close <= open$/))) {
    return makeParsedCond(id, side, order, { type: 'pin_bar_bear', wick_ratio: Number(m[1]), recent_window: recentWindow });
  }
  if (e === 'high[1] <= high[2] and low[1] >= low[2] and close > high[2]') {
    return makeParsedCond(id, side, order, { type: 'inside_bar_break_up', recent_window: recentWindow });
  }
  if (e === 'high[1] <= high[2] and low[1] >= low[2] and close < low[2]') {
    return makeParsedCond(id, side, order, { type: 'inside_bar_break_down', recent_window: recentWindow });
  }
  if ((m = e.match(/^close > open and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and \(high - low\) >= atrVal \* 0\.90$/))) {
    return makeParsedCond(id, side, order, { type: 'displacement_candle_bull', min_body_pct: roundNum(Number(m[1]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^close < open and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and \(high - low\) >= atrVal \* 0\.90$/))) {
    return makeParsedCond(id, side, order, { type: 'displacement_candle_bear', min_body_pct: roundNum(Number(m[1]) * 100, 2), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.highest\(high, (\d+)\) > ta\.highest\(high\[\d+\], \d+\) and ta\.lowest\(low, \d+\) >= ta\.lowest\(low\[\d+\], \d+\)$/))) {
    return makeParsedCond(id, side, order, { type: 'trend_structure_bull', lookback: Number(m[1]) * 2, recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.lowest\(low, (\d+)\) < ta\.lowest\(low\[\d+\], \d+\) and ta\.highest\(high, \d+\) <= ta\.highest\(high\[\d+\], \d+\)$/))) {
    return makeParsedCond(id, side, order, { type: 'trend_structure_bear', lookback: Number(m[1]) * 2, recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(ema_(\d+), ema_(\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'ema_cross_up', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(ema_(\d+), ema_(\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'ema_cross_down', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^close > ema_(\d+)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_above_ema', period: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^close < ema_(\d+)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_below_ema', period: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(sma_(\d+), sma_(\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'sma_cross_up', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(sma_(\d+), sma_(\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'sma_cross_down', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^close > sma_(\d+)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_above_sma', period: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^close < sma_(\d+)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_below_sma', period: Number(m[1]), recent_window: recentWindow });
  }
  if (e === 'close > vwapVal') {
    return makeParsedCond(id, side, order, { type: 'price_above_vwap', recent_window: recentWindow });
  }
  if (e === 'close < vwapVal') {
    return makeParsedCond(id, side, order, { type: 'price_below_vwap', recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(rsi_(\d+), (-?[\d.]+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_cross_above', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(rsi_(\d+), (-?[\d.]+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_cross_below', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^rsi_(\d+) > (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_above', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^rsi_(\d+) < (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_below', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(macd_(\d+)_(\d+)_(\d+)_line, macd_\d+_\d+_\d+_sig\)$/))) {
    return makeParsedCond(id, side, order, { type: 'macd_cross_up', fast: Number(m[1]), slow: Number(m[2]), signal: Number(m[3]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(macd_(\d+)_(\d+)_(\d+)_line, macd_\d+_\d+_\d+_sig\)$/))) {
    return makeParsedCond(id, side, order, { type: 'macd_cross_down', fast: Number(m[1]), slow: Number(m[2]), signal: Number(m[3]), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(close, (bb_[\d_]+)_up\)$/))) {
    const p = declaredBbParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'bb_break_up', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(close, (bb_[\d_]+)_lo\)$/))) {
    const p = declaredBbParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'bb_break_down', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^low <= (bb_[\d_]+)_lo and close >= bb_[\d_]+_lo$/))) {
    const p = declaredBbParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'bb_touch_low', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^high >= (bb_[\d_]+)_up and close <= bb_[\d_]+_up$/))) {
    const p = declaredBbParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'bb_touch_high', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^low <= \(ta\.highest\(high\[1\], (\d+)\) - \(ta\.highest\(high\[1\], \d+\) - ta\.lowest\(low\[1\], \d+\)\) \* ([\d.]+)\) and close >= \(ta\.highest\(high\[1\], \d+\) - \(ta\.highest\(high\[1\], \d+\) - ta\.lowest\(low\[1\], \d+\)\) \* ([\d.]+)\) and close >= open$/))) {
    const fibLen = Number(m[1]);
    const hiBand = Number(m[2]);
    const loBand = Number(m[3]);
    return makeParsedCond(id, side, order, { type: 'fib_retracement_bull', lookback: Math.round(fibLen / 2), entry_pct: roundNum((hiBand + loBand) / 2, 3), recent_window: recentWindow });
  }
  if ((m = e.match(/^high >= \(ta\.lowest\(low\[1\], (\d+)\) \+ \(ta\.highest\(high\[1\], \d+\) - ta\.lowest\(low\[1\], \d+\)\) \* ([\d.]+)\) and close <= \(ta\.lowest\(low\[1\], \d+\) \+ \(ta\.highest\(high\[1\], \d+\) - ta\.lowest\(low\[1\], \d+\)\) \* ([\d.]+)\) and close <= open$/))) {
    const fibLen = Number(m[1]);
    const loBand = Number(m[2]);
    const hiBand = Number(m[3]);
    return makeParsedCond(id, side, order, { type: 'fib_retracement_bear', lookback: Math.round(fibLen / 2), entry_pct: roundNum((hiBand + loBand) / 2, 3), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossover\(stoch_(\d+)_(\d+)_k, stoch_\d+_\d+_d\) and stoch_\d+_\d+_k <= (-?[\d.]+)$/))) {
    const kLen = Number(m[1]);
    const dLen = declaredStochSig.get(kLen) ?? Number(m[2]);
    return makeParsedCond(id, side, order, { type: 'stoch_cross_up', period: kLen, signal: dLen, level: roundNum(Number(m[3]) - 25, 4), recent_window: recentWindow });
  }
  if ((m = e.match(/^ta\.crossunder\(stoch_(\d+)_(\d+)_k, stoch_\d+_\d+_d\) and stoch_\d+_\d+_k >= (-?[\d.]+)$/))) {
    const kLen = Number(m[1]);
    const dLen = declaredStochSig.get(kLen) ?? Number(m[2]);
    return makeParsedCond(id, side, order, { type: 'stoch_cross_down', period: kLen, signal: dLen, level: roundNum(Number(m[3]) + 25, 4), recent_window: recentWindow });
  }
  if ((m = e.match(/^stoch_(\d+)_(\d+)_k < (-?[\d.]+)$/))) {
    const kLen = Number(m[1]);
    const dLen = declaredStochSig.get(kLen) ?? Number(m[2]);
    return makeParsedCond(id, side, order, { type: 'stoch_oversold', period: kLen, signal: dLen, level: Number(m[3]), recent_window: recentWindow });
  }
  if ((m = e.match(/^stoch_(\d+)_(\d+)_k > (-?[\d.]+)$/))) {
    const kLen = Number(m[1]);
    const dLen = declaredStochSig.get(kLen) ?? Number(m[2]);
    return makeParsedCond(id, side, order, { type: 'stoch_overbought', period: kLen, signal: dLen, level: Number(m[3]), recent_window: recentWindow });
  }
  if ((m = e.match(/^(st_[\d_]+)_dir < 0$/))) {
    const p = declaredStParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'supertrend_bull', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^(st_[\d_]+)_dir > 0$/))) {
    const p = declaredStParams.get(m[1]);
    if (p) return makeParsedCond(id, side, order, { type: 'supertrend_bear', period: p.period, std: p.mult, recent_window: recentWindow });
  }
  if ((m = e.match(/^volume >= ta\.sma\(volume\[1\], (\d+)\) \* ([\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'volume_spike', period: Number(m[1]), std: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  // Inline stateless expressions inside per-condition HTF helper functions f_<id>() => ...
  if ((m = e.match(/^ta\.crossover\(ta\.ema\(close, (\d+)\), ta\.ema\(close, (\d+)\)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'ema_cross_up', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.crossunder\(ta\.ema\(close, (\d+)\), ta\.ema\(close, (\d+)\)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'ema_cross_down', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close > ta\.ema\(close, (\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_above_ema', period: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close < ta\.ema\(close, (\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_below_ema', period: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.crossover\(ta\.sma\(close, (\d+)\), ta\.sma\(close, (\d+)\)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'sma_cross_up', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.crossunder\(ta\.sma\(close, (\d+)\), ta\.sma\(close, (\d+)\)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'sma_cross_down', fast: Number(m[1]), slow: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close > ta\.sma\(close, (\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_above_sma', period: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close < ta\.sma\(close, (\d+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'price_below_sma', period: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if (e === 'close > ta.vwap(hlc3)') {
    return makeParsedCond(id, side, order, { type: 'price_above_vwap', recent_window: recentWindow, tf: tfOverride });
  }
  if (e === 'close < ta.vwap(hlc3)') {
    return makeParsedCond(id, side, order, { type: 'price_below_vwap', recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.crossover\(ta\.rsi\(close, (\d+)\), (-?[\d.]+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_cross_above', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.crossunder\(ta\.rsi\(close, (\d+)\), (-?[\d.]+)\)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_cross_below', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.rsi\(close, (\d+)\) > (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_above', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.rsi\(close, (\d+)\) < (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'rsi_below', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^low <= ta\.lowest\(low\[1\], (\d+)\) \+ ta\.atr\(14\) \* 0\.35 and close > ta\.lowest\(low\[1\], \d+\) and close > open$/))) {
    return makeParsedCond(id, side, order, { type: 'sr_level_bounce_bull', lookback: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^high >= ta\.highest\(high\[1\], (\d+)\) - ta\.atr\(14\) \* 0\.35 and close < ta\.highest\(high\[1\], \d+\) and close < open$/))) {
    return makeParsedCond(id, side, order, { type: 'sr_level_bounce_bear', lookback: Number(m[1]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close > open and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and \(high - low\) >= ta\.atr\(14\) \* 0\.90$/))) {
    return makeParsedCond(id, side, order, { type: 'displacement_candle_bull', min_body_pct: roundNum(Number(m[1]) * 100, 2), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^close < open and math\.abs\(close - open\) >= math\.max\(syminfo\.mintick, high - low\) \* ([\d.]+) and \(high - low\) >= ta\.atr\(14\) \* 0\.90$/))) {
    return makeParsedCond(id, side, order, { type: 'displacement_candle_bear', min_body_pct: roundNum(Number(m[1]) * 100, 2), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.sma\(ta\.stoch\(close, high, low, (\d+)\), 3\) < (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'stoch_oversold', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  if ((m = e.match(/^ta\.sma\(ta\.stoch\(close, high, low, (\d+)\), 3\) > (-?[\d.]+)$/))) {
    return makeParsedCond(id, side, order, { type: 'stoch_overbought', period: Number(m[1]), level: Number(m[2]), recent_window: recentWindow, tf: tfOverride });
  }
  // Supply & Demand zone touches
  if ((m = e.match(/^not na\((\w+)\)(?:\s+and\s+)low <= \w+ \+ atrVal \* ([\d.]+) and close >= (\w+) and close >= open$/))) {
    const topVar = m[1];
    const tol = Number(m[2]);
    if (topVar === 'bullObTop') {
      return makeParsedCond(id, side, order, { type: 'demand_zone_touch', zone_source: 'order_block', touch_tolerance_atr: tol, recent_window: recentWindow });
    }
    if (topVar === 'bullFvgTop') {
      return makeParsedCond(id, side, order, { type: 'demand_zone_touch', zone_source: 'fvg', touch_tolerance_atr: tol, recent_window: recentWindow });
    }
    const prefix = topVar.replace(/_demandTop$/, '');
    const sd = declaredSdParams.get(prefix);
    if (sd) {
      return makeParsedCond(id, side, order, { type: 'demand_zone_touch', zone_source: 'pivot_base', pivot_len: sd.pivotLen, impulse_atr_mult: sd.impulseMult, touch_tolerance_atr: tol, recent_window: recentWindow });
    }
  }
  if ((m = e.match(/^not na\((\w+)\)(?:\s+and\s+)high >= \w+ - atrVal \* ([\d.]+) and close <= (\w+) and close <= open$/))) {
    const botVar = m[1];
    const tol = Number(m[2]);
    if (botVar === 'bearObBot') {
      return makeParsedCond(id, side, order, { type: 'supply_zone_touch', zone_source: 'order_block', touch_tolerance_atr: tol, recent_window: recentWindow });
    }
    if (botVar === 'bearFvgBot') {
      return makeParsedCond(id, side, order, { type: 'supply_zone_touch', zone_source: 'fvg', touch_tolerance_atr: tol, recent_window: recentWindow });
    }
    const prefix = botVar.replace(/_supplyBot$/, '');
    const sd = declaredSdParams.get(prefix);
    if (sd) {
      return makeParsedCond(id, side, order, { type: 'supply_zone_touch', zone_source: 'pivot_base', pivot_len: sd.pivotLen, impulse_atr_mult: sd.impulseMult, touch_tolerance_atr: tol, recent_window: recentWindow });
    }
  }
  // Causal 2-pivot trendlines
  if ((m = e.match(/^not na\(tl_(\d+)_bullProj\) and low <= tl_\d+_bullProj \+ atrVal \* ([\d.]+) and close > tl_\d+_bullProj and close >= open$/))) {
    return makeParsedCond(id, side, order, { type: 'trendline_bounce_bull', pivot_len: Number(m[1]), touch_tolerance_atr: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^not na\(tl_(\d+)_bearProj\) and high >= tl_\d+_bearProj - atrVal \* ([\d.]+) and close < tl_\d+_bearProj and close <= open$/))) {
    return makeParsedCond(id, side, order, { type: 'trendline_bounce_bear', pivot_len: Number(m[1]), touch_tolerance_atr: Number(m[2]), recent_window: recentWindow });
  }
  if ((m = e.match(/^not na\(tl_(\d+)_bearProj\) and not na\(tl_\d+_bearProj\[1\]\) and close\[1\] <= tl_\d+_bearProj\[1\] and close > tl_\d+_bearProj$/))) {
    return makeParsedCond(id, side, order, { type: 'trendline_break_up', pivot_len: Number(m[1]), recent_window: recentWindow });
  }
  if ((m = e.match(/^not na\(tl_(\d+)_bullProj\) and not na\(tl_\d+_bullProj\[1\]\) and close\[1\] >= tl_\d+_bullProj\[1\] and close < tl_\d+_bullProj$/))) {
    return makeParsedCond(id, side, order, { type: 'trendline_break_down', pivot_len: Number(m[1]), recent_window: recentWindow });
  }
  // Timezone-anchored session ranges & sweeps
  if ((m = e.match(/^not (sr_\w+)_inSess and not na\(\1_prevHi\) and close\[1\] <= \1_prevHi and close > \1_prevHi$/))) {
    const sr = declaredSrParams.get(m[1]);
    if (sr) return makeParsedCond(id, side, order, { type: 'session_range_break_up', session_window: sr.windowStr, session_tz: sr.tz, recent_window: recentWindow });
  }
  if ((m = e.match(/^not (sr_\w+)_inSess and not na\(\1_prevLo\) and close\[1\] >= \1_prevLo and close < \1_prevLo$/))) {
    const sr = declaredSrParams.get(m[1]);
    if (sr) return makeParsedCond(id, side, order, { type: 'session_range_break_down', session_window: sr.windowStr, session_tz: sr.tz, recent_window: recentWindow });
  }
  if ((m = e.match(/^not (sr_\w+)_inSess and not na\(\1_prevHi\) and high > \1_prevHi and close < \1_prevHi and close <= open$/))) {
    const sr = declaredSrParams.get(m[1]);
    if (sr) return makeParsedCond(id, side, order, { type: 'session_high_sweep', session_window: sr.windowStr, session_tz: sr.tz, recent_window: recentWindow });
  }
  if ((m = e.match(/^not (sr_\w+)_inSess and not na\(\1_prevLo\) and low < \1_prevLo and close > \1_prevLo and close >= open$/))) {
    const sr = declaredSrParams.get(m[1]);
    if (sr) return makeParsedCond(id, side, order, { type: 'session_low_sweep', session_window: sr.windowStr, session_tz: sr.tz, recent_window: recentWindow });
  }
  return null;
}

/**
 * Standalone Pine Script v6 parser that reads ONLY the actual Pine code (no IR shortcuts).
 */
export function parseExecutablePineV6(pineCode: string): ParsedPineProgram {
  const { codeOnly, codeWithoutComments, lines } = stripPineCommentsAndStrings(pineCode);
  const errors: string[] = [];

  const versionMatch = pineCode.match(/^\s*\/\/@version=(\d+)/m);
  const pineVersion = versionMatch ? Number(versionMatch[1]) : null;
  if (pineVersion !== 6) errors.push(`Expected //@version=6, got ${pineVersion ?? 'none'}.`);

  const stratMatch = codeWithoutComments.match(/^\s*strategy\s*\(([\s\S]*?)\)\s*$/m);
  if (!stratMatch) {
    errors.push('No executable strategy(...) declaration found in Pine code.');
  }
  const hdr = stratMatch?.[1] ?? '';
  const fillMode: 'signal_close' | 'next_bar_open' = /process_orders_on_close\s*=\s*false/.test(hdr)
    ? 'next_bar_open'
    : 'signal_close';
  const commMatch = hdr.match(/\bcommission_value\s*=\s*(\d+(?:\.\d+)?)/);
  const commissionPct = commMatch ? Number(commMatch[1]) : 0;
  const slipMatch = hdr.match(/\bslippage\s*=\s*(\d+)/);
  const slippageBps = slipMatch ? Number(slipMatch[1]) : 0;

  const sizingModeMatch = codeWithoutComments.match(/\bsizingMode\s*=\s*input\.string\s*\(\s*["'](fixed_risk_pct|percent_of_equity)["']/);
  const positionSizingMode: 'fixed_risk_pct' | 'percent_of_equity' =
    sizingModeMatch?.[1] === 'percent_of_equity' ? 'percent_of_equity' : 'fixed_risk_pct';
  const parseInputFloat = (name: string, fallback: number): number => {
    const m = codeWithoutComments.match(new RegExp(`\\b${name}\\s*=\\s*input\\.float\\s*\\(\\s*(-?\\d+(?:\\.\\d+)?(?:e-?\\d+)?)`, 'i'));
    return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : fallback;
  };
  const riskPerTradePct = parseInputFloat('riskPerTrade', 1.0);
  const pointValue = parseInputFloat('pointValue', 1);
  const qtyStep = parseInputFloat('qtyStep', 0.0001);
  const minQty = parseInputFloat('minQty', 0.0001);
  const maxLeverage = parseInputFloat('maxLeverage', 100);
  const includeCostsMatch = codeWithoutComments.match(/\bincludeCostsInRisk\s*=\s*input\.bool\s*\(\s*(true|false)/);
  const includeCostsInRisk = includeCostsMatch ? includeCostsMatch[1] === 'true' : false;

  const confirmMatch = codeWithoutComments.match(/confirmOnClose\s*=\s*input\.bool\s*\(\s*(true|false)/);
  const confirmOnClose = confirmMatch ? confirmMatch[1] === 'true' : true;
  const seqMaxMatch = codeWithoutComments.match(/seqMaxBars\s*=\s*input\.int\s*\(\s*(\d+)/);
  const seqMaxBars = seqMaxMatch ? Number(seqMaxMatch[1]) : 40;

  const sessionFilter: TradingSessionId[] = [];
  const inSessLine = lines.find((l) => /^\s*inSession\s*=/.test(l)) ?? '';
  const inSessRaw = codeWithoutComments.match(/^\s*inSession\s*=\s*(.+)$/m)?.[1] ?? '';
  void inSessLine;
  if (/Asia\/Tokyo/.test(inSessRaw)) sessionFilter.push('asian');
  if (/Europe\/London/.test(inSessRaw)) sessionFilter.push('london');
  if (/America\/New_York/.test(inSessRaw)) sessionFilter.push('new_york');

  let htfTimeframe: '1h' | '4h' | '1d' | '1w' | undefined;
  const htfMatch = codeWithoutComments.match(/htfTf\s*=\s*input\.timeframe\s*\(\s*["']([^"']+)["']/);
  if (htfMatch) {
    htfTimeframe = REVERSE_TF_MAP[htfMatch[1]];
    if (!htfTimeframe) errors.push(`Unsupported htfTf "${htfMatch[1]}" parsed from Pine code.`);
  }

  // Parse declared multi-param indicator keys from actual code
  const declaredBbParams = new Map<string, { period: number; mult: number }>();
  for (const m of codeOnly.matchAll(/\[\s*\w+,\s*(bb_[\d_]+)_up,\s*bb_[\d_]+_lo\s*\]\s*=\s*ta\.bb\s*\(\s*close,\s*(\d+),\s*(\d+(?:\.\d+)?)\s*\)/g)) {
    declaredBbParams.set(m[1], { period: Number(m[2]), mult: Number(m[3]) });
  }
  const declaredStParams = new Map<string, { period: number; mult: number }>();
  for (const m of codeOnly.matchAll(/\[\s*(st_[\d_]+)_line,\s*st_[\d_]+_dir\s*\]\s*=\s*ta\.supertrend\s*\(\s*(\d+(?:\.\d+)?),\s*(\d+)\s*\)/g)) {
    declaredStParams.set(m[1], { period: Number(m[3]), mult: Number(m[2]) });
  }
  const declaredStochSig = new Map<number, number>();
  for (const m of codeOnly.matchAll(/stoch_(\d+)_(\d+)_d\s*=\s*ta\.sma\(\s*stoch_\d+_\d+_k,\s*(\d+)\s*\)/g)) {
    declaredStochSig.set(Number(m[1]), Number(m[3]));
  }
  const declaredSdParams = new Map<string, { pivotLen: number; impulseMult: number }>();
  for (const m of codeOnly.matchAll(/^(sd_\d+_[\d_]+)_pivLo\s*=\s*ta\.pivotlow\(\s*low,\s*(\d+),\s*\d+\s*\)/gm)) {
    const prefix = m[1];
    const pivotLen = Number(m[2]);
    const impMatch = codeOnly.match(new RegExp(`not na\\(${prefix}_pivLo\\) and \\(close - ${prefix}_pivLo\\) >= atrVal \\* ([\\d.]+)`));
    if (impMatch) {
      declaredSdParams.set(prefix, { pivotLen, impulseMult: Number(impMatch[1]) });
    }
  }
  const declaredSrParams = new Map<string, { windowStr: string; tz: string }>();
  for (const m of codeWithoutComments.matchAll(/^(sr_\w+)_inSess\s*=\s*not na\(time\(timeframe\.period,\s*["'](\d{4}-\d{4})["'],\s*["']([^"']+)["']\)\)/gm)) {
    declaredSrParams.set(m[1], { windowStr: m[2], tz: m[3] });
  }

  // Parse inline per-condition HTF helper functions: `f_longCond_1() =>\n    <expr>`
  const htfFnBody = new Map<string, string>();
  const noCommentLines = codeWithoutComments.split('\n');
  for (let i = 0; i < noCommentLines.length - 1; i++) {
    const fm = noCommentLines[i].match(/^f_((?:long|short)Cond_\d+)\(\)\s*=>\s*$/);
    if (fm) {
      htfFnBody.set(fm[1], noCommentLines[i + 1].trim());
    }
  }

  const maps: ParsedPineMaps = {
    declaredStochSig,
    declaredStParams,
    declaredBbParams,
    declaredSdParams,
    declaredSrParams,
  };

  // Parse recent_window from `longCond_i = ...`
  const winMap = new Map<string, number>();
  for (const m of codeOnly.matchAll(/^\s*((?:long|short)Cond_\d+)\s*=\s*ta\.barssince\(\1_raw\)\s*<\s*(\d+)\s*$/gm)) {
    winMap.set(m[1], Number(m[2]));
  }

  const longConditions: CanonicalConditionSpec[] = [];
  const shortConditions: CanonicalConditionSpec[] = [];
  for (const m of codeWithoutComments.matchAll(/^\s*((long|short)Cond_(\d+))_raw\s*=\s*(.+?)\s*$/gm)) {
    const id = m[1];
    const side = m[2] as 'long' | 'short';
    const order = Number(m[3]);
    const expr = m[4].trim();
    const win = winMap.get(id) ?? 1;

    let parsed: CanonicalConditionSpec | null = null;
    const secMatch = expr.match(/^request\.security\(\s*syminfo\.tickerid,\s*["']([^"']+)["'],\s*f_((?:long|short)Cond_\d+)\(\)\[1\],\s*lookahead\s*=\s*barmerge\.lookahead_off\s*\)$/);
    if (secMatch) {
      const tf = REVERSE_TF_MAP[secMatch[1]];
      const body = htfFnBody.get(secMatch[2]);
      if (!tf || !body) {
        errors.push(`Could not resolve per-condition HTF ${id}: tf="${secMatch[1]}", body="${body ?? 'missing'}".`);
      } else {
        parsed = parsePineConditionExpr(id, side, order, body, win, maps, tf);
      }
    } else {
      parsed = parsePineConditionExpr(id, side, order, expr, win, maps, 'current');
    }

    if (!parsed) {
      errors.push(`Could not parse executable Pine expression for ${id}_raw: ${expr}`);
    } else if (side === 'long') {
      longConditions.push(parsed);
    } else {
      shortConditions.push(parsed);
    }
  }
  longConditions.sort((a, b) => a.order - b.order);
  shortConditions.sort((a, b) => a.order - b.order);

  const hasSeq = /\bvar\s+int\s+(?:long|short)StepBar_\d+\s*=\s*na\b/.test(codeOnly);
  const executionMode: 'all_conditions' | 'ordered_sequence' = hasSeq ? 'ordered_sequence' : 'all_conditions';

  const inferZoneSourceFromVar = (v: string): 'pivot_base' | 'order_block' | 'fvg' => {
    if (v.startsWith('bullOb') || v.startsWith('bearOb')) return 'order_block';
    if (v.startsWith('bullFvg') || v.startsWith('bearFvg')) return 'fvg';
    return 'pivot_base';
  };

  // Parse SL formula strictly from rawSl assignment
  const rawSlMatch = codeOnly.match(/^\s*rawSl\s*=\s*(.+?)\s*$/m)?.[1]?.trim() ?? '';
  let stopLoss: CanonicalStopLossSpec = {
    mode: 'atr_multiple',
    value: 1.5,
    lookback: 10,
    description: 'Parsed SL',
    source_citation: 'PARSED_FROM_PINE',
    supportLevel: 'EXACT_PARITY',
  };
  let sm: RegExpMatchArray | null;
  if ((sm = rawSlMatch.match(/^(?:low|high)\[1\]\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    stopLoss = { ...stopLoss, mode: 'prev_candle', value: Number(sm[1]) };
  } else if ((sm = rawSlMatch.match(/^close\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    stopLoss = { ...stopLoss, mode: 'atr_multiple', value: Number(sm[1]) };
  } else if ((sm = rawSlMatch.match(/^close\s*\*\s*\(1\s*[+-]\s*([\d.]+)\)$/))) {
    stopLoss = { ...stopLoss, mode: 'fixed_pct', value: roundNum(Number(sm[1]) * 100, 4) };
  } else if ((sm = rawSlMatch.match(/^nz\(lastAnchor(?:Low|High), (?:low|high)\)\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    stopLoss = { ...stopLoss, mode: 'sweep_wick', value: Number(sm[1]) };
  } else if ((sm = rawSlMatch.match(/^nz\((\w+), (?:low|high)\)\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    stopLoss = {
      ...stopLoss,
      mode: 'zone_edge',
      zone_source: inferZoneSourceFromVar(sm[1]),
      zone_buffer_atr: Number(sm[2]),
      value: Number(sm[2]),
    };
  } else if ((sm = rawSlMatch.match(/^math\.(?:min|max)\((?:low|high), ta\.(?:lowest|highest)\((?:low|high)\[1\], (\d+)\)\)\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    stopLoss = { ...stopLoss, mode: 'swing_low_high', lookback: Number(sm[1]), value: Number(sm[2]) };
  } else if (rawSlMatch) {
    errors.push(`Unrecognized rawSl formula in Pine code: ${rawSlMatch}`);
  }

  // Parse TP formula strictly from tp assignment
  const tpMatch = codeOnly.match(/^\s*tp\s*=\s*(.+?)\s*$/m)?.[1]?.trim() ?? '';
  let takeProfit: CanonicalTakeProfitSpec = {
    mode: 'fixed_rr',
    value: 2.0,
    description: 'Parsed TP',
    source_citation: 'PARSED_FROM_PINE',
    supportLevel: 'EXACT_PARITY',
  };
  let tm: RegExpMatchArray | null;
  if ((tm = tpMatch.match(/^close\s*[+-]\s*atrVal\s*\*\s*([\d.]+)$/))) {
    takeProfit = { ...takeProfit, mode: 'atr_multiple', value: Number(tm[1]) };
  } else if ((tm = tpMatch.match(/^close\s*\*\s*\(1\s*[+-]\s*([\d.]+)\)$/))) {
    takeProfit = { ...takeProfit, mode: 'fixed_pct', value: roundNum(Number(tm[1]) * 100, 4) };
  } else if ((tm = tpMatch.match(/^math\.(?:max|min)\(ta\.(?:highest|lowest)\((?:high|low)\[1\], 30\), close\s*[+-]\s*riskDist\s*\*\s*([\d.]+)\)$/))) {
    takeProfit = { ...takeProfit, mode: 'opposing_swing', value: Number(tm[1]) };
  } else if ((tm = tpMatch.match(/^math\.(?:max|min)\(nz\((sr_\w+)_prev(?:Hi|Lo), close\s*[+-]\s*riskDist\s*\*\s*[\d.]+\), close\s*[+-]\s*riskDist\s*\*\s*([\d.]+)\)$/))) {
    const sr = declaredSrParams.get(tm[1]);
    takeProfit = {
      ...takeProfit,
      mode: 'session_extreme',
      session_window: sr?.windowStr,
      session_tz: sr?.tz,
      value: Number(tm[2]),
    };
  } else if ((tm = tpMatch.match(/^math\.(?:max|min)\(nz\((\w+), close\s*[+-]\s*riskDist\s*\*\s*[\d.]+\), close\s*[+-]\s*riskDist\s*\*\s*([\d.]+)\)$/))) {
    takeProfit = {
      ...takeProfit,
      mode: 'opposing_zone',
      zone_source: inferZoneSourceFromVar(tm[1]),
      value: Number(tm[2]),
    };
  } else if ((tm = tpMatch.match(/^close\s*[+-]\s*riskDist\s*\*\s*([\d.]+)$/))) {
    takeProfit = { ...takeProfit, mode: 'fixed_rr', value: Number(tm[1]) };
  } else if (tpMatch) {
    errors.push(`Unrecognized tp formula in Pine code: ${tpMatch}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    pineVersion,
    fillMode,
    commissionPct,
    slippageBps,
    positionSizingMode,
    riskPerTradePct,
    pointValue,
    qtyStep,
    minQty,
    maxLeverage,
    includeCostsInRisk,
    confirmOnClose,
    seqMaxBars,
    executionMode,
    sessionFilter,
    htfTimeframe,
    longConditions,
    shortConditions,
    stopLoss,
    takeProfit,
  };
}

function getParsedZoneBounds(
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
  const sdCond = allConds.find((c) => c.zone_source === 'pivot_base' && c.pivot_len && c.impulse_atr_mult);
  if (sdCond && sdCond.pivot_len && sdCond.impulse_atr_mult) {
    const z = series.sdZones.get(`${sdCond.pivot_len}_${sdCond.impulse_atr_mult}`);
    if (z) {
      return side === 'LONG'
        ? { top: z.demandTop[i], bot: z.demandBot[i] }
        : { top: z.supplyTop[i], bot: z.supplyBot[i] };
    }
  }
  return { top: null, bot: null };
}

function computeSlTpFromParsed(
  series: CanonicalPrecomputedSeries,
  allConds: CanonicalConditionSpec[],
  sl: CanonicalStopLossSpec,
  tp: CanonicalTakeProfitSpec,
  mintick: number,
  side: 'LONG' | 'SHORT',
  i: number,
  entryPrice: number,
  lastAnchorLow: number | null,
  lastAnchorHigh: number | null,
): { stopLoss: number; takeProfit: number } | null {
  const atr = series.atr14[i];
  if (atr === null || !Number.isFinite(atr) || atr <= 0) return null;

  let rawSl: number;
  if (sl.mode === 'prev_candle') {
    const prevL = i > 0 ? series.lows[i - 1] : series.lows[i];
    const prevH = i > 0 ? series.highs[i - 1] : series.highs[i];
    rawSl = side === 'LONG' ? prevL - atr * sl.value : prevH + atr * sl.value;
  } else if (sl.mode === 'atr_multiple') {
    rawSl = side === 'LONG' ? entryPrice - atr * sl.value : entryPrice + atr * sl.value;
  } else if (sl.mode === 'fixed_pct') {
    rawSl = side === 'LONG' ? entryPrice * (1 - sl.value / 100) : entryPrice * (1 + sl.value / 100);
  } else if (sl.mode === 'sweep_wick') {
    const anc = side === 'LONG' ? (lastAnchorLow ?? series.lows[i]) : (lastAnchorHigh ?? series.highs[i]);
    rawSl = side === 'LONG' ? anc - atr * sl.value : anc + atr * sl.value;
  } else if (sl.mode === 'zone_edge') {
    const buf = atr * (sl.zone_buffer_atr ?? sl.value);
    const bounds = getParsedZoneBounds(series, sl.zone_source, allConds, side, i);
    rawSl = side === 'LONG' ? (bounds.bot ?? series.lows[i]) - buf : (bounds.top ?? series.highs[i]) + buf;
  } else {
    let lo = Infinity;
    let hi = -Infinity;
    const start = i - sl.lookback;
    if (start >= 0) {
      for (let j = start; j <= i - 1; j++) {
        if (series.lows[j] < lo) lo = series.lows[j];
        if (series.highs[j] > hi) hi = series.highs[j];
      }
    }
    const prevLo = Number.isFinite(lo) ? lo : series.lows[i];
    const prevHi = Number.isFinite(hi) ? hi : series.highs[i];
    rawSl =
      side === 'LONG'
        ? Math.min(series.lows[i], prevLo) - atr * sl.value
        : Math.max(series.highs[i], prevHi) + atr * sl.value;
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
    let hi30 = -Infinity;
    let lo30 = Infinity;
    if (i - 30 >= 0) {
      for (let j = i - 30; j <= i - 1; j++) {
        if (series.highs[j] > hi30) hi30 = series.highs[j];
        if (series.lows[j] < lo30) lo30 = series.lows[j];
      }
    }
    takeProfit =
      side === 'LONG'
        ? Math.max(Number.isFinite(hi30) ? hi30 : entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(Number.isFinite(lo30) ? lo30 : entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else if (tp.mode === 'opposing_zone') {
    const opp = getParsedZoneBounds(series, tp.zone_source, allConds, side === 'LONG' ? 'SHORT' : 'LONG', i);
    takeProfit =
      side === 'LONG'
        ? Math.max(opp.bot ?? entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(opp.top ?? entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else if (tp.mode === 'session_extreme') {
    const sr =
      tp.session_window && tp.session_tz
        ? series.sessionRanges.get(`${tp.session_window}@${tp.session_tz}`)
        : undefined;
    takeProfit =
      side === 'LONG'
        ? Math.max(sr?.prevSessHigh[i] ?? entryPrice + riskDist * tp.value, entryPrice + riskDist * tp.value)
        : Math.min(sr?.prevSessLow[i] ?? entryPrice - riskDist * tp.value, entryPrice - riskDist * tp.value);
  } else {
    takeProfit = side === 'LONG' ? entryPrice + riskDist * tp.value : entryPrice - riskDist * tp.value;
  }

  return { stopLoss, takeProfit };
}

/**
 * Executes an independently parsed Pine Script v6 program causally on OHLCV bars.
 */
export function evaluateParsedPineSignals(
  bars: OHLCVBar[],
  program: ParsedPineProgram,
  mintick: number,
): Map<number, { side: 'LONG' | 'SHORT'; stopLoss: number; takeProfit: number; reason: string }> {
  const out = new Map<number, { side: 'LONG' | 'SHORT'; stopLoss: number; takeProfit: number; reason: string }>();
  if (!program.ok || bars.length === 0) return out;

  const allConds = [...program.longConditions, ...program.shortConditions];
  const series = precomputeCanonicalSeries(bars, allConds, program.htfTimeframe, {
    stopLoss: program.stopLoss,
    takeProfit: program.takeProfit,
  });

  const isOrdered = program.executionMode === 'ordered_sequence';
  const longLastRaw = new Array<number | null>(program.longConditions.length).fill(null);
  const shortLastRaw = new Array<number | null>(program.shortConditions.length).fill(null);
  const longStepBar = new Array<number | null>(program.longConditions.length).fill(null);
  const shortStepBar = new Array<number | null>(program.shortConditions.length).fill(null);
  let lastAnchorLow: number | null = null;
  let lastAnchorHigh: number | null = null;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const inSession = isBarInSessionFilter(bar.time, program.sessionFilter);
    const htfBullBias =
      !program.htfTimeframe ||
      (series.htf?.prevClose[i] !== null &&
        series.htf?.prevOpen[i] !== null &&
        series.htf!.prevClose[i]! >= series.htf!.prevOpen[i]!);
    const htfBearBias =
      !program.htfTimeframe ||
      (series.htf?.prevClose[i] !== null &&
        series.htf?.prevOpen[i] !== null &&
        series.htf!.prevClose[i]! <= series.htf!.prevOpen[i]!);

    const longRawNow = program.longConditions.map((cond, idx) => {
      const ok = evaluateCanonicalConditionRaw(series, cond, i, mintick);
      if (ok) {
        longLastRaw[idx] = i;
        longStepBar[idx] = i;
        lastAnchorLow = bar.low;
      }
      return ok;
    });
    const shortRawNow = program.shortConditions.map((cond, idx) => {
      const ok = evaluateCanonicalConditionRaw(series, cond, i, mintick);
      if (ok) {
        shortLastRaw[idx] = i;
        shortStepBar[idx] = i;
        lastAnchorHigh = bar.high;
      }
      return ok;
    });

    if (series.atr14[i] === null) continue;

    const sideTriggered = (
      conds: CanonicalConditionSpec[],
      rawNow: boolean[],
      lastRaw: Array<number | null>,
      stepBar: Array<number | null>,
      htfOk: boolean,
    ): boolean => {
      if (conds.length === 0 || !inSession || !htfOk) return false;
      if (!isOrdered || conds.length <= 1) {
        for (let k = 0; k < conds.length; k++) {
          const w = conds[k].recent_window;
          const ok = w > 1 ? lastRaw[k] !== null && i - lastRaw[k]! < w : rawNow[k];
          if (!ok) return false;
        }
        return true;
      }
      if (!rawNow[conds.length - 1]) return false;
      for (let k = 1; k < stepBar.length; k++) {
        if (stepBar[k - 1] === null || stepBar[k] === null || stepBar[k - 1]! > stepBar[k]!) return false;
      }
      return stepBar[0] !== null && i - stepBar[0]! <= program.seqMaxBars;
    };

    const longOk = sideTriggered(program.longConditions, longRawNow, longLastRaw, longStepBar, htfBullBias);
    const shortOk =
      !longOk &&
      sideTriggered(program.shortConditions, shortRawNow, shortLastRaw, shortStepBar, htfBearBias);

    if (longOk || shortOk) {
      const side: 'LONG' | 'SHORT' = longOk ? 'LONG' : 'SHORT';
      const levels = computeSlTpFromParsed(
        series,
        allConds,
        program.stopLoss,
        program.takeProfit,
        mintick,
        side,
        i,
        bar.close,
        lastAnchorLow,
        lastAnchorHigh,
      );
      if (!levels) continue;
      out.set(i, {
        side,
        stopLoss: levels.stopLoss,
        takeProfit: levels.takeProfit,
        reason: (longOk ? program.longConditions : program.shortConditions).map((c) => c.type).join(' + '),
      });
    }
  }
  return out;
}

function toMetricsSnapshot(
  trades: BacktestTrade[],
  finalEquity: number,
  totalReturnPct: number,
  winRate: number,
  profitFactor: number,
  maxDrawdownPct: number,
  totalCommission: number,
): ParityMetricsSnapshot {
  const winningTrades = trades.filter((t) => t.pnl > 0).length;
  return {
    tradeCount: trades.length,
    winningTrades,
    losingTrades: trades.length - winningTrades,
    finalEquity,
    totalReturnPct,
    winRate,
    profitFactor,
    maxDrawdownPct,
    totalCommission,
  };
}

const EMPTY_METRICS: ParityMetricsSnapshot = {
  tradeCount: 0,
  winningTrades: 0,
  losingTrades: 0,
  finalEquity: 0,
  totalReturnPct: 0,
  winRate: 0,
  profitFactor: 0,
  maxDrawdownPct: 0,
  totalCommission: 0,
};

/**
 * Runs 3-way deterministic parity verification:
 *   Path A: Canonical IR backtester (`executeCanonicalBacktest`)
 *   Path B: Independently parsed executable Pine Script v6 (`parseExecutablePineV6` -> `evaluateParsedPineSignals`)
 *   Path C: Live Replay (`evaluateStrategyOnVisibleBars` prefix check across triggered bars)
 * Plus real future-mutation causality verification.
 */
export function runDeterministicParityTest(
  strategy: TradingStrategy,
  pineCode: string,
  bars: OHLCVBar[],
  symbol: string,
  timeframe: Timeframe,
  options?: {
    assumptions?: Partial<ExecutionAssumptions>;
    tolerances?: Partial<ParityTolerances>;
  },
): StrategyParityReport {
  const ir = buildCanonicalStrategyIR(strategy, { assumptions: options?.assumptions });
  const codeFingerprint = computeCodeFingerprint(pineCode);
  const tolerances: ParityTolerances = {
    priceTolerance: options?.tolerances?.priceTolerance ?? ir.assumptions.mintick * 2,
    qtyTolerance: options?.tolerances?.qtyTolerance ?? 0.001,
    equityTolerance: options?.tolerances?.equityTolerance ?? 0.05,
    pctTolerance: options?.tolerances?.pctTolerance ?? 0.02,
  };
  const disclaimer =
    'Parity verified deterministically between Canonical IR, independently parsed executable Pine Script v6, and internal live replay. NOT independently verified against live TradingView Strategy Tester output.';

  if (ir.blocked) {
    return {
      parityVersion: PARITY_EVALUATOR_VERSION,
      testedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      symbol,
      timeframe,
      barsEvaluated: bars.length,
      assumptions: ir.assumptions,
      tolerances,
      status: 'BLOCKED',
      passed: false,
      tradingViewVerified: false,
      tradingViewDisclaimer: disclaimer,
      canonicalMetrics: { ...EMPTY_METRICS, finalEquity: ir.assumptions.initialCapital },
      pineMetrics: { ...EMPTY_METRICS, finalEquity: ir.assumptions.initialCapital },
      replaySignalsCompared: 0,
      replayMismatches: 0,
      causalityTest: { passed: false, testedIndices: 0, futureMutationMismatches: 0, detail: 'Blocked by Canonical IR gate.' },
      discrepancies: [],
      blockedReasons: ir.blockedReasons,
      summary: `BLOCKED: ${ir.blockedReasons[0] || 'Canonical IR validation failed.'}`,
    };
  }

  const discrepancies: ParityDiscrepancy[] = [];

  // Path 0: Independent Code-to-Spec Audit
  const audit = auditPineScriptAgainstIR(pineCode, ir);
  if (!audit.passed) {
    for (const f of audit.findings.filter((x) => x.severity === 'CRITICAL' || x.severity === 'ERROR')) {
      discrepancies.push({
        type: 'metric_mismatch',
        field: `audit:${f.ruleRef}`,
        canonicalValue: f.expected ?? 'IR compliant',
        pineValue: f.actual ?? f.message,
        detail: f.message,
      });
    }
  }

  // Path A: Canonical IR Backtest
  const canonicalBt = executeCanonicalBacktest(bars, ir, symbol);
  const canonicalMetrics = toMetricsSnapshot(
    canonicalBt.trades,
    canonicalBt.finalEquity,
    canonicalBt.totalReturnPct,
    canonicalBt.winRate,
    canonicalBt.profitFactor,
    canonicalBt.maxDrawdownPct,
    canonicalBt.totalCommission ?? 0,
  );

  // Path B: Independent Parsed Pine v6 Execution
  const parsedPine = parseExecutablePineV6(pineCode);
  if (!parsedPine.ok) {
    for (const err of parsedPine.errors) {
      discrepancies.push({
        type: 'metric_mismatch',
        field: 'pine_parse',
        canonicalValue: 'valid canonical Pine v6',
        pineValue: err,
        detail: err,
      });
    }
    return {
      parityVersion: PARITY_EVALUATOR_VERSION,
      testedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      symbol,
      timeframe,
      barsEvaluated: bars.length,
      assumptions: ir.assumptions,
      tolerances,
      status: 'FAILED',
      passed: false,
      tradingViewVerified: false,
      tradingViewDisclaimer: disclaimer,
      canonicalMetrics,
      pineMetrics: { ...EMPTY_METRICS, finalEquity: ir.assumptions.initialCapital },
      replaySignalsCompared: 0,
      replayMismatches: 0,
      causalityTest: { passed: false, testedIndices: 0, futureMutationMismatches: 0, detail: 'Skipped due to Pine parse failure.' },
      discrepancies,
      blockedReasons: [],
      summary: `FAILED: Independent Pine v6 parser found ${parsedPine.errors.length} error(s).`,
    };
  }

  const pineAssumptions: ExecutionAssumptions = {
    ...ir.assumptions,
    fillMode: parsedPine.fillMode,
    commissionPct: parsedPine.commissionPct,
    slippageBps: parsedPine.slippageBps,
    positionSizingMode: parsedPine.positionSizingMode,
    riskPerTradePct: parsedPine.riskPerTradePct,
    pointValue: parsedPine.pointValue,
    qtyStep: parsedPine.qtyStep,
    minQty: parsedPine.minQty,
    maxLeverage: parsedPine.maxLeverage,
    includeCostsInRisk: parsedPine.includeCostsInRisk,
  };
  const pineSignals = evaluateParsedPineSignals(bars, parsedPine, ir.assumptions.mintick);
  const pineSim = simulateOrdersFromSignals(bars, pineSignals, pineAssumptions, { timeframe });
  const pineMetrics = toMetricsSnapshot(
    pineSim.trades,
    pineSim.finalEquity,
    pineSim.totalReturnPct,
    pineSim.winRate,
    pineSim.profitFactor,
    pineSim.maxDrawdownPct,
    pineSim.totalCommission,
  );

  // Compare trade counts & trade-by-trade exactness
  if (canonicalBt.trades.length !== pineSim.trades.length) {
    discrepancies.push({
      type: 'trade_count',
      field: 'tradeCount',
      canonicalValue: String(canonicalBt.trades.length),
      pineValue: String(pineSim.trades.length),
      delta: Math.abs(canonicalBt.trades.length - pineSim.trades.length),
      tolerance: 0,
      detail: `Trade count mismatch: Canonical IR executed ${canonicalBt.trades.length}, parsed Pine v6 executed ${pineSim.trades.length}.`,
    });
  }

  const pairCount = Math.min(canonicalBt.trades.length, pineSim.trades.length);
  for (let i = 0; i < pairCount; i++) {
    const a = canonicalBt.trades[i];
    const b = pineSim.trades[i];
    if (a.entryTime !== b.entryTime) {
      discrepancies.push({
        type: 'signal_timestamp',
        tradeIndex: i,
        barTime: a.entryTime,
        field: 'entryTime',
        canonicalValue: String(a.entryTime),
        pineValue: String(b.entryTime),
        delta: Math.abs(a.entryTime - b.entryTime),
        tolerance: 0,
        detail: `Trade #${i + 1} entry timestamp mismatch.`,
      });
    }
    if (a.side !== b.side) {
      discrepancies.push({
        type: 'signal_side',
        tradeIndex: i,
        barTime: a.entryTime,
        field: 'side',
        canonicalValue: a.side,
        pineValue: b.side,
        detail: `Trade #${i + 1} side mismatch.`,
      });
    }
    const chkPrice = (
      type: 'entry_price' | 'exit_price' | 'stop_loss' | 'take_profit',
      field: string,
      av: number,
      bv: number,
    ) => {
      const delta = Math.abs(av - bv);
      if (delta > tolerances.priceTolerance) {
        discrepancies.push({
          type,
          tradeIndex: i,
          barTime: a.entryTime,
          field,
          canonicalValue: String(av),
          pineValue: String(bv),
          delta,
          tolerance: tolerances.priceTolerance,
          detail: `Trade #${i + 1} ${field} delta ${delta.toFixed(6)} > tol ${tolerances.priceTolerance}.`,
        });
      }
    };
    chkPrice('entry_price', 'entryPrice', a.entryPrice, b.entryPrice);
    chkPrice('exit_price', 'exitPrice', a.exitPrice, b.exitPrice);
    chkPrice('stop_loss', 'stopLoss', a.stopLoss, b.stopLoss);
    chkPrice('take_profit', 'takeProfit', a.takeProfit, b.takeProfit);
    if (a.exitTime !== b.exitTime) {
      discrepancies.push({
        type: 'exit_time',
        tradeIndex: i,
        barTime: a.exitTime,
        field: 'exitTime',
        canonicalValue: String(a.exitTime),
        pineValue: String(b.exitTime),
        delta: Math.abs(a.exitTime - b.exitTime),
        tolerance: 0,
        detail: `Trade #${i + 1} exit timestamp mismatch.`,
      });
    }
    if (a.exitReason !== b.exitReason) {
      discrepancies.push({
        type: 'exit_reason',
        tradeIndex: i,
        barTime: a.exitTime,
        field: 'exitReason',
        canonicalValue: a.exitReason,
        pineValue: b.exitReason,
        detail: `Trade #${i + 1} exit reason mismatch.`,
      });
    }
    if (Math.abs(a.quantity - b.quantity) > tolerances.qtyTolerance) {
      discrepancies.push({
        type: 'position_size',
        tradeIndex: i,
        barTime: a.entryTime,
        field: 'quantity',
        canonicalValue: String(a.quantity),
        pineValue: String(b.quantity),
        delta: Math.abs(a.quantity - b.quantity),
        tolerance: tolerances.qtyTolerance,
        detail: `Trade #${i + 1} quantity mismatch.`,
      });
    }
  }

  // Metric-level comparison
  const chkMetric = (field: string, av: number, bv: number, tol: number) => {
    const delta = Math.abs(av - bv);
    if (delta > tol) {
      discrepancies.push({
        type: 'metric_mismatch',
        field,
        canonicalValue: String(av),
        pineValue: String(bv),
        delta,
        tolerance: tol,
        detail: `Metric ${field} mismatch: IR=${av}, Pine=${bv} (tol=${tol}).`,
      });
    }
  };
  chkMetric('finalEquity', canonicalMetrics.finalEquity, pineMetrics.finalEquity, tolerances.equityTolerance);
  chkMetric('totalReturnPct', canonicalMetrics.totalReturnPct, pineMetrics.totalReturnPct, tolerances.pctTolerance);
  chkMetric('winRate', canonicalMetrics.winRate, pineMetrics.winRate, tolerances.pctTolerance);
  chkMetric('profitFactor', canonicalMetrics.profitFactor, pineMetrics.profitFactor, tolerances.pctTolerance);
  chkMetric('maxDrawdownPct', canonicalMetrics.maxDrawdownPct, pineMetrics.maxDrawdownPct, tolerances.pctTolerance);
  chkMetric('totalCommission', canonicalMetrics.totalCommission, pineMetrics.totalCommission, tolerances.equityTolerance);

  // Path C: Live Replay Parity check on triggered entry bars + sampled non-entry bars
  const entryBarIdxSet = new Set<number>();
  const timeToIdx = new Map<number, number>();
  bars.forEach((b, idx) => timeToIdx.set(b.time, idx));
  for (const t of canonicalBt.trades) {
    const idx = timeToIdx.get(t.entryTime);
    if (idx !== undefined) {
      entryBarIdxSet.add(ir.assumptions.fillMode === 'next_bar_open' ? Math.max(0, idx - 1) : idx);
    }
  }
  const replayIndices = Array.from(entryBarIdxSet).slice(0, 15);
  let replaySignalsCompared = 0;
  let replayMismatches = 0;
  const strategyWithAssumptions: TradingStrategy = {
    ...strategy,
    params: { ...strategy.params, riskPerTradePct: ir.assumptions.riskPerTradePct },
  };
  for (const idx of replayIndices) {
    const prefix = bars.slice(0, idx + 1);
    const replayRes = evaluateStrategyOnVisibleBars(prefix, strategyWithAssumptions, {
      assumptions: ir.assumptions,
    });
    const replaySig = replayRes.signal;
    const pineSig = pineSignals.get(idx);
    replaySignalsCompared += 1;
    if (!pineSig || !replaySig || replaySig.side !== pineSig.side) {
      replayMismatches += 1;
      discrepancies.push({
        type: 'replay_mismatch',
        barTime: bars[idx]?.time,
        field: `replay@bar_${idx}`,
        canonicalValue: pineSig ? `${pineSig.side}` : 'NONE',
        pineValue: replaySig ? `${replaySig.side}` : 'NONE',
        detail: `Live replay decision at bar ${idx} diverged from parsed Pine signal.`,
      });
    } else if (
      Math.abs(replaySig.stopLoss - pineSig.stopLoss) > tolerances.priceTolerance ||
      Math.abs(replaySig.takeProfit - pineSig.takeProfit) > tolerances.priceTolerance
    ) {
      replayMismatches += 1;
      discrepancies.push({
        type: 'replay_mismatch',
        barTime: bars[idx]?.time,
        field: `replay_sltp@bar_${idx}`,
        canonicalValue: `SL=${pineSig.stopLoss} TP=${pineSig.takeProfit}`,
        pineValue: `SL=${replaySig.stopLoss} TP=${replaySig.takeProfit}`,
        detail: `Live replay SL/TP at bar ${idx} diverged from parsed Pine signal.`,
      });
    }
  }

  // Real Future-Mutation Causality Test
  const causality = runFutureMutationCausalityTest(bars, strategyWithAssumptions, 12, ir.assumptions);
  if (!causality.passed) {
    discrepancies.push({
      type: 'causality_violation',
      field: 'future_mutation_test',
      canonicalValue: '0 mismatches',
      pineValue: `${causality.mismatches} mismatches`,
      delta: causality.mismatches,
      tolerance: 0,
      detail: causality.detail,
    });
  }

  const passed = discrepancies.length === 0;
  return {
    parityVersion: PARITY_EVALUATOR_VERSION,
    testedAt: new Date().toISOString(),
    strategyId: ir.strategyId,
    strategyVersion: ir.strategyVersion,
    irVersion: ir.irVersion,
    specFingerprint: ir.specFingerprint,
    codeFingerprint,
    symbol,
    timeframe,
    barsEvaluated: bars.length,
    assumptions: ir.assumptions,
    tolerances,
    status: passed ? 'PASSED' : 'FAILED',
    passed,
    tradingViewVerified: false,
    tradingViewDisclaimer: disclaimer,
    canonicalMetrics,
    pineMetrics,
    replaySignalsCompared,
    replayMismatches,
    causalityTest: {
      passed: causality.passed,
      testedIndices: causality.testedBars,
      futureMutationMismatches: causality.mismatches,
      detail: causality.detail,
    },
    discrepancies,
    blockedReasons: [],
    summary: passed
      ? canonicalMetrics.tradeCount === 0
        ? `PASSED structural & causal parity with 0 trades triggered across ${bars.length} bars (NOTE: zero-trade parity does NOT verify execution/sizing behavior — supply a fixture that triggers >= 1 trade; IR ${ir.irVersion}). TradingView output NOT independently verified.`
        : `PASSED 3-way parity (${canonicalMetrics.tradeCount} trades matched, ${replaySignalsCompared} replay bars verified, ${causality.testedBars} future-mutation causality checks passed; IR ${ir.irVersion}). TradingView output NOT independently verified.`
      : `FAILED parity verification with ${discrepancies.length} discrepancy/discrepancies.`,
  };
}
