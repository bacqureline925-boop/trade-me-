import {
  buildCanonicalStrategyIR,
} from '../src/lib/canonicalStrategyIR';
import { makeDeterministicTraderId } from '../src/lib/strategyPersistence';
import {
  classifyRequestIntent,
  invocationsToAgentTrace,
  resolveTermDefinitionForTrader,
  runCodeAuditorAgent,
  type AgentModelAdapter,
  type ModelInvocationRequest,
  type ModelInvocationResponse,
} from '../server/phase2cAgents';
import {
  cancelWorkflowRun,
  executeSequentialWorkflowPipeline,
  resetWorkflowRegistriesForTests,
  resumeWorkflowRun,
  runSimpleConversationalTurn,
  runTraderMethodologyQaTurn,
} from '../server/workflowManager';
import type {
  ExecutableStrategyLogic,
  OHLCVBar,
  TraderMethodologyProfile,
  TradingSettings,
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

const BASE_TS = Math.floor(Date.UTC(2026, 0, 5, 0, 0, 0) / 1000);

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

function makeTrendingBars(count = 90): OHLCVBar[] {
  const bars: OHLCVBar[] = [];
  let price = 1.1;
  for (let i = 0; i < count; i++) {
    const delta = i % 7 === 0 ? -0.0018 : 0.0008;
    const o = price;
    const c = price + delta;
    const h = Math.max(o, c) + 0.0009;
    const l = Math.min(o, c) - 0.0009;
    bars.push(makeBar(i, o, h, l, c));
    price = c;
  }
  return bars;
}

const BASE_SETTINGS: TradingSettings = {
  maxTradesPerDay: 4,
  tradingFrequency: 'intraday',
  allowedMarkets: ['forex', 'crypto', 'stocks', 'futures'],
  allowedSymbols: [],
  region: 'America/New_York',
  timezone: 'America/New_York',
  activeSessions: ['london', 'new_york'],
  enforceSessionSchedule: false,
  riskPerTradePct: 1.0,
};

function makeExec(partial?: Partial<ExecutableStrategyLogic>): ExecutableStrategyLogic {
  return {
    direction: 'both',
    execution_mode: 'all_conditions',
    session_filter: [],
    indicators: [{ type: 'ema', period: 14, label: 'EMA 14', source_citation: 'Lecture 01 (04:00)' }],
    long_conditions: [
      {
        type: 'ema_cross_up',
        label: 'Fast EMA 9 crosses above Slow EMA 21',
        source_citation: 'Lecture 01 (04:12)',
        fast: 9,
        slow: 21,
      },
    ],
    short_conditions: [
      {
        type: 'ema_cross_down',
        label: 'Fast EMA 9 crosses below Slow EMA 21',
        source_citation: 'Lecture 01 (06:40)',
        fast: 9,
        slow: 21,
      },
    ],
    stop_loss_rule: {
      mode: 'fixed_pct',
      value: 0.5,
      description: '0.5% fixed stop loss',
      source_citation: 'Lecture 01 (08:15)',
    },
    take_profit_rule: {
      mode: 'fixed_rr',
      value: 2.0,
      description: '1:2 risk-to-reward take profit',
      source_citation: 'Lecture 01 (08:45)',
    },
    fidelity_status: 'EXACT_COMPILED',
    missing_details: [],
    ...partial,
  };
}

function makeStrategy(
  id: string,
  name: string,
  exec: ExecutableStrategyLogic,
  overrides?: Partial<TradingStrategy>,
): TradingStrategy {
  return {
    id,
    ownerId: 'user-2c',
    docId: 'doc-2c',
    name,
    sourceLabel: 'Phase 2C Verification Course',
    methodology: 'Systematic Price & Moving Average Methodology',
    timeframe: '1h',
    preferredSymbols: ['FX_IDC:EURUSD'],
    preferredSessions: [],
    engineType: 'ema_crossover',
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
    strategyVersion: 1,
    traderId: makeDeterministicTraderId('user-2c', 'Trader Alpha'),
    traderName: 'Trader Alpha',
    sourceId: 'src-2c',
    compilerSpec: {
      learning_stage: '03_IMPLEMENTED',
      explicit_entry_rules: exec.long_conditions.map((c, idx) => ({
        id: `e-${idx + 1}`,
        description: c.label,
        source_citation: c.source_citation,
        status: 'EXPLICIT',
      })),
      explicit_exit_rules: [],
      risk_management_rules: [
        {
          id: 'rm-1',
          description: exec.stop_loss_rule.description,
          source_citation: exec.stop_loss_rule.source_citation,
          status: 'EXPLICIT',
        },
        {
          id: 'rm-2',
          description: exec.take_profit_rule.description,
          source_citation: exec.take_profit_rule.source_citation,
          status: 'EXPLICIT',
        },
      ],
      unspecified_rules: [],
      golden_examples: [],
      visual_style: [],
      operational_definitions: [
        {
          concept: 'EMA Cross Entry',
          operational_definition: 'Fast EMA 9 closes above Slow EMA 21 on 1H bar close.',
          source_citation: 'Lecture 01 (04:12)',
          status: 'DEFINED',
        },
      ],
      evidence_profile: {
        access_level: 'document_full',
        is_complete: true,
        has_transcript: true,
        transcript_chars: 5200,
        has_storyboard: false,
        frame_count: 0,
        keyframe_count: 0,
        has_chapters: true,
        has_user_notes: false,
        citation_coverage_pct: 100,
        timestamp_citations_found: 4,
        limitations: [],
        verification_note: 'Complete source verification fixture.',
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

function makeMockAdapter(options?: {
  onInvoke?: (req: ModelInvocationRequest) => Promise<ModelInvocationResponse | null> | ModelInvocationResponse | null;
  forceValidatorApprove?: boolean;
  forceAuditorApprove?: boolean;
}) {
  const calls: Array<{ stage: string; agentId: string; input: string }> = [];

  const adapter: AgentModelAdapter = {
    async invokeStructured(req: ModelInvocationRequest): Promise<ModelInvocationResponse> {
      calls.push({ stage: req.stage, agentId: req.agentId, input: req.input });

      if (options?.onInvoke) {
        const custom = await options.onInvoke(req);
        if (custom) return custom;
      }

      const usage = {
        promptTokens: 120,
        outputTokens: 80,
        thoughtTokens: 15,
        totalTokens: 215,
        estimated: false,
      };

      if (req.stage === '00') {
        return {
          text: JSON.stringify({
            reply: 'The London forex session runs from 08:00 to 16:00 UTC and typically provides elevated liquidity.',
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-00-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '01') {
        return {
          text: JSON.stringify({
            verbatimRules: [
              { text: 'Enter long when EMA 9 crosses above EMA 21', citation: 'Notes line 1' },
            ],
            extractedTerms: ['EMA Crossover'],
            limitations: [],
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-01-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '02') {
        if (req.input.includes('"isolatedScope"')) {
          const parsedInput = JSON.parse(req.input) as {
            isolatedScope: { foundInTargetTrader: boolean };
          };
          return {
            text: JSON.stringify({
              reply: parsedInput.isolatedScope.foundInTargetTrader
                ? 'This trader defines CE as Consequent Encroachment, the exact 50 percent midpoint of a Fair Value Gap.'
                : 'No explicit operational rule is recorded here.',
              citedTermsUsed: parsedInput.isolatedScope.foundInTargetTrader ? ['CE'] : [],
              flaggedUnspecified: !parsedInput.isolatedScope.foundInTargetTrader,
            }),
            model: 'mock-gemini-helium',
            interactionId: `int-02-qa-${calls.length}`,
            tokenUsage: usage,
          };
        }
        return {
          text: JSON.stringify({
            methodologySummary: 'Isolated systematic EMA crossover methodology with strict structural risk.',
            definedTerms: [
              {
                term: 'EMA Cross Entry',
                definition: 'Fast EMA 9 closes above Slow EMA 21 on bar close.',
                citation: 'Lecture 01 (04:12)',
                status: 'DEFINED',
              },
            ],
            unresolvedTerms: [],
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-02-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '03') {
        return {
          text: JSON.stringify({
            strategyName: 'Phase 2C EMA Strategy',
            executionMode: 'all_conditions',
            entrySequence: ['Fast EMA 9 crosses above Slow EMA 21'],
            confirmationRules: ['Wait for bar close confirmation'],
            invalidationRules: ['Price hits 0.5% protective stop'],
            stopLossSummary: '0.5% fixed stop loss',
            takeProfitSummary: '1:2 risk-to-reward take profit',
            avoidConditions: ['Do not trade illiquid rollover'],
            preEntryChecklist: ['Confirm EMA crossover closed cleanly'],
            missingDetails: [],
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-03-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '04') {
        const approve = options?.forceValidatorApprove ?? true;
        return {
          text: JSON.stringify({
            approved: approve,
            contradictions: [],
            missingRequirements: [],
            reviewNotes: ['Verified rule traceability and risk framing.'],
            decisionReason: approve
              ? 'All deterministic IR and source citations validated cleanly.'
              : 'Validator rejected rules.',
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-04-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '06') {
        return {
          text: JSON.stringify({
            causalityConcerns: [],
            scrutinyNotes: ['Checked process_orders_on_close=true and calc_on_every_tick=false.'],
            recommendsApproval: options?.forceAuditorApprove ?? true,
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-06-${calls.length}`,
          tokenUsage: usage,
        };
      }

      if (req.stage === '08') {
        return {
          text: JSON.stringify({
            riskPosture: 'MODERATE',
            drawdownAssessment: 'Drawdown remains contained under the 1% per-trade risk budget.',
            robustnessAssessment: 'Internal parity passed across evaluated bars; TradingView CSV export still pending.',
            traderProfileAlignment: 'Matches 1:2 R:R intraday risk parameters.',
            recommendations: ['Export Strategy Tester List of Trades CSV from TradingView for external parity confirmation.'],
          }),
          model: 'mock-gemini-helium',
          interactionId: `int-08-${calls.length}`,
          tokenUsage: usage,
        };
      }

      throw new Error(`Unexpected mock stage call: ${req.stage}`);
    },
  };

  return { adapter, calls };
}

async function runSuite() {
  resetWorkflowRegistriesForTests();
  const bars = makeTrendingBars(90);

  // =========================================================================
  // 1. Tier A Routing (Simple Conversational Query)
  // =========================================================================
  console.log('\n--- 1. Tier A Simple Conversational Routing ---');
  {
    const intent = classifyRequestIntent({
      message: 'What is the London session?',
      hasActiveStrategy: true,
    });
    check('Tier A intent classified as SIMPLE_CONVERSATIONAL', intent.tier === 'SIMPLE_CONVERSATIONAL');
    check('Tier A targetStartStage is 00', intent.targetStartStage === '00');

    const { adapter, calls } = makeMockAdapter();
    const run = await runSimpleConversationalTurn({
      ownerId: 'user-2c',
      message: 'What is the London session?',
      history: [],
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      adapter,
    });
    check('Tier A status is COMPLETED', run.status === 'COMPLETED');
    check('Tier A makes exactly 1 adapter call', calls.length === 1 && calls[0].stage === '00');
    check('Tier A agentInvocations has length 1', run.agentInvocations.length === 1);
    check('Tier A skips stages 01-08', run.completedStages.length === 1 && run.completedStages[0] === '00');
    check('Tier A records tokenUsage > 0', run.totalTokens.totalTokens === 215);
    check('Tier A records durationMs >= 0', run.totalDurationMs >= 0);
  }

  // =========================================================================
  // 2. Tier B Cross-Trader Methodology Isolation
  // =========================================================================
  console.log('\n--- 2. Tier B Trader-Specific Methodology Isolation ---');
  {
    const traderAId = makeDeterministicTraderId('user-2c', 'Trader Alpha');
    const traderBId = makeDeterministicTraderId('user-2c', 'Trader Beta');

    const traders: TraderMethodologyProfile[] = [
      {
        id: traderAId,
        ownerId: 'user-2c',
        displayName: 'Trader Alpha',
        slug: 'trader-alpha',
        summary: 'ICT liquidity concepts',
        terminologyGlossary: [
          {
            term: 'CE',
            definition: 'Consequent Encroachment: exact 50% midpoint of a Fair Value Gap.',
            sourceId: 'src-a',
            sourceCitation: 'Alpha Video 1 (12:30)',
            status: 'DEFINED',
          },
        ],
        sourceDocIds: ['doc-a'],
        strategyIds: ['strat-a'],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: traderBId,
        ownerId: 'user-2c',
        displayName: 'Trader Beta',
        slug: 'trader-beta',
        summary: 'Breakout price action without FVG concepts',
        terminologyGlossary: [],
        sourceDocIds: ['doc-b'],
        strategyIds: ['strat-b'],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const stratB = makeStrategy('strat-b', 'Beta Breakout', makeExec(), {
      traderId: traderBId,
      traderName: 'Trader Beta',
    });
    const stratA = makeStrategy('strat-a', 'Alpha CE', makeExec(), {
      traderId: traderAId,
      traderName: 'Trader Alpha',
    });

    const intent = classifyRequestIntent({
      message: 'How does this trader define CE?',
      hasActiveStrategy: true,
    });
    check('Tier B intent classified as TRADER_METHODOLOGY_QA', intent.tier === 'TRADER_METHODOLOGY_QA');
    check('Tier B extracted requestedTerm === CE', intent.requestedTerm === 'CE');

    const { adapter: adapterB, calls: callsB } = makeMockAdapter();
    const qaB = await runTraderMethodologyQaTurn({
      ownerId: 'user-2c',
      message: 'How does this trader define CE?',
      requestedTerm: intent.requestedTerm,
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      activeStrategy: stratB,
      traders,
      adapter: adapterB,
    });

    check('Trader B lookup isolatedScopeVerified === true', qaB.lookup.isolatedScopeVerified === true);
    check('Trader B lookup foundInTargetTrader === false', qaB.lookup.foundInTargetTrader === false);
    check('Trader B lookup detects existsOnlyInOtherTraders === true', qaB.lookup.existsOnlyInOtherTraders === true);
    check(
      'Trader A secret definition never leaked into Trader B model input',
      callsB.length === 1 &&
        callsB[0].stage === '02' &&
        !callsB[0].input.includes('Consequent Encroachment') &&
        !callsB[0].input.includes('Alpha Video 1'),
    );
    check(
      'Trader B workflowRun explicitly notes missing definition without borrowing',
      /not explicitly defined/i.test(qaB.workflowRun.finalReply) &&
        !/Consequent Encroachment/i.test(qaB.workflowRun.finalReply),
    );

    const { adapter: adapterA, calls: callsA } = makeMockAdapter();
    const qaA = await runTraderMethodologyQaTurn({
      ownerId: 'user-2c',
      message: 'How does this trader define CE?',
      requestedTerm: 'CE',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      activeStrategy: stratA,
      traders,
      adapter: adapterA,
    });
    check('Trader A lookup foundInTargetTrader === true', qaA.lookup.foundInTargetTrader === true);
    check(
      'Trader A receives own CE definition in stage 02 call',
      callsA.length === 1 &&
        callsA[0].stage === '02' &&
        callsA[0].input.includes('Consequent Encroachment'),
    );

    // Direct resolver check
    const directB = resolveTermDefinitionForTrader({
      termQuery: 'CE',
      targetTraderId: traderBId,
      traders,
      activeStrategy: stratB,
    });
    check('Direct isolated resolver excludes Trader A terms for Trader B', !directB.foundInTargetTrader && directB.matchedTerms.length === 0);
  }

  // =========================================================================
  // 3. Tier C Full 8-Agent Sequential Execution
  // =========================================================================
  console.log('\n--- 3. Tier C Full 8-Agent Sequential Pipeline ---');
  let baselineRunResult: Awaited<ReturnType<typeof executeSequentialWorkflowPipeline>> | null = null;
  const fullStrategy = makeStrategy('strat-full-2c', 'Full Sequential EMA Strategy', makeExec());
  {
    const { adapter, calls } = makeMockAdapter();
    const progressStages: string[] = [];
    const res = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      idempotencyKey: 'idem-full-2c-test',
      message: 'Compile and verify full strategy pipeline',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: fullStrategy,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter,
      onProgress: (_label, wf) => {
        progressStages.push(wf.currentStage);
      },
    });
    baselineRunResult = res;
    const wf = res.workflowRun;
    const stagesExecuted = wf.agentInvocations.map((i) => i.stage);
    const uniqueInvIds = new Set(wf.agentInvocations.map((i) => i.invocationId));
    const stage07Out = wf.agentInvocations.find((i) => i.stage === '07')?.output as
      | { tradingViewVerified?: boolean; parityPassed?: boolean }
      | undefined;

    check('Full pipeline status === COMPLETED', wf.status === 'COMPLETED');
    check(
      'Full pipeline runs all 8 stages strictly 01..08',
      stagesExecuted.join(',') === '01,02,03,04,05,06,07,08',
      `got ${stagesExecuted.join(',')}`,
    );
    check(
      'Model adapter invoked sequentially only for LLM stages 02,03,04,06,08',
      calls.map((c) => c.stage).join(',') === '02,03,04,06,08',
      `got ${calls.map((c) => c.stage).join(',')}`,
    );
    check('All 8 invocations have unique invocationIds', uniqueInvIds.size === 8);
    check('Aggregated totalTokens > 0 across LLM stages', wf.totalTokens.totalTokens === 215 * 5);
    check('Populated artifactFingerprints (sourceHash, specFingerprint, codeFingerprint, datasetHash)', Boolean(
      wf.artifactFingerprints.sourceHash &&
        wf.artifactFingerprints.specFingerprint &&
        wf.artifactFingerprints.codeFingerprint &&
        wf.artifactFingerprints.datasetHash,
    ));
    check('Valid Pine v6 script compiled', Boolean(res.pineCode && res.pineCode.includes('//@version=6')));
    check('Stage 07 parityPassed === true and totalTrades >= 0', Boolean(stage07Out?.parityPassed && res.backtestResult && res.backtestResult.totalTrades >= 0));
    check('Stage 07 strictly preserves tradingViewVerified === false', stage07Out?.tradingViewVerified === false);
    check('invocationsToAgentTrace maps all 8 trace entries cleanly', invocationsToAgentTrace(wf.agentInvocations).length === 8);
    check('onProgress emitted sequential checkpoints', progressStages.includes('01') && progressStages.includes('08'));
  }

  // =========================================================================
  // 4. Hard Blocking Gates & Deterministic Precedence
  // =========================================================================
  console.log('\n--- 4. Hard Blocking Gates & Deterministic Precedence ---');
  {
    // 4a. thumbnail_only evidence blocks at Stage 01
    const thumbStrat = makeStrategy('strat-thumb', 'Thumbnail Blocked', makeExec(), {
      compilerSpec: {
        ...fullStrategy.compilerSpec!,
        evidence_profile: {
          ...fullStrategy.compilerSpec!.evidence_profile!,
          access_level: 'thumbnail_only',
          is_complete: false,
          limitations: ['Only cover thumbnail accessible.'],
        },
      },
    });
    const { adapter: aThumb, calls: cThumb } = makeMockAdapter();
    const resThumb = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      message: 'Compile thumbnail strategy',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: thumbStrat,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter: aThumb,
    });
    check('thumbnail_only halts at Stage 01 with BLOCKED', resThumb.workflowRun.status === 'BLOCKED' && resThumb.workflowRun.currentStage === '01');
    check('thumbnail_only invokes zero LLM calls in Stages 02-08', cThumb.length === 0);

    // 4b. Unresolved SL/TP blocks Stage 04 EVEN WHEN mock validator approves
    const badSlExec = makeExec({
      stop_loss_rule: {
        mode: 'zone_edge',
        value: 0,
        description: 'Unspecified SL zone',
        source_citation: 'UNSPECIFIED_EXPLICIT_RULE',
      },
    });
    const badSlStrat = makeStrategy('strat-bad-sl', 'Blocked IR SL', badSlExec, {
      compilerSpec: {
        ...fullStrategy.compilerSpec!,
        executable_logic: badSlExec,
        parameter_origins: {
          ...fullStrategy.compilerSpec!.parameter_origins!,
          stop_loss_rule: 'unresolved',
        },
      },
    });
    const irCheck = buildCanonicalStrategyIR(badSlStrat);
    check('Fixture IR with unspecified SL is deterministically blocked', irCheck.blocked);

    const { adapter: aOptimisticVal, calls: cOptimisticVal } = makeMockAdapter({ forceValidatorApprove: true });
    const resBlocked04 = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      message: 'Compile strategy with missing SL',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: badSlStrat,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter: aOptimisticVal,
    });
    check(
      'Stage 04 deterministic gate overrides optimistic AI approval and halts at 04',
      resBlocked04.workflowRun.status === 'BLOCKED' && resBlocked04.workflowRun.currentStage === '04',
    );
    check(
      'Halted at Stage 04 makes zero calls to Stages 05-08',
      cOptimisticVal.map((c) => c.stage).join(',') === '02,03,04' &&
        !resBlocked04.pineCode,
    );

    // 4c. Critical Pine code finding overrides optimistic AI auditor approval
    const { adapter: aOptimisticAudit } = makeMockAdapter({ forceAuditorApprove: true });
    const tamperedPine = `//@version=6
strategy("Tampered", overlay=true, process_orders_on_close=true, calc_on_every_tick=false, pyramiding=0)
varip int leakCount = 0
htfClose = request.security(syminfo.tickerid, "240", close, lookahead=barmerge.lookahead_on)
if close > htfClose
    strategy.entry("L", strategy.long)
`;
    const auditRes = await runCodeAuditorAgent({
      strategy: fullStrategy,
      pineOutput: {
        compiled: true,
        irVersion: '2b.1',
        specFingerprint: 'spec-tampered',
        codeFingerprint: 'code-tampered',
        pineCode: tamperedPine,
        indicatorsUsed: ['ema_cross_up'],
        blockedReasons: [],
      },
      bars,
      sequenceIndex: 5,
      adapter: aOptimisticAudit,
    });
    check(
      'Stage 06 deterministic auditor overrides optimistic AI approval on lookahead/varip tamper',
      auditRes.output.passed === false &&
        (auditRes.output.status === 'FAILED' || auditRes.output.status === 'BLOCKED') &&
        auditRes.invocation.status === 'blocked',
    );
  }

  // =========================================================================
  // 5. Targeted Revision & Strategy Versioning
  // =========================================================================
  console.log('\n--- 5. Targeted Revision & Strategy Versioning ---');
  if (baselineRunResult) {
    const prevRun = baselineRunResult.workflowRun;
    const prevIds01to04 = prevRun.agentInvocations
      .filter((i) => ['01', '02', '03', '04'].includes(i.stage))
      .map((i) => `${i.stage}:${i.invocationId}`);

    const { adapter: revAdapter, calls: revCalls } = makeMockAdapter();
    const revRes = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      message: 'Recompile Pine Script from Stage 05',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: fullStrategy,
      bars,
      settings: BASE_SETTINGS,
      revisionFromStage: '05',
      previousWorkflowRun: prevRun,
      revisionNote: 'Re-verify Pine code & backtest from Stage 05',
      adapter: revAdapter,
    });

    const revIds01to04 = revRes.workflowRun.agentInvocations
      .filter((i) => ['01', '02', '03', '04'].includes(i.stage))
      .map((i) => `${i.stage}:${i.invocationId}`);

    check(
      'Targeted revision intentTier === TARGETED_REVISION',
      revRes.workflowRun.intentTier === 'TARGETED_REVISION',
    );
    check(
      'Targeted revision from Stage 05 skips calling LLM for Stages 02, 03, 04',
      revCalls.map((c) => c.stage).join(',') === '06,08',
      `got ${revCalls.map((c) => c.stage).join(',')}`,
    );
    check(
      'Targeted revision preserves exact upstream invocationIds for Stages 01-04',
      prevIds01to04.join('|') === revIds01to04.join('|'),
    );
    check(
      'Targeted revision increments strategyVersion (v1 -> v2) and emits strategyVersionSnapshot',
      revRes.workflowRun.strategyVersion === 2 &&
        revRes.strategyVersionSnapshot?.previousVersion === 1 &&
        revRes.strategyVersionSnapshot?.newVersion === 2 &&
        revRes.strategyVersionSnapshot?.preservedStages.join(',') === '01,02,03,04',
    );
    check(
      'Targeted revision completes all stages 01..08',
      revRes.workflowRun.status === 'COMPLETED' &&
        revRes.workflowRun.completedStages.join(',') === '01,02,03,04,05,06,07,08',
    );
  }

  // =========================================================================
  // 6. Idempotency, Bounded Retries, Cancellation, & Resumability
  // =========================================================================
  console.log('\n--- 6. Idempotency, Bounded Retries, Cancellation & Resumability ---');
  {
    // 6a. Idempotency
    const { adapter: idemAdapter, calls: idemCalls } = makeMockAdapter();
    const dedupRes = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      idempotencyKey: 'idem-full-2c-test',
      message: 'Compile and verify full strategy pipeline',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: fullStrategy,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter: idemAdapter,
    });
    check(
      'Duplicate idempotencyKey returns deduplicated === true with zero extra adapter calls',
      dedupRes.deduplicated === true && idemCalls.length === 0,
    );

    // 6b. Bounded retry on Stage 03 transient failure
    let stage03Attempts = 0;
    const { adapter: retryAdapter } = makeMockAdapter({
      onInvoke: async (req) => {
        if (req.stage === '03') {
          stage03Attempts++;
          if (stage03Attempts === 1) {
            throw new Error('Transient 503 network reset');
          }
        }
        return null;
      },
    });
    const retryRes = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      message: 'Test transient Stage 03 retry',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: fullStrategy,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter: retryAdapter,
    });
    const inv03 = retryRes.workflowRun.agentInvocations.find((i) => i.stage === '03');
    check(
      'Stage 03 transient failure recovers cleanly on attempt 2 and completes pipeline',
      retryRes.workflowRun.status === 'COMPLETED' && stage03Attempts === 2 && inv03?.attempt === 2,
    );

    // 6c. Cancellation during Stage 03 + Resumability from Stage 03 without re-running Stages 01/02
    const cancelRunId = 'wf-cancel-resume-test';
    const { adapter: cancelAdapter, calls: cancelCalls } = makeMockAdapter({
      onInvoke: async (req) => {
        if (req.stage === '03') {
          cancelWorkflowRun(cancelRunId);
        }
        return null;
      },
    });
    const cancelledRes = await executeSequentialWorkflowPipeline({
      ownerId: 'user-2c',
      runId: cancelRunId,
      message: 'Run workflow and cancel at Stage 03',
      symbol: 'FX_IDC:EURUSD',
      timeframe: '1h',
      strategy: fullStrategy,
      bars,
      settings: BASE_SETTINGS,
      forceFullPipeline: true,
      adapter: cancelAdapter,
    });
    check(
      'Cancellation during Stage 03 halts pipeline with CANCELLED after Stages 01-02 finish',
      cancelledRes.workflowRun.status === 'CANCELLED' &&
        cancelledRes.workflowRun.completedStages.join(',') === '01,02' &&
        !cancelledRes.workflowRun.completedStages.includes('03') &&
        cancelCalls.map((c) => c.stage).join(',') === '02,03',
    );

    const { adapter: resumeAdapter, calls: resumeCalls } = makeMockAdapter();
    const resumedRes = await resumeWorkflowRun(cancelRunId, {
      adapter: resumeAdapter,
    });
    check(
      'resumeWorkflowRun completes cancelled workflow with resumedFromRunId preserved',
      resumedRes.workflowRun.status === 'COMPLETED' &&
        resumedRes.workflowRun.resumedFromRunId === cancelRunId &&
        resumedRes.workflowRun.completedStages.join(',') === '01,02,03,04,05,06,07,08',
    );
    check(
      'resumeWorkflowRun does NOT re-invoke Stage 02 after Stage 02 already completed',
      !resumeCalls.some((c) => c.stage === '02') &&
        resumeCalls.map((c) => c.stage).join(',') === '03,04,06,08',
      `got ${resumeCalls.map((c) => c.stage).join(',')}`,
    );
  }

  console.log(`\nPhase 2C Multi-Agent Verification Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.error('Failures:\n' + failures.join('\n'));
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Unhandled test suite error:', err);
  process.exit(1);
});
