import {
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
  executeCanonicalBacktest,
  simulateOrdersFromSignals,
} from '../src/lib/canonicalStrategyIR';
import {
  evaluateStrategyOnVisibleBars,
  runFutureMutationCausalityTest,
} from '../src/lib/strategyExecutor';
import {
  buildImmutableVersionPayload,
  computeExecutionRestricted,
  makeDeterministicTraderId,
} from '../src/lib/strategyPersistence';
import { auditPineScriptAgainstIR } from '../server/pineAuditor';
import { generateCanonicalPineV6 } from '../server/pineInterpreter';
import {
  parseExecutablePineV6,
  runDeterministicParityTest,
} from '../server/pineParityEvaluator';
import type {
  ExecutableStrategyLogic,
  ExecutionAssumptions,
  OHLCVBar,
  TradingStrategy,
} from '../src/types/trading';

function generateSyntheticBars(count = 420, seed = 42): OHLCVBar[] {
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  const bars: OHLCVBar[] = [];
  const startTime = Math.floor(Date.UTC(2025, 0, 6, 0, 0, 0) / 1000);
  let price = 1.1;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 14) * 0.0022 + Math.cos(i / 31) * 0.003;
    const shock = (rand() - 0.5) * 0.0045;
    const open = price;
    const close = Math.max(0.8, open + wave * 0.35 + shock);
    const bodyHi = Math.max(open, close);
    const bodyLo = Math.min(open, close);
    const upperWick = rand() * 0.0026 + (i % 17 === 0 ? 0.0035 : 0.0004);
    const lowerWick = rand() * 0.0026 + (i % 13 === 0 ? 0.0035 : 0.0004);
    const high = bodyHi + upperWick;
    const low = Math.max(0.75, bodyLo - lowerWick);
    const volume = Math.round(900 + rand() * 1400 + (i % 11 === 0 ? 3500 : 0));
    bars.push({
      time: startTime + i * 3600,
      open: Number(open.toFixed(5)),
      high: Number(high.toFixed(5)),
      low: Number(low.toFixed(5)),
      close: Number(close.toFixed(5)),
      volume,
    });
    price = close;
  }
  return bars;
}

