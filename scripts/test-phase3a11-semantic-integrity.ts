import {
  sanitizeExtractedOutput,
  type ExtractedKnowledgeOutput,
} from '../server/geminiService';
import {
  buildCanonicalStrategyIR,
  DEFAULT_EXECUTION_ASSUMPTIONS,
} from '../src/lib/canonicalStrategyIR';
import {
  classifySemanticGap,
  computeExecutionRestricted,
  evaluateSemanticCompleteness,
} from '../src/lib/strategyPersistence';
import { auditPineScriptAgainstIR } from '../server/pineAuditor';
import { generateCanonicalPineV6 } from '../server/pineInterpreter';
import type { TradingStrategy } from '../src/types/trading';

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

function makeCleanSessionOutput(opts?: {
  missing_details?: string[];
  unresolved_gaps?: string[];
  unspecified_rules?: string[];
  operational_definitions?: NonNullable<ExtractedKnowledgeOutput['strategy']['compilerSpec']>['operational_definitions'];
}): ExtractedKnowledgeOutput {
  return {
    document: {
      title: 'Asian Range Sweep UTC',
      summary: 'Pure price action Asian range sweep strategy with explicit session bounds.',
      concepts: ['Liquidity Sweep', 'Session Range'],
      indicators: [],
      rulesSummary: 'Sweep 0000-0600 UTC extreme during London; SL sweep_wick 0.25 ATR; TP session_extreme min 2R.',
    },
    strategy: {
      name: 'Asian Range Sweep UTC',
      methodology: 'Pure Price Action Asian Range Sweep',
      timeframe: '15m',
      preferredSymbols: ['FX_IDC:EURUSD'],
      preferredSessions: ['london'],
      engineType: 'price_action',
      params: {
        fastPeriod: 12,
        slowPeriod: 26,
        rsiPeriod: 14,
        rsiOverbought: 70,
        rsiOversold: 30,
        stopLossAtrMult: 1.5,
        takeProfitRr: 2.0,
        riskPerTradePct: 1.0,
      },
      entryRules: ['Sweep 0000-0600 UTC Asian extreme during London session.'],
      exitRules: ['SL 0.25 ATR beyond sweep wick; TP opposing session extreme with 2R floor.'],
      description: 'Complete session sweep ruleset.',
      compilerSpec: {
        explicit_entry_rules: [
          {
            id: 'E1',
            description: 'Long sweep of 0000-0600 UTC Asian low during London.',
            source_citation: 'Page 2, Para 1',
            status: 'EXPLICIT',
          },
        ],
        explicit_exit_rules: [
          {
            id: 'X1',
            description: 'Target opposing Asian session extreme with 2.0R floor.',
            source_citation: 'Page 3, Para 2',
            status: 'EXPLICIT',
          },
        ],
        risk_management_rules: [
          {
            id: 'R1',
            description: 'Stop 0.25 ATR beyond sweep wick.',
            source_citation: 'Page 3, Para 1',
            status: 'EXPLICIT',
          },
        ],
        risk_reward_ratio: '1:2.0',
        unspecified_rules: opts?.unspecified_rules ?? [],
        golden_examples: [],
        visual_style: [],
        executable_logic: {
          direction: 'both',
          execution_mode: 'all_conditions',
          session_filter: ['london'],
          htf_timeframe: '4h',
          indicators: [],
          long_conditions: [
            {
              type: 'session_low_sweep',
              label: 'Asian Session Low Sweep (00:00-06:00 UTC)',
              source_citation: 'Page 2, Para 1',
              session: 'london',
              session_window: '0000-0600',
              session_tz: 'UTC',
            },
          ],
          short_conditions: [
            {
              type: 'session_high_sweep',
              label: 'Asian Session High Sweep (00:00-06:00 UTC)',
              source_citation: 'Page 2, Para 2',
              session: 'london',
              session_window: '0000-0600',
              session_tz: 'UTC',
            },
          ],
          stop_loss_rule: {
            mode: 'sweep_wick',
            value: 0.25,
            description: 'Stop 0.25 ATR beyond sweep wick.',
            source_citation: 'Page 3, Para 1',
          },
          take_profit_rule: {
            mode: 'session_extreme',
            value: 2.0,
            session_window: '0000-0600',
            session_tz: 'UTC',
            description: 'Target opposing 0000-0600 UTC session extreme with 2R floor.',
            source_citation: 'Page 3, Para 2',
          },
          fidelity_status: 'EXACT_COMPILED',
          missing_details: opts?.missing_details ?? [],
        },
        operational_definitions: opts?.operational_definitions ?? [],
        implementation_spec: opts?.unresolved_gaps
          ? {
              strategy_identification: 'Asian Range Sweep',
              market_conditions: 'London session',
              market_structure: 'Session range',
              liquidity: 'Asian high/low',
              confirmation: 'Sweep',
              entry_conditions: 'Session sweep',
              risk_management: 'sweep_wick SL / session_extreme TP',
              trade_invalidation: 'Invalidated if SL hit',
              chart_representation: 'Session box',
              backtesting_conditions: 'Causal',
              unresolved_gaps: opts.unresolved_gaps,
              approval_status: 'DRAFT_PENDING_APPROVAL',
              revision_number: 1,
              revision_notes: [],
            }
          : undefined,
      },
    },
  };
}

