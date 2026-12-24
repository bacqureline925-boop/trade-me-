import assert from 'node:assert/strict';
import type { OHLCVBar, TradingStrategy } from '../src/types/trading';
import {
  analyzeHierarchicalMarketStructure,
  resampleBarsCausal,
  resolveTraderTimeframeHierarchy,
  TIMEFRAME_SECONDS,
} from '../src/lib/marketStructureEngine';
import { runStrategyBacktest } from '../server/backtestEngine';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.message : err);
  }
}

function makeBar(time: number, open: number, high: number, low: number, close: number, volume = 1000): OHLCVBar {
  return { time, open, high, low, close, volume };
}

function buildStrategy(overrides: Partial<TradingStrategy> = {}): TradingStrategy {
  return {
    id: 'strat-mtf-test',
    docId: 'strat-mtf-test',
    name: 'Test MTF Structure Strategy',
    description: 'Uses 4H bias, 1H setup zone, and 15m execution confirmation.',
    methodology: 'Multi-timeframe Smart Money Concepts with 4H bias and 15m CHoCH confirmation.',
    timeframe: '15m',
    engineType: 'ema_crossover',
    params: {
      fastPeriod: 9,
      slowPeriod: 21,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2,
      riskPerTradePct: 1,
    },
    entryRules: ['Align with 4H bias', 'Wait for 15m confirmation'],
    exitRules: ['Target 2R or opposing structure'],
    compilerSpec: {
      version: '2.0',
      summary: 'MTF EMA test spec',
      implementation_spec: {
        market_conditions: '4H bullish/bearish bias',
        entry_triggers: ['EMA cross'],
        exit_conditions: ['TP/SL'],
        risk_management: '1% per trade',
      },
      executable_logic: {
        direction: 'both',
        session_filter: [],
        htf_timeframe: '4h',
        indicators: [
          { type: 'ema', period: 9, label: 'EMA 9', source_citation: 'Test fixture' },
          { type: 'ema', period: 21, label: 'EMA 21', source_citation: 'Test fixture' },
        ],
        long_conditions: [
          {
            type: 'ema_cross_up',
            fast: 9,
            slow: 21,
            tf: 'current',
            label: 'Fast EMA crosses above Slow EMA',
            source_citation: 'Test fixture',
          },
        ],
        short_conditions: [
          {
            type: 'ema_cross_down',
            fast: 9,
            slow: 21,
            tf: 'current',
            label: 'Fast EMA crosses below Slow EMA',
            source_citation: 'Test fixture',
          },
        ],
        stop_loss_rule: {
          mode: 'atr_multiple',
          value: 1.5,
          description: '1.5x ATR stop',
          source_citation: 'Test fixture',
        },
        take_profit_rule: {
          mode: 'fixed_rr',
          value: 2.0,
          description: '2R target',
          source_citation: 'Test fixture',
        },
        fidelity_status: 'EXACT_COMPILED',
        missing_details: [],
      },
    } as any,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  } as TradingStrategy;
}

/**
 * Generates deterministic 4H bars with explicit swing pivots (HH/HL for bullish, LH/LL for bearish).
 * Each waypoint is smoothly interpolated over `stepsPerLeg` bars so pivots stand out clearly.
 */
function generateBarsFromWaypoints(
  startTs: number,
  stepSec: number,
  waypoints: number[],
  stepsPerLeg = 8,
  wickPad = 0.25,
): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  let t = startTs;
  for (let w = 0; w < waypoints.length - 1; w++) {
    const a = waypoints[w];
    const b = waypoints[w + 1];
    const prevA = w > 0 ? waypoints[w - 1] : a;
    const isSwingHighAtStart = w > 0 && a >= prevA && a > b;
    const isSwingLowAtStart = w > 0 && a <= prevA && a < b;
    for (let i = 0; i < stepsPerLeg; i++) {
      const f0 = i / stepsPerLeg;
      const f1 = (i + 1) / stepsPerLeg;
      const open = a + (b - a) * f0;
      const close = a + (b - a) * f1;
      const apexHigh = i === 0 && isSwingHighAtStart ? wickPad * 1.6 : 0;
      const apexLow = i === 0 && isSwingLowAtStart ? wickPad * 1.6 : 0;
      const high = Math.max(open, close) + wickPad + apexHigh;
      const low = Math.min(open, close) - wickPad - apexLow;
      bars.push(makeBar(t, open, high, low, close, 1000 + w * 50));
      t += stepSec;
    }
  }
  return bars;
}

