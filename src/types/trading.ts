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
  normalizedSourceKey?: string;
  idempotencyKey?: string;
  evidenceProfile?: {
    ingestionMechanism?: string;
    durationSeconds?: number;
    segmentCount?: number;
    segmentsCompleted?: number;
    segmentCoveragePct?: number;
    hasSpokenAudio?: boolean;
    hasChartDemonstrations?: boolean;
    totalTokens?: number;
    videoTokensUsed?: number;
    conflictCount?: number;
    detectedModelVariants?: string[];
  };
  artifactRefId?: string;
  evidenceCacheKey?: string;
  storageState?: 'COMPLETE' | 'CHUNKED' | 'PARTIAL';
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
  tf?: 'current' | '1h' | '4h' | '1d' | '1w';
  session?: TradingSessionId;
  // Phase 2B.1 trader-defined operational specifications (required for advanced PA concepts)
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  zone_buffer_atr?: number;
  impulse_atr_mult?: number;
  pivot_len?: number;
  session_window?: string; // HHMM-HHMM (e.g. "0000-0700")
  session_tz?: string; // IANA timezone (e.g. "Europe/London", "America/New_York", "UTC")
  touch_tolerance_atr?: number;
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
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  zone_buffer_atr?: number;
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
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  session_window?: string;
  session_tz?: string;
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
  irVersion?: string;
  specFingerprint?: string;
  codeFingerprint?: string;
  auditPassed?: boolean;
  parityPassed?: boolean;
}

export type ExecutionFillMode = 'signal_close' | 'next_bar_open';
export type IntrabarAmbiguityPolicy = 'stop_first' | 'target_first' | 'open_proximity';

export interface ExecutionAssumptions {
  fillMode: ExecutionFillMode;
  commissionPct: number; // Per-side commission as percent of notional (e.g. 0.04 = 4 bps)
  slippageBps: number; // Adverse slippage per fill in basis points (e.g. 1 = 0.01%)
  intrabarAmbiguity: IntrabarAmbiguityPolicy;
  allowPyramiding: false;
  positionSizingMode: 'fixed_risk_pct' | 'percent_of_equity';
  riskPerTradePct: number;
  initialCapital: number;
  pricescale: number;
  mintick: number;
  timezone: string;
  // Phase 2B.1 exact instrument & leverage sizing parameters (shared identically with Pine v6)
  pointValue?: number; // Contract multiplier (1 for FX/stocks/spot crypto)
  qtyStep?: number; // Minimum quantity increment (rounding precision)
  minQty?: number; // Minimum tradable quantity
  maxLeverage?: number; // Max notional / equity leverage cap
  includeCostsInRisk?: boolean; // Include est. commission + slippage in risk-per-unit denominator
  maxTradesPerDay?: number;
  enforceSessionSchedule?: boolean;
  activeSessions?: TradingSessionId[];
}

export type CanonicalSupportLevel = 'EXACT_PARITY' | 'UNSUPPORTED_BLOCKED';

export interface CanonicalConditionSpec {
  id: string;
  side: 'long' | 'short';
  order: number;
  type: ExecutableConditionType;
  label: string;
  source_citation: string;
  lookback: number;
  recent_window: number;
  period: number;
  fast: number;
  slow: number;
  signal: number;
  level: number;
  std: number;
  min_body_pct: number;
  wick_ratio: number;
  entry_pct: number;
  tf: 'current' | '1h' | '4h' | '1d' | '1w';
  session?: TradingSessionId;
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  zone_buffer_atr?: number;
  impulse_atr_mult?: number;
  pivot_len?: number;
  session_window?: string;
  session_tz?: string;
  touch_tolerance_atr?: number;
  supportLevel: CanonicalSupportLevel;
  unsupportedReason?: string;
}

export interface CanonicalStopLossSpec {
  mode: ExecutableStopLossRule['mode'];
  value: number;
  lookback: number;
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  zone_buffer_atr?: number;
  description: string;
  source_citation: string;
  supportLevel: CanonicalSupportLevel;
  unsupportedReason?: string;
}

export interface CanonicalTakeProfitSpec {
  mode: ExecutableTakeProfitRule['mode'];
  value: number;
  zone_source?: 'pivot_base' | 'order_block' | 'fvg';
  session_window?: string;
  session_tz?: string;
  description: string;
  source_citation: string;
  supportLevel: CanonicalSupportLevel;
  unsupportedReason?: string;
}

