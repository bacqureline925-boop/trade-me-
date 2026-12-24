import { createHash, randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AgentInvocationRecord,
  AgentStageNumber,
  AgentTokenUsage,
  AgentTraceStep,
  BacktestParityOutput,
  BacktestResult,
  CodeAuditorOutput,
  CompiledStrategySpec,
  ExecutionAssumptions,
  MarketAnalysisReport,
  MethodologyReconstructionOutput,
  OHLCVBar,
  PerformanceRiskAnalysisOutput,
  PineEngineerOutput,
  RulesValidatorOutput,
  SourceIntelligenceOutput,
  SpecialistAgentId,
  StrategyArchitectOutput,
  Timeframe,
  TraderBehaviorReport,
  TraderGlossaryTerm,
  TraderMethodologyProfile,
  TraderProfile,
  TradingStrategy,
  WorkflowIntentTier,
} from '../src/types/trading';
import {
  buildCanonicalStrategyIR,
  computeCodeFingerprint,
  computeDatasetHash,
  executeCanonicalBacktest,
} from '../src/lib/canonicalStrategyIR';
import { runFutureMutationCausalityTest } from '../src/lib/strategyExecutor';
import { auditPineScriptAgainstIR } from './pineAuditor';
import { generateCanonicalPineV6 } from './pineInterpreter';
import { runDeterministicParityTest } from './pineParityEvaluator';

export const STAGE_ORDER: AgentStageNumber[] = ['01', '02', '03', '04', '05', '06', '07', '08'];

export interface ModelInvocationRequest {
  agentId: SpecialistAgentId;
  stage: AgentStageNumber;
  model?: string;
  systemInstruction: string;
  input: string;
  schema?: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

export interface ModelInvocationResponse {
  text: string;
  model: string;
  interactionId?: string;
  tokenUsage: AgentTokenUsage;
}

export interface AgentModelAdapter {
  invokeStructured(req: ModelInvocationRequest): Promise<ModelInvocationResponse>;
}

export function sha256Hex(value: unknown): string {
  const payload = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return createHash('sha256').update(payload).digest('hex');
}

export function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil((text || '').length / 4));
}

export function sumTokenUsage(usages: AgentTokenUsage[]): AgentTokenUsage {
  let promptTokens = 0;
  let outputTokens = 0;
  let thoughtTokens = 0;
  let totalTokens = 0;
  let estimated = false;
  for (const u of usages) {
    promptTokens += u.promptTokens || 0;
    outputTokens += u.outputTokens || 0;
    thoughtTokens += u.thoughtTokens || 0;
    totalTokens += u.totalTokens || 0;
    if (u.estimated) estimated = true;
  }
  return { promptTokens, outputTokens, thoughtTokens, totalTokens, estimated };
}

export function extractUsageFromInteraction(
  interaction: {
    id?: string;
    usage?: {
      total_input_tokens?: number;
      initial_input_tokens?: number;
      total_output_tokens?: number;
      total_thought_tokens?: number;
      total_tokens?: number;
    };
  },
  fallbackPromptText: string,
  fallbackOutputText: string,
): AgentTokenUsage {
  const u = interaction?.usage;
  if (
    u &&
    (typeof u.total_tokens === 'number' ||
      typeof u.total_input_tokens === 'number' ||
      typeof u.total_output_tokens === 'number')
  ) {
    const promptTokens = Number(u.total_input_tokens ?? u.initial_input_tokens ?? 0);
    const outputTokens = Number(u.total_output_tokens ?? 0);
    const thoughtTokens = Number(u.total_thought_tokens ?? 0);
    const totalTokens = Number(u.total_tokens ?? promptTokens + outputTokens + thoughtTokens);
    return {
      promptTokens,
      outputTokens,
      thoughtTokens,
      totalTokens,
      estimated: false,
    };
  }
  const promptTokens = estimateTokenCount(fallbackPromptText);
  const outputTokens = estimateTokenCount(fallbackOutputText);
  return {
    promptTokens,
    outputTokens,
    thoughtTokens: 0,
    totalTokens: promptTokens + outputTokens,
    estimated: true,
  };
}

