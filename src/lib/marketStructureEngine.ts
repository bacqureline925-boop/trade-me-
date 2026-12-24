import type { OHLCVBar, Timeframe, TradingStrategy } from '../types/trading';
import { pineAtr, pinePivotHigh, pinePivotLow } from './canonicalStrategyIR';

export type StructureTier = 'external' | 'internal';
export type StructureDirection = 'bull' | 'bear';
export type MarketBias = 'bullish' | 'bearish' | 'neutral';

export type HierarchicalStructureEventKind =
  | 'BOS'
  | 'CHOCH'
  | 'MSS'
  | 'INTERNAL_SHIFT'
  | 'SWEEP'
  | 'UNCONFIRMED_BREAK';

export interface HierarchicalStructureEvent {
  id: string;
  timeframe: Timeframe;
  tier: StructureTier;
  kind: HierarchicalStructureEventKind;
  direction: StructureDirection;
  levelPrice: number;
  swingTime: number;
  confirmedTime: number;
  breakBarTime: number;
  protectedLevelRef?: number;
  htfBiasAtEvent: MarketBias;
  invalidatesHtfBias: boolean;
  isInternalShift: boolean;
  requiresCloseConfirmation: boolean;
  isConfirmedByBody: boolean;
  displacementRatio: number;
  sourceCitation: string;
  ruleId: string;
  explanation: string;
}

export type ZoneLifecycleState =
  | 'candidate'
  | 'confirmed'
  | 'active'
  | 'tested'
  | 'partially_mitigated'
  | 'fully_mitigated'
  | 'expired'
  | 'invalidated';

export type QualifiedZoneKind = 'supply' | 'demand' | 'order_block_bull' | 'order_block_bear' | 'fvg_bull' | 'fvg_bear';

export interface QualifiedZone {
  id: string;
  kind: QualifiedZoneKind;
  direction: StructureDirection;
  timeframe: Timeframe;
  tier: StructureTier;
  topPrice: number;
  bottomPrice: number;
  midpoint: number;
  formedTime: number;
  confirmedTime: number;
  testedTime?: number;
  mitigatedTime?: number;
  invalidatedTime?: number;
  endTime?: number;
  state: ZoneLifecycleState;
  isActive: boolean;
  isHistorical: boolean;
  touchCount: number;
  mitigationPct: number;
  displacementAtrRatio: number;
  hasImbalance: boolean;
  hasLiquiditySweepConfluence: boolean;
  htfAligned: boolean;
  label: string;
  originRule: string;
  sourceCitation: string;
  invalidationReason?: string;
}

export interface LiquidityPoolLevel {
  id: string;
  kind: 'eqh' | 'eql';
  timeframe: Timeframe;
  tier: StructureTier;
  price: number;
  firstTime: number;
  secondTime: number;
  swept: boolean;
  sweptTime?: number;
  label: string;
}

export interface TimeframeHierarchySpec {
  biasTimeframe: Timeframe;
  setupTimeframe: Timeframe;
  executionTimeframe: Timeframe;
  sourceOrigin: 'trader_spec' | 'strategy_default' | 'single_tf';
  isMultiTimeframe: boolean;
  summary: string;
}

export interface StructureSnapshotAtTime {
  timestamp: number;
  htfBias: MarketBias;
  setupBias: MarketBias;
  ltfBias: MarketBias;
  alignmentStatus: 'aligned_bull' | 'aligned_bear' | 'internal_pullback' | 'counter_trend' | 'neutral';
  activeExternalHigh: number | null;
  activeExternalLow: number | null;
  protectedLevel: number | null;
}

export interface ZeroTradeDiagnostics {
  barsEvaluated: number;
  qualifiedZonesDetected: number;
  activeZonesCount: number;
  historicalZonesCount: number;
  externalEventsCount: number;
  internalEventsCount: number;
  htfChochCount: number;
  ltfChochCount: number;
  sweepsCount: number;
  potentialSetupsIdentified: number;
  htfAlignmentFailures: number;
  confirmationFailures: number;
  rejectedEntryConditions: string[];
  executionRestrictions: string[];
  isLegitimateZeroTrade: boolean;
  summary: string;
}

export interface HierarchicalMarketAnalysis {
  hierarchy: TimeframeHierarchySpec;
  biasTimeframeState: {
    timeframe: Timeframe;
    bias: MarketBias;
    protectedHigh: number | null;
    protectedLow: number | null;
    lastExternalEvent: HierarchicalStructureEvent | null;
    events: HierarchicalStructureEvent[];
  };
  setupTimeframeState: {
    timeframe: Timeframe;
    bias: MarketBias;
    events: HierarchicalStructureEvent[];
  };
  executionTimeframeState: {
    timeframe: Timeframe;
    bias: MarketBias;
    protectedHigh: number | null;
    protectedLow: number | null;
    lastExternalEvent: HierarchicalStructureEvent | null;
    lastInternalEvent: HierarchicalStructureEvent | null;
    events: HierarchicalStructureEvent[];
  };
  allEvents: HierarchicalStructureEvent[];
  zones: QualifiedZone[];
  activeZones: QualifiedZone[];
  historicalZones: QualifiedZone[];
  liquidityPools: LiquidityPoolLevel[];
  alignmentStatus: 'aligned_bull' | 'aligned_bear' | 'internal_pullback' | 'counter_trend' | 'neutral';
  diagnostics: ZeroTradeDiagnostics;
  getCausalBiasAtTime: (tsSec: number) => StructureSnapshotAtTime;
  strategyVersion: number;
}

export interface HierarchicalAnalysisOptions {
  executionTimeframe: Timeframe;
  htfBars?: OHLCVBar[];
  strategy?: TradingStrategy | null;
  requireCloseConfirmation?: boolean;
  externalPivotLen?: number;
  internalPivotLen?: number;
  impulseAtrMult?: number;
  zoneMaxAgeBars?: number;
  includeFvg?: boolean;
  includeOrderBlocks?: boolean;
  includeSupplyDemand?: boolean;
  includeLiquidity?: boolean;
}

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '2m': 120,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '45m': 2700,
  '1h': 3600,
  '2h': 7200,
  '3h': 10800,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
  '1M': 2592000,
  '3M': 7776000,
  '6M': 15552000,
  '12M': 31536000,
};

const TF_ORDER: Timeframe[] = [
  '1m', '2m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M', '3M', '6M', '12M',
];

export function formatTimeframeBadge(tf: Timeframe): string {
  if (tf === '1d') return 'D1';
  if (tf === '1w') return 'W1';
  if (tf === '1M') return 'MN';
  return tf.toUpperCase();
}

export function stepUpTimeframe(tf: Timeframe, steps = 2): Timeframe {
  const idx = TF_ORDER.indexOf(tf);
  if (idx < 0) return '4h';
  const nextIdx = Math.min(TF_ORDER.length - 1, idx + steps);
  return TF_ORDER[nextIdx];
}