export interface CanonicalExecutableIR {
  irVersion: string;
  strategyId: string;
  strategyName: string;
  strategyVersion: number;
  methodology: string;
  traderId?: string;
  sourceId?: string;
  timeframe: Timeframe;
  direction: 'both' | 'long_only' | 'short_only';
  executionMode: 'all_conditions' | 'ordered_sequence';
  seqMaxBars: number;
  confirmOnClose: boolean;
  sessionFilter: TradingSessionId[];
  htfTimeframe?: '1h' | '4h' | '1d' | '1w';
  indicators: ExecutableIndicatorSpec[];
  longConditions: CanonicalConditionSpec[];
  shortConditions: CanonicalConditionSpec[];
  stopLoss: CanonicalStopLossSpec;
  takeProfit: CanonicalTakeProfitSpec;
  riskPerTradePct: number;
  assumptions: ExecutionAssumptions;
  blocked: boolean;
  blockedReasons: string[];
  warnings: string[];
  supportedFeatures: string[];
  unsupportedFeatures: string[];
  specFingerprint: string;
  compiledAt: string;
}

export type AuditFindingSeverity = 'CRITICAL' | 'ERROR' | 'WARNING';

export type AuditFindingCategory =
  | 'omitted_condition'
  | 'unauthorized_addition'
  | 'altered_parameter'
  | 'incorrect_sequencing'
  | 'timeframe_inconsistency'
  | 'repainting_lookahead'
  | 'sl_tp_mismatch'
  | 'execution_assumption_mismatch'
  | 'unsupported_pine'
  | 'header_or_syntax'
  | 'blocked_ir';

export interface AuditFinding {
  id: string;
  severity: AuditFindingSeverity;
  category: AuditFindingCategory;
  ruleRef: string;
  message: string;
  expected?: string;
  actual?: string;
  line?: number;
}

export interface PineCodeAuditReport {
  auditorVersion: string;
  auditedAt: string;
  strategyId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  status: 'PASSED' | 'FAILED' | 'BLOCKED';
  passed: boolean;
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    detail: string;
  }>;
  findings: AuditFinding[];
  parsedSummary: {
    pineVersion: number | null;
    isStrategy: boolean;
    processOrdersOnClose: boolean | null;
    calcOnEveryTick: boolean | null;
    pyramiding: number | null;
    commissionValue: number | null;
    slippageTicks: number | null;
    indicatorCalls: string[];
    htfRequests: string[];
    entryCalls: string[];
    exitCalls: string[];
    longConditionCount: number;
    shortConditionCount: number;
    hasSequenceStateMachine: boolean;
    hasLookaheadOn: boolean;
    hasVarip: boolean;
  };
}

export interface ParityDiscrepancy {
  type:
    | 'signal_timestamp'
    | 'signal_side'
    | 'entry_price'
    | 'exit_time'
    | 'exit_price'
    | 'exit_reason'
    | 'stop_loss'
    | 'take_profit'
    | 'position_size'
    | 'trade_count'
    | 'metric_mismatch'
    | 'causality_violation'
    | 'replay_mismatch';
  tradeIndex?: number;
  barTime?: number;
  field: string;
  canonicalValue: string;
  pineValue: string;
  delta?: number;
  tolerance?: number;
  detail: string;
}

export interface ParityMetricsSnapshot {
  tradeCount: number;
  winningTrades: number;
  losingTrades: number;
  finalEquity: number;
  totalReturnPct: number;
  winRate: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalCommission: number;
}

export interface ParityTolerances {
  priceTolerance: number;
  qtyTolerance: number;
  equityTolerance: number;
  pctTolerance: number;
}

export interface StrategyParityReport {
  parityVersion: string;
  testedAt: string;
  strategyId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  symbol: string;
  timeframe: string;
  barsEvaluated: number;
  assumptions: ExecutionAssumptions;
  tolerances: ParityTolerances;
  status: 'PASSED' | 'FAILED' | 'BLOCKED';
  passed: boolean;
  tradingViewVerified: false;
  tradingViewDisclaimer: string;
  canonicalMetrics: ParityMetricsSnapshot;
  pineMetrics: ParityMetricsSnapshot;
  replaySignalsCompared: number;
  replayMismatches: number;
  causalityTest: {
    passed: boolean;
    testedIndices: number;
    futureMutationMismatches: number;
    detail: string;
  };
  discrepancies: ParityDiscrepancy[];
  blockedReasons: string[];
  summary: string;
}