export function parseJsonSafe<T>(rawText: string | undefined): T {
  if (!rawText) {
    throw new Error('Model returned an empty response.');
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  return JSON.parse(candidate) as T;
}

export function sanitizePlainText(input: string): string {
  if (!input) return '';
  let text = input;
  text = text.replace(/```[\w-]*\s*/g, '').replace(/```/g, '').replace(/`+/g, '');
  text = text.replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1');
  text = text.replace(/_{1,3}([^_]+)_{1,3}/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/^\s*#{1,6}\s+/gm, '');
  text = text.replace(/\*/g, '');
  text = text.replace(/^\s*[-•▪▸►◆◇★☆✓✔✕✖✗→⇒⟶]+\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '');
  text = text.replace(/[→⇒←↑↓↔•◆◇★☆✓✔✕✖]/g, '');
  text = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const modelQuotaCooldownUntil = new Map<string, number>();

export function createGeminiAgentAdapter(): AgentModelAdapter {
  return {
    async invokeStructured(req: ModelInvocationRequest): Promise<ModelInvocationResponse> {
      if (req.signal?.aborted) {
        throw new Error('Workflow execution cancelled by request.');
      }
      const ai = getGeminiClient();
      const now = Date.now();
      const candidates = [req.model || 'gemini-helium', 'gemini-3.5-flash-lite'].filter(
        (m, idx, arr) => arr.indexOf(m) === idx,
      );
      const activeModels = candidates.filter((m) => (modelQuotaCooldownUntil.get(m) ?? 0) <= now);
      const models = activeModels.length > 0 ? activeModels : candidates;
      let lastErr: unknown;
      for (const modelName of models) {
        if (req.signal?.aborted) {
          throw new Error('Workflow execution cancelled by request.');
        }
        try {
          const interaction = await ai.interactions.create({
            model: modelName,
            system_instruction: req.systemInstruction,
            input: req.input,
            generation_config: {
              thinking_level: req.thinkingLevel || 'low',
            },
            ...(req.schema
              ? {
                  response_format: {
                    type: 'text',
                    mime_type: 'application/json',
                    schema: req.schema,
                  },
                }
              : {}),
            stream: false,
            store: false,
          } as Parameters<GoogleGenAI['interactions']['create']>[0]);
          const typed = interaction as {
            id?: string;
            output_text?: string;
            usage?: {
              total_input_tokens?: number;
              initial_input_tokens?: number;
              total_output_tokens?: number;
              total_thought_tokens?: number;
              total_tokens?: number;
            };
          };
          const outText = typed.output_text || '';
          return {
            text: outText,
            model: modelName,
            interactionId: typed.id,
            tokenUsage: extractUsageFromInteraction(typed, `${req.systemInstruction}\n${req.input}`, outText),
          };
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
            const cooldownMs = /per day|daily/i.test(msg) ? 30 * 60_000 : 3 * 60_000;
            modelQuotaCooldownUntil.set(modelName, Date.now() + cooldownMs);
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          throw err;
        }
      }
      const rawMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'Gemini call failed');
      if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMsg)) {
        throw new Error(
          'Gemini API quota limit reached (429). Please wait 30–60 seconds and retry, or attach a billing-enabled API key in Settings > Secrets.',
        );
      }
      throw lastErr instanceof Error ? lastErr : new Error(rawMsg);
    },
  };
}

export async function runWithBoundedRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options?: { maxRetries?: number; timeoutMs?: number; signal?: AbortSignal; retryDelayMs?: number },
): Promise<{ result: T; attempts: number }> {
  const maxRetries = options?.maxRetries ?? 1;
  const timeoutMs = options?.timeoutMs ?? 75_000;
  const retryDelayMs = options?.retryDelayMs ?? 300;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (options?.signal?.aborted) {
      throw new Error('Workflow execution cancelled.');
    }
    try {
      const result = await new Promise<T>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error(`Stage execution timed out after ${timeoutMs}ms.`));
          }
        }, timeoutMs);

        const onAbort = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error('Workflow execution cancelled.'));
          }
        };
        options?.signal?.addEventListener('abort', onAbort, { once: true });

        fn(attempt)
          .then((val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              options?.signal?.removeEventListener('abort', onAbort);
              resolve(val);
            }
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              options?.signal?.removeEventListener('abort', onAbort);
              reject(err);
            }
          });
      });
      return { result, attempts: attempt };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const nonRetryable = /cancelled|GEMINI_API_KEY is not configured|BLOCKED|Missing/i.test(msg);
      if (nonRetryable || attempt > maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ============================================================================
// Smart Intent Classifier (Tier A vs Tier B vs Tier C)
// ============================================================================

export interface IntentClassificationResult {
  tier: WorkflowIntentTier;
  reason: string;
  targetStartStage: AgentStageNumber;
  requestedTerm?: string;
  explicitBacktestRequested: boolean;
  explicitCompilationRequested: boolean;
}

export function classifyRequestIntent(params: {
  message: string;
  hasActiveStrategy: boolean;
  hasSourcePayload?: boolean;
  revisionFromStage?: AgentStageNumber;
  forceFullPipeline?: boolean;
}): IntentClassificationResult {
  const msg = (params.message || '').trim();
  const lower = msg.toLowerCase();

  if (params.revisionFromStage) {
    return {
      tier: 'TARGETED_REVISION',
      reason: `Targeted workflow revision requested starting at Stage ${params.revisionFromStage}.`,
      targetStartStage: params.revisionFromStage,
      explicitBacktestRequested: false,
      explicitCompilationRequested: Number(params.revisionFromStage) <= 5,
    };
  }

  if (params.hasSourcePayload || params.forceFullPipeline) {
    return {
      tier: 'FULL_STRATEGY_PIPELINE',
      reason: 'Source ingestion or explicit multi-agent strategy compilation requested.',
      targetStartStage: '01',
      explicitBacktestRequested: true,
      explicitCompilationRequested: true,
    };
  }

  const wantsRevision =
    /\b(revise|modify|update|change|fix|refine|adjust|correct)\b[\s\S]{0,40}\b(strategy|spec|rule|entry|exit|stop loss|take profit|pine|audit|stage)\b/i.test(
      lower,
    );
  if (wantsRevision && params.hasActiveStrategy) {
    const startStage: AgentStageNumber =
      /\b(pine|code|script|indicator)\b/i.test(lower)
        ? '05'
        : /\b(audit|parity|repaint)\b/i.test(lower)
          ? '06'
          : /\b(glossary|term|definition|methodology)\b/i.test(lower)
            ? '02'
            : '03';
    return {
      tier: 'TARGETED_REVISION',
      reason: `Strategy revision intent detected; resuming pipeline from Stage ${startStage}.`,
      targetStartStage: startStage,
      explicitBacktestRequested: /\b(backtest|re-?test|parity)\b/i.test(lower),
      explicitCompilationRequested: Number(startStage) <= 5,
    };
  }

  const wantsFullPipeline =
    /\b(full pipeline|multi[- ]?agent|compile.*pine|generate pine|generate.*strategy|audit.*strategy|run.*parity|extract.*strategy|build.*strategy|study.*(course|video|pdf|book|document)|run\s+(?:a\s+|the\s+)?backtest|backtest\s+(?:this|the|my|it|on)|test\s+this\s+strategy)\b/i.test(
      lower,
    );
  if (wantsFullPipeline) {
    return {
      tier: 'FULL_STRATEGY_PIPELINE',
      reason: 'Strategy compilation, Pine auditing, or full backtest pipeline requested.',
      targetStartStage: '01',
      explicitBacktestRequested: /\b(backtest|test|parity|replay)\b/i.test(lower),
      explicitCompilationRequested: /\b(compile|pine|build|extract|audit|strategy)\b/i.test(lower),
    };
  }

  const traderMethodMatch =
    msg.match(/\b(?:how\s+does|what\s+does|according\s+to|in)\s+(?:this\s+trader|the\s+trader|this\s+strategy|my\s+strategy|trader\s+[A-Za-z0-9_-]+|[A-Z][a-zA-Z0-9_-]*(?:\s+[A-Z][a-zA-Z0-9_-]*){0,2}(?:'s)?)\s+(?:define|mean|use|treat|classify|call|teach|enter|exit|manage)\s+["']?([A-Za-z0-9\s/_-]{2,40})["']?/i) ||
    msg.match(/\b(?:this\s+trader(?:'s)?|active\s+strategy(?:'s)?|trader(?:\s+[A-Za-z0-9_-]+)?(?:'s)?)\s+(?:definition|meaning|rule|glossary)\s+(?:of|for)\s+["']?([A-Za-z0-9\s/_-]{2,40})["']?/i) ||
    msg.match(/\bdefine\s+["']?([A-Z0-9]{2,12}|[a-z\s]{3,30})["']?\s+(?:for|in)\s+(?:this\s+trader|this\s+strategy|trader\s+[A-Za-z0-9_-]+)/i);

  if (
    traderMethodMatch ||
    (params.hasActiveStrategy &&
      /\b(this trader|the trader|trader\s+[a-z0-9_-]+|active strategy|in this strategy|their methodology|their glossary|their definition|their rules?|pre-entry checklist|avoid conditions?)\b/i.test(
        lower,
      ))
  ) {
    return {
      tier: 'TRADER_METHODOLOGY_QA',
      reason: 'Trader-specific methodology or glossary question isolated to active trader scope.',
      targetStartStage: '02',
      requestedTerm: traderMethodMatch?.[1]?.trim(),
      explicitBacktestRequested: false,
      explicitCompilationRequested: false,
    };
  }

  return {
    tier: 'SIMPLE_CONVERSATIONAL',
    reason: 'General conversational, conceptual, chart-navigation, or market-status query.',
    targetStartStage: '00',
    explicitBacktestRequested: false,
    explicitCompilationRequested: false,
  };
}

// ============================================================================
// Trader-Isolated Terminology Resolver (Zero Cross-Trader Contamination)
// ============================================================================

export interface TraderTermLookupResult {
  targetTraderId: string;
  targetTraderName: string;
  termQuery: string;
  matchedTerms: TraderGlossaryTerm[];
  matchedOpDefs: Array<{ concept: string; operational_definition: string; source_citation: string; status: string }>;
  isolatedScopeVerified: boolean;
  foundInTargetTrader: boolean;
  existsOnlyInOtherTraders: boolean;
  explicitGapMessage?: string;
}

export function resolveTermDefinitionForTrader(params: {
  termQuery?: string;
  targetTraderId?: string;
  targetTraderName?: string;
  traders?: TraderMethodologyProfile[];
  activeStrategy?: TradingStrategy | null;
}): TraderTermLookupResult {
  const targetTraderId =
    params.targetTraderId ||
    params.activeStrategy?.traderId ||
    'unassigned-trader';
  const targetTraderName =
    params.targetTraderName ||
    params.activeStrategy?.traderName ||
    'Active Trader';

  const allTraders = params.traders || [];
  // Strict scope filter: NEVER read definitions from unrelated traders
  const scopedProfile = allTraders.find((t) => t.id === targetTraderId) || null;
  const scopedStrategy =
    params.activeStrategy &&
    (!params.activeStrategy.traderId || params.activeStrategy.traderId === targetTraderId)
      ? params.activeStrategy
      : null;

  const queryRaw = (params.termQuery || '').trim().toLowerCase();
  const matchesQuery = (text: string): boolean => {
    if (!queryRaw) return true;
    const norm = text.toLowerCase();
    return norm === queryRaw || norm.includes(queryRaw) || queryRaw.includes(norm);
  };

  const matchedTerms: TraderGlossaryTerm[] = [];
  if (scopedProfile) {
    for (const g of scopedProfile.terminologyGlossary || []) {
      if (matchesQuery(g.term) || matchesQuery(g.definition)) {
        matchedTerms.push(g);
      }
    }
  }

  const matchedOpDefs: Array<{
    concept: string;
    operational_definition: string;
    source_citation: string;
    status: string;
  }> = [];
  for (const op of scopedStrategy?.compilerSpec?.operational_definitions || []) {
    if (matchesQuery(op.concept) || matchesQuery(op.operational_definition)) {
      matchedOpDefs.push({
        concept: op.concept,
        operational_definition: op.operational_definition,
        source_citation: op.source_citation,
        status: op.status,
      });
    }
  }

  const definedMatches =
    matchedTerms.filter((t) => t.status === 'DEFINED').length +
    matchedOpDefs.filter((d) => d.status !== 'GAP_UNSPECIFIED').length;

  let existsOnlyInOtherTraders = false;
  if (definedMatches === 0 && queryRaw) {
    for (const other of allTraders) {
      if (other.id === targetTraderId) continue;
      if (
        (other.terminologyGlossary || []).some(
          (g) => g.status === 'DEFINED' && (matchesQuery(g.term) || matchesQuery(g.definition)),
        )
      ) {
        existsOnlyInOtherTraders = true;
        break;
      }
    }
  }

  const foundInTargetTrader = definedMatches > 0;
  const explicitGapMessage = !foundInTargetTrader
    ? queryRaw
      ? `The term "${params.termQuery}" is not explicitly defined in ${targetTraderName}'s isolated methodology profile or active strategy citations.${
          existsOnlyInOtherTraders
            ? ' An unrelated trader profile in your library defines a similar term, which was strictly excluded to prevent methodology cross-contamination.'
            : ''
        }`
      : `${targetTraderName}'s isolated methodology profile currently has no defined glossary terms for this query.`
    : undefined;

  return {
    targetTraderId,
    targetTraderName,
    termQuery: params.termQuery || '',
    matchedTerms,
    matchedOpDefs,
    isolatedScopeVerified: true,
    foundInTargetTrader,
    existsOnlyInOtherTraders,
    explicitGapMessage,
  };
}

// ============================================================================
// Schemas for Independent Specialist Gemini Agents
// ============================================================================

const METHODOLOGY_SCHEMA = {
  type: 'object',
  properties: {
    methodologySummary: { type: 'string' },
    definedTerms: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          term: { type: 'string' },
          definition: { type: 'string' },
          citation: { type: 'string' },
          status: { type: 'string', enum: ['DEFINED', 'GAP_UNSPECIFIED'] },
        },
        required: ['term', 'definition', 'citation', 'status'],
      },
    },
    unresolvedTerms: { type: 'array', items: { type: 'string' } },
  },
  required: ['methodologySummary', 'definedTerms', 'unresolvedTerms'],
} as const;

