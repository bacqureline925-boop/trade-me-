export const FIELD_LIMITS = {
  idMax: 128,
  titleMax: 200,
  nameMax: 160,
  sourceRefMax: 500,
  summaryMax: 4000,
  rulesSummaryMax: 4000,
  descriptionMax: 4000,
  methodologyMax: 300,
  symbolMax: 40,
  regionMax: 80,
  timezoneMax: 80,
  rationaleLongMax: 1200,
  rationaleTrendMax: 600,
  chatContentMax: 12000,
  backtestSummaryMax: 2000,
} as const;

export type MarketCategory = 'stocks' | 'crypto' | 'forex' | 'metals' | 'futures';
export type Timeframe =
  | '1m'
  | '2m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '45m'
  | '1h'
  | '2h'
  | '3h'
  | '4h'
  | '1d'
  | '1w'
  | '1M'
  | '3M'
  | '6M'
  | '12M';

export const TIMEFRAME_TO_UDF_RESOLUTION: Record<Timeframe, string> = {
  '1m': '1',
  '2m': '2',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '45m': '45',
  '1h': '60',
  '2h': '120',
  '3h': '180',
  '4h': '240',
  '1d': '1D',
  '1w': '1W',
  '1M': '1M',
  '3M': '3M',
  '6M': '6M',
  '12M': '12M',
};

export const TIMEFRAME_SHORT_LABELS: Record<Timeframe, string> = {
  '1m': '1m',
  '2m': '2m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '45m': '45m',
  '1h': '1h',
  '2h': '2h',
  '3h': '3h',
  '4h': '4h',
  '1d': 'D',
  '1w': 'W',
  '1M': '1M',
  '3M': '3M',
  '6M': '6M',
  '12M': '12M',
};

export const TIMEFRAME_GROUPS: Array<{
  label: string;
  items: Array<{ id: Timeframe; label: string; short: string }>;
}> = [
  {
    label: 'MINUTES',
    items: [
      { id: '1m', label: '1 minute', short: '1m' },
      { id: '2m', label: '2 minutes', short: '2m' },
      { id: '3m', label: '3 minutes', short: '3m' },
      { id: '5m', label: '5 minutes', short: '5m' },
      { id: '15m', label: '15 minutes', short: '15m' },
      { id: '30m', label: '30 minutes', short: '30m' },
      { id: '45m', label: '45 minutes', short: '45m' },
    ],
  },
  {
    label: 'HOURS',
    items: [
      { id: '1h', label: '1 hour', short: '1h' },
      { id: '2h', label: '2 hours', short: '2h' },
      { id: '3h', label: '3 hours', short: '3h' },
      { id: '4h', label: '4 hours', short: '4h' },
    ],
  },
  {
    label: 'DAYS & MONTHS',
    items: [
      { id: '1d', label: '1 day', short: 'D' },
      { id: '1w', label: '1 week', short: 'W' },
      { id: '1M', label: '1 month', short: '1M' },
      { id: '3M', label: '3 months', short: '3M' },
      { id: '6M', label: '6 months', short: '6M' },
      { id: '12M', label: '12 months', short: '12M' },
    ],
  },
];

export const ALL_TIMEFRAMES: Timeframe[] = [
  '1m',
  '2m',
  '3m',
  '5m',
  '15m',
  '30m',
  '45m',
  '1h',
  '2h',
  '3h',
  '4h',
  '1d',
  '1w',
  '1M',
  '3M',
  '6M',
  '12M',
];
export type TradingSessionId = 'asian' | 'london' | 'new_york';
export type TradingFrequency = 'scalping' | 'intraday' | 'swing' | 'conservative';
export type StrategyEngineType =
  | 'price_action'
  | 'ema_crossover'
  | 'rsi_reversion'
  | 'macd_trend'
  | 'bollinger_breakout'
  | 'vwap_pullback'
  | 'session_breakout';

export type ChartStyle = 'candles' | 'hollow_candles' | 'line' | 'area';
export type ChartLayoutMode = '1x1' | '2x1' | '2x2';
export type DrawingToolType =
  | 'cursor'
  | 'trendline'
  | 'ray'
  | 'extended'
  | 'horizontal'
  | 'horizontal_ray'
  | 'vertical'
  | 'channel'
  | 'fib'
  | 'fib_ext'
  | 'pattern'
  | 'long_pos'
  | 'short_pos'
  | 'date_range'
  | 'price_range'
  | 'path'
  | 'brush'
  | 'rect'
  | 'circle'
  | 'text'
  | 'marker'
  | 'ruler'
  | 'zoom';