export interface TradingViewTradeRow {
  tradeNumber: number;
  side: 'LONG' | 'SHORT';
  entryTimeRaw: string;
  exitTimeRaw: string;
  entryTimeSec: number | null;
  exitTimeSec: number | null;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  profit: number;
  profitPct?: number;
  commission?: number;
  signal?: string;
  exitSignal?: string;
}

export interface ExternalTradingViewVerificationReport {
  verificationVersion: string;
  verifiedAt: string;
  strategyId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  datasetHash: string;
  symbol: string;
  timeframe: string;
  barsEvaluated: number;
  tradingViewVerified: boolean;
  verificationScope: 'EXTERNAL_TRADINGVIEW_CSV' | 'INTERNAL_ONLY_NO_CSV';
  status: 'VERIFIED' | 'FAILED' | 'BLOCKED' | 'INCOMPLETE';
  csvRowsParsed: number;
  tvTradesPaired: number;
  canonicalTradeCount: number;
  matchedTrades: number;
  tolerances: ParityTolerances & { timeToleranceSec: number };
  tvMetrics: {
    tradeCount: number;
    winRate: number;
    netProfit: number;
    profitFactor: number;
    totalCommission: number;
  };
  canonicalMetrics: ParityMetricsSnapshot;
  discrepancies: ParityDiscrepancy[];
  parseErrors: string[];
  disclaimer: string;
  summary: string;
}

export interface StrategyAuditEntry {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  status: 'PASSED' | 'FAILED' | 'BLOCKED';
  passed: boolean;
  findingCount: number;
  report?: PineCodeAuditReport;
  createdAt: string;
}

export interface StrategyParityEntry {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  symbol: string;
  timeframe: string;
  status: 'PASSED' | 'FAILED' | 'BLOCKED';
  passed: boolean;
  discrepancyCount: number;
  tradingViewVerified: false;
  report?: StrategyParityReport;
  createdAt: string;
}

export type StrategyLearningStage =
  | '01_EXTRACTED'
  | '02_SPEC_PENDING'
  | '03_IMPLEMENTED'
  | '04_VALIDATED';

export type EvidenceAccessLevel =
  | 'full_video_multimodal'
  | 'transcript_and_frames'
  | 'transcript_only'
  | 'storyboard_partial'
  | 'thumbnail_only'
  | 'metadata_only'
  | 'document_full'
  | 'text_notes';

export type IngestionMechanism =
  | 'native_gemini_youtube'
  | 'native_gemini_uploaded_video'
  | 'transcript_and_frames'
  | 'transcript_only'
  | 'storyboard_partial'
  | 'thumbnail_only'
  | 'metadata_only'
  | 'document_full'
  | 'text_notes'
  | 'cache_hit';

export type FrameSourceKind =
  | 'native_video_stream'
  | 'storyboard_mosaic'
  | 'keyframe'
  | 'thumbnail'
  | 'none';

export interface AudiovisualObservation {
  timestamp: string;
  spoken: string;
  visual: string;
  relevance?: string;
}

export interface CrossSegmentConflict {
  topic: string;
  segmentA: string;
  segmentB: string;
  description: string;
}

export interface IngestionMechanismAttempt {
  mechanism: string;
  attempted: boolean;
  succeeded: boolean;
  durationMs: number;
  error?: string;
  note?: string;
}

export interface EvidenceCompletenessGate {
  access_level: EvidenceAccessLevel;
  is_complete: boolean;
  has_transcript: boolean;
  transcript_chars: number;
  has_storyboard: boolean;
  frame_count: number;
  keyframe_count: number;
  has_chapters: boolean;
  has_user_notes: boolean;
  citation_coverage_pct: number;
  timestamp_citations_found: number;
  limitations: string[];
  verification_note: string;
  ingestion_mechanism?: IngestionMechanism;
  frame_source_kind?: FrameSourceKind;
  duration_seconds?: number;
  segment_count?: number;
  segments_completed?: number;
  segment_coverage_pct?: number;
  has_spoken_audio?: boolean;
  has_chart_demonstrations?: boolean;
  video_tokens_used?: number;
  audiovisual_observations?: AudiovisualObservation[];
  cross_segment_conflicts?: CrossSegmentConflict[];
  fallback_reason?: string;
  fallback_attempts?: IngestionMechanismAttempt[];
  processing_duration_ms?: number;
  api_calls?: number;
  total_tokens?: number;
  from_cache?: boolean;
}

