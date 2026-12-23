import type {
  ExecutableConditionType,
  ExecutableEntryCondition,
  ExecutableIndicatorSpec,
  ExecutableStrategyLogic,
  ExtractedTradingTool,
  StrategyEngineType,
  StrategyVisualSpec,
  Timeframe,
  TradingStrategy,
} from '../src/types/trading';

function pickVisualStyle(
  strategy: TradingStrategy,
  keywords: string[],
  defaultColor: string,
  defaultLabel: string,
): { color: string; label: string } {
  const list = strategy.compilerSpec?.visual_style;
  if (!list || list.length === 0) return { color: defaultColor, label: defaultLabel };
  const found = list.find((item) => {
    const text = `${item.element} ${item.label}`.toLowerCase();
    return keywords.some((kw) => text.includes(kw));
  });
  if (!found) return { color: defaultColor, label: defaultLabel };
  const color =
    found.color_hex && /^#[0-9a-f]{3,8}$/i.test(found.color_hex.trim())
      ? found.color_hex.trim().slice(0, 7)
      : defaultColor;
  const label = found.label?.trim() ? found.label.trim().replace(/"/g, "'").slice(0, 18) : defaultLabel;
  return { color, label };
}

function buildConditionPineExpr(
  cond: ExecutableEntryCondition,
  side: 'long' | 'short',
  idx: number,
  declaredIndicators: Set<string>,
  setupDecls: string[],
): { varName: string; rawExpr: string; win: number } {
  const safeName = `${side}Cond_${idx}`;
  const lb = Math.max(5, Math.min(80, cond.lookback ?? 14));
  const win = Math.max(1, Math.min(20, cond.recent_window ?? 1));
  const bodyPct = Math.max(0.1, Math.min(0.95, (cond.min_body_pct ?? 55) / 100));
  const wickRatio = Math.max(0.2, Math.min(0.9, cond.wick_ratio ?? 0.45));
  const period = Math.max(2, Math.min(200, cond.period ?? 14));
  const fast = Math.max(2, Math.min(100, cond.fast ?? 9));
  const slow = Math.max(fast + 1, Math.min(250, cond.slow ?? 21));
  const level = cond.level ?? (side === 'long' ? 30 : 70);
  const std = Math.max(0.5, Math.min(5, cond.std ?? 2.0));
  const entryPct = Math.max(0, Math.min(1, cond.entry_pct ?? 0.5));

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
      setupDecls.push(`plot(${key}_line, "Supertrend", color=${key}_dir < 0 ? color.new(#089981, 0) : color.new(#F23645, 0), linewidth=2)`);
    }
    return key;
  };

  let raw = 'true';
  const t: ExecutableConditionType = cond.type;
  switch (t) {
    case 'liquidity_sweep_low':
      raw = `low < ta.lowest(low[1], ${lb}) and close > ta.lowest(low[1], ${lb}) and close >= open`;
      break;
    case 'liquidity_sweep_high':
      raw = `high > ta.highest(high[1], ${lb}) and close < ta.highest(high[1], ${lb}) and close <= open`;
      break;
    case 'bos_bull':
    case 'choch_bull':
      raw = `close[1] <= ta.highest(high[2], ${lb}) and close > ta.highest(high[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct.toFixed(2)}`;
      break;
    case 'bos_bear':
    case 'choch_bear':
      raw = `close[1] >= ta.lowest(low[2], ${lb}) and close < ta.lowest(low[1], ${lb}) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct.toFixed(2)}`;
      break;
    case 'fvg_retest_bull':
      raw = `(not na(bullFvgTop) and low <= bullFvgTop - (bullFvgTop - bullFvgBot) * ${entryPct.toFixed(2)} and close >= bullFvgBot)`;
      break;
    case 'fvg_retest_bear':
      raw = `(not na(bearFvgBot) and high >= bearFvgBot + (bearFvgTop - bearFvgBot) * ${entryPct.toFixed(2)} and close <= bearFvgTop)`;
      break;
    case 'order_block_retest_bull':
    case 'demand_zone_touch':
    case 'sr_level_bounce_bull':
      raw = `low <= ta.lowest(low[1], ${lb}) + atrVal * 0.45 and close > open`;
      break;
    case 'order_block_retest_bear':
    case 'supply_zone_touch':
    case 'sr_level_bounce_bear':
      raw = `high >= ta.highest(high[1], ${lb}) - atrVal * 0.45 and close < open`;
      break;
    case 'engulfing_bull':
      raw = `close > open and close[1] < open[1] and close >= open[1] and open <= close[1]`;
      break;
    case 'engulfing_bear':
      raw = `close < open and close[1] > open[1] and close <= open[1] and open >= close[1]`;
      break;
    case 'pin_bar_bull':
      raw = `(math.min(open, close) - low) >= math.max(syminfo.mintick, high - low) * ${wickRatio.toFixed(2)} and close >= open`;
      break;
    case 'pin_bar_bear':
      raw = `(high - math.max(open, close)) >= math.max(syminfo.mintick, high - low) * ${wickRatio.toFixed(2)} and close <= open`;
      break;
    case 'inside_bar_break_up':
      raw = `high[1] <= high[2] and low[1] >= low[2] and close > high[1]`;
      break;
    case 'inside_bar_break_down':
      raw = `high[1] <= high[2] and low[1] >= low[2] and close < low[1]`;
      break;
    case 'displacement_candle_bull':
      raw = `close > open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct.toFixed(2)} and (high - low) >= atrVal * 0.90`;
      break;
    case 'displacement_candle_bear':
      raw = `close < open and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * ${bodyPct.toFixed(2)} and (high - low) >= atrVal * 0.90`;
      break;
    case 'trend_structure_bull':
      raw = `ta.highest(high, ${Math.round(lb / 2)}) > ta.highest(high[${Math.round(lb / 2)}], ${Math.round(lb / 2)}) and ta.lowest(low, ${Math.round(lb / 2)}) >= ta.lowest(low[${Math.round(lb / 2)}], ${Math.round(lb / 2)})`;
      break;
    case 'trend_structure_bear':
      raw = `ta.lowest(low, ${Math.round(lb / 2)}) < ta.lowest(low[${Math.round(lb / 2)}], ${Math.round(lb / 2)}) and ta.highest(high, ${Math.round(lb / 2)}) <= ta.highest(high[${Math.round(lb / 2)}], ${Math.round(lb / 2)})`;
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
      const sig = Math.max(2, Math.min(50, cond.signal ?? 9));
      const key = `macd_${fast}_${slow}_${sig}`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`[${key}_line, ${key}_sig, ${key}_hist] = ta.macd(close, ${fast}, ${slow}, ${sig})`);
      }
      raw = t === 'macd_cross_up' ? `ta.crossover(${key}_line, ${key}_sig)` : `ta.crossunder(${key}_line, ${key}_sig)`;
      break;
    }
    case 'bb_break_up':
      raw = `ta.crossover(close, ${ensureBb(period, std)}_up)`;
      break;
    case 'bb_break_down':
      raw = `ta.crossunder(close, ${ensureBb(period, std)}_lo)`;
      break;
    case 'bb_touch_low':
      raw = `low <= ${ensureBb(period, std)}_lo`;
      break;
    case 'bb_touch_high':
      raw = `high >= ${ensureBb(period, std)}_up`;
      break;
    case 'session_range_break_up':
    case 'session_high_sweep':
      raw = t === 'session_range_break_up'
        ? `close > ta.highest(high[1], ${lb})`
        : `high > ta.highest(high[1], ${lb}) and close < ta.highest(high[1], ${lb})`;
      break;
    case 'session_range_break_down':
    case 'session_low_sweep':
      raw = t === 'session_range_break_down'
        ? `close < ta.lowest(low[1], ${lb})`
        : `low < ta.lowest(low[1], ${lb}) and close > ta.lowest(low[1], ${lb})`;
      break;
    case 'fib_retracement_bull': {
      const fibHi = `ta.highest(high[1], ${Math.max(24, lb * 2)})`;
      const fibLo = `ta.lowest(low[1], ${Math.max(24, lb * 2)})`;
      const hiBand = Math.max(0.35, entryPct - 0.12).toFixed(3);
      const loBand = Math.min(0.82, entryPct + 0.12).toFixed(3);
      raw = `low <= (${fibHi} - (${fibHi} - ${fibLo}) * ${hiBand}) and close >= (${fibHi} - (${fibHi} - ${fibLo}) * ${loBand}) and close >= open`;
      break;
    }
    case 'fib_retracement_bear': {
      const fibHi = `ta.highest(high[1], ${Math.max(24, lb * 2)})`;
      const fibLo = `ta.lowest(low[1], ${Math.max(24, lb * 2)})`;
      const loBand = Math.max(0.35, entryPct - 0.12).toFixed(3);
      const hiBand = Math.min(0.82, entryPct + 0.12).toFixed(3);
      raw = `high >= (${fibLo} + (${fibHi} - ${fibLo}) * ${loBand}) and close <= (${fibLo} + (${fibHi} - ${fibLo}) * ${hiBand}) and close <= open`;
      break;
    }
    case 'trendline_bounce_bull':
      raw = `low <= ta.lowest(low[1], ${Math.max(12, lb)}) + atrVal * 0.40 and close > ta.lowest(low[1], ${Math.max(12, lb)}) and close > open`;
      break;
    case 'trendline_bounce_bear':
      raw = `high >= ta.highest(high[1], ${Math.max(12, lb)}) - atrVal * 0.40 and close < ta.highest(high[1], ${Math.max(12, lb)}) and close < open`;
      break;
    case 'trendline_break_up':
      raw = `close[1] <= ta.highest(high[2], ${Math.max(12, lb)}) and close > ta.highest(high[1], ${Math.max(12, lb)}) and close > open`;
      break;
    case 'trendline_break_down':
      raw = `close[1] >= ta.lowest(low[2], ${Math.max(12, lb)}) and close < ta.lowest(low[1], ${Math.max(12, lb)}) and close < open`;
      break;
    case 'stoch_cross_up': {
      const stKey = ensureStoch(period, Math.max(2, cond.signal ?? 3));
      raw = `ta.crossover(${stKey}_k, ${stKey}_d) and ${stKey}_k <= ${(cond.level ?? 45) + 25}`;
      break;
    }
    case 'stoch_cross_down': {
      const stKey = ensureStoch(period, Math.max(2, cond.signal ?? 3));
      raw = `ta.crossunder(${stKey}_k, ${stKey}_d) and ${stKey}_k >= ${(cond.level ?? 55) - 25}`;
      break;
    }
    case 'stoch_oversold': {
      const stKey = ensureStoch(period, Math.max(2, cond.signal ?? 3));
      raw = `${stKey}_k < ${cond.level ?? 25}`;
      break;
    }
    case 'stoch_overbought': {
      const stKey = ensureStoch(period, Math.max(2, cond.signal ?? 3));
      raw = `${stKey}_k > ${cond.level ?? 75}`;
      break;
    }
    case 'supertrend_bull': {
      const stKey = ensureSupertrend(Math.max(5, period), Math.max(1, cond.std ?? 3.0));
      raw = `${stKey}_dir < 0`;
      break;
    }
    case 'supertrend_bear': {
      const stKey = ensureSupertrend(Math.max(5, period), Math.max(1, cond.std ?? 3.0));
      raw = `${stKey}_dir > 0`;
      break;
    }
    case 'volume_spike':
      raw = `volume >= ta.sma(volume, ${period}) * ${Math.max(1.1, std).toFixed(2)}`;
      break;
  }

  setupDecls.push(`${safeName}_raw = ${raw} // [${cond.source_citation}] ${cond.label}`);
  const expr = win > 1 ? `ta.barssince(${safeName}_raw) < ${win}` : `${safeName}_raw`;
  setupDecls.push(`${safeName} = ${expr}`);
  return { varName: safeName, rawExpr: `${safeName}_raw`, win };
}