function makeStrategy(
  id: string,
  name: string,
  exec: ExecutableStrategyLogic,
  overrides?: Partial<TradingStrategy>,
): TradingStrategy {
  return {
    id,
    ownerId: 'user-test-1',
    docId: 'doc-1',
    name,
    sourceLabel: 'Phase 2B Test Spec',
    methodology: 'Deterministic Parity Fixture',
    timeframe: '1h',
    preferredSymbols: ['FX:EURUSD'],
    preferredSessions: ['london', 'new_york'],
    engineType: 'price_action',
    params: {
      fastPeriod: 9,
      slowPeriod: 21,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2.0,
      riskPerTradePct: 1.0,
    },
    entryRules: exec.long_conditions.map((c) => c.label),
    exitRules: [exec.stop_loss_rule.description, exec.take_profit_rule.description],
    description: `Fixture strategy: ${name}`,
    isActive: true,
    strategyVersion: 2,
    traderId: makeDeterministicTraderId('user-test-1', 'Fixture Trader'),
    sourceId: 'src-fixture',
    compilerSpec: {
      learning_stage: '03_IMPLEMENTED',
      explicit_entry_rules: exec.long_conditions.map((c, idx) => ({
        id: `e-${idx + 1}`,
        description: c.label,
        source_citation: c.source_citation,
        status: 'EXPLICIT',
      })),
      explicit_exit_rules: [],
      risk_management_rules: [],
      unspecified_rules: [],
      visual_style: [],
      golden_examples: [],
      evidence_profile: {
        access_level: 'document_full',
        is_complete: true,
        has_transcript: true,
        transcript_chars: 2500,
        has_storyboard: false,
        frame_count: 0,
        keyframe_count: 0,
        has_chapters: false,
        has_user_notes: false,
        citation_coverage_pct: 100,
        timestamp_citations_found: 0,
        limitations: [],
        verification_note: 'Full test fixture specification.',
      },
      parameter_origins: {
        stop_loss_rule: 'source_derived',
        take_profit_rule: 'source_derived',
        risk_reward_ratio: 'source_derived',
        session_filter: 'user_configured',
        timeframe: 'source_derived',
      },
      executable_logic: exec,
    },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${label}${detail ? ` -> ${detail}` : ''}`);
  }
}

const bars = generateSyntheticBars(500, 1337);

// ---------------------------------------------------------------------------
// 1. 3-Way Deterministic Parity Suite (8 Diverse Strategies)
// ---------------------------------------------------------------------------
const parityFixtures: Array<{ name: string; strat: TradingStrategy; assumptions?: Partial<ExecutionAssumptions> }> = [
  {
    name: 'EMA(9/21) Cross + RSI(14) Filter (ATR SL / Fixed RR TP)',
    strat: makeStrategy('s-ema-rsi', 'EMA RSI Parity', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [
        { type: 'ema', period: 9, source_citation: 'sec 1' },
        { type: 'ema', period: 21, source_citation: 'sec 1' },
        { type: 'rsi', period: 14, source_citation: 'sec 1' },
      ],
      long_conditions: [
        { type: 'ema_cross_up', fast: 9, slow: 21, label: 'EMA 9 crosses above 21', source_citation: 'sec 1' },
        { type: 'rsi_above', period: 14, level: 45, label: 'RSI > 45', source_citation: 'sec 1' },
      ],
      short_conditions: [
        { type: 'ema_cross_down', fast: 9, slow: 21, label: 'EMA 9 crosses below 21', source_citation: 'sec 1' },
        { type: 'rsi_below', period: 14, level: 55, label: 'RSI < 55', source_citation: 'sec 1' },
      ],
      stop_loss_rule: { mode: 'atr_multiple', value: 1.5, description: '1.5x ATR SL', source_citation: 'sec 2' },
      take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'sec 2' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'Pure PA Ordered Sequence (sweep -> bos_bull, sweep_wick SL / opposing_swing TP)',
    strat: makeStrategy('s-pa-seq', 'PA Ordered Sequence', {
      direction: 'both',
      execution_mode: 'ordered_sequence',
      session_filter: [],
      indicators: [],
      long_conditions: [
        { type: 'liquidity_sweep_low', lookback: 12, label: 'Low liquidity sweep', source_citation: '01:20' },
        { type: 'bos_bull', lookback: 10, min_body_pct: 50, label: 'Bullish BOS', source_citation: '02:05' },
      ],
      short_conditions: [
        { type: 'liquidity_sweep_high', lookback: 12, label: 'High liquidity sweep', source_citation: '02:40' },
        { type: 'bos_bear', lookback: 10, min_body_pct: 50, label: 'Bearish BOS', source_citation: '03:10' },
      ],
      stop_loss_rule: { mode: 'sweep_wick', value: 0.25, lookback: 12, description: 'Beyond sweep wick', source_citation: '03:30' },
      take_profit_rule: { mode: 'opposing_swing', value: 1.8, description: 'Opposing swing or 1.8R', source_citation: '03:50' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'FVG & Order Block Retest',
    strat: makeStrategy('s-fvg-ob', 'FVG OB Retest', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [],
      long_conditions: [
        { type: 'fvg_retest_bull', entry_pct: 0.5, recent_window: 3, label: 'Bull FVG retest', source_citation: 'p.4' },
        { type: 'order_block_retest_bull', recent_window: 3, label: 'Bull OB retest', source_citation: 'p.5' },
      ],
      short_conditions: [
        { type: 'fvg_retest_bear', entry_pct: 0.5, recent_window: 3, label: 'Bear FVG retest', source_citation: 'p.4' },
        { type: 'order_block_retest_bear', recent_window: 3, label: 'Bear OB retest', source_citation: 'p.5' },
      ],
      stop_loss_rule: { mode: 'swing_low_high', value: 0.2, lookback: 10, description: 'Swing low/high', source_citation: 'p.6' },
      take_profit_rule: { mode: 'fixed_rr', value: 2.5, description: '2.5R TP', source_citation: 'p.6' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'MACD + Bollinger + VWAP',
    strat: makeStrategy('s-macd-bb-vwap', 'MACD BB VWAP', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [{ type: 'vwap', period: 1, source_citation: 's1' }],
      long_conditions: [
        { type: 'macd_cross_up', fast: 12, slow: 26, signal: 9, recent_window: 3, label: 'MACD cross up', source_citation: 's1' },
        { type: 'bb_break_up', period: 20, std: 2.0, recent_window: 5, label: 'BB break up', source_citation: 's1' },
        { type: 'price_above_vwap', label: 'Above VWAP', source_citation: 's1' },
      ],
      short_conditions: [
        { type: 'macd_cross_down', fast: 12, slow: 26, signal: 9, recent_window: 3, label: 'MACD cross down', source_citation: 's1' },
        { type: 'bb_break_down', period: 20, std: 2.0, recent_window: 5, label: 'BB break down', source_citation: 's1' },
        { type: 'price_below_vwap', label: 'Below VWAP', source_citation: 's1' },
      ],
      stop_loss_rule: { mode: 'prev_candle', value: 0.25, description: 'Prev candle SL', source_citation: 's2' },
      take_profit_rule: { mode: 'atr_multiple', value: 3.0, description: '3x ATR TP', source_citation: 's2' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'Stochastic + Supertrend + Volume Spike',
    strat: makeStrategy('s-st-stoch-vol', 'ST Stoch Vol', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [],
      long_conditions: [
        { type: 'stoch_cross_up', period: 14, signal: 3, level: 50, recent_window: 4, label: 'Stoch cross up', source_citation: 's1' },
        { type: 'supertrend_bull', period: 10, std: 3.0, label: 'Supertrend bull', source_citation: 's1' },
        { type: 'volume_spike', period: 20, std: 1.4, recent_window: 3, label: 'Volume spike', source_citation: 's1' },
      ],
      short_conditions: [
        { type: 'stoch_cross_down', period: 14, signal: 3, level: 50, recent_window: 4, label: 'Stoch cross down', source_citation: 's1' },
        { type: 'supertrend_bear', period: 10, std: 3.0, label: 'Supertrend bear', source_citation: 's1' },
      ],
      stop_loss_rule: { mode: 'fixed_pct', value: 0.8, description: '0.8% SL', source_citation: 's2' },
      take_profit_rule: { mode: 'fixed_pct', value: 1.6, description: '1.6% TP', source_citation: 's2' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'Candlestick PA (Pin Bar, Engulfing, Inside Bar, Displacement)',
    strat: makeStrategy('s-candles', 'Candle PA Suite', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [],
      long_conditions: [
        { type: 'pin_bar_bull', wick_ratio: 0.5, recent_window: 6, label: 'Bull pin bar', source_citation: 'c1' },
        { type: 'engulfing_bull', recent_window: 6, label: 'Bull engulfing', source_citation: 'c2' },
      ],
      short_conditions: [
        { type: 'inside_bar_break_down', recent_window: 6, label: 'Inside bar break down', source_citation: 'c3' },
        { type: 'displacement_candle_bear', min_body_pct: 60, recent_window: 6, label: 'Bear displacement', source_citation: 'c4' },
      ],
      stop_loss_rule: { mode: 'atr_multiple', value: 1.25, description: '1.25x ATR SL', source_citation: 'c5' },
      take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'c5' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
  {
    name: 'HTF 4h + London/NY Session Filter + next_bar_open',
    strat: makeStrategy('s-htf-sess', 'HTF Session Parity', {
      direction: 'both',
      execution_mode: 'all_conditions',
      session_filter: ['london', 'new_york'],
      htf_timeframe: '4h',
      indicators: [],
      long_conditions: [
        { type: 'sma_cross_up', fast: 8, slow: 20, label: 'SMA 8>20', source_citation: 'h1' },
      ],
      short_conditions: [
        { type: 'sma_cross_down', fast: 8, slow: 20, label: 'SMA 8<20', source_citation: 'h1' },
      ],
      stop_loss_rule: { mode: 'fixed_pct', value: 0.6, description: '0.6% SL', source_citation: 'h2' },
      take_profit_rule: { mode: 'fixed_pct', value: 1.2, description: '1.2% TP', source_citation: 'h2' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
    assumptions: { fillMode: 'next_bar_open', commissionPct: 0.05, slippageBps: 2 },
  },
  {
    name: 'Fib Retracement + Recent Window',
    strat: makeStrategy('s-fib', 'Fib Retracement', {
      direction: 'long_only',
      execution_mode: 'all_conditions',
      session_filter: [],
      indicators: [],
      long_conditions: [
        { type: 'fib_retracement_bull', lookback: 14, entry_pct: 0.618, recent_window: 2, label: 'Fib 0.618 retrace', source_citation: 'f1' },
      ],
      short_conditions: [],
      stop_loss_rule: { mode: 'swing_low_high', value: 0.15, lookback: 12, description: 'Swing low SL', source_citation: 'f2' },
      take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'f2' },
      fidelity_status: 'EXACT_COMPILED',
      missing_details: [],
    }),
  },
];

for (const fx of parityFixtures) {
  const gen = generateCanonicalPineV6(fx.strat, fx.assumptions);
  const audit = auditPineScriptAgainstIR(gen.pineCode, gen.ir);
  const parity = runDeterministicParityTest(fx.strat, gen.pineCode, bars, 'FX:EURUSD', '1h', {
    assumptions: fx.assumptions,
  });
  assert(
    !gen.blocked && audit.passed && parity.passed && parity.tradingViewVerified === false,
    `3-way parity: ${fx.name} (trades=${parity.canonicalMetrics.tradeCount}, replay=${parity.replaySignalsCompared})`,
    parity.discrepancies.map((d) => d.detail).join(' | ') || audit.findings.map((f) => f.message).join(' | '),
  );
}

// ---------------------------------------------------------------------------
// 2. Execution Assumptions Verification
// ---------------------------------------------------------------------------
const baseEmaStrat = parityFixtures[0].strat;
const irZeroCost = buildCanonicalStrategyIR(baseEmaStrat, {
  assumptions: { commissionPct: 0, slippageBps: 0, fillMode: 'signal_close' },
});
const irWithCost = buildCanonicalStrategyIR(baseEmaStrat, {
  assumptions: { commissionPct: 0.1, slippageBps: 5, fillMode: 'signal_close' },
});
const btZero = executeCanonicalBacktest(bars, irZeroCost, 'FX:EURUSD');
const btCost = executeCanonicalBacktest(bars, irWithCost, 'FX:EURUSD');
assert(
  btZero.totalTrades > 0 && (btCost.totalCommission ?? 0) > 0 && btCost.finalEquity < btZero.finalEquity,
  'Commission & slippage measurably reduce equity vs zero-cost run',
  `zero=${btZero.finalEquity}, cost=${btCost.finalEquity}, comm=${btCost.totalCommission}`,
);

const irNextOpen = buildCanonicalStrategyIR(baseEmaStrat, {
  assumptions: { commissionPct: 0, slippageBps: 0, fillMode: 'next_bar_open' },
});
const btNextOpen = executeCanonicalBacktest(bars, irNextOpen, 'FX:EURUSD');
if (btZero.trades.length > 0 && btNextOpen.trades.length > 0) {
  const sigBarIdx = bars.findIndex((b) => b.time === btZero.trades[0].entryTime);
  const nextBar = bars[sigBarIdx + 1];
  assert(
    btNextOpen.trades[0].entryTime === nextBar.time &&
      Math.abs(btNextOpen.trades[0].entryPrice - nextBar.open) < 1e-5,
    'fillMode="next_bar_open" enters strictly at next bar open',
    `expected=${nextBar.open}@${nextBar.time}, actual=${btNextOpen.trades[0].entryPrice}@${btNextOpen.trades[0].entryTime}`,
  );
} else {
  assert(false, 'fillMode="next_bar_open" had trades to compare');
}

// Dual-hit intrabar ambiguity test
const ambBars: OHLCVBar[] = [
  { time: 1700000000, open: 100, high: 101, low: 99, close: 100, volume: 100 },
  { time: 1700003600, open: 100, high: 106, low: 94, close: 101, volume: 100 }, // hits BOTH SL (95) and TP (105); open closer to neither (tie -> stop_first)
  { time: 1700007200, open: 101, high: 102, low: 100, close: 101, volume: 100 },
];
const ambSig = new Map<number, { side: 'LONG' | 'SHORT'; stopLoss: number; takeProfit: number; reason: string }>([
  [0, { side: 'LONG', stopLoss: 95, takeProfit: 105, reason: 'dual_hit_test' }],
]);
const simStopFirst = simulateOrdersFromSignals(ambBars, ambSig, {
  ...irZeroCost.assumptions,
  intrabarAmbiguity: 'stop_first',
});
const simTargetFirst = simulateOrdersFromSignals(ambBars, ambSig, {
  ...irZeroCost.assumptions,
  intrabarAmbiguity: 'target_first',
});
assert(
  simStopFirst.trades[0]?.exitReason === 'STOP_LOSS' &&
    simTargetFirst.trades[0]?.exitReason === 'TAKE_PROFIT',
  'intrabarAmbiguity policy switches dual-hit resolution (stop_first vs target_first)',
);

// open_proximity test (open=103 closer to TP=105 than SL=95)
const proxBars: OHLCVBar[] = [
  { time: 1700000000, open: 100, high: 101, low: 99, close: 100, volume: 100 },
  { time: 1700003600, open: 103, high: 106, low: 94, close: 101, volume: 100 },
  { time: 1700007200, open: 101, high: 102, low: 100, close: 101, volume: 100 },
];
const simProx = simulateOrdersFromSignals(proxBars, ambSig, {
  ...irZeroCost.assumptions,
  intrabarAmbiguity: 'open_proximity',
});
assert(
  simProx.trades[0]?.exitReason === 'TAKE_PROFIT',
  'intrabarAmbiguity="open_proximity" resolves to closer target when open is nearer TP',
);

// ---------------------------------------------------------------------------
// 3. Blocking Gates (No Silent Fallbacks)
// ---------------------------------------------------------------------------
const legacyNoExec: TradingStrategy = {
  ...baseEmaStrat,
  compilerSpec: undefined,
};
assert(
  buildCanonicalStrategyIR(legacyNoExec).blocked &&
    generateCanonicalPineV6(legacyNoExec).blocked &&
    !generateCanonicalPineV6(legacyNoExec).pineCode.includes('strategy.entry('),
  'Blocked: legacy strategy without executable_logic emits non-executable stub',
);

const partialStrat = makeStrategy('s-partial', 'Partial Strat', {
  ...baseEmaStrat.compilerSpec!.executable_logic!,
  fidelity_status: 'PARTIAL_RULES_NEED_CLARIFICATION',
  missing_details: ['Exact entry trigger unspecified.'],
});
assert(buildCanonicalStrategyIR(partialStrat).blocked, 'Blocked: PARTIAL_RULES_NEED_CLARIFICATION');

const thumbStrat = makeStrategy('s-thumb', 'Thumbnail Strat', baseEmaStrat.compilerSpec!.executable_logic!, {
  compilerSpec: {
    ...baseEmaStrat.compilerSpec!,
    evidence_profile: {
      ...baseEmaStrat.compilerSpec!.evidence_profile!,
      access_level: 'thumbnail_only',
      is_complete: false,
    },
  },
});
assert(buildCanonicalStrategyIR(thumbStrat).blocked, 'Blocked: thumbnail_only evidence gate');

const unresolvedOriginStrat = makeStrategy('s-unres', 'Unresolved SL', baseEmaStrat.compilerSpec!.executable_logic!, {
  compilerSpec: {
    ...baseEmaStrat.compilerSpec!,
    parameter_origins: {
      stop_loss_rule: 'unresolved',
      take_profit_rule: 'source_derived',
      risk_reward_ratio: 'source_derived',
      session_filter: 'user_configured',
      timeframe: 'source_derived',
    },
  },
});
assert(buildCanonicalStrategyIR(unresolvedOriginStrat).blocked, 'Blocked: unresolved stop_loss_rule origin');

const contraEmaStrat = makeStrategy('s-contra-ema', 'Contra EMA', {
  ...baseEmaStrat.compilerSpec!.executable_logic!,
  long_conditions: [{ type: 'ema_cross_up', fast: 25, slow: 10, label: 'Invalid fast>=slow', source_citation: 'x' }],
});
assert(buildCanonicalStrategyIR(contraEmaStrat).blocked, 'Blocked: contradictory EMA fast >= slow');

const contraRsiStrat = makeStrategy('s-contra-rsi', 'Contra RSI', baseEmaStrat.compilerSpec!.executable_logic!, {
  params: { ...baseEmaStrat.params, rsiOversold: 75, rsiOverbought: 65 },
});
assert(buildCanonicalStrategyIR(contraRsiStrat).blocked, 'Blocked: contradictory rsiOversold >= rsiOverbought');

const contraDirStrat = makeStrategy('s-contra-dir', 'Contra Direction', {
  ...baseEmaStrat.compilerSpec!.executable_logic!,
  direction: 'long_only',
  long_conditions: [],
});
assert(buildCanonicalStrategyIR(contraDirStrat).blocked, 'Blocked: long_only with empty long_conditions');

for (const unsupType of ['demand_zone_touch', 'session_range_break_up', 'trendline_bounce_bull'] as const) {
  const s = makeStrategy(`s-unsup-${unsupType}`, `Unsupported ${unsupType}`, {
    ...baseEmaStrat.compilerSpec!.executable_logic!,
    long_conditions: [{ type: unsupType, label: unsupType, source_citation: 'x' }],
  });
  assert(buildCanonicalStrategyIR(s).blocked, `Blocked: unsupported condition ${unsupType}`);
}

const unsupSl = makeStrategy('s-unsup-sl', 'Unsupported SL zone_edge', {
  ...baseEmaStrat.compilerSpec!.executable_logic!,
  stop_loss_rule: { mode: 'zone_edge', value: 0.2, description: 'zone edge', source_citation: 'x' },
});
assert(buildCanonicalStrategyIR(unsupSl).blocked, 'Blocked: unsupported SL mode zone_edge');

const unsupTp = makeStrategy('s-unsup-tp', 'Unsupported TP opposing_zone', {
  ...baseEmaStrat.compilerSpec!.executable_logic!,
  take_profit_rule: { mode: 'opposing_zone', value: 2.0, description: 'opposing zone', source_citation: 'x' },
});
assert(buildCanonicalStrategyIR(unsupTp).blocked, 'Blocked: unsupported TP mode opposing_zone');

// ---------------------------------------------------------------------------
// 4. Independent Auditor Tampering Detection (12 Adversarial Mutations)
// ---------------------------------------------------------------------------
const baseGen = generateCanonicalPineV6(baseEmaStrat);
const seqGen = generateCanonicalPineV6(parityFixtures[1].strat);
const htfGen = generateCanonicalPineV6(parityFixtures[6].strat, parityFixtures[6].assumptions);

const tamperingCases: Array<{ label: string; code: string; ir: ReturnType<typeof buildCanonicalStrategyIR> }> = [
  {
    label: 'omitted condition (longCond_1_raw deleted)',
    code: baseGen.pineCode.replace(/^longCond_1_raw\s*=.*$/m, ''),
    ir: baseGen.ir,
  },
  {
    label: 'unauthorized extra ta.ema(close, 50)',
    code: baseGen.pineCode.replace('atrVal = ta.atr(14)', 'atrVal = ta.atr(14)\nema_50 = ta.ema(close, 50)'),
    ir: baseGen.ir,
  },
  {
    label: 'altered EMA period (ema_9 -> ema_8)',
    code: baseGen.pineCode.replace(/ta\.ema\(close, 9\)/g, 'ta.ema(close, 8)'),
    ir: baseGen.ir,
  },
  {
    label: 'altered TP multiplier (2.0000 -> 3.0000)',
    code: baseGen.pineCode.replace(/riskDist \* 2\.0000/g, 'riskDist * 3.0000'),
    ir: baseGen.ir,
  },
  {
    label: 'broken ordered sequence (<= replaced with !=)',
    code: seqGen.pineCode.replace('longStepBar_1 <= longStepBar_2', 'longStepBar_1 != longStepBar_2'),
    ir: seqGen.ir,
  },
  {
    label: 'HTF timeframe mismatch (240 -> 60)',
    code: htfGen.pineCode.replace('input.timeframe("240"', 'input.timeframe("60"'),
    ir: htfGen.ir,
  },
  {
    label: 'barmerge.lookahead_on injected',
    code: htfGen.pineCode.replace(/barmerge\.lookahead_off/g, 'barmerge.lookahead_on'),
    ir: htfGen.ir,
  },
  {
    label: 'calc_on_every_tick=true injected',
    code: baseGen.pineCode.replace('calc_on_every_tick=false', 'calc_on_every_tick=true'),
    ir: baseGen.ir,
  },
  {
    label: 'varip injected',
    code: baseGen.pineCode.replace('var float lastAnchorLow = na', 'varip float lastAnchorLow = na'),
    ir: baseGen.ir,
  },
  {
    label: 'extra strategy.entry() calls (>2)',
    code:
      baseGen.pineCode +
      '\nif close > 0\n    strategy.entry("Rogue1", strategy.long)\n    strategy.entry("Rogue2", strategy.short)\n',
    ir: baseGen.ir,
  },
  {
    label: 'unsupported request.security_lower_tf() injected',
    code: baseGen.pineCode + '\nltfArr = request.security_lower_tf(syminfo.tickerid, "1", close)\n',
    ir: baseGen.ir,
  },
  {
    label: 'comment spoofing (real expr replaced with false, old expr left in comment)',
    code: baseGen.pineCode.replace(
      /^(longCond_1_raw\s*=\s*)(.+?)(\s*\/\/.*)$/m,
      '$1false // spoofed: $2',
    ),
    ir: baseGen.ir,
  },
];

for (const tc of tamperingCases) {
  const res = auditPineScriptAgainstIR(tc.code, tc.ir);
  assert(!res.passed && res.status === 'FAILED', `Auditor caught tampering: ${tc.label}`);
}

// ---------------------------------------------------------------------------
// 5. Real Future-Mutation Causality + Parser Sanity + SHA-256 Fingerprints
// ---------------------------------------------------------------------------
const causalityRes = runFutureMutationCausalityTest(bars, parityFixtures[1].strat, 15);
assert(
  causalityRes.passed && causalityRes.testedBars >= 10 && causalityRes.mismatches === 0,
  `Future-mutation causality test passed (${causalityRes.testedBars} bars tested)`,
  causalityRes.detail,
);

const parsedOk = parseExecutablePineV6(baseGen.pineCode);
assert(parsedOk.ok && parsedOk.longConditions.length === 2, 'Standalone Pine v6 parser extracts conditions accurately');

const fp1 = computeCodeFingerprint(baseGen.pineCode);
const fp2 = computeCodeFingerprint(baseGen.pineCode.replace(/\n/g, '\r\n') + '   ');
const fp3 = computeCodeFingerprint(baseGen.pineCode + '\n// 1-line edit');
assert(
  fp1 === fp2 && fp1 !== fp3 && /^[a-f0-9]{64}$/.test(fp1),
  'SHA-256 codeFingerprint normalizes CRLF/trailing whitespace and changes on edits',
);

// ---------------------------------------------------------------------------
// 6. Phase 1 & Phase 2A Regression Checks
// ---------------------------------------------------------------------------
assert(
  computeExecutionRestricted(thumbStrat) === true &&
    computeExecutionRestricted(baseEmaStrat) === false,
  'Phase 1 regression: computeExecutionRestricted blocks thumbnail_only and allows complete spec',
);
const vPayload = buildImmutableVersionPayload(
  'user-test-1',
  { ...baseEmaStrat, pineScript: baseGen.pineCode },
  2,
  'APPROVED',
  'Phase 2B regression check',
);
assert(
  vPayload.strategyId === baseEmaStrat.id && vPayload.version === 2 && vPayload.ownerId === 'user-test-1',
  'Phase 2A regression: buildImmutableVersionPayload preserves ownerId/strategyId/version',
);
const tA = makeDeterministicTraderId('user-1', 'Trader Alpha');
const tB = makeDeterministicTraderId('user-2', 'Trader Alpha');
assert(tA !== tB, 'Phase 2A regression: trader IDs remain strictly isolated across users');

// Replay direct call check
const replayHit = evaluateStrategyOnVisibleBars(bars.slice(0, 100), baseEmaStrat);
assert(typeof replayHit.blockedReason === 'undefined', 'Live replay evaluates valid canonical strategy cleanly');

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