export type IngestionJobStatus =
  | 'queued'
  | 'probing'
  | 'segmenting'
  | 'analyzing_segments'
  | 'consolidating'
  | 'sanitizing'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'failed';

export interface IngestionSegmentWindow {
  index: number;
  startSec: number;
  endSec: number;
  overlapFromPrevSec: number;
  label: string;
  chapterTopics: string[];
}

export interface IngestionTokenUsage {
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  videoTokens: number;
  textTokens: number;
  totalTokens: number;
}

export interface IngestionJobMetrics {
  durationMs: number;
  apiCalls: number;
  retries: number;
  cacheHits: number;
  tokens: IngestionTokenUsage;
  mechanismUsed: IngestionMechanism | 'pending';
  segmentDurationsMs: Record<number, number>;
}

export interface VideoCapabilitiesReport {
  sdkPackage: '@google/genai';
  sdkVersion: string;
  defaultApiVersion: string;
  primaryModel: string;
  overviewModel: string;
  apiKeyConfigured: boolean;
  interactionsCreateSupported: boolean;
  interactionsGetSupported: boolean;
  interactionsCancelSupported: boolean;
  interactionsBackgroundSupported: boolean;
  staticMediaOffsetSegmentationSupported: boolean;
  filesApiSupported: boolean;
  nativeYouTubeVerified?: boolean;
  lastProbeError?: string;
  checkedAt: string;
}

export type ParameterOrigin = 'source_derived' | 'user_configured' | 'unresolved';

export interface StrategyParameterOrigins {
  risk_reward_ratio: ParameterOrigin;
  stop_loss_rule: ParameterOrigin;
  take_profit_rule: ParameterOrigin;
  session_filter: ParameterOrigin;
  timeframe: ParameterOrigin;
}

export type RulePreservationStatus =
  | 'preserved'
  | 'equivalently_normalized'
  | 'unsupported'
  | 'unresolved'
  | 'invalid'
  | 'unexpectedly_dropped';

export interface RulePreservationLedgerEntry {
  ruleId: string;
  category:
    | 'timeframe'
    | 'direction'
    | 'execution_mode'
    | 'session_filter'
    | 'htf_timeframe'
    | 'indicator'
    | 'long_condition'
    | 'short_condition'
    | 'condition_parameter'
    | 'stop_loss'
    | 'take_profit'
    | 'risk_reward'
    | 'semantic_gap';
  sourceRef?: string;
  evidence?: string;
  originalValue: unknown;
  sanitizedValue: unknown;
  canonicalRepresentation?: string;
  pineRepresentation?: string;
  status: RulePreservationStatus;
  reason?: string;
  required: boolean;
}

export interface RulePreservationLedger {
  version: '1.0';
  totalRules: number;
  preservedCount: number;
  normalizedCount: number;
  unsupportedCount: number;
  unresolvedCount: number;
  invalidCount: number;
  droppedCount: number;
  hasBlockingIssues: boolean;
  entries: RulePreservationLedgerEntry[];
}

export type SemanticGapCategory =
  | 'execution_critical'
  | 'contextual_observation'
  | 'optional_visual_preference'
  | 'user_configurable_parameter';

export type SemanticGapDomain =
  | 'entry_eligibility'
  | 'directional_bias_htf'
  | 'confirmation_sequence'
  | 'liquidity_sweep'
  | 'stop_loss_atr'
  | 'take_profit'
  | 'position_sizing'
  | 'trade_invalidation'
  | 'news_session_blackout'
  | 'visual_style'
  | 'workspace_config'
  | 'context_note';

export interface SemanticGapAssessment {
  id: string;
  sourceArray: 'missing_details' | 'unresolved_gaps' | 'operational_definitions' | 'unspecified_rules';
  text: string;
  category: SemanticGapCategory;
  blocksExecution: boolean;
  domain: SemanticGapDomain;
  justification: string;
  evidenceRef?: string;
}