export function resolveTraderTimeframeHierarchy(
  strategy: TradingStrategy | null | undefined,
  executionTimeframe: Timeframe,
): TimeframeHierarchySpec {
  const execSec = TIMEFRAME_SECONDS[executionTimeframe] ?? 3600;
  const specHtf = strategy?.compilerSpec?.executable_logic?.htf_timeframe;

  // Check explicit condition-level timeframe overrides from the trader's compiled rules
  const allConds = [
    ...(strategy?.compilerSpec?.executable_logic?.long_conditions ?? []),
    ...(strategy?.compilerSpec?.executable_logic?.short_conditions ?? []),
  ];
  const condTfs = allConds
    .map((c) => c.tf)
    .filter((t): t is '1h' | '4h' | '1d' | '1w' => Boolean(t && t !== 'current'));

  const text = [
    strategy?.methodology || '',
    strategy?.description || '',
    strategy?.compilerSpec?.implementation_spec?.market_conditions || '',
    ...(strategy?.entryRules || []),
  ]
    .join(' ')
    .toLowerCase();

  const mentionsExplicitTf = (regex: RegExp) => regex.test(text);

  let biasTf: Timeframe | null = null;
  let setupTf: Timeframe | null = null;
  let sourceOrigin: TimeframeHierarchySpec['sourceOrigin'] = 'single_tf';

  if (specHtf && TIMEFRAME_SECONDS[specHtf] > execSec) {
    biasTf = specHtf;
    sourceOrigin = 'trader_spec';
  } else if (condTfs.length > 0) {
    const sorted = [...condTfs].sort((a, b) => TIMEFRAME_SECONDS[b] - TIMEFRAME_SECONDS[a]);
    if (TIMEFRAME_SECONDS[sorted[0]] > execSec) {
      biasTf = sorted[0];
      sourceOrigin = 'trader_spec';
    }
    if (sorted.length > 1 && TIMEFRAME_SECONDS[sorted[1]] > execSec && sorted[1] !== biasTf) {
      setupTf = sorted[1];
    }
  } else {
    if (mentionsExplicitTf(/\b(weekly|1w|w1)\b/) && TIMEFRAME_SECONDS['1w'] > execSec) {
      biasTf = '1w';
      sourceOrigin = 'trader_spec';
    } else if (mentionsExplicitTf(/\b(daily|1d|d1)\b/) && TIMEFRAME_SECONDS['1d'] > execSec) {
      biasTf = '1d';
      sourceOrigin = 'trader_spec';
    } else if (mentionsExplicitTf(/\b(4h|4-hour|4 hour|h4)\b/) && TIMEFRAME_SECONDS['4h'] > execSec) {
      biasTf = '4h';
      sourceOrigin = 'trader_spec';
    } else if (mentionsExplicitTf(/\b(1h|1-hour|1 hour|h1)\b/) && TIMEFRAME_SECONDS['1h'] > execSec) {
      biasTf = '1h';
      sourceOrigin = 'trader_spec';
    }
  }

  // Only infer intermediate setup timeframe when methodology clearly describes top-down / multi-timeframe workflow
  const mentionsMtf =
    sourceOrigin === 'trader_spec' ||
    /\b(top[- ]?down|multi[- ]?time\s?frame|mtf|htf|ltf|higher time\s?frame|lower time\s?frame)\b/i.test(text);

  if (!biasTf && mentionsMtf) {
    if (execSec <= 900) biasTf = '4h';
    else if (execSec <= 3600) biasTf = '1d';
    else if (execSec <= 14400) biasTf = '1d';
    else if (execSec <= 86400) biasTf = '1w';
    else biasTf = executionTimeframe;
    sourceOrigin = biasTf !== executionTimeframe ? 'strategy_default' : 'single_tf';
  }

  if (!biasTf || TIMEFRAME_SECONDS[biasTf] <= execSec) {
    biasTf = executionTimeframe;
    setupTf = executionTimeframe;
    return {
      biasTimeframe: biasTf,
      setupTimeframe: setupTf,
      executionTimeframe,
      sourceOrigin: 'single_tf',
      isMultiTimeframe: false,
      summary: `Single-TF (${formatTimeframeBadge(executionTimeframe)})`,
    };
  }

  if (!setupTf) {
    const biasSec = TIMEFRAME_SECONDS[biasTf];
    if (execSec <= 900 && biasSec >= 14400) {
      setupTf = mentionsExplicitTf(/\b(1h|1-hour|h1)\b/) ? '1h' : '1h';
    } else if (execSec <= 3600 && biasSec >= 86400) {
      setupTf = '4h';
    } else {
      setupTf = biasTf;
    }
  }

  return {
    biasTimeframe: biasTf,
    setupTimeframe: setupTf,
    executionTimeframe,
    sourceOrigin,
    isMultiTimeframe: biasTf !== executionTimeframe,
    summary:
      setupTf !== biasTf && setupTf !== executionTimeframe
        ? `${formatTimeframeBadge(biasTf)} Bias -> ${formatTimeframeBadge(setupTf)} Setup -> ${formatTimeframeBadge(executionTimeframe)} Exec`
        : `${formatTimeframeBadge(biasTf)} Bias -> ${formatTimeframeBadge(executionTimeframe)} Exec`,
  };
}

/**
 * Strictly causal OHLCV resampling: aggregates LTF bars into completed HTF buckets.
 * Every returned HTF candle has `time` = bucket start timestamp (Unix seconds).
 * Consumers MUST only read a bucket once its closing boundary `<= currentExecTime`.
 */
export function resampleBarsCausal(
  bars: OHLCVBar[],
  targetTimeframe: Timeframe,
): Array<OHLCVBar & { closeBoundaryTime: number }> {
  if (bars.length === 0) return [];
  const bucketSec = TIMEFRAME_SECONDS[targetTimeframe] ?? 14400;
  const result: Array<OHLCVBar & { closeBoundaryTime: number }> = [];

  let curBucketStart = -1;
  let cur: (OHLCVBar & { closeBoundaryTime: number }) | null = null;

  for (const b of bars) {
    const bucketStart = Math.floor(b.time / bucketSec) * bucketSec;
    if (bucketStart !== curBucketStart) {
      if (cur) result.push(cur);
      curBucketStart = bucketStart;
      cur = {
        time: bucketStart,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
        closeBoundaryTime: bucketStart + bucketSec,
      };
    } else if (cur) {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume || 0;
    }
  }
  if (cur) result.push(cur);
  return result;
}

interface PivotRef {
  idx: number;
  barTime: number;
  confirmedIdx: number;
  confirmedTime: number;
  price: number;
}

interface SingleTfStructureOutput {
  bias: MarketBias;
  protectedHigh: number | null;
  protectedLow: number | null;
  events: HierarchicalStructureEvent[];
  biasTimeline: Array<{ time: number; bias: MarketBias; protectedHigh: number | null; protectedLow: number | null }>;
  swingHighs: PivotRef[];
  swingLows: PivotRef[];
}

