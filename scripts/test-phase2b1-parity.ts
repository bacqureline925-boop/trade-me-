import {
  buildCanonicalStrategyIR,
  computeCanonicalOrderQty,
  computeDatasetHash,
  DEFAULT_EXECUTION_ASSUMPTIONS,
  executeCanonicalBacktest,
} from '../src/lib/canonicalStrategyIR';
import { runFutureMutationCausalityTest } from '../src/lib/strategyExecutor';
import { makeDeterministicTraderId } from '../src/lib/strategyPersistence';
import { auditPineScriptAgainstIR } from '../server/pineAuditor';
import { generateCanonicalPineV6 } from '../server/pineInterpreter';
import { runDeterministicParityTest } from '../server/pineParityEvaluator';
import {
  parseTradingViewTradesCsv,
  verifyAgainstTradingViewCsv,
} from '../server/tradingViewVerifier';
import type {
  BacktestTrade,
  ExecutableStrategyLogic,
  ExecutionAssumptions,
  OHLCVBar,
  TradingStrategy,
} from '../src/types/trading';

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(label: string, cond: boolean, detail?: string): void {
  if (cond) {
    passed++;
    console.log(`PASS  ${label}`);
  } else {
    failed++;
    const msg = `FAIL  ${label}${detail ? ` — ${detail}` : ''}`;
    failures.push(msg);
    console.error(msg);
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

const BASE_TS = Math.floor(Date.UTC(2026, 0, 5, 0, 0, 0) / 1000); // Monday 2026-01-05 00:00 UTC

function makeBar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  stepSec = 3600,
): OHLCVBar {
  return {
    time: BASE_TS + idx * stepSec,
    open: Number(open.toFixed(5)),
    high: Number(high.toFixed(5)),
    low: Number(low.toFixed(5)),
    close: Number(close.toFixed(5)),
    volume,
  };
}

function makeFlatBars(count: number, basePrice = 100, stepSec = 3600, spread = 0.2): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  for (let i = 0; i < count; i++) {
    const o = basePrice + (i % 2 === 0 ? -0.05 : 0.05);
    const c = basePrice + (i % 2 === 0 ? 0.05 : -0.05);
    bars.push(makeBar(i, o, basePrice + spread, basePrice - spread, c, 1000, stepSec));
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
    ownerId: 'user-2b1',
    docId: 'doc-2b1',
    name,
    sourceLabel: 'Phase 2B.1 Spec',
    methodology: 'Engineered Verification Fixture',
    timeframe: '1h',
    preferredSymbols: ['FX:EURUSD'],
    preferredSessions: [],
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
    description: `Fixture: ${name}`,
    isActive: true,
    strategyVersion: 2,
    traderId: makeDeterministicTraderId('user-2b1', '2B1 Tester'),
    sourceId: 'src-2b1',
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
        transcript_chars: 4000,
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
      ...overrides?.compilerSpec,
    },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeBaseAssumptions(overrides?: Partial<ExecutionAssumptions>): ExecutionAssumptions {
  return {
    ...DEFAULT_EXECUTION_ASSUMPTIONS,
    initialCapital: 10000,
    riskPerTradePct: 1,
    positionSizingMode: 'fixed_risk_pct',
    enforceSessionSchedule: false,
    maxTradesPerDay: 10,
    commissionPct: 0,
    slippageBps: 0,
    pointValue: 1,
    qtyStep: 0.0001,
    minQty: 0.0001,
    maxLeverage: 100,
    includeCostsInRisk: false,
    fillMode: 'signal_close',
    ...overrides,
  };
}

function formatTvUtc(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function buildTvCsvFromTrades(trades: BacktestTrade[], totalCommission = 0): string {
  const lines = ['Trade #,Type,Signal,Date/Time,Price USD,Contracts,Profit USD,Profit %,Commission'];
  const perLegComm = trades.length > 0 ? totalCommission / (trades.length * 2) : 0;
  trades.forEach((t, idx) => {
    const n = idx + 1;
    const isLong = t.side === 'LONG';
    lines.push(
      `${n},${isLong ? 'Entry long' : 'Entry short'},${isLong ? 'Long' : 'Short'},${formatTvUtc(t.entryTime)},${t.entryPrice},${t.quantity},0,0,${perLegComm.toFixed(4)}`,
    );
    lines.push(
      `${n},${isLong ? 'Exit long' : 'Exit short'},${t.exitReason},${formatTvUtc(t.exitTime)},${t.exitPrice},${t.quantity},${t.pnl},${t.pnlPct},${perLegComm.toFixed(4)}`,
    );
  });
  return lines.join('\n');
}

function makeExec(partial: Partial<ExecutableStrategyLogic>): ExecutableStrategyLogic {
  return {
    direction: 'long_only',
    execution_mode: 'all_conditions',
    session_filter: [],
    indicators: [],
    long_conditions: [],
    short_conditions: [],
    stop_loss_rule: { mode: 'fixed_pct', value: 1.0, description: '1% SL', source_citation: 'Doc p.5' },
    take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'Doc p.5' },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
    ...partial,
  };
}

// =========================================================================
// 1. EXACT POSITION SIZING TESTS
// =========================================================================
console.log('\n--- 1. Position Sizing Tests ---');

const baseA = makeBaseAssumptions();
{
  const r = computeCanonicalOrderQty(10000, 100, 99.5, baseA);
  check(
    'Sizing ref: $10k / 1% risk / 0.5% SL => 200 units ($20k notional)',
    approx(r.quantity, 200, 1e-6) && approx(r.quantity * 100, 20000, 1e-4) && !r.cappedByLeverage,
    `got qty=${r.quantity}, capped=${r.cappedByLeverage}`,
  );
}
{
  const r = computeCanonicalOrderQty(10000, 100, 99.9, { ...baseA, maxLeverage: 5 });
  check(
    'Sizing maxLeverage=5 caps 1000 raw units down to 500 units',
    approx(r.rawQty, 1000, 1e-6) && approx(r.quantity, 500, 1e-6) && r.cappedByLeverage,
    `raw=${r.rawQty}, qty=${r.quantity}, capped=${r.cappedByLeverage}`,
  );
}
{
  const rStep1 = computeCanonicalOrderQty(10000, 100, 99.33, { ...baseA, qtyStep: 1, minQty: 1 });
  check(
    'Sizing qtyStep=1 floors quantity cleanly to integer (149)',
    rStep1.quantity === 149,
    `got ${rStep1.quantity}`,
  );
  const rSci = computeCanonicalOrderQty(10000, 100, 99.33, { ...baseA, qtyStep: 1e-5, minQty: 1e-5 });
  const expectedSci = Math.floor((100 / 0.67) / 1e-5) * 1e-5;
  check(
    'Sizing handles scientific-notation qtyStep=1e-5',
    approx(rSci.quantity, expectedSci, 1e-5),
    `got ${rSci.quantity} vs ${expectedSci}`,
  );
}
{
  const rTiny = computeCanonicalOrderQty(10000, 100, 0, { ...baseA, minQty: 100, qtyStep: 1, maxLeverage: 0.5 });
  check(
    'Sizing returns 0 when capped quantity falls below minQty',
    rTiny.quantity === 0,
    `got ${rTiny.quantity}`,
  );
}
{
  const rNoCost = computeCanonicalOrderQty(10000, 100, 99.5, { ...baseA, commissionPct: 0.1, slippageBps: 5, includeCostsInRisk: false });
  const rWithCost = computeCanonicalOrderQty(10000, 100, 99.5, { ...baseA, commissionPct: 0.1, slippageBps: 5, includeCostsInRisk: true });
  // effRisk = 0.5 + 100*(0.001 + 0.0005)*2 = 0.8 => 100/0.8 = 125
  check(
    'Sizing includeCostsInRisk=true reduces qty from 200 to 125',
    approx(rNoCost.quantity, 200, 1e-6) && approx(rWithCost.quantity, 125, 1e-6),
    `noCost=${rNoCost.quantity}, withCost=${rWithCost.quantity}`,
  );
}
{
  const rPv10 = computeCanonicalOrderQty(10000, 100, 99.5, { ...baseA, pointValue: 10 });
  check(
    'Sizing pointValue=10 scales units by 1/10 (20 units)',
    approx(rPv10.quantity, 20, 1e-6),
    `got ${rPv10.quantity}`,
  );
}
{
  const rAlloc = computeCanonicalOrderQty(10000, 100, 99.5, { ...baseA, positionSizingMode: 'percent_of_equity', riskPerTradePct: 10 });
  check(
    'Sizing percent_of_equity allocates $1,000 / $100 = 10 units',
    approx(rAlloc.quantity, 10, 1e-6),
    `got ${rAlloc.quantity}`,
  );
}

// =========================================================================
// 2. AUDITOR CRITICAL POSITION SIZING BLOCKING TESTS
// =========================================================================
console.log('\n--- 2. Auditor Blocking CRITICAL Sizing Tests ---');

const simpleExec = makeExec({
  indicators: [{ type: 'ema', period: 5, source_citation: 'Rule 1.0' }],
  long_conditions: [
    { type: 'price_above_ema', label: 'Close above EMA(5)', period: 5, source_citation: 'Rule 1.1' },
  ],
  stop_loss_rule: { mode: 'fixed_pct', value: 0.5, description: '0.5% SL', source_citation: 'Risk 1.1' },
  take_profit_rule: { mode: 'fixed_rr', value: 2, description: '2R TP', source_citation: 'Risk 1.2' },
});
const simpleStrat = makeStrategy('s-sizing', 'Sizing Audit Strategy', simpleExec);
const simpleIr = buildCanonicalStrategyIR(simpleStrat, { assumptions: baseA });
const cleanPine = generateCanonicalPineV6(simpleStrat, baseA).pineCode;
const cleanAudit = auditPineScriptAgainstIR(cleanPine, simpleIr);
check(
  'Clean canonical Pine v6 uses default_qty_type=strategy.fixed and passes audit',
  cleanPine.includes('default_qty_type=strategy.fixed') &&
    !cleanPine.includes('default_qty_type=strategy.percent_of_equity') &&
    cleanAudit.passed,
  `status=${cleanAudit.status}, findings=${JSON.stringify(cleanAudit.findings)}`,
);

function mustCriticalBlock(label: string, mutatedPine: string): void {
  const a = auditPineScriptAgainstIR(mutatedPine, simpleIr);
  const hasCritical = a.findings.some((f) => f.severity === 'CRITICAL');
  check(
    `Auditor CRITICAL blocks: ${label}`,
    !a.passed && hasCritical,
    `status=${a.status}, findings=${a.findings.map((f) => `${f.severity}:${f.ruleRef}`).join(', ')}`,
  );
}

mustCriticalBlock(
  'default_qty_type=strategy.percent_of_equity injected',
  cleanPine.replace('default_qty_type=strategy.fixed', 'default_qty_type=strategy.percent_of_equity'),
);
mustCriticalBlock(
  'qty=orderQty removed from strategy.entry',
  cleanPine.replace(', qty=orderQty', ''),
);
mustCriticalBlock(
  'riskPerTrade default altered (1 -> 2)',
  cleanPine.replace(/riskPerTrade\s*=\s*input\.float\(1,/, 'riskPerTrade = input.float(2,'),
);
mustCriticalBlock(
  'pointValue default altered (1 -> 10)',
  cleanPine.replace(/pointValue\s*=\s*input\.float\(1,/, 'pointValue = input.float(10,'),
);
mustCriticalBlock(
  'sizingMode default altered (fixed_risk_pct -> percent_of_equity)',
  cleanPine.replace(/sizingMode\s*=\s*input\.string\("fixed_risk_pct",/, 'sizingMode = input.string("percent_of_equity",'),
);
mustCriticalBlock(
  'maxLeverage default altered (100 -> 10)',
  cleanPine.replace(/maxLeverage\s*=\s*input\.float\(100,/, 'maxLeverage = input.float(10,'),
);
mustCriticalBlock(
  'includeCostsInRisk default altered (false -> true)',
  cleanPine.replace(/includeCostsInRisk\s*=\s*input\.bool\(false,/, 'includeCostsInRisk = input.bool(true,'),
);
mustCriticalBlock(
  'strategy.equity token removed from sizing formula',
  cleanPine.replace('strategy.equity', '10000.0'),
);

// =========================================================================
// 3. NON-ZERO-TRADE ENGINEERED FIXTURES (POSITIVE / NEGATIVE / INVALIDATION / BLOCKED)
// =========================================================================
console.log('\n--- 3. Engineered PA Fixtures (Non-Zero Trades + Parity) ---');

function assertParityNonZero(
  label: string,
  strat: TradingStrategy,
  bars: OHLCVBar[],
  assumptions: ExecutionAssumptions,
  minTrades = 1,
): { tradeCount: number; firstTrade?: BacktestTrade } {
  const gen = generateCanonicalPineV6(strat, assumptions);
  const report = runDeterministicParityTest(strat, gen.pineCode, bars, 'TEST:PAIR', '1h', {
    assumptions,
  });
  const ok =
    report.passed &&
    report.status === 'PASSED' &&
    report.tradingViewVerified === false &&
    report.canonicalMetrics.tradeCount >= minTrades &&
    report.pineMetrics.tradeCount === report.canonicalMetrics.tradeCount &&
    report.replayMismatches === 0 &&
    report.causalityTest.passed;
  const ir = buildCanonicalStrategyIR(strat, { assumptions });
  const bt = executeCanonicalBacktest(bars, ir, 'TEST:PAIR');
  check(
    `${label} (trades=${report.canonicalMetrics.tradeCount}, replay=${report.replaySignalsCompared}, tvVerified=${report.tradingViewVerified})`,
    ok,
    `status=${report.status}, summary=${report.summary}, disc=${JSON.stringify(report.discrepancies.slice(0, 2))}, causality=${report.causalityTest.detail}`,
  );
  return { tradeCount: bt.trades.length, firstTrade: bt.trades[0] };
}

function assertZeroTrades(label: string, strat: TradingStrategy, bars: OHLCVBar[], assumptions: ExecutionAssumptions): void {
  const ir = buildCanonicalStrategyIR(strat, { assumptions });
  const bt = executeCanonicalBacktest(bars, ir, 'TEST:PAIR');
  check(`${label} (trades=${bt.trades.length})`, !ir.blocked && bt.trades.length === 0, `blocked=${ir.blocked}, reasons=${ir.blockedReasons.join('; ')}, trades=${bt.trades.length}`);
}

function assertBlocked(label: string, strat: TradingStrategy, expectedSubstr?: string): void {
  const ir = buildCanonicalStrategyIR(strat, { assumptions: baseA });
  const hit =
    ir.blocked &&
    (!expectedSubstr ||
      ir.blockedReasons.some((r) => r.toLowerCase().includes(expectedSubstr.toLowerCase())));
  check(`Blocked: ${label}`, hit, `blocked=${ir.blocked}, reasons=${ir.blockedReasons.join(' | ')}`);
}

// --- 3A. FVG Bull Retest (positive + negative + invalidation) ---
{
  const fvgStrat = makeStrategy(
    's-fvg',
    'FVG Bull Retest',
    makeExec({
      long_conditions: [
        { type: 'fvg_retest_bull', label: 'Bull FVG retest', source_citation: 'Doc p.4' },
      ],
    }),
  );

  const fvgPos = makeFlatBars(45, 100, 3600, 0.2);
  fvgPos[22] = makeBar(22, 100.0, 100.5, 99.8, 100.3);
  fvgPos[23] = makeBar(23, 100.3, 102.2, 100.2, 102.1);
  fvgPos[24] = makeBar(24, 102.1, 102.9, 102.0, 102.7); // bull FVG [100.5, 102.0]
  fvgPos[25] = makeBar(25, 102.7, 102.8, 102.1, 102.3);
  fvgPos[26] = makeBar(26, 101.2, 102.0, 101.0, 101.8); // retest into [100.5, 102.0] with close >= open
  fvgPos[27] = makeBar(27, 101.8, 102.6, 101.6, 102.4);
  fvgPos[28] = makeBar(28, 102.4, 104.2, 102.3, 104.0); // hits 2R TP
  for (let i = 29; i < 45; i++) fvgPos[i] = makeBar(i, 104.0, 104.3, 103.7, 104.1);
  assertParityNonZero('FVG bull retest positive', fvgStrat, fvgPos, baseA, 1);

  const fvgNeg = makeFlatBars(45, 100, 3600, 0.2);
  fvgNeg[22] = makeBar(22, 100.0, 100.5, 99.8, 100.3);
  fvgNeg[23] = makeBar(23, 100.3, 102.2, 100.2, 102.1);
  fvgNeg[24] = makeBar(24, 102.1, 102.9, 102.0, 102.7);
  for (let i = 25; i < 45; i++) fvgNeg[i] = makeBar(i, 103.0, 103.4, 102.6, 103.1);
  assertZeroTrades('FVG bull retest negative (no retest)', fvgStrat, fvgNeg, baseA);

  const fvgInv = makeFlatBars(45, 100, 3600, 0.2);
  fvgInv[22] = makeBar(22, 100.0, 100.5, 99.8, 100.3);
  fvgInv[23] = makeBar(23, 100.3, 102.2, 100.2, 102.1);
  fvgInv[24] = makeBar(24, 102.1, 102.9, 102.0, 102.7);
  fvgInv[25] = makeBar(25, 102.0, 102.1, 99.5, 99.9); // invalidates FVG (close < 100.5)
  fvgInv[26] = makeBar(26, 100.8, 101.9, 100.7, 101.7);
  for (let i = 27; i < 45; i++) fvgInv[i] = makeBar(i, 102.0, 102.4, 101.6, 102.1);
  assertZeroTrades('FVG bull retest invalidation (close below bottom)', fvgStrat, fvgInv, baseA);
}

// --- 3B. Order Block Bull Retest (positive + negative) ---
{
  const obStrat = makeStrategy(
    's-ob',
    'Bull OB Retest',
    makeExec({
      long_conditions: [
        { type: 'order_block_retest_bull', label: 'Bull OB retest', source_citation: 'Doc p.7' },
      ],
    }),
  );

  const obPos = makeFlatBars(45, 100, 3600, 0.2);
  obPos[22] = makeBar(22, 100.2, 100.4, 99.6, 99.7); // bearish base bar
  obPos[23] = makeBar(23, 99.7, 101.8, 99.7, 101.7); // strong bullish displacement
  obPos[24] = makeBar(24, 101.7, 102.0, 101.2, 101.5);
  obPos[25] = makeBar(25, 100.0, 100.8, 99.9, 100.6); // retest into [99.6, 100.4]
  obPos[26] = makeBar(26, 100.6, 101.8, 100.5, 101.6);
  obPos[27] = makeBar(27, 101.6, 103.2, 101.5, 103.0);
  for (let i = 28; i < 45; i++) obPos[i] = makeBar(i, 103.0, 103.3, 102.7, 103.1);
  assertParityNonZero('Order Block bull retest positive', obStrat, obPos, baseA, 1);

  const obNeg = makeFlatBars(45, 100, 3600, 0.2);
  obNeg[22] = makeBar(22, 100.1, 100.2, 99.9, 99.95);
  obNeg[23] = makeBar(23, 99.95, 100.15, 99.9, 100.1);
  assertZeroTrades('Order Block bull retest negative (no displacement)', obStrat, obNeg, baseA);
}

// --- 3C. Supply & Demand Zones + SL zone_edge + TP opposing_zone ---
{
  const sdExec = makeExec({
    long_conditions: [
      {
        type: 'demand_zone_touch',
        label: 'Demand zone touch',
        source_citation: 'SD Manual p.12',
        pivot_len: 2,
        impulse_atr_mult: 1.5,
        touch_tolerance_atr: 0.2,
      },
    ],
    stop_loss_rule: {
      mode: 'zone_edge',
      value: 0,
      zone_source: 'pivot_base',
      zone_buffer_atr: 0.1,
      description: 'Below demand edge',
      source_citation: 'SD Manual p.13',
    },
    take_profit_rule: {
      mode: 'opposing_zone',
      value: 2,
      zone_source: 'pivot_base',
      description: 'At supply zone',
      source_citation: 'SD Manual p.14',
    },
  });
  const sdStrat = makeStrategy('s-sd', 'Supply & Demand Pivot Base', sdExec);

  const sdBars = makeFlatBars(60, 100, 3600, 0.15);
  // Demand zone pivot low at index 18 (confirmed bar 20)
  sdBars[16] = makeBar(16, 100.0, 100.1, 99.8, 99.9);
  sdBars[17] = makeBar(17, 99.9, 100.0, 99.6, 99.7);
  sdBars[18] = makeBar(18, 99.7, 99.9, 98.8, 99.0);
  sdBars[19] = makeBar(19, 99.0, 100.9, 99.0, 100.8);
  sdBars[20] = makeBar(20, 100.8, 101.6, 100.7, 101.5);
  // Supply zone pivot high at index 25 (confirmed bar 27) — clearly above 2R floor (~101.96)
  sdBars[23] = makeBar(23, 101.5, 101.8, 101.4, 101.7);
  sdBars[24] = makeBar(24, 101.7, 102.0, 101.6, 101.9);
  sdBars[25] = makeBar(25, 102.6, 103.8, 102.5, 103.2);
  sdBars[26] = makeBar(26, 103.2, 103.3, 100.9, 101.0);
  sdBars[27] = makeBar(27, 101.0, 101.2, 100.5, 100.6);
  // Pullback into demand zone [98.8, 99.9] at bar 30
  sdBars[28] = makeBar(28, 100.6, 100.8, 100.2, 100.3);
  sdBars[29] = makeBar(29, 100.3, 100.4, 100.0, 100.1);
  sdBars[30] = makeBar(30, 99.4, 100.0, 99.2, 99.8);
  sdBars[31] = makeBar(31, 99.8, 101.2, 99.7, 101.0);
  sdBars[32] = makeBar(32, 101.0, 102.9, 100.9, 102.7);
  for (let i = 33; i < 60; i++) sdBars[i] = makeBar(i, 102.7, 102.9, 102.4, 102.6);

  const sdRes = assertParityNonZero(
    'S&D demand_zone_touch + zone_edge SL + opposing_zone TP',
    sdStrat,
    sdBars,
    baseA,
    1,
  );
  if (sdRes.firstTrade) {
    check(
      'S&D trade SL sits strictly below demand low (98.8) and TP equals supply body bottom (102.6)',
      sdRes.firstTrade.stopLoss < 98.8 && approx(sdRes.firstTrade.takeProfit, 102.6, 1e-3),
      `sl=${sdRes.firstTrade.stopLoss}, tp=${sdRes.firstTrade.takeProfit}`,
    );
  }

  assertZeroTrades('S&D demand_zone_touch negative (flat bars, no impulse)', sdStrat, makeFlatBars(55, 100, 3600, 0.15), baseA);

  assertBlocked(
    'demand_zone_touch missing impulse_atr_mult',
    makeStrategy('s-sd-b1', 'SD missing impulse', {
      ...sdExec,
      long_conditions: [{ type: 'demand_zone_touch', label: 'Demand', source_citation: 'SD p.1', pivot_len: 2 }],
    }),
    'impulse_atr_mult',
  );
  assertBlocked(
    'supply_zone_touch missing real source_citation',
    makeStrategy('s-sd-b2', 'SD missing citation', {
      ...sdExec,
      long_conditions: [{ type: 'supply_zone_touch', label: 'Supply', source_citation: 'UNSPECIFIED_EXPLICIT_RULE', pivot_len: 2, impulse_atr_mult: 1.5 }],
    }),
    'citation',
  );
}

// --- 3D. Causal 2-Pivot Trendlines (bounce + break) ---
{
  const tlBounceExec = makeExec({
    long_conditions: [
      {
        type: 'trendline_bounce_bull',
        label: 'Bull trendline bounce',
        source_citation: 'TL Guide p.4',
        pivot_len: 2,
        touch_tolerance_atr: 0.5,
      },
    ],
  });
  const tlBounceStrat = makeStrategy('s-tl-bounce', 'Bull Trendline Bounce', tlBounceExec);
  const tlBars = makeFlatBars(55, 102, 3600, 0.15);
  tlBars[10] = makeBar(10, 101.0, 101.2, 99.0, 100.8);
  tlBars[11] = makeBar(11, 100.8, 101.5, 100.5, 101.2);
  tlBars[12] = makeBar(12, 101.2, 101.8, 100.9, 101.6);
  tlBars[20] = makeBar(20, 101.5, 101.6, 100.0, 101.3);
  tlBars[21] = makeBar(21, 101.3, 102.0, 101.1, 101.9);
  tlBars[22] = makeBar(22, 101.9, 102.4, 101.5, 102.2);
  for (let i = 23; i < 30; i++) tlBars[i] = makeBar(i, 102.2, 102.5, 101.9, 102.3);
  tlBars[30] = makeBar(30, 101.1, 101.9, 100.95, 101.7);
  tlBars[31] = makeBar(31, 101.7, 102.6, 101.6, 102.5);
  tlBars[32] = makeBar(32, 102.5, 104.2, 102.4, 104.0);
  for (let i = 33; i < 55; i++) tlBars[i] = makeBar(i, 104.0, 104.2, 103.8, 104.1);
  assertParityNonZero('Trendline bounce bull positive + causality', tlBounceStrat, tlBars, baseA, 1);

  const tlBreakExec = makeExec({
    long_conditions: [
      {
        type: 'trendline_break_up',
        label: 'Trendline break up',
        source_citation: 'TL Guide p.6',
        pivot_len: 2,
      },
    ],
  });
  const tlBreakStrat = makeStrategy('s-tl-break', 'Trendline Break Up', tlBreakExec);
  const tlbBars = makeFlatBars(55, 100, 3600, 0.15);
  tlbBars[10] = makeBar(10, 100.5, 103.0, 100.2, 100.8);
  tlbBars[20] = makeBar(20, 100.3, 102.0, 100.1, 100.6);
  for (let i = 23; i < 30; i++) tlbBars[i] = makeBar(i, 100.0, 100.4, 99.8, 100.2);
  tlbBars[30] = makeBar(30, 100.2, 101.8, 100.1, 101.6);
  tlbBars[31] = makeBar(31, 101.6, 104.2, 101.5, 104.0);
  for (let i = 32; i < 55; i++) tlbBars[i] = makeBar(i, 104.0, 104.2, 103.8, 104.1);
  assertParityNonZero('Trendline break up positive + causality', tlBreakStrat, tlbBars, baseA, 1);

  assertBlocked(
    'trendline_bounce_bull missing pivot_len',
    makeStrategy('s-tl-b1', 'TL missing pivot_len', {
      ...tlBounceExec,
      long_conditions: [{ type: 'trendline_bounce_bull', label: 'TL', source_citation: 'TL p.1', touch_tolerance_atr: 0.2 }],
    }),
    'pivot_len',
  );
}

// --- 3E. Session Range Break & Sweep + TP session_extreme ---
{
  const srBreakExec = makeExec({
    long_conditions: [
      {
        type: 'session_range_break_up',
        label: 'Asian range break up',
        source_citation: 'Session Guide p.3',
        session_window: '0000-0600',
        session_tz: 'UTC',
      },
    ],
    stop_loss_rule: { mode: 'fixed_pct', value: 0.5, description: '0.5% SL', source_citation: 'Session Guide p.4' },
    take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'Session Guide p.4' },
  });
  const srBreakStrat = makeStrategy('s-sr-break', 'Session Range Break Up', srBreakExec);
  const srBars = makeFlatBars(60, 100, 3600, 0.2);
  // Day 2 00:00..05:00 UTC => bars 24..29 (past bar-20 warmup gate)
  for (let i = 24; i < 30; i++) srBars[i] = makeBar(i, 100.0, 100.4, 99.6, 100.1);
  srBars[30] = makeBar(30, 100.1, 100.3, 99.9, 100.2);
  srBars[31] = makeBar(31, 100.2, 100.9, 100.1, 100.8);
  srBars[32] = makeBar(32, 100.8, 102.2, 100.7, 102.0);
  for (let i = 33; i < 48; i++) srBars[i] = makeBar(i, 102.0, 102.2, 101.8, 102.1);
  assertParityNonZero('Session range break up positive (0000-0600 UTC)', srBreakStrat, srBars, baseA, 1);

  const srSweepExec = makeExec({
    long_conditions: [
      {
        type: 'session_low_sweep',
        label: 'Asian low sweep',
        source_citation: 'Session Guide p.6',
        session_window: '0000-0600',
        session_tz: 'UTC',
      },
    ],
    stop_loss_rule: { mode: 'fixed_pct', value: 0.5, description: '0.5% SL', source_citation: 'Session Guide p.7' },
    take_profit_rule: {
      mode: 'session_extreme',
      value: 2,
      session_window: '0000-0600',
      session_tz: 'UTC',
      description: 'Session high target',
      source_citation: 'Session Guide p.7',
    },
  });
  const srSweepStrat = makeStrategy('s-sr-sweep', 'Session Low Sweep + Session Extreme TP', srSweepExec);
  const swBars = makeFlatBars(60, 100, 3600, 0.2);
  // Day 2 00:00..05:00 UTC => bars 24..29 range [99.6, 101.3] (101.3 > 2R floor 101.0)
  for (let i = 24; i < 30; i++) swBars[i] = makeBar(i, 100.0, 101.3, 99.6, 100.2);
  swBars[30] = makeBar(30, 100.0, 100.2, 99.7, 100.1);
  swBars[31] = makeBar(31, 99.9, 100.3, 99.3, 100.0);
  swBars[32] = makeBar(32, 100.0, 101.5, 99.9, 101.4);
  for (let i = 33; i < 48; i++) swBars[i] = makeBar(i, 101.4, 101.6, 101.2, 101.5);
  const swRes = assertParityNonZero('Session low sweep + session_extreme TP positive', srSweepStrat, swBars, baseA, 1);
  if (swRes.firstTrade) {
    check(
      'Session sweep trade TP equals completed session high (101.3)',
      approx(swRes.firstTrade.takeProfit, 101.3, 1e-3),
      `got tp=${swRes.firstTrade.takeProfit}`,
    );
  }

  const wrapStrat = makeStrategy(
    's-sr-wrap',
    'Overnight Session Wrap',
    makeExec({
      long_conditions: [
        {
          type: 'session_range_break_up',
          label: 'Overnight range break',
          source_citation: 'Session Guide p.9',
          session_window: '2200-0200',
          session_tz: 'UTC',
        },
      ],
      stop_loss_rule: { mode: 'fixed_pct', value: 0.5, description: '0.5% SL', source_citation: 'Session Guide p.9' },
      take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'Session Guide p.9' },
    }),
  );
  const wrapBars = makeFlatBars(50, 100, 3600, 0.2);
  for (const idx of [22, 23, 24, 25]) wrapBars[idx] = makeBar(idx, 100.0, 100.4, 99.6, 100.1);
  wrapBars[26] = makeBar(26, 100.1, 100.3, 99.9, 100.2);
  wrapBars[27] = makeBar(27, 100.2, 101.0, 100.1, 100.8);
  wrapBars[28] = makeBar(28, 100.8, 102.2, 100.7, 102.0);
  assertParityNonZero('Overnight session wrap 2200-0200 UTC positive', wrapStrat, wrapBars, baseA, 1);

  assertBlocked(
    'session_range_break_up invalid session_window',
    makeStrategy('s-sr-b1', 'Bad window', {
      ...srBreakExec,
      long_conditions: [{ type: 'session_range_break_up', label: 'Bad', source_citation: 'S p.1', session_window: '2500-2600', session_tz: 'UTC' }],
    }),
    'session_window',
  );
  assertBlocked(
    'session_low_sweep invalid session_tz',
    makeStrategy('s-sr-b2', 'Bad tz', {
      ...srBreakExec,
      long_conditions: [{ type: 'session_low_sweep', label: 'Bad', source_citation: 'S p.1', session_window: '0000-0600', session_tz: 'Not/ATimezone' }],
    }),
    'session_tz',
  );
}

// --- 3F. Per-condition HTF Override (tf: '4h' on 1h bars) ---
{
  const htfCondExec = makeExec({
    indicators: [{ type: 'ema', period: 5, source_citation: 'MTF p.2' }],
    long_conditions: [
      { type: 'price_above_ema', label: '4h Close > EMA(5)', period: 5, tf: '4h', source_citation: 'MTF p.2' },
      { type: 'engulfing_bull', label: '1h Bull engulfing', tf: 'current', source_citation: 'MTF p.3' },
    ],
    stop_loss_rule: { mode: 'fixed_pct', value: 0.8, description: '0.8% SL', source_citation: 'MTF p.4' },
    take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R TP', source_citation: 'MTF p.4' },
  });
  const htfCondStrat = makeStrategy('s-htf-cond', 'Per-condition 4h HTF Override', htfCondExec);
  const htfBars: OHLCVBar[] = [];
  for (let i = 0; i < 64; i++) {
    const p = 100 + i * 0.25;
    if (i === 40) {
      htfBars.push(makeBar(i, p + 0.1, p + 0.2, p - 0.15, p - 0.05)); // bearish bar
    } else if (i === 41) {
      htfBars.push(makeBar(i, p - 0.35, p + 0.6, p - 0.4, p + 0.5)); // bullish engulfing
    } else {
      htfBars.push(makeBar(i, p - 0.05, p + 0.3, p - 0.2, p + 0.15));
    }
  }
  assertParityNonZero('Per-condition tf=4h override on 1h bars', htfCondStrat, htfBars, baseA, 1);

  const causRes = runFutureMutationCausalityTest(htfBars, htfCondStrat, 8);
  check('Per-condition tf=4h passes future-mutation causality test', causRes.passed, causRes.detail);

  assertBlocked(
    'per-condition tf=4h blocked on stateful fvg_retest_bull',
    makeStrategy('s-htf-b1', 'Blocked stateful HTF', {
      ...htfCondExec,
      long_conditions: [{ type: 'fvg_retest_bull', label: '4h FVG', tf: '4h', source_citation: 'MTF p.8' }],
    }),
    'stateful',
  );
}

// --- 3G. next_bar_open + non-zero slippage + commission parity ---
{
  const slipAssumptions = makeBaseAssumptions({
    fillMode: 'next_bar_open',
    slippageBps: 5,
    commissionPct: 0.05,
    pointValue: 2,
    qtyStep: 0.01,
    minQty: 0.01,
    includeCostsInRisk: true,
  });
  const trendBars: OHLCVBar[] = [];
  for (let i = 0; i < 60; i++) {
    const base = 100 + i * 0.35;
    trendBars.push(makeBar(i, base, base + 0.5, base - 0.3, base + 0.25));
  }
  assertParityNonZero(
    'next_bar_open + slippageBps=5 + commissionPct=0.05 + pointValue=2 + includeCostsInRisk',
    simpleStrat,
    trendBars,
    slipAssumptions,
    1,
  );
}

// --- 3H. Zero-trade honesty disclaimer ---
{
  const zStrat = makeStrategy(
    's-zero',
    'Zero Trade Honesty',
    makeExec({
      long_conditions: [
        { type: 'fvg_retest_bull', label: 'Bull FVG', source_citation: 'Doc p.1' },
      ],
    }),
  );
  const zBars = makeFlatBars(40, 100, 3600, 0.1);
  const zPine = generateCanonicalPineV6(zStrat, baseA).pineCode;
  const zReport = runDeterministicParityTest(zStrat, zPine, zBars, 'TEST:ZERO', '1h', { assumptions: baseA });
  check(
    'Zero-trade parity explicitly warns that execution/sizing was NOT verified',
    zReport.canonicalMetrics.tradeCount === 0 && /zero trades|does not verify/i.test(zReport.summary),
    `summary=${zReport.summary}`,
  );
}

// =========================================================================
// 4. EXTERNAL TRADINGVIEW CSV VERIFIER TESTS
// =========================================================================
console.log('\n--- 4. External TradingView CSV Verifier Tests ---');

const tvBars: OHLCVBar[] = [];
for (let i = 0; i < 60; i++) {
  const base = 100 + i * 0.4;
  tvBars.push(makeBar(i, base, base + 0.8, base - 0.3, base + 0.3));
}
const tvAssumptions = makeBaseAssumptions({ commissionPct: 0.02, slippageBps: 0 });
const tvIr = buildCanonicalStrategyIR(simpleStrat, { assumptions: tvAssumptions });
const tvPine = generateCanonicalPineV6(simpleStrat, tvAssumptions).pineCode;
const tvBt = executeCanonicalBacktest(tvBars, tvIr, 'TEST:TV');

check(
  'TradingView verifier baseline fixture produces >= 1 canonical trade',
  tvBt.trades.length >= 1,
  `trades=${tvBt.trades.length}`,
);

const exactCsv = buildTvCsvFromTrades(tvBt.trades, tvBt.totalCommission ?? 0);
const exactReport = verifyAgainstTradingViewCsv(
  simpleStrat,
  tvPine,
  tvBars,
  'TEST:TV',
  '1h',
  exactCsv,
  { assumptions: tvAssumptions },
);
check(
  'Exact matching 2-row TradingView CSV => VERIFIED & tradingViewVerified=true',
  exactReport.status === 'VERIFIED' &&
    exactReport.tradingViewVerified === true &&
    exactReport.verificationScope === 'EXTERNAL_TRADINGVIEW_CSV' &&
    exactReport.matchedTrades === tvBt.trades.length &&
    exactReport.discrepancies.length === 0,
  `status=${exactReport.status}, verified=${exactReport.tradingViewVerified}, matched=${exactReport.matchedTrades}/${exactReport.tvTradesPaired}, disc=${JSON.stringify(exactReport.discrepancies.slice(0, 2))}`,
);

// Paired single-row CSV format
const pairedLines = ['Trade #,Side,Entry Time,Exit Time,Entry Price,Exit Price,Qty,Profit,Commission'];
const commPerTrade = tvBt.trades.length > 0 ? (tvBt.totalCommission ?? 0) / tvBt.trades.length : 0;
tvBt.trades.forEach((t, idx) => {
  pairedLines.push(
    `${idx + 1},${t.side},${formatTvUtc(t.entryTime)},${formatTvUtc(t.exitTime)},${t.entryPrice},${t.exitPrice},${t.quantity},${t.pnl},${commPerTrade.toFixed(4)}`,
  );
});
const pairedReport = verifyAgainstTradingViewCsv(
  simpleStrat,
  tvPine,
  tvBars,
  'TEST:TV',
  '1h',
  pairedLines.join('\n'),
  { assumptions: tvAssumptions },
);
check(
  'Exact matching single-row paired CSV => VERIFIED & tradingViewVerified=true',
  pairedReport.status === 'VERIFIED' && pairedReport.tradingViewVerified === true,
  `status=${pairedReport.status}, summary=${pairedReport.summary}`,
);

// Altered quantity CSV => FAILED
const alteredQtyTrades = tvBt.trades.map((t, i) => (i === 0 ? { ...t, quantity: Number((t.quantity + 5).toFixed(4)) } : t));
const qtyReport = verifyAgainstTradingViewCsv(
  simpleStrat,
  tvPine,
  tvBars,
  'TEST:TV',
  '1h',
  buildTvCsvFromTrades(alteredQtyTrades, tvBt.totalCommission ?? 0),
  { assumptions: tvAssumptions },
);
check(
  'Altered quantity CSV => FAILED & tradingViewVerified=false (quantity discrepancy)',
  qtyReport.status === 'FAILED' &&
    qtyReport.tradingViewVerified === false &&
    qtyReport.discrepancies.some((d) => d.field === 'quantity'),
  `status=${qtyReport.status}, fields=${qtyReport.discrepancies.map((d) => d.field).join(',')}`,
);

// Altered entry price CSV => FAILED
const alteredPriceTrades = tvBt.trades.map((t, i) => (i === 0 ? { ...t, entryPrice: Number((t.entryPrice + 0.25).toFixed(5)) } : t));
const priceReport = verifyAgainstTradingViewCsv(
  simpleStrat,
  tvPine,
  tvBars,
  'TEST:TV',
  '1h',
  buildTvCsvFromTrades(alteredPriceTrades, tvBt.totalCommission ?? 0),
  { assumptions: tvAssumptions },
);
check(
  'Altered entry price CSV => FAILED & tradingViewVerified=false (entryPrice discrepancy)',
  priceReport.status === 'FAILED' &&
    priceReport.tradingViewVerified === false &&
    priceReport.discrepancies.some((d) => d.field === 'entryPrice'),
  `status=${priceReport.status}, fields=${priceReport.discrepancies.map((d) => d.field).join(',')}`,
);

if (tvBt.trades.length >= 2) {
  const missingReport = verifyAgainstTradingViewCsv(
    simpleStrat,
    tvPine,
    tvBars,
    'TEST:TV',
    '1h',
    buildTvCsvFromTrades(tvBt.trades.slice(0, tvBt.trades.length - 1), tvBt.totalCommission ?? 0),
    { assumptions: tvAssumptions },
  );
  check(
    'Missing trade CSV => FAILED & tradingViewVerified=false (trade_count discrepancy)',
    missingReport.status === 'FAILED' &&
      missingReport.tradingViewVerified === false &&
      missingReport.discrepancies.some((d) => d.type === 'trade_count'),
    `status=${missingReport.status}`,
  );
}

const emptyReport = verifyAgainstTradingViewCsv(simpleStrat, tvPine, tvBars, 'TEST:TV', '1h', '', { assumptions: tvAssumptions });
check(
  'Empty CSV => INCOMPLETE, INTERNAL_ONLY_NO_CSV, tradingViewVerified=false',
  emptyReport.status === 'INCOMPLETE' &&
    emptyReport.verificationScope === 'INTERNAL_ONLY_NO_CSV' &&
    emptyReport.tradingViewVerified === false,
  `status=${emptyReport.status}, scope=${emptyReport.verificationScope}`,
);

const zeroCsv = 'Trade #,Type,Signal,Date/Time,Price USD,Contracts,Profit USD,Profit %,Commission\n';
const zeroCsvReport = verifyAgainstTradingViewCsv(simpleStrat, tvPine, tvBars, 'TEST:TV', '1h', zeroCsv, { assumptions: tvAssumptions });
check(
  'Zero-trade header-only CSV => INCOMPLETE & tradingViewVerified=false',
  zeroCsvReport.status === 'INCOMPLETE' && zeroCsvReport.tradingViewVerified === false,
  `status=${zeroCsvReport.status}, parseErrors=${zeroCsvReport.parseErrors.join(';')}`,
);

const badCsvParsed = parseTradingViewTradesCsv('foo,bar,baz\n1,2,3');
check(
  'Malformed CSV reports parse errors and pairs 0 trades',
  badCsvParsed.rows.length === 0 && badCsvParsed.errors.length > 0,
  `rows=${badCsvParsed.rows.length}, errors=${badCsvParsed.errors.join(';')}`,
);

const h1 = computeDatasetHash(tvBars);
const mutatedBars = tvBars.map((b, i) => (i === 10 ? { ...b, close: b.close + 0.01 } : b));
const h2 = computeDatasetHash(mutatedBars);
check(
  'computeDatasetHash is deterministic and sensitive to single-bar edits',
  h1 === computeDatasetHash(tvBars) && h1 !== h2,
  `h1=${h1.slice(0, 12)}, h2=${h2.slice(0, 12)}`,
);

console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
if (failures.length > 0) {
  process.exit(1);
}
