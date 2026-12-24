import { randomUUID } from 'node:crypto';
import type {
  AgentInvocationRecord,
  AgentStageNumber,
  BacktestParityOutput,
  BacktestResult,
  CodeAuditorOutput,
  ExecutionAssumptions,
  MarketAnalysisReport,
  MethodologyReconstructionOutput,
  OHLCVBar,
  PerformanceRiskAnalysisOutput,
  PineEngineerOutput,
  RulesValidatorOutput,
  SourceIntelligenceOutput,
  StrategyArchitectOutput,
  Timeframe,
  TraderBehaviorReport,
  TraderMethodologyProfile,
  TraderProfile,
  TradingSettings,
  TradingStrategy,
  WorkflowArtifactFingerprints,
  WorkflowIntentTier,
  WorkflowRun,
} from '../src/types/trading';
import { computeDatasetHash } from '../src/lib/canonicalStrategyIR';
import {
  computeBacktestExecutionFingerprint,
  computeIsomorphicDatasetIdentity,
  resolveUnifiedBacktestConfig,
} from '../src/lib/backtestConfig';
import {
  STAGE_ORDER,
  classifyRequestIntent,
  createGeminiAgentAdapter,
  parseJsonSafe,
  resolveTermDefinitionForTrader,
  runBacktestParityAgent,
  runCodeAuditorAgent,
  runMethodologyReconstructionAgent,
  runPerformanceRiskAnalystAgent,
  runPineEngineerAgent,
  runRulesValidatorAgent,
  runSourceIntelligenceAgent,
  runStrategyArchitectAgent,
  runWithBoundedRetry,
  sanitizePlainText,
  sha256Hex,
  sumTokenUsage,
  type AgentModelAdapter,
} from './phase2cAgents';

export interface WorkflowPipelineInput {
  ownerId?: string;
  runId?: string;
  idempotencyKey?: string;
  message: string;
  symbol: string;
  timeframe: Timeframe;
  strategy: TradingStrategy;
  traders?: TraderMethodologyProfile[];
  bars: OHLCVBar[];
  marketAnalysis?: MarketAnalysisReport | null;
  settings: TradingSettings;
  traderProfile?: Partial<TraderProfile> | null;
  behaviorReport?: TraderBehaviorReport | null;
  assumptions?: Partial<ExecutionAssumptions>;
  sourceLabel?: string;
  sourceType?: SourceIntelligenceOutput['sourceType'];
  rawNotes?: string;
  revisionFromStage?: AgentStageNumber;
  previousWorkflowRun?: WorkflowRun;
  revisionNote?: string;
  forceFullPipeline?: boolean;
  onProgress?: (step: string, workflowRun: WorkflowRun) => void;
  adapter?: AgentModelAdapter;
}

export interface WorkflowRunResult {
  workflowRun: WorkflowRun;
  backtestResult?: BacktestResult;
  pineCode?: string;
  strategyVersionSnapshot?: {
    previousVersion: number;
    newVersion: number;
    revisionFromStage: AgentStageNumber;
    note: string;
    preservedStages: AgentStageNumber[];
  };
  deduplicated?: boolean;
}

interface StoredWorkflowContext {
  input: WorkflowPipelineInput;
  run: WorkflowRun;
  controller: AbortController;
  promise?: Promise<WorkflowRunResult>;
  lastResult?: WorkflowRunResult;
}

const workflowRegistry = new Map<string, StoredWorkflowContext>();
const idempotencyRegistry = new Map<string, string>(); // `${ownerId}:${idempotencyKey}` -> runId

function cloneRun(run: WorkflowRun): WorkflowRun {
  return JSON.parse(JSON.stringify(run)) as WorkflowRun;
}

function finalizeMetrics(run: WorkflowRun): WorkflowRun {
  run.totalTokens = sumTokenUsage(run.agentInvocations.map((i) => i.tokenUsage));
  run.totalDurationMs = run.agentInvocations.reduce((acc, i) => acc + (i.durationMs || 0), 0);
  run.updatedAt = new Date().toISOString();
  return run;
}

function getStageOutput<T>(invocations: AgentInvocationRecord[], stage: AgentStageNumber): T | null {
  const match = [...invocations]
    .reverse()
    .find((inv) => inv.stage === stage && inv.status === 'completed' && inv.output);
  return match?.output ? (match.output as unknown as T) : null;
}

export function getWorkflowRunById(runId: string): WorkflowRun | null {
  const entry = workflowRegistry.get(runId);
  return entry ? cloneRun(entry.run) : null;
}

export function listWorkflowRunsForOwner(ownerId: string, limit = 25): WorkflowRun[] {
  const out: WorkflowRun[] = [];
  for (const entry of workflowRegistry.values()) {
    if (!ownerId || entry.run.ownerId === ownerId) {
      out.push(cloneRun(entry.run));
    }
  }
  out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return out.slice(0, limit);
}

