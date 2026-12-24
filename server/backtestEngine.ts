import type {
  BacktestConfigSnapshot,
  BacktestResult,
  ExecutionAssumptions,
  HtfDataStatus,
  IndicatorOverlayData,
  OHLCVBar,
  Timeframe,
  TradingSessionId,
  TradingStrategy,
} from '../src/types/trading';
import {
  computeBacktestExecutionFingerprint,
  computeIsomorphicDatasetIdentity,
  resolveUnifiedBacktestConfig,
  validateBacktestEligibility,
} from '../src/lib/backtestConfig';
import {
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
  executeCanonicalBacktest,
  normalizeMintick,
} from '../src/lib/canonicalStrategyIR';
import {
  TIMEFRAME_SECONDS,
  analyzeHierarchicalMarketStructure,
  resolveTraderTimeframeHierarchy,
} from '../src/lib/marketStructureEngine';
import { computeEmaSeries, computeRsiSeries, getTwoMonthBars } from './marketData';
import { generateCanonicalPineV6 } from './pineInterpreter';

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
  riskPerTradePct?: number;
  timezone: string;
  activeSessions: TradingSessionId[];
  enforceSessionSchedule: boolean;
  maxTradesPerDay: number;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  executionAssumptions?: Partial<ExecutionAssumptions>;
  configSourceOfTruth?: BacktestConfigSnapshot['sourceOfTruth'];
  barsOverride?: OHLCVBar[];
  htfBarsOverride?: OHLCVBar[] | null;
}

/**
 * Authoritative Phase 2B + 3A.3 + Hierarchical MTF backtesting entrypoint.
 * Derives 100% of signal logic, SL/TP, sizing, and blocking checks from CanonicalExecutableIR.
 * Enforces strategy eligibility gates, explicit HTF data-availability diagnostics, zero fabricated
 * candles, unified execution configuration, and deterministic execution fingerprinting.
 */
