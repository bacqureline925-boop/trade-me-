import type {
  BacktestEquityPoint,
  BacktestResult,
  BacktestTrade,
  IndicatorOverlayData,
  OHLCVBar,
  Timeframe,
  TradingSessionId,
  TradingStrategy,
} from '../src/types/trading';
import { evaluateStrategyOnVisibleBars } from '../src/lib/strategyExecutor';
import { computeAtrSeries, computeEmaSeries, computeRsiSeries, getTwoMonthBars } from './marketData';
import { getActiveSessionsAtTimestamp, getLocalDateString, getPrimarySessionAtTimestamp } from './sessions';

export function computeIndicatorOverlays(bars: OHLCVBar[], strategy: TradingStrategy): IndicatorOverlayData {
  const execInds = strategy.compilerSpec?.executable_logic?.indicators ?? [];
  const maInds = execInds.filter((ind) => ind.type === 'ema' || ind.type === 'sma');
  const bbInd = execInds.find((ind) => ind.type === 'bb');
  const rsiInd = execInds.find((ind) => ind.type === 'rsi');

  const needsEma =
    maInds.length > 0 ||
    strategy.engineType === 'ema_crossover' ||
    strategy.engineType === 'macd_trend' ||
    strategy.engineType === 'vwap_pullback';

  const fastLen = maInds[0]?.period ?? strategy.params.fastPeriod;
  const slowLen = maInds[1]?.period ?? strategy.params.slowPeriod;
  const fastEma = needsEma ? computeEmaSeries(bars, fastLen) : [];
  const slowEma = needsEma ? computeEmaSeries(bars, slowLen) : [];
  const rsi = computeRsiSeries(bars, rsiInd?.period ?? strategy.params.rsiPeriod);

  let bbUpper: Array<{ time: number; value: number }> | undefined;
  let bbLower: Array<{ time: number; value: number }> | undefined;

  if (strategy.engineType === 'bollinger_breakout' || bbInd) {
    const period = Math.max(10, bbInd?.period ?? strategy.params.slowPeriod);
    bbUpper = [];
    bbLower = [];
    for (let i = 0; i < bars.length; i++) {
      const start = Math.max(0, i - period + 1);
      const slice = bars.slice(start, i + 1).map((b) => b.close);
      const mean = slice.reduce((s, v) => s + v, 0) / slice.length;
      const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / slice.length;
      const std = Math.sqrt(variance);
      bbUpper.push({ time: bars[i].time, value: mean + 2 * std });
      bbLower.push({ time: bars[i].time, value: mean - 2 * std });
    }
  }

  return { fastEma, slowEma, bbUpper, bbLower, rsi };
}

export interface RunBacktestInput {
  strategy: TradingStrategy;
  symbol: string;
  timeframe: Timeframe;
  initialCapital: number;
  timezone: string;
  activeSessions: TradingSessionId[];
  enforceSessionSchedule: boolean;
  maxTradesPerDay: number;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
}