function analyzeSingleTimeframeStructure(
  bars: OHLCVBar[],
  timeframe: Timeframe,
  params: {
    tier: StructureTier;
    pivotLen: number;
    requireCloseConfirmation: boolean;
    htfBiasAtTime?: (ts: number) => MarketBias;
    isHighestBiasTf: boolean;
    sourceCitation: string;
    ruleId: string;
    minBarsBetweenEvents?: number;
  },
): SingleTfStructureOutput {
  const n = bars.length;
  const pivotLen = Math.max(2, Math.min(12, Math.round(params.pivotLen)));
  const minGap = params.minBarsBetweenEvents ?? Math.max(3, Math.round(pivotLen * 1.1));

  if (n < pivotLen * 2 + 4) {
    return {
      bias: 'neutral',
      protectedHigh: null,
      protectedLow: null,
      events: [],
      biasTimeline: [],
      swingHighs: [],
      swingLows: [],
    };
  }

  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const atr = pineAtr(bars, 14);
  const pHighs = pinePivotHigh(highs, pivotLen, pivotLen);
  const pLows = pinePivotLow(lows, pivotLen, pivotLen);

  // Track pivots STRICTLY at their confirmation bar (causal: zero look-ahead)
  const swingHighs: PivotRef[] = [];
  const swingLows: PivotRef[] = [];
  const events: HierarchicalStructureEvent[] = [];
  const biasTimeline: Array<{
    time: number;
    bias: MarketBias;
    protectedHigh: number | null;
    protectedLow: number | null;
  }> = [];

  let bias: MarketBias = 'neutral';
  let protectedHigh: number | null = null;
  let protectedLow: number | null = null;
  let lastBrokenHighBarTime = -1;
  let lastBrokenLowBarTime = -1;
  let lastEventIdx = -999;
  let recentSweepDir: StructureDirection | null = null;
  let recentSweepIdx = -999;

  for (let i = 0; i < n; i++) {
    const b = bars[i];

    // Reveal pivot at exact causal confirmation bar i (representing pivot at i - pivotLen)
    if (pHighs[i] !== null) {
      const originIdx = i - pivotLen;
      const pRef: PivotRef = {
        idx: originIdx,
        barTime: bars[originIdx].time,
        confirmedIdx: i,
        confirmedTime: b.time,
        price: pHighs[i] as number,
      };
      swingHighs.push(pRef);
      if (protectedHigh === null || (bias === 'bearish' && pRef.price < protectedHigh)) {
        protectedHigh = pRef.price;
      }
    }
    if (pLows[i] !== null) {
      const originIdx = i - pivotLen;
      const pRef: PivotRef = {
        idx: originIdx,
        barTime: bars[originIdx].time,
        confirmedIdx: i,
        confirmedTime: b.time,
        price: pLows[i] as number,
      };
      swingLows.push(pRef);
      if (protectedLow === null || (bias === 'bullish' && pRef.price > protectedLow)) {
        protectedLow = pRef.price;
      }
    }

    const lastH = swingHighs[swingHighs.length - 1];
    const lastL = swingLows[swingLows.length - 1];
    const prev = i > 0 ? bars[i - 1] : b;
    const range = Math.max(1e-8, b.high - b.low);
    const body = Math.abs(b.close - b.open);
    const atrVal = atr[i] ?? range;
    const displacementRatio = atrVal > 0 ? Number((body / atrVal).toFixed(2)) : 0;
    const htfBias = params.htfBiasAtTime ? params.htfBiasAtTime(b.time) : bias;
    const canEmit = i - lastEventIdx >= minGap;

    // 1. Check break or sweep above most recent confirmed swing high
    if (lastH && lastH.barTime !== lastBrokenHighBarTime && canEmit) {
      const closeBreakUp = b.close > lastH.price && prev.close <= lastH.price;
      const wickBreakUp = b.high > lastH.price && b.close <= lastH.price;

      if (closeBreakUp) {
        const isReversal = bias === 'bearish';
        const isDisplacement = displacementRatio >= 1.15 && body >= range * 0.55;
        const hadBearSweep = recentSweepDir === 'bull' && i - recentSweepIdx <= 18;
        const invalidatesHtfBias =
          params.isHighestBiasTf &&
          params.tier === 'external' &&
          isReversal &&
          (protectedHigh === null || b.close > Math.min(lastH.price, protectedHigh) * 0.9999);

        let kind: HierarchicalStructureEventKind = 'BOS';
        let isInternalShift = params.tier === 'internal';
        if (isReversal) {
          if (params.tier === 'internal') {
            kind = 'INTERNAL_SHIFT';
            isInternalShift = true;
          } else if (hadBearSweep && isDisplacement) {
            kind = 'MSS';
          } else {
            kind = 'CHOCH';
            // A lower-TF CHoCH inside a bearish HTF trend is strictly an internal/LTF shift, NOT an HTF reversal
            if (!params.isHighestBiasTf && htfBias === 'bearish') {
              isInternalShift = true;
            }
          }
        }

        const tfLabel = formatTimeframeBadge(timeframe);
        const explanation =
          kind === 'CHOCH' && !params.isHighestBiasTf && htfBias === 'bearish'
            ? `${tfLabel} bullish CHoCH detected while HTF remains bearish — classified as LTF pullback/shift; HTF bias is NOT invalidated.`
            : kind === 'INTERNAL_SHIFT'
              ? `${tfLabel} internal bullish shift above ${lastH.price.toFixed(5)} (does not reverse external structure).`
              : `${tfLabel} ${params.tier} bullish ${kind} confirmed by candle close above ${lastH.price.toFixed(5)}.`;

        events.push({
          id: `${timeframe}-${params.tier}-${kind.toLowerCase()}-bull-${b.time}`,
          timeframe,
          tier: params.tier,
          kind,
          direction: 'bull',
          levelPrice: lastH.price,
          swingTime: lastH.barTime,
          confirmedTime: b.time,
          breakBarTime: b.time,
          protectedLevelRef: protectedHigh ?? undefined,
          htfBiasAtEvent: htfBias,
          invalidatesHtfBias,
          isInternalShift,
          requiresCloseConfirmation: params.requireCloseConfirmation,
          isConfirmedByBody: true,
          displacementRatio,
          sourceCitation: params.sourceCitation,
          ruleId: params.ruleId,
          explanation,
        });

        bias = 'bullish';
        protectedLow = lastL ? lastL.price : Math.min(b.low, prev.low);
        if (isReversal || (protectedHigh !== null && b.close > protectedHigh)) {
          protectedHigh = b.high;
        }
        lastBrokenHighBarTime = lastH.barTime;
        lastEventIdx = i;
        recentSweepDir = null;
      } else if (wickBreakUp) {
        const tfLabel = formatTimeframeBadge(timeframe);
        const isSweep = b.close < lastH.price;
        events.push({
          id: `${timeframe}-${params.tier}-${isSweep ? 'sweep' : 'unconf'}-bear-${b.time}`,
          timeframe,
          tier: params.tier,
          kind: isSweep ? 'SWEEP' : 'UNCONFIRMED_BREAK',
          direction: 'bear',
          levelPrice: lastH.price,
          swingTime: lastH.barTime,
          confirmedTime: b.time,
          breakBarTime: b.time,
          protectedLevelRef: protectedHigh ?? undefined,
          htfBiasAtEvent: htfBias,
          invalidatesHtfBias: false,
          isInternalShift: true,
          requiresCloseConfirmation: params.requireCloseConfirmation,
          isConfirmedByBody: false,
          displacementRatio,
          sourceCitation: params.sourceCitation,
          ruleId: params.ruleId,
          explanation: isSweep
            ? `${tfLabel} buy-side liquidity sweep above ${lastH.price.toFixed(5)} rejected by close back below level.`
            : `${tfLabel} unconfirmed wick break above ${lastH.price.toFixed(5)} without body close.`,
        });
        recentSweepDir = 'bear';
        recentSweepIdx = i;
        lastBrokenHighBarTime = lastH.barTime;
        lastEventIdx = i;
      }
    }

    // 2. Check break or sweep below most recent confirmed swing low
    if (lastL && lastL.barTime !== lastBrokenLowBarTime && i - lastEventIdx >= minGap) {
      const closeBreakDown = b.close < lastL.price && prev.close >= lastL.price;
      const wickBreakDown = b.low < lastL.price && b.close >= lastL.price;

      if (closeBreakDown) {
        const isReversal = bias === 'bullish';
        const isDisplacement = displacementRatio >= 1.15 && body >= range * 0.55;
        const hadBullSweep = recentSweepDir === 'bear' && i - recentSweepIdx <= 18;
        const invalidatesHtfBias =
          params.isHighestBiasTf &&
          params.tier === 'external' &&
          isReversal &&
          (protectedLow === null || b.close < Math.max(lastL.price, protectedLow) * 1.0001);

        let kind: HierarchicalStructureEventKind = 'BOS';
        let isInternalShift = params.tier === 'internal';
        if (isReversal) {
          if (params.tier === 'internal') {
            kind = 'INTERNAL_SHIFT';
            isInternalShift = true;
          } else if (hadBullSweep && isDisplacement) {
            kind = 'MSS';
          } else {
            kind = 'CHOCH';
            // A lower-TF CHoCH inside a bullish HTF trend is strictly an internal/LTF shift, NOT an HTF reversal
            if (!params.isHighestBiasTf && htfBias === 'bullish') {
              isInternalShift = true;
            }
          }
        }

        const tfLabel = formatTimeframeBadge(timeframe);
        const explanation =
          kind === 'CHOCH' && !params.isHighestBiasTf && htfBias === 'bullish'
            ? `${tfLabel} bearish CHoCH detected while HTF remains bullish — classified as LTF pullback/shift; HTF bias is NOT invalidated.`
            : kind === 'INTERNAL_SHIFT'
              ? `${tfLabel} internal bearish shift below ${lastL.price.toFixed(5)} (does not reverse external structure).`
              : `${tfLabel} ${params.tier} bearish ${kind} confirmed by candle close below ${lastL.price.toFixed(5)}.`;

        events.push({
          id: `${timeframe}-${params.tier}-${kind.toLowerCase()}-bear-${b.time}`,
          timeframe,
          tier: params.tier,
          kind,
          direction: 'bear',
          levelPrice: lastL.price,
          swingTime: lastL.barTime,
          confirmedTime: b.time,
          breakBarTime: b.time,
          protectedLevelRef: protectedLow ?? undefined,
          htfBiasAtEvent: htfBias,
          invalidatesHtfBias,
          isInternalShift,
          requiresCloseConfirmation: params.requireCloseConfirmation,
          isConfirmedByBody: true,
          displacementRatio,
          sourceCitation: params.sourceCitation,
          ruleId: params.ruleId,
          explanation,
        });

        bias = 'bearish';
        protectedHigh = lastH ? lastH.price : Math.max(b.high, prev.high);
        if (isReversal || (protectedLow !== null && b.close < protectedLow)) {
          protectedLow = b.low;
        }
        lastBrokenLowBarTime = lastL.barTime;
        lastEventIdx = i;
        recentSweepDir = null;
      } else if (wickBreakDown) {
        const tfLabel = formatTimeframeBadge(timeframe);
        const isSweep = b.close > lastL.price;
        events.push({
          id: `${timeframe}-${params.tier}-${isSweep ? 'sweep' : 'unconf'}-bull-${b.time}`,
          timeframe,
          tier: params.tier,
          kind: isSweep ? 'SWEEP' : 'UNCONFIRMED_BREAK',
          direction: 'bull',
          levelPrice: lastL.price,
          swingTime: lastL.barTime,
          confirmedTime: b.time,
          breakBarTime: b.time,
          protectedLevelRef: protectedLow ?? undefined,
          htfBiasAtEvent: htfBias,
          invalidatesHtfBias: false,
          isInternalShift: true,
          requiresCloseConfirmation: params.requireCloseConfirmation,
          isConfirmedByBody: false,
          displacementRatio,
          sourceCitation: params.sourceCitation,
          ruleId: params.ruleId,
          explanation: isSweep
            ? `${tfLabel} sell-side liquidity sweep below ${lastL.price.toFixed(5)} rejected by close back above level.`
            : `${tfLabel} unconfirmed wick break below ${lastL.price.toFixed(5)} without body close.`,
        });
        recentSweepDir = 'bull';
        recentSweepIdx = i;
        lastBrokenLowBarTime = lastL.barTime;
        lastEventIdx = i;
      }
    }

    biasTimeline.push({
      time: b.time,
      bias,
      protectedHigh,
      protectedLow,
    });
  }

  return {
    bias,
    protectedHigh,
    protectedLow,
    events,
    biasTimeline,
    swingHighs,
    swingLows,
  };
}