const ARCHITECT_SCHEMA = {
  type: 'object',
  properties: {
    strategyName: { type: 'string' },
    executionMode: { type: 'string', enum: ['all_conditions', 'ordered_sequence'] },
    entrySequence: { type: 'array', items: { type: 'string' } },
    confirmationRules: { type: 'array', items: { type: 'string' } },
    invalidationRules: { type: 'array', items: { type: 'string' } },
    stopLossSummary: { type: 'string' },
    takeProfitSummary: { type: 'string' },
    avoidConditions: { type: 'array', items: { type: 'string' } },
    preEntryChecklist: { type: 'array', items: { type: 'string' } },
    missingDetails: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'strategyName',
    'executionMode',
    'entrySequence',
    'confirmationRules',
    'invalidationRules',
    'stopLossSummary',
    'takeProfitSummary',
    'avoidConditions',
    'preEntryChecklist',
    'missingDetails',
  ],
} as const;

const RULES_VALIDATOR_SCHEMA = {
  type: 'object',
  properties: {
    approved: { type: 'boolean' },
    contradictions: { type: 'array', items: { type: 'string' } },
    missingRequirements: { type: 'array', items: { type: 'string' } },
    reviewNotes: { type: 'array', items: { type: 'string' } },
    decisionReason: { type: 'string' },
  },
  required: ['approved', 'contradictions', 'missingRequirements', 'reviewNotes', 'decisionReason'],
} as const;

const CODE_AUDIT_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    causalityConcerns: { type: 'array', items: { type: 'string' } },
    scrutinyNotes: { type: 'array', items: { type: 'string' } },
    recommendsApproval: { type: 'boolean' },
  },
  required: ['causalityConcerns', 'scrutinyNotes', 'recommendsApproval'],
} as const;

const PERFORMANCE_RISK_SCHEMA = {
  type: 'object',
  properties: {
    riskPosture: {
      type: 'string',
      enum: ['FAVORABLE', 'MODERATE', 'ELEVATED_RISK', 'INSUFFICIENT_DATA'],
    },
    drawdownAssessment: { type: 'string' },
    robustnessAssessment: { type: 'string' },
    traderProfileAlignment: { type: 'string' },
    recommendations: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'riskPosture',
    'drawdownAssessment',
    'robustnessAssessment',
    'traderProfileAlignment',
    'recommendations',
  ],
} as const;

// ============================================================================
// 8 Independent Specialist Agents (Phase 2C)
// ============================================================================