function generateExactCompiledPineScript(
  strategy: TradingStrategy,
  exec: ExecutableStrategyLogic,
): string {
  const safeTitle = strategy.name.replace(/"/g, "'");
  const qtyPct = Math.max(1, Math.min(50, Math.round(strategy.params.riskPerTradePct * 10)));
  const declaredIndicators = new Set<string>();
  const setupDecls: string[] = [];

  for (const ind of exec.indicators || []) {
    const color = ind.color_hex && /^#[0-9a-f]{6}$/i.test(ind.color_hex) ? ind.color_hex : '#2962FF';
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
    } else if (ind.type === 'macd') {
      const key = `macd_12_26_9`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`[${key}_line, ${key}_sig, ${key}_hist] = ta.macd(close, 12, 26, 9) // [${ind.source_citation}]`);
      }
    } else if (ind.type === 'bb') {
      const key = `bb_${ind.period}_2_0`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`[${key}_mid, ${key}_up, ${key}_lo] = ta.bb(close, ${ind.period}, 2.0) // [${ind.source_citation}]`);
        setupDecls.push(`plot(${key}_mid, "${lbl} Mid", color=color.new(#787B86, 40))`);
        setupDecls.push(`plot(${key}_up, "${lbl} Upper", color=color.new(${color}, 25))`);
        setupDecls.push(`plot(${key}_lo, "${lbl} Lower", color=color.new(${color}, 25))`);
      }
    } else if (ind.type === 'stoch') {
      const key = `stoch_${ind.period}_3`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`${key}_k = ta.sma(ta.stoch(close, high, low, ${ind.period}), 3) // [${ind.source_citation}]`);
        setupDecls.push(`${key}_d = ta.sma(${key}_k, 3)`);
      }
    } else if (ind.type === 'supertrend') {
      const key = `st_${ind.period}_3`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`[${key}_line, ${key}_dir] = ta.supertrend(3.0, ${ind.period}) // [${ind.source_citation}]`);
        setupDecls.push(`plot(${key}_line, "${lbl}", color=${key}_dir < 0 ? color.new(#089981, 0) : color.new(#F23645, 0), linewidth=2)`);
      }
    } else if (ind.type === 'atr') {
      const key = `atr_${ind.period}`;
      if (!declaredIndicators.has(key)) {
        declaredIndicators.add(key);
        setupDecls.push(`${key} = ta.atr(${ind.period}) // [${ind.source_citation}]`);
      }
    }
  }

  const allConds = [...(exec.long_conditions || []), ...(exec.short_conditions || [])];
  const allCondTypes = new Set(allConds.map((c) => c.type));
  const visualStyleHaystack = (strategy.compilerSpec?.visual_style || [])
    .map((v) => `${v.element} ${v.label}`)
    .join(' ')
    .toLowerCase();
  const usesFvg =
    allCondTypes.has('fvg_retest_bull') ||
    allCondTypes.has('fvg_retest_bear') ||
    /\bfvg|fair value gap\b/i.test(visualStyleHaystack);
  const usesZones =
    allCondTypes.has('order_block_retest_bull') ||
    allCondTypes.has('order_block_retest_bear') ||
    allCondTypes.has('supply_zone_touch') ||
    allCondTypes.has('demand_zone_touch') ||
    /\bsupply|demand|order block|\bob\b/i.test(visualStyleHaystack) ||
    Boolean(strategy.visualSpec?.showZones);
  const usesBosOrChoch =
    allCondTypes.has('bos_bull') ||
    allCondTypes.has('bos_bear') ||
    allCondTypes.has('choch_bull') ||
    allCondTypes.has('choch_bear') ||
    /\bbos|choch|mss|break of structure|change of character\b/i.test(visualStyleHaystack) ||
    Boolean(strategy.visualSpec?.showBosMarkers);
  const usesSweeps =
    allCondTypes.has('liquidity_sweep_low') ||
    allCondTypes.has('liquidity_sweep_high') ||
    allCondTypes.has('session_high_sweep') ||
    allCondTypes.has('session_low_sweep') ||
    /\bsweep|liquidity|eqh|eql\b/i.test(visualStyleHaystack) ||
    Boolean(strategy.visualSpec?.showLiquiditySweeps);
  const toolsList = strategy.compilerSpec?.trading_tools ?? [];
  const usesFib =
    toolsList.some((t) => t.tool === 'fibonacci') ||
    allCondTypes.has('fib_retracement_bull') ||
    allCondTypes.has('fib_retracement_bear');
  const usesTrendlines =
    toolsList.some((t) => t.tool === 'trendline' || t.tool === 'channel') ||
    allCondTypes.has('trendline_bounce_bull') ||
    allCondTypes.has('trendline_bounce_bear') ||
    allCondTypes.has('trendline_break_up') ||
    allCondTypes.has('trendline_break_down');

  const swingLen = Math.max(4, Math.min(20, Math.round((strategy.params.fastPeriod || 10) / 2) || 5));
  const supplyStyle = pickVisualStyle(strategy, ['supply', 'bearish ob', 'order block'], '#DC2626', 'SUPPLY / OB');
  const demandStyle = pickVisualStyle(strategy, ['demand', 'bullish ob', 'order block'], '#059669', 'DEMAND / OB');
  const fvgBullStyle = pickVisualStyle(strategy, ['fvg', 'fair value gap', 'bull'], '#0284C7', 'FVG +');
  const fvgBearStyle = pickVisualStyle(strategy, ['fvg', 'fair value gap', 'bear'], '#E11D48', 'FVG -');
  const bosStyle = pickVisualStyle(strategy, ['bos'], '#059669', 'BOS');
  const chochStyle = pickVisualStyle(strategy, ['choch', 'change of character'], '#7C3AED', 'CHOCH');
  const sweepStyle = pickVisualStyle(strategy, ['sweep', 'liquidity'], '#D97706', 'SWEEP');

  const structureBlock: string[] = [];
  if (usesFvg || usesZones || usesBosOrChoch || usesSweeps) {
    structureBlock.push(`// Structural Pivots & Zones (strictly mirrors chart representation)`);
    structureBlock.push(`swingLen = input.int(${swingLen}, "Swing Pivot Length", minval=3, maxval=25, group="Structure")`);
    structureBlock.push(`ph = ta.pivothigh(high, swingLen, swingLen)`);
    structureBlock.push(`pl = ta.pivotlow(low, swingLen, swingLen)`);
    structureBlock.push(`var float lastSwingHigh = na`);
    structureBlock.push(`var float lastSwingLow  = na`);
    if (usesZones) {
      structureBlock.push(`if not na(ph)`);
      structureBlock.push(`    lastSwingHigh := ph`);
      structureBlock.push(`    box.new(bar_index - swingLen, ph, bar_index + 14, math.max(open[swingLen], close[swingLen]), bgcolor=color.new(${supplyStyle.color}, 86), border_color=color.new(${supplyStyle.color}, 45), text="${supplyStyle.label}", text_color=color.new(${supplyStyle.color}, 0), text_size=size.tiny)`);
      structureBlock.push(`if not na(pl)`);
      structureBlock.push(`    lastSwingLow := pl`);
      structureBlock.push(`    box.new(bar_index - swingLen, math.max(math.min(open[swingLen], close[swingLen]), pl + (high[swingLen] - low[swingLen]) * 0.32), bar_index + 14, pl, bgcolor=color.new(${demandStyle.color}, 86), border_color=color.new(${demandStyle.color}, 45), text="${demandStyle.label}", text_color=color.new(${demandStyle.color}, 0), text_size=size.tiny)`);
    } else {
      structureBlock.push(`if not na(ph)`);
      structureBlock.push(`    lastSwingHigh := ph`);
      structureBlock.push(`if not na(pl)`);
      structureBlock.push(`    lastSwingLow := pl`);
    }
  }

  structureBlock.push(`var float bullFvgTop = na`);
  structureBlock.push(`var float bullFvgBot = na`);
  structureBlock.push(`var float bearFvgTop = na`);
  structureBlock.push(`var float bearFvgBot = na`);
  structureBlock.push(`isBullFvg = low > high[2] and (low - high[2]) > atrVal * 0.15`);
  structureBlock.push(`isBearFvg = high < low[2] and (low[2] - high) > atrVal * 0.15`);
  structureBlock.push(`if isBullFvg`);
  structureBlock.push(`    bullFvgTop := low`);
  structureBlock.push(`    bullFvgBot := high[2]`);
  if (usesFvg) {
    structureBlock.push(`    box.new(bar_index - 2, bullFvgTop, bar_index + 10, bullFvgBot, bgcolor=color.new(${fvgBullStyle.color}, 84), border_color=color.new(${fvgBullStyle.color}, 45), text="${fvgBullStyle.label}", text_color=color.new(${fvgBullStyle.color}, 0), text_size=size.tiny)`);
  }
  structureBlock.push(`if isBearFvg`);
  structureBlock.push(`    bearFvgTop := low[2]`);
  structureBlock.push(`    bearFvgBot := high`);
  if (usesFvg) {
    structureBlock.push(`    box.new(bar_index - 2, bearFvgTop, bar_index + 10, bearFvgBot, bgcolor=color.new(${fvgBearStyle.color}, 84), border_color=color.new(${fvgBearStyle.color}, 45), text="${fvgBearStyle.label}", text_color=color.new(${fvgBearStyle.color}, 0), text_size=size.tiny)`);
  }
  structureBlock.push(`if not na(bullFvgBot) and low < bullFvgBot`);
  structureBlock.push(`    bullFvgTop := na`);
  structureBlock.push(`    bullFvgBot := na`);
  structureBlock.push(`if not na(bearFvgTop) and high > bearFvgTop`);
  structureBlock.push(`    bearFvgTop := na`);
  structureBlock.push(`    bearFvgBot := na`);

  const longSteps = exec.direction === 'short_only'
    ? []
    : (exec.long_conditions || []).map((c, i) => buildConditionPineExpr(c, 'long', i + 1, declaredIndicators, setupDecls));
  const shortSteps = exec.direction === 'long_only'
    ? []
    : (exec.short_conditions || []).map((c, i) => buildConditionPineExpr(c, 'short', i + 1, declaredIndicators, setupDecls));

  const isOrdered = exec.execution_mode === 'ordered_sequence';
  const seqDecls: string[] = [];
  const buildSequenceExpr = (
    side: 'long' | 'short',
    steps: Array<{ varName: string; rawExpr: string; win: number }>,
  ): string => {
    if (steps.length === 0) return 'false';
    if (!isOrdered || steps.length <= 1) {
      return `inSession and ${steps.map((s) => s.varName).join(' and ')}`;
    }
    // Hoisted causal chronological state machine — NEVER forces multi-step setups onto one candle!
    seqDecls.push(`// ${side.toUpperCase()} chronological sequence tracker (strict causal order within seqMaxBars)`);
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
      orderChecks.push(`not na(${barVars[k - 1]}) and not na(${barVars[k]}) and ${barVars[k - 1]} <= ${barVars[k]}`);
    }
    const lastStep = steps[steps.length - 1];
    const windowGuard = `(bar_index - ${barVars[0]} <= seqMaxBars)`;
    return `inSession and ${lastStep.rawExpr} and ${orderChecks.join(' and ')} and ${windowGuard}`;
  };

  const sessionChecks: string[] = [];
  if (exec.session_filter?.includes('asian')) sessionChecks.push('not na(time(timeframe.period, "0900-1800", "Asia/Tokyo"))');
  if (exec.session_filter?.includes('london')) sessionChecks.push('not na(time(timeframe.period, "0800-1700", "Europe/London"))');
  if (exec.session_filter?.includes('new_york')) sessionChecks.push('not na(time(timeframe.period, "0800-1700", "America/New_York"))');
  const sessionExpr = sessionChecks.length > 0 ? sessionChecks.join(' or ') : 'true';

  const tfMapPine: Record<string, string> = {
    '1m': '1', '2m': '2', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '45m': '45',
    '1h': '60', '2h': '120', '3h': '180', '4h': '240', '1d': 'D', '1w': 'W', '1M': 'M',
  };
  const htfCode = exec.htf_timeframe ? tfMapPine[exec.htf_timeframe] || '' : '';
  const htfBlock: string[] = [];
  if (htfCode) {
    htfBlock.push(`// Non-repainting Higher-Timeframe (${exec.htf_timeframe}) structure context`);
    htfBlock.push(`htfTf = input.timeframe("${htfCode}", "Higher Timeframe Filter", group="Multi-Timeframe")`);
    htfBlock.push(`useHtfFilter = input.bool(true, "Require HTF Bias Alignment", group="Multi-Timeframe")`);
    htfBlock.push(`htfClosePrev = request.security(syminfo.tickerid, htfTf, close[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfOpenPrev  = request.security(syminfo.tickerid, htfTf, open[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfHighPrev  = request.security(syminfo.tickerid, htfTf, high[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfLowPrev   = request.security(syminfo.tickerid, htfTf, low[1], lookahead=barmerge.lookahead_off)`);
    htfBlock.push(`htfBullBias  = htfClosePrev >= htfOpenPrev`);
    htfBlock.push(`htfBearBias  = htfClosePrev <= htfOpenPrev`);
    htfBlock.push(`plot(htfHighPrev, "HTF Prev High", color=color.new(#9F1239, 55), style=plot.style_stepline)`);
    htfBlock.push(`plot(htfLowPrev, "HTF Prev Low", color=color.new(#065F46, 55), style=plot.style_stepline)`);
  }

  const rawLongExpr = buildSequenceExpr('long', longSteps);
  const rawShortExpr = buildSequenceExpr('short', shortSteps);
  const longHtfGate = htfCode ? ' and (not useHtfFilter or htfBullBias)' : '';
  const shortHtfGate = htfCode ? ' and (not useHtfFilter or htfBearBias)' : '';
  const longExpr = `(${rawLongExpr})${longHtfGate} and (not confirmOnClose or barstate.isconfirmed)`;
  const shortExpr = `(${rawShortExpr})${shortHtfGate} and (not confirmOnClose or barstate.isconfirmed)`;

  const slLookback = Math.max(5, Math.min(40, exec.stop_loss_rule?.lookback ?? 10));
  const slVal = exec.stop_loss_rule?.value ?? 0.25;
  const tpVal = exec.take_profit_rule?.value ?? 2.0;

  const longSlExpr =
    exec.stop_loss_rule?.mode === 'prev_candle'
      ? `low[1] - atrVal * ${Math.min(0.5, slVal).toFixed(2)}`
      : exec.stop_loss_rule?.mode === 'atr_multiple'
        ? `close - atrVal * ${Math.max(0.4, slVal).toFixed(2)}`
        : exec.stop_loss_rule?.mode === 'fixed_pct'
          ? `close * (1 - ${(Math.max(0.05, slVal) / 100).toFixed(4)})`
          : `math.min(low, ta.lowest(low[1], ${slLookback})) - atrVal * 0.15`;

  const shortSlExpr =
    exec.stop_loss_rule?.mode === 'prev_candle'
      ? `high[1] + atrVal * ${Math.min(0.5, slVal).toFixed(2)}`
      : exec.stop_loss_rule?.mode === 'atr_multiple'
        ? `close + atrVal * ${Math.max(0.4, slVal).toFixed(2)}`
        : exec.stop_loss_rule?.mode === 'fixed_pct'
          ? `close * (1 + ${(Math.max(0.05, slVal) / 100).toFixed(4)})`
          : `math.max(high, ta.highest(high[1], ${slLookback})) + atrVal * 0.15`;

  const longTpExpr =
    exec.take_profit_rule?.mode === 'atr_multiple'
      ? `close + atrVal * ${Math.max(0.5, tpVal).toFixed(2)}`
      : exec.take_profit_rule?.mode === 'fixed_pct'
        ? `close * (1 + ${(Math.max(0.1, tpVal) / 100).toFixed(4)})`
        : exec.take_profit_rule?.mode === 'opposing_swing' || exec.take_profit_rule?.mode === 'opposing_zone'
          ? `math.max(ta.highest(high[1], 30), close + riskDist * 1.5)`
          : `close + riskDist * ${Math.max(1.0, tpVal).toFixed(2)}`;

  const shortTpExpr =
    exec.take_profit_rule?.mode === 'atr_multiple'
      ? `close - atrVal * ${Math.max(0.5, tpVal).toFixed(2)}`
      : exec.take_profit_rule?.mode === 'fixed_pct'
        ? `close * (1 - ${(Math.max(0.1, tpVal) / 100).toFixed(4)})`
        : exec.take_profit_rule?.mode === 'opposing_swing' || exec.take_profit_rule?.mode === 'opposing_zone'
          ? `math.min(ta.lowest(low[1], 30), close - riskDist * 1.5)`
          : `close - riskDist * ${Math.max(1.0, tpVal).toFixed(2)}`;

  const missingComment =
    exec.missing_details && exec.missing_details.length > 0
      ? `// Missing details flagged from source (no assumptions fabricated):\n${exec.missing_details.map((m) => `//   - ${m}`).join('\n')}`
      : '// Fidelity: EXACT_COMPILED directly from source document/video.';

  const entryCitations = (strategy.compilerSpec?.explicit_entry_rules || [])
    .slice(0, 8)
    .map((r) => `//   [${r.id}] ${r.description} (${r.source_citation})`)
    .join('\n');

  const avoidCitations = (strategy.compilerSpec?.avoid_conditions || [])
    .slice(0, 6)
    .map((r) => `//   [${r.id}] ${r.description} (${r.source_citation})`)
    .join('\n');

  const checklistLines = (strategy.compilerSpec?.pre_entry_checklist || [])
    .slice(0, 6)
    .map((item, i) => `//   ${i + 1}. ${item}`)
    .join('\n');

  const rrLabel =
    strategy.compilerSpec?.risk_reward_ratio ||
    (Number.isFinite(tpVal) ? `1:${Number(tpVal).toFixed(2)}` : `1:${strategy.params.takeProfitRr}`);

  const indicatorNote =
    exec.indicators && exec.indicators.length > 0
      ? `// Source Indicators: ${exec.indicators.map((i) => `${i.type.toUpperCase()}(${i.period})`).join(', ')}`
      : '// Pure Price Action: ZERO unrequested moving averages or oscillators emitted.';

  const visualMarkersBlock: string[] = [];
  if (usesBosOrChoch) {
    visualMarkersBlock.push(`vizBosBull = not na(lastSwingHigh) and ta.crossover(close, lastSwingHigh) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * 0.45`);
    visualMarkersBlock.push(`vizBosBear = not na(lastSwingLow) and ta.crossunder(close, lastSwingLow) and math.abs(close - open) >= math.max(syminfo.mintick, high - low) * 0.45`);
    visualMarkersBlock.push(`plotshape(vizBosBull, title="${bosStyle.label} Bull", text="${bosStyle.label}", style=shape.labelup, location=location.belowbar, color=color.new(${bosStyle.color}, 15), textcolor=color.white, size=size.tiny)`);
    visualMarkersBlock.push(`plotshape(vizBosBear, title="${chochStyle.label} Bear", text="${bosStyle.label}", style=shape.labeldown, location=location.abovebar, color=color.new(#DC2626, 15), textcolor=color.white, size=size.tiny)`);
  }
  if (usesSweeps) {
    visualMarkersBlock.push(`vizSweepLow = not na(lastSwingLow) and low < lastSwingLow and close > lastSwingLow`);
    visualMarkersBlock.push(`vizSweepHigh = not na(lastSwingHigh) and high > lastSwingHigh and close < lastSwingHigh`);
    visualMarkersBlock.push(`plotshape(vizSweepLow, title="${sweepStyle.label} Low", text="${sweepStyle.label}", style=shape.circle, location=location.belowbar, color=color.new(${sweepStyle.color}, 0), textcolor=color.white, size=size.tiny)`);
    visualMarkersBlock.push(`plotshape(vizSweepHigh, title="${sweepStyle.label} High", text="${sweepStyle.label}", style=shape.circle, location=location.abovebar, color=color.new(${sweepStyle.color}, 0), textcolor=color.white, size=size.tiny)`);
  }
  if (usesFib) {
    visualMarkersBlock.push(`fibSwingHi = ta.highest(high, 55)`);
    visualMarkersBlock.push(`fibSwingLo = ta.lowest(low, 55)`);
    visualMarkersBlock.push(`fib618 = fibSwingHi - (fibSwingHi - fibSwingLo) * 0.618`);
    visualMarkersBlock.push(`fib500 = fibSwingHi - (fibSwingHi - fibSwingLo) * 0.500`);
    visualMarkersBlock.push(`plot(fib500, "Fib 0.500", color=color.new(#F59E0B, 35), style=plot.style_linebr)`);
    visualMarkersBlock.push(`plot(fib618, "Fib 0.618", color=color.new(#F59E0B, 10), style=plot.style_linebr)`);
  }
  if (usesTrendlines) {
    visualMarkersBlock.push(`plot(ta.highest(high[1], 24), "Structural High Ref", color=color.new(#2962FF, 55), style=plot.style_stepline)`);
    visualMarkersBlock.push(`plot(ta.lowest(low[1], 24), "Structural Low Ref", color=color.new(#089981, 55), style=plot.style_stepline)`);
  }

  return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct}, max_boxes_count=80, max_lines_count=80)
