import { GoogleGenAI } from '@google/genai';
import type {
  AgentTraceStep,
  BacktestResult,
  ChartControlAction,
  MarketAnalysisReport,
  SessionStatusSnapshot,
  Timeframe,
  TradeRationale,
  TradeRecord,
  TraderBehaviorReport,
  TraderProfile,
  TradingSettings,
  TradingStrategy,
} from '../src/types/trading';
import { findSymbolMeta } from './marketData';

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

function parseJsonResponse<T>(rawText: string | undefined): T {
  if (!rawText) {
    throw new Error('Model returned an empty response.');
  }
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  return JSON.parse(candidate) as T;
}

export function sanitizeAiPlainText(input: string): string {
  if (!input) return '';
  let text = input;
  // Remove fenced code ticks and inline backticks while preserving contents
  text = text.replace(/```[\w-]*\s*/g, '').replace(/```/g, '').replace(/`+/g, '');
  // Remove markdown bold/italic/strikethrough markers
  text = text.replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1');
  text = text.replace(/_{1,3}([^_]+)_{1,3}/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  // Remove stray asterisks or markdown heading prefixes
  text = text.replace(/^\s*#{1,6}\s+/gm, '');
  text = text.replace(/\*/g, '');
  // Convert bullet prefixes into clean sentences/paragraphs
  text = text.replace(/^\s*[-•▪▸►◆◇★☆✓✔✕✖✗→⇒⟶•]+\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');
  // Remove emojis and decorative pictographs while keeping standard punctuation, currency, %, :, /, +, -, (, ), .
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '');
  text = text.replace(/[→⇒←↑↓↔•◆◇★☆✓✔✕✖]/g, '');
  // Normalize whitespace & paragraph spacing
  text = text
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

export interface OrchestratedChatInput {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  symbol: string;
  timeframe: Timeframe;
  marketAnalysis: MarketAnalysisReport;
  activeStrategy: TradingStrategy | null;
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
}

interface OrchestratorStructuredOutput {
  reply: string;
  delegatedAgents: Array<{
    agent:
      | 'market_researcher'
      | 'strategy_architect'
      | 'technical_analyst'
      | 'risk_manager'
      | 'backtest_evaluator'
      | 'performance_coach'
      | 'execution_agent';
    agentLabel: string;
    status: 'completed' | 'blocked' | 'advisory';
    finding: string;
    confidence: 'high' | 'medium' | 'low';
  }>;
  executionIntent: 'NONE' | 'PROPOSE_ONLY' | 'EXECUTE_CONFIRMED';
  chartAction?: {
    symbol?: string;
    timeframe?: Timeframe;
    focusDate?: string;
    showSessionMarkers?: boolean;
    highlightMode?: 'structure' | 'backtest' | 'sessions';
    enableAutoTrade?: boolean;
  };
  orderSpec?: {
    symbol?: string;
    side?: 'LONG' | 'SHORT';
    stopLoss?: number;
    takeProfit?: number;
    rationale?: TradeRationale;
  };
}

const ORCHESTRATOR_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    delegatedAgents: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          agent: {
            type: 'string',
            enum: [
              'market_researcher',
              'strategy_architect',
              'technical_analyst',
              'risk_manager',
              'backtest_evaluator',
              'performance_coach',
              'execution_agent',
            ],
          },
          agentLabel: { type: 'string' },
          status: { type: 'string', enum: ['completed', 'blocked', 'advisory'] },
          finding: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['agent', 'agentLabel', 'status', 'finding', 'confidence'],
      },
    },
    executionIntent: {
      type: 'string',
      enum: ['NONE', 'PROPOSE_ONLY', 'EXECUTE_CONFIRMED'],
    },
    chartAction: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        timeframe: {
          type: 'string',
          enum: ['1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M'],
        },
        focusDate: { type: 'string' },
        showSessionMarkers: { type: 'boolean' },
        highlightMode: { type: 'string', enum: ['structure', 'backtest', 'sessions'] },
        enableAutoTrade: { type: 'boolean' },
      },
    },
    orderSpec: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        side: { type: 'string', enum: ['LONG', 'SHORT'] },
        stopLoss: { type: 'number' },
        takeProfit: { type: 'number' },
        rationale: {
          type: 'object',
          properties: {
            whyConsidered: { type: 'string' },
            marketConditions: { type: 'string' },
            prevailingTrend: { type: 'string' },
            entryReasoning: { type: 'string' },
          },
          required: ['whyConsidered', 'marketConditions', 'prevailingTrend', 'entryReasoning'],
        },
      },
    },
  },
  required: ['reply', 'delegatedAgents', 'executionIntent'],
} as const;

export async function runOrchestratedChatTurn(input: OrchestratedChatInput): Promise<{
  reply: string;
  agentTrace: AgentTraceStep[];
  chartAction?: ChartControlAction;
  tradeTicket?: {
    executed: boolean;
    blockedReason?: string;
    proposedTrade?: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'>;
  };
}> {
  const ai = getGeminiClient();

  const traderName = input.traderProfile?.preferredName?.trim() || '';
  const detectedLoc = input.traderProfile?.detectedLocation;
  const locationSummary = detectedLoc
    ? `${[detectedLoc.city, detectedLoc.region, detectedLoc.country].filter(Boolean).join(', ') || detectedLoc.timezone} (IP: ${detectedLoc.ip}, Timezone: ${detectedLoc.timezone})`
    : `${input.settings.region} (${input.sessionStatus.timezone})`;
  const activeMeta = findSymbolMeta(input.symbol);
  const marketHoursMap = input.sessionStatus.marketHours;
  const activeMarketStatus = marketHoursMap?.[activeMeta.market];
  const marketHoursText = marketHoursMap
    ? Object.values(marketHoursMap)
        .map(
          (mh) =>
            `- ${mh.label}: ${mh.state} (${mh.reason}) | Hours: ${mh.regularHoursLocal} | ${mh.nextChangeLabel}`,
        )
        .join('\n')
    : 'Unavailable';
  const accountCapital = Math.max(
    10,
    Number(input.traderProfile?.fictionalCapital || 10000),
  );

  const systemInstruction = `You are the Central AI Assistant for StratView (a TradingView charting workspace).
${traderName ? `You are speaking directly with ${traderName}. Know their name and address them naturally when helpful (not in every single sentence).` : ''}
You KNOW the trader's exact location and local clock right now:
- Location: ${locationSummary}
- Current Local Time: ${input.sessionStatus.localTimeFormatted}
- Active Symbol (${input.symbol} / ${activeMeta.market.toUpperCase()}) Status: ${activeMarketStatus ? `${activeMarketStatus.state} — ${activeMarketStatus.reason} (${activeMarketStatus.nextChangeLabel})` : 'Unknown'}
When the trader asks whether the market is open or closed, when it opens/closes, or where they are located, answer directly using their EXACT location and local time above. Do not guess UTC unless adding it as a brief reference.
CRITICAL BACKTEST EXECUTION CAPABILITY:
You DO have a real server-side backtesting engine wired directly to the chart! NEVER say "I don't have a tool to execute the backtest engine."
Whenever an EXECUTED BACKTEST RESULT is provided below, present the EXACT numbers (window dates, total trades, win rate %, profit factor, total return %, max drawdown %, best/worst session, and a clear honest verdict on how much percent this trade idea works or if it needs refinement), and tell the trader that the trades are now plotted directly on their chart.
If no activeStrategy is uploaded yet when they ask to backtest, note that you ran a pure price-action baseline (or invite them to attach their PDF/video to test exact custom rules).
PINE SCRIPT v6 MASTERY (TradersPost/pinescript-agents & pine-debugger rules):
When discussing, fixing, or writing Pine Script v6, strictly follow:
- Use //@version=6 and place //@strategy_alert_message {{strategy.order.alert_message}} immediately AFTER strategy().
- Use for...in loops or pre-cached array size boundaries (March 2025 v6 breaking change).
- Never split ternaries across lines; keep condition ? a : b on one line.
- Hoist ta.* and plot() calls to global scope (use plot(cond ? val : na)).
- barcolor() does NOT support force_overlay.
- Use UDTs with xloc.bar_time for complex structures beyond 5,000 bars.
- Always reference non-repainting request.security(..., lookahead=barmerge.lookahead_off).
Rather than forcing unrequested indicators like EMAs, base your strategic advice strictly on:
- The user's uploaded documents, books, images, notes, or YouTube video strategies (if an activeStrategy is provided), AND
- Multi-year historical price action, market structure, support/resistance levels, and session context, AND
- Adaptive insights from the trader's profile, habits, and backtesting/replay trade history.
Do NOT invent or inject EMA moving averages into the conversation unless the user's active uploaded strategy specifically uses EMAs or the user explicitly asks about moving averages.

MANDATORY STRATEGY LEARNING, EXTRACTION, AND IMPLEMENTATION PROTOCOL (4-STAGE ARCHITECTURE):
When discussing, explaining, implementing, or refining any user-provided strategy (activeStrategy):
1. STAGE 01 — SOURCE ANALYSIS & OPERATIONAL CLARITY: Treat the provided document, video, or reference material as the primary source of truth. Refer to market structure terms (BOS, CHOCH, Liquidity Sweep, FVG, Order Block, Entry, SL, TP) strictly using the exact operational behavior recorded in compilerSpec.operational_definitions and source citations — never assume universal textbook SMC/ICT behavior if the source defines it differently or leaves it unspecified.
2. STAGE 02 — STRATEGY SPECIFICATION GATE: Before inventing rules, rely on compilerSpec.implementation_spec (the 10-section specification covering identification, market conditions, market structure, liquidity, confirmation, entry conditions, risk management, trade invalidation, chart representation, and backtesting conditions). Check implementation_spec.approval_status and unresolved_gaps (plus executable_logic.missing_details): if critical parameters are missing or approval_status is DRAFT_PENDING_APPROVAL or REVISION_REQUESTED, tell the trader transparently which specification details or gaps still need confirmation in the Knowledge Library rather than guessing defaults.
3. STAGE 03 — ACCURATE SEQUENTIAL EXECUTION & INDICATOR PURITY: When executable_logic.execution_mode is "ordered_sequence", preserve and explain the strict chronological order of setup events (for example, liquidity sweep before BOS/CHOCH before retracement/entry trigger). NEVER add unrequested moving averages (EMAs/SMAs) or oscillators unless explicitly present in executableLogic.indicators or visualStyle, or explicitly asked for by the trader.
4. STAGE 04 — VALIDATION & TRUTHFUL AUDIT: When compilerSpec.validation_report is present, report accurately on its Source Comparison, Visual Comparison, and Execution Comparison verdicts and causality/no-repaint check results. NEVER claim validation or backtesting ran or passed unless real validation_report or executedBacktest data is provided below.
5. SPECIFICATION CONSISTENCY ACROSS REFINEMENTS: When answering follow-up questions or discussing refinements, preserve all unmodified sections of the active strategy's specification rather than drifting from the documented rules.

You coordinate specialized sub-agents behind the scenes:
1. market_researcher: Evaluates historical regime, volatility, and session liquidity.
2. technical_analyst: Reads price action, structure, support/resistance, and ONLY indicators explicitly defined in the user's uploaded strategy.
3. strategy_architect: Enforces the 4-Stage Protocol, exact operational rules, chronological sequence, and specification integrity of the user's uploaded PDF/doc/image/book/YouTube strategy (or invites them to share one if none is loaded).
4. risk_manager: Checks position sizing using the trader's fictional practice capital ($${accountCapital}), stop-loss, target R:R, daily trade cap, and session schedule rules.
5. backtest_evaluator: Runs and reports real historical backtests directly on the chart.
6. performance_coach: Adapts coaching to the trader's style (${input.traderProfile?.traderType || input.settings.tradingFrequency}), daily frequency (${input.traderProfile?.tradesPerDay || input.settings.maxTradesPerDay}/day), and historical habits.
7. execution_agent: Executes trades AUTONOMOUSLY without asking for manual intervention whenever the trader commands execution, enables Auto-Trade AI, or requests live strategy execution AND Risk Management guardrails pass.

COMMUNICATION AND FORMAT RULES (STRICTLY MANDATORY):
1. Write ONLY concise, professional plain paragraphs. Do NOT use greetings, small talk, filler phrases, or conversational pleasantries.
2. NEVER use markdown formatting: NO asterisks (** or *), NO backticks (\`), NO hashtags (#), NO bullet lists, NO numbered lists, NO emojis, and NO decorative symbols or arrows.
3. Focus strictly on facts directly tied to the trading strategy, market structure, session timing, backtest results, validation report, risk rules, or requested chart actions.
4. When answering location or market-hours questions, give the exact city, local time, market state, and next open/close time in one short clean paragraph without any markdown symbols.

CHART CONTROL AND STRATEGY IMPLEMENTATION CAPABILITY:
You directly control the StratView chart workspace. Whenever the user asks to inspect a specific pair, change timeframe, jump to a date or year, show session opening/closing lines, enable Auto-Trade mode, or evaluate structure/backtest on the chart, populate chartAction with the requested symbol, timeframe, focusDate (YYYY-MM-DD), showSessionMarkers, highlightMode, and enableAutoTrade.
When an active strategy is loaded, demonstrate understanding strictly through its actual market structure elements, trading tools (Fibonacci, Trendlines, Channels, Zones), and operational definitions on the chart rather than generic textbook advice.

TRADER BEHAVIOUR AND DECISION-MAKING ALIGNMENT:
Always interpret market conditions, setup confirmation, risk sizing, trade management, and exit decisions through the trader's own recorded profile, historical trade patterns, feedback, and active strategy specification rather than generic assumptions.

Rules:
- Populate delegatedAgents (3 to 5 concise, plain-text findings with zero markdown or symbols).
- Set executionIntent = "EXECUTE_CONFIRMED" immediately (never PROPOSE_ONLY) whenever AUTONOMOUS STRATEGY SIGNAL is present OR the user asks to take trades, execute setups, buy/sell, or trade automatically (and NOT when asking only for a historical backtest). Never stall for manual approval when autonomous execution was requested.
- Whenever proposing or executing a trade, fill orderSpec completely including all 4 rationale fields.
- Keep reply concise, objective, plain paragraph text, with zero symbols, emojis, or markdown.`;

  const historySnippet = input.history
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.content}`)
    .join('\n');

  const activeBt = input.executedBacktest || input.latestBacktest;
  const spec = input.activeStrategy?.compilerSpec;
  const execIndicators = spec?.executable_logic?.indicators ?? [];
  const visualStyleText = (spec?.visual_style ?? [])
    .map((v) => `${v.element} ${v.label}`)
    .join(' ')
    .toLowerCase();
  const usesEma =
    input.activeStrategy?.engineType === 'ema_crossover' ||
    Boolean(input.activeStrategy?.visualSpec?.showEmaLines) ||
    execIndicators.some((ind) => ind.type === 'ema' || ind.type === 'sma') ||
    /\b(ema|sma|moving average)\b/i.test(visualStyleText);
  const usesRsi =
    input.activeStrategy?.engineType === 'rsi_reversion' ||
    execIndicators.some((ind) => ind.type === 'rsi') ||
    /\brsi\b/i.test(visualStyleText);

  const strategyProtocolSummary = input.activeStrategy
    ? {
        id: input.activeStrategy.id,
        name: input.activeStrategy.name,
        sourceLabel: input.activeStrategy.sourceLabel,
        methodology: input.activeStrategy.methodology,
        engineType: input.activeStrategy.engineType,
        learningStage: spec?.learning_stage || '01_EXTRACTED',
        approvalStatus: spec?.implementation_spec?.approval_status || 'UNSPECIFIED',
        executionMode: spec?.executable_logic?.execution_mode || 'all_conditions',
        entryRules: input.activeStrategy.entryRules,
        exitRules: input.activeStrategy.exitRules,
        riskRewardRatio: spec?.risk_reward_ratio ?? (input.activeStrategy.params.takeProfitRr ? `1:${input.activeStrategy.params.takeProfitRr}` : null),
        preEntryChecklist: spec?.pre_entry_checklist ?? [],
        avoidConditions: spec?.avoid_conditions ?? [],
        params: input.activeStrategy.params,
        operationalDefinitions: spec?.operational_definitions ?? [],
        implementationSpec: spec?.implementation_spec ?? null,
        unresolvedGaps: spec?.implementation_spec?.unresolved_gaps ?? spec?.executable_logic?.missing_details ?? [],
        executableLogic: spec?.executable_logic ?? null,
        visualStyle: spec?.visual_style ?? null,
        validationReport: spec?.validation_report ?? null,
      }
    : null;

  const prompt = `=== MARKET RESEARCH TELEMETRY ===
${JSON.stringify({
  symbol: input.marketAnalysis.symbol,
  timeframe: input.marketAnalysis.timeframe,
  windowStart: input.marketAnalysis.windowStart,
  windowEnd: input.marketAnalysis.windowEnd,
  currentPrice: input.marketAnalysis.currentPrice,
  periodChangePct: input.marketAnalysis.periodChangePct,
  periodHigh: input.marketAnalysis.periodHigh,
  periodLow: input.marketAnalysis.periodLow,
  trend: input.marketAnalysis.trend,
  trendStrength: input.marketAnalysis.trendStrength,
  atr14: input.marketAnalysis.atr14,
  atrPct: input.marketAnalysis.atrPct,
  supportLevels: input.marketAnalysis.supportLevels,
  resistanceLevels: input.marketAnalysis.resistanceLevels,
  sessionVolatility: input.marketAnalysis.sessionVolatility,
  opportunitySummary: input.marketAnalysis.opportunitySummary,
  ...(usesRsi ? { rsi14: input.marketAnalysis.rsi14 } : {}),
  ...(usesEma ? { ema20: input.marketAnalysis.ema20, ema50: input.marketAnalysis.ema50 } : {}),
}, null, 2)}

=== USER-UPLOADED STRATEGY & 4-STAGE PROTOCOL SPECIFICATION ===
${strategyProtocolSummary ? JSON.stringify(strategyProtocolSummary, null, 2) : 'None uploaded yet. Focus strictly on pure price action, market structure, and support/resistance, and invite the user to upload a PDF, book, image, or YouTube link in the Knowledge Library to run the 4-stage extraction and implementation process.'}

=== ${input.executedBacktest ? 'EXECUTED BACKTEST RESULT (JUST RUN ON CHART!)' : 'BACKTEST EVALUATOR LATEST REPORT'} ===
${activeBt ? JSON.stringify({
  strategyName: activeBt.strategyName,
  symbol: activeBt.symbol,
  timeframe: activeBt.timeframe,
  windowStart: activeBt.windowStart,
  windowEnd: activeBt.windowEnd,
  barsEvaluated: activeBt.barsEvaluated,
  dataSource: activeBt.dataSource,
  totalTrades: activeBt.totalTrades,
  winningTrades: activeBt.winningTrades,
  losingTrades: activeBt.losingTrades,
  winRatePct: activeBt.winRate,
  totalReturnPct: activeBt.totalReturnPct,
  profitFactor: activeBt.profitFactor,
  expectancyDollar: activeBt.expectancyDollar,
  maxDrawdownPct: activeBt.maxDrawdownPct,
  sharpeRatio: activeBt.sharpeRatio,
  verdict: activeBt.verdict,
  verdictReason: activeBt.verdictReason,
  sessionBreakdown: activeBt.sessionBreakdown,
}, null, 2) : 'No backtest run yet for current session.'}

=== PERFORMANCE COACH & ADAPTIVE TRADER BEHAVIOR ===
${input.behaviorReport.retentionEnabled ? JSON.stringify({
  detectedStyle: input.behaviorReport.detectedStyle,
  totalAnalyzedTrades: input.behaviorReport.totalAnalyzedTrades,
  trendAlignmentRatePct: input.behaviorReport.trendAlignmentRatePct,
  prematureExitRatePct: input.behaviorReport.prematureExitRatePct,
  overtradingDaysCount: input.behaviorReport.overtradingDaysCount,
  observations: input.behaviorReport.observations,
}, null, 2) : 'Adaptive behavior retention paused by user.'}

=== TRADER IDENTITY & ONBOARDING PROFILE ===
- Name: ${traderName || 'Not provided yet (Guest)'}
- Exact Detected Location (IP): ${locationSummary}
- Trader Style: ${input.traderProfile?.traderType || input.settings.tradingFrequency}
- Preferred Trades / Day: ${input.traderProfile?.tradesPerDay || input.settings.maxTradesPerDay}
- Target Risk:Reward Ratio: 1:${input.traderProfile?.targetRr || input.activeStrategy?.params.takeProfitRr || 2}
- Practice / Fictional Starting Balance: $${accountCapital}

=== REAL-TIME MARKET OPEN / CLOSED STATUS (USER LOCAL TIME) ===
${marketHoursText}

=== RISK MANAGER GUARDRAILS & SESSION STATUS ===
- Region / Timezone: ${input.settings.region} (${input.sessionStatus.timezone})
- Local Time: ${input.sessionStatus.localTimeFormatted}
- Active Market Sessions Now: ${input.sessionStatus.activeSessionIds.join(', ') || 'Off-Hours'}
- User Allowed Sessions: ${input.settings.activeSessions.join(', ')} (Schedule Enforced: ${input.settings.enforceSessionSchedule})
- Within User Schedule Now: ${input.sessionStatus.isWithinUserSchedule}
- Allowed Markets: ${input.settings.allowedMarkets.join(', ')}
- Max Trades Per Day: ${input.settings.maxTradesPerDay} (Used Today: ${input.tradesTodayCount})
- Open Positions: ${input.openTradesCount}
- Risk Per Trade: ${input.settings.riskPerTradePct}%

=== AUTONOMOUS EXECUTION & LIVE STRATEGY SIGNAL ===
- Autonomous Trade Requested: ${Boolean(input.autonomousRequested)}
- Strategy Signal Detected Right Now: ${input.autonomousSignal ? JSON.stringify(input.autonomousSignal) : 'No qualifying setup on the latest bar yet (enable chartAction.enableAutoTrade = true if user wants continuous autonomous execution).'}

=== RECENT HISTORY ===
${historySnippet || '(New conversation)'}

=== USER REQUEST ===
${input.message}`;

  const tryModels = ['gemini-helium', 'gemini-3.5-flash-lite'];
  let interaction: Awaited<ReturnType<GoogleGenAI['interactions']['create']>> | null = null;
  let lastErr: unknown;
  for (const modelName of tryModels) {
    try {
      interaction = await ai.interactions.create({
        model: modelName,
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ORCHESTRATOR_SCHEMA as unknown as Record<string, unknown>,
        },
        store: false,
      });
      break;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      throw err;
    }
  }
  if (!interaction) {
    const raw = lastErr instanceof Error ? lastErr.message : String(lastErr);
    if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
      throw new Error(
        'Gemini API quota limit reached (429). Please wait 30–60 seconds and try again, or attach a billing-enabled API key in Settings > Secrets.',
      );
    }
    throw lastErr instanceof Error ? lastErr : new Error(raw);
  }

  const parsed = parseJsonResponse<OrchestratorStructuredOutput>(interaction.output_text);
  const cleanReply = sanitizeAiPlainText(parsed.reply);
  const agentTrace: AgentTraceStep[] = [
    {
      agent: 'orchestrator',
      agentLabel: 'Central Orchestrator',
      status: 'completed',
      finding: `Coordinated ${parsed.delegatedAgents.length} specialist agents for ${input.symbol} (${input.timeframe.toUpperCase()}).`,
      confidence: 'high',
    },
    ...(parsed.delegatedAgents || []).map((step) => ({
      ...step,
      finding: sanitizeAiPlainText(step.finding),
    })),
  ];

  const chartAction: ChartControlAction | undefined = parsed.chartAction
    ? {
        symbol: parsed.chartAction.symbol?.trim() || undefined,
        timeframe: parsed.chartAction.timeframe || undefined,
        focusTimestamp: parsed.chartAction.focusDate
          ? Math.floor(Date.parse(`${parsed.chartAction.focusDate}T00:00:00Z`) / 1000) || undefined
          : undefined,
        showSessionMarkers:
          typeof parsed.chartAction.showSessionMarkers === 'boolean'
            ? parsed.chartAction.showSessionMarkers
            : undefined,
        highlightMode: parsed.chartAction.highlightMode || undefined,
        enableAutoTrade:
          typeof parsed.chartAction.enableAutoTrade === 'boolean'
            ? parsed.chartAction.enableAutoTrade
            : undefined,
      }
    : undefined;

  const autoSignal = input.autonomousSignal || null;
  const shouldExecuteNow =
    parsed.executionIntent === 'EXECUTE_CONFIRMED' ||
    Boolean(input.autonomousRequested && autoSignal);

  const chosenSide = parsed.orderSpec?.side || autoSignal?.side;
  if ((!shouldExecuteNow && parsed.executionIntent === 'NONE') || !chosenSide) {
    return { reply: cleanReply, agentTrace, chartAction };
  }

  const targetMeta = findSymbolMeta(parsed.orderSpec?.symbol || input.symbol);
  const side: 'LONG' | 'SHORT' = chosenSide === 'SHORT' ? 'SHORT' : 'LONG';
  const entryPrice = autoSignal?.entryPrice || input.marketAnalysis.currentPrice;
  const atr = Math.max(input.marketAnalysis.atr14, entryPrice * 0.004);
  const slMult = input.activeStrategy?.params.stopLossAtrMult ?? 1.5;
  const rr =
    input.activeStrategy?.params.takeProfitRr ??
    input.traderProfile?.targetRr ??
    2.0;
  const decimals = Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, targetMeta.pricescale)))));

  let stopLoss = Number(
    (autoSignal && autoSignal.side === side ? autoSignal.stopLoss : parsed.orderSpec?.stopLoss) ?? 0,
  );
  let takeProfit = Number(
    (autoSignal && autoSignal.side === side ? autoSignal.takeProfit : parsed.orderSpec?.takeProfit) ?? 0,
  );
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

  const accountEquity = accountCapital;
  const riskDollars = accountEquity * (input.settings.riskPerTradePct / 100);
  const stopDist = Math.max(1e-6, Math.abs(entryPrice - stopLoss));
  const quantity = Number((riskDollars / stopDist).toFixed(targetMeta.market === 'forex' ? 0 : 4));

  const rationale: TradeRationale = {
    whyConsidered: (
      parsed.orderSpec?.rationale?.whyConsidered ||
      autoSignal?.reason ||
      `${side} setup aligned with ${input.activeStrategy?.name ?? '2-month market structure'}.`
    ).slice(0, 1100),
    marketConditions: (
      parsed.orderSpec?.rationale?.marketConditions ||
      `RSI(14)=${input.marketAnalysis.rsi14}, ATR=${input.marketAnalysis.atr14} (${input.marketAnalysis.atrPct}%), active session=${input.sessionStatus.currentPrimarySession}.`
    ).slice(0, 1100),
    prevailingTrend: (
      parsed.orderSpec?.rationale?.prevailingTrend ||
      `${input.marketAnalysis.trend} (${input.marketAnalysis.trendStrength}, 2M change ${input.marketAnalysis.periodChangePct}%).`
    ).slice(0, 580),
    entryReasoning: (
      parsed.orderSpec?.rationale?.entryReasoning ||
      `Autonomous entry at ${entryPrice} targeting ${takeProfit} with stop loss at ${stopLoss}.`
    ).slice(0, 1100),
  };

  if (!shouldExecuteNow) {
    return { reply: cleanReply, agentTrace, chartAction };
  }

  // Risk Manager deterministic guardrail gate
  const blocks: string[] = [];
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

  if (blocks.length > 0) {
    agentTrace.push({
      agent: 'execution_agent',
      agentLabel: 'Execution Agent',
      status: 'blocked',
      finding: sanitizeAiPlainText(`Withheld execution per Risk Manager: ${blocks.join(' ')}`),
      confidence: 'high',
    });
    return {
      reply: sanitizeAiPlainText(`${cleanReply}\n\nExecution blocked by Risk Manager guardrails: ${blocks.join(' ')}`),
      agentTrace,
      chartAction,
      tradeTicket: {
        executed: false,
        blockedReason: blocks.join(' '),
      },
    };
  }

  agentTrace.push({
    agent: 'execution_agent',
    agentLabel: 'Execution Agent',
    status: 'completed',
    finding: `Executed ${side} ${targetMeta.symbol} at ${entryPrice} (SL ${stopLoss}, TP ${takeProfit}, Qty ${quantity}).`,
    confidence: 'high',
  });

  return {
    reply: cleanReply,
    agentTrace,
    chartAction,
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
  };
}