export function cancelWorkflowRun(runId: string): { cancelled: boolean; run: WorkflowRun | null } {
  const entry = workflowRegistry.get(runId);
  if (!entry) return { cancelled: false, run: null };
  entry.run.cancelRequested = true;
  if (entry.run.status === 'RUNNING') {
    entry.run.status = 'CANCELLED';
    entry.run.failureReason = 'Cancellation requested by user.';
    entry.controller.abort();
  }
  finalizeMetrics(entry.run);
  return { cancelled: true, run: cloneRun(entry.run) };
}

export function resetWorkflowRegistriesForTests(): void {
  workflowRegistry.clear();
  idempotencyRegistry.clear();
}

function buildBaselineStrategyForChat(symbol: string, timeframe: Timeframe): TradingStrategy {
  return {
    id: `strat-chat-${symbol.replace(/[^A-Za-z0-9]/g, '')}`,
    ownerId: 'system',
    docId: 'doc-chat',
    traderId: 'trd-baseline',
    traderName: 'Price Action Baseline',
    name: 'Pure Price Action Baseline',
    sourceLabel: 'Built-in Price Action',
    methodology: 'Pure Price Action & Market Structure',
    timeframe,
    preferredSymbols: [symbol],
    preferredSessions: ['london', 'new_york'],
    engineType: 'price_action',
    params: {
      fastPeriod: 12,
      slowPeriod: 24,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2.0,
      riskPerTradePct: 1.0,
    },
    entryRules: ['Break of Structure with swing liquidity sweep confirmation'],
    exitRules: ['Structural ATR stop loss and 1:2 R:R take profit'],
    description: 'Baseline price action specification.',
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Tier A — Simple Conversational Request:
 * Executes ONE lightweight Gemini call with ZERO multi-agent pipeline overhead.
 */
export async function runSimpleConversationalTurn(params: {
  ownerId?: string;
  idempotencyKey?: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  symbol: string;
  timeframe: Timeframe;
  marketSummary?: string;
  activeStrategy?: TradingStrategy | null;
  traderProfile?: Partial<TraderProfile> | null;
  sessionSummary?: string;
  adapter?: AgentModelAdapter;
}): Promise<WorkflowRun> {
  const adapter = params.adapter || createGeminiAgentAdapter();
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const runId = `wf-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const ownerId = params.ownerId || 'guest';
  const idempotencyKey = params.idempotencyKey || `idem-simple-${sha256Hex(`${ownerId}:${params.message}:${Date.now()}`).slice(0, 16)}`;

  const schema = {
    type: 'object',
    properties: {
      reply: { type: 'string' },
    },
    required: ['reply'],
  };

  const { result, attempts } = await runWithBoundedRetry(() =>
    adapter.invokeStructured({
      agentId: 'master_orchestrator',
      stage: '00',
      model: 'gemini-helium',
      systemInstruction: `You are StratView AI Assistant. Answer concisely in clean plain paragraphs without markdown symbols (*, #, \`\`\`), bullets, or emojis.
Do NOT invent unrequested EMAs or indicators unless asked.
If the trader asks about general trading concepts, market hours, or location, answer directly and accurately.`,
      input: JSON.stringify(
        {
          traderName: params.traderProfile?.preferredName || '',
          symbol: params.symbol,
          timeframe: params.timeframe,
          sessionSummary: params.sessionSummary || '',
          marketSummary: params.marketSummary || '',
          activeStrategyName: params.activeStrategy?.name || null,
          recentHistory: params.history.slice(-4),
          userQuestion: params.message,
        },
        null,
        2,
      ),
      schema,
      thinkingLevel: 'minimal',
    }),
  );

  const parsed = parseJsonSafe<{ reply: string }>(result.text);
  const reply = sanitizePlainText(parsed.reply || '');
  const inv: AgentInvocationRecord = {
    invocationId: `inv-00-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'master_orchestrator',
    stage: '00',
    agentLabel: '00 · Master Orchestrator (Lightweight Route)',
    sequenceIndex: 0,
    attempt: attempts,
    status: 'completed',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Simple conversational request: "${params.message.slice(0, 80)}"`,
    outputArtifactHash: sha256Hex(reply),
    sourceCitations: [],
    decisionReason: 'Routed to Tier A lightweight single-call response; 8-agent compilation pipeline skipped.',
    outputSummary: reply.slice(0, 180),
  };

  const run: WorkflowRun = {
    id: runId,
    ownerId,
    idempotencyKey,
    intentTier: 'SIMPLE_CONVERSATIONAL',
    intentReason: 'Lightweight conversational/conceptual query; bypassed full compilation pipeline.',
    status: 'COMPLETED',
    currentStage: '00',
    targetStartStage: '00',
    completedStages: ['00'],
    strategyId: params.activeStrategy?.id,
    strategyVersion: params.activeStrategy?.strategyVersion,
    traderId: params.activeStrategy?.traderId,
    symbol: params.symbol,
    timeframe: params.timeframe,
    cancelRequested: false,
    artifactFingerprints: {},
    totalDurationMs: inv.durationMs,
    totalTokens: inv.tokenUsage,
    agentInvocations: [inv],
    finalReply: reply,
    createdAt: startedAt,
    updatedAt: new Date().toISOString(),
  };

  workflowRegistry.set(run.id, {
    input: {
      ownerId,
      message: params.message,
      symbol: params.symbol,
      timeframe: params.timeframe,
      strategy: params.activeStrategy || buildBaselineStrategyForChat(params.symbol, params.timeframe),
      bars: [],
      settings: {
        maxTradesPerDay: 3,
        tradingFrequency: 'intraday',
        allowedMarkets: ['stocks', 'crypto', 'forex', 'futures'],
        allowedSymbols: [],
        region: 'America/New_York',
        timezone: 'America/New_York',
        activeSessions: ['london', 'new_york'],
        enforceSessionSchedule: true,
        riskPerTradePct: 1,
      },
    },
    run,
    controller: new AbortController(),
    lastResult: { workflowRun: run },
  });

  return run;
}

/**
 * Tier B — Trader-Specific Methodology Q&A:
 * Strictly isolates ONLY targetTraderId's persisted profile & strategy specs; refuses cross-trader contamination.
 */
export async function runTraderMethodologyQaTurn(params: {
  ownerId?: string;
  idempotencyKey?: string;
  message: string;
  requestedTerm?: string;
  symbol: string;
  timeframe: Timeframe;
  activeStrategy?: TradingStrategy | null;
  traders?: TraderMethodologyProfile[];
  adapter?: AgentModelAdapter;
}): Promise<{ workflowRun: WorkflowRun; lookup: ReturnType<typeof resolveTermDefinitionForTrader> }> {
  const adapter = params.adapter || createGeminiAgentAdapter();
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const ownerId = params.ownerId || 'guest';
  const runId = `wf-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const idempotencyKey = params.idempotencyKey || `idem-qa-${sha256Hex(`${ownerId}:${params.message}:${Date.now()}`).slice(0, 16)}`;

  const lookup = resolveTermDefinitionForTrader({
    termQuery: params.requestedTerm,
    targetTraderId: params.activeStrategy?.traderId,
    targetTraderName: params.activeStrategy?.traderName,
    traders: params.traders,
    activeStrategy: params.activeStrategy,
  });

  const schema = {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      citedTermsUsed: { type: 'array', items: { type: 'string' } },
      flaggedUnspecified: { type: 'boolean' },
    },
    required: ['reply', 'citedTermsUsed', 'flaggedUnspecified'],
  };

  const { result, attempts } = await runWithBoundedRetry(() =>
    adapter.invokeStructured({
      agentId: 'methodology_reconstruction',
      stage: '02',
      model: 'gemini-helium',
      systemInstruction: `You are Agent 02 — Methodology Reconstruction Agent answering a trader-specific methodology question.
STRICT ISOLATION RULE: Answer ONLY using the target trader's (${lookup.targetTraderName}, ID: ${lookup.targetTraderId}) isolated glossary and active strategy operational definitions supplied below.
If foundInTargetTrader is false or the requested term is absent/GAP_UNSPECIFIED in this trader's data, state clearly that this trader has NOT explicitly defined the term and DO NOT import standard textbook definitions or unrelated traders' definitions.
Output clean plain paragraphs with zero markdown formatting or bullets.`,
      input: JSON.stringify(
        {
          question: params.message,
          isolatedScope: {
            targetTraderId: lookup.targetTraderId,
            targetTraderName: lookup.targetTraderName,
            foundInTargetTrader: lookup.foundInTargetTrader,
            existsOnlyInOtherTraders: lookup.existsOnlyInOtherTraders,
            explicitGapMessage: lookup.explicitGapMessage || null,
            matchedGlossaryTerms: lookup.matchedTerms,
            matchedOperationalDefinitions: lookup.matchedOpDefs,
            avoidConditions: params.activeStrategy?.compilerSpec?.avoid_conditions || [],
            preEntryChecklist: params.activeStrategy?.compilerSpec?.pre_entry_checklist || [],
          },
        },
        null,
        2,
      ),
      schema,
      thinkingLevel: 'low',
    }),
  );

  const parsed = parseJsonSafe<{
    reply: string;
    citedTermsUsed: string[];
    flaggedUnspecified: boolean;
  }>(result.text);

  // Enforce deterministic isolation guard if lookup returned a cross-trader gap
  let reply = sanitizePlainText(parsed.reply || '');
  if (!lookup.foundInTargetTrader && lookup.explicitGapMessage) {
    const mentionsGap = /not\s+(?:explicitly\s+)?defined|unspecified|gap|excluded|does\s+not\s+define|no\s+definition/i.test(
      reply,
    );
    if (!mentionsGap) {
      reply = `${lookup.explicitGapMessage} ${reply}`.trim();
    }
  }

  const citations = [
    ...lookup.matchedTerms.map((t) => t.sourceCitation),
    ...lookup.matchedOpDefs.map((d) => d.source_citation),
  ].filter(Boolean);

  const inv: AgentInvocationRecord = {
    invocationId: `inv-02-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'methodology_reconstruction',
    stage: '02',
    agentLabel: '02 · Methodology Reconstruction Agent (Isolated Q&A)',
    sequenceIndex: 0,
    attempt: attempts,
    status: 'completed',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: lookup.isolatedScopeVerified,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Isolated lookup for trader "${lookup.targetTraderName}" (${lookup.targetTraderId}), query="${params.requestedTerm || 'methodology'}"`,
    outputArtifactHash: sha256Hex({ lookup, reply }),
    sourceCitations: Array.from(new Set(citations)),
    decisionReason: lookup.foundInTargetTrader
      ? `Resolved strictly within trader ${lookup.targetTraderId} glossary (${lookup.matchedTerms.length} glossary + ${lookup.matchedOpDefs.length} opDef matches).`
      : `Flagged explicit gap in trader ${lookup.targetTraderId}; refused cross-trader or textbook borrowing.`,
    outputSummary: reply.slice(0, 220),
    output: {
      targetTraderId: lookup.targetTraderId,
      targetTraderName: lookup.targetTraderName,
      isolatedScopeVerified: true,
      foundInTargetTrader: lookup.foundInTargetTrader,
      existsOnlyInOtherTraders: lookup.existsOnlyInOtherTraders,
      flaggedUnspecified: !lookup.foundInTargetTrader || Boolean(parsed.flaggedUnspecified),
    },
  };

  const run: WorkflowRun = {
    id: runId,
    ownerId,
    idempotencyKey,
    intentTier: 'TRADER_METHODOLOGY_QA',
    intentReason: `Trader-specific methodology question scoped strictly to ${lookup.targetTraderId}.`,
    status: 'COMPLETED',
    currentStage: '02',
    targetStartStage: '02',
    completedStages: ['02'],
    strategyId: params.activeStrategy?.id,
    strategyVersion: params.activeStrategy?.strategyVersion,
    traderId: lookup.targetTraderId,
    symbol: params.symbol,
    timeframe: params.timeframe,
    cancelRequested: false,
    artifactFingerprints: {},
    totalDurationMs: inv.durationMs,
    totalTokens: inv.tokenUsage,
    agentInvocations: [inv],
    finalReply: reply,
    createdAt: startedAt,
    updatedAt: new Date().toISOString(),
  };

  return { workflowRun: run, lookup };
}

/**
 * Tier C — Genuine Sequential Multi-Agent Pipeline (Stages 01 -> 08):
 * Enforces sequential dependencies, hard stopping gates, targeted revision re-entry,
 * checkpointing, cancellation, idempotency, and resumability.
 */
export async function executeSequentialWorkflowPipeline(
  input: WorkflowPipelineInput,
  resumeContext?: {
    previousRun: WorkflowRun;
    startFromStage?: AgentStageNumber;
  },
): Promise<WorkflowRunResult> {
  const ownerId = input.ownerId || 'guest';
  const idempotencyKey =
    input.idempotencyKey ||
    `idem-wf-${sha256Hex({
      ownerId,
      stratId: input.strategy.id,
      ver: input.strategy.strategyVersion ?? 1,
      rev: input.revisionFromStage || '01',
      msg: input.message,
      sym: input.symbol,
      tf: input.timeframe,
    }).slice(0, 20)}`;

  // Idempotency check (only when not resuming a specific run)
  if (!resumeContext && input.idempotencyKey) {
    const existingRunId = idempotencyRegistry.get(`${ownerId}:${idempotencyKey}`);
    if (existingRunId) {
      const existingCtx = workflowRegistry.get(existingRunId);
      if (existingCtx) {
        if (existingCtx.run.status === 'RUNNING' && existingCtx.promise) {
          const res = await existingCtx.promise;
          return { ...res, deduplicated: true };
        }
        if (existingCtx.lastResult && existingCtx.run.status === 'COMPLETED') {
          return { ...existingCtx.lastResult, deduplicated: true };
        }
      }
    }
  }

  const adapter = input.adapter || createGeminiAgentAdapter();
  const controller = new AbortController();
  const nowIso = new Date().toISOString();

  const intent = classifyRequestIntent({
    message: input.message,
    hasActiveStrategy: true,
    revisionFromStage: input.revisionFromStage || resumeContext?.startFromStage,
    forceFullPipeline: input.forceFullPipeline ?? true,
  });

  const requestedStartStage: AgentStageNumber =
    input.revisionFromStage ||
    resumeContext?.startFromStage ||
    '01';
  const requestedStartIdx = Math.max(0, STAGE_ORDER.indexOf(requestedStartStage));

  let sourceRunForRevision: WorkflowRun | undefined =
    resumeContext?.previousRun || input.previousWorkflowRun;
  if (!sourceRunForRevision && input.revisionFromStage && input.strategy.id) {
    const candidates = Array.from(workflowRegistry.values())
      .map((c) => c.run)
      .filter((r) => r.strategyId === input.strategy.id && r.completedStages.length > 0)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    sourceRunForRevision = candidates[0];
  }

  const candidatePreserved: AgentInvocationRecord[] = sourceRunForRevision
    ? sourceRunForRevision.agentInvocations.filter(
        (inv) => inv.status === 'completed' && STAGE_ORDER.indexOf(inv.stage) < requestedStartIdx,
      )
    : [];
  const hasAllRequiredUpstream =
    requestedStartIdx === 0 ||
    STAGE_ORDER.slice(0, requestedStartIdx).every((st) =>
      candidatePreserved.some((inv) => inv.stage === st),
    );
  const startIndex = hasAllRequiredUpstream ? requestedStartIdx : 0;
  const targetStartStage: AgentStageNumber = STAGE_ORDER[startIndex] || '01';
  const preservedInvocations: AgentInvocationRecord[] = hasAllRequiredUpstream
    ? candidatePreserved
    : [];
  const completedStages: AgentStageNumber[] = preservedInvocations.map((inv) => inv.stage);

  const prevVersion = Math.max(1, input.strategy.strategyVersion ?? 1);
  const newVersion = input.revisionFromStage ? prevVersion + 1 : prevVersion;

  const fingerprints: WorkflowArtifactFingerprints = {
    sourceHash: sha256Hex({
      id: input.strategy.sourceId || input.strategy.docId,
      label: input.sourceLabel || input.strategy.sourceLabel,
      entryRules: input.strategy.entryRules,
      exitRules: input.strategy.exitRules,
    }),
    datasetHash: input.bars.length > 0 ? computeDatasetHash(input.bars) : undefined,
    ...(sourceRunForRevision?.artifactFingerprints || {}),
  };

  const run: WorkflowRun = {
    id: input.runId || `wf-${Date.now()}-${randomUUID().slice(0, 6)}`,
    ownerId,
    idempotencyKey,
    intentTier: input.revisionFromStage ? 'TARGETED_REVISION' : intent.tier,
    intentReason: input.revisionFromStage
      ? `Targeted revision from Stage ${input.revisionFromStage} (v${prevVersion} -> v${newVersion})`
      : intent.reason,
    status: 'RUNNING',
    currentStage: targetStartStage,
    targetStartStage,
    completedStages,
    resumedFromRunId: resumeContext?.previousRun.id,
    revisionFromStage: input.revisionFromStage,
    strategyId: input.strategy.id,
    strategyVersion: newVersion,
    traderId: input.strategy.traderId,
    sourceId: input.strategy.sourceId || input.strategy.docId,
    symbol: input.symbol,
    timeframe: input.timeframe,
    cancelRequested: false,
    artifactFingerprints: fingerprints,
    totalDurationMs: 0,
    totalTokens: { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0, estimated: false },
    agentInvocations: preservedInvocations,
    finalReply: '',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const ctxEntry: StoredWorkflowContext = {
    input: { ...input, strategy: { ...input.strategy, strategyVersion: newVersion } },
    run,
    controller,
  };
  workflowRegistry.set(run.id, ctxEntry);
  if (input.idempotencyKey) {
    idempotencyRegistry.set(`${ownerId}:${idempotencyKey}`, run.id);
  }

  const execute = async (): Promise<WorkflowRunResult> => {
    let sourceOut = getStageOutput<SourceIntelligenceOutput>(run.agentInvocations, '01');
    let methodOut = getStageOutput<MethodologyReconstructionOutput>(run.agentInvocations, '02');
    let archOut = getStageOutput<StrategyArchitectOutput>(run.agentInvocations, '03');
    let valOut = getStageOutput<RulesValidatorOutput>(run.agentInvocations, '04');
    let pineOut = getStageOutput<PineEngineerOutput>(run.agentInvocations, '05');
    let auditOut = getStageOutput<CodeAuditorOutput>(run.agentInvocations, '06');
    let btParityOut = getStageOutput<BacktestParityOutput>(run.agentInvocations, '07');
    let backtestResult: BacktestResult | undefined;
    let perfOut: PerformanceRiskAnalysisOutput | undefined;
    let seqIdx = run.agentInvocations.length;

    const checkpoint = (stage: AgentStageNumber, stepLabel: string) => {
      run.currentStage = stage;
      finalizeMetrics(run);
      input.onProgress?.(stepLabel, cloneRun(run));
    };

    const checkCancelled = (stage: AgentStageNumber): boolean => {
      if (run.cancelRequested || controller.signal.aborted) {
        run.status = 'CANCELLED';
        run.currentStage = stage;
        run.failureReason = `Workflow cancelled before Stage ${stage}.`;
        run.finalReply = `Workflow cancelled at Stage ${stage}. Completed stages: ${run.completedStages.join(', ') || 'none'}.`;
        finalizeMetrics(run);
        return true;
      }
      return false;
    };

    const haltWithBlock = (stage: AgentStageNumber, reason: string): WorkflowRunResult => {
      run.status = 'BLOCKED';
      run.currentStage = stage;
      run.failureReason = reason;
      run.finalReply = sanitizePlainText(
        `Multi-agent pipeline halted at Stage ${stage}: ${reason} Downstream compilation and backtesting were blocked to preserve rule integrity.`,
      );
      finalizeMetrics(run);
      const result: WorkflowRunResult = {
        workflowRun: cloneRun(run),
        backtestResult,
        pineCode: pineOut?.pineCode,
      };
      ctxEntry.lastResult = result;
      return result;
    };

    try {
      // Stage 01 — Source Intelligence Agent
      if (startIndex <= 0) {
        if (checkCancelled('01')) return { workflowRun: cloneRun(run) };
        checkpoint('01', 'Stage 01: Source Intelligence Agent extracting verbatim rules & citations…');
        const res01 = await runSourceIntelligenceAgent({
          strategy: ctxEntry.input.strategy,
          sourceLabel: ctxEntry.input.sourceLabel,
          sourceType: ctxEntry.input.sourceType,
          rawNotes: ctxEntry.input.rawNotes,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res01.invocation);
        sourceOut = res01.output;
        if (res01.invocation.status === 'blocked') {
          return haltWithBlock('01', res01.invocation.failureReason || res01.invocation.decisionReason);
        }
        run.completedStages.push('01');
        checkpoint('01', 'Stage 01 complete: Source evidence verified.');
      }

      // Stage 02 — Methodology Reconstruction Agent
      if (startIndex <= 1) {
        if (checkCancelled('02')) return { workflowRun: cloneRun(run) };
        if (!sourceOut) throw new Error('Stage 02 requires completed Stage 01 source intelligence.');
        checkpoint('02', 'Stage 02: Methodology Reconstruction Agent isolating trader definitions…');
        const res02 = await runMethodologyReconstructionAgent({
          sourceOutput: sourceOut,
          strategy: ctxEntry.input.strategy,
          traders: ctxEntry.input.traders,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res02.invocation);
        methodOut = res02.output;
        run.completedStages.push('02');
        checkpoint('02', 'Stage 02 complete: Isolated trader methodology reconstructed.');
      }

      // Stage 03 — Strategy Architect Agent
      if (startIndex <= 2) {
        if (checkCancelled('03')) return { workflowRun: cloneRun(run) };
        if (!sourceOut || !methodOut) throw new Error('Stage 03 requires Stages 01 and 02.');
        checkpoint('03', 'Stage 03: Strategy Architect Agent structuring entry, confirmation & invalidation rules…');
        const res03 = await runStrategyArchitectAgent({
          sourceOutput: sourceOut,
          methodologyOutput: methodOut,
          strategy: ctxEntry.input.strategy,
          revisionNote: ctxEntry.input.revisionNote,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res03.invocation);
        archOut = res03.output;
        run.completedStages.push('03');
        checkpoint('03', 'Stage 03 complete: Strategy rules structured.');
      }

      // Stage 04 — Independent Rules Validator (Blocking Gate)
      if (startIndex <= 3) {
        if (checkCancelled('04')) return { workflowRun: cloneRun(run) };
        if (!sourceOut || !methodOut || !archOut) {
          throw new Error('Stage 04 requires Stages 01, 02, and 03.');
        }
        checkpoint('04', 'Stage 04: Independent Rules Validator auditing completeness & contradictions…');
        const res04 = await runRulesValidatorAgent({
          sourceOutput: sourceOut,
          methodologyOutput: methodOut,
          architectOutput: archOut,
          strategy: ctxEntry.input.strategy,
          assumptions: ctxEntry.input.assumptions,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res04.invocation);
        valOut = res04.output;
        if (!valOut.approved) {
          return haltWithBlock('04', valOut.decisionReason);
        }
        run.completedStages.push('04');
        checkpoint('04', 'Stage 04 passed: Strategy specification validated.');
      }

      // Stage 05 — Pine Script Engineering Agent
      if (startIndex <= 4) {
        if (checkCancelled('05')) return { workflowRun: cloneRun(run) };
        if (!valOut || !valOut.approved) {
          return haltWithBlock('04', 'Stage 05 blocked: Rules Validator approval is required before Pine compilation.');
        }
        checkpoint('05', 'Stage 05: Pine Script Engineering Agent compiling Canonical Pine v6…');
        const res05 = await runPineEngineerAgent({
          strategy: ctxEntry.input.strategy,
          validatorOutput: valOut,
          assumptions: ctxEntry.input.assumptions,
          sequenceIndex: seqIdx++,
        });
        run.agentInvocations.push(res05.invocation);
        pineOut = res05.output;
        run.artifactFingerprints.specFingerprint = pineOut.specFingerprint;
        run.artifactFingerprints.codeFingerprint = pineOut.codeFingerprint;
        if (!pineOut.compiled) {
          return haltWithBlock('05', pineOut.blockedReasons.join('; ') || 'Pine compilation blocked.');
        }
        run.completedStages.push('05');
        checkpoint('05', 'Stage 05 complete: Pine Script v6 compiled.');
      }

      // Stage 06 — Independent Code Auditor (Blocking Gate)
      if (startIndex <= 5) {
        if (checkCancelled('06')) return { workflowRun: cloneRun(run) };
        if (!pineOut || !pineOut.compiled) {
          return haltWithBlock('05', 'Stage 06 requires compiled Pine Script from Stage 05.');
        }
        checkpoint('06', 'Stage 06: Independent Code Auditor verifying zero-repaint causality & parity…');
        const res06 = await runCodeAuditorAgent({
          strategy: ctxEntry.input.strategy,
          pineOutput: pineOut,
          bars: ctxEntry.input.bars,
          assumptions: ctxEntry.input.assumptions,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res06.invocation);
        auditOut = res06.output;
        if (!auditOut.passed) {
          return haltWithBlock('06', res06.invocation.failureReason || res06.invocation.decisionReason);
        }
        run.completedStages.push('06');
        checkpoint('06', 'Stage 06 passed: Pine Script v6 code audit passed.');
      }

      // Stage 07 — Backtesting & Parity Agent (Deterministic + Honest TV Status)
      if (startIndex <= 6) {
        if (checkCancelled('07')) return { workflowRun: cloneRun(run) };
        if (!pineOut || !auditOut?.passed) {
          return haltWithBlock('06', 'Stage 07 requires passed Code Audit from Stage 06.');
        }
        checkpoint('07', 'Stage 07: Backtesting & Parity Agent executing 3-way parity verification…');
        const unifiedStageConfig = resolveUnifiedBacktestConfig({
          strategy: ctxEntry.input.strategy,
          traderProfile: ctxEntry.input.traderProfile,
          settings: ctxEntry.input.settings,
          overrides: {
            assumptions: ctxEntry.input.assumptions,
            sourceKind: ctxEntry.input.assumptions?.initialCapital ? 'chat_override' : 'user_profile',
          },
        });
        const res07 = await runBacktestParityAgent({
          strategy: ctxEntry.input.strategy,
          pineCode: pineOut.pineCode,
          bars: ctxEntry.input.bars,
          symbol: ctxEntry.input.symbol,
          timeframe: ctxEntry.input.timeframe,
          initialCapital: unifiedStageConfig.initialCapital,
          timezone: unifiedStageConfig.timezone,
          activeSessions: unifiedStageConfig.activeSessions,
          enforceSessionSchedule: unifiedStageConfig.enforceSessionSchedule,
          maxTradesPerDay: unifiedStageConfig.maxTradesPerDay,
          assumptions: unifiedStageConfig.assumptions,
          sequenceIndex: seqIdx++,
        });
        const dsIdentity = computeIsomorphicDatasetIdentity(ctxEntry.input.bars);
        res07.backtestResult.strategyVersion = ctxEntry.input.strategy.strategyVersion ?? newVersion;
        res07.backtestResult.datasetHash = dsIdentity.datasetHash;
        res07.backtestResult.configUsed = unifiedStageConfig.snapshot;
        res07.backtestResult.executionFingerprint = computeBacktestExecutionFingerprint({
          strategy: ctxEntry.input.strategy,
          symbol: ctxEntry.input.symbol,
          timeframe: ctxEntry.input.timeframe,
          bars: ctxEntry.input.bars,
          datasetIdentity: dsIdentity,
          config: unifiedStageConfig.snapshot,
        });
        res07.backtestResult.failureCategory =
          res07.backtestResult.status === 'BLOCKED'
            ? 'BLOCKED_STRATEGY'
            : res07.backtestResult.totalTrades === 0
              ? 'ZERO_TRADES_VALID'
              : 'NONE';
        run.agentInvocations.push(res07.invocation);
        btParityOut = res07.output;
        backtestResult = res07.backtestResult;
        run.artifactFingerprints.datasetHash = btParityOut.datasetHash;
        if (!btParityOut.parityPassed || backtestResult.status === 'BLOCKED') {
          return haltWithBlock('07', res07.invocation.failureReason || btParityOut.summary);
        }
        run.completedStages.push('07');
        checkpoint('07', 'Stage 07 complete: Internal parity verified (TradingView CSV unverified).');
      }

      // Stage 08 — Performance & Risk Analyst (Read-only interpretation)
      if (startIndex <= 7) {
        if (checkCancelled('08')) return { workflowRun: cloneRun(run) };
        if (!btParityOut || !backtestResult) {
          throw new Error('Stage 08 requires completed Stage 07 backtest & parity output.');
        }
        checkpoint('08', 'Stage 08: Performance & Risk Analyst evaluating drawdown & trader alignment…');
        const res08 = await runPerformanceRiskAnalystAgent({
          backtestOutput: btParityOut,
          backtestResult,
          strategy: ctxEntry.input.strategy,
          traderProfile: ctxEntry.input.traderProfile,
          behaviorReport: ctxEntry.input.behaviorReport,
          sequenceIndex: seqIdx++,
          adapter,
          signal: controller.signal,
        });
        run.agentInvocations.push(res08.invocation);
        perfOut = res08.output;
        run.completedStages.push('08');
      }

      run.status = 'COMPLETED';
      run.currentStage = '08';
      const summaryParts = [
        `Completed sequential 8-agent verification workflow for ${ctxEntry.input.strategy.name} on ${ctxEntry.input.symbol} (${ctxEntry.input.timeframe.toUpperCase()}).`,
      ];
      if (backtestResult && btParityOut) {
        summaryParts.push(
          `Canonical backtest & 3-way parity passed across ${backtestResult.barsEvaluated ?? ctxEntry.input.bars.length} bars: ${backtestResult.totalTrades} trade(s), ${backtestResult.winRate}% win rate, ${backtestResult.totalReturnPct >= 0 ? '+' : ''}${backtestResult.totalReturnPct}% return, profit factor ${backtestResult.profitFactor}, max drawdown ${backtestResult.maxDrawdownPct}%. Internal parity only; external TradingView CSV verification remains unverified until you upload a Strategy Tester CSV export.`,
        );
      }
      if (perfOut) {
        summaryParts.push(
          `Risk posture: ${perfOut.riskPosture}. ${perfOut.drawdownAssessment} ${perfOut.traderProfileAlignment}`,
        );
      }
      run.finalReply = sanitizePlainText(summaryParts.join('\n\n'));
      finalizeMetrics(run);

      const finalResult: WorkflowRunResult = {
        workflowRun: cloneRun(run),
        backtestResult,
        pineCode: pineOut?.pineCode,
        ...(input.revisionFromStage
          ? {
              strategyVersionSnapshot: {
                previousVersion: prevVersion,
                newVersion,
                revisionFromStage: input.revisionFromStage,
                note:
                  input.revisionNote ||
                  `Targeted revision from Stage ${input.revisionFromStage} preserving validated upstream artifacts.`,
                preservedStages: STAGE_ORDER.slice(0, startIndex),
              },
            }
          : {}),
      };
      ctxEntry.lastResult = finalResult;
      return finalResult;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (run.cancelRequested || /cancelled/i.test(msg)) {
        run.status = 'CANCELLED';
      } else {
        run.status = 'FAILED';
      }
      run.failureReason = msg;
      run.finalReply = sanitizePlainText(
        `Workflow stopped at Stage ${run.currentStage} (${run.status}): ${msg}`,
      );
      finalizeMetrics(run);
      const errRes: WorkflowRunResult = {
        workflowRun: cloneRun(run),
        backtestResult,
        pineCode: pineOut?.pineCode,
      };
      ctxEntry.lastResult = errRes;
      return errRes;
    }
  };

  const promise = execute();
  ctxEntry.promise = promise;
  return promise;
}

/**
 * Resume an interrupted, failed, cancelled, or revised workflow run from the first
 * incomplete stage without discarding upstream validated artifacts.
 */
export async function resumeWorkflowRun(
  runId: string,
  overrides?: {
    fromStage?: AgentStageNumber;
    updatedStrategy?: TradingStrategy;
    revisionNote?: string;
    adapter?: AgentModelAdapter;
    onProgress?: (step: string, workflowRun: WorkflowRun) => void;
  },
): Promise<WorkflowRunResult> {
  const existing = workflowRegistry.get(runId);
  if (!existing) {
    throw new Error(`Workflow run "${runId}" not found in active workflow registry.`);
  }

  const prevRun = cloneRun(existing.run);
  const completedSet = new Set(prevRun.completedStages);
  const firstPending =
    overrides?.fromStage ||
    STAGE_ORDER.find((st) => !completedSet.has(st)) ||
    '08';

  const nextInput: WorkflowPipelineInput = {
    ...existing.input,
    runId: `wf-${Date.now()}-${randomUUID().slice(0, 6)}`,
    idempotencyKey: undefined,
    strategy: overrides?.updatedStrategy || existing.input.strategy,
    revisionFromStage: overrides?.fromStage,
    revisionNote: overrides?.revisionNote,
    adapter: overrides?.adapter || existing.input.adapter,
    onProgress: overrides?.onProgress || existing.input.onProgress,
  };

  return executeSequentialWorkflowPipeline(nextInput, {
    previousRun: prevRun,
    startFromStage: firstPending,
  });
}