/**
 * Generates 15m bars covering the exact same timeline as 4H bars,
 * optionally injecting an internal bearish pullback/CHoCH inside the final 4H leg
 * without violating the 4H protected low.
 */
function expandWaypointsToLtf(
  startTs: number,
  htfBars: OHLCVBar[],
  options?: { injectBearPullbackAtEnd?: boolean; injectBullPullbackAtEnd?: boolean; baseHigh?: number; baseLow?: number },
): OHLCVBar[] {
  const ltfStep = TIMEFRAME_SECONDS['15m'];
  const subCount = 16; // 16 x 15m = 4h
  const bars: OHLCVBar[] = [];

  for (let i = 0; i < htfBars.length; i++) {
    const hb = htfBars[i];
    const isFinalWindow = i >= htfBars.length - 8;
    if (isFinalWindow && options?.injectBearPullbackAtEnd) {
      // Skip here and append scripted internal bearish CHoCH right after loop
      continue;
    }
    if (isFinalWindow && options?.injectBullPullbackAtEnd) {
      continue;
    }
    for (let s = 0; s < subCount; s++) {
      const f0 = s / subCount;
      const f1 = (s + 1) / subCount;
      const o = hb.open + (hb.close - hb.open) * f0;
      const c = hb.open + (hb.close - hb.open) * f1;
      const h = Math.max(o, c) + 0.08;
      const l = Math.min(o, c) - 0.08;
      bars.push(makeBar(hb.time + s * ltfStep, o, h, l, c, 300));
    }
  }

  const lastT = bars.length > 0 ? bars[bars.length - 1].time + ltfStep : startTs;
  if (options?.injectBearPullbackAtEnd) {
    // Establish crisp 15m bullish HH/HL leg first (124 -> 129 -> 127 -> 132.5 -> 129.0 -> 134 -> 130.5 -> 131.5 -> 126.5)
    // Stays well above 4H protected low (~117), so the 15m bearish break below 130.5 is strictly an internal/LTF shift.
    const ltfWaypoints = [124.0, 129.0, 127.0, 132.5, 129.5, 134.0, 130.5, 132.2, 126.5];
    const injected = generateBarsFromWaypoints(lastT, ltfStep, ltfWaypoints, 8, 0.08);
    bars.push(...injected);
  }
  if (options?.injectBullPullbackAtEnd) {
    // Mirror: crisp 15m bearish LH/LL leg first, then internal bullish break staying well below 4H protected high (~83)
    const ltfWaypoints = [76.0, 71.0, 73.0, 67.5, 70.5, 66.0, 69.5, 67.8, 73.5];
    const injected = generateBarsFromWaypoints(lastT, ltfStep, ltfWaypoints, 8, 0.08);
    bars.push(...injected);
  }
  return bars;
}