//@strategy_alert_message {{strategy.order.alert_message}}

// Exact Source Compilation (${strategy.methodology}) | Execution Mode: ${exec.execution_mode || 'all_conditions'} | Risk:Reward: ${rrLabel}
${indicatorNote}
${missingComment}
${entryCitations ? `// Entry Rules:\n${entryCitations}` : ''}
${checklistLines ? `// Pre-Entry Checklist (verify BEFORE entering):\n${checklistLines}` : ''}
${avoidCitations ? `// Avoid / No-Trade Conditions:\n${avoidCitations}` : ''}

confirmOnClose = input.bool(true, "Confirm Signals on Candle Close (No Repaint)", group="Execution")
seqMaxBars     = input.int(40, "Max Bars for Ordered Sequence", minval=3, maxval=200, group="Execution")
showRulesTable = input.bool(false, "Show Strategy Rules & Status Table", group="Display")

atrVal = ta.atr(14)
inSession = ${sessionExpr}
${exec.session_filter?.length ? 'bgcolor(inSession ? color.new(#2962FF, 94) : na, title="Active Session Filter")' : ''}
${htfBlock.length > 0 ? `\n${htfBlock.join('\n')}` : ''}

${structureBlock.join('\n')}

// Compiled Conditions (Mirrors live replay & backtester exactly)
${setupDecls.join('\n') || '// No explicit entry conditions found in source.'}
${seqDecls.length > 0 ? `\n${seqDecls.join('\n')}` : ''}

