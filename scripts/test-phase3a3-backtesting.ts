import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_UNIFIED_BACKTEST_CAPITAL,
  computeBacktestExecutionFingerprint,
  computeIsomorphicDatasetIdentity,
  doesBacktestOverlayMatchPane,
  interpretNaturalLanguageBacktestRequest,
  resolveAccountCapital,
  resolveUnifiedBacktestConfig,
  validateBacktestEligibility,
} from '../src/lib/backtestConfig';
import { runStrategyBacktest } from '../server/backtestEngine';
import { executeSequentialWorkflowPipeline } from '../server/workflowManager';
import { runOrchestratedChatTurn } from '../server/multiAgentOrchestrator';
import { buildBacktestFirestorePayload, hydrateBacktestFromFirestoreDoc } from '../src/lib/firestoreStore';
import type { OHLCVBar, TraderProfile, TradingSettings, TradingStrategy } from '../src/types/trading';

function makeDeterministicBars(params: {
  count: number;
  startEpoch: number;
  stepSeconds: number;
  basePrice?: number;
}): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  let price = params.basePrice ?? 1.1;
  for (let i = 0; i < params.count; i++) {
    // Smooth oscillating regime so EMA/RSI/structure produce deterministic swings & signals
    const wave = Math.sin(i / 6) * 0.0045 + Math.cos(i / 15) * 0.0025;
    const prevClose = price;
    const close = Number((price + wave * 0.25).toFixed(5));
    const high = Number((Math.max(prevClose, close) + 0.0018).toFixed(5));
    const low = Number((Math.min(prevClose, close) - 0.0018).toFixed(5));
    bars.push({
      time: params.startEpoch + i * params.stepSeconds,
      open: Number(prevClose.toFixed(5)),
      high,
      low,
      close,
      volume: 1500 + (i % 7) * 200,
    });
    price = close;
  }
  return bars;
}