export async function runStrategyBacktest(input: RunBacktestInput): Promise<BacktestResult> {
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
  } = input;
  const { meta, bars: allBars, dataSource } = await getTwoMonthBars(symbol, timeframe);
  const startSec = startDate ? Math.floor(Date.parse(`${startDate}T00:00:00Z`) / 1000) : null;
  const endSec = endDate ? Math.floor(Date.parse(`${endDate}T23:59:59Z`) / 1000) : null;
  const bars = allBars;
  const overlays = computeIndicatorOverlays(bars, strategy);
  const atrSeries = computeAtrSeries(bars, 14);

  const fastMap = new Map(overlays.fastEma.map((p) => [p.time, p.value]));
  const slowMap = new Map(overlays.slowEma.map((p) => [p.time, p.value]));
  const rsiMap = new Map(overlays.rsi.map((p) => [p.time, p.value]));
  const bbUpMap = new Map((overlays.bbUpper ?? []).map((p) => [p.time, p.value]));
  const bbLowMap = new Map((overlays.bbLower ?? []).map((p) => [p.time, p.value]));

  const ema12 = computeEmaSeries(bars, 12);
  const ema26 = computeEmaSeries(bars, 26);
  const macdRaw = ema12.map((p, i) => ({
    time: p.time,
    close: p.value - (ema26[i]?.value ?? p.value),
    open: 0,
    high: 0,
    low: 0,
    volume: 0,
  }));
  const macdSig = computeEmaSeries(macdRaw, 9);

  let equity = initialCapital;
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;

  const trades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];
  const tradesCountByDate = new Map<string, number>();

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
    session: TradingSessionId | 'off_hours';
    signalRule: string;
  }

  let openPos: OpenPos | null = null;
  let lastBlockedReason: string | undefined;

  const hasExactCompiled = Boolean(strategy.compilerSpec?.executable_logic);
  const safeSlowPeriod = Number(strategy.params?.slowPeriod) || 21;
  const warmup = Math.max(safeSlowPeriod + 2, hasExactCompiled ? 30 : 26);
  const evalBars: OHLCVBar[] = [];

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (startSec && Number.isFinite(startSec) && bar.time < startSec) continue;
    if (endSec && Number.isFinite(endSec) && bar.time > endSec) break;
    evalBars.push(bar);
    const prevBar = i > 0 ? bars[i - 1] : bar;

    // 1. Check stop-loss / take-profit / opposite signal exit if in position
    if (openPos) {
      let exitPrice: number | null = null;
      let exitReason: BacktestTrade['exitReason'] | null = null;

      if (openPos.side === 'LONG') {
        if (bar.low <= openPos.stopLoss) {
          exitPrice = openPos.stopLoss;
          exitReason = 'STOP_LOSS';
        } else if (bar.high >= openPos.takeProfit) {
          exitPrice = openPos.takeProfit;
          exitReason = 'TAKE_PROFIT';
        }
      } else {
        if (bar.high >= openPos.stopLoss) {
          exitPrice = openPos.stopLoss;
          exitReason = 'STOP_LOSS';
        } else if (bar.low <= openPos.takeProfit) {
          exitPrice = openPos.takeProfit;
          exitReason = 'TAKE_PROFIT';
        }
      }

      if (exitPrice !== null && exitReason !== null) {
        const diff = openPos.side === 'LONG' ? exitPrice - openPos.entryPrice : openPos.entryPrice - exitPrice;
        const pnl = Number((diff * openPos.quantity).toFixed(2));
        const notional = openPos.entryPrice * openPos.quantity;
        const pnlPct = Number(((pnl / Math.max(1, notional)) * 100).toFixed(2));
        const rMultiple = Number((pnl / Math.max(1, openPos.riskDollar)).toFixed(2));

        equity = Number((equity + pnl).toFixed(2));
        trades.push({
          id: `bt-${trades.length + 1}`,
          side: openPos.side,
          entryTime: openPos.entryTime,
          exitTime: bar.time,
          entryPrice: openPos.entryPrice,
          exitPrice,
          stopLoss: openPos.stopLoss,
          takeProfit: openPos.takeProfit,
          quantity: openPos.quantity,
          pnl,
          pnlPct,
          rMultiple,
          session: openPos.session,
          exitReason,
          signalRule: openPos.signalRule,
        });
        openPos = null;
      }
    }

    // 2. Evaluate new entry if flat and past warmup
    if (!openPos && i >= warmup && i < bars.length - 1) {
      let signal: {
        side: 'LONG' | 'SHORT';
        rule: string;
        exactStopLoss?: number;
        exactTakeProfit?: number;
      } | null = null;

      if (hasExactCompiled) {
        const evalWindow = Math.max(260, safeSlowPeriod * 2 + 20);
        const evalRes = evaluateStrategyOnVisibleBars(
          bars.slice(Math.max(0, i - evalWindow), i + 1),
          strategy,
        );
        if (evalRes.blockedReason && !lastBlockedReason) {
          lastBlockedReason = evalRes.blockedReason;
        }
        if (evalRes.signal) {
          signal = {
            side: evalRes.signal.side,
            rule: evalRes.signal.reason,
            exactStopLoss: evalRes.signal.stopLoss,
            exactTakeProfit: evalRes.signal.takeProfit,
          };
        }
      } else {
        const fastNow = fastMap.get(bar.time) ?? bar.close;
        const fastPrev = fastMap.get(prevBar.time) ?? prevBar.close;
        const slowNow = slowMap.get(bar.time) ?? bar.close;
        const slowPrev = slowMap.get(prevBar.time) ?? prevBar.close;
        const rsiNow = rsiMap.get(bar.time) ?? 50;
        const rsiPrev = rsiMap.get(prevBar.time) ?? 50;

        switch (strategy.engineType) {
          case 'price_action': {
            const lookback = Math.min(20, Math.max(8, strategy.params.fastPeriod || 12));
            const recent = bars.slice(Math.max(0, i - lookback), i);
            const swingHigh = Math.max(...recent.map((b) => b.high));
            const swingLow = Math.min(...recent.map((b) => b.low));
            const range = Math.max(1e-8, bar.high - bar.low);
            const body = Math.abs(bar.close - bar.open);
            const lowerWick = Math.min(bar.open, bar.close) - bar.low;
            const upperWick = bar.high - Math.max(bar.open, bar.close);
            const bullEngulf =
              bar.close > bar.open &&
              prevBar.close < prevBar.open &&
              bar.close >= prevBar.open &&
              bar.open <= prevBar.close;
            const bearEngulf =
              bar.close < bar.open &&
              prevBar.close > prevBar.open &&
              bar.close <= prevBar.open &&
              bar.open >= prevBar.close;

            if (bar.low < swingLow && bar.close > swingLow && (lowerWick >= range * 0.45 || bullEngulf)) {
              signal = { side: 'LONG', rule: `Liquidity sweep below ${lookback}-bar swing low with bullish rejection` };
            } else if (bar.high > swingHigh && bar.close < swingHigh && (upperWick >= range * 0.45 || bearEngulf)) {
              signal = { side: 'SHORT', rule: `Liquidity sweep above ${lookback}-bar swing high with bearish rejection` };
            } else if (bar.close > swingHigh && prevBar.close <= swingHigh && body >= range * 0.6) {
              signal = { side: 'LONG', rule: `Bullish Break of Structure (BOS) above ${lookback}-bar high` };
            } else if (bar.close < swingLow && prevBar.close >= swingLow && body >= range * 0.6) {
              signal = { side: 'SHORT', rule: `Bearish Break of Structure (BOS) below ${lookback}-bar low` };
            }
            break;
          }
          case 'ema_crossover': {
            if (fastPrev <= slowPrev && fastNow > slowNow && rsiNow < strategy.params.rsiOverbought) {
              signal = { side: 'LONG', rule: `EMA(${strategy.params.fastPeriod}) crossed above EMA(${strategy.params.slowPeriod})` };
            } else if (fastPrev >= slowPrev && fastNow < slowNow && rsiNow > strategy.params.rsiOversold) {
              signal = { side: 'SHORT', rule: `EMA(${strategy.params.fastPeriod}) crossed below EMA(${strategy.params.slowPeriod})` };
            }
            break;
          }
          case 'rsi_reversion': {
            if (rsiPrev <= strategy.params.rsiOversold && rsiNow > strategy.params.rsiOversold) {
              signal = { side: 'LONG', rule: `RSI(${strategy.params.rsiPeriod}) reclaimed above ${strategy.params.rsiOversold}` };
            } else if (rsiPrev >= strategy.params.rsiOverbought && rsiNow < strategy.params.rsiOverbought) {
              signal = { side: 'SHORT', rule: `RSI(${strategy.params.rsiPeriod}) rejected below ${strategy.params.rsiOverbought}` };
            }
            break;
          }
          case 'macd_trend': {
            const histNow = (macdRaw[i]?.close ?? 0) - (macdSig[i]?.value ?? 0);
            const histPrev = (macdRaw[i - 1]?.close ?? 0) - (macdSig[i - 1]?.value ?? 0);
            if (histPrev <= 0 && histNow > 0 && bar.close > slowNow) {
              signal = { side: 'LONG', rule: `MACD histogram flipped positive above EMA(${strategy.params.slowPeriod})` };
            } else if (histPrev >= 0 && histNow < 0 && bar.close < slowNow) {
              signal = { side: 'SHORT', rule: `MACD histogram flipped negative below EMA(${strategy.params.slowPeriod})` };
            }
            break;
          }
          case 'bollinger_breakout': {
            const upper = bbUpMap.get(bar.time) ?? bar.high;
            const lower = bbLowMap.get(bar.time) ?? bar.low;
            if (prevBar.close <= upper && bar.close > upper) {
              signal = { side: 'LONG', rule: 'Upper Bollinger Band breakout with momentum expansion' };
            } else if (prevBar.close >= lower && bar.close < lower) {
              signal = { side: 'SHORT', rule: 'Lower Bollinger Band breakdown with expansion' };
            }
            break;
          }
          case 'vwap_pullback': {
            if (bar.close > slowNow && prevBar.low <= fastNow && bar.close > fastNow && rsiNow > 45 && rsiNow < 68) {
              signal = { side: 'LONG', rule: `Trend pullback bounce off fast EMA(${strategy.params.fastPeriod})` };
            } else if (bar.close < slowNow && prevBar.high >= fastNow && bar.close < fastNow && rsiNow < 55 && rsiNow > 32) {
              signal = { side: 'SHORT', rule: `Trend pullback rejection off fast EMA(${strategy.params.fastPeriod})` };
            }
            break;
          }
          case 'session_breakout': {
            const lookbackHigh = Math.max(...bars.slice(Math.max(0, i - 6), i).map((b) => b.high));
            const lookbackLow = Math.min(...bars.slice(Math.max(0, i - 6), i).map((b) => b.low));
            if (bar.close > lookbackHigh && bar.close > prevBar.close) {
              signal = { side: 'LONG', rule: '6-bar session range high breakout' };
            } else if (bar.close < lookbackLow && bar.close < prevBar.close) {
              signal = { side: 'SHORT', rule: '6-bar session range low breakdown' };
            }
            break;
          }
        }
      }

      if (signal) {
        const atrNow = Math.max(atrSeries[i] ?? bar.high - bar.low, bar.close * 0.0015);
        const barSessions = getActiveSessionsAtTimestamp(bar.time);
        const primarySession = getPrimarySessionAtTimestamp(bar.time);
        const localDate = getLocalDateString(bar.time, timezone);
        const usedToday = tradesCountByDate.get(localDate) ?? 0;

        const sessionAllowed =
          !enforceSessionSchedule ||
          ['1d', '1w', '1M', '3M', '6M', '12M'].includes(timeframe) ||
          barSessions.some((s) => activeSessions.includes(s));

        if (!sessionAllowed) {
          skippedBySession++;
        } else if (usedToday >= maxTradesPerDay) {
          skippedByDailyCap++;
        } else {
          const safeRiskPct = Math.max(0.1, Number(strategy.params?.riskPerTradePct) || 1);
          const safeSlAtrMult = Math.max(0.2, Number(strategy.params?.stopLossAtrMult) || 1.5);
          const safeTpRr = Math.max(0.5, Number(strategy.params?.takeProfitRr) || 2);
          const riskDollar = equity * (safeRiskPct / 100);
          const entryPrice = bar.close;
          const decimals = meta.pricescale > 1000 ? 5 : 2;
          const stopLoss =
            signal.exactStopLoss !== undefined
              ? Number(signal.exactStopLoss.toFixed(decimals))
              : Number(
                  (signal.side === 'LONG'
                    ? entryPrice - atrNow * safeSlAtrMult
                    : entryPrice + atrNow * safeSlAtrMult
                  ).toFixed(decimals),
                );
          const stopDist = Math.max(1e-6, Math.abs(entryPrice - stopLoss));
          const takeProfit =
            signal.exactTakeProfit !== undefined
              ? Number(signal.exactTakeProfit.toFixed(decimals))
              : Number(
                  (signal.side === 'LONG'
                    ? entryPrice + stopDist * safeTpRr
                    : entryPrice - stopDist * safeTpRr
                  ).toFixed(decimals),
                );
          const quantity = Number(Math.max(0.001, riskDollar / Math.max(1e-6, stopDist)).toFixed(4));

          openPos = {
            side: signal.side,
            entryTime: bar.time,
            entryPrice,
            stopLoss,
            takeProfit,
            quantity,
            riskDollar,
            session: primarySession,
            signalRule: signal.rule,
          };
          tradesCountByDate.set(localDate, usedToday + 1);
        }
      }
    }

    // Track equity curve & drawdown
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    equityCurve.push({ time: bar.time, equity, drawdownPct: Number(dd.toFixed(2)) });
  }

  // Close remaining open position at end of window
  const windowBars = evalBars.length > 0 ? evalBars : bars;
  if (openPos && windowBars.length > 0) {
    const lastBar = windowBars[windowBars.length - 1];
    const diff = openPos.side === 'LONG' ? lastBar.close - openPos.entryPrice : openPos.entryPrice - lastBar.close;
    const pnl = Number((diff * openPos.quantity).toFixed(2));
    const notional = openPos.entryPrice * openPos.quantity;
    const pnlPct = Number(((pnl / Math.max(1, notional)) * 100).toFixed(2));
    const rMultiple = Number((pnl / Math.max(1, openPos.riskDollar)).toFixed(2));
    equity = Number((equity + pnl).toFixed(2));
    trades.push({
      id: `bt-${trades.length + 1}`,
      side: openPos.side,
      entryTime: openPos.entryTime,
      exitTime: lastBar.time,
      entryPrice: openPos.entryPrice,
      exitPrice: lastBar.close,
      stopLoss: openPos.stopLoss,
      takeProfit: openPos.takeProfit,
      quantity: openPos.quantity,
      pnl,
      pnlPct,
      rMultiple,
      session: openPos.session,
      exitReason: 'END_OF_WINDOW',
      signalRule: openPos.signalRule,
    });
  }

  const windowStart = windowBars.length > 0 ? new Date(windowBars[0].time * 1000).toISOString().slice(0, 10) : undefined;
  const windowEnd = windowBars.length > 0 ? new Date(windowBars[windowBars.length - 1].time * 1000).toISOString().slice(0, 10) : undefined;
  const rangeLabel = windowStart && windowEnd ? `${windowStart} to ${windowEnd}` : 'the selected window';

  const winning = trades.filter((t) => t.pnl > 0);
  const losing = trades.filter((t) => t.pnl <= 0);
  const grossProfit = winning.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losing.reduce((s, t) => s + t.pnl, 0));
  const profitFactor = grossLoss === 0 ? (grossProfit > 0 ? 3.5 : 0) : Number((grossProfit / grossLoss).toFixed(2));
  const totalReturnPct = Number((((equity - initialCapital) / initialCapital) * 100).toFixed(2));
  const winRate = trades.length > 0 ? Number(((winning.length / trades.length) * 100).toFixed(1)) : 0;
  const expectancyDollar =
    trades.length > 0 ? Number(((equity - initialCapital) / trades.length).toFixed(2)) : 0;

  // Approximate Sharpe across per-trade returns
  const returns = trades.map((t) => t.pnl / initialCapital);
  const meanR = returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const stdR =
    returns.length > 1
      ? Math.sqrt(returns.reduce((s, r) => s + (r - meanR) ** 2, 0) / (returns.length - 1))
      : 0;
  const sharpeRatio = stdR > 0 ? Number(((meanR / stdR) * Math.sqrt(Math.max(1, trades.length))).toFixed(2)) : 0;

  const sessionStats = (sid: TradingSessionId | 'off_hours') => {
    const sub = trades.filter((t) => t.session === sid);
    const wins = sub.filter((t) => t.pnl > 0).length;
    const pnl = Number(sub.reduce((s, t) => s + t.pnl, 0).toFixed(2));
    return {
      trades: sub.length,
      winRate: sub.length ? Number(((wins / sub.length) * 100).toFixed(1)) : 0,
      pnl,
    };
  };

  let verdict: BacktestResult['verdict'] = 'NEEDS_REFINEMENT';
  let verdictReason =
    trades.length === 0
      ? lastBlockedReason ||
        `No setups triggered across ${rangeLabel} (${windowBars.length} bars) matching every explicit rule in "${strategy.name}".`
      : `Low edge over ${rangeLabel}: ${winRate}% win rate, ${totalReturnPct}% return, PF ${profitFactor}. Refine entry criteria, R:R, or session filter before live execution.`;

  if (trades.length >= 4 && profitFactor >= 1.35 && totalReturnPct > 0 && maxDrawdownPct < 15) {
    verdict = 'RELIABLE';
    verdictReason = `Strong edge over ${rangeLabel}: ${winRate}% win rate, +${totalReturnPct}% return, PF ${profitFactor}, $${expectancyDollar}/trade expectancy, and ${maxDrawdownPct.toFixed(1)}% max drawdown.`;
  } else if (trades.length >= 2 && (profitFactor >= 1.0 || totalReturnPct >= 0)) {
    verdict = 'MODERATE';
    verdictReason = `Marginal positive edge over ${rangeLabel}: ${winRate}% win rate, ${totalReturnPct >= 0 ? '+' : ''}${totalReturnPct}% return, PF ${profitFactor}. Tighter invalidation or session filtering can improve consistency.`;
  }

  return {
    id: `bt-${Date.now()}`,
    strategyId: strategy.id,
    strategyName: strategy.name,
    symbol: meta.symbol,
    timeframe,
    initialCapital,
    finalEquity: equity,
    totalReturnPct,
    winRate,
    profitFactor,
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio,
    expectancyDollar,
    totalTrades: trades.length,
    winningTrades: winning.length,
    losingTrades: losing.length,
    verdict,
    verdictReason,
    sessionRespect: enforceSessionSchedule,
    maxTradesPerDay,
    skippedBySession,
    skippedByDailyCap,
    sessionBreakdown: {
      asian: sessionStats('asian'),
      london: sessionStats('london'),
      new_york: sessionStats('new_york'),
      off_hours: sessionStats('off_hours'),
    },
    windowStart,
    windowEnd,
    barsEvaluated: windowBars.length,
    dataSource,
    equityCurve,
    trades,
    createdAt: new Date().toISOString(),
  };
}