export interface ReplayTrade {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryTime: number;
  entryPrice: number;
  exitTime?: number;
  exitPrice?: number;
  stopLoss: number;
  takeProfit: number;
  quantity: number;
  status: 'OPEN' | 'CLOSED';
  pnl: number;
  exitReason?: 'MANUAL' | 'STOP_LOSS' | 'TAKE_PROFIT' | 'SESSION_END';
}

export interface IpLocationInfo {
  ip: string;
  city: string;
  region: string;
  country: string;
  countryCode: string;
  timezone: string;
  latitude?: number;
  longitude?: number;
  isp?: string;
  source: 'server_ip' | 'client_ip' | 'browser_tz';
  detectedAt: string;
}

export interface TraderProfile {
  preferredName: string;
  traderType: TradingFrequency;
  tradesPerDay: number;
  targetRr: number;
  riskPerTradePct: number;
  fictionalCapital: number;
  allowedMarkets: MarketCategory[];
  activeSessions: TradingSessionId[];
  detectedLocation: IpLocationInfo | null;
  onboardingCompleted: boolean;
  updatedAt: string;
}

export interface ReplaySessionSummary {
  id: string;
  symbol: string;
  startingCapital: number;
  endingBalance: number;
  netPnl: number;
  netPnlPct: number;
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  profitFactor: number;
  avgRr: number;
  maxDrawdownPct: number;
  bestTradePnl: number;
  worstTradePnl: number;
  timeframesUsed: Timeframe[];
  startTime: number | null;
  endTime: number | null;
  trades: ReplayTrade[];
  completedAt: string;
}

export interface ChartIndicatorInstance {
  id: string;
  type: 'ema' | 'sma' | 'bb' | 'rsi' | 'macd' | 'stoch' | 'supertrend' | 'vwap';
  label: string;
  period: number;
  color: string;
  visible: boolean;
}

export interface ChartDrawing {
  id: string;
  symbol: string;
  tool: Exclude<DrawingToolType, 'cursor' | 'zoom'>;
  p1: { time: number; price: number };
  p2?: { time: number; price: number };
  points?: Array<{ time: number; price: number }>;
  color: string;
  note?: string;
  text?: string;
  locked?: boolean;
  hidden?: boolean;
}

export interface ChartAppearanceConfig {
  upColor: string;
  downColor: string;
  showGrid: boolean;
  showVertGrid?: boolean;
  showHorzGrid?: boolean;
  showVolume: boolean;
  showSessionMarkers: boolean;
  showWatermark: boolean;
}

export interface CustomWatchlist {
  id: string;
  ownerId?: string;
  name: string;
  category: string;
  symbols: string[];
  flaggedSymbols: string[];
  updatedAt: string;
}

export interface PriceAlert {
  id: string;
  ownerId?: string;
  symbol: string;
  condition: 'crossing_up' | 'crossing_down' | 'rsi_overbought' | 'rsi_oversold';
  targetValue: number;
  note: string;
  status: 'ACTIVE' | 'TRIGGERED' | 'PAUSED';
  createdAt: string;
}

export interface StrategyParams {
  fastPeriod: number;
  slowPeriod: number;
  rsiPeriod: number;
  rsiOverbought: number;
  rsiOversold: number;
  stopLossAtrMult: number;
  takeProfitRr: number;
  riskPerTradePct: number;
}

export interface TradingSettings {
  ownerId?: string;
  maxTradesPerDay: number;
  tradingFrequency: TradingFrequency;
  allowedMarkets: MarketCategory[];
  allowedSymbols: string[];
  region: string;
  timezone: string;
  activeSessions: TradingSessionId[];
  enforceSessionSchedule: boolean;
  riskPerTradePct: number;
}

export interface KnowledgeDocument {
  id: string;
  ownerId?: string;
  title: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  summary: string;
  concepts: string[];
  indicators: string[];
  rulesSummary: string;
  createdAt: string;
}