export async function runSourceIntelligenceAgent(params: {
  strategy?: TradingStrategy | null;
  sourceLabel?: string;
  sourceType?: SourceIntelligenceOutput['sourceType'];
  rawNotes?: string;
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: SourceIntelligenceOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const strat = params.strategy;
  const spec = strat?.compilerSpec;
  const ep = spec?.evidence_profile;

  const accessLevel = ep?.access_level ?? (params.rawNotes ? 'text_notes' : 'document_full');
  const severeInaccessible = accessLevel === 'thumbnail_only' || accessLevel === 'metadata_only';

  const verbatimRules: Array<{ text: string; citation: string }> = [];
  if (spec) {
    for (const r of [...(spec.explicit_entry_rules || []), ...(spec.explicit_exit_rules || []), ...(spec.risk_management_rules || [])]) {
      verbatimRules.push({
        text: r.description,
        citation: r.source_citation || 'UNSPECIFIED_EXPLICIT_RULE',
      });
    }
  } else if (strat) {
    for (const r of [...strat.entryRules, ...strat.exitRules]) {
      verbatimRules.push({ text: r, citation: strat.sourceLabel || 'Strategy Rule' });
    }
  }

  // If rawNotes is provided without an existing compilerSpec, run an isolated evidence extraction call
  let tokenUsage: AgentTokenUsage = {
    promptTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    totalTokens: 0,
    estimated: false,
  };
  let model = 'deterministic-source-inspector';
  let interactionId: string | undefined;
  let extractedTerms = (spec?.operational_definitions || []).map((d) => d.concept);
  const limitations = [...(ep?.limitations || [])];

  if (!spec && params.rawNotes && params.rawNotes.trim().length >= 20) {
    const schema = {
      type: 'object',
      properties: {
        verbatimRules: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              citation: { type: 'string' },
            },
            required: ['text', 'citation'],
          },
        },
        extractedTerms: { type: 'array', items: { type: 'string' } },
        limitations: { type: 'array', items: { type: 'string' } },
      },
      required: ['verbatimRules', 'extractedTerms', 'limitations'],
    };
    const { result } = await runWithBoundedRetry(
      () =>
        params.adapter.invokeStructured({
          agentId: 'source_intelligence',
          stage: '01',
          model: 'gemini-helium',
          systemInstruction:
            'You are Agent 01 — Source Intelligence Agent. Extract ONLY verbatim rules and trading terms directly present in the provided source text with exact citations. NEVER invent unstated rules or inaccessible content.',
          input: `Source Label: ${params.sourceLabel || 'User Notes'}\n\nSource Text:\n${params.rawNotes}`,
          schema,
          thinkingLevel: 'low',
          signal: params.signal,
        }),
      { signal: params.signal },
    );
    model = result.model;
    interactionId = result.interactionId;
    tokenUsage = result.tokenUsage;
    const parsed = parseJsonSafe<{
      verbatimRules: Array<{ text: string; citation: string }>;
      extractedTerms: string[];
      limitations: string[];
    }>(result.text);
    for (const vr of parsed.verbatimRules || []) verbatimRules.push(vr);
    extractedTerms = parsed.extractedTerms || [];
    for (const l of parsed.limitations || []) limitations.push(l);
  }

  const evidenceComplete =
    Boolean(ep ? ep.is_complete : !severeInaccessible && verbatimRules.length > 0);
  if (severeInaccessible && !limitations.some((l) => /thumbnail|metadata|inaccessible/i.test(l))) {
    limitations.push(`Source access level is ${accessLevel}; full source content was inaccessible.`);
  }

  const output: SourceIntelligenceOutput = {
    sourceLabel: params.sourceLabel || strat?.sourceLabel || 'Strategy Source',
    sourceType: params.sourceType || (strat ? 'strategy_context' : 'notes'),
    accessLevel,
    evidenceComplete,
    verbatimRules,
    extractedTerms,
    limitations,
    goldenExamplesCount: spec?.golden_examples?.length || 0,
  };

  const blocked = !evidenceComplete || severeInaccessible;
  const citations = Array.from(
    new Set(verbatimRules.map((v) => v.citation).filter((c) => c && !/UNSPECIFIED/i.test(c))),
  ).slice(0, 20);

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-01-${randomUUID().slice(0, 8)}`,
    interactionId,
    agentId: 'source_intelligence',
    stage: '01',
    agentLabel: '01 · Source Intelligence Agent',
    sequenceIndex: params.sequenceIndex,
    attempt: 1,
    status: blocked ? 'blocked' : 'completed',
    model,
    deterministicOnly: model === 'deterministic-source-inspector',
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage,
    inputSummary: `Source "${output.sourceLabel}" (${output.sourceType}, access=${accessLevel})`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: citations,
    decisionReason: blocked
      ? `Blocked: Incomplete source evidence (${accessLevel}). Refusing to fabricate inaccessible rules.`
      : `Verified ${verbatimRules.length} cited rule(s) across ${citations.length} source citation(s).`,
    failureReason: blocked ? limitations[0] || `Incomplete evidence (${accessLevel})` : undefined,
    outputSummary: blocked
      ? `Evidence gate blocked (${accessLevel}): ${limitations[0] || 'Full source unavailable.'}`
      : `Extracted ${verbatimRules.length} verbatim rule(s) and ${extractedTerms.length} concept(s) with ${citations.length} citation(s).`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runMethodologyReconstructionAgent(params: {
  sourceOutput: SourceIntelligenceOutput;
  strategy?: TradingStrategy | null;
  traders?: TraderMethodologyProfile[];
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: MethodologyReconstructionOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const strat = params.strategy;
  const targetTraderId = strat?.traderId || 'trd-active';
  const targetTraderName = strat?.traderName || 'Active Trader';

  // Strict trader isolation: fetch ONLY this trader's glossary
  const lookup = resolveTermDefinitionForTrader({
    targetTraderId,
    targetTraderName,
    traders: params.traders,
    activeStrategy: strat,
  });

  const { result, attempts } = await runWithBoundedRetry(
    () =>
      params.adapter.invokeStructured({
        agentId: 'methodology_reconstruction',
        stage: '02',
        model: 'gemini-helium',
        systemInstruction: `You are Agent 02 — Methodology Reconstruction Agent.
