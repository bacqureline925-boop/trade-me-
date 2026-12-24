import type {
  AuditFinding,
  AuditFindingCategory,
  AuditFindingSeverity,
  CanonicalConditionSpec,
  CanonicalExecutableIR,
  PineCodeAuditReport,
} from '../src/types/trading';
import {
  PINE_TF_CODE_MAP,
  UNSUPPORTED_PINE_CONSTRUCTS,
  computeCodeFingerprint,
} from '../src/lib/canonicalStrategyIR';

export const PINE_AUDITOR_VERSION = '2b.2';

function sanitizePineId(raw: string): string {
  return String(raw).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function sdVarPrefix(pivotLen: number, impulseMult: number): string {
  return `sd_${pivotLen}_${String(impulseMult).replace('.', '_')}`;
}

function srVarPrefix(windowStr: string, tz: string): string {
  return `sr_${sanitizePineId(windowStr)}_${sanitizePineId(tz)}`;
}

/**
 * Strips Pine Script line comments (`//...`) and replaces string literal contents
 * with empty placeholders while preserving newlines, so comment spoofing or
 * keyword stuffing inside strings cannot fool the auditor.
 */
export function stripPineCommentsAndStrings(source: string): {
  codeOnly: string;
  codeWithoutComments: string;
  lines: string[];
  rawLines: string[];
} {
  const normalized = String(source || '').replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');
  const codeLines: string[] = [];
  const noCommentLines: string[] = [];

  for (const raw of rawLines) {
    let inSingle = false;
    let inDouble = false;
    let noComment = '';
    let codeOnly = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      const next = raw[i + 1];
      if (!inSingle && !inDouble && ch === '/' && next === '/') {
        break; // line comment
      }
      if (ch === '\\' && (inSingle || inDouble)) {
        noComment += ch + (next ?? '');
        i++;
        continue;
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
        noComment += ch;
        codeOnly += '"';
        continue;
      }
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
        noComment += ch;
        codeOnly += "'";
        continue;
      }
      noComment += ch;
      if (!inSingle && !inDouble) {
        codeOnly += ch;
      }
    }
    noCommentLines.push(noComment);
    codeLines.push(codeOnly);
  }

  return {
    codeOnly: codeLines.join('\n'),
    codeWithoutComments: noCommentLines.join('\n'),
    lines: codeLines,
    rawLines,
  };
}