export interface StrategyVisualSpec {
  style:
    | 'clean_price_action'
    | 'ema_trend'
    | 'rsi_oscillator'
    | 'macd_trend'
    | 'bollinger'
    | 'vwap'
    | 'session_box';
  showKeyLevels: boolean;
  showZones: boolean;
  showBosMarkers: boolean;
  showLiquiditySweeps: boolean;
  showEmaLines: boolean;
  maxStructureLabels: number;
  swingLookback: number;
  comprehensionNote?: string;
}

export interface CompiledRuleCondition {
  id: string;
  description: string;
  source_citation: string;
  status: 'EXPLICIT' | 'UNSPECIFIED_EXPLICIT_RULE';
}

export interface GoldenExample {
  pair: string;
  timeframe: string;
  date: string;
  entry_price?: string;
  stop_loss?: string;
  take_profit?: string;
  zone_high?: string;
  zone_low?: string;
  notes: string;
  source_citation: string;
}

export interface ExtractedVisualStyle {
  element: string;
  label: string;
  color_hex: string;
  line_style: 'solid' | 'dashed' | 'dotted';
  marker_shape: string;
  source_citation: string;
}

export type ExecutableConditionType =
  | 'liquidity_sweep_low'
  | 'liquidity_sweep_high'
  | 'bos_bull'
  | 'bos_bear'
  | 'choch_bull'
  | 'choch_bear'
  | 'fvg_retest_bull'
  | 'fvg_retest_bear'
  | 'order_block_retest_bull'
  | 'order_block_retest_bear'
  | 'supply_zone_touch'
  | 'demand_zone_touch'
  | 'sr_level_bounce_bull'
  | 'sr_level_bounce_bear'
  | 'engulfing_bull'
  | 'engulfing_bear'
  | 'pin_bar_bull'
  | 'pin_bar_bear'
  | 'inside_bar_break_up'
  | 'inside_bar_break_down'
  | 'displacement_candle_bull'
  | 'displacement_candle_bear'
  | 'trend_structure_bull'
  | 'trend_structure_bear'
  | 'ema_cross_up'
  | 'ema_cross_down'
  | 'price_above_ema'
  | 'price_below_ema'
  | 'sma_cross_up'
  | 'sma_cross_down'
  | 'price_above_sma'
  | 'price_below_sma'
  | 'price_above_vwap'
  | 'price_below_vwap'
  | 'rsi_cross_above'
  | 'rsi_cross_below'
  | 'rsi_above'
  | 'rsi_below'
  | 'macd_cross_up'
  | 'macd_cross_down'
  | 'bb_break_up'
  | 'bb_break_down'
  | 'bb_touch_low'
  | 'bb_touch_high'
  | 'session_range_break_up'
  | 'session_range_break_down'
  | 'session_high_sweep'
  | 'session_low_sweep'
  | 'fib_retracement_bull'
  | 'fib_retracement_bear'
  | 'trendline_bounce_bull'
  | 'trendline_bounce_bear'
  | 'trendline_break_up'
  | 'trendline_break_down'
  | 'stoch_cross_up'
  | 'stoch_cross_down'
  | 'stoch_oversold'
  | 'stoch_overbought'
  | 'supertrend_bull'
  | 'supertrend_bear'
  | 'volume_spike';

export interface ExecutableEntryCondition {
  type: ExecutableConditionType;
  label: string;
  source_citation: string;
  lookback?: number;
  recent_window?: number;
  period?: number;
  fast?: number;
  slow?: number;
  signal?: number;
  level?: number;
  std?: number;
  min_body_pct?: number;
  wick_ratio?: number;
  entry_pct?: number;
  tf?: 'current' | '1h' | '4h' | '1d';
  session?: TradingSessionId;
}

export interface ExecutableIndicatorSpec {
  type: 'ema' | 'sma' | 'bb' | 'rsi' | 'macd' | 'vwap' | 'stoch' | 'supertrend' | 'atr';
  period: number;
  label?: string;
  color_hex?: string;
  source_citation: string;
}