function lookupBiasAtTime(
  timeline: Array<{ time: number; bias: MarketBias; protectedHigh: number | null; protectedLow: number | null }>,
  tsSec: number,
  bucketCloseOffsetSec = 0,
): { bias: MarketBias; protectedHigh: number | null; protectedLow: number | null } {
  if (timeline.length === 0) return { bias: 'neutral', protectedHigh: null, protectedLow: null };
  let lo = 0;
  let hi = timeline.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    // Causal availability: only use HTF bar whose closing boundary <= tsSec
    if (timeline[mid].time + bucketCloseOffsetSec <= tsSec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return { bias: 'neutral', protectedHigh: null, protectedLow: null };
  return timeline[best];
}

function zonesOverlapMeaningfully(a: QualifiedZone, b: QualifiedZone): boolean {
  if (a.direction !== b.direction || a.timeframe !== b.timeframe) return false;
  if (a.isActive !== b.isActive) return false;
  const overlapTop = Math.min(a.topPrice, b.topPrice);
  const overlapBot = Math.max(a.bottomPrice, b.bottomPrice);
  if (overlapTop <= overlapBot) return false;
  const overlap = overlapTop - overlapBot;
  const minH = Math.max(1e-8, Math.min(a.topPrice - a.bottomPrice, b.topPrice - b.bottomPrice));
  return overlap / minH >= 0.55;
}

function qualifySupplyDemandZones(
  bars: OHLCVBar[],
  timeframe: Timeframe,
  tier: StructureTier,
  params: {
    impulseAtrMult: number;
    maxAgeBars: number;
    htfBiasAtTime: (ts: number) => MarketBias;
    events: HierarchicalStructureEvent[];
    includeSupplyDemand: boolean;
    includeOrderBlocks: boolean;
    includeFvg: boolean;
    sourceCitation: string;
  },
): QualifiedZone[] {
  const n = bars.length;
  if (n < 20) return [];
  const atr = pineAtr(bars, 14);
  const candidates: QualifiedZone[] = [];
  const tfBadge = formatTimeframeBadge(timeframe);

  const hasNearbySweep = (dir: StructureDirection, formedTime: number, maxWindowSec: number) =>
    params.events.some(
      (ev) =>
        ev.kind === 'SWEEP' &&
        ev.direction === dir &&
        Math.abs(ev.breakBarTime - formedTime) <= maxWindowSec,
    );
  const tfSec = TIMEFRAME_SECONDS[timeframe] ?? 3600;

  // 1. Supply / Demand & Order Block zones driven by displacement impulses (causal formation -> forward lifecycle)
  if (params.includeSupplyDemand || params.includeOrderBlocks) {
    for (let i = 15; i < n - 1; i++) {
      const base = bars[i - 1];
      const impulse = bars[i];
      const atrVal = atr[i] ?? Math.max(1e-8, impulse.high - impulse.low);
      const impulseBody = Math.abs(impulse.close - impulse.open);
      const impulseAtrRatio = atrVal > 0 ? impulseBody / atrVal : 0;

      if (impulseAtrRatio < params.impulseAtrMult) continue;

      const isBullImpulse = impulse.close > impulse.open && impulse.close > base.high;
      const isBearImpulse = impulse.close < impulse.open && impulse.close < base.low;
      if (!isBullImpulse && !isBearImpulse) continue;

      const nextBar = bars[i + 1];
      const hasImbalance = isBullImpulse
        ? nextBar.low > base.high
        : nextBar.high < base.low;

      // Require structural quality: either imbalance OR strong displacement >= 1.5x ATR
      if (!hasImbalance && impulseAtrRatio < Math.max(1.45, params.impulseAtrMult)) continue;

      const direction: StructureDirection = isBullImpulse ? 'bull' : 'bear';
      const topPrice = isBullImpulse
        ? Math.max(base.open, base.close, base.low + (base.high - base.low) * 0.45)
        : base.high;
      const bottomPrice = isBullImpulse
        ? base.low
        : Math.min(base.open, base.close, base.high - (base.high - base.low) * 0.45);
      if (topPrice <= bottomPrice) continue;

      const htfBias = params.htfBiasAtTime(impulse.time);
      const htfAligned =
        htfBias === 'neutral' ||
        (direction === 'bull' && htfBias === 'bullish') ||
        (direction === 'bear' && htfBias === 'bearish');
      const sweepConfluence = hasNearbySweep(direction, base.time, tfSec * 6);

      // Evaluate lifecycle strictly forward from confirmation bar i + 1
      let state: ZoneLifecycleState = 'active';
      let touchCount = 0;
      let testedTime: number | undefined;
      let mitigatedTime: number | undefined;
      let invalidatedTime: number | undefined;
      let mitigationPct = 0;
      let invalidationReason: string | undefined;
      const zoneHeight = Math.max(1e-8, topPrice - bottomPrice);

      for (let j = i + 1; j < n; j++) {
        const fb = bars[j];
        const age = j - i;

        if (direction === 'bull') {
          if (fb.close < bottomPrice) {
            state = 'invalidated';
            invalidatedTime = fb.time;
            mitigationPct = 100;
            invalidationReason = `Candle closed below demand boundary (${bottomPrice.toFixed(5)})`;
            break;
          }
          if (fb.low <= topPrice) {
            touchCount++;
            if (!testedTime) testedTime = fb.time;
            const depth = Math.min(1, Math.max(0, (topPrice - fb.low) / zoneHeight));
            mitigationPct = Math.max(mitigationPct, Math.round(depth * 100));
            if (mitigationPct >= 90) {
              state = 'fully_mitigated';
              mitigatedTime = fb.time;
              break;
            } else if (mitigationPct >= 50) {
              state = 'partially_mitigated';
              if (!mitigatedTime) mitigatedTime = fb.time;
            } else {
              state = 'tested';
            }
          }
        } else {
          if (fb.close > topPrice) {
            state = 'invalidated';
            invalidatedTime = fb.time;
            mitigationPct = 100;
            invalidationReason = `Candle closed above supply boundary (${topPrice.toFixed(5)})`;
            break;
          }
          if (fb.high >= bottomPrice) {
            touchCount++;
            if (!testedTime) testedTime = fb.time;
            const depth = Math.min(1, Math.max(0, (fb.high - bottomPrice) / zoneHeight));
            mitigationPct = Math.max(mitigationPct, Math.round(depth * 100));
            if (mitigationPct >= 90) {
              state = 'fully_mitigated';
              mitigatedTime = fb.time;
              break;
            } else if (mitigationPct >= 50) {
              state = 'partially_mitigated';
              if (!mitigatedTime) mitigatedTime = fb.time;
            } else {
              state = 'tested';
            }
          }
        }

        if (age >= params.maxAgeBars && state === 'active') {
          state = 'expired';
          invalidatedTime = fb.time;
          invalidationReason = `Zone exceeded max age (${params.maxAgeBars} bars) without retest`;
          break;
        }
      }

      const isActive = state === 'active' || state === 'tested' || state === 'partially_mitigated';
      const endTime = invalidatedTime ?? (state === 'fully_mitigated' ? mitigatedTime : undefined);
      const kind: QualifiedZoneKind =
        params.includeOrderBlocks && !params.includeSupplyDemand
          ? direction === 'bull'
            ? 'order_block_bull'
            : 'order_block_bear'
          : direction === 'bull'
            ? 'demand'
            : 'supply';

      candidates.push({
        id: `${timeframe}-${kind}-${base.time}`,
        kind,
        direction,
        timeframe,
        tier,
        topPrice,
        bottomPrice,
        midpoint: (topPrice + bottomPrice) / 2,
        formedTime: base.time,
        confirmedTime: impulse.time,
        testedTime,
        mitigatedTime,
        invalidatedTime,
        endTime,
        state,
        isActive,
        isHistorical: !isActive,
        touchCount,
        mitigationPct,
        displacementAtrRatio: Number(impulseAtrRatio.toFixed(2)),
        hasImbalance,
        hasLiquiditySweepConfluence: sweepConfluence,
        htfAligned,
        label:
          tier === 'external'
            ? `${tfBadge} ${direction === 'bull' ? 'DEMAND' : 'SUPPLY'}`
            : direction === 'bull'
              ? `${tfBadge} OB/DEM`
              : `${tfBadge} OB/SUP`,
        originRule: `Displacement ${impulseAtrRatio.toFixed(2)}x ATR${hasImbalance ? ' + FVG imbalance' : ''}${sweepConfluence ? ' + Liquidity sweep' : ''}`,
        sourceCitation: params.sourceCitation,
        invalidationReason,
      });
    }
  }

  // 2. Fair Value Gaps (FVG) when requested by methodology
  if (params.includeFvg && n >= 10) {
    for (let i = 2; i < n; i++) {
      const b0 = bars[i - 2];
      const b1 = bars[i - 1];
      const b2 = bars[i];
      const atrVal = atr[i] ?? Math.max(1e-8, b1.high - b1.low);

      const bullGap = b2.low - b0.high;
      const bearGap = b0.low - b2.high;
      const isBullFvg = bullGap > atrVal * 0.25 && b1.close > b1.open;
      const isBearFvg = bearGap > atrVal * 0.25 && b1.close < b1.open;
      if (!isBullFvg && !isBearFvg) continue;

      const direction: StructureDirection = isBullFvg ? 'bull' : 'bear';
      const topPrice = isBullFvg ? b2.low : b0.low;
      const bottomPrice = isBullFvg ? b0.high : b2.high;
      let state: ZoneLifecycleState = 'active';
      let mitigatedTime: number | undefined;
      let testedTime: number | undefined;
      let invalidatedTime: number | undefined;
      let touchCount = 0;

      for (let j = i + 1; j < n; j++) {
        const fb = bars[j];
        if (isBullFvg) {
          if (fb.close < bottomPrice) {
            state = 'invalidated';
            invalidatedTime = fb.time;
            break;
          }
          if (fb.low <= bottomPrice) {
            state = 'fully_mitigated';
            mitigatedTime = fb.time;
            touchCount++;
            break;
          }
          if (fb.low <= topPrice) {
            touchCount++;
            if (!testedTime) testedTime = fb.time;
            state = 'partially_mitigated';
          }
        } else {
          if (fb.close > topPrice) {
            state = 'invalidated';
            invalidatedTime = fb.time;
            break;
          }
          if (fb.high >= topPrice) {
            state = 'fully_mitigated';
            mitigatedTime = fb.time;
            touchCount++;
            break;
          }
          if (fb.high >= bottomPrice) {
            touchCount++;
            if (!testedTime) testedTime = fb.time;
            state = 'partially_mitigated';
          }
        }
        if (j - i >= params.maxAgeBars && state === 'active') {
          state = 'expired';
          invalidatedTime = fb.time;
          break;
        }
      }

      const isActive = state === 'active' || state === 'partially_mitigated';
      candidates.push({
        id: `${timeframe}-fvg-${direction}-${b1.time}`,
        kind: direction === 'bull' ? 'fvg_bull' : 'fvg_bear',
        direction,
        timeframe,
        tier,
        topPrice,
        bottomPrice,
        midpoint: (topPrice + bottomPrice) / 2,
        formedTime: b1.time,
        confirmedTime: b2.time,
        testedTime,
        mitigatedTime,
        invalidatedTime,
        endTime: invalidatedTime ?? (state === 'fully_mitigated' ? mitigatedTime : undefined),
        state,
        isActive,
        isHistorical: !isActive,
        touchCount,
        mitigationPct: state === 'fully_mitigated' || state === 'invalidated' ? 100 : state === 'partially_mitigated' ? 50 : 0,
        displacementAtrRatio: Number(((isBullFvg ? bullGap : bearGap) / Math.max(1e-8, atrVal)).toFixed(2)),
        hasImbalance: true,
        hasLiquiditySweepConfluence: false,
        htfAligned:
          params.htfBiasAtTime(b2.time) === 'neutral' ||
          (direction === 'bull' && params.htfBiasAtTime(b2.time) === 'bullish') ||
          (direction === 'bear' && params.htfBiasAtTime(b2.time) === 'bearish'),
        label: `${tfBadge} ${direction === 'bull' ? 'FVG+' : 'FVG-'}`,
        originRule: '3-candle imbalance gap > 0.25 ATR',
        sourceCitation: params.sourceCitation,
      });
    }
  }

  // Deduplicate overlapping zones (preferring newer, higher-displacement, active zones)
  const deduped: QualifiedZone[] = [];
  const sorted = [...candidates].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (b.displacementAtrRatio !== a.displacementAtrRatio) {
      return b.displacementAtrRatio - a.displacementAtrRatio;
    }
    return b.formedTime - a.formedTime;
  });

  for (const z of sorted) {
    if (deduped.some((existing) => zonesOverlapMeaningfully(existing, z))) continue;
    deduped.push(z);
  }

  // Keep clean visual caps while preserving historical inspectability
  const active = deduped.filter((z) => z.isActive).slice(0, 6);
  const historical = deduped
    .filter((z) => !z.isActive)
    .sort((a, b) => b.formedTime - a.formedTime)
    .slice(0, 10);

  return [...active, ...historical].sort((a, b) => a.formedTime - b.formedTime);
}