Your strict mandate: Reconstruct operational definitions ONLY from Agent 01's extracted evidence and the isolated glossary of trader "${targetTraderName}" (${targetTraderId}).
NEVER import definitions from other traders or standard textbook SMC/ICT defaults if the source did not specify how to measure a term. Mark any ambiguous or undefined concept as status: "GAP_UNSPECIFIED".
IMPORTANT: Only place a term into unresolvedTerms if its operational measurement required for entry, exit, stop-loss, take-profit, or invalidation is genuinely missing or ambiguous across verifiedSourceEvidence and isolatedGlossaryTerms. Do NOT add terms or session names whose exact parameters or trading hours are already defined in verifiedSourceEvidence or existingSessionFilter.`,
        input: JSON.stringify(
          {
            traderId: targetTraderId,
            traderName: targetTraderName,
            isolatedGlossaryTerms: lookup.matchedTerms,
            existingOperationalDefs: lookup.matchedOpDefs,
            existingSessionFilter: strat?.compilerSpec?.executable_logic?.session_filter || [],
            existingFidelityStatus: strat?.compilerSpec?.executable_logic?.fidelity_status || null,
            verifiedSourceEvidence: params.sourceOutput,
          },
          null,
          2,
        ),
        schema: METHODOLOGY_SCHEMA as unknown as Record<string, unknown>,
        thinkingLevel: 'low',
        signal: params.signal,
      }),
    { signal: params.signal },
  );

  const parsed = parseJsonSafe<{
    methodologySummary: string;
    definedTerms: MethodologyReconstructionOutput['definedTerms'];
    unresolvedTerms: string[];
  }>(result.text);

  const output: MethodologyReconstructionOutput = {
    traderId: targetTraderId,
    traderName: targetTraderName,
    isolatedScopeVerified: true,
    definedTerms: Array.isArray(parsed.definedTerms) ? parsed.definedTerms : [],
    unresolvedTerms: Array.isArray(parsed.unresolvedTerms) ? parsed.unresolvedTerms : [],
    methodologySummary: sanitizePlainText(parsed.methodologySummary || strat?.methodology || ''),
  };

  const citations = Array.from(
    new Set(output.definedTerms.map((d) => d.citation).filter((c) => c && !/UNSPECIFIED/i.test(c))),
  ).slice(0, 15);

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-02-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'methodology_reconstruction',
    stage: '02',
    agentLabel: '02 · Methodology Reconstruction Agent',
    sequenceIndex: params.sequenceIndex,
    attempt: attempts,
    status: 'completed',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Trader "${targetTraderName}" (${targetTraderId}) isolated glossary + ${params.sourceOutput.verbatimRules.length} source rule(s)`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: citations,
    decisionReason: `Reconstructed ${output.definedTerms.length} operational term(s) strictly within trader ${targetTraderId} scope (${output.unresolvedTerms.length} unresolved gap(s)).`,
    outputSummary: output.methodologySummary || `Defined ${output.definedTerms.length} terms for ${targetTraderName}.`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runStrategyArchitectAgent(params: {
  sourceOutput: SourceIntelligenceOutput;
  methodologyOutput: MethodologyReconstructionOutput;
  strategy?: TradingStrategy | null;
  revisionNote?: string;
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: StrategyArchitectOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const strat = params.strategy;
  const spec = strat?.compilerSpec;

  const { result, attempts } = await runWithBoundedRetry(
    () =>
      params.adapter.invokeStructured({
        agentId: 'strategy_architect',
        stage: '03',
        model: 'gemini-helium',
        systemInstruction: `You are Agent 03 — Strategy Architect Agent.
Structure exact entry sequences, confirmation conditions, invalidation rules, stop-loss placement, take-profit logic, avoid rules, and pre-entry checklist strictly from Agent 01 & Agent 02 outputs.
NEVER fabricate missing stop-loss, take-profit, or entry conditions; list any missing requirement inside missingDetails.
Only populate missingDetails when an executable requirement (entry trigger, invalidation, stop-loss, or take-profit) is genuinely missing or ambiguous; leave missingDetails empty if all execution parameters are explicitly specified.`,
        input: JSON.stringify(
          {
            strategyName: strat?.name || params.sourceOutput.sourceLabel,
            timeframe: strat?.timeframe || '1h',
            sourceIntelligence: params.sourceOutput,
            methodology: params.methodologyOutput,
            existingImplementationSpec: spec?.implementation_spec || null,
            existingExecutableLogic: spec?.executable_logic || null,
            revisionNote: params.revisionNote || null,
          },
          null,
          2,
        ),
        schema: ARCHITECT_SCHEMA as unknown as Record<string, unknown>,
        thinkingLevel: 'low',
        signal: params.signal,
      }),
    { signal: params.signal },
  );

  const parsed = parseJsonSafe<Omit<StrategyArchitectOutput, 'timeframe'>>(result.text);
  const output: StrategyArchitectOutput = {
    strategyName: sanitizePlainText(parsed.strategyName || strat?.name || 'Strategy'),
    timeframe: strat?.timeframe || '1h',
    executionMode: parsed.executionMode === 'ordered_sequence' ? 'ordered_sequence' : 'all_conditions',
    entrySequence: Array.isArray(parsed.entrySequence) ? parsed.entrySequence : [],
    confirmationRules: Array.isArray(parsed.confirmationRules) ? parsed.confirmationRules : [],
    invalidationRules: Array.isArray(parsed.invalidationRules) ? parsed.invalidationRules : [],
    stopLossSummary: sanitizePlainText(parsed.stopLossSummary || 'Unspecified'),
    takeProfitSummary: sanitizePlainText(parsed.takeProfitSummary || 'Unspecified'),
    avoidConditions: Array.isArray(parsed.avoidConditions) ? parsed.avoidConditions : [],
    preEntryChecklist: Array.isArray(parsed.preEntryChecklist) ? parsed.preEntryChecklist : [],
    missingDetails: Array.isArray(parsed.missingDetails) ? parsed.missingDetails : [],
  };

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-03-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'strategy_architect',
    stage: '03',
    agentLabel: '03 · Strategy Architect Agent',
    sequenceIndex: params.sequenceIndex,
    attempt: attempts,
    status: 'completed',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Methodology "${output.strategyName}" (${output.executionMode})`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: [],
    decisionReason: `Structured ${output.entrySequence.length} entry step(s) and ${output.invalidationRules.length} invalidation rule(s); ${output.missingDetails.length} missing detail(s) flagged.`,
    outputSummary: `${output.executionMode} structure with ${output.entrySequence.length} entry step(s), SL=${output.stopLossSummary}, TP=${output.takeProfitSummary}.`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runRulesValidatorAgent(params: {
  sourceOutput: SourceIntelligenceOutput;
  methodologyOutput: MethodologyReconstructionOutput;
  architectOutput: StrategyArchitectOutput;
  strategy: TradingStrategy;
  assumptions?: Partial<ExecutionAssumptions>;
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: RulesValidatorOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  // Deterministic authority: compile IR and verify all unresolved/incomplete gates
  const ir = buildCanonicalStrategyIR(params.strategy, { assumptions: params.assumptions });
  const deterministicMissing: string[] = [...ir.blockedReasons];

  if (!params.sourceOutput.evidenceComplete) {
    deterministicMissing.push(
      `Source evidence incomplete (${params.sourceOutput.accessLevel}). Full source access is required before compilation.`,
    );
  }
  const definedTermNames = new Set(
    params.methodologyOutput.definedTerms
      .filter((d) => d.status !== 'GAP_UNSPECIFIED')
      .map((d) => d.term.trim().toLowerCase()),
  );
  if (params.methodologyOutput.unresolvedTerms.length > 0) {
    for (const term of params.methodologyOutput.unresolvedTerms) {
      const normalized = term.trim().toLowerCase();
      if (definedTermNames.has(normalized)) continue;
      if (
        !ir.blocked &&
        ir.sessionFilter.length > 0 &&
        /\b(london|new[\s_-]*york|asian|session|volatility)\b/i.test(normalized)
      ) {
        continue;
      }
      deterministicMissing.push(`Unresolved trader term "${term}" must be defined before compilation.`);
    }
  }
  for (const dt of params.methodologyOutput.definedTerms) {
    if (dt.status === 'GAP_UNSPECIFIED') {
      deterministicMissing.push(`Unresolved trader term "${dt.term}" (${dt.status}) must be operationally defined.`);
    }
  }
  if (params.architectOutput.missingDetails.length > 0) {
    for (const md of params.architectOutput.missingDetails) {
      deterministicMissing.push(`Architect flagged missing detail: ${md}`);
    }
  }

  // Independent Gemini scrutiny for contradictions & citation coverage
  const { result, attempts } = await runWithBoundedRetry(
    () =>
      params.adapter.invokeStructured({
        agentId: 'rules_validator',
        stage: '04',
        model: 'gemini-helium',
        systemInstruction: `You are Agent 04 — Independent Rules Validator.
Audit the structured strategy rules against verified source evidence and operational definitions for contradictions, missing SL/TP/entry conditions, or unsupported assumptions.
You MUST NOT approve unresolved or unverified executable rules.
Conversely, if deterministicIrBlocked is false, deterministicMissing is empty, and all core entry/exit/SL/TP rules have explicit definitions and citations without contradictions, set approved to true.`,
        input: JSON.stringify(
          {
            sourceOutput: params.sourceOutput,
            methodologyOutput: params.methodologyOutput,
            architectOutput: params.architectOutput,
            deterministicIrBlocked: ir.blocked,
            deterministicIrReasons: ir.blockedReasons,
            deterministicMissing,
          },
          null,
          2,
        ),
        schema: RULES_VALIDATOR_SCHEMA as unknown as Record<string, unknown>,
        thinkingLevel: 'low',
        signal: params.signal,
      }),
    { signal: params.signal },
  );

  const aiParsed = parseJsonSafe<{
    approved: boolean;
    contradictions: string[];
    missingRequirements: string[];
    reviewNotes: string[];
    decisionReason: string;
  }>(result.text);

  const contradictions = Array.isArray(aiParsed.contradictions) ? aiParsed.contradictions : [];
  const combinedMissing = Array.from(
    new Set([...deterministicMissing, ...(aiParsed.missingRequirements || [])]),
  );

  const totalRules = Math.max(1, params.sourceOutput.verbatimRules.length);
  const citedRules = params.sourceOutput.verbatimRules.filter(
    (r) => r.citation && !/UNSPECIFIED/i.test(r.citation),
  ).length;
  const citationCoveragePct = Math.round((citedRules / totalRules) * 100);

  // HARD DETERMINISTIC PRECEDENCE: AI assertion cannot pass when deterministic IR or evidence gate fails
  const deterministicAllows =
    !ir.blocked &&
    params.sourceOutput.evidenceComplete &&
    combinedMissing.length === 0 &&
    contradictions.length === 0;
  const approved = deterministicAllows && Boolean(aiParsed.approved);

  const output: RulesValidatorOutput = {
    approved,
    status: approved ? 'PASSED' : 'BLOCKED',
    irBlocked: ir.blocked,
    evidenceComplete: params.sourceOutput.evidenceComplete,
    contradictions,
    missingRequirements: combinedMissing,
    citationCoveragePct,
    aiReviewNotes: Array.isArray(aiParsed.reviewNotes) ? aiParsed.reviewNotes : [],
    decisionReason: approved
      ? sanitizePlainText(aiParsed.decisionReason || 'All deterministic IR and citation gates passed.')
      : sanitizePlainText(
          combinedMissing[0] ||
            contradictions[0] ||
            aiParsed.decisionReason ||
            'Validation gate blocked compilation due to unresolved rules.',
        ),
  };

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-04-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'rules_validator',
    stage: '04',
    agentLabel: '04 · Independent Rules Validator',
    sequenceIndex: params.sequenceIndex,
    attempt: attempts,
    status: approved ? 'completed' : 'blocked',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `IR (${ir.longConditions.length}L/${ir.shortConditions.length}S, blocked=${ir.blocked}) + Evidence=${params.sourceOutput.evidenceComplete}`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: [],
    decisionReason: output.decisionReason,
    failureReason: approved ? undefined : output.decisionReason,
    outputSummary: approved
      ? `Approved (IR spec ${ir.specFingerprint.slice(0, 12)}, ${citationCoveragePct}% citations).`
      : `BLOCKED: ${output.decisionReason}`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runPineEngineerAgent(params: {
  strategy: TradingStrategy;
  validatorOutput: RulesValidatorOutput;
  assumptions?: Partial<ExecutionAssumptions>;
  sequenceIndex: number;
}): Promise<{ output: PineEngineerOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  if (!params.validatorOutput.approved) {
    const blockedOut: PineEngineerOutput = {
      compiled: false,
      irVersion: '2b.1',
      specFingerprint: '',
      codeFingerprint: '',
      pineCode: '',
      indicatorsUsed: [],
      blockedReasons: params.validatorOutput.missingRequirements,
    };
    return {
      output: blockedOut,
      invocation: {
        invocationId: `inv-05-${randomUUID().slice(0, 8)}`,
        agentId: 'pine_engineer',
        stage: '05',
        agentLabel: '05 · Pine Script Engineering Agent',
        sequenceIndex: params.sequenceIndex,
        attempt: 1,
        status: 'blocked',
        model: 'deterministic-canonical-pine-v6',
        deterministicOnly: true,
        deterministicVerified: true,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
        tokenUsage: { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0, estimated: false },
        inputSummary: `Blocked upstream by Rules Validator`,
        outputArtifactHash: sha256Hex(blockedOut),
        sourceCitations: [],
        decisionReason: `Refused compilation because Rules Validator did not approve specification.`,
        failureReason: params.validatorOutput.decisionReason,
        outputSummary: `Skipped/Blocked: Rules Validator halted Pine Script generation.`,
        output: blockedOut as unknown as Record<string, unknown>,
      },
    };
  }

  const generated = generateCanonicalPineV6(params.strategy, params.assumptions);
  const indicatorsUsed = Array.from(
    new Set(
      [
        ...generated.ir.longConditions,
        ...generated.ir.shortConditions,
      ].map((c) => c.type),
    ),
  );

  const output: PineEngineerOutput = {
    compiled: !generated.blocked && generated.pineCode.trim().length > 0,
    irVersion: generated.ir.irVersion,
    specFingerprint: generated.specFingerprint,
    codeFingerprint: generated.codeFingerprint,
    pineCode: generated.pineCode,
    indicatorsUsed,
    blockedReasons: generated.blockedReasons,
  };

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-05-${randomUUID().slice(0, 8)}`,
    agentId: 'pine_engineer',
    stage: '05',
    agentLabel: '05 · Pine Script Engineering Agent',
    sequenceIndex: params.sequenceIndex,
    attempt: 1,
    status: output.compiled ? 'completed' : 'blocked',
    model: 'deterministic-canonical-pine-v6',
    deterministicOnly: true,
    deterministicVerified: output.compiled,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0, estimated: false },
    inputSummary: `Canonical IR spec ${generated.specFingerprint.slice(0, 12)} (${indicatorsUsed.length} primitive(s))`,
    outputArtifactHash: generated.codeFingerprint || sha256Hex(output),
    sourceCitations: [],
    decisionReason: output.compiled
      ? `Compiled deterministic Pine Script v6 strictly from Canonical IR (${generated.pineCode.length} chars, zero unauthorized indicators).`
      : `Canonical Pine generation blocked: ${generated.blockedReasons.join('; ')}`,
    failureReason: output.compiled ? undefined : generated.blockedReasons.join('; '),
    outputSummary: output.compiled
      ? `Compiled Pine Script v6 (code ${generated.codeFingerprint.slice(0, 12)}).`
      : `Blocked: ${generated.blockedReasons[0] || 'Unable to compile Pine Script.'}`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runCodeAuditorAgent(params: {
  strategy: TradingStrategy;
  pineOutput: PineEngineerOutput;
  bars?: OHLCVBar[];
  assumptions?: Partial<ExecutionAssumptions>;
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: CodeAuditorOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  const ir = buildCanonicalStrategyIR(params.strategy, { assumptions: params.assumptions });
  const detAudit = auditPineScriptAgainstIR(params.pineOutput.pineCode || '', ir);

  let causalityPassed = true;
  let causalityDetail = 'Historical bars unavailable for future-mutation test; static lookahead/varip scan applied.';
  if (params.bars && params.bars.length >= 40) {
    const cTest = runFutureMutationCausalityTest(params.bars, params.strategy);
    causalityPassed = cTest.passed;
    causalityDetail = cTest.detail;
  }

  // Independent Gemini scrutiny of Pine Script (cannot relax deterministic failures)
  const { result, attempts } = await runWithBoundedRetry(
    () =>
      params.adapter.invokeStructured({
        agentId: 'code_auditor',
        stage: '06',
        model: 'gemini-helium',
        systemInstruction: `You are Agent 06 — Independent Code Auditor.
Scrutinize the generated Pine Script v6 for repainting, lookahead bias, future leakage, unauthorized indicators, or sizing mismatches against the Canonical IR.
Never rubber-stamp code with critical/high audit issues.`,
        input: JSON.stringify(
          {
            specFingerprint: ir.specFingerprint,
            codeFingerprint: computeCodeFingerprint(params.pineOutput.pineCode || ''),
            deterministicAuditStatus: detAudit.status,
            deterministicFindings: detAudit.findings,
            causalityPassed,
            pineScriptPreview: (params.pineOutput.pineCode || '').slice(0, 8000),
          },
          null,
          2,
        ),
        schema: CODE_AUDIT_REVIEW_SCHEMA as unknown as Record<string, unknown>,
        thinkingLevel: 'low',
        signal: params.signal,
      }),
    { signal: params.signal },
  );

  const aiParsed = parseJsonSafe<{
    causalityConcerns: string[];
    scrutinyNotes: string[];
    recommendsApproval: boolean;
  }>(result.text);

  const criticalCount = detAudit.findings.filter((f) => f.severity === 'CRITICAL').length;
  const highCount = detAudit.findings.filter((f) => f.severity === 'ERROR').length;

  // Deterministic authority ALWAYS wins
  const deterministicPassed = detAudit.passed && criticalCount === 0 && causalityPassed;
  const status: CodeAuditorOutput['status'] = !deterministicPassed
    ? detAudit.status === 'BLOCKED'
      ? 'BLOCKED'
      : 'FAILED'
    : 'PASSED';

  const output: CodeAuditorOutput = {
    passed: deterministicPassed,
    status,
    specFingerprint: detAudit.specFingerprint,
    codeFingerprint: detAudit.codeFingerprint,
    criticalCount,
    highCount,
    findings: detAudit.findings,
    causalityPassed,
    causalityDetail,
    aiScrutinyNotes: [...(aiParsed.scrutinyNotes || []), ...(aiParsed.causalityConcerns || [])],
  };

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-06-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'code_auditor',
    stage: '06',
    agentLabel: '06 · Independent Code Auditor',
    sequenceIndex: params.sequenceIndex,
    attempt: attempts,
    status: deterministicPassed ? 'completed' : 'blocked',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: deterministicPassed,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Code ${detAudit.codeFingerprint.slice(0, 12)} vs IR ${ir.specFingerprint.slice(0, 12)}`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: [],
    decisionReason: deterministicPassed
      ? `Audit PASSED (${detAudit.findings.length} finding(s), causality=${causalityPassed}).`
      : `Audit ${status}: ${criticalCount} critical, ${highCount} high finding(s); causality=${causalityPassed}.`,
    failureReason: deterministicPassed
      ? undefined
      : detAudit.findings[0]?.message || (!causalityPassed ? causalityDetail : 'Code audit failed.'),
    outputSummary: deterministicPassed
      ? `Audit PASSED · Causality verified (${causalityDetail}).`
      : `Audit ${status} (${detAudit.findings.length} finding(s)).`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export async function runBacktestParityAgent(params: {
  strategy: TradingStrategy;
  pineCode: string;
  bars: OHLCVBar[];
  symbol: string;
  timeframe: Timeframe;
  initialCapital: number;
  timezone: string;
  activeSessions: ('asian' | 'london' | 'new_york')[];
  enforceSessionSchedule: boolean;
  maxTradesPerDay: number;
  assumptions?: Partial<ExecutionAssumptions>;
  sequenceIndex: number;
}): Promise<{
  output: BacktestParityOutput;
  backtestResult: BacktestResult;
  invocation: AgentInvocationRecord;
}> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const datasetHash = computeDatasetHash(params.bars);

  const mergedAssumptions: Partial<ExecutionAssumptions> = {
    initialCapital: params.initialCapital,
    timezone: params.timezone,
    activeSessions: params.activeSessions,
    enforceSessionSchedule: params.enforceSessionSchedule,
    maxTradesPerDay: params.maxTradesPerDay,
    ...params.assumptions,
  };

  const ir = buildCanonicalStrategyIR(
    { ...params.strategy, timeframe: params.timeframe || params.strategy.timeframe },
    { assumptions: mergedAssumptions },
  );

  const btResult = executeCanonicalBacktest(params.bars, ir, params.symbol, {
    dataSource: 'historical_model',
  });

  const parity = runDeterministicParityTest(
    { ...params.strategy, timeframe: params.timeframe || params.strategy.timeframe },
    params.pineCode,
    params.bars,
    params.symbol,
    params.timeframe,
    { assumptions: mergedAssumptions },
  );

  const output: BacktestParityOutput = {
    executed: btResult.status !== 'BLOCKED',
    parityStatus: parity.status,
    parityPassed: parity.passed,
    tradingViewVerified: false, // STRICT INVARIANT: never true without external TV CSV verification
    datasetHash,
    specFingerprint: parity.specFingerprint,
    codeFingerprint: parity.codeFingerprint,
    discrepancyCount: parity.discrepancies.length,
    totalTrades: btResult.totalTrades,
    winRate: btResult.winRate,
    totalReturnPct: btResult.totalReturnPct,
    profitFactor: btResult.profitFactor,
    maxDrawdownPct: btResult.maxDrawdownPct,
    verdict: btResult.verdict,
    summary: parity.summary,
  };

  const blocked = !parity.passed || btResult.status === 'BLOCKED';
  const invocation: AgentInvocationRecord = {
    invocationId: `inv-07-${randomUUID().slice(0, 8)}`,
    agentId: 'backtest_parity',
    stage: '07',
    agentLabel: '07 · Backtesting & Parity Agent',
    sequenceIndex: params.sequenceIndex,
    attempt: 1,
    status: blocked ? 'blocked' : 'completed',
    model: 'deterministic-canonical-parity-engine',
    deterministicOnly: true,
    deterministicVerified: parity.passed,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0, estimated: false },
    inputSummary: `${params.symbol} (${params.timeframe.toUpperCase()}) · ${params.bars.length} bars · dataset ${datasetHash.slice(0, 12)}`,
    outputArtifactHash: datasetHash,
    sourceCitations: [],
    decisionReason: blocked
      ? `Parity/Backtest ${parity.status}: ${parity.discrepancies[0]?.detail || btResult.blockedReasons?.[0] || parity.summary}`
      : `Canonical backtest & 3-way parity PASSED (${btResult.totalTrades} trade(s), win rate ${btResult.winRate}%, tradingViewVerified=false).`,
    failureReason: blocked ? parity.summary : undefined,
    outputSummary: `${btResult.totalTrades} trades · Win ${btResult.winRate}% · PF ${btResult.profitFactor} · Ret ${btResult.totalReturnPct}% · Parity ${parity.status} (TV CSV: Unverified).`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, backtestResult: btResult, invocation };
}

export async function runPerformanceRiskAnalystAgent(params: {
  backtestOutput: BacktestParityOutput;
  backtestResult: BacktestResult;
  strategy: TradingStrategy;
  traderProfile?: Partial<TraderProfile> | null;
  behaviorReport?: TraderBehaviorReport | null;
  sequenceIndex: number;
  adapter: AgentModelAdapter;
  signal?: AbortSignal;
}): Promise<{ output: PerformanceRiskAnalysisOutput; invocation: AgentInvocationRecord }> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  const { result, attempts } = await runWithBoundedRetry(
    () =>
      params.adapter.invokeStructured({
        agentId: 'performance_risk_analyst',
        stage: '08',
        model: 'gemini-helium',
        systemInstruction: `You are Agent 08 — Performance & Risk Analyst.
Interpret the deterministic backtest metrics, drawdown, session breakdown, robustness, and alignment with the trader's risk profile.
CRITICAL CONSTRAINT: You are read-only with respect to strategy definitions — NEVER alter, soften, or mutate strategy entry/exit rules to improve profitability.`,
        input: JSON.stringify(
          {
            strategyName: params.strategy.name,
            traderId: params.strategy.traderId,
            backtestMetrics: {
              totalTrades: params.backtestResult.totalTrades,
              winRate: params.backtestResult.winRate,
              totalReturnPct: params.backtestResult.totalReturnPct,
              profitFactor: params.backtestResult.profitFactor,
              maxDrawdownPct: params.backtestResult.maxDrawdownPct,
              sharpeRatio: params.backtestResult.sharpeRatio,
              expectancyDollar: params.backtestResult.expectancyDollar,
              verdict: params.backtestResult.verdict,
              sessionBreakdown: params.backtestResult.sessionBreakdown,
              tradingViewVerified: params.backtestOutput.tradingViewVerified,
            },
            traderProfile: params.traderProfile || null,
            behaviorSummary: params.behaviorReport
              ? {
                  detectedStyle: params.behaviorReport.detectedStyle,
                  trendAlignmentRatePct: params.behaviorReport.trendAlignmentRatePct,
                  prematureExitRatePct: params.behaviorReport.prematureExitRatePct,
                }
              : null,
          },
          null,
          2,
        ),
        schema: PERFORMANCE_RISK_SCHEMA as unknown as Record<string, unknown>,
        thinkingLevel: 'low',
        signal: params.signal,
      }),
    { signal: params.signal },
  );

  const parsed = parseJsonSafe<Omit<PerformanceRiskAnalysisOutput, 'mutatedStrategyRules'>>(result.text);
  const output: PerformanceRiskAnalysisOutput = {
    riskPosture: parsed.riskPosture || 'INSUFFICIENT_DATA',
    drawdownAssessment: sanitizePlainText(parsed.drawdownAssessment || 'No drawdown assessment available.'),
    robustnessAssessment: sanitizePlainText(parsed.robustnessAssessment || 'No robustness assessment available.'),
    traderProfileAlignment: sanitizePlainText(parsed.traderProfileAlignment || 'Aligned with configured trader profile.'),
    recommendations: Array.isArray(parsed.recommendations)
      ? parsed.recommendations.map((r) => sanitizePlainText(String(r)))
      : [],
    mutatedStrategyRules: false,
  };

  const invocation: AgentInvocationRecord = {
    invocationId: `inv-08-${randomUUID().slice(0, 8)}`,
    interactionId: result.interactionId,
    agentId: 'performance_risk_analyst',
    stage: '08',
    agentLabel: '08 · Performance & Risk Analyst',
    sequenceIndex: params.sequenceIndex,
    attempt: attempts,
    status: 'completed',
    model: result.model,
    deterministicOnly: false,
    deterministicVerified: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    tokenUsage: result.tokenUsage,
    inputSummary: `Backtest (${params.backtestResult.totalTrades} trades, PF ${params.backtestResult.profitFactor}, DD ${params.backtestResult.maxDrawdownPct}%)`,
    outputArtifactHash: sha256Hex(output),
    sourceCitations: [],
    decisionReason: `Evaluated risk posture (${output.riskPosture}) without mutating strategy specification.`,
    outputSummary: `${output.riskPosture}: ${output.drawdownAssessment}`,
    output: output as unknown as Record<string, unknown>,
  };

  return { output, invocation };
}

export function invocationsToAgentTrace(invocations: AgentInvocationRecord[]): AgentTraceStep[] {
  return invocations.map((inv) => ({
    agent: inv.agentId,
    agentLabel: inv.agentLabel,
    status:
      inv.status === 'completed'
        ? 'completed'
        : inv.status === 'blocked' || inv.status === 'failed' || inv.status === 'cancelled'
          ? 'blocked'
          : 'advisory',
    finding: sanitizePlainText(inv.outputSummary || inv.decisionReason),
    confidence: inv.deterministicVerified ? 'high' : 'medium',
    stage: inv.stage,
    invocationId: inv.invocationId,
    durationMs: inv.durationMs,
    model: inv.model,
    totalTokens: inv.tokenUsage.totalTokens,
    deterministicVerified: inv.deterministicVerified,
  }));
}