function toStrategy(san: ExtractedKnowledgeOutput, id: string): TradingStrategy {
  const now = new Date().toISOString();
  return {
    id,
    docId: `doc-${id}`,
    name: san.strategy.name,
    sourceLabel: 'Phase 3A.1.1 Semantic Integrity Suite',
    methodology: san.strategy.methodology,
    timeframe: san.strategy.timeframe,
    preferredSymbols: san.strategy.preferredSymbols,
    preferredSessions: san.strategy.preferredSessions,
    engineType: san.strategy.engineType,
    params: san.strategy.params,
    entryRules: san.strategy.entryRules,
    exitRules: san.strategy.exitRules,
    description: san.strategy.description,
    compilerSpec: san.strategy.compilerSpec,
    visualSpec: san.strategy.visualSpec,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

console.log('=== PHASE 3A.1.1 — SEMANTIC COMPLETENESS & EXECUTION ELIGIBILITY TESTS ===\n');

// 1. Exact reproduction of the 7 live desk-sop-v2.4 gaps caught in Phase 3A.1
const liveGaps = [
  'Supply/Demand zone methodology mentioned in title is omitted from document body.',
  '4h contextual reference rule has no explicit bullish/bearish filter formula.',
  'ATR lookback period for the 0.25 ATR stop loss buffer is not specified.',
  'Sweep confirmation granularity (wick breach only vs. candle close back inside range) is not specified.',
  "No explicit blackout minute window for 'major central bank news spikes'.",
  'No visual chart styling specs (colors, line styles, labels, markers) or golden trade examples provided.',
  'No explicit rule for maximum trades per day or forced exit at London session close.',
];

const sanLiveReplay = sanitizeExtractedOutput(
  makeCleanSessionOutput({ missing_details: liveGaps }),
  'Asian Range Sweep UTC',
);
const liveReplayStrat = toStrategy(sanLiveReplay, 'sem-live-replay');
const liveSem = sanLiveReplay.strategy.compilerSpec?.semantic_completeness;

check('S1: title-only S&D note classified as contextual_observation (non-blocking)',
  classifySemanticGap(liveGaps[0], 'missing_details', 0).category === 'contextual_observation' &&
  !classifySemanticGap(liveGaps[0], 'missing_details', 0).blocksExecution);
check('S2: missing 4h filter formula classified as execution_critical / directional_bias_htf',
  classifySemanticGap(liveGaps[1], 'missing_details', 1).category === 'execution_critical' &&
  classifySemanticGap(liveGaps[1], 'missing_details', 1).domain === 'directional_bias_htf');
check('S3: unspecified ATR lookback classified as execution_critical / stop_loss_atr',
  classifySemanticGap(liveGaps[2], 'missing_details', 2).category === 'execution_critical' &&
  classifySemanticGap(liveGaps[2], 'missing_details', 2).domain === 'stop_loss_atr');
check('S4: unclear sweep confirmation granularity classified as execution_critical / liquidity_sweep',
  classifySemanticGap(liveGaps[3], 'missing_details', 3).category === 'execution_critical' &&
  classifySemanticGap(liveGaps[3], 'missing_details', 3).domain === 'liquidity_sweep');
check('S5: unspecified news blackout window classified as execution_critical / news_session_blackout',
  classifySemanticGap(liveGaps[4], 'missing_details', 4).category === 'execution_critical' &&
  classifySemanticGap(liveGaps[4], 'missing_details', 4).domain === 'news_session_blackout');
check('S6: missing visual styling specs classified as optional_visual_preference (non-blocking)',
  classifySemanticGap(liveGaps[5], 'missing_details', 5).category === 'optional_visual_preference' &&
  !classifySemanticGap(liveGaps[5], 'missing_details', 5).blocksExecution);
check('S7: mixed sentence with forced exit at session close stays execution_critical (take_profit)',
  classifySemanticGap(liveGaps[6], 'missing_details', 6).category === 'execution_critical' &&
  classifySemanticGap(liveGaps[6], 'missing_details', 6).domain === 'take_profit');
check('S8: live replay totals match (5 execution_critical, 1 contextual, 1 optional_visual)',
  liveSem?.executionCriticalCount === 5 &&
  liveSem.contextualCount === 1 &&
  liveSem.optionalVisualCount === 1,
  JSON.stringify({ ec: liveSem?.executionCriticalCount, ctx: liveSem?.contextualCount, vis: liveSem?.optionalVisualCount }));
check('S9: live replay downgraded to PARTIAL_RULES_NEED_CLARIFICATION',
  sanLiveReplay.strategy.compilerSpec?.executable_logic?.fidelity_status === 'PARTIAL_RULES_NEED_CLARIFICATION');
check('S10: live replay rule_preservation_ledger records unresolved semantic_gap entries and hasBlockingIssues=true',
  sanLiveReplay.strategy.compilerSpec?.rule_preservation_ledger?.hasBlockingIssues === true &&
  (sanLiveReplay.strategy.compilerSpec?.rule_preservation_ledger?.unresolvedCount ?? 0) >= 5);
check('S11: live replay computeExecutionRestricted === true (was FALSE in Phase 3A.1!)',
  computeExecutionRestricted(liveReplayStrat) === true);

// 2. Mandatory HTF filter missing alone MUST block execution
const sanHtf = sanitizeExtractedOutput(
  makeCleanSessionOutput({
    unresolved_gaps: ['4H directional bias alignment filter formula is not specified in source.'],
  }),
  'HTF Gap Strategy',
);
check('S12: unresolved mandatory HTF filter blocks execution',
  computeExecutionRestricted(toStrategy(sanHtf, 'sem-htf')) === true &&
  sanHtf.strategy.compilerSpec?.executable_logic?.fidelity_status === 'PARTIAL_RULES_NEED_CLARIFICATION');

// 3. Optional visual preference alone MUST NOT block execution
const sanVisOnly = sanitizeExtractedOutput(
  makeCleanSessionOutput({
    missing_details: ['No hex colors, dashed line styles, or marker shapes were specified for session box drawing.'],
  }),
  'Visual Optional Strategy',
);
const visStrat = toStrategy(sanVisOnly, 'sem-vis');
check('S13: optional visual preference alone does NOT block execution',
  computeExecutionRestricted(visStrat) === false &&
  sanVisOnly.strategy.compilerSpec?.semantic_completeness?.hasExecutionCriticalGaps === false &&
  sanVisOnly.strategy.compilerSpec?.executable_logic?.fidelity_status === 'EXACT_COMPILED');

// 4. Contextual observation alone MUST NOT block execution
const sanCtxOnly = sanitizeExtractedOutput(
  makeCleanSessionOutput({
    missing_details: ['Educational disclaimer and author bio omitted from extracted summary.'],
  }),
  'Context Only Strategy',
);
check('S14: contextual observation alone does NOT block execution',
  computeExecutionRestricted(toStrategy(sanCtxOnly, 'sem-ctx')) === false);

// 5. User-configurable workspace param alone MUST NOT block execution
const sanCfgOnly = sanitizeExtractedOutput(
  makeCleanSessionOutput({
    missing_details: ['Broker commission and slippage assumptions are not specified; use workspace settings.'],
  }),
  'User Config Strategy',
);
check('S15: user-configurable parameter alone does NOT block execution',
  computeExecutionRestricted(toStrategy(sanCfgOnly, 'sem-cfg')) === false);

// 6. GAP_UNSPECIFIED operational definition MUST block execution
const sanOpGap = sanitizeExtractedOutput(
  makeCleanSessionOutput({
    operational_definitions: [
      {
        concept: 'CE (Consequent Encroachment)',
        operational_definition: 'Mentioned as entry level without numeric definition.',
        source_citation: 'Video 04:12',
        status: 'GAP_UNSPECIFIED',
      },
    ],
  }),
  'Op Def Gap Strategy',
);
check('S16: GAP_UNSPECIFIED operational definition blocks execution',
  computeExecutionRestricted(toStrategy(sanOpGap, 'sem-opgap')) === true &&
  sanOpGap.strategy.compilerSpec?.semantic_completeness?.executionCriticalCount === 1);

// 7. Fail-safe on unknown/ambiguous gap wording
const unknownGap = classifySemanticGap('Some weird unspecified condition from section 9.', 'missing_details', 0);
check('S17: unclassified gap fails safe to execution_critical',
  unknownGap.category === 'execution_critical' && unknownGap.blocksExecution === true);

// 8. Legacy strategy without stored semantic_completeness is STILL gated on the fly
const legacyStrat = toStrategy(makeCleanSessionOutput({ missing_details: ['ATR lookback period not specified.'] }), 'sem-legacy');
delete legacyStrat.compilerSpec!.semantic_completeness;
check('S18: legacy strategy lacking semantic_completeness is still blocked on the fly',
  evaluateSemanticCompleteness(legacyStrat.compilerSpec).hasExecutionCriticalGaps === true &&
  computeExecutionRestricted(legacyStrat) === true);

// 9. Clean strategy with only optional visual preference still compiles to IR + audited Pine v6
const visIr = buildCanonicalStrategyIR(visStrat, {
  assumptions: { ...DEFAULT_EXECUTION_ASSUMPTIONS, fillMode: 'next_bar_open', initialCapital: 100000, riskPerTradePct: 1.0 },
});
const visPine = generateCanonicalPineV6(visStrat, {
  ...DEFAULT_EXECUTION_ASSUMPTIONS,
  fillMode: 'next_bar_open',
  initialCapital: 100000,
  riskPerTradePct: 1.0,
}).pineCode;
const visAudit = auditPineScriptAgainstIR(visPine, visIr);
check('S19: clean strategy with optional visual note compiles IR cleanly and passes Pine audit',
  visIr.blocked === false && visAudit.passed === true && computeExecutionRestricted(visStrat) === false);

// 10. Every assessment includes an explicit justification
check('S20: all semantic gap assessments include non-empty justifications',
  (liveSem?.assessments ?? []).every((a) => typeof a.justification === 'string' && a.justification.length > 10));

console.log('\n--- BEFORE vs AFTER EXECUTION ELIGIBILITY (desk-sop-v2.4-asian-sweep.md gaps) ---');
console.log('BEFORE (Phase 3A.1): fidelity_status=EXACT_COMPILED, ledger.hasBlockingIssues=false, executionRestricted=false');
console.log(`AFTER  (Phase 3A.1.1): fidelity_status=${sanLiveReplay.strategy.compilerSpec?.executable_logic?.fidelity_status}, ledger.hasBlockingIssues=${sanLiveReplay.strategy.compilerSpec?.rule_preservation_ledger?.hasBlockingIssues}, executionRestricted=${computeExecutionRestricted(liveReplayStrat)}`);
for (const a of liveSem?.assessments ?? []) {
  console.log(`  [${a.category} | blocks=${a.blocksExecution} | domain=${a.domain}] ${a.text}`);
  console.log(`     -> ${a.justification}`);
}

console.log(`\n=== RESULT: ${passed} passed, ${failed} failed ===`);
if (failures.length > 0) {
  console.error('\nFailures:');
  for (const f of failures) console.error(f);
  process.exit(1);
}