function detectLiquidityPools(
  bars: OHLCVBar[],
  swingHighs: PivotRef[],
  swingLows: PivotRef[],
  timeframe: Timeframe,
  tier: StructureTier,
): LiquidityPoolLevel[] {
  if (bars.length < 10) return [];
  const pools: LiquidityPoolLevel[] = [];
  const lastClose = bars[bars.length - 1].close;
  const tol = Math.max(1e-8, lastClose * 0.0012);
  const tfBadge = formatTimeframeBadge(timeframe);

  for (let i = swingHighs.length - 1; i >= 1 && pools.filter((p) => p.kind === 'eqh').length < 2; i--) {
    const a = swingHighs[i];
    const b = swingHighs[i - 1];
    if (Math.abs(a.price - b.price) <= tol && a.barTime > b.barTime) {
      const level = Math.max(a.price, b.price);
      const sweepBar = bars.find((bar) => bar.time > a.confirmedTime && bar.high > level);
      pools.push({
        id: `${timeframe}-eqh-${b.barTime}-${a.barTime}`,
        kind: 'eqh',
        timeframe,
        tier,
        price: level,
        firstTime: b.barTime,
        secondTime: a.barTime,
        swept: Boolean(sweepBar),
        sweptTime: sweepBar?.time,
        label: `${tfBadge} EQH`,
      });
    }
  }

  for (let i = swingLows.length - 1; i >= 1 && pools.filter((p) => p.kind === 'eql').length < 2; i--) {
    const a = swingLows[i];
    const b = swingLows[i - 1];
    if (Math.abs(a.price - b.price) <= tol && a.barTime > b.barTime) {
      const level = Math.min(a.price, b.price);
      const sweepBar = bars.find((bar) => bar.time > a.confirmedTime && bar.low < level);
      pools.push({
        id: `${timeframe}-eql-${b.barTime}-${a.barTime}`,
        kind: 'eql',
        timeframe,
        tier,
        price: level,
        firstTime: b.barTime,
        secondTime: a.barTime,
        swept: Boolean(sweepBar),
        sweptTime: sweepBar?.time,
        label: `${tfBadge} EQL`,
      });
    }
  }

  return pools;
}

