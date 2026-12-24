import type {
  AgentStageNumber,
  AgentTraceStep,
  BacktestResult,
  ChartControlAction,
  ExecutionAssumptions,
  MarketAnalysisReport,
  OHLCVBar,
  SessionStatusSnapshot,
  Timeframe,
  TradeRationale,
  TradeRecord,
  TraderBehaviorReport,
  TraderMethodologyProfile,
  TraderProfile,
  TradingSettings,
  TradingStrategy,
  WorkflowIntentTier,
  WorkflowRun,
} from '../src/types/trading';
import { findSymbolMeta } from './marketData';
import {
  classifyRequestIntent,
  invocationsToAgentTrace,
  sanitizePlainText,
  type AgentModelAdapter,
} from './phase2cAgents';
import {
  executeSequentialWorkflowPipeline,
  runSimpleConversationalTurn,
  runTraderMethodologyQaTurn,
} from './workflowManager';

export function sanitizeAiPlainText(input: string): string {
  return sanitizePlainText(input);
}

export interface OrchestratedChatInput {
  ownerId?: string;
  idempotencyKey?: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  symbol: string;
  timeframe: Timeframe;
  marketAnalysis: MarketAnalysisReport;
  bars?: OHLCVBar[];
  activeStrategy: TradingStrategy | null;
  traders?: TraderMethodologyProfile[];
  settings: TradingSettings;
  sessionStatus: SessionStatusSnapshot;
  tradesTodayCount: number;
  openTradesCount: number;
  behaviorReport: TraderBehaviorReport;
  latestBacktest: BacktestResult | null;
  executedBacktest?: BacktestResult | null;
  traderProfile?: Partial<TraderProfile> | null;
  autonomousRequested?: boolean;
  autonomousSignal?: {
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    reason: string;
    riskReward: number;
  } | null;
  revisionFromStage?: AgentStageNumber;
  previousWorkflowRun?: WorkflowRun;
  forceFullPipeline?: boolean;
  assumptions?: Partial<ExecutionAssumptions>;
  onProgress?: (step: string, workflowRun?: WorkflowRun) => void;
  adapter?: AgentModelAdapter;
}

export interface OrchestratedChatOutput {
  reply: string;
  intentTier: WorkflowIntentTier;
  workflowRun: WorkflowRun;
  agentTrace: AgentTraceStep[];
  chartAction?: ChartControlAction;
  backtestResult?: BacktestResult;
  pineCode?: string;
  tradeTicket?: {
    executed: boolean;
    blockedReason?: string;
    proposedTrade?: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'>;
  };
}