export interface ExtractedTradingTool {
  tool:
    | 'fibonacci'
    | 'trendline'
    | 'channel'
    | 'supply_demand'
    | 'order_block'
    | 'fvg'
    | 'liquidity_sweep'
    | 'bos_choch'
    | 'support_resistance'
    | 'session_box'
    | 'long_short_position';
  label: string;
  role?: string;
  params?: string;
  levels?: number[];
  color_hex?: string;
  source_citation: string;
}

export interface ExecutableStopLossRule {
  mode:
    | 'sweep_wick'
    | 'swing_low_high'
    | 'zone_edge'
    | 'prev_candle'
    | 'atr_multiple'
    | 'fixed_pct';
  value: number;
  lookback?: number;
  description: string;
  source_citation: string;
}

export interface ExecutableTakeProfitRule {
  mode:
    | 'fixed_rr'
    | 'opposing_swing'
    | 'opposing_zone'
    | 'session_extreme'
    | 'atr_multiple'
    | 'fixed_pct';
  value: number;
  description: string;
  source_citation: string;
}

export interface ExecutableStrategyLogic {
  direction: 'both' | 'long_only' | 'short_only';
  execution_mode?: 'all_conditions' | 'ordered_sequence';
  session_filter: TradingSessionId[];
  htf_timeframe?: '1h' | '4h' | '1d' | '1w';
  indicators: ExecutableIndicatorSpec[];
  long_conditions: ExecutableEntryCondition[];
  short_conditions: ExecutableEntryCondition[];
  stop_loss_rule: ExecutableStopLossRule;
  take_profit_rule: ExecutableTakeProfitRule;
  fidelity_status: 'EXACT_COMPILED' | 'PARTIAL_RULES_NEED_CLARIFICATION';
  missing_details: string[];
}

export interface OperationalConceptDefinition {
  concept: string;
  operational_definition: string;
  required_sequence_step?: number;
  source_citation: string;
  status: 'DEFINED' | 'GAP_UNSPECIFIED';
}

export interface StrategyImplementationSpec {
  strategy_identification: string;
  market_conditions: string;
  market_structure: string;
  liquidity: string;
  confirmation: string;
  entry_conditions: string;
  risk_management: string;
  trade_invalidation: string;
  chart_representation: string;
  backtesting_conditions: string;
  unresolved_gaps: string[];
  approval_status: 'DRAFT_PENDING_APPROVAL' | 'APPROVED' | 'REVISION_REQUESTED';
  revision_number: number;
  revision_notes: Array<{ note: string; createdAt: string }>;
}

export interface ValidationComparisonItem {
  status: 'PASS' | 'WARN' | 'FAIL';
  summary: string;
}

export interface StrategyValidationReport {
  validatedAt: string;
  symbol: string;
  timeframe: string;
  barsEvaluated: number;
  signalsTriggered: number;
  repaintingCheck: {
    passed: boolean;
    testedBars: number;
    mismatches: number;
    detail: string;
  };
  sequenceCheck: {
    passed: boolean;
    enforcesOrder: boolean;
    stepCount: number;
    detail: string;
  };
  checks: Array<{ label: string; passed: boolean; detail: string }>;
  comparisons: {
    source_comparison: ValidationComparisonItem;
    visual_comparison: ValidationComparisonItem;
    execution_comparison: ValidationComparisonItem;
  };
  overallStatus: 'VERIFIED' | 'NEEDS_REFINEMENT' | 'BLOCKED';
}

export type StrategyLearningStage =
  | '01_EXTRACTED'
  | '02_SPEC_PENDING'
  | '03_IMPLEMENTED'
  | '04_VALIDATED';

export interface CompiledStrategySpec {
  explicit_entry_rules: CompiledRuleCondition[];
  explicit_exit_rules: CompiledRuleCondition[];
  risk_management_rules: CompiledRuleCondition[];
  avoid_conditions?: CompiledRuleCondition[];
  pre_entry_checklist?: string[];
  risk_reward_ratio?: string;
  unspecified_rules: string[];
  golden_examples: GoldenExample[];
  visual_style: ExtractedVisualStyle[];
  trading_tools?: ExtractedTradingTool[];
  executable_logic?: ExecutableStrategyLogic;
  learning_stage?: StrategyLearningStage;
  operational_definitions?: OperationalConceptDefinition[];
  implementation_spec?: StrategyImplementationSpec;
  validation_report?: StrategyValidationReport;
}