/**
 * Authoritative Shared Hierarchical Multi-Timeframe Market Structure & Zone Lifecycle Engine.
 * Consumed directly by BOTH the chart renderer AND the backtesting/execution engine.
 * Strictly causal: zero repainting, zero future-bar leakage.
 */
export function analyzeHierarchicalMarketStructure(
  executionBars: OHLCVBar[],
  options: HierarchicalAnalysisOptions,
): HierarchicalMarketAnalysis {
  const { executionTimeframe, strategy } = options;
  const hierarchy = resolveTraderTimeframeHierarchy(strategy, executionTimeframe);
  const strategyVersion = strategy?.strategyVersion ?? 1;

  const execConds = [
    ...(strategy?.compilerSpec?.executable_logic?.long_conditions ?? []),
    ...(strategy?.compilerSpec?.executable_logic?.short_conditions ?? []),
  ];
  const strategyText = [
    strategy?.name || '',
    strategy?.methodology || '',
    strategy?.description || '',
    ...(strategy?.entryRules || []),
  ]
    .join(' ')
    .toLowerCase();

  const getCondType = (c: unknown): string => {
    if (!c || typeof c !== 'object') return '';
    const rec = c as { type?: unknown; kind?: unknown };
    return typeof rec.type === 'string'
      ? rec.type
      : typeof rec.kind === 'string'
        ? rec.kind
        : '';
  };

  const includeFvg =
    options.includeFvg ??
    (execConds.some((c) => getCondType(c).startsWith('fvg_')) ||
      /\b(fvg|fair value gap|imbalance)\b/i.test(strategyText));
  const includeOrderBlocks =
    options.includeOrderBlocks ??
    (execConds.some((c) => getCondType(c).startsWith('order_block_')) ||
      /\b(order block|\bob\b)\b/i.test(strategyText));
  const includeSupplyDemand =
    options.includeSupplyDemand ??
    (execConds.length === 0 ||
      execConds.some((c) => {
        const t = getCondType(c);
        return t.startsWith('supply_') || t.startsWith('demand_');
      }) ||
      /\b(supply|demand|zone|poi|support|resistance)\b/i.test(strategyText) ||
      !includeFvg);
  const includeLiquidity =
    options.includeLiquidity ??
    (execConds.some((c) => getCondType(c).startsWith('liquidity_sweep_')) ||
      /\b(liquidity|sweep|eqh|eql|bsl|ssl|inducement)\b/i.test(strategyText) ||
      true);

  const sourceCitation =
    strategy?.compilerSpec?.explicit_entry_rules?.[0]?.source_citation ||
    strategy?.sourceLabel ||
    'Canonical Strategy Spec';
  const ruleId = strategy?.compilerSpec?.explicit_entry_rules?.[0]?.id || 'MTF_STRUCTURE_RULE';

  const requireCloseConfirmation = options.requireCloseConfirmation ?? true;
  const extPivot = options.externalPivotLen ?? (strategy?.visualSpec?.swingLookback ? Math.max(3, Math.round(strategy.visualSpec.swingLookback / 2)) : 5);
  const intPivot = options.internalPivotLen ?? Math.max(2, Math.min(3, extPivot - 2));
  const impulseAtrMult = options.impulseAtrMult ?? 1.25;
  const maxAgeBars = options.zoneMaxAgeBars ?? 140;

  // 1. Prepare causally aligned Higher-Timeframe (Bias) bars
  const biasTf = hierarchy.biasTimeframe;
  const biasBucketSec = TIMEFRAME_SECONDS[biasTf] ?? 14400;
  let biasBars: OHLCVBar[] = [];
  let biasCloseOffsetSec = 0;

  if (!hierarchy.isMultiTimeframe) {
    biasBars = executionBars;
    biasCloseOffsetSec = 0;
  } else if (options.htfBars && options.htfBars.length >= 16) {
    biasBars = options.htfBars;
    biasCloseOffsetSec = biasBucketSec;
  } else {
    const resampled = resampleBarsCausal(executionBars, biasTf);
    biasBars = resampled;
    biasCloseOffsetSec = biasBucketSec;
  }

  // 2. Analyze Bias Timeframe (External Structure) FIRST — strictly top-down!
  const biasStructure = analyzeSingleTimeframeStructure(biasBars, biasTf, {
    tier: 'external',
    pivotLen: hierarchy.isMultiTimeframe ? Math.max(3, extPivot - 1) : extPivot,
    requireCloseConfirmation,
    isHighestBiasTf: true,
    sourceCitation,
    ruleId: `${ruleId}_HTF`,
  });

  const getHtfBiasAtTime = (tsSec: number): MarketBias => {
    if (!hierarchy.isMultiTimeframe) return lookupBiasAtTime(biasStructure.biasTimeline, tsSec, 0).bias;
    return lookupBiasAtTime(biasStructure.biasTimeline, tsSec, biasCloseOffsetSec).bias;
  };

  // 3. Optional intermediate Setup Timeframe (e.g., 1H between 4H Bias and 15m Execution)
  let setupStructure: SingleTfStructureOutput = biasStructure;
  let setupCloseOffsetSec = biasCloseOffsetSec;
  if (hierarchy.setupTimeframe !== biasTf && hierarchy.setupTimeframe !== executionTimeframe) {
    const setupResampled = resampleBarsCausal(executionBars, hierarchy.setupTimeframe);
    setupCloseOffsetSec = TIMEFRAME_SECONDS[hierarchy.setupTimeframe] ?? 3600;
    setupStructure = analyzeSingleTimeframeStructure(setupResampled, hierarchy.setupTimeframe, {
      tier: 'external',
      pivotLen: Math.max(3, extPivot - 1),
      requireCloseConfirmation,
      htfBiasAtTime: getHtfBiasAtTime,
      isHighestBiasTf: false,
      sourceCitation,
      ruleId: `${ruleId}_SETUP`,
    });
  }

  // 4. Analyze Execution Timeframe — BOTH External and Internal structure separately!
  const execExternal = hierarchy.isMultiTimeframe
    ? analyzeSingleTimeframeStructure(executionBars, executionTimeframe, {
        tier: 'external',
        pivotLen: extPivot,
        requireCloseConfirmation,
        htfBiasAtTime: getHtfBiasAtTime,
        isHighestBiasTf: false,
        sourceCitation,
        ruleId: `${ruleId}_EXEC_EXT`,
      })
    : biasStructure;

  const execInternal = analyzeSingleTimeframeStructure(executionBars, executionTimeframe, {
    tier: 'internal',
    pivotLen: intPivot,
    requireCloseConfirmation,
    htfBiasAtTime: getHtfBiasAtTime,
    isHighestBiasTf: false,
    sourceCitation,
    ruleId: `${ruleId}_EXEC_INT`,
    minBarsBetweenEvents: 4,
  });

  // 5. Qualify Supply / Demand, Order Block, and FVG zones with full lifecycle tracking
  const execZones = qualifySupplyDemandZones(executionBars, executionTimeframe, 'internal', {
    impulseAtrMult,
    maxAgeBars,
    htfBiasAtTime: getHtfBiasAtTime,
    events: [...execExternal.events, ...execInternal.events],
    includeSupplyDemand,
    includeOrderBlocks,
    includeFvg,
    sourceCitation,
  });

  const htfZones = hierarchy.isMultiTimeframe
    ? qualifySupplyDemandZones(biasBars, biasTf, 'external', {
        impulseAtrMult: Math.max(1.1, impulseAtrMult - 0.1),
        maxAgeBars: 60,
        htfBiasAtTime: () => 'neutral',
        events: biasStructure.events,
        includeSupplyDemand: true,
        includeOrderBlocks: includeOrderBlocks,
        includeFvg: false,
        sourceCitation,
      }).slice(0, 6)
    : [];

  const allZones = [...htfZones, ...execZones];
  const activeZones = allZones.filter((z) => z.isActive);
  const historicalZones = allZones.filter((z) => !z.isActive);

  // 6. Detect Liquidity Pools (EQH / EQL)
  const liquidityPools = includeLiquidity
    ? [
        ...detectLiquidityPools(executionBars, execExternal.swingHighs, execExternal.swingLows, executionTimeframe, 'external'),
        ...(hierarchy.isMultiTimeframe
          ? detectLiquidityPools(biasBars, biasStructure.swingHighs, biasStructure.swingLows, biasTf, 'external').slice(0, 2)
          : []),
      ]
    : [];

  // 7. Compute alignment status
  const htfBias = biasStructure.bias;
  const execBias = execExternal.bias !== 'neutral' ? execExternal.bias : execInternal.bias;
  const alignmentStatus: HierarchicalMarketAnalysis['alignmentStatus'] =
    htfBias === 'bullish' && execBias === 'bullish'
      ? 'aligned_bull'
      : htfBias === 'bearish' && execBias === 'bearish'
        ? 'aligned_bear'
        : htfBias === 'bullish' && execBias === 'bearish'
          ? 'internal_pullback'
          : htfBias === 'bearish' && execBias === 'bullish'
            ? 'internal_pullback'
            : htfBias === 'neutral'
              ? 'neutral'
              : 'counter_trend';

  const getCausalBiasAtTime = (tsSec: number): StructureSnapshotAtTime => {
    const htfSnap = lookupBiasAtTime(biasStructure.biasTimeline, tsSec, hierarchy.isMultiTimeframe ? biasCloseOffsetSec : 0);
    const setupSnap = lookupBiasAtTime(setupStructure.biasTimeline, tsSec, setupStructure === biasStructure ? (hierarchy.isMultiTimeframe ? biasCloseOffsetSec : 0) : setupCloseOffsetSec);
    const ltfSnap = lookupBiasAtTime(execInternal.biasTimeline, tsSec, 0);
    const aStatus: StructureSnapshotAtTime['alignmentStatus'] =
      htfSnap.bias === 'bullish' && ltfSnap.bias === 'bullish'
        ? 'aligned_bull'
        : htfSnap.bias === 'bearish' && ltfSnap.bias === 'bearish'
          ? 'aligned_bear'
          : (htfSnap.bias === 'bullish' && ltfSnap.bias === 'bearish') ||
              (htfSnap.bias === 'bearish' && ltfSnap.bias === 'bullish')
            ? 'internal_pullback'
            : 'neutral';
    return {
      timestamp: tsSec,
      htfBias: htfSnap.bias,
      setupBias: setupSnap.bias,
      ltfBias: ltfSnap.bias,
      alignmentStatus: aStatus,
      activeExternalHigh: htfSnap.protectedHigh,
      activeExternalLow: htfSnap.protectedLow,
      protectedLevel: htfSnap.bias === 'bullish' ? htfSnap.protectedLow : htfSnap.protectedHigh,
    };
  };

  const allEvents = [
    ...(hierarchy.isMultiTimeframe ? biasStructure.events : []),
    ...execExternal.events,
    ...execInternal.events,
  ].sort((a, b) => a.confirmedTime - b.confirmedTime);

  const externalEvents = allEvents.filter((e) => e.tier === 'external');
  const internalEvents = allEvents.filter((e) => e.tier === 'internal');
  const htfChochCount = biasStructure.events.filter((e) => e.kind === 'CHOCH' && e.invalidatesHtfBias).length;
  const ltfChochCount = execExternal.events.filter((e) => e.kind === 'CHOCH' || e.kind === 'INTERNAL_SHIFT').length;
  const sweepsCount = allEvents.filter((e) => e.kind === 'SWEEP').length;

  // Potential setups: zone retests aligned with HTF bias
  const testedAlignedZones = allZones.filter((z) => z.touchCount > 0 && z.htfAligned);
  const htfAlignmentFailures = allZones.filter((z) => z.touchCount > 0 && !z.htfAligned).length;

  const executionRestrictions: string[] = [];
  if (strategy?.executionRestricted) {
    executionRestrictions.push('Strategy is flagged executionRestricted pending complete source evidence or rule resolution.');
  }

  const diagnostics: ZeroTradeDiagnostics = {
    barsEvaluated: executionBars.length,
    qualifiedZonesDetected: allZones.length,
    activeZonesCount: activeZones.length,
    historicalZonesCount: historicalZones.length,
    externalEventsCount: externalEvents.length,
    internalEventsCount: internalEvents.length,
    htfChochCount,
    ltfChochCount,
    sweepsCount,
    potentialSetupsIdentified: testedAlignedZones.length,
    htfAlignmentFailures,
    confirmationFailures: Math.max(0, testedAlignedZones.length),
    rejectedEntryConditions: [],
    executionRestrictions,
    isLegitimateZeroTrade: executionRestrictions.length === 0,
    summary: `Evaluated ${executionBars.length} bars (${hierarchy.summary}). Qualified ${allZones.length} zones (${activeZones.length} active, ${historicalZones.length} historical), ${externalEvents.length} external & ${internalEvents.length} internal structure events (${sweepsCount} sweeps).`,
  };

  return {
    hierarchy,
    biasTimeframeState: {
      timeframe: biasTf,
      bias: biasStructure.bias,
      protectedHigh: biasStructure.protectedHigh,
      protectedLow: biasStructure.protectedLow,
      lastExternalEvent: biasStructure.events[biasStructure.events.length - 1] ?? null,
      events: biasStructure.events,
    },
    setupTimeframeState: {
      timeframe: hierarchy.setupTimeframe,
      bias: setupStructure.bias,
      events: setupStructure.events,
    },
    executionTimeframeState: {
      timeframe: executionTimeframe,
      bias: execExternal.bias,
      protectedHigh: execExternal.protectedHigh,
      protectedLow: execExternal.protectedLow,
      lastExternalEvent: execExternal.events[execExternal.events.length - 1] ?? null,
      lastInternalEvent: execInternal.events[execInternal.events.length - 1] ?? null,
      events: [...execExternal.events, ...execInternal.events].sort((a, b) => a.confirmedTime - b.confirmedTime),
    },
    allEvents,
    zones: allZones,
    activeZones,
    historicalZones,
    liquidityPools,
    alignmentStatus,
    diagnostics,
    getCausalBiasAtTime,
    strategyVersion,
  };
}