export async function runStrategyBacktest(input: RunBacktestInput): Promise<BacktestResult> {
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
    configSourceOfTruth,
    barsOverride,
    htfBarsOverride,
  } = input;

  const { meta, bars, dataSource } = barsOverride
    ? {
        meta: { symbol, pricescale: executionAssumptions?.pricescale ?? 100000 },
        bars: barsOverride,
        dataSource: 'historical_model' as const,
      }
    : await getTwoMonthBars(symbol, timeframe, { startDate, endDate });

  const pricescale = meta.pricescale || 100000;
  const mintick = normalizeMintick(pricescale);

  const unifiedConfig = resolveUnifiedBacktestConfig({
    strategy,
    overrides: {
      initialCapital,
      riskPerTradePct,
      enforceSessionSchedule,
      timezone,
      activeSessions,
      maxTradesPerDay,
      startDate,
      endDate,
      sourceKind: configSourceOfTruth ?? 'manual_override',
      assumptions: {
        pricescale,
        mintick,
        ...executionAssumptions,
      },
    },
  });

  const datasetIdentity = computeIsomorphicDatasetIdentity(bars);
  const executionFingerprint = computeBacktestExecutionFingerprint({
    strategy,
    symbol: meta.symbol,
    timeframe,
    bars,
    datasetIdentity,
    config: unifiedConfig.snapshot,
  });

  const hierarchy = resolveTraderTimeframeHierarchy(strategy, timeframe);
  const eligibility = validateBacktestEligibility(strategy, timeframe);

  const startSec = startDate ? Math.floor(Date.parse(`${startDate}T00:00:00Z`) / 1000) : null;
  const endSec = endDate ? Math.floor(Date.parse(`${endDate}T23:59:59Z`) / 1000) : null;
  const windowBars = bars.filter(
    (b) => (!startSec || b.time >= startSec) && (!endSec || b.time <= endSec),
  );

  const availableStartIso =
    bars.length > 0 ? new Date(bars[0].time * 1000).toISOString().slice(0, 10) : undefined;
  const availableEndIso =
    bars.length > 0 ? new Date(bars[bars.length - 1].time * 1000).toISOString().slice(0, 10) : undefined;

  let fullCoverage = true;
  let coverageNote: string | undefined;
  if (startSec && bars.length > 0 && bars[0].time > startSec + 7 * 86400) {
    fullCoverage = false;
    coverageNote = `Requested start ${startDate} precedes available ${timeframe.toUpperCase()} history (${availableStartIso} to ${availableEndIso}); evaluated all available real/provider bars without fabricating missing history.`;
  }

  let htfBars: OHLCVBar[] | undefined;
  let htfDataStatus: HtfDataStatus = {
    requestedTimeframe: hierarchy.isMultiTimeframe ? hierarchy.biasTimeframe : undefined,
    mode: 'single_tf',
    barsCount: 0,
    detail: `Single-timeframe execution (${timeframe.toUpperCase()}).`,
  };

  if (hierarchy.isMultiTimeframe) {
    if (htfBarsOverride === null) {
      const ltfSpanSec = bars.length >= 2 ? bars[bars.length - 1].time - bars[0].time : 0;
      const biasStepSec = TIMEFRAME_SECONDS[hierarchy.biasTimeframe] ?? 14400;
      const canResample = bars.length >= 24 && ltfSpanSec >= biasStepSec * 2;
      htfDataStatus = canResample
        ? {
            requestedTimeframe: hierarchy.biasTimeframe,
            mode: 'resampled_causal_fallback',
            barsCount: 0,
            externalFetchError: 'External HTF data unavailable.',
            detail: `External ${hierarchy.biasTimeframe.toUpperCase()} feed unavailable; falling back to strictly closed causal resampling from ${timeframe.toUpperCase()} bars.`,
          }
        : {
            requestedTimeframe: hierarchy.biasTimeframe,
            mode: 'unavailable',
            barsCount: 0,
            externalFetchError: 'External HTF data unavailable.',
            detail: `${hierarchy.biasTimeframe.toUpperCase()} HTF data is unavailable and ${timeframe.toUpperCase()} history is too short to causally resample closed ${hierarchy.biasTimeframe.toUpperCase()} candles.`,
          };
    } else if (Array.isArray(htfBarsOverride)) {
      if (htfBarsOverride.length >= 16) {
        htfBars = htfBarsOverride;
        htfDataStatus = {
          requestedTimeframe: hierarchy.biasTimeframe,
          mode: 'external_model_htf',
          barsCount: htfBarsOverride.length,
          detail: `Using ${htfBarsOverride.length} supplied ${hierarchy.biasTimeframe.toUpperCase()} HTF bars.`,
        };
      } else {
        htfDataStatus = {
          requestedTimeframe: hierarchy.biasTimeframe,
          mode: 'unavailable',
          barsCount: htfBarsOverride.length,
          externalFetchError: `Only ${htfBarsOverride.length} HTF bars provided (< 16 minimum).`,
          detail: `Insufficient ${hierarchy.biasTimeframe.toUpperCase()} HTF bars (${htfBarsOverride.length} < 16 required).`,
        };
      }
    } else {
      try {
        const htfRes = await getTwoMonthBars(symbol, hierarchy.biasTimeframe, {
          startDate,
          endDate,
        });
        if (htfRes.bars.length >= 16) {
          htfBars = htfRes.bars;
          htfDataStatus = {
            requestedTimeframe: hierarchy.biasTimeframe,
            mode: htfRes.dataSource === 'live_feed' ? 'external_live_htf' : 'external_model_htf',
            barsCount: htfRes.bars.length,
            detail: `Loaded ${htfRes.bars.length} ${hierarchy.biasTimeframe.toUpperCase()} bars (${htfRes.dataSource}).`,
          };
        } else {
          const ltfSpanSec = bars.length >= 2 ? bars[bars.length - 1].time - bars[0].time : 0;
          const biasStepSec = TIMEFRAME_SECONDS[hierarchy.biasTimeframe] ?? 14400;
          const canResample = bars.length >= 24 && ltfSpanSec >= biasStepSec * 2;
          htfDataStatus = canResample
            ? {
                requestedTimeframe: hierarchy.biasTimeframe,
                mode: 'resampled_causal_fallback',
                barsCount: htfRes.bars.length,
                externalFetchError: `External ${hierarchy.biasTimeframe.toUpperCase()} returned ${htfRes.bars.length} bars (< 16).`,
                detail: `External ${hierarchy.biasTimeframe.toUpperCase()} returned too few bars (${htfRes.bars.length}); using strictly closed causal internal resampling.`,
              }
            : {
                requestedTimeframe: hierarchy.biasTimeframe,
                mode: 'unavailable',
                barsCount: htfRes.bars.length,
                externalFetchError: `External ${hierarchy.biasTimeframe.toUpperCase()} returned ${htfRes.bars.length} bars (< 16).`,
                detail: `${hierarchy.biasTimeframe.toUpperCase()} HTF data unavailable (${htfRes.bars.length} bars) and ${timeframe.toUpperCase()} span cannot form closed HTF candles.`,
              };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'HTF fetch failed';
        const ltfSpanSec = bars.length >= 2 ? bars[bars.length - 1].time - bars[0].time : 0;
        const biasStepSec = TIMEFRAME_SECONDS[hierarchy.biasTimeframe] ?? 14400;
        const canResample = bars.length >= 24 && ltfSpanSec >= biasStepSec * 2;
        htfDataStatus = canResample
          ? {
              requestedTimeframe: hierarchy.biasTimeframe,
              mode: 'resampled_causal_fallback',
              barsCount: 0,
              externalFetchError: msg,
              detail: `External ${hierarchy.biasTimeframe.toUpperCase()} fetch failed (${msg}); using strictly closed causal resampling from ${timeframe.toUpperCase()} bars.`,
            }
          : {
              requestedTimeframe: hierarchy.biasTimeframe,
              mode: 'unavailable',
              barsCount: 0,
              externalFetchError: msg,
              detail: `External ${hierarchy.biasTimeframe.toUpperCase()} fetch failed (${msg}) and ${timeframe.toUpperCase()} history is too short to resample HTF.`,
            };
      }
    }
  }

  const mtfAnalysis = analyzeHierarchicalMarketStructure(bars, {
    executionTimeframe: timeframe,
    htfBars,
    strategy,
  });

  const ir = buildCanonicalStrategyIR(
    { ...strategy, timeframe: timeframe || strategy.timeframe },
    { assumptions: unifiedConfig.assumptions },
  );

  // Explicit incomplete/restricted strategy gate
  if (!eligibility.eligible || ir.blocked) {
    const blockedReasons = eligibility.reasons.length > 0 ? eligibility.reasons : ir.blockedReasons;
    const blockedRes = executeCanonicalBacktest(bars, { ...ir, blocked: true, blockedReasons }, meta.symbol, {
      startDate,
      endDate,
      dataSource,
    });
    return {
      ...blockedRes,
      strategyVersion: strategy.strategyVersion ?? 1,
      datasetHash: datasetIdentity.datasetHash,
      executionFingerprint,
      status: 'BLOCKED',
      failureCategory: 'BLOCKED_STRATEGY',
      blockedReasons,
      configUsed: unifiedConfig.snapshot,
      htfDataStatus,
      requestedWindow: { startDate, endDate, fullCoverage, coverageNote },
      timeframeHierarchy: {
        biasTimeframe: hierarchy.biasTimeframe,
        setupTimeframe: hierarchy.setupTimeframe,
        executionTimeframe: hierarchy.executionTimeframe,
        sourceOrigin: hierarchy.sourceOrigin,
        summary: hierarchy.summary,
      },
      diagnostics: {
        ...mtfAnalysis.diagnostics,
        barsEvaluated: windowBars.length,
        confirmationFailures: 0,
        rejectedEntryConditions: blockedReasons,
        executionRestrictions: blockedReasons,
        isLegitimateZeroTrade: false,
        summary: `Execution blocked: ${blockedReasons[0] || 'Strategy rules or source evidence are incomplete.'}`,
      },
    };
  }

  // Insufficient market data or unavailable mandatory HTF data gate (never fabricate candles)
  const hasExplicitHtfCondition =
    Boolean(strategy.compilerSpec?.executable_logic?.htf_timeframe) ||
    [...ir.longConditions, ...ir.shortConditions].some((c) => c.tf !== 'current');
  const htfUnavailableForRequiredRule =
    hasExplicitHtfCondition && htfDataStatus.mode === 'unavailable';

  if (windowBars.length < 15 || htfUnavailableForRequiredRule) {
    const reason = htfUnavailableForRequiredRule
      ? htfDataStatus.detail
      : windowBars.length === 0
        ? `No ${timeframe.toUpperCase()} bars found inside requested window${startDate ? ` (${startDate} to ${endDate || 'now'})` : ''}${availableStartIso ? `; available history spans ${availableStartIso} to ${availableEndIso}` : ''}.`
        : `Insufficient market data: only ${windowBars.length} ${timeframe.toUpperCase()} bar(s) available in requested window (minimum 15 bars required).`;

    const emptyStats = {
      asian: { trades: 0, winRate: 0, pnl: 0 },
      london: { trades: 0, winRate: 0, pnl: 0 },
      new_york: { trades: 0, winRate: 0, pnl: 0 },
      off_hours: { trades: 0, winRate: 0, pnl: 0 },
    };

    return {
      id: `bt-insufficient-${Date.now()}`,
      strategyId: ir.strategyId,
      strategyName: ir.strategyName,
      strategyVersion: strategy.strategyVersion ?? 1,
      symbol: meta.symbol,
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
      verdictReason: reason,
      sessionRespect: Boolean(ir.assumptions.enforceSessionSchedule),
      maxTradesPerDay: ir.assumptions.maxTradesPerDay ?? 5,
      skippedBySession: 0,
      skippedByDailyCap: 0,
      sessionBreakdown: emptyStats,
      windowStart: availableStartIso,
      windowEnd: availableEndIso,
      barsEvaluated: windowBars.length,
      dataSource,
      datasetHash: datasetIdentity.datasetHash,
      executionFingerprint,
      equityCurve: [],
      trades: [],
      createdAt: new Date().toISOString(),
      status: 'INSUFFICIENT_DATA',
      failureCategory: htfUnavailableForRequiredRule ? 'HTF_UNAVAILABLE' : 'INSUFFICIENT_DATA',
      blockedReasons: [reason],
      irVersion: ir.irVersion,
      specFingerprint: ir.specFingerprint,
      assumptions: ir.assumptions,
      configUsed: unifiedConfig.snapshot,
      htfDataStatus,
      requestedWindow: { startDate, endDate, fullCoverage: false, coverageNote: reason },
      totalCommission: 0,
      timeframeHierarchy: {
        biasTimeframe: hierarchy.biasTimeframe,
        setupTimeframe: hierarchy.setupTimeframe,
        executionTimeframe: hierarchy.executionTimeframe,
        sourceOrigin: hierarchy.sourceOrigin,
        summary: hierarchy.summary,
      },
      diagnostics: {
        ...mtfAnalysis.diagnostics,
        barsEvaluated: windowBars.length,
        confirmationFailures: 0,
        rejectedEntryConditions: [reason],
        executionRestrictions: [reason],
        isLegitimateZeroTrade: false,
        summary: reason,
      },
    };
  }

  const result = executeCanonicalBacktest(bars, ir, meta.symbol, {
    startDate,
    endDate,
    dataSource,
  });

  // Enrich every executed trade with causal MTF context, risk metrics & explainability
  const defaultCitation =
    strategy.compilerSpec?.explicit_entry_rules?.[0]?.source_citation ||
    strategy.sourceLabel ||
    'Canonical IR';
  const pointValue = ir.assumptions.pointValue ?? 1;
  result.trades = result.trades.map((trade) => {
    const snap = mtfAnalysis.getCausalBiasAtTime(trade.entryTime);
    const stopDist = Math.abs(trade.entryPrice - trade.stopLoss);
    const targetDist = Math.abs(trade.takeProfit - trade.entryPrice);
    const plannedRr = stopDist > 0 ? Number((targetDist / stopDist).toFixed(2)) : undefined;
    const riskAmount = Number((stopDist * trade.quantity * pointValue).toFixed(2));
    const expectedDir = trade.side === 'LONG' ? 'bull' : 'bear';
    const qualifyingZone = mtfAnalysis.zones
      .filter(
        (z) =>
          z.direction === expectedDir &&
          z.confirmedTime <= trade.entryTime &&
          (!z.endTime || z.endTime >= trade.entryTime) &&
          trade.entryPrice >= z.bottomPrice * 0.995 &&
          trade.entryPrice <= z.topPrice * 1.005,
      )
      .sort((a, b) => b.confirmedTime - a.confirmedTime)[0];
    const recentConfirm = mtfAnalysis.executionTimeframeState.events
      .filter(
        (e) =>
          e.direction === expectedDir &&
          e.confirmedTime <= trade.entryTime &&
          trade.entryTime - e.confirmedTime <= 86400 * 3,
      )
      .slice(-1)[0];

    const htfBiasLabel = snap.htfBias.toUpperCase();
    const ltfConfirmText = recentConfirm
      ? `${recentConfirm.kind} (${recentConfirm.tier})`
      : trade.signalRule;
    const explanation = [
      `${trade.side} executed at ${trade.entryPrice}.`,
      `HTF (${hierarchy.biasTimeframe.toUpperCase()}) bias: ${htfBiasLabel}.`,
      qualifyingZone ? `Zone: ${qualifyingZone.label} (${qualifyingZone.originRule}).` : 'Direct canonical rule trigger.',
      `Confirmation: ${ltfConfirmText}.`,
      plannedRr ? `Risk $${riskAmount} · Planned 1:${plannedRr} R:R.` : `Risk $${riskAmount}.`,
    ].join(' ');

    return {
      ...trade,
      riskAmount,
      plannedRr,
      htfBiasAtEntry: snap.htfBias,
      zoneId: qualifyingZone?.id,
      zoneLabel: qualifyingZone?.label,
      ltfConfirmation: ltfConfirmText,
      entrySequence: trade.signalRule,
      sourceCitation: qualifyingZone?.sourceCitation || defaultCitation,
      isOpen: trade.exitReason === 'END_OF_WINDOW',
      explanation,
    };
  });

  // Attach rich MTF hierarchy & zero-trade diagnostics
  const rejectedEntryConditions: string[] = [];
  if (result.totalTrades === 0) {
    rejectedEntryConditions.push(
      `No historical bar satisfied all required entry conditions simultaneously (${ir.executionMode}).`,
    );
    if (result.skippedBySession > 0) {
      rejectedEntryConditions.push(`${result.skippedBySession} candidate signal(s) skipped by session filter.`);
    }
    if (result.skippedByDailyCap > 0) {
      rejectedEntryConditions.push(`${result.skippedByDailyCap} candidate signal(s) skipped by daily trade cap.`);
    }
  }
  if (coverageNote) {
    rejectedEntryConditions.push(coverageNote);
  }

  result.strategyVersion = strategy.strategyVersion ?? 1;
  result.datasetHash = datasetIdentity.datasetHash;
  result.executionFingerprint = executionFingerprint;
  result.configUsed = unifiedConfig.snapshot;
  result.htfDataStatus = htfDataStatus;
  result.requestedWindow = { startDate, endDate, fullCoverage, coverageNote };
  result.failureCategory = result.totalTrades === 0 ? 'ZERO_TRADES_VALID' : 'NONE';
  result.timeframeHierarchy = {
    biasTimeframe: hierarchy.biasTimeframe,
    setupTimeframe: hierarchy.setupTimeframe,
    executionTimeframe: hierarchy.executionTimeframe,
    sourceOrigin: hierarchy.sourceOrigin,
    summary: hierarchy.summary,
  };
  result.diagnostics = {
    ...mtfAnalysis.diagnostics,
    barsEvaluated: result.barsEvaluated ?? windowBars.length,
    confirmationFailures:
      result.totalTrades === 0 ? mtfAnalysis.diagnostics.potentialSetupsIdentified : 0,
    rejectedEntryConditions,
    executionRestrictions: mtfAnalysis.diagnostics.executionRestrictions,
    isLegitimateZeroTrade: result.status !== 'BLOCKED' && !strategy.executionRestricted,
    summary:
      result.totalTrades > 0
        ? `Executed ${result.totalTrades} trade(s) across ${result.barsEvaluated ?? windowBars.length} bars (${hierarchy.summary}). HTF: ${htfDataStatus.detail}${coverageNote ? ` Note: ${coverageNote}` : ''}`
        : `0 valid trades across ${result.barsEvaluated ?? windowBars.length} bars (${hierarchy.summary}). ${mtfAnalysis.diagnostics.qualifiedZonesDetected} qualified zone(s), ${mtfAnalysis.diagnostics.potentialSetupsIdentified} aligned retest(s) — none satisfied full entry confirmation. HTF: ${htfDataStatus.detail}`,
  };

  // Bind exact code fingerprint for provenance parity
  const pineCode =
    strategy.pineScript && strategy.pineScript.trim().length > 0
      ? strategy.pineScript
      : generateCanonicalPineV6(strategy, ir.assumptions).pineCode;
  result.codeFingerprint = computeCodeFingerprint(pineCode);
  return result;
}