function makeValidEmaStrategy(overrides: Partial<TradingStrategy> = {}): TradingStrategy {
  return {
    id: 'strat-ema-valid',
    docId: 'doc-1',
    name: 'London EMA Trend Strategy',
    sourceLabel: 'Internal Quant Spec',
    methodology: 'EMA Crossover with RSI Momentum Filter',
    timeframe: '1h',
    preferredSymbols: ['FX_IDC:EURUSD'],
    preferredSessions: ['london', 'new_york'],
    engineType: 'ema_crossover',
    params: {
      fastPeriod: 5,
      slowPeriod: 12,
      rsiPeriod: 14,
      rsiOverbought: 75,
      rsiOversold: 25,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2.0,
      riskPerTradePct: 1.0,
    },
    entryRules: ['Fast EMA(5) crosses above Slow EMA(12)'],
    exitRules: ['1.5x ATR stop loss and 2.0R take profit'],
    description: 'Clean EMA crossover test strategy',
    isActive: true,
    strategyVersion: 1,
    executionRestricted: false,
    compilerSpec: {
      learning_stage: '04_VALIDATED',
      explicit_entry_rules: [
        { id: 'e-1', description: 'Fast EMA(5) crosses above Slow EMA(12)', source_citation: 'sec 1', status: 'EXPLICIT' },
      ],
      explicit_exit_rules: [
        { id: 'x-1', description: '1.5x ATR SL and 2.0R TP', source_citation: 'sec 2', status: 'EXPLICIT' },
      ],
      risk_management_rules: [],
      unspecified_rules: [],
      visual_style: [],
      golden_examples: [],
      evidence_profile: {
        access_level: 'document_full',
        is_complete: true,
        has_transcript: true,
        transcript_chars: 1200,
        has_storyboard: false,
        frame_count: 0,
        keyframe_count: 0,
        has_chapters: false,
        has_user_notes: false,
        citation_coverage_pct: 100,
        timestamp_citations_found: 0,
        limitations: [],
        verification_note: 'Complete spec.',
      },
      parameter_origins: {
        stop_loss_rule: 'source_derived',
        take_profit_rule: 'source_derived',
        risk_reward_ratio: 'source_derived',
        session_filter: 'user_configured',
        timeframe: 'source_derived',
      },
      executable_logic: {
        direction: 'both',
        execution_mode: 'all_conditions',
        session_filter: [],
        indicators: [
          { type: 'ema', period: 5, source_citation: 'sec 1' },
          { type: 'ema', period: 12, source_citation: 'sec 1' },
        ],
        long_conditions: [
          {
            type: 'ema_cross_up',
            fast: 5,
            slow: 12,
            label: 'Fast EMA crosses above Slow EMA',
            source_citation: 'sec 1',
          },
        ],
        short_conditions: [
          {
            type: 'ema_cross_down',
            fast: 5,
            slow: 12,
            label: 'Fast EMA crosses below Slow EMA',
            source_citation: 'sec 1',
          },
        ],
        stop_loss_rule: { mode: 'atr_multiple', value: 1.5, description: '1.5x ATR(14) SL', source_citation: 'sec 2' },
        take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2.0R fixed target', source_citation: 'sec 2' },
        fidelity_status: 'EXACT_COMPILED',
        missing_details: [],
      },
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRestrictedStrategy(): TradingStrategy {
  return makeValidEmaStrategy({
    id: 'strat-restricted-missing',
    name: 'Incomplete YouTube SMC Strategy',
    executionRestricted: true,
    compilerSpec: {
      learning_stage: '02_SPEC_PENDING',
      explicit_entry_rules: [],
      explicit_exit_rules: [],
      risk_management_rules: [],
      unspecified_rules: ['Missing stop-loss ATR lookback period and sweep confirmation criteria'],
      visual_style: [],
      golden_examples: [],
      executable_logic: {
        direction: 'both',
        execution_mode: 'all_conditions',
        session_filter: [],
        indicators: [],
        long_conditions: [],
        short_conditions: [],
        stop_loss_rule: { mode: 'atr_multiple', value: 1.5, description: 'Unspecified', source_citation: 'UNSPECIFIED' },
        take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: 'Unspecified', source_citation: 'UNSPECIFIED' },
        fidelity_status: 'PARTIAL_RULES_NEED_CLARIFICATION',
        missing_details: ['Missing stop-loss ATR lookback period and sweep confirmation criteria'],
      },
    },
  });
}

const DEFAULT_SETTINGS: TradingSettings = {
  maxTradesPerDay: 5,
  tradingFrequency: 'intraday',
  allowedMarkets: ['forex', 'crypto', 'stocks', 'futures'],
  allowedSymbols: [],
  region: 'America/New_York',
  timezone: 'America/New_York',
  activeSessions: ['london', 'new_york'],
  enforceSessionSchedule: false,
  riskPerTradePct: 1.0,
};

async function runTests() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}:`, err instanceof Error ? err.stack || err.message : err);
    }
  }

  console.log('\n=== Phase 3A.3 — Autonomous Backtesting & Execution Reliability Tests (A–K) ===');

  const strategy = makeValidEmaStrategy();
  const restrictedStrategy = makeRestrictedStrategy();
  const baseEpoch = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
  const sampleBars1h = makeDeterministicBars({ count: 240, startEpoch: baseEpoch, stepSeconds: 3600 });

  // A. Natural-language chat backtest interpretation + clarification
  await test('(A1) NL chat parser extracts EUR/USD, past 6 months, avoids 6m confusion, and preserves strategy TF', () => {
    const now = new Date('2026-07-15T12:00:00Z');
    const plan = interpretNaturalLanguageBacktestRequest(
      'Backtest this strategy on EUR/USD for the past six months.',
      {
        activeStrategy: strategy,
        strategies: [strategy],
        fallbackSymbol: 'NASDAQ:NVDA',
        fallbackTimeframe: '15m',
        nowDate: now,
      },
    );
    assert.equal(plan.shouldRun, true);
    assert.equal(plan.needsClarification, false);
    assert.equal(plan.symbol, 'FX_IDC:EURUSD');
    assert.equal(plan.symbolExplicit, true);
    assert.equal(plan.timeframe, '1h'); // inherits strategy timeframe, not confused by "six months"
    assert.equal(plan.startDate, '2026-01-15');
    assert.equal(plan.endDate, '2026-07-15');
    assert.equal(plan.wantsReplay, false);
  });

  await test('(A2) NL chat parser handles Gold/BTC aliases, capital/risk/session overrides, and asks clarification when strategy missing', () => {
    const customPlan = interpretNaturalLanguageBacktestRequest(
      'Run a backtest on Gold 4h over the last 3 months with $25000 account and 0.5% risk ignoring sessions',
      {
        activeStrategy: strategy,
        strategies: [strategy],
        fallbackSymbol: 'FX_IDC:EURUSD',
        fallbackTimeframe: '1h',
        nowDate: new Date('2026-07-15T12:00:00Z'),
      },
    );
    assert.equal(customPlan.shouldRun, true);
    assert.equal(customPlan.symbol, 'METALS:XAUUSD');
    assert.equal(customPlan.timeframe, '4h');
    assert.equal(customPlan.startDate, '2026-04-15');
    assert.equal(customPlan.capitalOverride, 25000);
    assert.equal(customPlan.riskOverridePct, 0.5);
    assert.equal(customPlan.enforceSessionOverride, false);

    const ambigPlan = interpretNaturalLanguageBacktestRequest(
      'Backtest this strategy on BTC/USD for the past year',
      {
        activeStrategy: null,
        strategies: [strategy, makeValidEmaStrategy({ id: 'strat-2', name: 'Asian Breakout' })],
        fallbackSymbol: 'FX_IDC:EURUSD',
        fallbackTimeframe: '1h',
      },
    );
    assert.equal(ambigPlan.shouldRun, true);
    assert.equal(ambigPlan.symbol, 'CRYPTO:BTCUSD');
    assert.equal(ambigPlan.needsClarification, true);
    assert.ok(ambigPlan.clarificationPrompt && ambigPlan.clarificationPrompt.includes('2 saved strategies'));
  });

  // B. Preserved source-derived strategy execution produces deterministic metrics and trades
  await test('(B) Valid source-derived strategy runs deterministically with unified configUsed & trades', async () => {
    const bt = await runStrategyBacktest({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      initialCapital: 25000,
      riskPerTradePct: 1,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      configSourceOfTruth: 'user_profile',
      barsOverride: sampleBars1h,
    });
    assert.equal(bt.status, 'COMPLETED');
    assert.equal(bt.failureCategory, 'NONE');
    assert.equal(bt.initialCapital, 25000);
    assert.equal(bt.configUsed?.initialCapital, 25000);
    assert.equal(bt.configUsed?.riskPerTradePct, 1);
    assert.equal(bt.barsEvaluated, sampleBars1h.length);
    assert.ok(bt.executionFingerprint && bt.executionFingerprint.startsWith('btfp_'));
    assert.ok(bt.datasetHash && bt.datasetHash.startsWith('ds_'));
    assert.ok(bt.totalTrades > 0, `Expected deterministic EMA swings to trigger trades, got ${bt.totalTrades}`);
    assert.ok(bt.trades.every((t) => t.entryPrice > 0 && t.stopLoss > 0 && t.takeProfit > 0 && t.quantity! > 0));
  });

  // C. Execution-restricted strategy is blocked in engine AND chat orchestrator without fabricated stats
  await test('(C) Execution-restricted strategy is blocked cleanly with zero fabricated trades or metrics', async () => {
    const blockedBt = await runStrategyBacktest({
      strategy: restrictedStrategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      initialCapital: 200,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      barsOverride: sampleBars1h,
    });
    assert.equal(blockedBt.status, 'BLOCKED');
    assert.equal(blockedBt.failureCategory, 'BLOCKED_STRATEGY');
    assert.equal(blockedBt.totalTrades, 0);
    assert.equal(blockedBt.trades.length, 0);
    assert.equal(blockedBt.finalEquity, 200);
    assert.ok(blockedBt.verdictReason.includes('stop-loss ATR lookback'));

    const orchRes = await runOrchestratedChatTurn({
      message: 'Backtest this strategy on EUR/USD',
      history: [],
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      latestBacktest: null,
      marketAnalysis: {
        symbol: 'FX_IDC:EURUSD',
        timeframe: '1h',
        windowStart: '2026-01-01',
        windowEnd: '2026-03-01',
        barsCount: sampleBars1h.length,
        currentPrice: sampleBars1h[sampleBars1h.length - 1].close,
        periodChangePct: 1.2,
        periodHigh: 1.12,
        periodLow: 1.08,
        rangePositionPct: 60,
        trend: 'Uptrend',
        trendStrength: 'Strong',
        ema20: 1.102,
        ema50: 1.098,
        rsi14: 54,
        atr14: 0.004,
        atrPct: 0.4,
        macdHistogram: 0.0002,
        supportLevels: [1.085],
        resistanceLevels: [1.115],
        detectedPatterns: [],
        sessionVolatility: {
          asianAvgRangePct: 0.25,
          londonAvgRangePct: 0.45,
          newYorkAvgRangePct: 0.5,
        },
        opportunitySummary: 'Bullish intraday trend',
        dataSource: 'live_feed',
      },
      bars: sampleBars1h,
      activeStrategy: restrictedStrategy,
      settings: DEFAULT_SETTINGS,
      sessionStatus: {
        region: 'America/New_York',
        timezone: 'America/New_York',
        localTimeFormatted: '10:00 AM',
        tradeDateLocal: '2026-02-15',
        activeSessionIds: ['london', 'new_york'],
        currentPrimarySession: 'new_york',
        isWithinUserSchedule: true,
        windows: [],
        marketHours: {
          forex: { market: 'forex', isOpen: true, state: 'OPEN', label: 'Open', reason: '24/5', regularHoursLocal: '24h', nextChangeLabel: 'Fri 5pm' },
          crypto: { market: 'crypto', isOpen: true, state: 'OPEN', label: 'Open', reason: '24/7', regularHoursLocal: '24h', nextChangeLabel: 'Always' },
          stocks: { market: 'stocks', isOpen: true, state: 'OPEN', label: 'Open', reason: 'RTH', regularHoursLocal: '09:30-16:00', nextChangeLabel: '16:00' },
          metals: { market: 'metals', isOpen: true, state: 'OPEN', label: 'Open', reason: '23/5', regularHoursLocal: '23h', nextChangeLabel: '17:00' },
          futures: { market: 'futures', isOpen: true, state: 'OPEN', label: 'Open', reason: '23/5', regularHoursLocal: '23h', nextChangeLabel: '17:00' },
        },
      },
      tradesTodayCount: 0,
      openTradesCount: 0,
      behaviorReport: {
        retentionEnabled: true,
        totalAnalyzedTrades: 0,
        detectedStyle: 'intraday',
        trendAlignmentRatePct: 100,
        avgPlannedRr: 2,
        prematureExitRatePct: 0,
        overtradingDaysCount: 0,
        sessionWinRates: {
          asian: { trades: 0, winRate: 0, pnl: 0 },
          london: { trades: 0, winRate: 0, pnl: 0 },
          new_york: { trades: 0, winRate: 0, pnl: 0 },
          off_hours: { trades: 0, winRate: 0, pnl: 0 },
        },
        observations: [],
        recommendedAdjustments: [],
      },
      executedBacktest: blockedBt,
      traderProfile: { fictionalCapital: 200 },
    });
    assert.equal(orchRes.backtestResult?.status, 'BLOCKED');
    assert.equal(orchRes.backtestResult?.totalTrades, 0);
    assert.ok(orchRes.reply.toLowerCase().includes('blocked'));
    assert.ok(orchRes.agentTrace.some((s) => s.status === 'blocked'));
  });

  // D. Insufficient data & retry behavior
  await test('(D) Insufficient bars fail honestly with zero synthetic candles and retry lock clears properly in App.tsx', async () => {
    const shortBars = sampleBars1h.slice(0, 8);
    const insBt = await runStrategyBacktest({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      initialCapital: 10000,
      timezone: 'America/New_York',
      activeSessions: ['london'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      barsOverride: shortBars,
    });
    assert.equal(insBt.status, 'INSUFFICIENT_DATA');
    assert.equal(insBt.failureCategory, 'INSUFFICIENT_DATA');
    assert.equal(insBt.barsEvaluated, 8);
    assert.equal(insBt.totalTrades, 0);

    const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.ok(appSource.includes('new AbortController()'), 'App.tsx must use AbortController for auto-backtest');
    assert.ok(appSource.includes('backtestRetryNonce'), 'App.tsx must support manual retry on failure');
    assert.ok(
      appSource.includes("data.status !== 'FAILED'") && appSource.includes("inFlightBacktestFpRef.current = ''"),
      'App.tsx must not cache failed results permanently',
    );
  });

  // E. Unified Capital & Config Parity ($200 default profile vs $25,000 profile vs Stage 07 vs BacktesterView)
  await test('(E) Unified capital and execution config parity across BacktesterView, Stage 07, and BacktestEngine', async () => {
    const profile200: Partial<TraderProfile> = { fictionalCapital: 200, riskPerTradePct: 1.5, tradesPerDay: 4 };
    const cfg200 = resolveUnifiedBacktestConfig({
      strategy,
      traderProfile: profile200,
      settings: { ...DEFAULT_SETTINGS, riskPerTradePct: 1.5, enforceSessionSchedule: true },
    });
    assert.equal(cfg200.initialCapital, 200);
    assert.equal(cfg200.riskPerTradePct, 1.5);
    assert.equal(cfg200.enforceSessionSchedule, true);
    assert.equal(cfg200.snapshot.sourceOfTruth, 'user_profile');

    const cfgDefault = resolveAccountCapital(null);
    assert.equal(cfgDefault.initialCapital, DEFAULT_UNIFIED_BACKTEST_CAPITAL);

    const wfRes = await executeSequentialWorkflowPipeline({
      ownerId: 'guest',
      message: 'Verify parity for London EMA Trend Strategy',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy,
      bars: sampleBars1h,
      settings: { ...DEFAULT_SETTINGS, riskPerTradePct: 1.5, enforceSessionSchedule: true },
      traderProfile: profile200,
      forceFullPipeline: true,
    });
    assert.ok(wfRes.backtestResult, 'Stage 07 workflow must return backtestResult');
    assert.equal(wfRes.backtestResult.initialCapital, 200);
    assert.equal(wfRes.backtestResult.configUsed?.riskPerTradePct, 1.5);
    assert.equal(wfRes.backtestResult.sessionRespect, true);

    const btViewSource = fs.readFileSync(path.resolve('src/components/BacktesterView.tsx'), 'utf8');
    assert.ok(!btViewSource.includes('useState(100000)'), 'BacktesterView must no longer hardcode 100000 default');
    assert.ok(btViewSource.includes('min={100}'), 'BacktesterView input must support $200 profile capital (min=100)');
  });

  // F. Deduplication & Execution Fingerprint Invalidation
  await test('(F) Execution fingerprint deduplicates identical inputs and invalidates on any config/version/dataset change', () => {
    const baseCfg = resolveUnifiedBacktestConfig({
      strategy,
      traderProfile: { fictionalCapital: 5000 },
      settings: DEFAULT_SETTINGS,
    });
    const ds1 = computeIsomorphicDatasetIdentity(sampleBars1h);
    const fpBase = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: baseCfg.snapshot,
    });
    const fpSame = computeBacktestExecutionFingerprint({
      strategy: { ...strategy },
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: computeIsomorphicDatasetIdentity([...sampleBars1h]),
      config: { ...baseCfg.snapshot },
    });
    assert.equal(fpBase, fpSame);

    const fpVer = computeBacktestExecutionFingerprint({
      strategy: { ...strategy, strategyVersion: 2 },
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: baseCfg.snapshot,
    });
    const fpTf = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '15m',
      datasetIdentity: ds1,
      config: baseCfg.snapshot,
    });
    const fpCap = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: { ...baseCfg.snapshot, initialCapital: 12000 },
    });
    const fpRisk = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: { ...baseCfg.snapshot, riskPerTradePct: 2.0 },
    });
    const fpSession = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: { ...baseCfg.snapshot, enforceSessionSchedule: true },
    });
    const fpPeriod = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: ds1,
      config: { ...baseCfg.snapshot, startDate: '2026-01-01' },
    });
    const fpBars = computeBacktestExecutionFingerprint({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      datasetIdentity: computeIsomorphicDatasetIdentity(sampleBars1h.slice(0, 180)),
      config: baseCfg.snapshot,
    });

    const variants = new Set([fpBase, fpVer, fpTf, fpCap, fpRisk, fpSession, fpPeriod, fpBars]);
    assert.equal(variants.size, 8, 'Every config, strategyVersion, timeframe, period, and dataset change must produce a distinct fingerprint');
  });

  // G. HTF Causal Alignment & Bounded HTF Prefetch Loop Fix
  await test('(G) MTF backtest tracks HTF provenance explicitly and refuses unavailable mandatory HTF data', async () => {
    const baseSpec = makeValidEmaStrategy().compilerSpec!;
    const mtfStrategy = makeValidEmaStrategy({
      id: 'strat-mtf-4h-15m',
      timeframe: '15m',
      methodology: '4h bias with 15m execution',
      compilerSpec: {
        ...baseSpec,
        executable_logic: {
          ...baseSpec.executable_logic!,
          htf_timeframe: '4h',
          long_conditions: [
            {
              type: 'trend_structure_bull',
              tf: '4h',
              lookback: 10,
              label: '4h Bullish Trend Bias',
              source_citation: 'sec 1',
            },
            {
              type: 'ema_cross_up',
              fast: 5,
              slow: 12,
              label: '15m EMA Cross Up',
              source_citation: 'sec 1',
            },
          ],
          short_conditions: [],
        },
      },
    });

    // Short 15m synthetic bars (25 bars = ~6 hours < 6 x 4h bars) with no HTF fetch -> must fail honestly instead of faking 4h bias
    const short15m = makeDeterministicBars({ count: 25, startEpoch: baseEpoch, stepSeconds: 900 });
    const htfUnavailableBt = await runStrategyBacktest({
      strategy: mtfStrategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '15m',
      initialCapital: 10000,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      barsOverride: short15m,
      htfBarsOverride: [],
    });
    assert.equal(htfUnavailableBt.status, 'INSUFFICIENT_DATA');
    assert.equal(htfUnavailableBt.failureCategory, 'HTF_UNAVAILABLE');
    assert.equal(htfUnavailableBt.htfDataStatus?.mode, 'unavailable');

    // Now supply real external 4h HTF bars covering the 15m range -> succeeds with external_model_htf status
    const full15m = makeDeterministicBars({ count: 320, startEpoch: baseEpoch, stepSeconds: 900 });
    const htf4h = makeDeterministicBars({ count: 60, startEpoch: baseEpoch - 20 * 14400, stepSeconds: 14400 });
    const htfOkBt = await runStrategyBacktest({
      strategy: mtfStrategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '15m',
      initialCapital: 10000,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      barsOverride: full15m,
      htfBarsOverride: htf4h,
    });
    assert.equal(htfOkBt.status, 'COMPLETED');
    assert.equal(htfOkBt.htfDataStatus?.mode, 'external_model_htf');
    assert.equal(htfOkBt.htfDataStatus?.barsCount, htf4h.length);

    // Check App.tsx HTF prefetch effect doesn't spin on barsByKey
    const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.ok(appSource.includes('htfRetryCountRef'), 'App.tsx must bound failed HTF retries');
    assert.ok(!appSource.includes('[activeStrategy, activeSymbol, timeframe, barsByKey]'), 'HTF prefetch must not depend on barsByKey');
  });

  // H. Chart Overlay Isolation across symbol, timeframe, strategyId, strategyVersion
  await test('(H) Chart overlay gating rejects mismatched symbol, timeframe, strategyId, strategyVersion, and BLOCKED status', async () => {
    const bt = await runStrategyBacktest({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      initialCapital: 10000,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: false,
      maxTradesPerDay: 5,
      barsOverride: sampleBars1h,
    });
    assert.equal(doesBacktestOverlayMatchPane(bt, { symbol: 'FX_IDC:EURUSD', timeframe: '1h' }, strategy, sampleBars1h), true);
    assert.equal(doesBacktestOverlayMatchPane(bt, { symbol: 'FX_IDC:GBPUSD', timeframe: '1h' }, strategy, sampleBars1h), false);
    assert.equal(doesBacktestOverlayMatchPane(bt, { symbol: 'FX_IDC:EURUSD', timeframe: '4h' }, strategy, sampleBars1h), false);
    assert.equal(
      doesBacktestOverlayMatchPane(bt, { symbol: 'FX_IDC:EURUSD', timeframe: '1h' }, { ...strategy, id: 'other-strat' }, sampleBars1h),
      false,
    );
    assert.equal(
      doesBacktestOverlayMatchPane(bt, { symbol: 'FX_IDC:EURUSD', timeframe: '1h' }, { ...strategy, strategyVersion: 2 }, sampleBars1h),
      false,
    );
    assert.equal(
      doesBacktestOverlayMatchPane({ ...bt, status: 'BLOCKED' }, { symbol: 'FX_IDC:EURUSD', timeframe: '1h' }, strategy, sampleBars1h),
      false,
    );
  });

  // I. Firestore Persistence Round-trip + Blueprint & Rules Sync
  await test('(I) Firestore serializer/deserializer preserves provenance & configUsed and matches firestore.rules / blueprint', async () => {
    const bt = await runStrategyBacktest({
      strategy,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      initialCapital: 200,
      riskPerTradePct: 1.5,
      timezone: 'America/New_York',
      activeSessions: ['london', 'new_york'],
      enforceSessionSchedule: true,
      maxTradesPerDay: 4,
      configSourceOfTruth: 'user_profile',
      barsOverride: sampleBars1h,
    });
    const tsSentinel = new Date().toISOString();
    const payload = buildBacktestFirestorePayload('user-123', bt, tsSentinel);
    assert.equal(payload.ownerId, 'user-123');
    assert.equal(payload.strategyVersion, 1);
    assert.equal(payload.executionFingerprint, bt.executionFingerprint);
    assert.equal(payload.datasetHash, bt.datasetHash);
    assert.equal(payload.status, bt.status);
    assert.equal(payload.riskPerTradePct, 1.5);
    assert.ok(typeof payload.configUsedJson === 'string' && payload.configUsedJson.length > 10);

    const hydrated = hydrateBacktestFromFirestoreDoc('bt-1', payload, tsSentinel);
    assert.equal(hydrated.strategyId, bt.strategyId);
    assert.equal(hydrated.strategyVersion, 1);
    assert.equal(hydrated.executionFingerprint, bt.executionFingerprint);
    assert.equal(hydrated.datasetHash, bt.datasetHash);
    assert.equal(hydrated.configUsed?.initialCapital, 200);
    assert.equal(hydrated.configUsed?.riskPerTradePct, 1.5);
    assert.equal(hydrated.configUsed?.enforceSessionSchedule, true);

    const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    const bpText = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');
    for (const field of ['strategyVersion', 'datasetHash', 'executionFingerprint', 'status', 'failureCategory', 'configUsedJson']) {
      assert.ok(rulesText.includes(`'${field}'`), `firestore.rules missing field ${field}`);
      assert.ok(bpText.includes(`"${field}"`), `firebase-blueprint.json missing field ${field}`);
    }
  });

  // Validate strategy eligibility helper directly
  await test('(J) validateBacktestEligibility catches restricted, ruleless, and valid strategies accurately', () => {
    const ok = validateBacktestEligibility(strategy, '1h');
    assert.equal(ok.eligible, true);
    assert.equal(ok.reasons.length, 0);

    const bad = validateBacktestEligibility(restrictedStrategy, '1h');
    assert.equal(bad.eligible, false);
    assert.ok(bad.reasons.length >= 1);

    const empty = validateBacktestEligibility(null, '1h');
    assert.equal(empty.eligible, false);
  });

  console.log(`\n=== Phase 3A.3 Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal test failure:', err);
  process.exit(1);
});
