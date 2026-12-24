import {
  sanitizeExtractedOutput,
  enrichRuleLedgerWithCanonicalAndPine,
  type ExtractedKnowledgeOutput,
} from '../server/geminiService';
import {
  buildCanonicalStrategyIR,
  DEFAULT_EXECUTION_ASSUMPTIONS,
} from '../src/lib/canonicalStrategyIR';
import {
  computeExecutionRestricted,
  normalizeTimeframe,
  normalizeTimeframeStrict,
  isSupportedTimeframe,
} from '../src/lib/strategyPersistence';
import { auditPineScriptAgainstIR } from '../server/pineAuditor';
import { generateCanonicalPineV6 } from '../server/pineInterpreter';
import type {
  ExecutableStrategyLogic,
  Timeframe,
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

function makeRawOutput(overrides: {
  name: string;
  timeframe: Timeframe | string;
  executable_logic: ExecutableStrategyLogic;
  risk_reward_ratio?: string;
}): ExtractedKnowledgeOutput {
  return {
    document: {
      title: overrides.name,
      summary: 'Source document with explicit operational trading rules and citations.',
      concepts: ['Supply and Demand', 'Session Range'],
      indicators: [],
      rulesSummary: 'Explicit rules directly derived from source text.',
    },
    strategy: {
      name: overrides.name,
      methodology: 'Pure Price Action Operational Rules',
      timeframe: overrides.timeframe as Timeframe,
      preferredSymbols: ['FX_IDC:EURUSD'],
      preferredSessions: ['london', 'new_york'],
      engineType: 'price_action',
      params: {
        fastPeriod: 12,
        slowPeriod: 26,
        rsiPeriod: 14,
        rsiOverbought: 70,
        rsiOversold: 30,
        stopLossAtrMult: 1.5,
        takeProfitRr: 2.5,
        riskPerTradePct: 1.0,
      },
      entryRules: ['Execute only when exact operational conditions align.'],
      exitRules: ['Exit per source-defined stop-loss and take-profit rules.'],
      description: 'Faithfully specified strategy fixture for Phase 3A.1 verification.',
      compilerSpec: {
        explicit_entry_rules: [
          {
            id: 'E1',
            description: 'Explicit entry condition per source.',
            source_citation: 'Doc Section 2.1',
            status: 'EXPLICIT',
          },
        ],
        explicit_exit_rules: [
          {
            id: 'X1',
            description: 'Explicit exit condition per source.',
            source_citation: 'Doc Section 3.1',
            status: 'EXPLICIT',
          },
        ],
        risk_management_rules: [
          {
            id: 'R1',
            description: 'Risk 1% per trade.',
            source_citation: 'Doc Section 3.2',
            status: 'EXPLICIT',
          },
        ],
        risk_reward_ratio: overrides.risk_reward_ratio ?? '1:2.5',
        unspecified_rules: [],
        golden_examples: [],
        visual_style: [],
        executable_logic: overrides.executable_logic,
      },
    },
  };
}

function toTradingStrategy(sanitized: ExtractedKnowledgeOutput, id: string): TradingStrategy {
  const now = new Date().toISOString();
  return {
    id,
    docId: `doc-${id}`,
    name: sanitized.strategy.name,
    sourceLabel: 'Phase 3A.1 Test Fixture',
    methodology: sanitized.strategy.methodology,
    timeframe: sanitized.strategy.timeframe,
    preferredSymbols: sanitized.strategy.preferredSymbols,
    preferredSessions: sanitized.strategy.preferredSessions,
    engineType: sanitized.strategy.engineType,
    params: sanitized.strategy.params,
    entryRules: sanitized.strategy.entryRules,
    exitRules: sanitized.strategy.exitRules,
    description: sanitized.strategy.description,
    compilerSpec: sanitized.strategy.compilerSpec,
    visualSpec: sanitized.strategy.visualSpec,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

const BASE_ASSUMPTIONS = {
  ...DEFAULT_EXECUTION_ASSUMPTIONS,
  fillMode: 'next_bar_open' as const,
  initialCapital: 100000,
  riskPerTradePct: 1.0,
};

console.log('=== PHASE 3A.1 — AI RULE PRESERVATION & METHODOLOGY INTEGRITY TESTS ===\n');

// ---------------------------------------------------------------------------
// TEST A: Supply & Demand operational parameters survive sanitizer -> canonical IR
// ---------------------------------------------------------------------------
console.log('--- TEST A: Supply & Demand Operational Parameter Preservation ---');
const rawSd = makeRawOutput({
  name: 'Pivot Base S&D Strategy',
  timeframe: '1h',
  risk_reward_ratio: '1:2.5',
  executable_logic: {
    direction: 'both',
    execution_mode: 'all_conditions',
    session_filter: ['london', 'new_york'],
    htf_timeframe: '4h',
    indicators: [],
    long_conditions: [
      {
        type: 'demand_zone_touch',
        label: 'Demand zone touch (pivot_base, len=5, impulse=1.5 ATR)',
        source_citation: 'Doc Page 2, Para 1',
        zone_source: 'pivot_base',
        pivot_len: 5,
        impulse_atr_mult: 1.5,
        touch_tolerance_atr: 0.15,
        zone_buffer_atr: 0.25,
      },
    ],
    short_conditions: [
      {
        type: 'supply_zone_touch',
        label: 'Supply zone touch (pivot_base, len=5, impulse=1.5 ATR)',
        source_citation: 'Doc Page 2, Para 2',
        zone_source: 'pivot_base',
        pivot_len: 5,
        impulse_atr_mult: 1.5,
        touch_tolerance_atr: 0.15,
        zone_buffer_atr: 0.25,
      },
    ],
    stop_loss_rule: {
      mode: 'zone_edge',
      value: 0.25,
      zone_source: 'pivot_base',
      zone_buffer_atr: 0.25,
      description: 'Stop placed 0.25 ATR beyond the pivot_base zone edge.',
      source_citation: 'Doc Page 3, SL Rule',
    },
    take_profit_rule: {
      mode: 'opposing_zone',
      value: 2.5,
      zone_source: 'pivot_base',
      description: 'Target opposing pivot_base zone with 2.5R floor.',
      source_citation: 'Doc Page 3, TP Rule',
    },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
  },
});

const sanSd = sanitizeExtractedOutput(rawSd, 'Pivot Base S&D Strategy');
const sdExec = sanSd.strategy.compilerSpec?.executable_logic;
const sdLong = sdExec?.long_conditions[0];
const sdShort = sdExec?.short_conditions[0];
const sdLedger = sanSd.strategy.compilerSpec?.rule_preservation_ledger;

check('A1: long zone_source preserved', sdLong?.zone_source === 'pivot_base');
check('A2: long pivot_len=5 preserved', sdLong?.pivot_len === 5);
check('A3: long impulse_atr_mult=1.5 preserved', sdLong?.impulse_atr_mult === 1.5);
check('A4: long touch_tolerance_atr=0.15 preserved', sdLong?.touch_tolerance_atr === 0.15);
check('A5: long zone_buffer_atr=0.25 preserved', sdLong?.zone_buffer_atr === 0.25);
check('A6: short operational params preserved', sdShort?.zone_source === 'pivot_base' && sdShort?.pivot_len === 5 && sdShort?.impulse_atr_mult === 1.5);
check('A7: zone_edge SL zone_source & zone_buffer_atr preserved', sdExec?.stop_loss_rule.zone_source === 'pivot_base' && sdExec?.stop_loss_rule.zone_buffer_atr === 0.25);
check('A8: opposing_zone TP zone_source & value preserved', sdExec?.take_profit_rule.zone_source === 'pivot_base' && sdExec?.take_profit_rule.value === 2.5);
check('A9: fidelity_status remains EXACT_COMPILED', sdExec?.fidelity_status === 'EXACT_COMPILED', `got ${sdExec?.fidelity_status}, missing=${JSON.stringify(sdExec?.missing_details)}`);
check('A10: ledger has zero blocking issues', sdLedger?.hasBlockingIssues === false && sdLedger.droppedCount === 0 && sdLedger.unsupportedCount === 0 && sdLedger.invalidCount === 0 && sdLedger.unresolvedCount === 0);

const sdStrat = toTradingStrategy(sanSd, 'test-sd-3a1');
const sdIr = buildCanonicalStrategyIR(sdStrat, { assumptions: BASE_ASSUMPTIONS });
check('A11: canonical IR compiles cleanly (not BLOCKED)', sdIr.blocked === false, `reasons=${JSON.stringify(sdIr.blockedReasons)}`);
check('A12: canonical IR retains SL zone_source & zone_buffer_atr', sdIr.stopLoss.zone_source === 'pivot_base' && sdIr.stopLoss.zone_buffer_atr === 0.25);
check('A13: canonical IR retains TP zone_source', sdIr.takeProfit.zone_source === 'pivot_base');
check('A14: computeExecutionRestricted is false for clean S&D strategy', computeExecutionRestricted(sdStrat) === false);

// ---------------------------------------------------------------------------
// TEST B: Session-based strategy preservation
// ---------------------------------------------------------------------------
console.log('\n--- TEST B: Session-Based Strategy Preservation ---');
const rawSess = makeRawOutput({
  name: 'Asian Range Sweep UTC',
  timeframe: '15m',
  risk_reward_ratio: '1:2.0',
  executable_logic: {
    direction: 'both',
    execution_mode: 'all_conditions',
    session_filter: ['london'],
    indicators: [],
    long_conditions: [
      {
        type: 'session_low_sweep',
        label: 'Sweep of 0000-0600 UTC Asian low',
        source_citation: 'Video 05:10',
        session_window: '0000-0600',
        session_tz: 'UTC',
      },
    ],
    short_conditions: [
      {
        type: 'session_range_break_down',
        label: 'Breakdown below 0000-0600 UTC Asian range',
        source_citation: 'Video 06:40',
        session_window: '0000-0600',
        session_tz: 'UTC',
      },
    ],
    stop_loss_rule: {
      mode: 'sweep_wick',
      value: 0.2,
      description: 'Stop 0.2 ATR beyond sweep wick.',
      source_citation: 'Video 07:15',
    },
    take_profit_rule: {
      mode: 'session_extreme',
      value: 2.0,
      session_window: '0000-0600',
      session_tz: 'UTC',
      description: 'Target opposing Asian session extreme with 2R floor.',
      source_citation: 'Video 07:45',
    },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
  },
});

const sanSess = sanitizeExtractedOutput(rawSess, 'Asian Range Sweep UTC');
const sessExec = sanSess.strategy.compilerSpec?.executable_logic;
const sessLedger = sanSess.strategy.compilerSpec?.rule_preservation_ledger;

check('B1: long condition session_window & session_tz preserved', sessExec?.long_conditions[0]?.session_window === '0000-0600' && sessExec?.long_conditions[0]?.session_tz === 'UTC');
check('B2: short condition session_window & session_tz preserved', sessExec?.short_conditions[0]?.session_window === '0000-0600' && sessExec?.short_conditions[0]?.session_tz === 'UTC');
check('B3: take_profit session_window & session_tz preserved', sessExec?.take_profit_rule.session_window === '0000-0600' && sessExec?.take_profit_rule.session_tz === 'UTC');
check('B4: session fidelity_status EXACT_COMPILED & zero ledger blockers', sessExec?.fidelity_status === 'EXACT_COMPILED' && sessLedger?.hasBlockingIssues === false);

const sessStrat = toTradingStrategy(sanSess, 'test-sess-3a1');
const sessIr = buildCanonicalStrategyIR(sessStrat, { assumptions: BASE_ASSUMPTIONS });
check('B5: session canonical IR compiles cleanly', sessIr.blocked === false, `reasons=${JSON.stringify(sessIr.blockedReasons)}`);
check('B6: session canonical IR retains TP session_window & session_tz', sessIr.takeProfit.session_window === '0000-0600' && sessIr.takeProfit.session_tz === 'UTC');

// ---------------------------------------------------------------------------
// TEST C: Timeframe Integrity
// ---------------------------------------------------------------------------
console.log('\n--- TEST C: Timeframe Integrity ---');
const tfCases: Array<[string, Timeframe]> = [
  ['1m', '1m'],
  ['1M', '1M'],
  ['3m', '3m'],
  ['3M', '3M'],
  ['6M', '6M'],
  ['12M', '12M'],
  ['4H', '4h'],
  ['D', '1d'],
  ['1w', '1w'],
];

for (const [input, expected] of tfCases) {
  const actual = normalizeTimeframe(input);
  const strict = normalizeTimeframeStrict(input);
  check(`C: normalizeTimeframe("${input}") === "${expected}"`, actual === expected && strict.timeframe === expected, `got ${actual}`);
}

const badTf = normalizeTimeframeStrict('99x');
check('C10: normalizeTimeframeStrict("99x") returns null/unsupported (no silent rewrite)', badTf.timeframe === null && badTf.status === 'unsupported');
check('C11: isSupportedTimeframe rejects "99x" and accepts "1M" & "1w"', !isSupportedTimeframe('99x') && isSupportedTimeframe('1M') && isSupportedTimeframe('1w'));

// Weekly condition tf: '1w' survives sanitizer
const rawWeekly = makeRawOutput({
  name: 'Weekly Trend Confirmation',
  timeframe: '1d',
  executable_logic: {
    direction: 'long_only',
    execution_mode: 'all_conditions',
    session_filter: ['london'],
    htf_timeframe: '1w',
    indicators: [],
    long_conditions: [
      {
        type: 'trend_structure_bull',
        label: 'Weekly bullish trend structure',
        source_citation: 'Doc Page 1',
        tf: '1w',
      },
    ],
    short_conditions: [],
    stop_loss_rule: { mode: 'atr_multiple', value: 1.5, description: '1.5 ATR stop', source_citation: 'Doc Page 2' },
    take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R target', source_citation: 'Doc Page 2' },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
  },
});
const sanWeekly = sanitizeExtractedOutput(rawWeekly, 'Weekly Trend Confirmation');
check('C12: per-condition tf="1w" survives sanitizer unchanged', sanWeekly.strategy.compilerSpec?.executable_logic?.long_conditions[0]?.tf === '1w');

// Monthly strategy timeframe '1M' survives sanitizeExtractedOutput without collapsing to '1m'
const rawMonthly = makeRawOutput({
  name: 'Monthly Structure',
  timeframe: '1M',
  executable_logic: {
    direction: 'long_only',
    execution_mode: 'all_conditions',
    session_filter: ['new_york'],
    indicators: [],
    long_conditions: [{ type: 'bos_bull', label: 'Monthly BOS', source_citation: 'Doc Page 1' }],
    short_conditions: [],
    stop_loss_rule: { mode: 'atr_multiple', value: 1.5, description: '1.5 ATR stop', source_citation: 'Doc Page 2' },
    take_profit_rule: { mode: 'fixed_rr', value: 2.0, description: '2R target', source_citation: 'Doc Page 2' },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
  },
});
const sanMonthly = sanitizeExtractedOutput(rawMonthly, 'Monthly Structure');
check('C13: strategy timeframe "1M" survives sanitizeExtractedOutput as "1M"', sanMonthly.strategy.timeframe === '1M');

// ---------------------------------------------------------------------------
// TEST D: Unsupported, Invalid, and Unresolved Rule Handling
// ---------------------------------------------------------------------------
console.log('\n--- TEST D: Unsupported / Invalid / Unresolved Rule Handling ---');
const rawBad = makeRawOutput({
  name: 'Flawed Source Strategy',
  timeframe: '7x', // unsupported strategy TF
  risk_reward_ratio: '1:2.0',
  executable_logic: {
    direction: 'both',
    execution_mode: 'all_conditions',
    session_filter: ['london'],
    indicators: [
      { type: 'unknown_magic_osc' as any, period: 14, source_citation: 'Video 01:20' },
    ],
    long_conditions: [
      { type: 'mystery_whale_divergence' as any, label: 'Unknown signal', source_citation: 'Video 02:10' },
      {
        type: 'session_low_sweep',
        label: 'Bad session window & timezone',
        source_citation: 'Video 03:00',
        session_window: '2599-0000',
        session_tz: 'Mars/Olympus',
      },
      {
        type: 'demand_zone_touch',
        label: 'Missing impulse_atr_mult',
        source_citation: 'Video 04:00',
        zone_source: 'pivot_base',
        pivot_len: 5,
        // impulse_atr_mult intentionally omitted!
      },
    ],
    short_conditions: [],
    stop_loss_rule: {
      mode: 'moon_phase_stop' as any,
      value: -2,
      description: 'Unsupported SL mode',
      source_citation: 'Video 05:00',
    },
    take_profit_rule: {
      mode: 'fixed_rr',
      value: 2.0,
      description: '2R target',
      source_citation: 'Video 05:15',
    },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
  },
});

const sanBad = sanitizeExtractedOutput(rawBad, 'Flawed Source Strategy');
const badExec = sanBad.strategy.compilerSpec?.executable_logic;
const badLedger = sanBad.strategy.compilerSpec?.rule_preservation_ledger;
const badStrat = toTradingStrategy(sanBad, 'test-bad-3a1');

check('D1: fidelity_status downgraded to PARTIAL_RULES_NEED_CLARIFICATION', badExec?.fidelity_status === 'PARTIAL_RULES_NEED_CLARIFICATION');
check('D2: ledger hasBlockingIssues === true', badLedger?.hasBlockingIssues === true);
check('D3: ledger counts unsupported rules (TF + indicator + condition + SL mode)', (badLedger?.unsupportedCount ?? 0) >= 4, `unsupportedCount=${badLedger?.unsupportedCount}`);
check('D4: ledger counts invalid rules (session_window + session_tz)', (badLedger?.invalidCount ?? 0) >= 2, `invalidCount=${badLedger?.invalidCount}`);
check('D5: ledger counts unresolved rules (missing impulse_atr_mult)', (badLedger?.unresolvedCount ?? 0) >= 1, `unresolvedCount=${badLedger?.unresolvedCount}`);
check('D6: missing_details contains explicit reasons', (badExec?.missing_details.length ?? 0) >= 5, `count=${badExec?.missing_details.length}`);
check('D7: unsupported strategy TF marks parameter_origins.timeframe unresolved', sanBad.strategy.compilerSpec?.parameter_origins?.timeframe === 'unresolved');
check('D8: computeExecutionRestricted blocks execution', computeExecutionRestricted(badStrat) === true);
const badIds = (badLedger?.entries ?? []).map((e) => e.ruleId);
check('D9: all ledger ruleIds are strictly unique', new Set(badIds).size === badIds.length, `dupes=${JSON.stringify(badIds.filter((id, i) => badIds.indexOf(id) !== i))}`);

// ---------------------------------------------------------------------------
// TEST E: Source-to-Pine Consistency + Ledger Enrichment
// ---------------------------------------------------------------------------
console.log('\n--- TEST E: Source-to-Pine Consistency ---');
const sdPine = generateCanonicalPineV6(sdStrat, BASE_ASSUMPTIONS).pineCode;
const sdAudit = auditPineScriptAgainstIR(sdPine, sdIr);
check('E1: S&D Pine v6 passes audit against canonical IR', sdAudit.passed, `errors=${JSON.stringify(sdAudit.checks.filter((c) => !c.passed))}`);
check('E2: S&D Pine v6 emits pivot_len/impulse_atr_mult tracker token (sd_5_1_5)', sdPine.includes('sd_5_1_5'));
check('E3: S&D Pine v6 contains zone_edge SL and opposing_zone TP logic', sdPine.includes('zone_edge') && sdPine.includes('opposing_zone'));

const sessPine = generateCanonicalPineV6(sessStrat, BASE_ASSUMPTIONS).pineCode;
const sessAudit = auditPineScriptAgainstIR(sessPine, sessIr);
check('E4: Session Pine v6 passes audit against canonical IR', sessAudit.passed, `errors=${JSON.stringify(sessAudit.checks.filter((c) => !c.passed))}`);
check('E5: Session Pine v6 emits session window tracker (sr_0000_0600 & 0000-0600 & UTC)', sessPine.includes('sr_0000_0600') && sessPine.includes('0000-0600') && sessPine.includes('UTC'));

const enrichedSdLedger = enrichRuleLedgerWithCanonicalAndPine(sdLedger!, sdIr, sdPine);
const sdEntryWithPine = enrichedSdLedger.entries.find((e) => e.ruleId === 'long_cond[0]');
check('E6: enriched S&D ledger links canonical & Pine representations', Boolean(sdEntryWithPine?.canonicalRepresentation && sdEntryWithPine?.pineRepresentation), JSON.stringify(sdEntryWithPine));

// Print concise Before-and-After Ledger Summary
console.log('\n--- BEFORE vs AFTER RULE PRESERVATION LEDGER (S&D FIXTURE) ---');
console.log('BEFORE FIX: sanitizeExecutableLogic() stripped zone_source, pivot_len, impulse_atr_mult, touch_tolerance_atr, zone_buffer_atr, tf="1w" -> 0 preserved Phase 2B.1 fields, 0 ledger entries.');
console.log(`AFTER FIX:  totalRules=${enrichedSdLedger.totalRules}, preserved=${enrichedSdLedger.preservedCount}, normalized=${enrichedSdLedger.normalizedCount}, unsupported=${enrichedSdLedger.unsupportedCount}, unresolved=${enrichedSdLedger.unresolvedCount}, invalid=${enrichedSdLedger.invalidCount}, dropped=${enrichedSdLedger.droppedCount}, hasBlockingIssues=${enrichedSdLedger.hasBlockingIssues}`);
for (const e of enrichedSdLedger.entries) {
  console.log(`  [${e.status}] ${e.ruleId} | orig=${JSON.stringify(e.originalValue)} -> san=${JSON.stringify(e.sanitizedValue)}${e.canonicalRepresentation ? ` | ir=${e.canonicalRepresentation}` : ''}${e.pineRepresentation ? ` | pine=${e.pineRepresentation}` : ''}`);
}

console.log('\n--- FLAWED FIXTURE LEDGER (TEST D) ---');
for (const e of badLedger!.entries) {
  console.log(`  [${e.status}] ${e.ruleId} | orig=${JSON.stringify(e.originalValue)} -> san=${JSON.stringify(e.sanitizedValue)}${e.reason ? ` | reason=${e.reason}` : ''}`);
}

console.log(`\n=== RESULT: ${passed} passed, ${failed} failed ===`);
if (failures.length > 0) {
  console.error('\nFailures:');
  for (const f of failures) console.error(f);
  process.exit(1);
}