export interface TradingStrategy {
  id: string;
  ownerId?: string;
  docId: string;
  name: string;
  sourceLabel: string;
  methodology: string;
  timeframe: Timeframe;
  preferredSymbols: string[];
  preferredSessions: TradingSessionId[];
  engineType: StrategyEngineType;
  params: StrategyParams;
  entryRules: string[];
  exitRules: string[];
  description: string;
  isActive: boolean;
  pineScript?: string;
  visualSpec?: StrategyVisualSpec;
  compilerSpec?: CompiledStrategySpec;
  createdAt: string;
  updatedAt: string;
}

export interface TradeRationale {
  whyConsidered: string;
  marketConditions: string;
  prevailingTrend: string;
  entryReasoning: string;
}

export interface TradeRecord {
  id: string;
  ownerId?: string;
  symbol: string;
  market: MarketCategory;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  stopLoss: number;
  takeProfit: number;
  status: 'OPEN' | 'CLOSED';
  pnl: number;
  pnlPct: number;
  session: TradingSessionId | 'off_hours';
  strategyId: string;
  strategyName: string;
  rationale: TradeRationale;
  tradeDate: string;
  executedAt: string;
  closedAt: string;
}

export interface OHLCVBar {
  time: number; // UTC Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TradingViewSymbolMeta {
  symbol: string;
  ticker: string;
  name: string;
  description: string;
  exchange: string;
  market: MarketCategory;
  type: 'stock' | 'crypto' | 'forex' | 'metals' | 'futures' | 'index';
  session: string;
  timezone: string;
  pricescale: number;
  minmov: number;
  supported_resolutions: string[];
  has_intraday: boolean;
  data_status: 'streaming' | 'endofday';
  basePrice: number;
}

export interface SessionWindowInfo {
  id: TradingSessionId;
  label: string;
  utcRange: string;
  localRange: string;
  isActiveNow: boolean;
  isSelectedByUser: boolean;
}

export interface MarketHourStatus {
  market: MarketCategory;
  label: string;
  isOpen: boolean;
  state: 'OPEN' | 'CLOSED' | 'PRE_MARKET' | 'AFTER_HOURS';
  reason: string;
  regularHoursLocal: string;
  nextChangeLabel: string;
}

export interface SessionStatusSnapshot {
  timezone: string;
  region: string;
  localTimeFormatted: string;
  tradeDateLocal: string;
  activeSessionIds: TradingSessionId[];
  currentPrimarySession: TradingSessionId | 'off_hours';
  isWithinUserSchedule: boolean;
  windows: SessionWindowInfo[];
  marketHours?: Record<MarketCategory, MarketHourStatus>;
}

export interface MarketAnalysisReport {
  symbol: string;
  timeframe: Timeframe;
  windowStart: string;
  windowEnd: string;
  barsCount: number;
  currentPrice: number;
  periodChangePct: number;
  periodHigh: number;
  periodLow: number;
  rangePositionPct: number;
  trend: 'Uptrend' | 'Downtrend' | 'Consolidation';
  trendStrength: string;
  ema20: number;
  ema50: number;
  rsi14: number;
  atr14: number;
  atrPct: number;
  macdHistogram: number;
  supportLevels: number[];
  resistanceLevels: number[];
  detectedPatterns: string[];
  sessionVolatility: {
    asianAvgRangePct: number;
    londonAvgRangePct: number;
    newYorkAvgRangePct: number;
  };
  opportunitySummary: string;
  dataSource: 'live_feed' | 'historical_model';
}

export interface BacktestTrade {
  id: string;
  side: 'LONG' | 'SHORT';
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  quantity: number;
  pnl: number;
  pnlPct: number;
  rMultiple: number;
  session: TradingSessionId | 'off_hours';
  exitReason: 'TAKE_PROFIT' | 'STOP_LOSS' | 'SIGNAL_EXIT' | 'END_OF_WINDOW';
  signalRule: string;
}

export interface BacktestEquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
}