function findLineNumber(lines: string[], pattern: RegExp): number | undefined {
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  return undefined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function numClose(a: number, b: number, tol = 1e-4): boolean {
  return Math.abs(a - b) <= tol;
}

/**
 * Extracts the exact RHS expression of `<varName>_raw = <expr>` from comment-stripped code.
 */
function extractAssignedExpr(lines: string[], varName: string): { expr: string; line: number } | null {
  const re = new RegExp(`^\\s*${escapeRegExp(varName)}\\s*=\\s*(.+?)\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (m) return { expr: m[1].trim(), line: i + 1 };
  }
  return null;
}

function extractStrategyHeader(codeWithoutComments: string): string {
  const m = codeWithoutComments.match(/^\s*strategy\s*\(([\s\S]*?)\)\s*$/m);
  return m ? m[1] : '';
}

/**
 * Extracts argument lists for every call to `fnName(...)` while respecting
 * nested parentheses (e.g. `request.security(syminfo.tickerid, "240", f_x()[1], lookahead=...)`).
 */
function extractCallArgs(code: string, fnName: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${escapeRegExp(fnName)}\\s*\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      i++;
    }
    if (depth === 0) {
      out.push(code.slice(start, i - 1).trim());
    }
  }
  return out;
}

function extractNumericArg(text: string, argName: string): number | null {
  const m = text.match(new RegExp(`\\b${escapeRegExp(argName)}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`));
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function extractBoolArg(text: string, argName: string): boolean | null {
  const m = text.match(new RegExp(`\\b${escapeRegExp(argName)}\\s*=\\s*(true|false)\\b`));
  if (!m) return null;
  return m[1] === 'true';
}

function extractDeclaredIndicatorsFromCode(codeOnly: string): Array<{
  kind: 'ema' | 'sma' | 'rsi' | 'macd' | 'bb' | 'vwap' | 'stoch' | 'supertrend' | 'atr';
  label: string;
  params: number[];
}> {
  const out: Array<{
    kind: 'ema' | 'sma' | 'rsi' | 'macd' | 'bb' | 'vwap' | 'stoch' | 'supertrend' | 'atr';
    label: string;
    params: number[];
  }> = [];

  for (const m of codeOnly.matchAll(/\bta\.ema\s*\(\s*[^,]+,\s*(\d+)\s*\)/g)) {
    out.push({ kind: 'ema', label: `ta.ema(${m[1]})`, params: [Number(m[1])] });
  }
  for (const m of codeOnly.matchAll(/\bta\.sma\s*\(\s*[^,]+,\s*(\d+)\s*\)/g)) {
    out.push({ kind: 'sma', label: `ta.sma(${m[1]})`, params: [Number(m[1])] });
  }
  for (const m of codeOnly.matchAll(/\bta\.rsi\s*\(\s*[^,]+,\s*(\d+)\s*\)/g)) {
    out.push({ kind: 'rsi', label: `ta.rsi(${m[1]})`, params: [Number(m[1])] });
  }
  for (const m of codeOnly.matchAll(/\bta\.macd\s*\(\s*[^,]+,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g)) {
    out.push({
      kind: 'macd',
      label: `ta.macd(${m[1]},${m[2]},${m[3]})`,
      params: [Number(m[1]), Number(m[2]), Number(m[3])],
    });
  }
  for (const m of codeOnly.matchAll(/\bta\.bb\s*\(\s*[^,]+,\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)\s*\)/g)) {
    out.push({ kind: 'bb', label: `ta.bb(${m[1]},${m[2]})`, params: [Number(m[1]), Number(m[2])] });
  }
  if (/\bta\.vwap\s*\(/.test(codeOnly)) {
    out.push({ kind: 'vwap', label: 'ta.vwap', params: [1] });
  }
  for (const m of codeOnly.matchAll(/\bta\.stoch\s*\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*(\d+)\s*\)/g)) {
    out.push({ kind: 'stoch', label: `ta.stoch(${m[1]})`, params: [Number(m[1])] });
  }
  for (const m of codeOnly.matchAll(/\bta\.supertrend\s*\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+)\s*\)/g)) {
    out.push({
      kind: 'supertrend',
      label: `ta.supertrend(${m[1]},${m[2]})`,
      params: [Number(m[2]), Number(m[1])],
    });
  }
  for (const m of codeOnly.matchAll(/\bta\.atr\s*\(\s*(\d+)\s*\)/g)) {
    out.push({ kind: 'atr', label: `ta.atr(${m[1]})`, params: [Number(m[1])] });
  }
  return out;
}

function getExpectedIndicatorsFromIR(ir: CanonicalExecutableIR): {
  ema: Set<number>;
  sma: Set<number>;
  rsi: Set<number>;
  macd: Set<string>;
  bb: Set<string>;
  vwap: boolean;
  stoch: Set<number>;
  supertrend: Set<string>;
  atr: Set<number>;
  volSma: Set<number>;
} {
  const ema = new Set<number>();
  const sma = new Set<number>();
  const rsi = new Set<number>();
  const macd = new Set<string>();
  const bb = new Set<string>();
  const stoch = new Set<number>();
  const supertrend = new Set<string>();
  const atr = new Set<number>([14]); // ATR(14) is baseline for SL & structural checks
  const volSma = new Set<number>();
  let vwap = false;

  for (const ind of ir.indicators) {
    if (ind.type === 'ema') ema.add(ind.period);
    else if (ind.type === 'sma') sma.add(ind.period);
    else if (ind.type === 'rsi') rsi.add(ind.period);
    else if (ind.type === 'vwap') vwap = true;
    else if (ind.type === 'atr') atr.add(ind.period);
  }

  for (const c of [...ir.longConditions, ...ir.shortConditions]) {
    if (c.type === 'ema_cross_up' || c.type === 'ema_cross_down') {
      ema.add(c.fast);
      ema.add(c.slow);
    } else if (c.type === 'price_above_ema' || c.type === 'price_below_ema') {
      ema.add(c.period);
    } else if (c.type === 'sma_cross_up' || c.type === 'sma_cross_down') {
      sma.add(c.fast);
      sma.add(c.slow);
    } else if (c.type === 'price_above_sma' || c.type === 'price_below_sma') {
      sma.add(c.period);
    } else if (
      c.type === 'rsi_cross_above' ||
      c.type === 'rsi_cross_below' ||
      c.type === 'rsi_above' ||
      c.type === 'rsi_below'
    ) {
      rsi.add(c.period);
    } else if (c.type === 'macd_cross_up' || c.type === 'macd_cross_down') {
      macd.add(`${c.fast},${c.slow},${Math.max(2, c.signal)}`);
    } else if (
      c.type === 'bb_break_up' ||
      c.type === 'bb_break_down' ||
      c.type === 'bb_touch_low' ||
      c.type === 'bb_touch_high'
    ) {
      bb.add(`${c.period},${c.std}`);
    } else if (c.type === 'price_above_vwap' || c.type === 'price_below_vwap') {
      vwap = true;
    } else if (
      c.type === 'stoch_cross_up' ||
      c.type === 'stoch_cross_down' ||
      c.type === 'stoch_oversold' ||
      c.type === 'stoch_overbought'
    ) {
      const stochSig = Math.max(2, c.signal === 9 ? 3 : c.signal);
      stoch.add(c.period);
      sma.add(3); // ta.sma(ta.stoch(...), 3)
      sma.add(stochSig);
    } else if (c.type === 'supertrend_bull' || c.type === 'supertrend_bear') {
      supertrend.add(`${Math.max(5, c.period)},${Math.max(1, c.std)}`);
    } else if (c.type === 'volume_spike') {
      volSma.add(c.period);
      sma.add(c.period);
    }
  }

  return { ema, sma, rsi, macd, bb, vwap, stoch, supertrend, atr, volSma };
}

function validateConditionExpression(
  cond: CanonicalConditionSpec,
  expr: string,
  line: number,
  addFinding: (
    severity: AuditFindingSeverity,
    category: AuditFindingCategory,
    ruleRef: string,
    message: string,
    expected?: string,
    actual?: string,
    ln?: number,
  ) => void,
): boolean {
  const lb = cond.lookback;
  const bodyPct = (cond.min_body_pct / 100).toFixed(2);
  const wickRatio = cond.wick_ratio.toFixed(2);
  const halfLb = Math.max(2, Math.floor(lb / 2));
  const halfRoundLb = Math.max(2, Math.round(lb / 2));
  const stochSig = Math.max(2, cond.signal === 9 ? 3 : cond.signal);
  const bbKey = `bb_${cond.period}_${String(cond.std).replace('.', '_')}`;
  const macdKey = `macd_${cond.fast}_${cond.slow}_${Math.max(2, cond.signal)}`;
  const stochKey = `stoch_${cond.period}_${stochSig}`;
  const stKey = `st_${Math.max(5, cond.period)}_${String(Math.max(1, cond.std)).replace('.', '_')}`;

  const requireSubstring = (sub: string, label: string): boolean => {
    if (!expr.includes(sub)) {
      addFinding(
        'CRITICAL',
        'altered_parameter',
        cond.id,
        `${cond.id} (${cond.type}) is missing required Pine token "${sub}" (${label}).`,
        sub,
        expr,
        line,
      );
      return false;
    }
    return true;
  };

  let ok = true;
  switch (cond.type) {
    case 'liquidity_sweep_low':
      ok =
        requireSubstring(`ta.lowest(low[1], ${lb})`, 'sweep low lookback') &&
        requireSubstring('low <', 'sweep wick pierce') &&
        requireSubstring('close >', 'reclaim close');
      break;
    case 'liquidity_sweep_high':
      ok =
        requireSubstring(`ta.highest(high[1], ${lb})`, 'sweep high lookback') &&
        requireSubstring('high >', 'sweep wick pierce') &&
        requireSubstring('close <', 'reclaim close');
      break;
    case 'bos_bull':
      ok =
        requireSubstring(`ta.highest(high[1], ${lb})`, 'BOS bull high[1]') &&
        requireSubstring(`ta.highest(high[2], ${lb})`, 'BOS bull high[2]') &&
        requireSubstring(`* ${bodyPct}`, 'BOS min body %');
      break;
    case 'choch_bull':
      ok =
        requireSubstring(`ta.lowest(low[1], ${halfLb})`, 'CHoCH recent low') &&
        requireSubstring(`ta.highest(high[1], ${lb})`, 'CHoCH break high') &&
        requireSubstring(`* ${bodyPct}`, 'CHoCH min body %');
      break;
    case 'bos_bear':
      ok =
        requireSubstring(`ta.lowest(low[1], ${lb})`, 'BOS bear low[1]') &&
        requireSubstring(`ta.lowest(low[2], ${lb})`, 'BOS bear low[2]') &&
        requireSubstring(`* ${bodyPct}`, 'BOS min body %');
      break;
    case 'choch_bear':
      ok =
        requireSubstring(`ta.highest(high[1], ${halfLb})`, 'CHoCH recent high') &&
        requireSubstring(`ta.lowest(low[1], ${lb})`, 'CHoCH break low') &&
        requireSubstring(`* ${bodyPct}`, 'CHoCH min body %');
      break;
    case 'fvg_retest_bull':
      ok =
        requireSubstring('bullFvgTop', 'bull FVG top tracker') &&
        requireSubstring('bullFvgBot', 'bull FVG bottom tracker') &&
        requireSubstring(`* ${cond.entry_pct.toFixed(3)}`, 'FVG entry pct');
      break;
    case 'fvg_retest_bear':
      ok =
        requireSubstring('bearFvgTop', 'bear FVG top tracker') &&
        requireSubstring('bearFvgBot', 'bear FVG bottom tracker') &&
        requireSubstring(`* ${cond.entry_pct.toFixed(3)}`, 'FVG entry pct');
      break;
    case 'order_block_retest_bull':
      ok = requireSubstring('bullObTop', 'bull OB top') && requireSubstring('bullObBot', 'bull OB bot');
      break;
    case 'order_block_retest_bear':
      ok = requireSubstring('bearObTop', 'bear OB top') && requireSubstring('bearObBot', 'bear OB bot');
      break;
    case 'sr_level_bounce_bull':
      ok = requireSubstring(`ta.lowest(low[1], ${lb})`, 'support lookback') && requireSubstring('atrVal * 0.35', 'buffer');
      break;
    case 'sr_level_bounce_bear':
      ok = requireSubstring(`ta.highest(high[1], ${lb})`, 'resistance lookback') && requireSubstring('atrVal * 0.35', 'buffer');
      break;
    case 'engulfing_bull':
      ok = requireSubstring('close > open', 'bull bar') && requireSubstring('close[1] < open[1]', 'prior bear');
      break;
    case 'engulfing_bear':
      ok = requireSubstring('close < open', 'bear bar') && requireSubstring('close[1] > open[1]', 'prior bull');
      break;
    case 'pin_bar_bull':
      ok = requireSubstring('math.min(open, close) - low', 'lower wick') && requireSubstring(`* ${wickRatio}`, 'wick ratio');
      break;
    case 'pin_bar_bear':
      ok = requireSubstring('high - math.max(open, close)', 'upper wick') && requireSubstring(`* ${wickRatio}`, 'wick ratio');
      break;
    case 'inside_bar_break_up':
      ok = requireSubstring('high[1] <= high[2]', 'inside bar high') && requireSubstring('close > high[2]', 'break up');
      break;
    case 'inside_bar_break_down':
      ok = requireSubstring('low[1] >= low[2]', 'inside bar low') && requireSubstring('close < low[2]', 'break down');
      break;
    case 'displacement_candle_bull':
      ok = requireSubstring('close > open', 'bull close') && requireSubstring(`* ${bodyPct}`, 'body pct') && requireSubstring('atrVal * 0.90', 'ATR mult');
      break;
    case 'displacement_candle_bear':
      ok = requireSubstring('close < open', 'bear close') && requireSubstring(`* ${bodyPct}`, 'body pct') && requireSubstring('atrVal * 0.90', 'ATR mult');
      break;
    case 'trend_structure_bull':
      ok = requireSubstring(`ta.highest(high, ${halfRoundLb})`, 'HH') && requireSubstring(`ta.lowest(low, ${halfRoundLb})`, 'HL');
      break;
    case 'trend_structure_bear':
      ok = requireSubstring(`ta.lowest(low, ${halfRoundLb})`, 'LL') && requireSubstring(`ta.highest(high, ${halfRoundLb})`, 'LH');
      break;
    case 'ema_cross_up':
      ok = requireSubstring(`ta.crossover(ema_${cond.fast}, ema_${cond.slow})`, 'EMA crossover');
      break;
    case 'ema_cross_down':
      ok = requireSubstring(`ta.crossunder(ema_${cond.fast}, ema_${cond.slow})`, 'EMA crossunder');
      break;
    case 'price_above_ema':
      ok = requireSubstring(`close > ema_${cond.period}`, 'close > EMA');
      break;
    case 'price_below_ema':
      ok = requireSubstring(`close < ema_${cond.period}`, 'close < EMA');
      break;
    case 'sma_cross_up':
      ok = requireSubstring(`ta.crossover(sma_${cond.fast}, sma_${cond.slow})`, 'SMA crossover');
      break;
    case 'sma_cross_down':
      ok = requireSubstring(`ta.crossunder(sma_${cond.fast}, sma_${cond.slow})`, 'SMA crossunder');
      break;
    case 'price_above_sma':
      ok = requireSubstring(`close > sma_${cond.period}`, 'close > SMA');
      break;
    case 'price_below_sma':
      ok = requireSubstring(`close < sma_${cond.period}`, 'close < SMA');
      break;
    case 'price_above_vwap':
      ok = requireSubstring('close > vwapVal', 'close > VWAP');
      break;
    case 'price_below_vwap':
      ok = requireSubstring('close < vwapVal', 'close < VWAP');
      break;
    case 'rsi_cross_above':
      ok = requireSubstring(`ta.crossover(rsi_${cond.period}, ${cond.level})`, 'RSI crossover');
      break;
    case 'rsi_cross_below':
      ok = requireSubstring(`ta.crossunder(rsi_${cond.period}, ${cond.level})`, 'RSI crossunder');
      break;
    case 'rsi_above':
      ok = requireSubstring(`rsi_${cond.period} > ${cond.level}`, 'RSI > level');
      break;
    case 'rsi_below':
      ok = requireSubstring(`rsi_${cond.period} < ${cond.level}`, 'RSI < level');
      break;
    case 'macd_cross_up':
      ok = requireSubstring(`ta.crossover(${macdKey}_line, ${macdKey}_sig)`, 'MACD crossover');
      break;
    case 'macd_cross_down':
      ok = requireSubstring(`ta.crossunder(${macdKey}_line, ${macdKey}_sig)`, 'MACD crossunder');
      break;
    case 'bb_break_up':
      ok = requireSubstring(`ta.crossover(close, ${bbKey}_up)`, 'BB upper crossover');
      break;
    case 'bb_break_down':
      ok = requireSubstring(`ta.crossunder(close, ${bbKey}_lo)`, 'BB lower crossunder');
      break;
    case 'bb_touch_low':
      ok = requireSubstring(`low <= ${bbKey}_lo`, 'BB lower touch') && requireSubstring(`close >= ${bbKey}_lo`, 'BB reclaim');
      break;
    case 'bb_touch_high':
      ok = requireSubstring(`high >= ${bbKey}_up`, 'BB upper touch') && requireSubstring(`close <= ${bbKey}_up`, 'BB reject');
      break;
    case 'fib_retracement_bull': {
      const fibLen = Math.max(24, lb * 2);
      const hiBand = Math.max(0.35, cond.entry_pct - 0.12).toFixed(3);
      const loBand = Math.min(0.82, cond.entry_pct + 0.12).toFixed(3);
      ok =
        requireSubstring(`ta.highest(high[1], ${fibLen})`, 'fib high') &&
        requireSubstring(`* ${hiBand}`, 'fib hiBand') &&
        requireSubstring(`* ${loBand}`, 'fib loBand');
      break;
    }
    case 'fib_retracement_bear': {
      const fibLen = Math.max(24, lb * 2);
      const loBand = Math.max(0.35, cond.entry_pct - 0.12).toFixed(3);
      const hiBand = Math.min(0.82, cond.entry_pct + 0.12).toFixed(3);
      ok =
        requireSubstring(`ta.lowest(low[1], ${fibLen})`, 'fib low') &&
        requireSubstring(`* ${loBand}`, 'fib loBand') &&
        requireSubstring(`* ${hiBand}`, 'fib hiBand');
      break;
    }
    case 'stoch_cross_up':
      ok = requireSubstring(`ta.crossover(${stochKey}_k, ${stochKey}_d)`, 'Stoch cross up') && requireSubstring(`${stochKey}_k <= ${cond.level + 25}`, 'Stoch zone');
      break;
    case 'stoch_cross_down':
      ok = requireSubstring(`ta.crossunder(${stochKey}_k, ${stochKey}_d)`, 'Stoch cross down') && requireSubstring(`${stochKey}_k >= ${cond.level - 25}`, 'Stoch zone');
      break;
    case 'stoch_oversold':
      ok = requireSubstring(`${stochKey}_k < ${cond.level}`, 'Stoch oversold');
      break;
    case 'stoch_overbought':
      ok = requireSubstring(`${stochKey}_k > ${cond.level}`, 'Stoch overbought');
      break;
    case 'supertrend_bull':
      ok = requireSubstring(`${stKey}_dir < 0`, 'Supertrend bullish');
      break;
    case 'supertrend_bear':
      ok = requireSubstring(`${stKey}_dir > 0`, 'Supertrend bearish');
      break;
    case 'volume_spike':
      ok =
        requireSubstring(`ta.sma(volume[1], ${cond.period})`, 'Volume SMA period') &&
        requireSubstring(`* ${Math.max(1.1, cond.std).toFixed(2)}`, 'Volume spike mult');
      break;
    case 'demand_zone_touch': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const top =
        cond.zone_source === 'order_block'
          ? 'bullObTop'
          : cond.zone_source === 'fvg'
            ? 'bullFvgTop'
            : `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_demandTop`;
      const bot =
        cond.zone_source === 'order_block'
          ? 'bullObBot'
          : cond.zone_source === 'fvg'
            ? 'bullFvgBot'
            : `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_demandBot`;
      ok =
        requireSubstring(top, 'demand zone top') &&
        requireSubstring(bot, 'demand zone bot') &&
        requireSubstring(`atrVal * ${tol}`, 'demand touch tolerance');
      break;
    }
    case 'supply_zone_touch': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      const top =
        cond.zone_source === 'order_block'
          ? 'bearObTop'
          : cond.zone_source === 'fvg'
            ? 'bearFvgTop'
            : `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_supplyTop`;
      const bot =
        cond.zone_source === 'order_block'
          ? 'bearObBot'
          : cond.zone_source === 'fvg'
            ? 'bearFvgBot'
            : `${sdVarPrefix(cond.pivot_len!, cond.impulse_atr_mult!)}_supplyBot`;
      ok =
        requireSubstring(top, 'supply zone top') &&
        requireSubstring(bot, 'supply zone bot') &&
        requireSubstring(`atrVal * ${tol}`, 'supply touch tolerance');
      break;
    }
    case 'trendline_bounce_bull': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      ok =
        requireSubstring(`tl_${cond.pivot_len!}_bullProj`, 'bull trendline projection') &&
        requireSubstring(`atrVal * ${tol}`, 'trendline touch tolerance');
      break;
    }
    case 'trendline_bounce_bear': {
      const tol = (cond.touch_tolerance_atr ?? 0).toFixed(4);
      ok =
        requireSubstring(`tl_${cond.pivot_len!}_bearProj`, 'bear trendline projection') &&
        requireSubstring(`atrVal * ${tol}`, 'trendline touch tolerance');
      break;
    }
    case 'trendline_break_up':
      ok = requireSubstring(`tl_${cond.pivot_len!}_bearProj`, 'bear trendline break up');
      break;
    case 'trendline_break_down':
      ok = requireSubstring(`tl_${cond.pivot_len!}_bullProj`, 'bull trendline break down');
      break;
    case 'session_range_break_up': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      ok = requireSubstring(`${p}_inSess`, 'session gate') && requireSubstring(`${p}_prevHi`, 'prev session high');
      break;
    }
    case 'session_range_break_down': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      ok = requireSubstring(`${p}_inSess`, 'session gate') && requireSubstring(`${p}_prevLo`, 'prev session low');
      break;
    }
    case 'session_high_sweep': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      ok =
        requireSubstring(`${p}_inSess`, 'session gate') &&
        requireSubstring(`${p}_prevHi`, 'prev session high') &&
        requireSubstring('high >', 'session high sweep pierce');
      break;
    }
    case 'session_low_sweep': {
      const p = srVarPrefix(cond.session_window!, cond.session_tz!);
      ok =
        requireSubstring(`${p}_inSess`, 'session gate') &&
        requireSubstring(`${p}_prevLo`, 'prev session low') &&
        requireSubstring('low <', 'session low sweep pierce');
      break;
    }
    default:
      ok = false;
      addFinding('CRITICAL', 'unsupported_pine', cond.id, `Condition type "${cond.type}" cannot be audited.`);
      break;
  }
  return ok;
}

/**
 * Independent code-to-spec auditor inspecting executable Pine Script v6 statements
 * (with comments and string contents stripped so spoofing fails) against CanonicalExecutableIR.
 */
export function auditPineScriptAgainstIR(
  pineCode: string,
  ir: CanonicalExecutableIR,
): PineCodeAuditReport {
  const codeFingerprint = computeCodeFingerprint(pineCode);
  const { codeOnly, codeWithoutComments, lines } = stripPineCommentsAndStrings(pineCode);
  const noCommentLines = codeWithoutComments.split('\n');
  const findings: AuditFinding[] = [];
  const checks: PineCodeAuditReport['checks'] = [];

  const addFinding = (
    severity: AuditFindingSeverity,
    category: AuditFindingCategory,
    ruleRef: string,
    message: string,
    expected?: string,
    actual?: string,
    line?: number,
  ) => {
    findings.push({
      id: `audit-${findings.length + 1}`,
      severity,
      category,
      ruleRef,
      message,
      expected,
      actual,
      line,
    });
  };

  const versionMatch = pineCode.match(/^\s*\/\/@version=(\d+)/m);
  const pineVersion = versionMatch ? Number(versionMatch[1]) : null;
  const strategyHeader = extractStrategyHeader(codeWithoutComments);
  const isStrategy = Boolean(strategyHeader);
  const processOrdersOnClose = isStrategy ? extractBoolArg(strategyHeader, 'process_orders_on_close') : null;
  const calcOnEveryTick = isStrategy ? extractBoolArg(strategyHeader, 'calc_on_every_tick') : null;
  const pyramiding = isStrategy ? extractNumericArg(strategyHeader, 'pyramiding') : null;
  const commissionValue = isStrategy ? extractNumericArg(strategyHeader, 'commission_value') : null;
  const slippageTicks = isStrategy ? extractNumericArg(strategyHeader, 'slippage') : null;

  const indicatorCallsRaw = extractDeclaredIndicatorsFromCode(codeOnly);
  const htfRequests = extractCallArgs(codeWithoutComments, 'request.security');
  const entryCalls = Array.from(codeWithoutComments.matchAll(/\bstrategy\.entry\s*\(([^)]+)\)/g)).map(
    (m) => m[1].trim(),
  );
  const exitCalls = Array.from(codeWithoutComments.matchAll(/\bstrategy\.exit\s*\(([^)]+)\)/g)).map(
    (m) => m[1].trim(),
  );

  const hasLookaheadOn = /\bbarmerge\.lookahead_on\b/.test(codeOnly);
  const hasVarip = /\bvarip\b/.test(codeOnly);
  const hasSeqStateMachine = /\bvar\s+int\s+(?:long|short)StepBar_\d+\s*=\s*na\b/.test(codeOnly);

  const longRawVars = Array.from(
    new Set(Array.from(codeOnly.matchAll(/^\s*(longCond_\d+)_raw\s*=/gm)).map((m) => m[1])),
  );
  const shortRawVars = Array.from(
    new Set(Array.from(codeOnly.matchAll(/^\s*(shortCond_\d+)_raw\s*=/gm)).map((m) => m[1])),
  );

  const parsedSummary: PineCodeAuditReport['parsedSummary'] = {
    pineVersion,
    isStrategy,
    processOrdersOnClose,
    calcOnEveryTick,
    pyramiding,
    commissionValue,
    slippageTicks,
    indicatorCalls: indicatorCallsRaw.map((i) => i.label),
    htfRequests,
    entryCalls,
    exitCalls,
    longConditionCount: longRawVars.length,
    shortConditionCount: shortRawVars.length,
    hasSequenceStateMachine: hasSeqStateMachine,
    hasLookaheadOn,
    hasVarip,
  };

  // Gate 0: Blocked IR propagation
  if (ir.blocked) {
    for (const r of ir.blockedReasons) {
      addFinding('CRITICAL', 'blocked_ir', 'IR_GATE', r);
    }
    checks.push({
      id: 'ir_gate',
      label: 'Canonical IR Gate',
      passed: false,
      detail: `Blocked by ${ir.blockedReasons.length} canonical IR error(s).`,
    });
    if (entryCalls.length > 0) {
      addFinding(
        'CRITICAL',
        'unauthorized_addition',
        'BLOCKED_ENTRY_CALL',
        `Blocked strategy still contains ${entryCalls.length} executable strategy.entry() call(s).`,
        '0',
        String(entryCalls.length),
      );
    }
    return {
      auditorVersion: PINE_AUDITOR_VERSION,
      auditedAt: new Date().toISOString(),
      strategyId: ir.strategyId,
      strategyVersion: ir.strategyVersion,
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      codeFingerprint,
      status: 'BLOCKED',
      passed: false,
      checks,
      findings,
      parsedSummary,
    };
  }

  // Check 1: Header & Execution Assumptions
  let headerOk = true;
  if (pineVersion !== 6) {
    headerOk = false;
    addFinding('CRITICAL', 'header_or_syntax', 'PINE_VERSION', 'Expected //@version=6 header.', '6', String(pineVersion ?? 'missing'), 1);
  }
  if (!isStrategy) {
    headerOk = false;
    addFinding('CRITICAL', 'header_or_syntax', 'STRATEGY_HEADER', 'Executable code must declare strategy(...).');
  } else {
    const expectedProcessOnClose = ir.assumptions.fillMode === 'signal_close';
    if (processOrdersOnClose !== expectedProcessOnClose) {
      headerOk = false;
      addFinding(
        'CRITICAL',
        'execution_assumption_mismatch',
        'process_orders_on_close',
        `fillMode "${ir.assumptions.fillMode}" requires process_orders_on_close=${expectedProcessOnClose}.`,
        String(expectedProcessOnClose),
        String(processOrdersOnClose ?? 'missing'),
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    if (calcOnEveryTick !== false) {
      headerOk = false;
      addFinding(
        'CRITICAL',
        'repainting_lookahead',
        'calc_on_every_tick',
        'calc_on_every_tick must be explicitly set to false for deterministic bar-close parity.',
        'false',
        String(calcOnEveryTick ?? 'missing'),
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    if (pyramiding !== 0) {
      headerOk = false;
      addFinding(
        'ERROR',
        'execution_assumption_mismatch',
        'pyramiding',
        'allowPyramiding=false requires pyramiding=0 in Pine strategy header.',
        '0',
        String(pyramiding ?? 'missing'),
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    if (commissionValue === null || !numClose(commissionValue, ir.assumptions.commissionPct, 1e-3)) {
      headerOk = false;
      addFinding(
        'ERROR',
        'execution_assumption_mismatch',
        'commission_value',
        `Expected commission_value=${ir.assumptions.commissionPct.toFixed(4)} matching backtest assumptions.`,
        ir.assumptions.commissionPct.toFixed(4),
        String(commissionValue ?? 'missing'),
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    const expectedSlip = Math.max(0, Math.round(ir.assumptions.slippageBps));
    if (slippageTicks === null || slippageTicks !== expectedSlip) {
      headerOk = false;
      addFinding(
        'ERROR',
        'execution_assumption_mismatch',
        'slippage',
        `Expected slippage=${expectedSlip} matching backtest assumptions.`,
        String(expectedSlip),
        String(slippageTicks ?? 'missing'),
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    // Phase 2B.1: Position sizing mismatch is a BLOCKING CRITICAL error (never a warning)
    const qtyTypeMatch = strategyHeader.match(/\bdefault_qty_type\s*=\s*(strategy\.\w+)/);
    const actualQtyType = qtyTypeMatch?.[1] ?? 'missing';
    if (actualQtyType !== 'strategy.fixed') {
      headerOk = false;
      addFinding(
        'CRITICAL',
        'execution_assumption_mismatch',
        'default_qty_type',
        `Expected default_qty_type=strategy.fixed with explicit per-order qty=orderQty (got "${actualQtyType}"). Using strategy.percent_of_equity causes severe sizing divergence from fixed_risk_pct.`,
        'strategy.fixed',
        actualQtyType,
        findLineNumber(lines, /\bstrategy\s*\(/),
      );
    }
    const sizingModeMatch = codeWithoutComments.match(/\bsizingMode\s*=\s*input\.string\s*\(\s*["']([^"']+)["']/);
    if (!sizingModeMatch || sizingModeMatch[1] !== ir.assumptions.positionSizingMode) {
      headerOk = false;
      addFinding(
        'CRITICAL',
        'execution_assumption_mismatch',
        'sizingMode',
        `Expected sizingMode="${ir.assumptions.positionSizingMode}" matching Canonical IR.`,
        ir.assumptions.positionSizingMode,
        sizingModeMatch?.[1] ?? 'missing',
      );
    }
    const chkRiskFloat = (name: string, expected: number, tol = 1e-6) => {
      const m = codeWithoutComments.match(new RegExp(`\\b${name}\\s*=\\s*input\\.float\\s*\\(\\s*(-?\\d+(?:\\.\\d+)?(?:e-?\\d+)?)`, 'i'));
      const actual = m ? Number(m[1]) : NaN;
      if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
        headerOk = false;
        addFinding(
          'CRITICAL',
          'execution_assumption_mismatch',
          name,
          `Position sizing parameter "${name}" does not match Canonical IR.`,
          String(expected),
          Number.isFinite(actual) ? String(actual) : 'missing',
        );
      }
    };
    chkRiskFloat('riskPerTrade', ir.riskPerTradePct, 1e-4);
    chkRiskFloat('pointValue', ir.assumptions.pointValue ?? 1, 1e-6);
    chkRiskFloat('qtyStep', ir.assumptions.qtyStep ?? 0.0001, 1e-8);
    chkRiskFloat('minQty', ir.assumptions.minQty ?? 0.0001, 1e-8);
    chkRiskFloat('maxLeverage', ir.assumptions.maxLeverage ?? 100, 1e-4);

    const includeCostsMatch = codeWithoutComments.match(/\bincludeCostsInRisk\s*=\s*input\.bool\s*\(\s*(true|false)/);
    const expectedIncludeCosts = Boolean(ir.assumptions.includeCostsInRisk);
    if (!includeCostsMatch || (includeCostsMatch[1] === 'true') !== expectedIncludeCosts) {
      headerOk = false;
      addFinding(
        'CRITICAL',
        'execution_assumption_mismatch',
        'includeCostsInRisk',
        `Expected includeCostsInRisk=${expectedIncludeCosts} matching Canonical IR.`,
        String(expectedIncludeCosts),
        includeCostsMatch?.[1] ?? 'missing',
      );
    }

    const minBlocks = Math.max(1, entryCalls.length);
    const requiredSizingChecks: Array<{ key: string; re: RegExp; expected: string; minCount: number }> = [
      { key: 'riskDollar_equity', re: /\briskDollar\s*=\s*strategy\.equity\b/g, expected: 'riskDollar = strategy.equity * ...', minCount: minBlocks },
      { key: 'maxQtyByLev_equity', re: /\bmaxQtyByLev\s*=\s*\(\s*strategy\.equity\b/g, expected: 'maxQtyByLev = (strategy.equity * maxLeverage) / ...', minCount: minBlocks },
      { key: 'effRiskPerUnit', re: /\beffRiskPerUnit\b/g, expected: 'effRiskPerUnit', minCount: minBlocks * 2 },
      { key: 'orderQty', re: /\borderQty\b/g, expected: 'orderQty', minCount: minBlocks * 2 },
    ];
    for (const chk of requiredSizingChecks) {
      const count = (codeOnly.match(chk.re) || []).length;
      if (count < chk.minCount) {
        headerOk = false;
        addFinding(
          'CRITICAL',
          'execution_assumption_mismatch',
          `sizing_formula.${chk.key}`,
          `Missing required exact position sizing formula expression "${chk.expected}" (found ${count}, expected >= ${chk.minCount}).`,
          `${chk.expected} (x${chk.minCount})`,
          String(count),
        );
      }
    }
    for (const call of entryCalls) {
      if (!/\bqty\s*=\s*orderQty\b/.test(call)) {
        headerOk = false;
        addFinding(
          'CRITICAL',
          'execution_assumption_mismatch',
          'strategy.entry.qty',
          'Every strategy.entry() call must pass explicit qty=orderQty so Pine v6 matches canonical risk sizing.',
          'qty=orderQty',
          call,
        );
      }
    }
  }
  checks.push({
    id: 'header_assumptions',
    label: 'Header, Execution & Position Sizing',
    passed: headerOk,
    detail: headerOk
      ? '//@version=6, strategy.fixed + qty=orderQty exact sizing, pyramiding=0, calc_on_every_tick=false, fillMode, commission, and slippage match IR.'
      : 'One or more Pine header or position sizing rules critically diverge from IR.',
  });

  // Check 2: Unsupported Pine Constructs
  let unsupportedOk = true;
  for (const rule of UNSUPPORTED_PINE_CONSTRUCTS) {
    if (rule.pattern.test(codeOnly)) {
      unsupportedOk = false;
      addFinding(
        'CRITICAL',
        'unsupported_pine',
        rule.label,
        rule.reason,
        'absent',
        rule.label,
        findLineNumber(lines, rule.pattern),
      );
    }
  }
  checks.push({
    id: 'unsupported_constructs',
    label: 'Unsupported Pine Constructs',
    passed: unsupportedOk,
    detail: unsupportedOk ? 'No unsupported Pine v6 constructs detected.' : 'Detected unsupported Pine construct(s).',
  });

  // Check 3: Repainting & Lookahead Bias
  let repaintOk = true;
  if (hasLookaheadOn) {
    repaintOk = false;
    addFinding(
      'CRITICAL',
      'repainting_lookahead',
      'barmerge.lookahead_on',
      'Detected barmerge.lookahead_on (future-data leak / repainting risk).',
      'barmerge.lookahead_off',
      'barmerge.lookahead_on',
      findLineNumber(lines, /\bbarmerge\.lookahead_on\b/),
    );
  }
  if (hasVarip) {
    repaintOk = false;
    addFinding(
      'CRITICAL',
      'repainting_lookahead',
      'varip',
      'Detected varip intrabar state persistence, which breaks bar-close determinism.',
      'var',
      'varip',
      findLineNumber(lines, /\bvarip\b/),
    );
  }
  // Check negative bar indexing like close[-1]
  if (/\b(?:open|high|low|close|volume)\s*\[\s*-\d+\s*\]/.test(codeOnly)) {
    repaintOk = false;
    addFinding(
      'CRITICAL',
      'repainting_lookahead',
      'negative_offset',
      'Detected negative historical offset indexing (future bar access).',
      'non-negative offset',
      'negative offset',
      findLineNumber(lines, /\b(?:open|high|low|close|volume)\s*\[\s*-\d+\s*\]/),
    );
  }
  // Check signal/entry lines for barstate.isrealtime or barstate.islast gating
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/(longSignal|shortSignal|strategy\.entry)/.test(ln) && /barstate\.(isrealtime|islast)/.test(ln)) {
      repaintOk = false;
      addFinding(
        'CRITICAL',
        'repainting_lookahead',
        'barstate_gating',
        'Signal/entry logic must not depend on barstate.isrealtime or barstate.islast.',
        'barstate.isconfirmed',
        ln.trim(),
        i + 1,
      );
    }
  }
  // Check every request.security call uses [1] completed bar AND lookahead_off
  for (const req of htfRequests) {
    if (!/\blookahead\s*=\s*barmerge\.lookahead_off\b/.test(req)) {
      repaintOk = false;
      addFinding(
        'CRITICAL',
        'repainting_lookahead',
        'request.security.lookahead',
        'request.security() call must explicitly specify lookahead=barmerge.lookahead_off.',
        'lookahead=barmerge.lookahead_off',
        req,
      );
    }
    if (!/(?:\b(?:open|high|low|close|volume)\s*\[\s*1\s*\]|\)\s*\[\s*1\s*\])/.test(req)) {
      repaintOk = false;
      addFinding(
        'CRITICAL',
        'repainting_lookahead',
        'request.security.repaint',
        'request.security() must reference a completed previous HTF bar (e.g., close[1]/open[1]/fn()[1]) to prevent repainting.',
        'close[1] / open[1] / fn()[1]',
        req,
      );
    }
  }
  checks.push({
    id: 'repainting_lookahead',
    label: 'Repainting & Lookahead Safety',
    passed: repaintOk,
    detail: repaintOk
      ? 'No lookahead_on, varip, negative offsets, or unshifted request.security calls found.'
      : 'Detected repainting or lookahead violation(s) in executable Pine code.',
  });

  // Check 4: Indicators (no unauthorized additions, no missing required indicators)
  let indicatorsOk = true;
  const expectedInds = getExpectedIndicatorsFromIR(ir);
  const foundEma = new Set<number>();
  const foundSma = new Set<number>();
  const foundRsi = new Set<number>();
  const foundMacd = new Set<string>();
  const foundBb = new Set<string>();
  const foundStoch = new Set<number>();
  const foundSt = new Set<string>();
  let foundVwap = false;

  for (const call of indicatorCallsRaw) {
    if (call.kind === 'ema') {
      foundEma.add(call.params[0]);
      if (!expectedInds.ema.has(call.params[0])) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.ema',
          `Unauthorized extra EMA(${call.params[0]}) found in Pine code; not present in Canonical IR.`,
          Array.from(expectedInds.ema).join(',') || 'none',
          String(call.params[0]),
          findLineNumber(lines, new RegExp(`ta\\.ema\\s*\\([^,]+,\\s*${call.params[0]}\\s*\\)`)),
        );
      }
    } else if (call.kind === 'sma') {
      foundSma.add(call.params[0]);
      if (!expectedInds.sma.has(call.params[0])) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.sma',
          `Unauthorized extra SMA(${call.params[0]}) found in Pine code; not present in Canonical IR.`,
          Array.from(expectedInds.sma).join(',') || 'none',
          String(call.params[0]),
        );
      }
    } else if (call.kind === 'rsi') {
      foundRsi.add(call.params[0]);
      if (!expectedInds.rsi.has(call.params[0])) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.rsi',
          `Unauthorized extra RSI(${call.params[0]}) found in Pine code; not present in Canonical IR.`,
          Array.from(expectedInds.rsi).join(',') || 'none',
          String(call.params[0]),
        );
      }
    } else if (call.kind === 'macd') {
      const k = call.params.join(',');
      foundMacd.add(k);
      if (!expectedInds.macd.has(k)) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.macd',
          `Unauthorized or altered MACD(${k}) found in Pine code.`,
          Array.from(expectedInds.macd).join(' | ') || 'none',
          k,
        );
      }
    } else if (call.kind === 'bb') {
      const k = call.params.join(',');
      foundBb.add(k);
      if (!expectedInds.bb.has(k)) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.bb',
          `Unauthorized or altered Bollinger Bands(${k}) found in Pine code.`,
          Array.from(expectedInds.bb).join(' | ') || 'none',
          k,
        );
      }
    } else if (call.kind === 'vwap') {
      foundVwap = true;
      if (!expectedInds.vwap) {
        indicatorsOk = false;
        addFinding('CRITICAL', 'unauthorized_addition', 'ta.vwap', 'Unauthorized ta.vwap() call not in Canonical IR.');
      }
    } else if (call.kind === 'stoch') {
      foundStoch.add(call.params[0]);
      if (!expectedInds.stoch.has(call.params[0])) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.stoch',
          `Unauthorized or altered Stochastic(${call.params[0]}) found in Pine code.`,
        );
      }
    } else if (call.kind === 'supertrend') {
      const k = call.params.join(',');
      foundSt.add(k);
      if (!expectedInds.supertrend.has(k)) {
        indicatorsOk = false;
        addFinding(
          'CRITICAL',
          'unauthorized_addition',
          'ta.supertrend',
          `Unauthorized or altered Supertrend(${k}) found in Pine code.`,
        );
      }
    } else if (call.kind === 'atr') {
      if (!expectedInds.atr.has(call.params[0])) {
        indicatorsOk = false;
        addFinding(
          'ERROR',
          'unauthorized_addition',
          'ta.atr',
          `Unexpected ATR(${call.params[0]}) call not in Canonical IR.`,
        );
      }
    }
  }

  for (const p of expectedInds.ema) {
    if (!foundEma.has(p)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.ema', `Missing required EMA(${p}) declaration.`);
    }
  }
  for (const p of expectedInds.sma) {
    if (!foundSma.has(p)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.sma', `Missing required SMA(${p}) declaration.`);
    }
  }
  for (const p of expectedInds.rsi) {
    if (!foundRsi.has(p)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.rsi', `Missing required RSI(${p}) declaration.`);
    }
  }
  for (const k of expectedInds.macd) {
    if (!foundMacd.has(k)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.macd', `Missing required MACD(${k}) declaration.`);
    }
  }
  for (const k of expectedInds.bb) {
    if (!foundBb.has(k)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.bb', `Missing required Bollinger Bands(${k}) declaration.`);
    }
  }
  if (expectedInds.vwap && !foundVwap) {
    indicatorsOk = false;
    addFinding('CRITICAL', 'omitted_condition', 'ta.vwap', 'Missing required ta.vwap(hlc3) declaration.');
  }
  for (const p of expectedInds.stoch) {
    if (!foundStoch.has(p)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.stoch', `Missing required Stochastic(${p}) declaration.`);
    }
  }
  for (const k of expectedInds.supertrend) {
    if (!foundSt.has(k)) {
      indicatorsOk = false;
      addFinding('CRITICAL', 'omitted_condition', 'ta.supertrend', `Missing required Supertrend(${k}) declaration.`);
    }
  }
  checks.push({
    id: 'indicator_parity',
    label: 'Indicator Parity (No Additions / Omissions)',
    passed: indicatorsOk,
    detail: indicatorsOk
      ? 'Declared Pine indicators match Canonical IR with zero unauthorized additions.'
      : 'Indicator mismatch detected (missing or unauthorized indicator call).',
  });

  // Check 5: Entry Conditions & Exact Parameter Parity
  let condsOk = true;
  const expectedLongIds = new Set(ir.longConditions.map((c) => c.id));
  const expectedShortIds = new Set(ir.shortConditions.map((c) => c.id));

  for (const v of longRawVars) {
    if (!expectedLongIds.has(v)) {
      condsOk = false;
      addFinding('CRITICAL', 'unauthorized_addition', v, `Unauthorized extra long condition "${v}" present in Pine code.`);
    }
  }
  for (const v of shortRawVars) {
    if (!expectedShortIds.has(v)) {
      condsOk = false;
      addFinding('CRITICAL', 'unauthorized_addition', v, `Unauthorized extra short condition "${v}" present in Pine code.`);
    }
  }

  for (const cond of [...ir.longConditions, ...ir.shortConditions]) {
    if (cond.tf && cond.tf !== 'current') {
      const tfRawAssign = extractAssignedExpr(noCommentLines, `${cond.id}_raw`);
      const tfCode = PINE_TF_CODE_MAP[cond.tf];
      if (!tfRawAssign) {
        condsOk = false;
        addFinding('CRITICAL', 'omitted_condition', cond.id, `Missing per-condition HTF assignment "${cond.id}_raw".`);
      } else if (
        !tfRawAssign.expr.includes(`"${tfCode}"`) ||
        !tfRawAssign.expr.includes(`f_${cond.id}()[1]`) ||
        !tfRawAssign.expr.includes('barmerge.lookahead_off')
      ) {
        condsOk = false;
        addFinding(
          'CRITICAL',
          'timeframe_inconsistency',
          cond.id,
          `Per-condition HTF ${cond.id} must use request.security(..., "${tfCode}", f_${cond.id}()[1], lookahead=barmerge.lookahead_off).`,
          `"${tfCode}", f_${cond.id}()[1], lookahead=barmerge.lookahead_off`,
          tfRawAssign.expr,
          tfRawAssign.line,
        );
      }
    } else {
      const rawAssign = extractAssignedExpr(lines, `${cond.id}_raw`);
      if (!rawAssign) {
        condsOk = false;
        addFinding(
          'CRITICAL',
          'omitted_condition',
          cond.id,
          `Missing executable condition assignment "${cond.id}_raw" (${cond.type}: ${cond.label}).`,
          `${cond.id}_raw = ...`,
          'missing',
        );
        continue;
      }
      const exprOk = validateConditionExpression(cond, rawAssign.expr, rawAssign.line, addFinding);
      if (!exprOk) condsOk = false;
    }

    const winAssign = extractAssignedExpr(lines, cond.id);
    if (!winAssign) {
      condsOk = false;
      addFinding('CRITICAL', 'omitted_condition', cond.id, `Missing condition wrapper "${cond.id} = ...".`);
    } else if (cond.recent_window > 1) {
      const expectedWin = `ta.barssince(${cond.id}_raw) < ${cond.recent_window}`;
      if (!winAssign.expr.includes(expectedWin)) {
        condsOk = false;
        addFinding(
          'CRITICAL',
          'altered_parameter',
          cond.id,
          `Condition recent_window mismatch on ${cond.id}.`,
          expectedWin,
          winAssign.expr,
          winAssign.line,
        );
      }
    } else if (winAssign.expr !== `${cond.id}_raw`) {
      condsOk = false;
      addFinding(
        'CRITICAL',
        'altered_parameter',
        cond.id,
        `Condition wrapper ${cond.id} must directly reference ${cond.id}_raw when recent_window=1.`,
        `${cond.id}_raw`,
        winAssign.expr,
        winAssign.line,
      );
    }
  }

  // Verify strategy.entry count matches expected sides
  const expectedEntries = (ir.longConditions.length > 0 ? 1 : 0) + (ir.shortConditions.length > 0 ? 1 : 0);
  if (entryCalls.length > 2) {
    condsOk = false;
    addFinding(
      'CRITICAL',
      'unauthorized_addition',
      'strategy.entry',
      `Detected ${entryCalls.length} strategy.entry() calls; canonical template expects at most 2 (long/short).`,
      String(expectedEntries),
      String(entryCalls.length),
    );
  } else if (expectedEntries > 0 && entryCalls.length === 0) {
    condsOk = false;
    addFinding('CRITICAL', 'omitted_condition', 'strategy.entry', 'No executable strategy.entry() calls found.');
  }

  // Verify longSignal / shortSignal reference every active condition (in all_conditions mode)
  const longSigAssign = extractAssignedExpr(lines, 'longSignal');
  const shortSigAssign = extractAssignedExpr(lines, 'shortSignal');
  if (!longSigAssign || !shortSigAssign) {
    condsOk = false;
    addFinding('CRITICAL', 'omitted_condition', 'signal_assignments', 'Missing longSignal or shortSignal assignment.');
  } else {
    if (ir.confirmOnClose) {
      if (!longSigAssign.expr.includes('barstate.isconfirmed') || !shortSigAssign.expr.includes('barstate.isconfirmed')) {
        condsOk = false;
        addFinding(
          'CRITICAL',
          'repainting_lookahead',
          'confirm_on_close',
          'longSignal and shortSignal must gate on barstate.isconfirmed when confirmOnClose=true.',
        );
      }
    }
    if (ir.executionMode === 'all_conditions' || ir.longConditions.length === 1) {
      for (const c of ir.longConditions) {
        if (!longSigAssign.expr.includes(c.id)) {
          condsOk = false;
          addFinding('CRITICAL', 'omitted_condition', c.id, `longSignal does not reference ${c.id}.`, c.id, longSigAssign.expr, longSigAssign.line);
        }
      }
    }
    if (ir.executionMode === 'all_conditions' || ir.shortConditions.length === 1) {
      for (const c of ir.shortConditions) {
        if (!shortSigAssign.expr.includes(c.id)) {
          condsOk = false;
          addFinding('CRITICAL', 'omitted_condition', c.id, `shortSignal does not reference ${c.id}.`, c.id, shortSigAssign.expr, shortSigAssign.line);
        }
      }
    }
  }

  checks.push({
    id: 'conditions_params',
    label: 'Entry Conditions & Parameters',
    passed: condsOk,
    detail: condsOk
      ? `All ${ir.longConditions.length} long and ${ir.shortConditions.length} short conditions match IR parameters.`
      : 'Condition omission, unauthorized addition, or parameter alteration detected.',
  });

  // Check 6: Ordered Sequence State Machine
  let seqOk = true;
  if (ir.executionMode === 'ordered_sequence') {
    const checkSideSeq = (side: 'long' | 'short', count: number, sigExpr: string) => {
      if (count <= 1) return;
      for (let k = 1; k <= count; k++) {
        const declRe = new RegExp(`^\\s*var\\s+int\\s+${side}StepBar_${k}\\s*=\\s*na\\s*$`, 'm');
        if (!declRe.test(codeOnly)) {
          seqOk = false;
          addFinding(
            'CRITICAL',
            'incorrect_sequencing',
            `${side}StepBar_${k}`,
            `Ordered sequence requires state tracker "var int ${side}StepBar_${k} = na".`,
          );
        }
      }
      for (let k = 2; k <= count; k++) {
        const orderRe = new RegExp(`${side}StepBar_${k - 1}\\s*<=\\s*${side}StepBar_${k}`);
        if (!orderRe.test(sigExpr)) {
          seqOk = false;
          addFinding(
            'CRITICAL',
            'incorrect_sequencing',
            `${side}_order_${k - 1}_${k}`,
            `Ordered sequence signal must enforce ${side}StepBar_${k - 1} <= ${side}StepBar_${k}.`,
          );
        }
      }
      const lastRaw = `${side}Cond_${count}_raw`;
      if (!sigExpr.includes(lastRaw)) {
        seqOk = false;
        addFinding(
          'CRITICAL',
          'incorrect_sequencing',
          `${side}_final_step`,
          `Ordered sequence must trigger on the final step "${lastRaw}".`,
        );
      }
      const maxBarsRe = new RegExp(`bar_index\\s*-\\s*${side}StepBar_1\\s*<=\\s*seqMaxBars`);
      if (!maxBarsRe.test(sigExpr)) {
        seqOk = false;
        addFinding(
          'ERROR',
          'incorrect_sequencing',
          `${side}_seq_window`,
          `Ordered sequence must bound elapsed bars by seqMaxBars (${ir.seqMaxBars}).`,
        );
      }
    };
    if (longSigAssign) checkSideSeq('long', ir.longConditions.length, longSigAssign.expr);
    if (shortSigAssign) checkSideSeq('short', ir.shortConditions.length, shortSigAssign.expr);

    const seqMaxVal = extractNumericArg(codeOnly.replace(/input\.int\s*\(\s*(\d+)/, 'seqMax=$1'), 'seqMax');
    const seqInputMatch = codeWithoutComments.match(/seqMaxBars\s*=\s*input\.int\s*\(\s*(\d+)/);
    void seqMaxVal;
    if (!seqInputMatch || Number(seqInputMatch[1]) !== ir.seqMaxBars) {
      seqOk = false;
      addFinding(
        'ERROR',
        'altered_parameter',
        'seqMaxBars',
        `Expected seqMaxBars=${ir.seqMaxBars}.`,
        String(ir.seqMaxBars),
        seqInputMatch?.[1] ?? 'missing',
      );
    }
  }
  checks.push({
    id: 'ordered_sequence',
    label: 'Chronological Sequencing',
    passed: seqOk,
    detail:
      ir.executionMode === 'ordered_sequence'
        ? seqOk
          ? `Ordered sequence state machine enforces strict chronological step order (max ${ir.seqMaxBars} bars).`
          : 'Ordered sequence state machine is missing or broken.'
        : 'All-conditions mode (no multi-step order state machine required).',
  });

  // Check 7: Higher-Timeframe Consistency (top-level htfTimeframe + per-condition tf overrides)
  let htfOk = true;
  const perCondHtfCount = [...ir.longConditions, ...ir.shortConditions].filter((c) => c.tf && c.tf !== 'current').length;
  const expectedSecurityCalls = (ir.htfTimeframe ? 2 : 0) + perCondHtfCount;
  if (ir.htfTimeframe) {
    const expectedTfCode = PINE_TF_CODE_MAP[ir.htfTimeframe];
    const tfInput = codeWithoutComments.match(/htfTf\s*=\s*input\.timeframe\s*\(\s*["']([^"']+)["']/);
    if (!tfInput || tfInput[1] !== expectedTfCode) {
      htfOk = false;
      addFinding(
        'CRITICAL',
        'timeframe_inconsistency',
        'htfTf',
        `Expected htfTf="${expectedTfCode}" for higher timeframe "${ir.htfTimeframe}".`,
        expectedTfCode,
        tfInput?.[1] ?? 'missing',
      );
    }
    if (htfRequests.length < expectedSecurityCalls) {
      htfOk = false;
      addFinding('CRITICAL', 'timeframe_inconsistency', 'request.security', `Expected ${expectedSecurityCalls} request.security() call(s), found ${htfRequests.length}.`);
    }
    if (longSigAssign && !longSigAssign.expr.includes('htfBullBias')) {
      htfOk = false;
      addFinding('CRITICAL', 'timeframe_inconsistency', 'htfBullBias', 'longSignal must gate on htfBullBias.');
    }
    if (shortSigAssign && !shortSigAssign.expr.includes('htfBearBias')) {
      htfOk = false;
      addFinding('CRITICAL', 'timeframe_inconsistency', 'htfBearBias', 'shortSignal must gate on htfBearBias.');
    }
  } else if (htfRequests.length !== expectedSecurityCalls) {
    htfOk = false;
    addFinding(
      'CRITICAL',
      'timeframe_inconsistency',
      'unexpected_htf',
      `Found ${htfRequests.length} request.security() call(s), expected ${expectedSecurityCalls} from Canonical IR.`,
      String(expectedSecurityCalls),
      String(htfRequests.length),
    );
  }
  checks.push({
    id: 'timeframe_consistency',
    label: 'Timeframe & HTF Context',
    passed: htfOk,
    detail: htfOk
      ? expectedSecurityCalls > 0
        ? `All ${expectedSecurityCalls} non-repainting completed-bar HTF request(s) match IR.`
        : 'Single-timeframe execution matches Canonical IR.'
      : 'Timeframe or HTF filter mismatch detected.',
  });

  // Check 8: Stop-Loss & Take-Profit Parity
  let slTpOk = true;
  if (exitCalls.length === 0) {
    slTpOk = false;
    addFinding('CRITICAL', 'sl_tp_mismatch', 'strategy.exit', 'Missing strategy.exit() call with stop and limit.');
  } else {
    for (const ex of exitCalls) {
      if (!/\bstop\s*=\s*sl\b/.test(ex) || !/\blimit\s*=\s*tp\b/.test(ex)) {
        slTpOk = false;
        addFinding('CRITICAL', 'sl_tp_mismatch', 'strategy.exit', 'strategy.exit() must bind stop=sl and limit=tp.', 'stop=sl, limit=tp', ex);
      }
    }
  }
  const slAssignments = Array.from(codeOnly.matchAll(/^\s*rawSl\s*=\s*(.+?)\s*$/gm)).map((m) => m[1].trim());
  const tpAssignments = Array.from(codeOnly.matchAll(/^\s*tp\s*=\s*(.+?)\s*$/gm)).map((m) => m[1].trim());
  const expectedSlToken =
    ir.stopLoss.mode === 'prev_candle'
      ? `atrVal * ${Math.min(1.0, ir.stopLoss.value).toFixed(4)}`
      : ir.stopLoss.mode === 'atr_multiple'
        ? `atrVal * ${ir.stopLoss.value.toFixed(4)}`
        : ir.stopLoss.mode === 'fixed_pct'
          ? `${(ir.stopLoss.value / 100).toFixed(6)}`
          : ir.stopLoss.mode === 'sweep_wick'
            ? `atrVal * ${Math.min(1.5, ir.stopLoss.value).toFixed(4)}`
            : ir.stopLoss.mode === 'zone_edge'
              ? `atrVal * ${(ir.stopLoss.zone_buffer_atr ?? 0).toFixed(4)}`
              : `ta.lowest(low[1], ${ir.stopLoss.lookback})`;
  if (slAssignments.length === 0) {
    slTpOk = false;
    addFinding('CRITICAL', 'sl_tp_mismatch', 'rawSl', 'Missing rawSl calculation.');
  } else {
    const firstSl = slAssignments[0];
    if (!firstSl.includes(expectedSlToken)) {
      slTpOk = false;
      addFinding(
        'CRITICAL',
        'sl_tp_mismatch',
        'rawSl',
        `Stop-loss formula does not match IR mode "${ir.stopLoss.mode}" (${ir.stopLoss.value}).`,
        expectedSlToken,
        firstSl,
      );
    }
    if (ir.stopLoss.mode === 'zone_edge' && !firstSl.includes('nz(')) {
      slTpOk = false;
      addFinding('CRITICAL', 'sl_tp_mismatch', 'rawSl.zone_edge', 'zone_edge SL must anchor to causal zone edge with nz(...) fallback.');
    }
  }
  const expectedTpToken =
    ir.takeProfit.mode === 'atr_multiple'
      ? `atrVal * ${ir.takeProfit.value.toFixed(4)}`
      : ir.takeProfit.mode === 'fixed_pct'
        ? `${(ir.takeProfit.value / 100).toFixed(6)}`
        : `riskDist * ${ir.takeProfit.value.toFixed(4)}`;
  if (tpAssignments.length === 0) {
    slTpOk = false;
    addFinding('CRITICAL', 'sl_tp_mismatch', 'tp', 'Missing tp calculation.');
  } else {
    for (const tpExpr of tpAssignments) {
      if (!tpExpr.includes(expectedTpToken)) {
        slTpOk = false;
        addFinding(
          'CRITICAL',
          'sl_tp_mismatch',
          'tp',
          `Take-profit formula does not match IR mode "${ir.takeProfit.mode}" (${ir.takeProfit.value}).`,
          expectedTpToken,
          tpExpr,
        );
      }
      if (ir.takeProfit.mode === 'opposing_swing' && !/(ta\.highest\(high\[1\], 30\)|ta\.lowest\(low\[1\], 30\))/.test(tpExpr)) {
        slTpOk = false;
        addFinding(
          'CRITICAL',
          'sl_tp_mismatch',
          'tp_opposing_swing',
          'opposing_swing TP must reference ta.highest(high[1], 30) / ta.lowest(low[1], 30).',
        );
      }
      if (ir.takeProfit.mode === 'opposing_zone' && !/nz\(\w+(?:Bot|Top)/.test(tpExpr)) {
        slTpOk = false;
        addFinding('CRITICAL', 'sl_tp_mismatch', 'tp_opposing_zone', 'opposing_zone TP must reference opposing causal zone edge.');
      }
      if (ir.takeProfit.mode === 'session_extreme' && !/nz\(sr_\w+_prev(?:Hi|Lo)/.test(tpExpr)) {
        slTpOk = false;
        addFinding('CRITICAL', 'sl_tp_mismatch', 'tp_session_extreme', 'session_extreme TP must reference completed session range high/low.');
      }
    }
  }
  checks.push({
    id: 'sl_tp_parity',
    label: 'SL / TP Rule Parity',
    passed: slTpOk,
    detail: slTpOk
      ? `SL (${ir.stopLoss.mode}=${ir.stopLoss.value}) and TP (${ir.takeProfit.mode}=${ir.takeProfit.value}) match IR.`
      : 'Stop-loss or take-profit formula diverges from IR.',
  });

  // Check 9: Session Filter Parity (inspect comment-stripped lines so timezone/hours strings are verified while comment spoofing remains impossible)
  let sessionOk = true;
  const inSessAssign = extractAssignedExpr(noCommentLines, 'inSession');
  if (!inSessAssign) {
    sessionOk = false;
    addFinding('CRITICAL', 'execution_assumption_mismatch', 'inSession', 'Missing inSession definition.');
  } else {
    if (ir.sessionFilter.length === 0 && inSessAssign.expr !== 'true') {
      sessionOk = false;
      addFinding('ERROR', 'unauthorized_addition', 'inSession', 'Unexpected session filter added when IR has none.', 'true', inSessAssign.expr);
    }
    if (ir.sessionFilter.includes('asian') && !/"0900-1800"\s*,\s*"Asia\/Tokyo"/.test(inSessAssign.expr)) {
      sessionOk = false;
      addFinding('CRITICAL', 'altered_parameter', 'inSession.asian', 'Missing Asia/Tokyo 0900-1800 session filter.');
    }
    if (ir.sessionFilter.includes('london') && !/"0800-1700"\s*,\s*"Europe\/London"/.test(inSessAssign.expr)) {
      sessionOk = false;
      addFinding('CRITICAL', 'altered_parameter', 'inSession.london', 'Missing Europe/London 0800-1700 session filter.');
    }
    if (ir.sessionFilter.includes('new_york') && !/"0800-1700"\s*,\s*"America\/New_York"/.test(inSessAssign.expr)) {
      sessionOk = false;
      addFinding('CRITICAL', 'altered_parameter', 'inSession.new_york', 'Missing America/New_York 0800-1700 session filter.');
    }
  }
  checks.push({
    id: 'session_filter',
    label: 'Session Schedule Parity',
    passed: sessionOk,
    detail: sessionOk
      ? ir.sessionFilter.length
        ? `Session filter (${ir.sessionFilter.join(', ')}) matches IR.`
        : 'All-session execution matches IR.'
      : 'Session filter diverges from IR.',
  });

  const hasBlockingFinding = findings.some((f) => f.severity === 'CRITICAL' || f.severity === 'ERROR');
  const passed = !hasBlockingFinding;

  return {
    auditorVersion: PINE_AUDITOR_VERSION,
    auditedAt: new Date().toISOString(),
    strategyId: ir.strategyId,
    strategyVersion: ir.strategyVersion,
    irVersion: ir.irVersion,
    specFingerprint: ir.specFingerprint,
    codeFingerprint,
    status: passed ? 'PASSED' : 'FAILED',
    passed,
    checks,
    findings,
    parsedSummary,
  };
}