export interface SemanticCompletenessReport {
  version: '1.0';
  totalGaps: number;
  executionCriticalCount: number;
  contextualCount: number;
  optionalVisualCount: number;
  userConfigurableCount: number;
  hasExecutionCriticalGaps: boolean;
  assessments: SemanticGapAssessment[];
}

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
  evidence_profile?: EvidenceCompletenessGate;
  parameter_origins?: StrategyParameterOrigins;
  rule_preservation_ledger?: RulePreservationLedger;
  semantic_completeness?: SemanticCompletenessReport;
}

export interface TraderGlossaryTerm {
  term: string;
  definition: string;
  sourceId: string;
  sourceCitation: string;
  status: 'DEFINED' | 'GAP_UNSPECIFIED';
}

export interface TraderMethodologyProfile {
  id: string;
  ownerId: string;
  displayName: string;
  slug: string;
  summary: string;
  terminologyGlossary: TraderGlossaryTerm[];
  sourceDocIds: string[];
  strategyIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type StrategyApprovalState =
  | 'DRAFT_PENDING_APPROVAL'
  | 'APPROVED'
  | 'REVISION_REQUESTED';

export type StrategyCorrectionCategory =
  | 'user_revision'
  | 'approval'
  | 'pine_update'
  | 'migration'
  | 'validation';

export interface StrategyVersionSnapshot {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  sourceId: string;
  version: number;
  approvalStatus: StrategyApprovalState;
  executionRestricted: boolean;
  name: string;
  methodology: string;
  timeframe: Timeframe;
  engineType: StrategyEngineType;
  params: StrategyParams;
  entryRules: string[];
  exitRules: string[];
  description: string;
  compilerSpec?: CompiledStrategySpec;
  visualSpec?: StrategyVisualSpec;
  pineScript?: string;
  validationSummary: string;
  changeNote: string;
  createdAt: string;
}

export interface StrategyCorrectionEntry {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  fromVersion: number;
  toVersion: number;
  note: string;
  category: StrategyCorrectionCategory;
  createdAt: string;
}

export interface StrategyValidationEntry {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  strategyVersion: number;
  overallStatus: 'VERIFIED' | 'NEEDS_REFINEMENT' | 'BLOCKED';
  evidenceAccessLevel: string;
  symbol: string;
  timeframe: string;
  signalsTriggered: number;
  report?: StrategyValidationReport;
  createdAt: string;
}

export interface TradingStrategy {
  id: string;
  ownerId?: string;
  docId: string;
  traderId?: string;
  traderName?: string;
  sourceId?: string;
  strategyVersion?: number;
  latestApprovedVersion?: number;
  approvalStatus?: StrategyApprovalState;
  executionRestricted?: boolean;
  schemaVersion?: number;
  correctionCount?: number;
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
  modelVariantId?: string;
  modelVariantName?: string;
  idempotencyKey?: string;
  compilerSpecArtifactId?: string;
  compilerSpecChunkCount?: number;
  storageState?: 'COMPLETE' | 'CHUNKED';
  validationHistory?: StrategyValidationEntry[];
  correctionHistory?: StrategyCorrectionEntry[];
  versionHistory?: StrategyVersionSnapshot[];
  auditHistory?: StrategyAuditEntry[];
  parityHistory?: StrategyParityEntry[];
  tvVerificationHistory?: ExternalTradingViewVerificationEntry[];
  createdAt: string;
  updatedAt: string;
}

// Phase 3A.2: Durable Persistence, Chunked Artifacts, Recovery & Legacy Classification Types
export type PersistenceStageName =
  | 'knowledgeDoc'
  | 'traderProfile'
  | 'strategy'
  | 'versionSnapshot'
  | 'correctionAudit'
  | 'artifactChunks';

export type LegacyOwnershipClassification =
  | 'OWNED'
  | 'QUARANTINED_UNOWNED'
  | 'FOREIGN_OWNER';

export interface PersistenceStageError {
  stage: PersistenceStageName;
  message: string;
  code?: string;
  retryable: boolean;
  occurredAt: string;
}

export interface PersistedKnowledgeArtifact {
  id: string;
  ownerId: string;
  parentType: 'knowledgeDoc' | 'strategy' | 'ingestionJob';
  parentId: string;
  artifactKind:
    | 'compiler_spec_chunk'
    | 'audiovisual_evidence'
    | 'rule_preservation_ledger'
    | 'semantic_completeness_report'
    | 'source_evidence_cache';
  chunkIndex: number;
  chunkCount: number;
  payloadHash: string;
  byteLength: number;
  payloadJson: string;
  createdAt: string;
}

export interface PersistedIngestionJobRecord {
  id: string;
  ownerId: string;
  idempotencyKey: string;
  normalizedSourceKey: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  title: string;
  status: IngestionJobStatus;
  progressPct: number;
  currentStep: string;
  error?: string;
  durationSeconds: number;
  plannedSegmentCount: number;
  completedSegmentIndices: number[];
  segmentCoveragePct: number;
  conflictCount: number;
  apiCalls: number;
  retries: number;
  cacheHits: number;
  totalTokens: number;
  videoTokens: number;
  artifactRefId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface PersistedEvidenceCacheEntry {
  cacheKey: string;
  ownerId: string;
  normalizedSourceKey: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
  sourceRef: string;
  payloadHash: string;
  artifactRefId: string;
  durationSeconds: number;
  segmentCount: number;
  expiresAtIso: string;
  createdAt: string;
  updatedAt: string;
}

export interface PendingExtractionPersistencePayload {
  ownerId?: string;
  idempotencyKey: string;
  docId: string;
  strategyId: string;
  traderId: string;
  inferredTraderName: string;
  docData: Omit<KnowledgeDocument, 'id' | 'ownerId' | 'createdAt'>;
  stratBase: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  lastError?: string;
  failedStage?: PersistenceStageName;
  attemptCount: number;
  savedAt: string;
}

export interface ExternalTradingViewVerificationEntry {
  id: string;
  ownerId: string;
  strategyId: string;
  traderId: string;
  strategyVersion: number;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  datasetHash: string;
  symbol: string;
  timeframe: string;
  status: 'VERIFIED' | 'FAILED' | 'BLOCKED' | 'INCOMPLETE';
  tradingViewVerified: boolean;
  verificationScope: 'EXTERNAL_TRADINGVIEW_CSV' | 'INTERNAL_ONLY_NO_CSV';
  csvRowsParsed: number;
  tvTradesPaired: number;
  canonicalTradeCount: number;
  matchedTrades: number;
  report?: ExternalTradingViewVerificationReport;
  createdAt: string;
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
  riskAmount?: number;
  plannedRr?: number;
  htfBiasAtEntry?: 'bullish' | 'bearish' | 'neutral';
  zoneId?: string;
  zoneLabel?: string;
  ltfConfirmation?: string;
  entrySequence?: string;
  sourceCitation?: string;
  isOpen?: boolean;
  explanation?: string;
}

export interface BacktestEquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
}

export interface BacktestDiagnosticsSummary {
  barsEvaluated: number;
  qualifiedZonesDetected: number;
  activeZonesCount: number;
  historicalZonesCount: number;
  externalEventsCount: number;
  internalEventsCount: number;
  htfChochCount: number;
  ltfChochCount: number;
  sweepsCount: number;
  potentialSetupsIdentified: number;
  htfAlignmentFailures: number;
  confirmationFailures: number;
  rejectedEntryConditions: string[];
  executionRestrictions: string[];
  isLegitimateZeroTrade: boolean;
  summary: string;
}

export type BacktestLifecycleState =
  | 'idle'
  | 'validating'
  | 'configuring'
  | 'loading_data'
  | 'running'
  | 'completed'
  | 'blocked'
  | 'cancelled'
  | 'failed';

export type BacktestFailureCategory =
  | 'NONE'
  | 'BLOCKED_STRATEGY'
  | 'INSUFFICIENT_DATA'
  | 'HTF_UNAVAILABLE'
  | 'EXECUTION_ERROR'
  | 'ZERO_TRADES_VALID'
  | 'MISSING_INFO';

export interface BacktestConfigSnapshot {
  initialCapital: number;
  riskPerTradePct: number;
  positionSizingMode: 'fixed_risk_pct' | 'percent_of_equity';
  commissionPct: number;
  slippageBps: number;
  fillMode: ExecutionFillMode;
  intrabarAmbiguity: IntrabarAmbiguityPolicy;
  maxLeverage: number;
  pointValue: number;
  qtyStep: number;
  minQty: number;
  enforceSessionSchedule: boolean;
  timezone: string;
  activeSessions: TradingSessionId[];
  maxTradesPerDay: number;
  startDate?: string;
  endDate?: string;
  sourceOfTruth:
    | 'user_profile'
    | 'strategy_override'
    | 'manual_override'
    | 'chat_override'
    | 'default';
}

export interface HtfDataStatus {
  requestedTimeframe?: Timeframe;
  mode:
    | 'single_tf'
    | 'external_live_htf'
    | 'external_model_htf'
    | 'resampled_causal_fallback'
    | 'unavailable';
  barsCount: number;
  externalFetchError?: string;
  detail: string;
}

export interface BacktestResult {
  id: string;
  strategyId: string;
  strategyName: string;
  strategyVersion?: number;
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
  datasetHash?: string;
  executionFingerprint?: string;
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTrade[];
  createdAt: string;
  status?: 'COMPLETED' | 'BLOCKED' | 'FAILED' | 'INSUFFICIENT_DATA';
  failureCategory?: BacktestFailureCategory;
  blockedReasons?: string[];
  irVersion?: string;
  specFingerprint?: string;
  codeFingerprint?: string;
  assumptions?: ExecutionAssumptions;
  configUsed?: BacktestConfigSnapshot;
  htfDataStatus?: HtfDataStatus;
  requestedWindow?: {
    startDate?: string;
    endDate?: string;
    fullCoverage: boolean;
    coverageNote?: string;
  };
  aiAnalysisSummary?: string;
  totalCommission?: number;
  profitFactorNote?: string;
  timeframeHierarchy?: {
    biasTimeframe: Timeframe;
    setupTimeframe: Timeframe;
    executionTimeframe: Timeframe;
    sourceOrigin: 'trader_spec' | 'strategy_default' | 'single_tf';
    summary: string;
  };
  diagnostics?: BacktestDiagnosticsSummary;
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
  | 'performance_coach'
  | 'master_orchestrator'
  | 'source_intelligence'
  | 'methodology_reconstruction'
  | 'rules_validator'
  | 'pine_engineer'
  | 'code_auditor'
  | 'backtest_parity'
  | 'performance_risk_analyst';

export type WorkflowIntentTier =
  | 'SIMPLE_CONVERSATIONAL'
  | 'TRADER_METHODOLOGY_QA'
  | 'TARGETED_REVISION'
  | 'FULL_STRATEGY_PIPELINE';

export type SpecialistAgentId =
  | 'master_orchestrator'
  | 'source_intelligence'
  | 'methodology_reconstruction'
  | 'strategy_architect'
  | 'rules_validator'
  | 'pine_engineer'
  | 'code_auditor'
  | 'backtest_parity'
  | 'performance_risk_analyst';

export type AgentStageNumber =
  | '00'
  | '01'
  | '02'
  | '03'
  | '04'
  | '05'
  | '06'
  | '07'
  | '08';

export type AgentInvocationStatus =
  | 'completed'
  | 'blocked'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export type WorkflowStatus =
  | 'RUNNING'
  | 'COMPLETED'
  | 'BLOCKED'
  | 'FAILED'
  | 'CANCELLED';

export interface AgentTokenUsage {
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  estimated: boolean;
}

export interface SourceIntelligenceOutput {
  sourceLabel: string;
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes' | 'strategy_context' | 'chat';
  accessLevel: EvidenceAccessLevel;
  evidenceComplete: boolean;
  verbatimRules: Array<{
    text: string;
    citation: string;
  }>;
  extractedTerms: string[];
  limitations: string[];
  goldenExamplesCount: number;
}

export interface MethodologyReconstructionOutput {
  traderId: string;
  traderName: string;
  isolatedScopeVerified: boolean;
  definedTerms: Array<{
    term: string;
    definition: string;
    citation: string;
    status: 'DEFINED' | 'GAP_UNSPECIFIED';
  }>;
  unresolvedTerms: string[];
  methodologySummary: string;
}

export interface StrategyArchitectOutput {
  strategyName: string;
  timeframe: Timeframe;
  executionMode: 'all_conditions' | 'ordered_sequence';
  entrySequence: string[];
  confirmationRules: string[];
  invalidationRules: string[];
  stopLossSummary: string;
  takeProfitSummary: string;
  avoidConditions: string[];
  preEntryChecklist: string[];
  missingDetails: string[];
}

export interface RulesValidatorOutput {
  approved: boolean;
  status: 'PASSED' | 'BLOCKED';
  irBlocked: boolean;
  evidenceComplete: boolean;
  contradictions: string[];
  missingRequirements: string[];
  citationCoveragePct: number;
  aiReviewNotes: string[];
  decisionReason: string;
}

export interface PineEngineerOutput {
  compiled: boolean;
  irVersion: string;
  specFingerprint: string;
  codeFingerprint: string;
  pineCode: string;
  indicatorsUsed: string[];
  blockedReasons: string[];
}

export interface CodeAuditorOutput {
  passed: boolean;
  status: 'PASSED' | 'FAILED' | 'BLOCKED';
  specFingerprint: string;
  codeFingerprint: string;
  criticalCount: number;
  highCount: number;
  findings: AuditFinding[];
  causalityPassed: boolean;
  causalityDetail: string;
  aiScrutinyNotes: string[];
}

export interface BacktestParityOutput {
  executed: boolean;
  parityStatus: 'PASSED' | 'FAILED' | 'BLOCKED';
  parityPassed: boolean;
  tradingViewVerified: false;
  datasetHash: string;
  specFingerprint: string;
  codeFingerprint: string;
  discrepancyCount: number;
  totalTrades: number;
  winRate: number;
  totalReturnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  verdict: BacktestResult['verdict'];
  summary: string;
}

export interface PerformanceRiskAnalysisOutput {
  riskPosture: 'FAVORABLE' | 'MODERATE' | 'ELEVATED_RISK' | 'INSUFFICIENT_DATA';
  drawdownAssessment: string;
  robustnessAssessment: string;
  traderProfileAlignment: string;
  recommendations: string[];
  mutatedStrategyRules: false;
}

export interface AgentInvocationRecord {
  invocationId: string;
  interactionId?: string;
  agentId: SpecialistAgentId;
  stage: AgentStageNumber;
  agentLabel: string;
  sequenceIndex: number;
  attempt: number;
  status: AgentInvocationStatus;
  model: string;
  deterministicOnly: boolean;
  deterministicVerified: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  tokenUsage: AgentTokenUsage;
  inputSummary: string;
  outputArtifactHash: string;
  sourceCitations: string[];
  decisionReason: string;
  failureReason?: string;
  outputSummary: string;
  output?: Record<string, unknown>;
}

export interface WorkflowArtifactFingerprints {
  sourceHash?: string;
  specFingerprint?: string;
  codeFingerprint?: string;
  datasetHash?: string;
}

export interface WorkflowRun {
  id: string;
  ownerId: string;
  idempotencyKey: string;
  intentTier: WorkflowIntentTier;
  intentReason: string;
  status: WorkflowStatus;
  currentStage: AgentStageNumber;
  targetStartStage: AgentStageNumber;
  completedStages: AgentStageNumber[];
  resumedFromRunId?: string;
  revisionFromStage?: AgentStageNumber;
  strategyId?: string;
  strategyVersion?: number;
  traderId?: string;
  sourceId?: string;
  symbol: string;
  timeframe: Timeframe;
  cancelRequested: boolean;
  artifactFingerprints: WorkflowArtifactFingerprints;
  totalDurationMs: number;
  totalTokens: AgentTokenUsage;
  agentInvocations: AgentInvocationRecord[];
  finalReply: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTraceStep {
  agent: AgentRoleId;
  agentLabel: string;
  status: 'completed' | 'blocked' | 'advisory';
  finding: string;
  confidence: 'high' | 'medium' | 'low';
  stage?: AgentStageNumber;
  invocationId?: string;
  durationMs?: number;
  model?: string;
  totalTokens?: number;
  deterministicVerified?: boolean;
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
  intentTier?: WorkflowIntentTier;
  workflowRun?: WorkflowRun;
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
    strategyId?: string;
    strategyName: string;
    strategyVersion?: number;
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
    status?: BacktestResult['status'];
    failureCategory?: BacktestFailureCategory;
    initialCapital?: number;
    riskPerTradePct?: number;
    enforceSessionSchedule?: boolean;
    executionFingerprint?: string;
    htfDataStatus?: HtfDataStatus;
  };
}

export interface IndicatorOverlayData {
  fastEma: Array<{ time: number; value: number }>;
  slowEma: Array<{ time: number; value: number }>;
  bbUpper?: Array<{ time: number; value: number }>;
  bbLower?: Array<{ time: number; value: number }>;
  rsi: Array<{ time: number; value: number }>;
}