async function main() {
  console.log('Running MTF Market Structure, Zone Lifecycle, Causality & Execution Test Suite...\n');

  const baseTs = 1760000000;

  await runTest('1. resolveTraderTimeframeHierarchy derives trader-specific hierarchy and single-TF fallback', () => {
    const mtfStrat = buildStrategy();
    const h1 = resolveTraderTimeframeHierarchy(mtfStrat, '15m');
    assert.equal(h1.isMultiTimeframe, true);
    assert.equal(h1.biasTimeframe, '4h');
    assert.equal(h1.executionTimeframe, '15m');
    assert.equal(h1.sourceOrigin, 'trader_spec');

    // Condition-level tf override when htf_timeframe omitted
    const condStrat = buildStrategy({
      description: 'Swing pullback',
      methodology: 'Simple rule',
      entryRules: ['Breakout'],
      compilerSpec: {
        version: '2.0',
        summary: 'Condition tf test',
        implementation_spec: { market_conditions: '', entry_triggers: [], exit_conditions: [], risk_management: '' },
        executable_logic: {
          direction: 'both',
          session_filter: [],
          indicators: [],
          long_conditions: [
            {
              type: 'price_above_ema',
              period: 20,
              tf: '1d',
              label: 'Price above daily EMA 20',
              source_citation: 'Test fixture',
            },
          ],
          short_conditions: [],
          stop_loss_rule: {
            mode: 'atr_multiple',
            value: 1.5,
            description: '1.5x ATR stop',
            source_citation: 'Test fixture',
          },
          take_profit_rule: {
            mode: 'fixed_rr',
            value: 2.0,
            description: '2R target',
            source_citation: 'Test fixture',
          },
          fidelity_status: 'EXACT_COMPILED',
          missing_details: [],
        },
      } as any,
    });
    const h2 = resolveTraderTimeframeHierarchy(condStrat, '1h');
    assert.equal(h2.isMultiTimeframe, true);
    assert.equal(h2.biasTimeframe, '1d');

    // Pure single-TF fallback
    const singleStrat = buildStrategy({
      description: 'Pure intraday EMA cross',
      methodology: 'Single timeframe momentum',
      entryRules: ['EMA cross'],
      compilerSpec: {
        version: '2.0',
        summary: 'Single TF',
        implementation_spec: { market_conditions: '', entry_triggers: [], exit_conditions: [], risk_management: '' },
        executable_logic: {
          indicators: [],
          long_conditions: [],
          short_conditions: [],
        },
      } as any,
    });
    const h3 = resolveTraderTimeframeHierarchy(singleStrat, '1h');
    assert.equal(h3.biasTimeframe, '1h');
    assert.equal(h3.isMultiTimeframe, false);
  });

  await runTest('2. Bullish 4H HTF + Bearish 15m LTF CHoCH stays bullish on HTF (isInternalShift=true, invalidatesHtfBias=false)', () => {
    const bullHtfWaypoints = [100, 108, 103, 114, 108, 122, 117, 130, 126, 133];
    const htfBars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['4h'], bullHtfWaypoints, 8, 0.25);
    const ltfBars = expandWaypointsToLtf(baseTs, htfBars, { injectBearPullbackAtEnd: true });
    const strat = buildStrategy();

    const analysis = analyzeHierarchicalMarketStructure(ltfBars, {
      executionTimeframe: '15m',
      htfBars,
      strategy: strat,
      externalPivotLen: 4,
      internalPivotLen: 2,
    });

    assert.equal(analysis.biasTimeframeState.bias, 'bullish', `Expected bullish HTF bias, got ${analysis.biasTimeframeState.bias}`);
    const bearLtfShifts = analysis.executionTimeframeState.events.filter(
      (e) => e.direction === 'bear' && (e.kind === 'CHOCH' || e.kind === 'INTERNAL_SHIFT'),
    );
    assert.ok(bearLtfShifts.length > 0, 'Expected at least one bearish LTF shift/CHoCH event during pullback');
    for (const ev of bearLtfShifts) {
      assert.equal(ev.invalidatesHtfBias, false, `LTF bearish event ${ev.kind} must NOT invalidate unbroken 4H bullish bias`);
      assert.equal(ev.isInternalShift, true, `LTF bearish event ${ev.kind} inside bullish HTF must set isInternalShift=true`);
    }
  });

  await runTest('3. Bearish 4H HTF + Bullish 15m LTF CHoCH stays bearish on HTF (invalidatesHtfBias=false)', () => {
    const bearHtfWaypoints = [100, 92, 97, 86, 92, 78, 83, 70, 74, 67];
    const htfBars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['4h'], bearHtfWaypoints, 8, 0.25);
    const ltfBars = expandWaypointsToLtf(baseTs, htfBars, { injectBullPullbackAtEnd: true });
    const strat = buildStrategy();

    const analysis = analyzeHierarchicalMarketStructure(ltfBars, {
      executionTimeframe: '15m',
      htfBars,
      strategy: strat,
      externalPivotLen: 4,
      internalPivotLen: 2,
    });

    assert.equal(analysis.biasTimeframeState.bias, 'bearish', `Expected bearish HTF bias, got ${analysis.biasTimeframeState.bias}`);
    const bullLtfShifts = analysis.executionTimeframeState.events.filter(
      (e) => e.direction === 'bull' && (e.kind === 'CHOCH' || e.kind === 'INTERNAL_SHIFT'),
    );
    assert.ok(bullLtfShifts.length > 0, 'Expected at least one bullish LTF shift/CHoCH event during bounce');
    for (const ev of bullLtfShifts) {
      assert.equal(ev.invalidatesHtfBias, false, `LTF bullish event ${ev.kind} must NOT invalidate unbroken 4H bearish bias`);
      assert.equal(ev.isInternalShift, true, `LTF bullish event ${ev.kind} inside bearish HTF must set isInternalShift=true`);
    }
  });

  await runTest('4. True HTF invalidation: body-close below protected 4H low flips bias to bearish with invalidatesHtfBias=true', () => {
    // Establish clear bullish HTF structure (100 -> 110 -> 104 -> 118 -> 112 -> 125) then collapse below 112 to 98
    const waypoints = [100, 110, 104, 118, 112, 125, 119, 121, 98];
    const htfBars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['4h'], waypoints, 8, 0.2);
    const ltfBars = expandWaypointsToLtf(baseTs, htfBars);
    const strat = buildStrategy();

    const analysis = analyzeHierarchicalMarketStructure(ltfBars, {
      executionTimeframe: '15m',
      htfBars,
      strategy: strat,
      externalPivotLen: 4,
      internalPivotLen: 2,
    });

    assert.equal(analysis.biasTimeframeState.bias, 'bearish', `Expected HTF bias flip to bearish, got ${analysis.biasTimeframeState.bias}`);
    const invalidating = analysis.biasTimeframeState.events.filter(
      (e) => e.tier === 'external' && e.direction === 'bear' && e.invalidatesHtfBias,
    );
    assert.ok(invalidating.length > 0, 'Expected an external HTF event with invalidatesHtfBias=true');
  });

  await runTest('5. Wick-only penetration above swing high emits SWEEP (not BOS/CHOCH)', () => {
    // Build clear swing high at ~110, pull back to 102, then push a single wick to 112 while closing at 107
    const bars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['1h'], [100, 110, 102, 107], 6, 0.15);
    const lastT = bars[bars.length - 1].time + TIMEFRAME_SECONDS['1h'];
    bars.push(makeBar(lastT, 107, 112.5, 106.5, 107.2, 1500));
    bars.push(makeBar(lastT + TIMEFRAME_SECONDS['1h'], 107.2, 108.0, 104.0, 104.5, 1200));

    const analysis = analyzeHierarchicalMarketStructure(bars, {
      executionTimeframe: '1h',
      requireCloseConfirmation: true,
      externalPivotLen: 3,
      internalPivotLen: 2,
    });

    const sweeps = analysis.executionTimeframeState.events.filter((e) => e.kind === 'SWEEP');
    const falseCloseBreaks = analysis.executionTimeframeState.events.filter(
      (e) => e.direction === 'bull' && e.kind === 'BOS' && e.breakBarTime === lastT,
    );
    assert.ok(sweeps.length > 0, 'Expected wick-only break to emit a SWEEP event');
    assert.equal(falseCloseBreaks.length, 0, 'Wick-only break must NOT emit a body-close BOS');
  });

  await runTest('6. Zone lifecycle terminates mitigated/invalidated zones at endTime and deduplicates overlaps', () => {
    const waypoints = [100, 101, 114, 103, 99, 98, 112, 100, 115];
    const bars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['1h'], waypoints, 6, 0.2);

    // Inject crisp impulsive bullish demand candle + sharp follow-through, then break right through it
    const t0 = bars[bars.length - 1].time + TIMEFRAME_SECONDS['1h'];
    const step = TIMEFRAME_SECONDS['1h'];
    bars.push(
      makeBar(t0 + step * 0, 115, 115.2, 113.5, 113.7, 1200), // red base candle
      makeBar(t0 + step * 1, 113.7, 118.8, 113.6, 118.5, 3200), // strong bullish impulse
      makeBar(t0 + step * 2, 118.5, 121.0, 118.0, 120.5, 2800), // displacement follow-through
      makeBar(t0 + step * 3, 120.5, 120.8, 114.2, 114.6, 1800), // retest (touch)
      makeBar(t0 + step * 4, 114.6, 115.0, 110.0, 110.4, 2900), // full invalidation close below zone
      makeBar(t0 + step * 5, 110.4, 111.0, 109.5, 110.0, 1400),
    );

    const analysis = analyzeHierarchicalMarketStructure(bars, {
      executionTimeframe: '1h',
      impulseAtrMult: 1.0,
      externalPivotLen: 3,
      internalPivotLen: 2,
    });

    assert.ok(analysis.zones.length > 0, 'Expected qualified zones to be detected');
    const terminated = analysis.zones.filter((z) => z.isHistorical && !z.isActive);
    assert.ok(terminated.length > 0, 'Expected invalidated/mitigated zone to become historical');
    for (const z of terminated) {
      assert.equal(typeof z.endTime, 'number', `Historical zone ${z.id} must have numeric endTime`);
      assert.ok((z.endTime as number) >= z.formedTime, 'endTime must be >= formedTime');
    }

    // Verify no identical overlapping duplicate zones exist with same kind+tier
    for (let i = 0; i < analysis.activeZones.length; i++) {
      for (let j = i + 1; j < analysis.activeZones.length; j++) {
        const a = analysis.activeZones[i];
        const b = analysis.activeZones[j];
        if (a.kind === b.kind && a.tier === b.tier) {
          const overlap = Math.max(0, Math.min(a.topPrice, b.topPrice) - Math.max(a.bottomPrice, b.bottomPrice));
          const minSpan = Math.min(a.topPrice - a.bottomPrice, b.topPrice - b.bottomPrice);
          const ratio = minSpan > 0 ? overlap / minSpan : 0;
          assert.ok(ratio < 0.85, `Duplicate overlapping active zones found (${a.id} & ${b.id}, overlap=${ratio.toFixed(2)})`);
        }
      }
    }
  });

  await runTest('7. Zero repainting / causality: mutating final 25% of bars never alters prior events or causal bias', () => {
    const waypoints = [100, 109, 103, 115, 108, 121, 114, 128, 120, 132, 118, 110];
    const fullBars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['1h'], waypoints, 8, 0.2);
    const cutoffIdx = Math.floor(fullBars.length * 0.75);
    const cutoffTs = fullBars[cutoffIdx].time;

    const mutatedBars = fullBars.map((b, idx) =>
      idx >= cutoffIdx
        ? makeBar(b.time, b.open * 0.65, b.high * 0.65 + 2, b.low * 0.65 - 2, b.close * 0.65 - 1, b.volume * 3)
        : { ...b },
    );

    const a1 = analyzeHierarchicalMarketStructure(fullBars, {
      executionTimeframe: '1h',
      externalPivotLen: 3,
      internalPivotLen: 2,
    });
    const a2 = analyzeHierarchicalMarketStructure(mutatedBars, {
      executionTimeframe: '1h',
      externalPivotLen: 3,
      internalPivotLen: 2,
    });

    const priorEvents1 = a1.allEvents
      .filter((e) => e.breakBarTime < cutoffTs && e.confirmedTime < cutoffTs)
      .map((e) => `${e.tier}:${e.kind}:${e.direction}:${e.levelPrice}:${e.breakBarTime}`);
    const priorEvents2 = a2.allEvents
      .filter((e) => e.breakBarTime < cutoffTs && e.confirmedTime < cutoffTs)
      .map((e) => `${e.tier}:${e.kind}:${e.direction}:${e.levelPrice}:${e.breakBarTime}`);

    assert.deepEqual(priorEvents2, priorEvents1, 'Future bar mutation must never alter prior causal structure events');

    // Sample causal bias timestamps strictly before cutoff
    const sampleTs = fullBars[Math.floor(cutoffIdx * 0.8)].time;
    assert.deepEqual(
      a2.getCausalBiasAtTime(sampleTs),
      a1.getCausalBiasAtTime(sampleTs),
      'Future bar mutation must never alter getCausalBiasAtTime before cutoff',
    );
  });

  await runTest('8. resampleBarsCausal only emits completed HTF buckets and runStrategyBacktest attaches MTF diagnostics & trade metadata', async () => {
    const ltfBars = generateBarsFromWaypoints(baseTs, TIMEFRAME_SECONDS['15m'], [100, 104, 102, 108], 16, 0.1);
    const resampled = resampleBarsCausal(ltfBars, '4h');
    assert.ok(resampled.length > 0, 'Expected causal resampled HTF bars');
    for (let i = 1; i < resampled.length; i++) {
      assert.ok(resampled[i].time > resampled[i - 1].time, 'Resampled buckets must be strictly ascending');
    }

    const strat = buildStrategy();
    const res = await runStrategyBacktest({
      strategy: strat,
      symbol: 'OANDA:EURUSD',
      timeframe: '1h',
      initialCapital: 100000,
      timezone: 'UTC',
      activeSessions: ['asian', 'london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
    });

    assert.ok(res.timeframeHierarchy, 'Expected timeframeHierarchy on BacktestResult');
    assert.ok(res.diagnostics, 'Expected diagnostics on BacktestResult');
    assert.ok(res.diagnostics.barsEvaluated > 0, 'Expected barsEvaluated > 0');
    if (res.trades.length > 0) {
      const sample = res.trades[0];
      assert.equal(typeof sample.riskAmount, 'number');
      assert.equal(typeof sample.plannedRr, 'number');
      assert.ok(sample.htfBiasAtEntry, 'Expected htfBiasAtEntry on executed trade');
      assert.ok(sample.explanation && sample.explanation.length > 10, 'Expected human-readable trade explanation');
    }
  });

  console.log(`\nMTF Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
