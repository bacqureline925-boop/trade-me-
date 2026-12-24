import type {
  CanonicalConditionSpec,
  CanonicalExecutableIR,
  ExecutableEntryCondition,
  ExecutableIndicatorSpec,
  ExecutableStrategyLogic,
  ExecutionAssumptions,
  ExtractedTradingTool,
  StrategyEngineType,
  StrategyVisualSpec,
  Timeframe,
  TradingStrategy,
} from '../src/types/trading';
import {
  PINE_TF_CODE_MAP,
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
} from '../src/lib/canonicalStrategyIR';

export interface CanonicalPineGenerationResult {
  pineCode: string;
  ir: CanonicalExecutableIR;
  blocked: boolean;
  blockedReasons: string[];
  codeFingerprint: string;
  specFingerprint: string;
}

function sanitizePineId(raw: string): string {
  return String(raw).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function sdVarPrefix(pivotLen: number, impulseMult: number): string {
  return `sd_${pivotLen}_${String(impulseMult).replace('.', '_')}`;
}

function srVarPrefix(windowStr: string, tz: string): string {
  return `sr_${sanitizePineId(windowStr)}_${sanitizePineId(tz)}`;
}

function resolveZoneVarsPine(
  zoneSource: 'pivot_base' | 'order_block' | 'fvg' | undefined,
  allConds: CanonicalConditionSpec[],
  side: 'long' | 'short',
): { top: string; bot: string } {
  if (zoneSource === 'order_block') {
    return side === 'long'
      ? { top: 'bullObTop', bot: 'bullObBot' }
      : { top: 'bearObTop', bot: 'bearObBot' };
  }
  if (zoneSource === 'fvg') {
    return side === 'long'
      ? { top: 'bullFvgTop', bot: 'bullFvgBot' }
      : { top: 'bearFvgTop', bot: 'bearFvgBot' };
  }
  const sdCond = allConds.find((c) => c.zone_source === 'pivot_base' && c.pivot_len && c.impulse_atr_mult);
  if (sdCond && sdCond.pivot_len && sdCond.impulse_atr_mult) {
    const p = sdVarPrefix(sdCond.pivot_len, sdCond.impulse_atr_mult);
    return side === 'long'
      ? { top: `${p}_demandTop`, bot: `${p}_demandBot` }
      : { top: `${p}_supplyTop`, bot: `${p}_supplyBot` };
  }
  return side === 'long'
    ? { top: 'bullObTop', bot: 'bullObBot' }
    : { top: 'bearObTop', bot: 'bearObBot' };
}

function buildInlineStatelessExpr(cond: CanonicalConditionSpec): string {
  const lb = cond.lookback;
  const bodyPct = (cond.min_body_pct / 100).toFixed(2);
  const wickRatio = cond.wick_ratio.toFixed(2);
  const period = cond.period;
  const fast = cond.fast;
  const slow = cond.slow;
  const sig = Math.max(2, cond.signal);
  const level = cond.level;
  const std = cond.std;
  const halfLb = Math.max(2, Math.floor(lb / 2));
  const halfRoundLb = Math.max(2, Math.round(lb / 2));
  const stochSig = Math.max(2, sig === 9 ? 3 : sig);

  switch (cond.type) {
    case 'liquidity_sweep_low':
      return `low < ta.lowest(low[1], ${lb}) and close > ta.lowest(low[1], ${lb}) and close >= open`;
    case 'liquidity_sweep_high':
      return `high > ta.highest(high[1], ${lb}) and close < ta.highest(high[1], ${lb}) and close <= open`;
    case 'bos_bull':
      return `close[1] <= ta.highest(high[2], ${lb}) and close > ta.highest(high[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
    case 'choch_bull':
      return `ta.lowest(low[1], ${halfLb}) <= ta.lowest(low[${halfLb + 1}], ${halfLb}) and close[1] <= ta.highest(high[2], ${lb}) and close > ta.highest(high[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
    case 'bos_bear':
      return `close[1] >= ta.lowest(low[2], ${lb}) and close < ta.lowest(low[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
    case 'choch_bear':
      return `ta.highest(high[1], ${halfLb}) >= ta.highest(high[${halfLb + 1}], ${halfLb}) and close[1] >= ta.lowest(low[2], ${lb}) and close < ta.lowest(low[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
    case 'sr_level_bounce_bull':
      return `low <= ta.lowest(low[1], ${lb}) + ta.atr(14) * 0.35 and close > ta.lowest(low[1], ${lb}) and close > open`;
    case 'sr_level_bounce_bear':
      return `high >= ta.highest(high[1], ${lb}) - ta.atr(14) * 0.35 and close < ta.highest(high[1], ${lb}) and close < open`;
    case 'engulfing_bull':
      return `close > open and close[1] < open[1] and close >= open[1] and open <= close[1]`;
    case 'engulfing_bear':
      return `close < open and close[1] > open[1] and close <= open[1] and open >= close[1]`;
    case 'pin_bar_bull':
      return `(math.min(open, close) - low) >= math.max(syminfo.mintick, high - low) * ${wickRatio} and close >= open`;
    case 'pin_bar_bear':
      return `(high - math.max(open, close)) >= math.max(syminfo.mintick, high - low) * ${wickRatio} and close <= open`;
    case 'inside_bar_break_up':
      return `high[1] <= high[2] and low[1] >= low[2] and close > high[2]`;
    case 'inside_bar_break_down':
      return `high[1] <= high[2] and low[1] >= low[2] and close < low[2]`;
    case 'displacement_candle_bull':
      return `close > open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct} and (high - low) >= ta.atr(14) * 0.90`;
    case 'displacement_candle_bear':
      return `close < open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct} and (high - low) >= ta.atr(14) * 0.90`;
    case 'trend_structure_bull':
      return `ta.highest(high, ${halfRoundLb}) > ta.highest(high[${halfRoundLb}], ${halfRoundLb}) and ta.lowest(low, ${halfRoundLb}) >= ta.lowest(low[${halfRoundLb}], ${halfRoundLb})`;
    case 'trend_structure_bear':
      return `ta.lowest(low, ${halfRoundLb}) < ta.lowest(low[${halfRoundLb}], ${halfRoundLb}) and ta.highest(high, ${halfRoundLb}) <= ta.highest(high[${halfRoundLb}], ${halfRoundLb})`;
    case 'ema_cross_up':
      return `ta.crossover(ta.ema(close, ${fast}), ta.ema(close, ${slow}))`;
    case 'ema_cross_down':
      return `ta.crossunder(ta.ema(close, ${fast}), ta.ema(close, ${slow}))`;
    case 'price_above_ema':
      return `close > ta.ema(close, ${period})`;
    case 'price_below_ema':
      return `close < ta.ema(close, ${period})`;
    case 'sma_cross_up':
      return `ta.crossover(ta.sma(close, ${fast}), ta.sma(close, ${slow}))`;
    case 'sma_cross_down':
      return `ta.crossunder(ta.sma(close, ${fast}), ta.sma(close, ${slow}))`;
    case 'price_above_sma':
      return `close > ta.sma(close, ${period})`;
    case 'price_below_sma':
      return `close < ta.sma(close, ${period})`;
    case 'price_above_vwap':
      return `close > ta.vwap(hlc3)`;
    case 'price_below_vwap':
      return `close < ta.vwap(hlc3)`;
    case 'rsi_cross_above':
      return `ta.crossover(ta.rsi(close, ${period}), ${level})`;
    case 'rsi_cross_below':
      return `ta.crossunder(ta.rsi(close, ${period}), ${level})`;
    case 'rsi_above':
      return `ta.rsi(close, ${period}) > ${level}`;
    case 'rsi_below':
      return `ta.rsi(close, ${period}) < ${level}`;
    case 'stoch_oversold':
      return `ta.sma(ta.stoch(close, high, low, ${period}), 3) < ${level}`;
    case 'stoch_overbought':
      return `ta.sma(ta.stoch(close, high, low, ${period}), 3) > ${level}`;
    case 'volume_spike':
      return `volume >= ta.sma(volume[1], ${period}) * ${Math.max(1.1, std).toFixed(2)}`;
    default: {
      void stochSig;
      return 'false';
    }
  }
}

function buildConditionPineExpr(
  cond: CanonicalConditionSpec,
  declaredIndicators: Set<string>,
  setupDecls: string[],
): { varName: string; rawExpr: string; win: number } {
  const safeName = cond.id;
  const lb = cond.lookback;
  const win = cond.recent_window;
  const bodyPct = (cond.min_body_pct / 100).toFixed(2);
  const wickRatio = cond.wick_ratio.toFixed(2);
  const period = cond.period;
  const fast = cond.fast;
  const slow = cond.slow;
  const sig = Math.max(2, cond.signal);
  const level = cond.level;
  const std = cond.std;
  const entryPct = cond.entry_pct.toFixed(3);
  const halfLb = Math.max(2, Math.floor(lb / 2));
  const halfRoundLb = Math.max(2, Math.round(lb / 2));
  const stochSig = Math.max(2, sig === 9 ? 3 : sig);

  const ensureEma = (p: number) => {
    const id = `ema_${p}`;
    if (!declaredIndicators.has(id)) {
      declaredIndicators.add(id);
      setupDecls.push(`${id} = ta.ema(close, ${p})`);
      setupDecls.push(`plot(${id}, "EMA ${p}", color=color.new(#2962FF, 0), linewidth=2)`);
    }
    return id;
  };
  const ensureSma = (p: number) => {
    const id = `sma_${p}`;
    if (!declaredIndicators.has(id)) {
      declaredIndicators.add(id);
      setupDecls.push(`${id} = ta.sma(close, ${p})`);
      setupDecls.push(`plot(${id}, "SMA ${p}", color=color.new(#F59E0B, 0), linewidth=2)`);
    }
    return id;
  };
  const ensureRsi = (p: number) => {
    const id = `rsi_${p}`;
    if (!declaredIndicators.has(id)) {
      declaredIndicators.add(id);
      setupDecls.push(`${id} = ta.rsi(close, ${p})`);
    }
    return id;
  };
  const ensureBb = (p: number, s: number) => {
    const key = `bb_${p}_${String(s).replace('.', '_')}`;
    if (!declaredIndicators.has(key)) {
      declaredIndicators.add(key);
      setupDecls.push(`[${key}_mid, ${key}_up, ${key}_lo] = ta.bb(close, ${p}, ${s})`);
      setupDecls.push(`plot(${key}_mid, "BB Basis ${p}", color=color.new(#787B86, 40))`);
      setupDecls.push(`plot(${key}_up, "BB Upper ${p}", color=color.new(#2962FF, 25))`);
      setupDecls.push(`plot(${key}_lo, "BB Lower ${p}", color=color.new(#2962FF, 25))`);
    }
    return key;
  };
  const ensureVwap = () => {
    if (!declaredIndicators.has('vwapVal')) {
      declaredIndicators.add('vwapVal');
      setupDecls.push(`vwapVal = ta.vwap(hlc3)`);
      setupDecls.push(`plot(vwapVal, "VWAP", color=color.new(#7C3AED, 0), linewidth=2)`);
    }
    return 'vwapVal';
  };
  const ensureStoch = (kLen: number, dLen: number) => {
    const key = `stoch_${kLen}_${dLen}`;
    if (!declaredIndicators.has(key)) {
      declaredIndicators.add(key);
      setupDecls.push(`${key}_k = ta.sma(ta.stoch(close, high, low, ${kLen}), 3)`);
      setupDecls.push(`${key}_d = ta.sma(${key}_k, ${dLen})`);
    }
    return key;
  };
  const ensureSupertrend = (len: number, mult: number) => {
    const key = `st_${len}_${String(mult).replace('.', '_')}`;
    if (!declaredIndicators.has(key)) {
      declaredIndicators.add(key);
      setupDecls.push(`[${key}_line, ${key}_dir] = ta.supertrend(${mult}, ${len})`);
      setupDecls.push(
        `plot(${key}_line, "Supertrend", color=${key}_dir < 0 ? color.new(#089981, 0) : color.new(#F23645, 0), linewidth=2)`,
      );
    }
    return key;
  };

  // Per-condition HTF completed-bar evaluation via non-repainting request.security(..., tf, ...[1], lookahead_off)
  if (cond.tf && cond.tf !== 'current') {
    const tfCode = PINE_TF_CODE_MAP[cond.tf] || cond.tf;
    const inlineExpr = buildInlineStatelessExpr(cond);
    setupDecls.push(`f_${safeName}() =>`);
    setupDecls.push(`    ${inlineExpr}`);
    setupDecls.push(
      `${safeName}_raw = request.security(syminfo.tickerid, "${tfCode}", f_${safeName}()[1], lookahead=barmerge.lookahead_off) // [${cond.source_citation}] tf=${cond.tf} ${cond.type} | ${cond.label}`,
    );
    const expr = win > 1 ? `ta.barssince(${safeName}_raw) < ${win}` : `${safeName}_raw`;
    setupDecls.push(`${safeName} = ${expr}`);
    return { varName: safeName, rawExpr: `${safeName}_raw`, win };
  }

  let raw = 'false';
  switch (cond.type) {
    case 'liquidity_sweep_low':
      raw = `low < ta.lowest(low[1], ${lb}) and close > ta.lowest(low[1], ${lb}) and close >= open`;
      break;
    case 'liquidity_sweep_high':
      raw = `high > ta.highest(high[1], ${lb}) and close < ta.highest(high[1], ${lb}) and close <= open`;
      break;
    case 'bos_bull':
      raw = `close[1] <= ta.highest(high[2], ${lb}) and close > ta.highest(high[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
      break;
    case 'choch_bull':
      raw = `ta.lowest(low[1], ${halfLb}) <= ta.lowest(low[${halfLb + 1}], ${halfLb}) and close[1] <= ta.highest(high[2], ${lb}) and close > ta.highest(high[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
      break;
    case 'bos_bear':
      raw = `close[1] >= ta.lowest(low[2], ${lb}) and close < ta.lowest(low[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
      break;
    case 'choch_bear':
      raw = `ta.highest(high[1], ${halfLb}) >= ta.highest(high[${halfLb + 1}], ${halfLb}) and close[1] >= ta.lowest(low[2], ${lb}) and close < ta.lowest(low[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct}`;
      break;
    case 'fvg_retest_bull':
      raw = `not na(bullFvgTop) and low <= bullFvgTop - (bullFvgTop - bullFvgBot) * ${entryPct} and close >= bullFvgBot`;
      break;
    case 'fvg_retest_bear':
      raw = `not na(bearFvgBot) and high >= bearFvgBot + (bearFvgTop - bearFvgBot) * ${entryPct} and close <= bearFvgTop`;
      break;
    case 'order_block_retest_bull':
      raw = `not na(bullObTop) and low <= bullObTop and close >= bullObBot and close >= open`;
      break;
    case 'order_block_retest_bear':
      raw = `not na(bearObBot) and high >= bearObBot and close <= bearObTop and close <= open`;
      break;
    case 'sr_level_bounce_bull':
      raw = `low <= ta.lowest(low[1], ${lb}) + atrVal * 0.35 and close > ta.lowest(low[1], ${lb}) and close > open`;
      break;
    case 'sr_level_bounce_bear':
      raw = `high >= ta.highest(high[1], ${lb}) - atrVal * 0.35 and close < ta.highest(high[1], ${lb}) and close < open`;
      break;
    case 'engulfing_bull':
      raw = `close > open and close[1] < open[1] and close >= open[1] and open <= close[1]`;
      break;
    case 'engulfing_bear':
      raw = `close < open and close[1] > open[1] and close <= open[1] and open >= close[1]`;
      break;
    case 'pin_bar_bull':
      raw = `(math.min(open, close) - low) >= math.max(syminfo.mintick, high - low) * ${wickRatio} and close >= open`;
      break;
    case 'pin_bar_bear':
      raw = `(high - math.max(open, close)) >= math.max(syminfo.mintick, high - low) * ${wickRatio} and close <= open`;
      break;
    case 'inside_bar_break_up':
      raw = `high[1] <= high[2] and low[1] >= low[2] and close > high[2]`;
      break;
    case 'inside_bar_break_down':
      raw = `high[1] <= high[2] and low[1] >= low[2] and close < low[2]`;
      break;
    case 'displacement_candle_bull':
      raw = `close > open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct} and (high - low) >= atrVal * 0.90`;
      break;
    case 'displacement_candle_bear':
      raw = `close < open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct} and (high - low) >= atrVal * 0.90`;
      break;
    case 'trend_structure_bull':
      raw = `ta.highest(high, ${halfRoundLb}) > ta.highest(high[${halfRoundLb}], ${halfRoundLb}) and ta.lowest(low, ${halfRoundLb}) >= ta.lowest(low[${halfRoundLb}], ${halfRoundLb})`;
      break;
    case 'trend_structure_bear':
      raw = `ta.lowest(low, ${halfRoundLb}) < ta.lowest(low[${halfRoundLb}], ${halfRoundLb}) and ta.highest(high, ${halfRoundLb}) <= ta.highest(high[${halfRoundLb}], ${halfRoundLb})`;
      break;
    case 'ema_cross_up':
      raw = `ta.crossover(${ensureEma(fast)}, ${ensureEma(slow)})`;
      break;
    case 'ema_cross_down':
      raw = `ta.crossunder(${ensureEma(fast)}, ${ensureEma(slow)})`;
      break;
    case 'price_above_ema':
      raw = `close > ${ensureEma(period)}`;
      break;
    case 'price_below_ema':
      raw = `close < ${ensureEma(period)}`;
      break;
    case 'sma_cross_up':
      raw = `ta.crossover(${ensureSma(fast)}, ${ensureSma(slow)})`;
      break;
    case 'sma_cross_down':
      raw = `ta.crossunder(${ensureSma(fast)}, ${ensureSma(slow)})`;
      break;
    case 'price_above_sma':
      raw = `close > ${ensureSma(period)}`;
      break;
    case 'price_below_sma':
      raw = `close < ${ensureSma(period)}`;
      break;
    case 'price_above_vwap':
      raw = `close > ${ensureVwap()}`;
      break;
    case 'price_below_vwap':
      raw = `close < ${ensureVwap()}`;
      break;
    case 'rsi_cross_above':
      raw = `ta.crossover(${ensureRsi(period)}, ${level})`;
      break;
    case 'rsi_cross_below':
      raw = `ta.crossunder(${ensureRsi(period)}, ${level})`;
      break;
    case 'rsi_above':
      raw = `${ensureRsi(period)} > ${level}`;
      break;
    case 'rsi_below':
      raw = `${ensureRsi(period)} < ${level}`;
      break;
    case 'macd_cross_up':
    case 'macd_cross_down': {
      const key = `macd_${fast}_${slow}_${sig}`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`[${key}_line, ${key}_sig, ${key}_hist] = ta.macd(close, ${fast}, ${slow}, ${sig})`);
      }
      raw =
        cond.type === 'macd_cross_up'
          ? `ta.crossover(${key}_line, ${key}_sig)`
          : `ta.crossunder(${key}_line, ${key}_sig)`;
      break;
    }
    case 'bb_break_up':
      raw = `ta.crossover(close, ${ensureBb(period, std)}_up)`;
      break;
    case 'bb_break_down':
      raw = `ta.crossunder(close, ${ensureBb(period, std)}_lo)`;
      break;
    case 'bb_touch_low': {
      const bk = ensureBb(period, std);
      raw = `low <= ${bk}_lo and close >= ${bk}_lo`;
      break;
    }
    case 'bb_touch_high': {
      const bk = ensureBb(period, std);
      raw = `high >= ${bk}_up and close <= ${bk}_up`;
      break;
    }
    case 'fib_retracement_bull': {
      const fibLen = Math.max(24, lb * 2);
      const hiBand = Math.max(0.35, cond.entry_pct - 0.12).toFixed(3);
      const loBand = Math.min(0.82, cond.entry_pct + 0.12).toFixed(3);
      raw = `low <= (ta.highest(high[1], ${fibLen}) - (ta.highest(high[1], ${fibLen}) - ta.lowest(low[1], ${fibLen})) * ${hiBand}) and close >= (ta.highest(high[1], ${fibLen}) - (ta.highest(high[1], ${fibLen}) - ta.lowest(low[1], ${fibLen})) * ${loBand}) and close >= open`;
      break;
    }
    case 'fib_retracement_bear': {
      const fibLen = Math.max(24, lb * 2);
      const loBand = Math.max(0.35, cond.entry_pct - 0.12).toFixed(3);
      const hiBand = Math.min(0.82, cond.entry_pct + 0.12).toFixed(3);
      raw = `high >= (ta.lowest(low[1], ${fibLen}) + (ta.highest(high[1], ${fibLen}) - ta.lowest(low[1], ${fibLen})) * ${loBand}) and close <= (ta.lowest(low[1], ${fibLen}) + (ta.highest(high[1], ${fibLen}) - ta.lowest(low[1], ${fibLen})) * ${hiBand}) and close <= open`;
      break;
    }
    case 'stoch_cross_up': {
      const stKey = ensureStoch(period, stochSig);
      raw = `ta.crossover(${stKey}_k, ${stKey}_d) and ${stKey}_k <= ${level + 25}`;
      break;
    }
    case 'stoch_cross_down': {
      const stKey = ensureStoch(period, stochSig);
      raw = `ta.crossunder(${stKey}_k, ${stKey}_d) and ${stKey}_k >= ${level - 25}`;
      break;
    }
    case 'stoch_oversold': {
      const stKey = ensureStoch(period, stochSig);
      raw = `${stKey}_k < ${level}`;
      break;
    }
    case 'stoch_overbought': {
      const stKey = ensureStoch(period, stochSig);
      raw = `${stKey}_k > ${level}`;
      break;
    }
    case 'supertrend_bull': {
      const stKey = ensureSupertrend(Math.max(5, period), Math.max(1, std));
      raw = `${stKey}_dir < 0`;
      break;
    }
    case 'supertrend_bear': {
      const stKey = ensureSupertrend(Math.max(5, period), Math.max(1, std));
      raw = `${stKey}_dir > 0`;
      break;
    }
    case 'volume_spike':
      raw = `volume >= ta.sma(volume[1], ${period}) * ${Math.max(1.1, std).toFixed(2)}`;
      break;
    case 'demand_zone_touch': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const zt =
        cond.zone_source === 'order_block'
          ? { top: 'bullObTop', bot: 'bullObBot' }
          : cond.zone_source === 'fvg'
            ? { top: 'bullFvgTop', bot: 'bullFvgBot' }
            : {
                top: `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_demandTop`,
                bot: `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_demandBot`,
              };
      raw = `not na(${zt.top}) and low <= ${zt.top} + atrVal * ${tol} and close >= ${zt.bot} and close >= open`;
      break;
    }
    case 'supply_zone_touch': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const zt =
        cond.zone_source === 'order_block'
          ? { top: 'bearObTop', bot: 'bearObBot' }
          : cond.zone_source === 'fvg'
            ? { top: 'bearFvgTop', bot: 'bearFvgBot' }
            : {
                top: `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_supplyTop`,
                bot: `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_supplyBot`,
              };
      raw = `not na(${zt.bot}) and high >= ${zt.bot} - atrVal * ${tol} and close <= ${zt.top} and close <= open`;
      break;
    }
    case 'trendline_bounce_bull': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const p = `tl_${cond.pivot_len!}_bullProj`;
      raw = `not na(${p}) and low <= ${p} + atrVal * ${tol} and close > ${p} and close >= open`;
      break;
    }
    case 'trendline_bounce_bear': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const p = `tl_${cond.pivot_len!}_bearProj`;
      raw = `not na(${p}) and high >= ${p} - atrVal * ${tol} and close < ${p} and close <= open`;
      break;
    }
    case 'trendline_break_up': {
      const p = `tl_${cond.pivot_len!}_bearProj`;
      raw = `not na(${p}) and not na(${p}[1]) and close[1] <= ${p}[1] and close > ${p}`;
      break;
    }
    case 'trendline_break_down': {
      const p = `tl_${cond.pivot_len!}_bullProj`;
      raw = `not na(${p}) and not na(${p}[1]) and close[1] >= ${p}[1] and close < ${p}`;
      break;
    }
    case 'session_range_break_up': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      raw = `not ${p}_inSess and not na(${p}_prevHi) and close[1] <= ${p}_prevHi and close > ${p}_prevHi`;
      break;
    }
    case 'session_range_break_down': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      raw = `not ${p}_inSess and not na(${p}_prevLo) and close[1] >= ${p}_prevLo and close < ${p}_prevLo`;
      break;
    }
    case 'session_high_sweep': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      raw = `not ${p}_inSess and not na(${p}_prevHi) and high > ${p}_prevHi and close < ${p}_prevHi and close <= open`;
      break;
    }
    case 'session_low_sweep': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      raw = `not ${p}_inSess and not na(${p}_prevLo) and low < ${p}_prevLo and close > ${p}_prevLo and close >= open`;
      break;
    }
    default:
      raw = 'false';
      break;
  }

  setupDecls.push(`${safeName}_raw = ${raw} // [${cond.source_citation}] ${cond.type} | ${cond.label}`);
  const expr = win > 1 ? `ta.barssince(${safeName}_raw) < ${win}` : `${safeName}_raw`;
  setupDecls.push(`${safeName} = ${expr}`);
  return { varName: safeName, rawExpr: `${safeName}_raw`, win };
}

function buildBlockedPineDiagnostic(strategy: TradingStrategy, ir: CanonicalExecutableIR): string {
  const safeTitle = (strategy.name || 'Blocked Strategy').replace(/"/g, "'");
  const reasons = ir.blockedReasons
    .map((r, i) => `//   ${i + 1}. ${r.replace(/\r?\n/g, ' ')}`)
    .join('\n');
  const firstReason = (ir.blockedReasons[0] || 'Strategy contains unresolved or unsupported rules.')
    .replace(/"/g, "'")
    .replace(/\r?\n/g, ' ')
    .slice(0, 220);

  return `//@version=6
indicator("${safeTitle} [BLOCKED]", overlay=true)
// ============================================================================
// PHASE 2B EXECUTION GATE: BLOCKED — NO EXECUTABLE STRATEGY CODE GENERATED
// Canonical IR Version: ${ir.irVersion}
// Spec Fingerprint:     ${ir.specFingerprint}
// Strategy Version:     v${ir.strategyVersion}
//
// Silent generic fallbacks and fabricated defaults are disabled.
// Resolve the following issues before generating executable Pine Script v6:
${reasons}
// ============================================================================

if barstate.islast
    runtime.error("BLOCKED (${ir.irVersion}): ${firstReason}")
`;
}

/**
 * Authoritative Phase 2B Pine Script v6 generator.
 * Derives 100% of executable statements directly from CanonicalExecutableIR.
 * Zero silent generic fallbacks, zero unapproved indicators, exact causal parity.
 */
export function generateCanonicalPineV6(
  strategy: TradingStrategy,
  assumptionsOverride?: Partial<ExecutionAssumptions>,
): CanonicalPineGenerationResult {
  const ir = buildCanonicalStrategyIR(strategy, { assumptions: assumptionsOverride });
  if (ir.blocked) {
    const blockedCode = buildBlockedPineDiagnostic(strategy, ir);
    return {
      pineCode: blockedCode,
      ir,
      blocked: true,
      blockedReasons: ir.blockedReasons,
      codeFingerprint: computeCodeFingerprint(blockedCode),
      specFingerprint: ir.specFingerprint,
    };
  }

  const safeTitle = ir.strategyName.replace(/"/g, "'");
  const processOnClose = ir.assumptions.fillMode === 'signal_close' ? 'true' : 'false';
  const commissionValue = ir.assumptions.commissionPct.toFixed(4);
  const slippageTicks = Math.max(0, Math.round(ir.assumptions.slippageBps));
  const initialCap = Math.round(ir.assumptions.initialCapital);
  const pointValue = ir.assumptions.pointValue ?? 1;
  const qtyStep = ir.assumptions.qtyStep ?? 0.0001;
  const minQty = ir.assumptions.minQty ?? 0.0001;
  const maxLeverage = ir.assumptions.maxLeverage ?? 100;
  const includeCostsInRisk = Boolean(ir.assumptions.includeCostsInRisk);

  const declaredIndicators = new Set<string>();
  const setupDecls: string[] = [];

  const allConds = [...ir.longConditions, ...ir.shortConditions];
  const activeLocalConds = allConds.filter((c) => !c.tf || c.tf === 'current');
  const needsFvg =
    activeLocalConds.some((c) => c.type === 'fvg_retest_bull' || c.type === 'fvg_retest_bear' || c.zone_source === 'fvg') ||
    ir.stopLoss.zone_source === 'fvg' ||
    ir.takeProfit.zone_source === 'fvg';
  const needsOb =
    activeLocalConds.some(
      (c) => c.type === 'order_block_retest_bull' || c.type === 'order_block_retest_bear' || c.zone_source === 'order_block',
    ) ||
    ir.stopLoss.zone_source === 'order_block' ||
    ir.takeProfit.zone_source === 'order_block';

  const sdSpecs = new Map<string, { pivotLen: number; impulseMult: number }>();
  const tlLens = new Set<number>();
  const srSpecs = new Map<string, { windowStr: string; tz: string }>();
  for (const c of activeLocalConds) {
    if (
      (c.type === 'demand_zone_touch' || c.type === 'supply_zone_touch') &&
      c.zone_source === 'pivot_base' &&
      c.pivot_len &&
      c.impulse_atr_mult
    ) {
      sdSpecs.set(sdVarPrefix(c.pivot_len, c.impulse_atr_mult), {
        pivotLen: c.pivot_len,
        impulseMult: c.impulse_atr_mult,
      });
    }
    if (
      (c.type === 'trendline_bounce_bull' ||
        c.type === 'trendline_bounce_bear' ||
        c.type === 'trendline_break_up' ||
        c.type === 'trendline_break_down') &&
      c.pivot_len
    ) {
      tlLens.add(c.pivot_len);
    }
    if (
      (c.type === 'session_range_break_up' ||
        c.type === 'session_range_break_down' ||
        c.type === 'session_high_sweep' ||
        c.type === 'session_low_sweep') &&
      c.session_window &&
      c.session_tz
    ) {
      srSpecs.set(srVarPrefix(c.session_window, c.session_tz), {
        windowStr: c.session_window,
        tz: c.session_tz,
      });
    }
  }
  if (ir.takeProfit.mode === 'session_extreme' && ir.takeProfit.session_window && ir.takeProfit.session_tz) {
    srSpecs.set(srVarPrefix(ir.takeProfit.session_window, ir.takeProfit.session_tz), {
      windowStr: ir.takeProfit.session_window,
      tz: ir.takeProfit.session_tz,
    });
  }

  // Pre-emit only explicitly declared indicators that are referenced or taught in source
  for (const ind of ir.indicators) {
    const color =
      ind.color_hex && /^#[0-9a-f]{6}$/i.test(ind.color_hex) ? ind.color_hex : '#2962FF';
    const lbl = (ind.label || `${ind.type.toUpperCase()} ${ind.period}`).replace(/"/g, "'");
    if (ind.type === 'ema') {
      const id = `ema_${ind.period}`;
      if (!declaredIndicators.has(id)) {
        declaredIndicators.add(id);
        setupDecls.push(`${id} = ta.ema(close, ${ind.period}) // [${ind.source_citation}]`);
        setupDecls.push(`plot(${id}, "${lbl}", color=color.new(${color}, 0), linewidth=2)`);
      }
    } else if (ind.type === 'sma') {
      const id = `sma_${ind.period}`;
      if (!declaredIndicators.has(id)) {
        declaredIndicators.add(id);
        setupDecls.push(`${id} = ta.sma(close, ${ind.period}) // [${ind.source_citation}]`);
        setupDecls.push(`plot(${id}, "${lbl}", color=color.new(${color}, 0), linewidth=2)`);
      }
    } else if (ind.type === 'vwap') {
      if (!declaredIndicators.has('vwapVal')) {
        declaredIndicators.add('vwapVal');
        setupDecls.push(`vwapVal = ta.vwap(hlc3) // [${ind.source_citation}]`);
        setupDecls.push(`plot(vwapVal, "${lbl}", color=color.new(${color}, 0), linewidth=2)`);
      }
    } else if (ind.type === 'rsi') {
      const id = `rsi_${ind.period}`;
      if (!declaredIndicators.has(id)) {
        declaredIndicators.add(id);
        setupDecls.push(`${id} = ta.rsi(close, ${ind.period}) // [${ind.source_citation}]`);
      }
    } else if (ind.type === 'atr') {
      const id = `atr_${ind.period}`;
      if (!declaredIndicators.has(id) && ind.period !== 14) {
        declaredIndicators.add(id);
        setupDecls.push(`${id} = ta.atr(${ind.period}) // [${ind.source_citation}]`);
      }
    }
  }

  const stateDecls: string[] = [];
  if (needsFvg) {
    stateDecls.push(`// Causal unmitigated Fair Value Gap trackers (1-to-1 with Canonical IR)`);
    stateDecls.push(`var float bullFvgTop = na`);
    stateDecls.push(`var float bullFvgBot = na`);
    stateDecls.push(`var float bearFvgTop = na`);
    stateDecls.push(`var float bearFvgBot = na`);
    stateDecls.push(`isBullFvg = low > high[2] and (low - high[2]) > atrVal * 0.15`);
    stateDecls.push(`isBearFvg = high < low[2] and (low[2] - high) > atrVal * 0.15`);
    stateDecls.push(`if isBullFvg`);
    stateDecls.push(`    bullFvgTop := low`);
    stateDecls.push(`    bullFvgBot := high[2]`);
    stateDecls.push(`if isBearFvg`);
    stateDecls.push(`    bearFvgTop := low[2]`);
    stateDecls.push(`    bearFvgBot := high`);
    stateDecls.push(`if not na(bullFvgBot) and low < bullFvgBot`);
    stateDecls.push(`    bullFvgTop := na`);
    stateDecls.push(`    bullFvgBot := na`);
    stateDecls.push(`if not na(bearFvgTop) and high > bearFvgTop`);
    stateDecls.push(`    bearFvgTop := na`);
    stateDecls.push(`    bearFvgBot := na`);
  }
  if (needsOb) {
    stateDecls.push(`// Causal unmitigated Order Block trackers (1-to-1 with Canonical IR)`);
    stateDecls.push(`var float bullObTop = na`);
    stateDecls.push(`var float bullObBot = na`);
    stateDecls.push(`var float bearObTop = na`);
    stateDecls.push(`var float bearObBot = na`);
    stateDecls.push(`isBullOb = close[1] < open[1] and close > open and (close - open) > atrVal * 0.65`);
    stateDecls.push(`isBearOb = close[1] > open[1] and close < open and (open - close) > atrVal * 0.65`);
    stateDecls.push(`if isBullOb`);
    stateDecls.push(`    bullObTop := math.max(open[1], close[1])`);
    stateDecls.push(`    bullObBot := low[1]`);
    stateDecls.push(`if isBearOb`);
    stateDecls.push(`    bearObBot := math.min(open[1], close[1])`);
    stateDecls.push(`    bearObTop := high[1]`);
    stateDecls.push(`if not na(bullObBot) and close < bullObBot`);
    stateDecls.push(`    bullObTop := na`);
    stateDecls.push(`    bullObBot := na`);
    stateDecls.push(`if not na(bearObTop) and close > bearObTop`);
    stateDecls.push(`    bearObTop := na`);
    stateDecls.push(`    bearObBot := na`);
  }
  for (const [p, spec] of sdSpecs.entries()) {
    stateDecls.push(`// Causal pivot-base Supply & Demand zone tracker (pivot_len=${spec.pivotLen}, impulse_atr_mult=${spec.impulseMult})`);
    stateDecls.push(`var float ${p}_demandTop = na`);
    stateDecls.push(`var float ${p}_demandBot = na`);
    stateDecls.push(`var float ${p}_supplyTop = na`);
    stateDecls.push(`var float ${p}_supplyBot = na`);
    stateDecls.push(`${p}_pivLo = ta.pivotlow(low, ${spec.pivotLen}, ${spec.pivotLen})`);
    stateDecls.push(`${p}_pivHi = ta.pivothigh(high, ${spec.pivotLen}, ${spec.pivotLen})`);
    stateDecls.push(`if not na(${p}_pivLo) and (close - ${p}_pivLo) >= atrVal * ${spec.impulseMult.toFixed(4)}`);
    stateDecls.push(`    ${p}_demandTop := math.max(open[${spec.pivotLen}], close[${spec.pivotLen}])`);
    stateDecls.push(`    ${p}_demandBot := low[${spec.pivotLen}]`);
    stateDecls.push(`if not na(${p}_pivHi) and (${p}_pivHi - close) >= atrVal * ${spec.impulseMult.toFixed(4)}`);
    stateDecls.push(`    ${p}_supplyBot := math.min(open[${spec.pivotLen}], close[${spec.pivotLen}])`);
    stateDecls.push(`    ${p}_supplyTop := high[${spec.pivotLen}]`);
    stateDecls.push(`if not na(${p}_demandBot) and close < ${p}_demandBot`);
    stateDecls.push(`    ${p}_demandTop := na`);
    stateDecls.push(`    ${p}_demandBot := na`);
    stateDecls.push(`if not na(${p}_supplyTop) and close > ${p}_supplyTop`);
    stateDecls.push(`    ${p}_supplyTop := na`);
    stateDecls.push(`    ${p}_supplyBot := na`);
  }
  for (const pLen of tlLens) {
    stateDecls.push(`// Causal 2-confirmed-pivot trendline projection (pivot_len=${pLen})`);
    stateDecls.push(`var int tl_${pLen}_lo1Bar = na`);
    stateDecls.push(`var float tl_${pLen}_lo1Price = na`);
    stateDecls.push(`var int tl_${pLen}_lo2Bar = na`);
    stateDecls.push(`var float tl_${pLen}_lo2Price = na`);
    stateDecls.push(`var int tl_${pLen}_hi1Bar = na`);
    stateDecls.push(`var float tl_${pLen}_hi1Price = na`);
    stateDecls.push(`var int tl_${pLen}_hi2Bar = na`);
    stateDecls.push(`var float tl_${pLen}_hi2Price = na`);
    stateDecls.push(`tl_${pLen}_pivLo = ta.pivotlow(low, ${pLen}, ${pLen})`);
    stateDecls.push(`tl_${pLen}_pivHi = ta.pivothigh(high, ${pLen}, ${pLen})`);
    stateDecls.push(`if not na(tl_${pLen}_pivLo)`);
    stateDecls.push(`    tl_${pLen}_lo2Bar := tl_${pLen}_lo1Bar`);
    stateDecls.push(`    tl_${pLen}_lo2Price := tl_${pLen}_lo1Price`);
    stateDecls.push(`    tl_${pLen}_lo1Bar := bar_index - ${pLen}`);
    stateDecls.push(`    tl_${pLen}_lo1Price := tl_${pLen}_pivLo`);
    stateDecls.push(`if not na(tl_${pLen}_pivHi)`);
    stateDecls.push(`    tl_${pLen}_hi2Bar := tl_${pLen}_hi1Bar`);
    stateDecls.push(`    tl_${pLen}_hi2Price := tl_${pLen}_hi1Price`);
    stateDecls.push(`    tl_${pLen}_hi1Bar := bar_index - ${pLen}`);
    stateDecls.push(`    tl_${pLen}_hi1Price := tl_${pLen}_pivHi`);
    stateDecls.push(`tl_${pLen}_bullSlope = (not na(tl_${pLen}_lo1Bar) and not na(tl_${pLen}_lo2Bar) and tl_${pLen}_lo1Bar > tl_${pLen}_lo2Bar) ? (tl_${pLen}_lo1Price - tl_${pLen}_lo2Price) / (tl_${pLen}_lo1Bar - tl_${pLen}_lo2Bar) : na`);
    stateDecls.push(`tl_${pLen}_bullProj = not na(tl_${pLen}_bullSlope) ? tl_${pLen}_lo1Price + tl_${pLen}_bullSlope * (bar_index - tl_${pLen}_lo1Bar) : na`);
    stateDecls.push(`tl_${pLen}_bearSlope = (not na(tl_${pLen}_hi1Bar) and not na(tl_${pLen}_hi2Bar) and tl_${pLen}_hi1Bar > tl_${pLen}_hi2Bar) ? (tl_${pLen}_hi1Price - tl_${pLen}_hi2Price) / (tl_${pLen}_hi1Bar - tl_${pLen}_hi2Bar) : na`);
    stateDecls.push(`tl_${pLen}_bearProj = not na(tl_${pLen}_bearSlope) ? tl_${pLen}_hi1Price + tl_${pLen}_bearSlope * (bar_index - tl_${pLen}_hi1Bar) : na`);
  }
  for (const [p, spec] of srSpecs.entries()) {
    stateDecls.push(`// Timezone-anchored causal session range tracker (${spec.windowStr} ${spec.tz})`);
    stateDecls.push(`${p}_inSess = not na(time(timeframe.period, "${spec.windowStr}", "${spec.tz}"))`);
    stateDecls.push(`var float ${p}_curHi = na`);
    stateDecls.push(`var float ${p}_curLo = na`);
    stateDecls.push(`var float ${p}_prevHi = na`);
    stateDecls.push(`var float ${p}_prevLo = na`);
    stateDecls.push(`if ${p}_inSess and not ${p}_inSess[1]`);
    stateDecls.push(`    ${p}_curHi := high`);
    stateDecls.push(`    ${p}_curLo := low`);
    stateDecls.push(`else if ${p}_inSess`);
    stateDecls.push(`    ${p}_curHi := math.max(nz(${p}_curHi, high), high)`);
    stateDecls.push(`    ${p}_curLo := math.min(nz(${p}_curLo, low), low)`);
    stateDecls.push(`else if not ${p}_inSess and ${p}_inSess[1]`);
    stateDecls.push(`    ${p}_prevHi := ${p}_curHi`);
    stateDecls.push(`    ${p}_prevLo := ${p}_curLo`);
  }

  const longSteps = ir.longConditions.map((c) =>
    buildConditionPineExpr(c, declaredIndicators, setupDecls),
  );
  const shortSteps = ir.shortConditions.map((c) =>
    buildConditionPineExpr(c, declaredIndicators, setupDecls),
  );

  const isOrdered = ir.executionMode === 'ordered_sequence';
  const seqDecls: string[] = [];
  seqDecls.push(`var float lastAnchorLow = na`);
  seqDecls.push(`var float lastAnchorHigh = na`);

  for (const s of longSteps) {
    seqDecls.push(`if ${s.rawExpr}`);
    seqDecls.push(`    lastAnchorLow := low`);
  }
  for (const s of shortSteps) {
    seqDecls.push(`if ${s.rawExpr}`);
    seqDecls.push(`    lastAnchorHigh := high`);
  }

  const buildSequenceExpr = (
    side: 'long' | 'short',
    steps: Array<{ varName: string; rawExpr: string; win: number }>,
  ): string => {
    if (steps.length === 0) return 'false';
    if (!isOrdered || steps.length <= 1) {
      return `inSession and ${steps.map((s) => s.varName).join(' and ')}`;
    }
    seqDecls.push(`// ${side.toUpperCase()} causal ordered sequence state machine`);
    const barVars: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      const barVar = `${side}StepBar_${i + 1}`;
      barVars.push(barVar);
      seqDecls.push(`var int ${barVar} = na`);
      seqDecls.push(`if ${steps[i].rawExpr}`);
      seqDecls.push(`    ${barVar} := bar_index`);
    }
    const orderChecks: string[] = [];
    for (let k = 1; k < barVars.length; k++) {
      orderChecks.push(
        `not na(${barVars[k - 1]}) and not na(${barVars[k]}) and ${barVars[k - 1]} <= ${barVars[k]}`,
      );
    }
    const lastStep = steps[steps.length - 1];
    return `inSession and ${lastStep.rawExpr} and ${orderChecks.join(' and ')} and (bar_index - ${barVars[0]} <= seqMaxBars)`;
  };

  const sessionChecks: string[] = [];
  if (ir.sessionFilter.includes('asian'))
    sessionChecks.push('not na(time(timeframe.period, "0900-1800", "Asia/Tokyo"))');
  if (ir.sessionFilter.includes('london'))
    sessionChecks.push('not na(time(timeframe.period, "0800-1700", "Europe/London"))');
  if (ir.sessionFilter.includes('new_york'))
    sessionChecks.push('not na(time(timeframe.period, "0800-1700", "America/New_York"))');
  const sessionExpr = sessionChecks.length > 0 ? sessionChecks.join(' or ') : 'true';

  const htfCode = ir.htfTimeframe ? PINE_TF_CODE_MAP[ir.htfTimeframe] || '' : '';
  const htfBlock: string[] = [];
  if (htfCode) {
    htfBlock.push(`// Non-repainting Higher-Timeframe (${ir.htfTimeframe}) completed-bar context`);
    htfBlock.push(`htfTf = input.timeframe("${htfCode}", "Higher Timeframe Filter", group="Multi-Timeframe")`);
    htfBlock.push(`htfClosePrev = request.security(syminfo.tickerid, htfTf, close[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfOpenPrev  = request.security(syminfo.tickerid, htfTf, open[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfBullBias  = not na(htfClosePrev) and not na(htfOpenPrev) and htfClosePrev >= htfOpenPrev`);
    htfBlock.push(`htfBearBias  = not na(htfClosePrev) and not na(htfOpenPrev) and htfClosePrev <= htfOpenPrev`);
  }

  const rawLongExpr = buildSequenceExpr('long', longSteps);
  const rawShortExpr = buildSequenceExpr('short', shortSteps);
  const longHtfGate = htfCode ? ' and htfBullBias' : '';
  const shortHtfGate = htfCode ? ' and htfBearBias' : '';
  const longExpr = `not na(atrVal) and (${rawLongExpr})${longHtfGate} and (not confirmOnClose or barstate.isconfirmed)`;
  const shortExpr = `not na(atrVal) and (${rawShortExpr})${shortHtfGate} and (not confirmOnClose or barstate.isconfirmed)`;

  const slVal = ir.stopLoss.value;
  const slLookback = ir.stopLoss.lookback;
  const tpVal = ir.takeProfit.value;

  const longZone = resolveZoneVarsPine(ir.stopLoss.zone_source, allConds, 'long');
  const shortZone = resolveZoneVarsPine(ir.stopLoss.zone_source, allConds, 'short');
  const tpOppLong = resolveZoneVarsPine(ir.takeProfit.zone_source, allConds, 'short');
  const tpOppShort = resolveZoneVarsPine(ir.takeProfit.zone_source, allConds, 'long');
  const tpSrPrefix =
    ir.takeProfit.mode === 'session_extreme' && ir.takeProfit.session_window && ir.takeProfit.session_tz
      ? srVarPrefix(ir.takeProfit.session_window, ir.takeProfit.session_tz)
      : '';

  const longSlExpr =
    ir.stopLoss.mode === 'prev_candle'
      ? `low[1] - atrVal * ${Math.min(1.0, slVal).toFixed(4)}`
      : ir.stopLoss.mode === 'atr_multiple'
        ? `close - atrVal * ${slVal.toFixed(4)}`
        : ir.stopLoss.mode === 'fixed_pct'
          ? `close * (1 - ${(slVal / 100).toFixed(6)})`
          : ir.stopLoss.mode === 'sweep_wick'
            ? `nz(lastAnchorLow, low) - atrVal * ${Math.min(1.5, slVal).toFixed(4)}`
            : ir.stopLoss.mode === 'zone_edge'
              ? `nz(${longZone.bot}, low) - atrVal * ${(ir.stopLoss.zone_buffer_atr ?? 0).toFixed(4)}`
              : `math.min(low, ta.lowest(low[1], ${slLookback})) - atrVal * ${Math.min(1.0, slVal).toFixed(4)}`;

  const shortSlExpr =
    ir.stopLoss.mode === 'prev_candle'
      ? `high[1] + atrVal * ${Math.min(1.0, slVal).toFixed(4)}`
      : ir.stopLoss.mode === 'atr_multiple'
        ? `close + atrVal * ${slVal.toFixed(4)}`
        : ir.stopLoss.mode === 'fixed_pct'
          ? `close * (1 + ${(slVal / 100).toFixed(6)})`
          : ir.stopLoss.mode === 'sweep_wick'
            ? `nz(lastAnchorHigh, high) + atrVal * ${Math.min(1.5, slVal).toFixed(4)}`
            : ir.stopLoss.mode === 'zone_edge'
              ? `nz(${shortZone.top}, high) + atrVal * ${(ir.stopLoss.zone_buffer_atr ?? 0).toFixed(4)}`
              : `math.max(high, ta.highest(high[1], ${slLookback})) + atrVal * ${Math.min(1.0, slVal).toFixed(4)}`;

  const longTpExpr =
    ir.takeProfit.mode === 'atr_multiple'
      ? `close + atrVal * ${tpVal.toFixed(4)}`
      : ir.takeProfit.mode === 'fixed_pct'
        ? `close * (1 + ${(tpVal / 100).toFixed(6)})`
        : ir.takeProfit.mode === 'opposing_swing'
          ? `math.max(ta.highest(high[1], 30), close + riskDist * ${tpVal.toFixed(4)})`
          : ir.takeProfit.mode === 'opposing_zone'
            ? `math.max(nz(${tpOppLong.bot}, close + riskDist * ${tpVal.toFixed(4)}), close + riskDist * ${tpVal.toFixed(4)})`
            : ir.takeProfit.mode === 'session_extreme'
              ? `math.max(nz(${tpSrPrefix}_prevHi, close + riskDist * ${tpVal.toFixed(4)}), close + riskDist * ${tpVal.toFixed(4)})`
              : `close + riskDist * ${tpVal.toFixed(4)}`;

  const shortTpExpr =
    ir.takeProfit.mode === 'atr_multiple'
      ? `close - atrVal * ${tpVal.toFixed(4)}`
      : ir.takeProfit.mode === 'fixed_pct'
        ? `close * (1 - ${(tpVal / 100).toFixed(6)})`
        : ir.takeProfit.mode === 'opposing_swing'
          ? `math.min(ta.lowest(low[1], 30), close - riskDist * ${tpVal.toFixed(4)})`
          : ir.takeProfit.mode === 'opposing_zone'
            ? `math.min(nz(${tpOppShort.top}, close - riskDist * ${tpVal.toFixed(4)}), close - riskDist * ${tpVal.toFixed(4)})`
            : ir.takeProfit.mode === 'session_extreme'
              ? `math.min(nz(${tpSrPrefix}_prevLo, close - riskDist * ${tpVal.toFixed(4)}), close - riskDist * ${tpVal.toFixed(4)})`
              : `close - riskDist * ${tpVal.toFixed(4)}`;

  const sizingCalcLines = [
    `    riskDollar = strategy.equity * (riskPerTrade / 100.0)`,
    `    roundTripCostRate = 2.0 * (commPct / 100.0) + 2.0 * (slipBps / 10000.0)`,
    `    perUnitCost = includeCostsInRisk ? close * pointValue * roundTripCostRate : 0.0`,
    `    effRiskPerUnit = math.max(syminfo.mintick * 10 * pointValue, riskDist * pointValue + perUnitCost)`,
    `    unitNotional = math.max(syminfo.mintick, close * pointValue)`,
    `    rawQty = sizingMode == "percent_of_equity" ? (strategy.equity * math.min(1.0, riskPerTrade / 100.0)) / unitNotional : riskDollar / effRiskPerUnit`,
    `    maxQtyByLev = (strategy.equity * maxLeverage) / unitNotional`,
    `    cappedQty = math.min(rawQty, maxQtyByLev)`,
    `    steppedQty = math.floor((cappedQty + 1e-12) / qtyStep) * qtyStep`,
    `    orderQty = steppedQty < minQty ? 0.0 : steppedQty`,
  ].join('\n');

  const pineCode = `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=${initialCap}, default_qty_type=strategy.fixed, default_qty_value=1, pyramiding=0, calc_on_every_tick=false, process_orders_on_close=${processOnClose}, commission_type=strategy.commission.percent, commission_value=${commissionValue}, slippage=${slippageTicks})
//@strategy_alert_message {{strategy.order.alert_message}}

// Canonical IR: ${ir.irVersion} | Strategy Version: v${ir.strategyVersion} | Spec Fingerprint: ${ir.specFingerprint}
// Methodology: ${ir.methodology} | Direction: ${ir.direction} | Mode: ${ir.executionMode}
// Execution Assumptions: fillMode=${ir.assumptions.fillMode} | sizingMode=${ir.assumptions.positionSizingMode} | commissionPct=${ir.assumptions.commissionPct} | slippageBps=${ir.assumptions.slippageBps} | intrabar=${ir.assumptions.intrabarAmbiguity}
// SL Mode: ${ir.stopLoss.mode} (${ir.stopLoss.value}, lb=${ir.stopLoss.lookback}) [${ir.stopLoss.source_citation}]
// TP Mode: ${ir.takeProfit.mode} (${ir.takeProfit.value}) [${ir.takeProfit.source_citation}]
// Note: Not independently verified against live TradingView Strategy Tester output.

confirmOnClose     = input.bool(${ir.confirmOnClose ? 'true' : 'false'}, "Confirm Signals on Candle Close (No Repaint)", group="Execution")
seqMaxBars         = input.int(${ir.seqMaxBars}, "Max Bars for Ordered Sequence", minval=3, maxval=200, group="Execution")
sizingMode         = input.string("${ir.assumptions.positionSizingMode}", "Position Sizing Mode", options=["fixed_risk_pct", "percent_of_equity"], group="Risk")
riskPerTrade       = input.float(${ir.riskPerTradePct}, "Risk Per Trade (%)", minval=0.1, maxval=10.0, group="Risk")
pointValue         = input.float(${pointValue}, "Point Value / Contract Multiplier", minval=0.0001, group="Risk")
qtyStep            = input.float(${qtyStep}, "Quantity Step Size", minval=0.000001, group="Risk")
minQty             = input.float(${minQty}, "Minimum Order Quantity", minval=0.000001, group="Risk")
maxLeverage        = input.float(${maxLeverage}, "Max Leverage Cap", minval=0.1, group="Risk")
includeCostsInRisk = input.bool(${includeCostsInRisk ? 'true' : 'false'}, "Include Commission & Slippage in Risk", group="Risk")
commPct            = ${commissionValue}
slipBps            = ${slippageTicks}

atrVal = ta.atr(14)
inSession = ${sessionExpr}
${htfBlock.length > 0 ? `\n${htfBlock.join('\n')}` : ''}
${stateDecls.length > 0 ? `\n${stateDecls.join('\n')}` : ''}

// Compiled Canonical Conditions (1-to-1 with CanonicalExecutableIR)
${setupDecls.join('\n') || '// No conditions declared.'}
${seqDecls.length > 0 ? `\n${seqDecls.join('\n')}` : ''}

longSignal  = ${longExpr}
shortSignal = ${shortExpr}

if (longSignal and strategy.position_size == 0)
    rawSl = ${longSlExpr}
    riskDist = math.max(syminfo.mintick * 10, close - rawSl)
    sl = close - riskDist
    tp = ${longTpExpr}
${sizingCalcLines}
    if orderQty >= minQty
        strategy.entry("Compiled Long", strategy.long, qty=orderQty)
        strategy.exit("Exit Long", "Compiled Long", stop=sl, limit=tp)

if (shortSignal and strategy.position_size == 0)
    rawSl = ${shortSlExpr}
    riskDist = math.max(syminfo.mintick * 10, rawSl - close)
    sl = close + riskDist
    tp = ${shortTpExpr}
${sizingCalcLines}
    if orderQty >= minQty
        strategy.entry("Compiled Short", strategy.short, qty=orderQty)
        strategy.exit("Exit Short", "Compiled Short", stop=sl, limit=tp)

plotshape(longSignal, title="Compiled Buy", text="BUY", style=shape.labelup, location=location.belowbar, color=color.new(#089981, 10), textcolor=color.white, size=size.tiny)
plotshape(shortSignal, title="Compiled Sell", text="SELL", style=shape.labeldown, location=location.abovebar, color=color.new(#F23645, 10), textcolor=color.white, size=size.tiny)
`;

  return {
    pineCode,
    ir,
    blocked: false,
    blockedReasons: [],
    codeFingerprint: computeCodeFingerprint(pineCode),
    specFingerprint: ir.specFingerprint,
  };
}

export function buildVisualSpecForStrategy(
  engineType: StrategyEngineType,
  methodology: string,
  entryRules: string[],
  description: string,
  swingLookback = 12,
  note?: string,
  indicators?: ExecutableIndicatorSpec[],
  tradingTools?: ExtractedTradingTool[],
): StrategyVisualSpec {
  const combined = `${methodology} ${entryRules.join(' ')} ${description}`.toLowerCase();
  const hasMaInd = Boolean(indicators?.some((ind) => ind.type === 'ema' || ind.type === 'sma'));
  const hasZoneTool = Boolean(
    tradingTools?.some((t) => ['supply_demand', 'order_block', 'fvg'].includes(t.tool)),
  );
  const hasBosTool = Boolean(tradingTools?.some((t) => t.tool === 'bos_choch'));
  const hasSweepTool = Boolean(tradingTools?.some((t) => t.tool === 'liquidity_sweep'));
  const hasSrTool = Boolean(
    tradingTools?.some((t) => t.tool === 'support_resistance' || t.tool === 'trendline'),
  );

  if (engineType === 'price_action') {
    const wantsZones =
      hasZoneTool ||
      /\b(order block|ob\b|fair value gap|fvg|supply|demand|imbalance|zone|mitigation|breaker)\b/i.test(
        combined,
      );
    const wantsBos =
      hasBosTool ||
      /\b(bos|break of structure|choch|change of character|market structure|structural shift)\b/i.test(
        combined,
      );
    const wantsSweeps =
      hasSweepTool ||
      /\b(liquidity|sweep|stop hunt|inducement|wick rejection|pin bar|fakeout)\b/i.test(combined);

    return {
      style: 'clean_price_action',
      showKeyLevels: hasSrTool || true,
      showZones: wantsZones || !wantsBos,
      showBosMarkers: wantsBos,
      showLiquiditySweeps: wantsSweeps,
      showEmaLines: hasMaInd,
      maxStructureLabels: 2,
      swingLookback: Math.max(6, Math.min(25, swingLookback)),
      comprehensionNote:
        note ||
        'Strategy-driven price action representation derived from canonical IR.',
    };
  }

  return {
    style:
      engineType === 'session_breakout'
        ? 'session_box'
        : engineType === 'bollinger_breakout'
          ? 'bollinger'
          : engineType === 'rsi_reversion'
            ? 'rsi_oscillator'
            : engineType === 'macd_trend'
              ? 'macd_trend'
              : engineType === 'vwap_pullback'
                ? 'vwap'
                : 'ema_trend',
    showKeyLevels: hasSrTool,
    showZones: hasZoneTool,
    showBosMarkers: hasBosTool,
    showLiquiditySweeps: hasSweepTool,
    showEmaLines: hasMaInd || engineType === 'ema_crossover' || engineType === 'macd_trend',
    maxStructureLabels: engineType === 'session_breakout' ? 2 : 0,
    swingLookback: Math.max(6, Math.min(25, swingLookback)),
    comprehensionNote: note || `Canonical strategy overlay (${engineType}).`,
  };
}

/**
 * Backward-compatible string wrapper. NEVER returns silent generic fallback strategies —
 * blocked strategies receive a non-executable diagnostic Pine stub.
 */
export function generatePineScriptFromStrategy(strategy: TradingStrategy): string {
  return generateCanonicalPineV6(strategy).pineCode;
}

export function compilePineScriptToStrategy(
  pineCode: string,
  timeframe: Timeframe,
  activeSymbol: string,
): Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> {
  const titleMatch = pineCode.match(/(?:strategy|indicator)\(\s*["']([^"']+)["']/i);
  const name = titleMatch?.[1]?.trim() || 'Pine Script Custom Strategy';

  const extractInt = (pattern: RegExp, fallback: number, min: number, max: number) => {
    const m = pineCode.match(pattern);
    if (!m) return fallback;
    const val = Math.round(Number(m[1]));
    return Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
  };
  const extractFloat = (pattern: RegExp, fallback: number, min: number, max: number) => {
    const m = pineCode.match(pattern);
    if (!m) return fallback;
    const val = Number(m[1]);
    return Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
  };

  const swingPeriod = extractInt(
    /(?:swingLen|pivotLen|lookback|len)\s*=\s*(?:input\.int\()?(\d+)/i,
    10,
    3,
    60,
  );
  const fastPeriod = extractInt(/fastLen\s*=\s*(?:input\.int\()?(\d+)/i, swingPeriod, 2, 100);
  const slowPeriod = extractInt(
    /slowLen\s*=\s*(?:input\.int\()?(\d+)/i,
    Math.max(21, fastPeriod + 4),
    fastPeriod + 2,
    200,
  );
  const rsiPeriod = extractInt(/rsiLen\s*=\s*(?:input\.int\()?(\d+)/i, 14, 2, 50);
  const rsiOverbought = extractFloat(/rsiOB\s*=\s*(?:input\.float\()?([\d.]+)/i, 70, 55, 90);
  const rsiOversold = extractFloat(/rsiOS\s*=\s*(?:input\.float\()?([\d.]+)/i, 30, 10, 45);
  const stopLossAtrMult = extractFloat(/atrMultSL\s*=\s*(?:input\.float\()?([\d.]+)/i, 1.5, 0.4, 6);
  const takeProfitRr = extractFloat(/tpRR\s*=\s*(?:input\.float\()?([\d.]+)/i, 2.0, 1.0, 8);

  const lower = pineCode.toLowerCase();
  const hasPriceActionTokens =
    /(pivothigh|pivotlow|box\.new|fvg|fair value gap|order block|bos|choch|sweep|liquidity|price action|engulf|highest\(|lowest\()/i.test(
      lower,
    );
  const hasEmaCross =
    /(ta\.ema|ta\.sma)/.test(lower) && /(crossover|crossunder|ema\s*\(|sma\s*\()/i.test(lower);

  let engineType: StrategyEngineType = 'price_action';
  if (hasPriceActionTokens && !hasEmaCross) engineType = 'price_action';
  else if (/ta\.bb\(|bbupper|bblower/i.test(lower)) engineType = 'bollinger_breakout';
  else if (/ta\.macd\(|macdhist/i.test(lower)) engineType = 'macd_trend';
  else if (/ta\.vwap/i.test(lower)) engineType = 'vwap_pullback';
  else if (/ta\.rsi\(/.test(lower) && !hasEmaCross) engineType = 'rsi_reversion';
  else if (hasEmaCross) engineType = 'ema_crossover';

  const compiledIndicators: ExecutableStrategyLogic['indicators'] = [];
  const seenIndKeys = new Set<string>();
  const addInd = (
    type: 'ema' | 'sma' | 'vwap' | 'bb' | 'rsi' | 'macd' | 'stoch' | 'supertrend' | 'atr',
    period: number,
    color_hex?: string,
  ) => {
    const key = `${type}:${period}`;
    if (seenIndKeys.has(key)) return;
    seenIndKeys.add(key);
    compiledIndicators.push({
      type,
      period,
      color_hex,
      source_citation: 'Pine Editor Script v6',
    });
  };

  for (const m of pineCode.matchAll(/ta\.ema\(\s*\w+\s*,\s*(\d+)\s*\)/gi)) {
    addInd('ema', Math.max(2, Math.min(250, Number(m[1]))), '#2962FF');
  }
  for (const m of pineCode.matchAll(/ta\.sma\(\s*\w+\s*,\s*(\d+)\s*\)/gi)) {
    addInd('sma', Math.max(2, Math.min(250, Number(m[1]))), '#F59E0B');
  }
  if (/ta\.vwap/i.test(pineCode)) addInd('vwap', 1, '#7C3AED');
  if (/ta\.bb\(/i.test(pineCode)) {
    addInd('bb', extractInt(/bbLen\s*=\s*(?:input\.int\()?(\d+)/i, 20, 5, 100), '#2962FF');
  }
  if (/ta\.rsi\(/i.test(pineCode)) addInd('rsi', rsiPeriod, '#8B5CF6');
  if (/ta\.macd\(/i.test(pineCode)) addInd('macd', 12, '#2962FF');
  if (/ta\.stoch\(/i.test(pineCode)) addInd('stoch', 14, '#2962FF');
  if (/ta\.supertrend\(/i.test(pineCode)) addInd('supertrend', 10, '#089981');
  if (/ta\.atr\(/i.test(pineCode)) addInd('atr', 14, '#787B86');

  const longConditions: ExecutableEntryCondition[] = [];
  const shortConditions: ExecutableEntryCondition[] = [];
  const missingDetails: string[] = [];

  if (/(liquidity_sweep_low|bullsweep|low\s*<\s*ta\.lowest)/i.test(pineCode)) {
    longConditions.push({
      type: 'liquidity_sweep_low',
      lookback: swingPeriod,
      recent_window: 1,
      label: 'Bullish liquidity sweep below swing low',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/(liquidity_sweep_high|bearsweep|high\s*>\s*ta\.highest)/i.test(pineCode)) {
    shortConditions.push({
      type: 'liquidity_sweep_high',
      lookback: swingPeriod,
      recent_window: 1,
      label: 'Bearish liquidity sweep above swing high',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/(ema_cross_up|ta\.crossover\s*\(\s*ema_)/i.test(pineCode)) {
    longConditions.push({
      type: 'ema_cross_up',
      fast: fastPeriod,
      slow: slowPeriod,
      label: `EMA(${fastPeriod}) crosses above EMA(${slowPeriod})`,
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/(ema_cross_down|ta\.crossunder\s*\(\s*ema_)/i.test(pineCode)) {
    shortConditions.push({
      type: 'ema_cross_down',
      fast: fastPeriod,
      slow: slowPeriod,
      label: `EMA(${fastPeriod}) crosses below EMA(${slowPeriod})`,
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (longConditions.length === 0 && shortConditions.length === 0) {
    missingDetails.push(
      'Could not deterministically map Pine Script triggers to exact canonical IR conditions without manual review or clarification.',
    );
  }

  const fidelityStatus =
    longConditions.length > 0 || shortConditions.length > 0
      ? ('EXACT_COMPILED' as const)
      : ('PARTIAL_RULES_NEED_CLARIFICATION' as const);

  const compiledExecLogic: ExecutableStrategyLogic = {
    direction: 'both',
    execution_mode: 'all_conditions',
    session_filter: [],
    indicators: compiledIndicators,
    long_conditions: longConditions,
    short_conditions: shortConditions,
    stop_loss_rule: {
      mode: 'atr_multiple',
      value: stopLossAtrMult,
      lookback: swingPeriod,
      description: `ATR(${stopLossAtrMult}x) stop loss`,
      source_citation: 'Pine Editor Script v6',
    },
    take_profit_rule: {
      mode: 'fixed_rr',
      value: takeProfitRr,
      description: `${takeProfitRr}R Risk:Reward target`,
      source_citation: 'Pine Editor Script v6',
    },
    fidelity_status: fidelityStatus,
    missing_details: missingDetails,
  };

  const entryRules =
    longConditions.length > 0 || shortConditions.length > 0
      ? [...longConditions, ...shortConditions].map((c) => c.label)
      : ['Unmapped Pine Script v6 entry logic — requires explicit rule clarification before execution.'];
  const exitRules = [
    `Place ATR(${stopLossAtrMult}x) stop loss.`,
    `Take Profit at ${takeProfitRr}R Risk:Reward target.`,
  ];
  const methodology = `Compiled from Pine Script v6 (${engineType})`;
  const description =
    fidelityStatus === 'EXACT_COMPILED'
      ? `Compiled from Pine Script v6 into Canonical IR (${engineType}).`
      : `Partial Pine import: execution blocked until triggers are explicitly mapped to Canonical IR.`;

  const visualSpec = buildVisualSpecForStrategy(
    engineType,
    methodology,
    entryRules,
    description,
    swingPeriod,
    fidelityStatus === 'EXACT_COMPILED'
      ? 'Compiled directly from Pine Editor v6'
      : 'Partial import — blocked pending rule verification',
    compiledIndicators,
  );

  return {
    docId: '',
    name: name.slice(0, 150),
    sourceLabel: 'Pine Editor Study',
    methodology,
    timeframe,
    preferredSymbols: [activeSymbol],
    preferredSessions: ['london', 'new_york'],
    engineType,
    params: {
      fastPeriod,
      slowPeriod,
      rsiPeriod,
      rsiOverbought,
      rsiOversold,
      stopLossAtrMult,
      takeProfitRr,
      riskPerTradePct: 1.0,
    },
    entryRules,
    exitRules,
    description,
    isActive: true,
    pineScript: pineCode,
    visualSpec,
    executionRestricted: fidelityStatus !== 'EXACT_COMPILED',
    compilerSpec: {
      learning_stage: fidelityStatus === 'EXACT_COMPILED' ? '03_IMPLEMENTED' : '02_SPEC_PENDING',
      explicit_entry_rules: entryRules.map((r, i) => ({
        id: `pine-entry-${i + 1}`,
        description: r,
        source_citation: 'Pine Editor Script v6',
        status: fidelityStatus === 'EXACT_COMPILED' ? ('EXPLICIT' as const) : ('UNSPECIFIED_EXPLICIT_RULE' as const),
      })),
      explicit_exit_rules: exitRules.map((r, i) => ({
        id: `pine-exit-${i + 1}`,
        description: r,
        source_citation: 'Pine Editor Script v6',
        status: 'EXPLICIT' as const,
      })),
      risk_management_rules: [
        {
          id: 'pine-risk-1',
          description: `${exitRules[0]} | ${exitRules[1]}`,
          source_citation: 'Pine Editor Script v6',
          status: 'EXPLICIT' as const,
        },
      ],
      unspecified_rules: missingDetails,
      visual_style: [],
      golden_examples: [],
      executable_logic: compiledExecLogic,
    },
  };
}