export interface BacktestResult {
  id: string;
  strategyId: string;
  strategyName: string;
  symbol: string;
  timeframe: Timeframe;
  initialCapital: number;
  finalEquity: number;
  totalReturnPct: number;
  winRate: number;
  profitFactor: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  expectancyDollar: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  verdict: 'RELIABLE' | 'MODERATE' | 'NEEDS_REFINEMENT';
  verdictReason: string;
  sessionRespect: boolean;
  maxTradesPerDay: number;
  skippedBySession: number;
  skippedByDailyCap: number;
  sessionBreakdown: {
    asian: { trades: number; winRate: number; pnl: number };
    london: { trades: number; winRate: number; pnl: number };
    new_york: { trades: number; winRate: number; pnl: number };
    off_hours: { trades: number; winRate: number; pnl: number };
  };
  windowStart?: string;
  windowEnd?: string;
  barsEvaluated?: number;
  dataSource?: 'live_feed' | 'historical_model';
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTrade[];
  createdAt: string;
}

export type AgentRoleId =
  | 'orchestrator'
  | 'document_analyst'
  | 'market_researcher'
  | 'strategy_architect'
  | 'technical_analyst'
  | 'risk_manager'
  | 'execution_agent'
  | 'backtest_evaluator'
  | 'performance_coach';

export interface AgentTraceStep {
  agent: AgentRoleId;
  agentLabel: string;
  status: 'completed' | 'blocked' | 'advisory';
  finding: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface BehaviorObservation {
  key: string;
  category: 'strength' | 'weakness' | 'habit';
  maturity: 'confirmed_pattern' | 'short_term_observation';
  title: string;
  detail: string;
  sampleSize: number;
  metricValue: string;
}

export interface BehaviorProposal {
  id: string;
  ownerId?: string;
  agentRole: string;
  title: string;
  rationale: string;
  targetScope: 'strategy_params' | 'trading_settings';
  patch: Record<string, unknown>;
  status: 'PENDING' | 'APPROVED' | 'DISMISSED';
  createdAt: string;
}

export interface TraderBehaviorReport {
  retentionEnabled: boolean;
  totalAnalyzedTrades: number;
  detectedStyle: string;
  trendAlignmentRatePct: number;
  avgPlannedRr: number;
  prematureExitRatePct: number;
  overtradingDaysCount: number;
  sessionWinRates: {
    asian: { trades: number; winRate: number; pnl: number };
    london: { trades: number; winRate: number; pnl: number };
    new_york: { trades: number; winRate: number; pnl: number };
    off_hours: { trades: number; winRate: number; pnl: number };
  };
  observations: BehaviorObservation[];
  recommendedAdjustments: Array<Omit<BehaviorProposal, 'id' | 'ownerId' | 'status' | 'createdAt'>>;
}

export interface TraderBehaviorProfile {
  ownerId?: string;
  retentionEnabled: boolean;
  detectedStyle: string;
  strengths: string[];
  weaknesses: string[];
  dismissedKeys: string[];
  updatedAt: string;
}

export interface ChartControlAction {
  symbol?: string;
  timeframe?: Timeframe;
  focusTimestamp?: number;
  startDate?: string;
  endDate?: string;
  showSessionMarkers?: boolean;
  highlightMode?: 'structure' | 'backtest' | 'sessions';
  startLiveReplay?: boolean;
  enableAutoTrade?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  symbol: string;
  createdAt: string;
  agentTrace?: AgentTraceStep[];
  chartAction?: ChartControlAction;
  tradeTicket?: {
    executed: boolean;
    blockedReason?: string;
    trade?: TradeRecord;
    proposedOrder?: {
      symbol: string;
      side: 'LONG' | 'SHORT';
      entryPrice: number;
      stopLoss: number;
      takeProfit: number;
      quantity: number;
      rationale: TradeRationale;
    };
  };
  backtestSummary?: {
    strategyName: string;
    symbol: string;
    timeframe: Timeframe;
    windowStart?: string;
    windowEnd?: string;
    totalTrades: number;
    winRate: number;
    profitFactor: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    verdict: BacktestResult['verdict'];
    verdictReason: string;
  };
}

export interface IndicatorOverlayData {
  fastEma: Array<{ time: number; value: number }>;
  slowEma: Array<{ time: number; value: number }>;
  bbUpper?: Array<{ time: number; value: number }>;
  bbLower?: Array<{ time: number; value: number }>;
  rsi: Array<{ time: number; value: number }>;
}