function buildBaselineStrategy(symbol: string, tf: Timeframe): TradingStrategy {
  return {
    id: `baseline-price-action-${symbol.replace(/[^A-Za-z0-9]/g, '')}`,
    ownerId: 'system',
    docId: 'doc-baseline-pa',
    traderId: 'trd-baseline-pa',
    traderName: 'Price Action Baseline',
    name: 'Pure Price Action Baseline (BoS & Liquidity Sweep)',
    sourceLabel: 'Built-in Price Action',
    methodology: 'Pure Price Action & Market Structure',
    timeframe: tf,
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
    entryRules: [
      'Identify swing liquidity sweep + rejection wick or displacement Break of Structure (BoS).',
    ],
    exitRules: ['Structural ATR stop-loss and 1:2 R:R take-profit target.'],
    description: 'Clean pure price action baseline used when no custom strategy document is loaded yet.',
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function evaluateAutonomousTradeTicket(input: OrchestratedChatInput): {
  tradeTicket: OrchestratedChatOutput['tradeTicket'];
  traceStep: AgentTraceStep;
  statusNote: string;
} {
  const autoSignal = input.autonomousSignal || null;
  const targetMeta = findSymbolMeta(input.symbol);
  const side: 'LONG' | 'SHORT' = autoSignal?.side === 'SHORT' ? 'SHORT' : 'LONG';
  const entryPrice = autoSignal?.entryPrice || input.marketAnalysis.currentPrice;
  const atr = Math.max(input.marketAnalysis.atr14, entryPrice * 0.004);
  const slMult = input.activeStrategy?.params.stopLossAtrMult ?? 1.5;
  const rr =
    input.activeStrategy?.params.takeProfitRr ??
    input.traderProfile?.targetRr ??
    2.0;
  const decimals = Math.max(
    0,
    Math.min(6, Math.round(Math.log10(Math.max(1, targetMeta.pricescale)))),
  );

  let stopLoss = Number(autoSignal?.stopLoss ?? 0);
  let takeProfit = Number(autoSignal?.takeProfit ?? 0);
  if (side === 'LONG') {
    if (!(stopLoss > 0 && stopLoss < entryPrice)) {
      stopLoss = Number((entryPrice - atr * slMult).toFixed(decimals));
    }
    if (!(takeProfit > entryPrice)) {
      takeProfit = Number((entryPrice + (entryPrice - stopLoss) * rr).toFixed(decimals));
    }
  } else {
    if (!(stopLoss > entryPrice)) {
      stopLoss = Number((entryPrice + atr * slMult).toFixed(decimals));
    }
    if (!(takeProfit > 0 && takeProfit < entryPrice)) {
      takeProfit = Number((entryPrice - (stopLoss - entryPrice) * rr).toFixed(decimals));
    }
  }

  const accountCapital = Math.max(10, Number(input.traderProfile?.fictionalCapital || 10000));
  const riskDollars = accountCapital * (input.settings.riskPerTradePct / 100);
  const stopDist = Math.max(1e-6, Math.abs(entryPrice - stopLoss));
  const quantity = Number((riskDollars / stopDist).toFixed(targetMeta.market === 'forex' ? 0 : 4));

  const blocks: string[] = [];
  if (input.activeStrategy?.executionRestricted) {
    blocks.push(
      `Active strategy "${input.activeStrategy.name}" is execution-restricted due to incomplete source evidence or unresolved rules.`,
    );
  }
  if (!input.settings.allowedMarkets.includes(targetMeta.market)) {
    blocks.push(`Market "${targetMeta.market}" is disabled in Trading Settings.`);
  }
  if (
    input.settings.allowedSymbols.length > 0 &&
    !input.settings.allowedSymbols.includes(targetMeta.symbol)
  ) {
    blocks.push(`${targetMeta.symbol} is not in your permitted instruments list.`);
  }
  if (input.tradesTodayCount >= input.settings.maxTradesPerDay) {
    blocks.push(
      `Daily limit reached (${input.tradesTodayCount}/${input.settings.maxTradesPerDay} trades in ${input.sessionStatus.timezone}).`,
    );
  }
  if (input.settings.enforceSessionSchedule && !input.sessionStatus.isWithinUserSchedule) {
    blocks.push(
      `Current time (${input.sessionStatus.localTimeFormatted}) is outside your selected sessions (${input.settings.activeSessions.join(', ')}).`,
    );
  }
  if (!autoSignal) {
    blocks.push(
      `No qualifying live ${input.activeStrategy?.name ?? 'Price Action'} setup detected on the latest bar yet.`,
    );
  }

  if (blocks.length > 0) {
    const blockedReason = blocks.join(' ');
    return {
      tradeTicket: { executed: false, blockedReason },
      traceStep: {
        agent: 'execution_agent',
        agentLabel: 'Risk & Execution Guardrail',
        status: 'blocked',
        finding: sanitizePlainText(`Withheld execution: ${blockedReason}`),
        confidence: 'high',
        deterministicVerified: true,
      },
      statusNote: `Execution blocked by Risk Manager guardrails: ${blockedReason}`,
    };
  }

  const rationale: TradeRationale = {
    whyConsidered: (
      autoSignal?.reason ||
      `${side} setup aligned with ${input.activeStrategy?.name ?? '2-month market structure'}.`
    ).slice(0, 1100),
    marketConditions: `RSI(14)=${input.marketAnalysis.rsi14}, ATR=${input.marketAnalysis.atr14} (${input.marketAnalysis.atrPct}%), active session=${input.sessionStatus.currentPrimarySession}.`.slice(
      0,
      1100,
    ),
    prevailingTrend: `${input.marketAnalysis.trend} (${input.marketAnalysis.trendStrength}, 2M change ${input.marketAnalysis.periodChangePct}%).`.slice(
      0,
      580,
    ),
    entryReasoning: `Autonomous entry at ${entryPrice} targeting ${takeProfit} with stop loss at ${stopLoss}.`.slice(
      0,
      1100,
    ),
  };

  return {
    tradeTicket: {
      executed: true,
      proposedTrade: {
        symbol: targetMeta.symbol,
        market: targetMeta.market,
        side,
        entryPrice,
        exitPrice: 0,
        quantity,
        stopLoss,
        takeProfit,
        status: 'OPEN',
        pnl: 0,
        pnlPct: 0,
        session: input.sessionStatus.currentPrimarySession,
        strategyId: input.activeStrategy?.id ?? '',
        strategyName: input.activeStrategy?.name ?? 'Price Action Strategy',
        rationale,
        tradeDate: input.sessionStatus.tradeDateLocal,
      },
    },
    traceStep: {
      agent: 'execution_agent',
      agentLabel: 'Risk & Execution Guardrail',
      status: 'completed',
      finding: `Executed ${side} ${targetMeta.symbol} at ${entryPrice} (SL ${stopLoss}, TP ${takeProfit}, Qty ${quantity}).`,
      confidence: 'high',
      deterministicVerified: true,
    },
    statusNote: `Executed ${side} ${targetMeta.symbol} at ${entryPrice} with SL ${stopLoss} and TP ${takeProfit} (Qty ${quantity}).`,
  };
}

/**
 * Genuine Phase 2C Master Orchestrator Router:
 * - Tier A (SIMPLE_CONVERSATIONAL): single lightweight Gemini call (zero 8-agent / backtest overhead)
 * - Tier B (TRADER_METHODOLOGY_QA): isolated per-trader methodology/glossary Q&A (zero cross-trader leaks)
 * - Tier C (FULL_STRATEGY_PIPELINE / TARGETED_REVISION): true sequential 8-agent verification workflow
 */
export async function runOrchestratedChatTurn(
  input: OrchestratedChatInput,
): Promise<OrchestratedChatOutput> {
  const intent = classifyRequestIntent({
    message: input.message,
    hasActiveStrategy: Boolean(input.activeStrategy),
    revisionFromStage: input.revisionFromStage,
    forceFullPipeline: input.forceFullPipeline || Boolean(input.executedBacktest),
  });

  const activeMeta = findSymbolMeta(input.symbol);
  const activeMarketStatus = input.sessionStatus.marketHours?.[activeMeta.market];
  const detectedLoc = input.traderProfile?.detectedLocation;
  const locationSummary = detectedLoc
    ? `${[detectedLoc.city, detectedLoc.region, detectedLoc.country].filter(Boolean).join(', ') || detectedLoc.timezone}`
    : `${input.settings?.region || 'America/New_York'} (${input.sessionStatus.timezone})`;

  // Tier A: Simple Conversational Route (unless autonomous execution or backtest was triggered)
  if (
    intent.tier === 'SIMPLE_CONVERSATIONAL' &&
    !input.autonomousRequested &&
    !input.executedBacktest
  ) {
    input.onProgress?.('Routing to fast conversational assistant...');
    const run = await runSimpleConversationalTurn({
      ownerId: input.ownerId,
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      history: input.history,
      symbol: input.symbol,
      timeframe: input.timeframe,
      marketSummary: `${input.marketAnalysis.symbol} ${input.marketAnalysis.timeframe.toUpperCase()} price=${input.marketAnalysis.currentPrice}, trend=${input.marketAnalysis.trend}, range=${input.marketAnalysis.periodLow}-${input.marketAnalysis.periodHigh}, support=${input.marketAnalysis.supportLevels.slice(0, 2).join('/')}, resistance=${input.marketAnalysis.resistanceLevels.slice(0, 2).join('/')}`,
      activeStrategy: input.activeStrategy,
      traderProfile: input.traderProfile,
      sessionSummary: `Location: ${locationSummary}, Local time: ${input.sessionStatus.localTimeFormatted}, ${activeMeta.market.toUpperCase()} market state: ${activeMarketStatus?.state || 'Unknown'} (${activeMarketStatus?.reason || ''})`,
      adapter: input.adapter,
    });

    return {
      reply: sanitizePlainText(run.finalReply),
      intentTier: run.intentTier,
      workflowRun: run,
      agentTrace: invocationsToAgentTrace(run.agentInvocations),
    };
  }

  // Tier B: Trader-Specific Methodology Q&A (strictly isolated to activeStrategy.traderId)
  if (
    intent.tier === 'TRADER_METHODOLOGY_QA' &&
    !input.autonomousRequested &&
    !input.executedBacktest
  ) {
    const traderLabel = input.activeStrategy?.traderName || 'active trader';
    input.onProgress?.(`Consulting isolated glossary for ${traderLabel}...`);
    const { workflowRun } = await runTraderMethodologyQaTurn({
      ownerId: input.ownerId,
      idempotencyKey: input.idempotencyKey,
      message: input.message,
      requestedTerm: intent.requestedTerm,
      symbol: input.symbol,
      timeframe: input.timeframe,
      activeStrategy: input.activeStrategy,
      traders: input.traders,
      adapter: input.adapter,
    });

    return {
      reply: sanitizePlainText(workflowRun.finalReply),
      intentTier: workflowRun.intentTier,
      workflowRun,
      agentTrace: invocationsToAgentTrace(workflowRun.agentInvocations),
    };
  }

  // If an explicit backtest request was already blocked or lacked sufficient data, refuse fabrication immediately
  if (
    input.executedBacktest &&
    (input.executedBacktest.status === 'BLOCKED' ||
      input.executedBacktest.status === 'INSUFFICIENT_DATA' ||
      input.executedBacktest.status === 'FAILED')
  ) {
    const bt = input.executedBacktest;
    const isBlocked = bt.status === 'BLOCKED';
    const reasonText =
      bt.blockedReasons?.[0] ||
      bt.verdictReason ||
      bt.diagnostics?.summary ||
      'Strategy execution could not proceed.';
    const cfgLine = bt.configUsed
      ? `Config evaluated: $${bt.configUsed.initialCapital.toLocaleString()} capital, ${bt.configUsed.riskPerTradePct}% risk/trade, sessions ${bt.configUsed.enforceSessionSchedule ? 'enforced' : 'unrestricted'}.`
      : '';
    const htfLine = bt.htfDataStatus ? `HTF status: ${bt.htfDataStatus.detail}` : '';
    const reply = sanitizePlainText(
      [
        isBlocked
          ? `Backtest blocked for "${bt.strategyName}" on ${bt.symbol} (${bt.timeframe.toUpperCase()}): ${reasonText}`
          : `Unable to complete backtest for "${bt.strategyName}" on ${bt.symbol} (${bt.timeframe.toUpperCase()}): ${reasonText}`,
        cfgLine,
        htfLine,
        isBlocked
          ? 'No trades or performance metrics were fabricated. Resolve the incomplete rules or missing source evidence in your Strategy Spec before re-running.'
          : 'No synthetic candles were fabricated. Adjust the date window or switch to a timeframe with sufficient historical market data.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    const haltedRun: WorkflowRun = {
      id: input.idempotencyKey || `wf-bt-${Date.now()}`,
      ownerId: input.ownerId || 'guest',
      idempotencyKey: input.idempotencyKey || `wf-bt-${Date.now()}`,
      intentTier: 'FULL_STRATEGY_PIPELINE',
      intentReason: isBlocked
        ? 'Blocked backtest due to unresolved/restricted strategy rules.'
        : 'Insufficient historical market or HTF data for requested backtest.',
      status: isBlocked ? 'BLOCKED' : 'FAILED',
      currentStage: isBlocked ? '04' : '07',
      targetStartStage: '01',
      completedStages: [],
      strategyId: bt.strategyId,
      strategyVersion: bt.strategyVersion,
      symbol: bt.symbol,
      timeframe: bt.timeframe,
      cancelRequested: false,
      artifactFingerprints: {
        specFingerprint: bt.specFingerprint,
        datasetHash: bt.datasetHash,
      },
      totalDurationMs: 0,
      totalTokens: { promptTokens: 0, outputTokens: 0, thoughtTokens: 0, totalTokens: 0, estimated: false },
      agentInvocations: [],
      finalReply: reply,
      failureReason: reasonText,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      reply,
      intentTier: haltedRun.intentTier,
      workflowRun: haltedRun,
      agentTrace: [
        {
          agent: 'backtest_parity',
          agentLabel: isBlocked ? 'Execution Eligibility Gate' : 'Market Data Coverage Gate',
          status: 'blocked',
          finding: reasonText,
          confidence: 'high',
          deterministicVerified: true,
        },
      ],
      backtestResult: bt,
    };
  }

  // Tier C: Full Sequential 8-Agent Verification Workflow or Targeted Revision
  const strategy = input.activeStrategy || buildBaselineStrategy(input.symbol, input.timeframe);
  const effectiveAssumptions = input.executedBacktest?.assumptions || input.assumptions;
  const wfRes = await executeSequentialWorkflowPipeline({
    ownerId: input.ownerId,
    idempotencyKey: input.idempotencyKey,
    message: input.message,
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategy,
    traders: input.traders,
    bars: input.bars || [],
    marketAnalysis: input.marketAnalysis,
    settings: input.settings,
    traderProfile: input.traderProfile,
    behaviorReport: input.behaviorReport,
    assumptions: effectiveAssumptions,
    revisionFromStage: input.revisionFromStage || (intent.tier === 'TARGETED_REVISION' ? intent.targetStartStage : undefined),
    previousWorkflowRun: input.previousWorkflowRun,
    forceFullPipeline: true,
    onProgress: (step, wfRun) => input.onProgress?.(step, wfRun),
    adapter: input.adapter,
  });

  const agentTrace = invocationsToAgentTrace(wfRes.workflowRun.agentInvocations);
  let reply = wfRes.workflowRun.finalReply;
  let tradeTicket: OrchestratedChatOutput['tradeTicket'] | undefined;

  if (input.executedBacktest) {
    const bt = input.executedBacktest;
    const cfg = bt.configUsed;
    const cfgText = cfg
      ? `Config: $${cfg.initialCapital.toLocaleString()} capital, ${cfg.riskPerTradePct}% risk/trade, sessions ${cfg.enforceSessionSchedule ? `enforced (${cfg.activeSessions.join(', ')})` : 'unrestricted'}.`
      : `Config: $${bt.initialCapital.toLocaleString()} capital.`;
    const htfText = bt.htfDataStatus ? `HTF: ${bt.htfDataStatus.detail}` : '';
    const coverageText = bt.requestedWindow?.coverageNote ? `Coverage note: ${bt.requestedWindow.coverageNote}` : '';
    const windowSummary =
      bt.totalTrades > 0
        ? `Backtest complete (${bt.windowStart} to ${bt.windowEnd}) for "${bt.strategyName}" on ${bt.symbol} (${bt.timeframe.toUpperCase()}) across ${bt.barsEvaluated ?? 0} bars: ${bt.totalTrades} trade(s), ${bt.winRate}% win rate, ${bt.totalReturnPct >= 0 ? '+' : ''}${bt.totalReturnPct}% return, profit factor ${bt.profitFactor}, max drawdown ${bt.maxDrawdownPct}%. ${cfgText} ${htfText} ${coverageText} Trades are plotted on the chart.`
        : `Backtest evaluated ${bt.barsEvaluated ?? 0} bars (${bt.windowStart} to ${bt.windowEnd}) for "${bt.strategyName}" on ${bt.symbol} (${bt.timeframe.toUpperCase()}) with 0 valid trades (${bt.diagnostics?.summary || bt.verdictReason}). ${cfgText} ${htfText} ${coverageText}`;
    reply = `${windowSummary}\n\n${reply}`.trim();
  }

  if (input.autonomousRequested) {
    const ticketRes = evaluateAutonomousTradeTicket(input);
    tradeTicket = ticketRes.tradeTicket;
    agentTrace.push(ticketRes.traceStep);
    reply = sanitizePlainText(`${reply}\n\n${ticketRes.statusNote}`);
  }

  return {
    reply: sanitizePlainText(reply),
    intentTier: wfRes.workflowRun.intentTier,
    workflowRun: wfRes.workflowRun,
    agentTrace,
    backtestResult: input.executedBacktest || wfRes.backtestResult,
    pineCode: wfRes.pineCode,
    tradeTicket,
  };
}