longSignal  = ${longExpr}
shortSignal = ${shortExpr}

// Stop Loss Rule: ${exec.stop_loss_rule?.description || 'Per source'} [${exec.stop_loss_rule?.source_citation || 'SOURCE'}]
// Take Profit Rule: ${exec.take_profit_rule?.description || 'Per source'} [${exec.take_profit_rule?.source_citation || 'SOURCE'}]
if (longSignal and strategy.position_size == 0)
    rawSl = ${longSlExpr}
    riskDist = math.max(syminfo.mintick * 10, close - rawSl)
    sl = close - riskDist
    tp = ${longTpExpr}
    strategy.entry("Compiled Long", strategy.long)
    strategy.exit("Exit Long", "Compiled Long", stop=sl, limit=tp)
    box.new(bar_index, tp, bar_index + 8, close, bgcolor=color.new(#089981, 84), border_color=color.new(#089981, 30))
    box.new(bar_index, close, bar_index + 8, sl, bgcolor=color.new(#F23645, 84), border_color=color.new(#F23645, 30))

if (shortSignal and strategy.position_size == 0)
    rawSl = ${shortSlExpr}
    riskDist = math.max(syminfo.mintick * 10, rawSl - close)
    sl = close + riskDist
    tp = ${shortTpExpr}
    strategy.entry("Compiled Short", strategy.short)
    strategy.exit("Exit Short", "Compiled Short", stop=sl, limit=tp)
    box.new(bar_index, sl, bar_index + 8, close, bgcolor=color.new(#F23645, 84), border_color=color.new(#F23645, 30))
    box.new(bar_index, close, bar_index + 8, tp, bgcolor=color.new(#089981, 84), border_color=color.new(#089981, 30))

${visualMarkersBlock.join('\n')}
plotshape(longSignal, title="Compiled Buy", text="BUY", style=shape.labelup, location=location.belowbar, color=color.new(#089981, 10), textcolor=color.white, size=size.tiny)
plotshape(shortSignal, title="Compiled Sell", text="SELL", style=shape.labeldown, location=location.abovebar, color=color.new(#F23645, 10), textcolor=color.white, size=size.tiny)

var table rulesTbl = table.new(position.top_right, 2, 5, bgcolor=color.new(#131722, 10), border_color=color.new(#2A2E39, 0), border_width=1)
if showRulesTable and barstate.islast
    table.cell(rulesTbl, 0, 0, "Strategy", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 1, 0, "${safeTitle.slice(0, 26)}", text_color=color.new(#60A5FA, 0), text_size=size.tiny)
    table.cell(rulesTbl, 0, 1, "Mode", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 1, 1, "${exec.execution_mode || 'all_conditions'}", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 0, 2, "Risk:Reward", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 1, 2, "${rrLabel}", text_color=color.new(#34D399, 0), text_size=size.tiny)
    table.cell(rulesTbl, 0, 3, "Session Gate", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 1, 3, inSession ? "ACTIVE" : "BLOCKED", text_color=inSession ? color.new(#34D399, 0) : color.new(#F87171, 0), text_size=size.tiny)
    table.cell(rulesTbl, 0, 4, "Avoid Rules", text_color=color.white, text_size=size.tiny)
    table.cell(rulesTbl, 1, 4, "${(strategy.compilerSpec?.avoid_conditions || []).length} documented", text_color=color.new(#FBBF24, 0), text_size=size.tiny)
`;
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
    tradingTools?.some((t) =>
      ['supply_demand', 'order_block', 'fvg'].includes(t.tool),
    ),
  );
  const hasBosTool = Boolean(tradingTools?.some((t) => t.tool === 'bos_choch'));
  const hasSweepTool = Boolean(tradingTools?.some((t) => t.tool === 'liquidity_sweep'));
  const hasSrTool = Boolean(tradingTools?.some((t) => t.tool === 'support_resistance' || t.tool === 'trendline'));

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
        'Strategy-driven price action representation: extracts exact zones, structure, tools, and indicators from the uploaded source.',
    };
  }

  if (engineType === 'session_breakout') {
    return {
      style: 'session_box',
      showKeyLevels: true,
      showZones: true,
      showBosMarkers: hasBosTool,
      showLiquiditySweeps: true,
      showEmaLines: hasMaInd,
      maxStructureLabels: 2,
      swingLookback: Math.max(6, Math.min(20, swingLookback)),
      comprehensionNote:
        note || 'Session Range Breakout: tracks opening/Asian/London range levels and breakout confirmations.',
    };
  }

  if (engineType === 'bollinger_breakout') {
    return {
      style: 'bollinger',
      showKeyLevels: hasSrTool,
      showZones: hasZoneTool,
      showBosMarkers: hasBosTool,
      showLiquiditySweeps: hasSweepTool,
      showEmaLines: hasMaInd,
      maxStructureLabels: 0,
      swingLookback: 20,
      comprehensionNote: note || 'Bollinger Band Volatility Breakout overlay.',
    };
  }

  if (engineType === 'rsi_reversion') {
    return {
      style: 'rsi_oscillator',
      showKeyLevels: true,
      showZones: hasZoneTool,
      showBosMarkers: hasBosTool,
      showLiquiditySweeps: true,
      showEmaLines: hasMaInd,
      maxStructureLabels: 1,
      swingLookback: 14,
      comprehensionNote: note || 'RSI Mean Reversion at structural extremes.',
    };
  }

  return {
    style:
      engineType === 'macd_trend'
        ? 'macd_trend'
        : engineType === 'vwap_pullback'
          ? 'vwap'
          : 'ema_trend',
    showKeyLevels: hasSrTool,
    showZones: hasZoneTool,
    showBosMarkers: hasBosTool,
    showLiquiditySweeps: hasSweepTool,
    showEmaLines: true,
    maxStructureLabels: 0,
    swingLookback,
    comprehensionNote: note || `Trend indicator overlay (${engineType}).`,
  };
}

export function generatePineScriptFromStrategy(strategy: TradingStrategy): string {
  const exec = strategy.compilerSpec?.executable_logic;
  if (exec) {
    return generateExactCompiledPineScript(strategy, exec);
  }

  const { params } = strategy;
  const safeTitle = strategy.name.replace(/"/g, "'");
  const qtyPct = Math.max(1, Math.min(50, Math.round(params.riskPerTradePct * 10)));

  if (strategy.engineType === 'price_action') {
    const pivotLen = Math.max(4, Math.min(12, Math.round(params.fastPeriod / 2) || 5));
    const entryComment = strategy.entryRules
      .slice(0, 4)
      .map((r, i) => `//   ${i + 1}. ${r}`)
      .join('\n');
    const exitComment = strategy.exitRules
      .slice(0, 3)
      .map((r, i) => `//   ${i + 1}. ${r}`)
      .join('\n');

    return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct}, max_boxes_count=30, max_lines_count=30)
//@strategy_alert_message {{strategy.order.alert_message}}

// Strategy Rules Studied (${strategy.methodology}):
${entryComment || '//   1. Pure Top-Down Price Action & Market Structure (Zero Moving Averages)'}
// Exit Rules:
${exitComment || '//   1. Structural invalidation SL & stated Risk:Reward TP'}

// Pure Price Action Structure Inputs (Zero EMAs/SMAs)
swingLen   = input.int(${pivotLen}, "Swing Pivot Length", minval=3, maxval=25, group="Structure", tooltip="Lookback bars to detect swing highs and lows")
atrMultSL  = input.float(${params.stopLossAtrMult}, "Stop Loss (ATR Mult)", minval=0.3, group="Risk Management", tooltip="ATR buffer for stop loss placement")
tpRR       = input.float(${params.takeProfitRr}, "Take Profit (R:R)", minval=1.0, group="Risk Management", tooltip="Target risk-to-reward ratio")
showZones  = input.bool(true, "Draw Supply / Demand & Order Block Zones", group="Display", tooltip="Highlight unmitigated institutional order blocks")
showLevels = input.bool(true, "Draw Untested Key S&R Swing Levels", group="Display", tooltip="Draw untested horizontal support and resistance lines")
showDebug  = input.bool(false, "Show Real-Time Debug Panel", group="Debug", tooltip="Displays live indicator levels and signal status in top-right table")

// Structural Pivots & ATR Volatility (hoisted to global scope for calculation consistency)
ph = ta.pivothigh(high, swingLen, swingLen)
pl = ta.pivotlow(low, swingLen, swingLen)
atrVal = ta.atr(14)

var float lastSwingHigh = na
var float lastSwingLow  = na
var line  resLine = na
var line  supLine = na

if not na(ph)
    lastSwingHigh := ph
    if showLevels
        line.delete(resLine)
        resLine := line.new(bar_index - swingLen, ph, bar_index + 18, ph, color=color.new(#F23645, 25), style=line.style_dashed, width=1)
    if showZones
        box.new(bar_index - swingLen, ph, bar_index + 10, math.max(open[swingLen], close[swingLen]), bgcolor=color.new(#F23645, 86), border_color=color.new(#F23645, 55))

if not na(pl)
    lastSwingLow := pl
    if showLevels
        line.delete(supLine)
        supLine := line.new(bar_index - swingLen, pl, bar_index + 18, pl, color=color.new(#089981, 25), style=line.style_dashed, width=1)
    if showZones
        box.new(bar_index - swingLen, math.min(open[swingLen], close[swingLen]), bar_index + 10, pl, bgcolor=color.new(#089981, 86), border_color=color.new(#089981, 55))

// Price Action Candles: Liquidity Sweep Rejection & Displacement Break of Structure
candleRange = math.max(syminfo.mintick, high - low)
candleBody  = math.abs(close - open)
lowerWick   = math.min(open, close) - low
upperWick   = high - math.max(open, close)

bullEngulf = close > open and close[1] < open[1] and close >= open[1] and open <= close[1]
bearEngulf = close < open and close[1] > open[1] and close <= open[1] and open >= close[1]

bullSweep = not na(lastSwingLow) and low < lastSwingLow and close > lastSwingLow and (lowerWick >= candleRange * 0.42 or bullEngulf)
bearSweep = not na(lastSwingHigh) and high > lastSwingHigh and close < lastSwingHigh and (upperWick >= candleRange * 0.42 or bearEngulf)

bullBos = not na(lastSwingHigh) and ta.crossover(close, lastSwingHigh) and candleBody >= candleRange * 0.55
bearBos = not na(lastSwingLow) and ta.crossunder(close, lastSwingLow) and candleBody >= candleRange * 0.55

longCond  = bullSweep or bullBos
shortCond = bearSweep or bearBos

plotshape(bullBos, title="Bullish BOS", text="BOS", style=shape.labelup, location=location.belowbar, color=color.new(#089981, 15), textcolor=color.white, size=size.tiny)
plotshape(bearBos, title="Bearish BOS", text="BOS", style=shape.labeldown, location=location.abovebar, color=color.new(#F23645, 15), textcolor=color.white, size=size.tiny)

// Live Execution & Invalidation Exits
if (longCond and strategy.position_size == 0)
    sl = math.min(low, nz(lastSwingLow, close - atrVal * atrMultSL)) - atrVal * 0.2
    tp = close + (close - sl) * tpRR
    strategy.entry("PA Long", strategy.long)
    strategy.exit("Exit PA Long", "PA Long", stop=sl, limit=tp)

if (shortCond and strategy.position_size == 0)
    sl = math.max(high, nz(lastSwingHigh, close + atrVal * atrMultSL)) + atrVal * 0.2
    tp = close - (sl - close) * tpRR
    strategy.entry("PA Short", strategy.short)
    strategy.exit("Exit PA Short", "PA Short", stop=sl, limit=tp)

// Debug Toolkit: Real-Time Table Monitor
var table dbgTable = na
if showDebug and barstate.islast
    dbgTable := table.new(position.top_right, 2, 4, bgcolor=color.new(color.black, 75), border_width=1)
    table.cell(dbgTable, 0, 0, "Signal", text_color=color.white)
    table.cell(dbgTable, 1, 0, longCond ? "BUY" : shortCond ? "SELL" : "NEUTRAL", text_color=longCond ? color.green : shortCond ? color.red : color.gray)
    table.cell(dbgTable, 0, 1, "Price", text_color=color.white)
    table.cell(dbgTable, 1, 1, str.tostring(close, format.mintick), text_color=color.yellow)
    table.cell(dbgTable, 0, 2, "ATR(14)", text_color=color.white)
    table.cell(dbgTable, 1, 2, str.tostring(atrVal, format.mintick), text_color=color.aqua)
    table.cell(dbgTable, 0, 3, "Swing Ref", text_color=color.white)
    table.cell(dbgTable, 1, 3, "H:" + str.tostring(lastSwingHigh, format.mintick) + " L:" + str.tostring(lastSwingLow, format.mintick), text_color=color.white)
`;
  }

  if (strategy.engineType === 'session_breakout') {
    return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct})
//@strategy_alert_message {{strategy.order.alert_message}}

// Session Range Breakout Inputs
rangeLen  = input.int(${Math.max(4, Math.min(24, params.fastPeriod))}, "Session Range Lookback", minval=3, group="Breakout", tooltip="Number of bars to calculate session range boundary")
atrMultSL = input.float(${params.stopLossAtrMult}, "Stop Loss (ATR Mult)", group="Risk Management", tooltip="Stop loss distance in ATR multiples")
tpRR      = input.float(${params.takeProfitRr}, "Take Profit (R:R)", group="Risk Management", tooltip="Risk to reward multiplier for take profit target")
showDebug = input.bool(false, "Show Real-Time Debug Panel", group="Debug", tooltip="Displays live signal status in top-right monitor")

rangeHigh = ta.highest(high[1], rangeLen)
rangeLow  = ta.lowest(low[1], rangeLen)
atrVal    = ta.atr(14)

plot(rangeHigh, "Range High", color=color.new(#089981, 20), style=plot.style_linebr)
plot(rangeLow, "Range Low", color=color.new(#F23645, 20), style=plot.style_linebr)

longCond  = ta.crossover(close, rangeHigh) and close > open
shortCond = ta.crossunder(close, rangeLow) and close < open

if (longCond and strategy.position_size == 0)
    sl = close - atrVal * atrMultSL
    tp = close + (close - sl) * tpRR
    strategy.entry("Range Long", strategy.long)
    strategy.exit("Exit Long", "Range Long", stop=sl, limit=tp)

if (shortCond and strategy.position_size == 0)
    sl = close + atrVal * atrMultSL
    tp = close - (sl - close) * tpRR
    strategy.entry("Range Short", strategy.short)
    strategy.exit("Exit Short", "Range Short", stop=sl, limit=tp)

var table dbgTable = na
if showDebug and barstate.islast
    dbgTable := table.new(position.top_right, 2, 3, bgcolor=color.new(color.black, 75), border_width=1)
    table.cell(dbgTable, 0, 0, "Signal", text_color=color.white)
    table.cell(dbgTable, 1, 0, longCond ? "BUY" : shortCond ? "SELL" : "NEUTRAL", text_color=longCond ? color.green : shortCond ? color.red : color.gray)
    table.cell(dbgTable, 0, 1, "Range H", text_color=color.white)
    table.cell(dbgTable, 1, 1, str.tostring(rangeHigh, format.mintick), text_color=color.green)
    table.cell(dbgTable, 0, 2, "Range L", text_color=color.white)
    table.cell(dbgTable, 1, 2, str.tostring(rangeLow, format.mintick), text_color=color.red)
`;
  }

  if (strategy.engineType === 'rsi_reversion') {
    return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct})
//@strategy_alert_message {{strategy.order.alert_message}}

rsiLen    = input.int(${params.rsiPeriod}, "RSI Length", minval=2, group="Oscillator", tooltip="Calculation period for RSI")
rsiOB     = input.float(${params.rsiOverbought}, "RSI Overbought", group="Thresholds", tooltip="Overbought threshold for short trigger")
rsiOS     = input.float(${params.rsiOversold}, "RSI Oversold", group="Thresholds", tooltip="Oversold threshold for long trigger")
atrMultSL = input.float(${params.stopLossAtrMult}, "Stop Loss (ATR Mult)", group="Risk Management", tooltip="Stop loss distance in ATR multiples")
tpRR      = input.float(${params.takeProfitRr}, "Take Profit (R:R)", group="Risk Management", tooltip="Risk to reward multiplier for take profit target")
showDebug = input.bool(false, "Show Real-Time Debug Panel", group="Debug", tooltip="Displays live signal status in top-right monitor")

rsiVal = ta.rsi(close, rsiLen)
atrVal = ta.atr(14)

longCond  = ta.crossover(rsiVal, rsiOS)
shortCond = ta.crossunder(rsiVal, rsiOB)

if (longCond and strategy.position_size == 0)
    sl = close - atrVal * atrMultSL
    tp = close + (close - sl) * tpRR
    strategy.entry("RSI Long", strategy.long)
    strategy.exit("Exit Long", "RSI Long", stop=sl, limit=tp)

if (shortCond and strategy.position_size == 0)
    sl = close + atrVal * atrMultSL
    tp = close - (sl - close) * tpRR
    strategy.entry("RSI Short", strategy.short)
    strategy.exit("Exit Short", "RSI Short", stop=sl, limit=tp)

var table dbgTable = na
if showDebug and barstate.islast
    dbgTable := table.new(position.top_right, 2, 3, bgcolor=color.new(color.black, 75), border_width=1)
    table.cell(dbgTable, 0, 0, "Signal", text_color=color.white)
    table.cell(dbgTable, 1, 0, longCond ? "BUY" : shortCond ? "SELL" : "NEUTRAL", text_color=longCond ? color.green : shortCond ? color.red : color.gray)
    table.cell(dbgTable, 0, 1, "RSI", text_color=color.white)
    table.cell(dbgTable, 1, 1, str.tostring(rsiVal, "#.##"), text_color=rsiVal > 70 ? color.red : rsiVal < 30 ? color.green : color.yellow)
    table.cell(dbgTable, 0, 2, "ATR", text_color=color.white)
    table.cell(dbgTable, 1, 2, str.tostring(atrVal, format.mintick), text_color=color.aqua)
`;
  }

  if (strategy.engineType === 'bollinger_breakout') {
    return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct})
//@strategy_alert_message {{strategy.order.alert_message}}

bbLen     = input.int(${Math.max(10, params.slowPeriod)}, "Bollinger Period", minval=5, group="Bands", tooltip="Lookback period for middle basis moving average")
bbMult    = input.float(2.0, "Bollinger StdDev", group="Bands", tooltip="Standard deviation multiplier")
atrMultSL = input.float(${params.stopLossAtrMult}, "Stop Loss (ATR Mult)", group="Risk Management", tooltip="Stop loss distance in ATR multiples")
tpRR      = input.float(${params.takeProfitRr}, "Take Profit (R:R)", group="Risk Management", tooltip="Risk to reward multiplier for take profit target")
showDebug = input.bool(false, "Show Real-Time Debug Panel", group="Debug", tooltip="Displays live signal status in top-right monitor")

[bbMid, bbUpper, bbLower] = ta.bb(close, bbLen, bbMult)
atrVal = ta.atr(14)

plot(bbMid, "BB Basis", color=color.new(#787B86, 40))
plot(bbUpper, "BB Upper", color=color.new(#2962FF, 20))
plot(bbLower, "BB Lower", color=color.new(#2962FF, 20))

longCond  = ta.crossover(close, bbUpper)
shortCond = ta.crossunder(close, bbLower)

if (longCond and strategy.position_size == 0)
    sl = close - atrVal * atrMultSL
    tp = close + (close - sl) * tpRR
    strategy.entry("BB Long", strategy.long)
    strategy.exit("Exit Long", "BB Long", stop=sl, limit=tp)

if (shortCond and strategy.position_size == 0)
    sl = close + atrVal * atrMultSL
    tp = close - (sl - close) * tpRR
    strategy.entry("BB Short", strategy.short)
    strategy.exit("Exit Short", "BB Short", stop=sl, limit=tp)

var table dbgTable = na
if showDebug and barstate.islast
    dbgTable := table.new(position.top_right, 2, 3, bgcolor=color.new(color.black, 75), border_width=1)
    table.cell(dbgTable, 0, 0, "Signal", text_color=color.white)
    table.cell(dbgTable, 1, 0, longCond ? "BUY" : shortCond ? "SELL" : "NEUTRAL", text_color=longCond ? color.green : shortCond ? color.red : color.gray)
    table.cell(dbgTable, 0, 1, "Upper BB", text_color=color.white)
    table.cell(dbgTable, 1, 1, str.tostring(bbUpper, format.mintick), text_color=color.blue)
    table.cell(dbgTable, 0, 2, "Lower BB", text_color=color.white)
    table.cell(dbgTable, 1, 2, str.tostring(bbLower, format.mintick), text_color=color.blue)
`;
  }

  return `//@version=6
strategy("${safeTitle}", overlay=true, initial_capital=100000, default_qty_type=strategy.percent_of_equity, default_qty_value=${qtyPct})
//@strategy_alert_message {{strategy.order.alert_message}}

// Trend / Momentum Inputs
fastLen   = input.int(${params.fastPeriod}, "Fast Length", minval=2, group="Moving Averages", tooltip="Lookback period for fast moving average")
slowLen   = input.int(${params.slowPeriod}, "Slow Length", minval=3, group="Moving Averages", tooltip="Lookback period for slow moving average")
rsiLen    = input.int(${params.rsiPeriod}, "RSI Length", minval=2, group="Filters", tooltip="Calculation period for RSI filter")
rsiOB     = input.float(${params.rsiOverbought}, "RSI Overbought", group="Filters", tooltip="Overbought filter threshold")
rsiOS     = input.float(${params.rsiOversold}, "RSI Oversold", group="Filters", tooltip="Oversold filter threshold")
atrMultSL = input.float(${params.stopLossAtrMult}, "Stop Loss (ATR Mult)", group="Risk Management", tooltip="Stop loss distance in ATR multiples")
tpRR      = input.float(${params.takeProfitRr}, "Take Profit (R:R)", group="Risk Management", tooltip="Risk to reward multiplier for take profit target")
showDebug = input.bool(false, "Show Real-Time Debug Panel", group="Debug", tooltip="Displays live indicator levels and signal status in top-right monitor")

fastEma = ta.ema(close, fastLen)
slowEma = ta.ema(close, slowLen)
rsiVal  = ta.rsi(close, rsiLen)
atrVal  = ta.atr(14)
[macdLine, signalLine, macdHist] = ta.macd(close, 12, 26, 9)

plot(fastEma, "Fast EMA", color=color.new(#2962FF, 0), linewidth=2)
plot(slowEma, "Slow EMA", color=color.new(#F59E0B, 0), linewidth=2)

longCond = ${
    strategy.engineType === 'macd_trend'
      ? 'ta.crossover(macdHist, 0) and close > slowEma'
      : strategy.engineType === 'vwap_pullback'
        ? 'close > slowEma and low <= fastEma and close > fastEma'
        : 'ta.crossover(fastEma, slowEma) and rsiVal < rsiOB'
  }
shortCond = ${
    strategy.engineType === 'macd_trend'
      ? 'ta.crossunder(macdHist, 0) and close < slowEma'
      : strategy.engineType === 'vwap_pullback'
        ? 'close < slowEma and high >= fastEma and close < fastEma'
        : 'ta.crossunder(fastEma, slowEma) and rsiVal > rsiOS'
  }

if (longCond and strategy.position_size == 0)
    sl = close - atrVal * atrMultSL
    tp = close + (close - sl) * tpRR
    strategy.entry("Long", strategy.long)
    strategy.exit("Exit Long", "Long", stop=sl, limit=tp)

if (shortCond and strategy.position_size == 0)
    sl = close + atrVal * atrMultSL
    tp = close - (sl - close) * tpRR
    strategy.entry("Short", strategy.short)
    strategy.exit("Exit Short", "Short", stop=sl, limit=tp)

var table dbgTable = na
if showDebug and barstate.islast
    dbgTable := table.new(position.top_right, 2, 4, bgcolor=color.new(color.black, 75), border_width=1)
    table.cell(dbgTable, 0, 0, "Signal", text_color=color.white)
    table.cell(dbgTable, 1, 0, longCond ? "BUY" : shortCond ? "SELL" : "NEUTRAL", text_color=longCond ? color.green : shortCond ? color.red : color.gray)
    table.cell(dbgTable, 0, 1, "Fast EMA", text_color=color.white)
    table.cell(dbgTable, 1, 1, str.tostring(fastEma, format.mintick), text_color=color.blue)
    table.cell(dbgTable, 0, 2, "Slow EMA", text_color=color.white)
    table.cell(dbgTable, 1, 2, str.tostring(slowEma, format.mintick), text_color=color.orange)
    table.cell(dbgTable, 0, 3, "RSI", text_color=color.white)
    table.cell(dbgTable, 1, 3, str.tostring(rsiVal, "#.#"), text_color=color.yellow)
`;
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
    /(pivothigh|pivotlow|box\.new|fvg|fair value gap|order block|bos|choch|sweep|liquidity|supply|demand|price action|engulf|highest\(|lowest\()/i.test(
      lower,
    );
  const hasEmaCross =
    /(ta\.ema|ta\.sma)/.test(lower) &&
    /(crossover|crossunder|ema\s*\(|sma\s*\()/i.test(lower);

  let engineType: StrategyEngineType = 'price_action';
  if (hasPriceActionTokens && !hasEmaCross) {
    engineType = 'price_action';
  } else if (/ta\.bb\(|bbupper|bblower/i.test(lower)) {
    engineType = 'bollinger_breakout';
  } else if (/ta\.macd\(|macdhist/i.test(lower)) {
    engineType = 'macd_trend';
  } else if (/ta\.vwap/i.test(lower)) {
    engineType = 'vwap_pullback';
  } else if (/session|killzone|rangehigh|rangelow/i.test(lower) && !hasEmaCross) {
    engineType = 'session_breakout';
  } else if (/ta\.rsi\(/.test(lower) && !hasEmaCross) {
    engineType = 'rsi_reversion';
  } else if (hasEmaCross) {
    engineType = 'ema_crossover';
  }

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
  if (/ta\.ema\([^,]+,\s*fastLen/i.test(pineCode)) addInd('ema', fastPeriod, '#2962FF');
  if (/ta\.ema\([^,]+,\s*slowLen/i.test(pineCode)) addInd('ema', slowPeriod, '#F59E0B');
  if (/ta\.sma\([^,]+,\s*fastLen/i.test(pineCode)) addInd('sma', fastPeriod, '#2962FF');
  if (/ta\.sma\([^,]+,\s*slowLen/i.test(pineCode)) addInd('sma', slowPeriod, '#F59E0B');
  if (/ta\.vwap/i.test(pineCode)) addInd('vwap', 1, '#7C3AED');
  if (/ta\.bb\(/i.test(pineCode)) {
    addInd('bb', extractInt(/bbLen\s*=\s*(?:input\.int\()?(\d+)/i, Math.max(10, slowPeriod), 5, 100), '#2962FF');
  }
  if (/ta\.rsi\(/i.test(pineCode)) addInd('rsi', rsiPeriod, '#8B5CF6');
  if (/ta\.macd\(/i.test(pineCode)) addInd('macd', 12, '#2962FF');
  if (/ta\.stoch\(/i.test(pineCode)) addInd('stoch', 14, '#2962FF');
  if (/ta\.supertrend\(/i.test(pineCode)) addInd('supertrend', 10, '#089981');
  if (/ta\.atr\(/i.test(pineCode)) addInd('atr', 14, '#787B86');

  // Extract executable structural & indicator conditions
  const longConditions: ExecutableEntryCondition[] = [];
  const shortConditions: ExecutableEntryCondition[] = [];
  if (/(sweep|liq_sweep|bullsweep|bearsweep)/i.test(pineCode)) {
    longConditions.push({
      type: 'liquidity_sweep_low',
      lookback: swingPeriod,
      recent_window: 12,
      label: 'Bullish liquidity sweep below swing low',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'liquidity_sweep_high',
      lookback: swingPeriod,
      recent_window: 12,
      label: 'Bearish liquidity sweep above swing high',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/\bbos\b|break of structure|bullbos|bearbos/i.test(pineCode)) {
    longConditions.push({
      type: 'bos_bull',
      lookback: swingPeriod,
      recent_window: 10,
      label: 'Bullish Break of Structure (BOS)',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'bos_bear',
      lookback: swingPeriod,
      recent_window: 10,
      label: 'Bearish Break of Structure (BOS)',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/\bchoch\b|change of character/i.test(pineCode)) {
    longConditions.push({
      type: 'choch_bull',
      lookback: swingPeriod,
      recent_window: 10,
      label: 'Bullish Change of Character (CHOCH)',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'choch_bear',
      lookback: swingPeriod,
      recent_window: 10,
      label: 'Bearish Change of Character (CHOCH)',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/\bfvg\b|fair value gap/i.test(pineCode)) {
    longConditions.push({
      type: 'fvg_retest_bull',
      lookback: swingPeriod,
      recent_window: 12,
      label: 'Bullish Fair Value Gap (FVG) retest',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'fvg_retest_bear',
      lookback: swingPeriod,
      recent_window: 12,
      label: 'Bearish Fair Value Gap (FVG) retest',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/order block|\bdemand\b|\bsupply\b/i.test(pineCode)) {
    longConditions.push({
      type: 'demand_zone_touch',
      lookback: swingPeriod,
      recent_window: 6,
      label: 'Demand / Order Block zone touch',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'supply_zone_touch',
      lookback: swingPeriod,
      recent_window: 6,
      label: 'Supply / Order Block zone touch',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/engulf/i.test(pineCode)) {
    longConditions.push({
      type: 'engulfing_bull',
      recent_window: 3,
      label: 'Bullish engulfing confirmation',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'engulfing_bear',
      recent_window: 3,
      label: 'Bearish engulfing confirmation',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (compiledIndicators.some((i) => i.type === 'ema') && hasEmaCross) {
    longConditions.push({
      type: 'ema_cross_up',
      fast: fastPeriod,
      slow: slowPeriod,
      label: `EMA(${fastPeriod}) crosses above EMA(${slowPeriod})`,
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'ema_cross_down',
      fast: fastPeriod,
      slow: slowPeriod,
      label: `EMA(${fastPeriod}) crosses below EMA(${slowPeriod})`,
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (compiledIndicators.some((i) => i.type === 'macd')) {
    longConditions.push({
      type: 'macd_cross_up',
      label: 'MACD crosses above signal line',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'macd_cross_down',
      label: 'MACD crosses below signal line',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (compiledIndicators.some((i) => i.type === 'rsi')) {
    longConditions.push({
      type: 'rsi_cross_above',
      period: rsiPeriod,
      level: rsiOversold,
      label: `RSI(${rsiPeriod}) crosses above ${rsiOversold}`,
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'rsi_cross_below',
      period: rsiPeriod,
      level: rsiOverbought,
      label: `RSI(${rsiPeriod}) crosses below ${rsiOverbought}`,
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (compiledIndicators.some((i) => i.type === 'stoch')) {
    longConditions.push({
      type: 'stoch_cross_up',
      period: 14,
      signal: 3,
      label: 'Stochastic %K crosses above %D',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'stoch_cross_down',
      period: 14,
      signal: 3,
      label: 'Stochastic %K crosses below %D',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (compiledIndicators.some((i) => i.type === 'supertrend')) {
    longConditions.push({
      type: 'supertrend_bull',
      period: 10,
      label: 'Supertrend bullish trend',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'supertrend_bear',
      period: 10,
      label: 'Supertrend bearish trend',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/\bfib\b|0\.618|0\.5\b/i.test(pineCode)) {
    longConditions.push({
      type: 'fib_retracement_bull',
      entry_pct: 0.618,
      label: 'Fibonacci 0.618 bullish retracement',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'fib_retracement_bear',
      entry_pct: 0.618,
      label: 'Fibonacci 0.618 bearish retracement',
      source_citation: 'Pine Editor Script v6',
    });
  }
  if (/\btrendline\b/i.test(pineCode)) {
    longConditions.push({
      type: 'trendline_bounce_bull',
      lookback: swingPeriod,
      label: 'Support trendline bounce',
      source_citation: 'Pine Editor Script v6',
    });
    shortConditions.push({
      type: 'trendline_bounce_bear',
      lookback: swingPeriod,
      label: 'Resistance trendline rejection',
      source_citation: 'Pine Editor Script v6',
    });
  }

  const isOrderedSeq = /barssince\(|sequence|sweep.*bos|bos.*fvg/i.test(pineCode);
  const compiledExecLogic: ExecutableStrategyLogic | undefined =
    longConditions.length > 0 || shortConditions.length > 0 || compiledIndicators.length > 0
      ? {
          direction: 'both',
          execution_mode: isOrderedSeq && longConditions.length > 1 ? 'ordered_sequence' : 'all_conditions',
          session_filter: [],
          htf_timeframe: /\b(d1|daily|htf)\b/i.test(pineCode) ? '1d' : undefined,
          indicators: compiledIndicators,
          long_conditions: longConditions,
          short_conditions: shortConditions,
          stop_loss_rule: {
            mode: 'atr_multiple',
            value: stopLossAtrMult,
            lookback: swingPeriod,
            description: `Structural / ATR(${stopLossAtrMult}x) stop loss`,
            source_citation: 'Pine Editor Script v6',
          },
          take_profit_rule: {
            mode: 'fixed_rr',
            value: takeProfitRr,
            description: `${takeProfitRr}R Risk:Reward target`,
            source_citation: 'Pine Editor Script v6',
          },
          fidelity_status: 'EXACT_COMPILED',
          missing_details: [],
        }
      : undefined;

  const methodology =
    engineType === 'price_action'
      ? 'Pure Price Action & Market Structure (Pine v6)'
      : `Compiled from Pine Script v6 (${engineType})`;

  const entryRules =
    longConditions.length > 0
      ? longConditions.map((c) => c.label)
      : engineType === 'price_action'
        ? [
            `Identify swing highs/lows (${swingPeriod}-bar pivots) and key structural supply/demand zones.`,
            'Wait for liquidity sweep rejection wick or displacement Break of Structure (BOS) before entry.',
          ]
        : [
            `Pine Script v6 signal engine compiled as ${engineType} (Fast=${fastPeriod}, Slow=${slowPeriod}, RSI=${rsiPeriod}).`,
          ];

  const exitRules = [
    `Place structural / ATR(${stopLossAtrMult}x) stop loss at invalidation level.`,
    `Take Profit at ${takeProfitRr}R Risk:Reward target.`,
  ];

  const description = `Compiled from Pine Script v6 into StratView Custom Study (${engineType}).`;
  const visualSpec = buildVisualSpecForStrategy(
    engineType,
    methodology,
    entryRules,
    description,
    swingPeriod,
    'Compiled directly from Pine Editor v6',
  );
  if (compiledIndicators.some((ind) => ind.type === 'ema' || ind.type === 'sma')) {
    visualSpec.showEmaLines = true;
  }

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
    compilerSpec: compiledExecLogic
      ? {
          learning_stage: '03_IMPLEMENTED',
          explicit_entry_rules: entryRules.map((r, i) => ({
            id: `pine-entry-${i + 1}`,
            description: r,
            source_citation: 'Pine Editor Script v6',
            status: 'EXPLICIT' as const,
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
          unspecified_rules: [],
          visual_style: [],
          golden_examples: [],
          executable_logic: compiledExecLogic,
        }
      : undefined,
  };
}
