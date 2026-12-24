import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  TickMarkType,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Logical,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  Settings,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  MARKET_SESSION_RULES,
  getPrimarySessionAtTime,
  getSessionLocalWindowLabel,
  getShortTimezoneLabel,
  getZonedClockParts,
  isTimestampInSession,
} from '../lib/sessionsShared';
import {
  analyzeHierarchicalMarketStructure,
  formatTimeframeBadge,
  type HierarchicalStructureEvent,
  type QualifiedZone,
} from '../lib/marketStructureEngine';
import {
  TIMEFRAME_SHORT_LABELS,
  TIMEFRAME_TO_UDF_RESOLUTION,
  type BacktestLifecycleState,
  type BacktestResult,
  type BacktestTrade,
  type ChartAppearanceConfig,
  type ChartDrawing,
  type ChartStyle,
  type DrawingToolType,
  type IndicatorOverlayData,
  type MarketHourStatus,
  type OHLCVBar,
  type ReplayTrade,
  type Timeframe,
  type TradeRecord,
  type TradingSessionId,
  type ExtractedVisualStyle,
  type TradingStrategy,
} from '../types/trading';

function getVisualStyleOverride(
  visualStyle: ExtractedVisualStyle[] | undefined,
  keywords: string[],
  defaultColor: string,
  defaultLabel: string,
): { color: string; label: string } {
  if (!visualStyle || visualStyle.length === 0) {
    return { color: defaultColor, label: defaultLabel };
  }
  const match = visualStyle.find((vs) => {
    const haystack = `${vs.element} ${vs.label}`.toLowerCase();
    return keywords.some((kw) => haystack.includes(kw));
  });
  if (!match) return { color: defaultColor, label: defaultLabel };
  const validHex =
    match.color_hex && /^#[0-9a-f]{3,8}$/i.test(match.color_hex.trim())
      ? match.color_hex.trim()
      : defaultColor;
  const label = match.label?.trim() ? match.label.trim().slice(0, 20) : defaultLabel;
  return { color: validHex, label };
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return `rgba(41, 98, 255, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function calcClientEma(bars: OHLCVBar[], period: number): Array<{ time: number; value: number }> {
  if (bars.length < period || period < 2) return [];
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) ema += bars[i].close;
  ema /= period;
  const out: Array<{ time: number; value: number }> = [{ time: bars[period - 1].time, value: ema }];
  for (let i = period; i < bars.length; i++) {
    ema = bars[i].close * k + ema * (1 - k);
    out.push({ time: bars[i].time, value: ema });
  }
  return out;
}

function calcClientSma(bars: OHLCVBar[], period: number): Array<{ time: number; value: number }> {
  if (bars.length < period || period < 2) return [];
  const out: Array<{ time: number; value: number }> = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
  }
  return out;
}

function calcClientVwap(bars: OHLCVBar[]): Array<{ time: number; value: number }> {
  const out: Array<{ time: number; value: number }> = [];
  let cumPv = 0;
  let cumVol = 0;
  let lastDay = -1;
  for (const b of bars) {
    const day = Math.floor(b.time / 86400);
    if (day !== lastDay) {
      cumPv = 0;
      cumVol = 0;
      lastDay = day;
    }
    const typ = (b.high + b.low + b.close) / 3;
    const vol = Math.max(1, b.volume || 1);
    cumPv += typ * vol;
    cumVol += vol;
    out.push({ time: b.time, value: cumPv / cumVol });
  }
  return out;
}

function calcClientBb(
  bars: OHLCVBar[],
  period: number,
  stdMult = 2,
): {
  mid: Array<{ time: number; value: number }>;
  upper: Array<{ time: number; value: number }>;
  lower: Array<{ time: number; value: number }>;
} {
  const mid: Array<{ time: number; value: number }> = [];
  const upper: Array<{ time: number; value: number }> = [];
  const lower: Array<{ time: number; value: number }> = [];
  if (bars.length < period || period < 2) return { mid, upper, lower };
  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = bars[j].close - mean;
      sq += diff * diff;
    }
    const sd = Math.sqrt(sq / period);
    const t = bars[i].time;
    mid.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + stdMult * sd });
    lower.push({ time: t, value: mean - stdMult * sd });
  }
  return { mid, upper, lower };
}

function calcClientRsi(bars: OHLCVBar[], period = 14): number | null {
  const p = Math.max(2, Math.round(period));
  if (bars.length < p + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = bars.length - p; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function calcClientMacdValues(
  bars: OHLCVBar[],
  fast = 12,
  slow = 26,
  signal = 9,
): { macd: number; signal: number; hist: number } | null {
  if (bars.length < Math.max(slow, 12) + signal) return null;
  const emaFast = calcClientEma(bars, fast);
  const emaSlow = calcClientEma(bars, slow);
  const slowMap = new Map(emaSlow.map((p) => [p.time, p.value]));
  const macdBars: OHLCVBar[] = [];
  for (const f of emaFast) {
    const sv = slowMap.get(f.time);
    if (sv === undefined) continue;
    macdBars.push({ time: f.time, open: 0, high: 0, low: 0, close: f.value - sv, volume: 0 });
  }
  if (macdBars.length < signal) return null;
  const sigSeries = calcClientEma(macdBars, signal);
  const m = macdBars[macdBars.length - 1].close;
  const s = sigSeries[sigSeries.length - 1]?.value ?? 0;
  return { macd: m, signal: s, hist: m - s };
}

function calcClientStoch(
  bars: OHLCVBar[],
  kPeriod = 14,
  dPeriod = 3,
): { k: number; d: number } | null {
  const p = Math.max(2, Math.round(kPeriod));
  if (bars.length < p + dPeriod) return null;
  const kVals: number[] = [];
  for (let i = bars.length - dPeriod; i < bars.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    const span = hi - lo;
    kVals.push(span > 0 ? ((bars[i].close - lo) / span) * 100 : 50);
  }
  const k = kVals[kVals.length - 1];
  const d = kVals.reduce((s, v) => s + v, 0) / kVals.length;
  return { k, d };
}

function calcClientSupertrend(
  bars: OHLCVBar[],
  period = 10,
  mult = 3,
): {
  bull: Array<{ time: number; value: number }>;
  bear: Array<{ time: number; value: number }>;
  latestDir: 'bull' | 'bear' | null;
  latestVal: number | null;
} {
  const p = Math.max(2, Math.round(period));
  if (bars.length < p + 2) return { bull: [], bear: [], latestDir: null, latestVal: null };
  const atr: number[] = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close),
    );
    if (i < p) {
      atr[i] = tr;
    } else if (i === p) {
      let sum = tr;
      for (let j = 1; j < p; j++) sum += atr[j];
      atr[i] = sum / p;
    } else {
      atr[i] = (atr[i - 1] * (p - 1) + tr) / p;
    }
  }
  const bull: Array<{ time: number; value: number }> = [];
  const bear: Array<{ time: number; value: number }> = [];
  let upperBand = 0;
  let lowerBand = 0;
  let dir: 'bull' | 'bear' = 'bull';
  let latestVal: number | null = null;

  for (let i = p; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    const hl2 = (b.high + b.low) / 2;
    const rawUpper = hl2 + mult * atr[i];
    const rawLower = hl2 - mult * atr[i];
    if (i === p) {
      upperBand = rawUpper;
      lowerBand = rawLower;
      dir = b.close >= hl2 ? 'bull' : 'bear';
    } else {
      upperBand = rawUpper < upperBand || prev.close > upperBand ? rawUpper : upperBand;
      lowerBand = rawLower > lowerBand || prev.close < lowerBand ? rawLower : lowerBand;
      if (dir === 'bull' && b.close < lowerBand) dir = 'bear';
      else if (dir === 'bear' && b.close > upperBand) dir = 'bull';
    }
    const val = dir === 'bull' ? lowerBand : upperBand;
    latestVal = val;
    if (dir === 'bull') bull.push({ time: b.time, value: val });
    else bear.push({ time: b.time, value: val });
  }
  return { bull, bear, latestDir: dir, latestVal };
}

export interface ComputedCustomStudyClient {
  id: string;
  type: 'ema' | 'sma' | 'bb' | 'rsi' | 'macd' | 'stoch' | 'supertrend' | 'vwap';
  label: string;
  color: string;
  series: Array<{ time: number; value: number }>;
  upperSeries?: Array<{ time: number; value: number }>;
  lowerSeries?: Array<{ time: number; value: number }>;
}

interface TradingViewChartProps {
  symbol: string;
  symbolDescription?: string;
  exchange?: string;
  pricescale?: number;
  timeframe: Timeframe;
  bars: OHLCVBar[];
  htfBars?: OHLCVBar[];
  marketStatus?: MarketHourStatus;
  overlays: IndicatorOverlayData | null;
  customStudies?: ComputedCustomStudyClient[];
  activeStrategy: TradingStrategy | null;
  trades: TradeRecord[];
  backtestTrades?: BacktestTrade[];
  backtestResult?: BacktestResult | null;
  backtestLifecycle?: BacktestLifecycleState;
  backtestStatusMessage?: string | null;
  backtestError?: string | null;
  onRetryBacktest?: () => void;
  onDismissBacktestOverlay?: () => void;
  replayTrades?: ReplayTrade[];
  replaySelecting?: boolean;
  replayActive?: boolean;
  onSelectReplayStartTime?: (barTime: number) => void;
  timezone: string;
  activeSessions: TradingSessionId[];
  appearance: ChartAppearanceConfig;
  chartStyle: ChartStyle;
  darkMode: boolean;
  chartMode: 'strategy' | 'tradingview_widget';
  focusTimestamp?: number | null;
  onClearFocusTimestamp?: () => void;
  activeTool?: DrawingToolType;
  onSelectTool?: (tool: DrawingToolType) => void;
  drawings?: ChartDrawing[];
  onAddDrawing?: (drawing: ChartDrawing) => void;
  onUpdateDrawing?: (drawing: ChartDrawing) => void;
  onDeleteDrawing?: (id: string) => void;
  onClearDrawings?: () => void;
  onOpenSettingsModal?: () => void;
  magnetEnabled?: boolean;
  stayInDrawingMode?: boolean;
  drawingsLocked?: boolean;
  onToggleLockDrawings?: () => void;
  drawingsHidden?: boolean;
  compact?: boolean;
}

interface PriceActionZone {
  id: string;
  kind: 'supply' | 'demand' | 'fvg_bull' | 'fvg_bear';
  startTime: number;
  endTime?: number;
  topPrice: number;
  bottomPrice: number;
  label: string;
  isHtf?: boolean;
  isActive: boolean;
  isHistorical: boolean;
  state: QualifiedZone['state'];
  timeframe: Timeframe;
  tier: QualifiedZone['tier'];
  originRule: string;
  sourceCitation: string;
  mitigationPct: number;
  invalidationReason?: string;
}

interface LiquidityPoolLine {
  id: string;
  kind: 'eqh' | 'eql';
  startTime: number;
  endTime?: number;
  swept: boolean;
  price: number;
  label: string;
  timeframe: Timeframe;
}

interface StructureEvent {
  time: number;
  side: 'bull' | 'bear';
  label: 'BOS' | 'CHOCH' | 'MSS' | 'SWEEP' | 'SETUP L' | 'SETUP S' | 'INT';
  event?: HierarchicalStructureEvent;
}

interface AnchorPoint {
  time: number;
  price: number;
}

function detectSessionAtTime(unixSec: number, allowWeekend = false): TradingSessionId | 'off_hours' {
  const s = getPrimarySessionAtTime(unixSec, 'institutional', allowWeekend);
  return s === 'off' ? 'off_hours' : s;
}

function formatBarTime(unixSec: number, timezone: string, tf?: Timeframe): string {
  const isDailyOrHigher = tf ? ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf) : false;
  const isMonthlyOrHigher = tf ? ['1M', '3M', '6M', '12M'].includes(tf) : false;
  try {
    if (isMonthlyOrHigher) {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        month: 'short',
        year: 'numeric',
      }).format(new Date(unixSec * 1000));
    }
    if (isDailyOrHigher) {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(new Date(unixSec * 1000));
    }
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(unixSec * 1000));
  } catch {
    return new Date(unixSec * 1000).toISOString().slice(0, isDailyOrHigher ? 10 : 16).replace('T', ' ');
  }
}

function formatAxisTick(
  unixSec: number,
  tickMarkType: TickMarkType,
  timezone: string,
  tf: Timeframe,
): string {
  const isDailyOrHigher = ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf);
  const date = new Date(unixSec * 1000);
  try {
    if (tickMarkType === TickMarkType.Year) {
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric' }).format(date);
    }
    if (tickMarkType === TickMarkType.Month) {
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, month: 'short' }).format(date);
    }
    if (tickMarkType === TickMarkType.DayOfMonth) {
      if (isDailyOrHigher) {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: timezone,
          month: 'short',
          day: 'numeric',
        }).format(date);
      }
      return new Intl.DateTimeFormat('en-US', { timeZone: timezone, day: 'numeric' }).format(date);
    }
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

function getPricePrecision(pricescale: number): number {
  if (!pricescale || pricescale <= 1) return 2;
  return Math.max(0, Math.min(6, Math.round(Math.log10(pricescale))));
}

function fmtPrice(value: number, precision: number): string {
  if (!Number.isFinite(value)) return '—';
  return value.toFixed(precision);
}

const SINGLE_CLICK_TOOLS: ReadonlySet<DrawingToolType> = new Set([
  'horizontal',
  'horizontal_ray',
  'vertical',
  'text',
  'marker',
]);

function getToolColor(tool: Exclude<DrawingToolType, 'cursor' | 'zoom'>, darkMode: boolean): string {
  if (tool === 'long_pos') return '#089981';
  if (tool === 'short_pos') return '#F23645';
  if (tool === 'marker' || tool === 'fib' || tool === 'fib_ext') return '#F59E0B';
  if (tool === 'pattern') return '#7E57C2';
  if (tool === 'text') return darkMode ? '#D1D4DC' : '#131722';
  return '#2962FF';
}

export function TradingViewChart({
  symbol,
  symbolDescription,
  exchange,
  pricescale = 100,
  timeframe,
  bars,
  htfBars = [],
  marketStatus,
  overlays,
  customStudies = [],
  activeStrategy,
  trades,
  backtestTrades = [],
  backtestResult = null,
  backtestLifecycle = 'idle',
  backtestStatusMessage = null,
  backtestError = null,
  onRetryBacktest,
  onDismissBacktestOverlay,
  replayTrades = [],
  replaySelecting = false,
  replayActive = false,
  onSelectReplayStartTime,
  timezone,
  activeSessions,
  appearance,
  chartStyle,
  darkMode,
  chartMode,
  focusTimestamp,
  onClearFocusTimestamp,
  activeTool = 'cursor',
  onSelectTool,
  drawings = [],
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onClearDrawings,
  onOpenSettingsModal,
  magnetEnabled = false,
  stayInDrawingMode = false,
  drawingsLocked: lockedProp,
  onToggleLockDrawings,
  drawingsHidden = false,
  compact = false,
}: TradingViewChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const overlaySeriesRef = useRef<Array<ISeriesApi<SeriesType>>>([]);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const barsRef = useRef<OHLCVBar[]>(bars);
  const replaySelectingRef = useRef<boolean>(replaySelecting);
  replaySelectingRef.current = replaySelecting;
  const lastHoveredBarTimeRef = useRef<number | null>(null);
  const prevBarCountRef = useRef<number>(0);
  const prevLastTimeRef = useRef<number>(0);
  const prevBarsRef = useRef<OHLCVBar[]>([]);
  const hasInitialFitRef = useRef<boolean>(false);
  const wasReplayActiveRef = useRef<boolean>(false);
  const pinnedToLiveRef = useRef<boolean>(true);
  const programmaticRangeRef = useRef<boolean>(false);
  const userFocusedTimestampRef = useRef<number | null>(null);
  const widgetRef = useRef<HTMLDivElement | null>(null);

  const dragSessionRef = useRef<{
    startClientX: number;
    startClientY: number;
    startAnchor: AnchorPoint;
    isDragging: boolean;
    lastScreenX: number;
    lastScreenY: number;
  } | null>(null);

  const editDragRef = useRef<{
    drawing: ChartDrawing;
    mode: 'p1' | 'p2' | 'move';
    grabAnchor: AnchorPoint;
    moved: boolean;
  } | null>(null);

  const [hoveredBar, setHoveredBar] = useState<OHLCVBar | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const [cursorAnchor, setCursorAnchor] = useState<AnchorPoint | null>(null);
  const [pendingPoint, setPendingPoint] = useState<AnchorPoint | null>(null);
  const [dragPreview, setDragPreview] = useState<{ p1: AnchorPoint; p2: AnchorPoint } | null>(null);
  const [editPreview, setEditPreview] = useState<{
    id: string;
    p1: AnchorPoint;
    p2?: AnchorPoint;
    points?: AnchorPoint[];
  } | null>(null);
  const [brushDraftPoints, setBrushDraftPoints] = useState<AnchorPoint[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [selectedBacktestTradeId, setSelectedBacktestTradeId] = useState<string | null>(null);
  const [mtfLayers, setMtfLayers] = useState({
    activeZones: true,
    historicalZones: true,
    externalStructure: true,
    internalStructure: false,
    liquidityEvents: true,
    executedTrades: true,
  });
  const [localLocked, setLocalLocked] = useState(false);
  const [strokeWidth, setStrokeWidth] = useState<1 | 2>(2);
  const [renderTick, setRenderTick] = useState(0);
  const bumpRafRef = useRef<number | null>(null);
  const timezoneRef = useRef(timezone);
  timezoneRef.current = timezone;
  const plotClipId = useId().replace(/:/g, '');
  const scheduleOverlaySync = useCallback(() => {
    if (bumpRafRef.current !== null) return;
    bumpRafRef.current = window.requestAnimationFrame(() => {
      bumpRafRef.current = null;
      setRenderTick((t) => t + 1);
    });
  }, []);
  const [liveClock, setLiveClock] = useState('');
  const [jumpDateOpen, setJumpDateOpen] = useState(false);
  const [jumpDateValue, setJumpDateValue] = useState('');
  const [textDraft, setTextDraft] = useState<{ time: number; price: number; x: number; y: number; value: string } | null>(null);

  const drawingsLocked = lockedProp ?? localLocked;
  const toggleLocked = onToggleLockDrawings ?? (() => setLocalLocked((v) => !v));

  const precision = useMemo(() => getPricePrecision(pricescale), [pricescale]);
  const minMove = useMemo(() => Math.pow(10, -precision), [precision]);

  const latestBar = bars[bars.length - 1] ?? null;
  const displayBar = hoveredBar ?? latestBar;
  const symbolDrawings = useMemo(
    () => (drawingsHidden ? [] : drawings.filter((d) => d.symbol === symbol && !d.hidden)),
    [drawings, symbol, drawingsHidden],
  );

  // Median bar duration in seconds for accurate whitespace / cross-timeframe projection
  const barStepSec = useMemo(() => {
    if (bars.length >= 2) {
      const diffs: number[] = [];
      for (let i = Math.max(1, bars.length - 20); i < bars.length; i++) {
        const d = bars[i].time - bars[i - 1].time;
        if (d > 0) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        return diffs[Math.floor(diffs.length / 2)];
      }
    }
    const fallbackByTf: Record<Timeframe, number> = {
      '1m': 60,
      '2m': 120,
      '3m': 180,
      '5m': 300,
      '15m': 900,
      '30m': 1800,
      '45m': 2700,
      '1h': 3600,
      '2h': 7200,
      '3h': 10800,
      '4h': 14400,
      '1d': 86400,
      '1w': 604800,
      '1M': 2592000,
      '3M': 7776000,
      '6M': 15552000,
      '12M': 31536000,
    };
    return fallbackByTf[timeframe] ?? 3600;
  }, [bars, timeframe]);

  useEffect(() => {
    barsRef.current = bars;
  }, [bars]);

  useEffect(() => {
    const updateClock = () => {
      try {
        const now = new Date();
        const dateStr = new Intl.DateTimeFormat('en-US', {
          timeZone: timezone,
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        }).format(now);
        const timeStr = new Intl.DateTimeFormat('en-GB', {
          timeZone: timezone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }).format(now);
        const shortTz = timezone.split('/')[1]?.replace('_', ' ') || timezone;
        setLiveClock(`${dateStr} · ${timeStr} (${shortTz})`);
      } catch {
        setLiveClock(new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC');
      }
    };
    updateClock();
    const id = setInterval(updateClock, 1000);
    return () => clearInterval(id);
  }, [timezone]);

  const studyReadouts = useMemo(() => {
    const out: Array<{ label: string; color: string; value: string }> = [];
    const execInds = activeStrategy?.compilerSpec?.executable_logic?.indicators ?? [];
    for (const ind of execInds) {
      if (ind.type === 'rsi') {
        const val = calcClientRsi(bars, ind.period || 14);
        if (val !== null) {
          out.push({
            label: `RSI(${ind.period || 14})`,
            color: ind.color_hex || '#8B5CF6',
            value: val.toFixed(1),
          });
        }
      } else if (ind.type === 'macd') {
        const mv = calcClientMacdValues(bars, ind.period || 12, 26, 9);
        if (mv !== null) {
          out.push({
            label: 'MACD',
            color: ind.color_hex || '#2962FF',
            value: mv.hist >= 0 ? `+${mv.hist.toFixed(4)}` : mv.hist.toFixed(4),
          });
        }
      } else if (ind.type === 'stoch') {
        const sv = calcClientStoch(bars, ind.period || 14, 3);
        if (sv !== null) {
          out.push({
            label: `STOCH(${ind.period || 14})`,
            color: ind.color_hex || '#F97316',
            value: `${sv.k.toFixed(1)}/${sv.d.toFixed(1)}`,
          });
        }
      } else if (ind.type === 'supertrend') {
        const st = calcClientSupertrend(bars, ind.period || 10, 3);
        if (st.latestDir && st.latestVal !== null) {
          out.push({
            label: `ST(${ind.period || 10})`,
            color: st.latestDir === 'bull' ? '#089981' : '#F23645',
            value: `${st.latestDir === 'bull' ? 'BULL' : 'BEAR'} ${st.latestVal.toFixed(precision)}`,
          });
        }
      }
    }
    if (execInds.length === 0 && activeStrategy?.engineType === 'rsi_reversion') {
      const val = calcClientRsi(bars, activeStrategy.params.rsiPeriod || 14);
      if (val !== null) {
        out.push({ label: `RSI(${activeStrategy.params.rsiPeriod || 14})`, color: '#8B5CF6', value: val.toFixed(1) });
      }
    } else if (execInds.length === 0 && activeStrategy?.engineType === 'macd_trend') {
      const mv = calcClientMacdValues(bars, 12, 26, 9);
      if (mv !== null) {
        out.push({ label: 'MACD', color: '#2962FF', value: mv.hist >= 0 ? `+${mv.hist.toFixed(4)}` : mv.hist.toFixed(4) });
      }
    }
    for (const s of customStudies) {
      if (s.type === 'rsi' || s.type === 'macd') {
        const last = s.series[s.series.length - 1];
        if (last) out.push({ label: s.label, color: s.color, value: last.value.toFixed(2) });
      } else if (s.type === 'stoch') {
        const sv = calcClientStoch(bars, 14, 3);
        if (sv) out.push({ label: s.label, color: s.color, value: `${sv.k.toFixed(1)}/${sv.d.toFixed(1)}` });
      }
    }
    return out;
  }, [customStudies, activeStrategy, bars, precision]);

  const strategyUsesEma = useMemo(() => {
    if (!activeStrategy) return false;
    const execInds = activeStrategy.compilerSpec?.executable_logic?.indicators;
    if (activeStrategy.compilerSpec?.executable_logic) {
      return Boolean(execInds && execInds.some((ind) => ind.type === 'ema' || ind.type === 'sma'));
    }
    if (activeStrategy.visualSpec) {
      return activeStrategy.visualSpec.showEmaLines;
    }
    if (activeStrategy.engineType === 'price_action' || activeStrategy.engineType === 'session_breakout') {
      return false;
    }
    if (
      activeStrategy.engineType === 'macd_trend' ||
      activeStrategy.engineType === 'vwap_pullback'
    ) {
      return true;
    }
    if (activeStrategy.engineType !== 'ema_crossover') return false;
    const text = [
      activeStrategy.name,
      activeStrategy.methodology,
      activeStrategy.description,
      ...activeStrategy.entryRules,
    ]
      .join(' ')
      .toLowerCase();

    const explicitlyForbidsMa =
      /\b(no|without|avoid|zero|pure|naked)\s+(?:\w+\s+){0,2}(ema|sma|moving average|ma|indicator)/i.test(
        text,
      ) || /\bpure price action\b|\bnaked chart\b/.test(text);
    if (explicitlyForbidsMa) return false;

    const isPriceActionStrategy =
      /\b(price action|top[- ]?down|htf|ltf|smc|smart money|ict|order block|fair value gap|fvg|break of structure|bos|choch|change of character|liquidity sweep|supply and demand|support and resistance|support\/resistance|key level|key zone|breaker|candlestick|pin bar|engulfing|market structure)\b/i.test(
        text,
      );
    const hasExplicitMaRule = /\b(\d+\s*[- ]?(?:ema|sma|wma)|ema\s*\(\d+\)|sma\s*\(\d+\)|ema crossover|moving average crossover)\b/i.test(
      text,
    );

    if (isPriceActionStrategy && !hasExplicitMaRule) return false;
    return hasExplicitMaRule;
  }, [activeStrategy]);

  const isPriceActionMode = useMemo(() => {
    if (!activeStrategy) return false;
    const execLogic = activeStrategy.compilerSpec?.executable_logic;
    if (execLogic) {
      const conds = [...(execLogic.long_conditions ?? []), ...(execLogic.short_conditions ?? [])];
      const hasPaCond = conds.some((c) =>
        /^(liquidity_sweep_|bos_|choch_|fvg_|order_block_|supply_|demand_|sr_level_|trend_structure_)/.test(
          c.type,
        ),
      );
      if (hasPaCond) return true;
    }
    if (activeStrategy.visualSpec) {
      return (
        activeStrategy.visualSpec.style === 'clean_price_action' ||
        activeStrategy.visualSpec.style === 'session_box' ||
        activeStrategy.visualSpec.showZones ||
        activeStrategy.visualSpec.showBosMarkers ||
        activeStrategy.visualSpec.showLiquiditySweeps
      );
    }
    if (activeStrategy.engineType === 'price_action' || activeStrategy.engineType === 'session_breakout') {
      return true;
    }
    const text = [
      activeStrategy.name,
      activeStrategy.methodology,
      activeStrategy.description,
      ...activeStrategy.entryRules,
    ]
      .join(' ')
      .toLowerCase();
    return /\b(price action|top[- ]?down|htf|ltf|smc|smart money|ict|order block|fair value gap|fvg|break of structure|bos|choch|change of character|liquidity sweep|supply and demand|support and resistance|support\/resistance|key level|key zone|breaker|market structure)\b/i.test(
      text,
    );
  }, [activeStrategy]);

  // Unified Hierarchical Multi-Timeframe Market Structure & Zone Lifecycle Engine (single source of truth)
  const hierarchicalAnalysis = useMemo(() => {
    if (!isPriceActionMode || bars.length < 24) return null;
    return analyzeHierarchicalMarketStructure(bars, {
      executionTimeframe: timeframe,
      htfBars,
      strategy: activeStrategy,
    });
  }, [isPriceActionMode, bars, htfBars, timeframe, activeStrategy]);

  const priceActionAnalysis = useMemo(() => {
    if (!hierarchicalAnalysis) {
      return {
        zones: [] as PriceActionZone[],
        liquidityLines: [] as LiquidityPoolLine[],
        keyHigh: null as number | null,
        keyLow: null as number | null,
        events: [] as StructureEvent[],
        structureLines: [] as HierarchicalStructureEvent[],
      };
    }

    const showZones = activeStrategy?.visualSpec?.showZones ?? true;
    const zones: PriceActionZone[] = [];
    if (showZones) {
      for (const z of hierarchicalAnalysis.zones) {
        if (z.isActive && !mtfLayers.activeZones) continue;
        if (z.isHistorical && !mtfLayers.historicalZones) continue;
        const mappedKind: PriceActionZone['kind'] =
          z.kind === 'fvg_bull'
            ? 'fvg_bull'
            : z.kind === 'fvg_bear'
              ? 'fvg_bear'
              : z.direction === 'bear'
                ? 'supply'
                : 'demand';
        zones.push({
          id: z.id,
          kind: mappedKind,
          startTime: z.formedTime,
          endTime: z.endTime,
          topPrice: z.topPrice,
          bottomPrice: z.bottomPrice,
          label: z.label,
          isHtf: z.tier === 'external' && z.timeframe !== timeframe,
          isActive: z.isActive,
          isHistorical: z.isHistorical,
          state: z.state,
          timeframe: z.timeframe,
          tier: z.tier,
          originRule: z.originRule,
          sourceCitation: z.sourceCitation,
          mitigationPct: z.mitigationPct,
          invalidationReason: z.invalidationReason,
        });
      }
    }

    const liquidityLines: LiquidityPoolLine[] = mtfLayers.liquidityEvents
      ? hierarchicalAnalysis.liquidityPools.map((p) => ({
          id: p.id,
          kind: p.kind,
          startTime: p.firstTime,
          endTime: p.sweptTime,
          swept: p.swept,
          price: p.price,
          label: p.swept ? `${p.label} (Swept)` : p.label,
          timeframe: p.timeframe,
        }))
      : [];

    const filteredStructure = hierarchicalAnalysis.allEvents.filter((ev) => {
      if (ev.kind === 'SWEEP') return mtfLayers.liquidityEvents;
      if (ev.tier === 'external' && !ev.isInternalShift) return mtfLayers.externalStructure;
      return mtfLayers.internalStructure;
    });

    const maxEvents = Math.max(10, Math.min(28, (activeStrategy?.visualSpec?.maxStructureLabels ?? 4) * 4));
    const keptEvents = filteredStructure.slice(-maxEvents);

    const events: StructureEvent[] = keptEvents.map((ev) => ({
      time: ev.breakBarTime,
      side: ev.direction,
      label:
        ev.kind === 'BOS'
          ? 'BOS'
          : ev.kind === 'CHOCH'
            ? 'CHOCH'
            : ev.kind === 'MSS'
              ? 'MSS'
              : ev.kind === 'SWEEP'
                ? 'SWEEP'
                : 'INT',
      event: ev,
    }));

    const keyHigh = hierarchicalAnalysis.executionTimeframeState.protectedHigh;
    const keyLow = hierarchicalAnalysis.executionTimeframeState.protectedLow;

    return {
      zones,
      liquidityLines,
      keyHigh,
      keyLow,
      events,
      structureLines: keptEvents.filter((e) => e.kind !== 'SWEEP' && e.kind !== 'UNCONFIRMED_BREAK'),
    };
  }, [hierarchicalAnalysis, activeStrategy, timeframe, mtfLayers]);

  // Strategy-Driven Trading Tools Analysis (Fibonacci Retracement & Trendlines/Channels from activeStrategy)
  const strategyToolsAnalysis = useMemo(() => {
    if (!activeStrategy || bars.length < 24) {
      return {
        fib: null as null | {
          startTime: number;
          endTime: number;
          highPrice: number;
          lowPrice: number;
          isBullishRetrace: boolean;
          color: string;
        },
        trendlines: [] as Array<{
          id: string;
          t1: number;
          p1: number;
          t2: number;
          p2: number;
          color: string;
          label: string;
        }>,
      };
    }

    const spec = activeStrategy.compilerSpec;
    const tools = spec?.trading_tools ?? [];
    const conds = [
      ...(spec?.executable_logic?.long_conditions ?? []),
      ...(spec?.executable_logic?.short_conditions ?? []),
    ];
    const stratText = [
      activeStrategy.name,
      activeStrategy.methodology,
      activeStrategy.description,
      ...(activeStrategy.entryRules || []),
      ...(activeStrategy.exitRules || []),
    ]
      .join(' ')
      .toLowerCase();

    const usesFib =
      tools.some((t) => t.tool === 'fibonacci') ||
      conds.some((c) => c.type.startsWith('fib_')) ||
      /\b(fibonacci|fib\b|golden pocket|0\.618|0\.5\s*retracement|0\.786)\b/i.test(stratText);

    const usesTrendline =
      tools.some((t) => t.tool === 'trendline' || t.tool === 'channel') ||
      conds.some((c) => c.type.startsWith('trendline_')) ||
      /\b(trendline|trend line|parallel channel|price channel|descending resistance|ascending support)\b/i.test(
        stratText,
      );

    const lookback = bars.slice(-110);
    const pivotHalf = 4;
    const swingHighs: Array<{ idx: number; bar: OHLCVBar }> = [];
    const swingLows: Array<{ idx: number; bar: OHLCVBar }> = [];

    for (let i = pivotHalf; i < lookback.length - pivotHalf; i++) {
      const cur = lookback[i];
      let isH = true;
      let isL = true;
      for (let k = 1; k <= pivotHalf; k++) {
        if (cur.high <= lookback[i - k].high || cur.high < lookback[i + k].high) isH = false;
        if (cur.low >= lookback[i - k].low || cur.low > lookback[i + k].low) isL = false;
      }
      if (isH) swingHighs.push({ idx: i, bar: cur });
      if (isL) swingLows.push({ idx: i, bar: cur });
    }

    let fib: null | {
      startTime: number;
      endTime: number;
      highPrice: number;
      lowPrice: number;
      isBullishRetrace: boolean;
      color: string;
    } = null;

    if (usesFib && lookback.length >= 20) {
      let hiBar = lookback[0];
      let loBar = lookback[0];
      let hiIdx = 0;
      let loIdx = 0;
      for (let i = 1; i < lookback.length; i++) {
        if (lookback[i].high > hiBar.high) {
          hiBar = lookback[i];
          hiIdx = i;
        }
        if (lookback[i].low < loBar.low) {
          loBar = lookback[i];
          loIdx = i;
        }
      }
      if (hiBar.high > loBar.low) {
        const fibTool = tools.find((t) => t.tool === 'fibonacci');
        const fibColor =
          fibTool?.color_hex && /^#[0-9a-f]{3,8}$/i.test(fibTool.color_hex)
            ? fibTool.color_hex
            : '#F59E0B';
        const isBullishRetrace = loIdx < hiIdx;
        fib = {
          startTime: isBullishRetrace ? loBar.time : hiBar.time,
          endTime: lookback[lookback.length - 1].time,
          highPrice: hiBar.high,
          lowPrice: loBar.low,
          isBullishRetrace,
          color: fibColor,
        };
      }
    }

    const trendlines: Array<{
      id: string;
      t1: number;
      p1: number;
      t2: number;
      p2: number;
      color: string;
      label: string;
    }> = [];

    if (usesTrendline) {
      const tlTool = tools.find((t) => t.tool === 'trendline' || t.tool === 'channel');
      const tlColor =
        tlTool?.color_hex && /^#[0-9a-f]{3,8}$/i.test(tlTool.color_hex)
          ? tlTool.color_hex
          : '#2962FF';

      if (swingLows.length >= 2) {
        const l2 = swingLows[swingLows.length - 1];
        const l1 = swingLows[swingLows.length - 2];
        const lastIdx = lookback.length - 1;
        const slope = (l2.bar.low - l1.bar.low) / Math.max(1, l2.idx - l1.idx);
        const projectedP2 = l1.bar.low + slope * (lastIdx - l1.idx);
        trendlines.push({
          id: `strat-tl-sup-${l1.bar.time}`,
          t1: l1.bar.time,
          p1: l1.bar.low,
          t2: lookback[lastIdx].time,
          p2: projectedP2,
          color: '#089981',
          label: 'Support TL',
        });
      }
      if (swingHighs.length >= 2) {
        const h2 = swingHighs[swingHighs.length - 1];
        const h1 = swingHighs[swingHighs.length - 2];
        const lastIdx = lookback.length - 1;
        const slope = (h2.bar.high - h1.bar.high) / Math.max(1, h2.idx - h1.idx);
        const projectedP2 = h1.bar.high + slope * (lastIdx - h1.idx);
        trendlines.push({
          id: `strat-tl-res-${h1.bar.time}`,
          t1: h1.bar.time,
          p1: h1.bar.high,
          t2: lookback[lastIdx].time,
          p2: projectedP2,
          color: tlColor === '#089981' ? '#F23645' : tlColor,
          label: 'Resistance TL',
        });
      }
    }

    return { fib, trendlines };
  }, [activeStrategy, bars]);

  // Reset pending drawing drafts on tool or symbol change
  useEffect(() => {
    setPendingPoint(null);
    setDragPreview(null);
    setBrushDraftPoints([]);
    setTextDraft(null);
    dragSessionRef.current = null;
  }, [activeTool, symbol]);

  // Keyboard shortcuts: Escape cancels in-progress drawing; Delete/Backspace deletes selected drawing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.key === 'Escape') {
        setPendingPoint(null);
        setDragPreview(null);
        setBrushDraftPoints([]);
        setTextDraft(null);
        setSelectedDrawingId(null);
        dragSessionRef.current = null;
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId && onDeleteDrawing) {
        e.preventDefault();
        onDeleteDrawing(selectedDrawingId);
        setSelectedDrawingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedDrawingId, onDeleteDrawing]);

  // Lock chart drag-panning whenever a drawing tool OR active drawing-edit drag is active
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const isDrawingActive =
      (!drawingsLocked && activeTool !== 'cursor' && activeTool !== 'zoom' && !replaySelecting) ||
      Boolean(editPreview);
    chart.applyOptions({
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: !isDrawingActive,
        horzTouchDrag: !isDrawingActive,
        vertTouchDrag: !isDrawingActive,
      },
    });
  }, [activeTool, drawingsLocked, replaySelecting, editPreview]);

  // 1. CHART CREATION LIFECYCLE
  useEffect(() => {
    if (chartMode !== 'strategy' || !containerRef.current) return;

    const el = containerRef.current;
    const bg = darkMode ? '#131722' : '#FFFFFF';
    const text = darkMode ? '#B2B5BE' : '#131722';
    const gridColor = darkMode ? 'rgba(42, 46, 57, 0.55)' : 'rgba(224, 227, 235, 0.75)';
    const showVert = appearance.showVertGrid ?? appearance.showGrid;
    const showHorz = appearance.showHorzGrid ?? appearance.showGrid;
    const border = darkMode ? '#2A2E39' : '#E0E3EB';

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: bg },
        textColor: text,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: {
          visible: showVert,
          color: showVert ? gridColor : 'transparent',
          style: 0,
        },
        horzLines: {
          visible: showHorz,
          color: showHorz ? gridColor : 'transparent',
          style: 0,
        },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: darkMode ? '#787B86' : '#9598A1',
          width: 1,
          style: 2,
          labelBackgroundColor: darkMode ? '#2A2E39' : '#131722',
        },
        horzLine: {
          color: darkMode ? '#787B86' : '#9598A1',
          width: 1,
          style: 2,
          labelBackgroundColor: darkMode ? '#2A2E39' : '#131722',
        },
      },
      rightPriceScale: {
        borderColor: border,
        autoScale: true,
        minimumWidth: 84,
        scaleMargins: { top: 0.14, bottom: appearance.showVolume ? 0.22 : 0.14 },
      },
      timeScale: {
        borderColor: border,
        timeVisible: !['1d', '1w', '1M', '3M', '6M', '12M'].includes(timeframe),
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 9,
        minBarSpacing: 3.5,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          if (typeof time === 'number') return formatAxisTick(time, tickMarkType, timezoneRef.current, timeframe);
          return String(time);
        },
      },
      localization: {
        timeFormatter: (t: Time) => {
          if (typeof t === 'number') return formatBarTime(t, timezoneRef.current, timeframe);
          return String(t);
        },
      },
    });

    chartRef.current = chart;
    hasInitialFitRef.current = false;
    prevBarCountRef.current = 0;
    prevLastTimeRef.current = 0;
    prevBarsRef.current = [];
    pinnedToLiveRef.current = true;

    const priceFormat = {
      type: 'price' as const,
      precision,
      minMove,
    };

    let mainSeries: ISeriesApi<SeriesType>;
    if (chartStyle === 'line') {
      mainSeries = chart.addSeries(LineSeries, {
        color: '#2962FF',
        lineWidth: 2,
        priceFormat,
      });
    } else if (chartStyle === 'area') {
      mainSeries = chart.addSeries(AreaSeries, {
        lineColor: '#2962FF',
        topColor: 'rgba(41, 98, 255, 0.25)',
        bottomColor: 'rgba(41, 98, 255, 0.02)',
        lineWidth: 2,
        priceFormat,
      });
    } else {
      const isHollow = chartStyle === 'hollow_candles';
      mainSeries = chart.addSeries(CandlestickSeries, {
        upColor: isHollow ? 'transparent' : appearance.upColor,
        downColor: appearance.downColor,
        borderVisible: true,
        borderUpColor: appearance.upColor,
        borderDownColor: appearance.downColor,
        wickVisible: true,
        wickUpColor: appearance.upColor,
        wickDownColor: appearance.downColor,
        priceFormat,
      });
    }
    mainSeriesRef.current = mainSeries;

    if (appearance.showVolume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: '',
      });
      volSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.84, bottom: 0 },
      });
      volumeSeriesRef.current = volSeries;
    } else {
      volumeSeriesRef.current = null;
    }

    markersPluginRef.current = createSeriesMarkers(mainSeries, []);

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        if (lastHoveredBarTimeRef.current !== null) {
          lastHoveredBarTimeRef.current = null;
          setHoveredBar(null);
        }
        return;
      }
      const t = Number(param.time);
      if (t !== lastHoveredBarTimeRef.current) {
        lastHoveredBarTimeRef.current = t;
        const arr = barsRef.current;
        let lo = 0;
        let hi = arr.length - 1;
        let found: OHLCVBar | null = null;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const mt = arr[mid].time;
          if (mt === t) {
            found = arr[mid];
            break;
          }
          if (mt < t) lo = mid + 1;
          else hi = mid - 1;
        }
        setHoveredBar(found);
      }
      if (replaySelectingRef.current && param.point) {
        setHoverPoint({ x: param.point.x, y: param.point.y });
      }
    });

    const bumpDrawings = (range?: { from: number; to: number } | null) => {
      if (!programmaticRangeRef.current && range && Number.isFinite(range.to)) {
        const len = barsRef.current.length;
        if (len > 0) {
          pinnedToLiveRef.current = range.to >= len - 10;
        }
      }
      scheduleOverlaySync();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(bumpDrawings);

    const ro = new ResizeObserver(() => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
        bumpDrawings();
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      if (bumpRafRef.current !== null) {
        window.cancelAnimationFrame(bumpRafRef.current);
        bumpRafRef.current = null;
      }
      overlaySeriesRef.current = [];
      priceLinesRef.current = [];
      markersPluginRef.current = null;
      volumeSeriesRef.current = null;
      mainSeriesRef.current = null;
      chart.remove();
      chartRef.current = null;
    };
  }, [
    symbol,
    timeframe,
    chartStyle,
    darkMode,
    chartMode,
    appearance.showVolume,
    appearance.upColor,
    appearance.downColor,
    precision,
    minMove,
    scheduleOverlaySync,
  ]);

  // 1a. LIVE TIMEZONE FORMATTER UPDATES (never recreates chart or shifts scroll when IP detection finishes)
  useEffect(() => {
    const chart = chartRef.current;
    if (chartMode !== 'strategy' || !chart) return;
    chart.applyOptions({
      timeScale: {
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          if (typeof time === 'number') return formatAxisTick(time, tickMarkType, timezone, timeframe);
          return String(time);
        },
      },
      localization: {
        timeFormatter: (t: Time) => {
          if (typeof t === 'number') return formatBarTime(t, timezone, timeframe);
          return String(t);
        },
      },
    });
    scheduleOverlaySync();
  }, [chartMode, timezone, timeframe, scheduleOverlaySync]);

  // 1b. LIVE GRID LINE UPDATES (never tears down chart or resets zoom)
  useEffect(() => {
    const chart = chartRef.current;
    if (chartMode !== 'strategy' || !chart) return;
    const showVert = appearance.showVertGrid ?? appearance.showGrid;
    const showHorz = appearance.showHorzGrid ?? appearance.showGrid;
    const gridColor = darkMode ? 'rgba(42, 46, 57, 0.55)' : 'rgba(224, 227, 235, 0.75)';
    chart.applyOptions({
      grid: {
        vertLines: {
          visible: showVert,
          color: showVert ? gridColor : 'transparent',
          style: 0,
        },
        horzLines: {
          visible: showHorz,
          color: showHorz ? gridColor : 'transparent',
          style: 0,
        },
      },
    });
  }, [
    chartMode,
    darkMode,
    appearance.showGrid,
    appearance.showVertGrid,
    appearance.showHorzGrid,
  ]);

  // 2. DATA UPDATE LIFECYCLE
  useEffect(() => {
    const mainSeries = mainSeriesRef.current;
    const chart = chartRef.current;
    if (chartMode !== 'strategy' || !mainSeries || !chart) return;

    if (bars.length === 0) {
      mainSeries.setData([]);
      volumeSeriesRef.current?.setData([]);
      prevBarCountRef.current = 0;
      prevLastTimeRef.current = 0;
      prevBarsRef.current = [];
      return;
    }

    barsRef.current = bars;

    const toPoint = (b: OHLCVBar) =>
      chartStyle === 'line' || chartStyle === 'area'
        ? { time: b.time as UTCTimestamp, value: b.close }
        : {
            time: b.time as UTCTimestamp,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
          };

    const toVol = (b: OHLCVBar) => ({
      time: b.time as UTCTimestamp,
      value: b.volume,
      color: b.close >= b.open ? 'rgba(8, 153, 129, 0.24)' : 'rgba(242, 54, 69, 0.24)',
    });

    const setLogicalRangeSafe = (from: number, to: number, pinToLive?: boolean) => {
      programmaticRangeRef.current = true;
      try {
        chart.timeScale().setVisibleLogicalRange({ from, to });
        if (pinToLive !== undefined) pinnedToLiveRef.current = pinToLive;
      } catch {
        // ignore transient timeScale state
      } finally {
        programmaticRangeRef.current = false;
      }
    };

    const last = bars[bars.length - 1];
    const prevCount = prevBarCountRef.current;
    const prevLastTime = prevLastTimeRef.current;
    const prevBars = prevBarsRef.current;
    const replayJustStarted = replayActive && !wasReplayActiveRef.current;
    const replayJustEnded = !replayActive && wasReplayActiveRef.current;
    const isRewind = prevCount > 0 && bars.length < prevCount;
    wasReplayActiveRef.current = replayActive;

    if (prevCount > 0 && bars.length === prevCount && last.time === prevLastTime) {
      mainSeries.update(toPoint(last));
      volumeSeriesRef.current?.update(toVol(last));
      if (replayJustStarted) {
        setLogicalRangeSafe(Math.max(0, bars.length - 68), bars.length + 14, false);
      } else if (replayJustEnded) {
        setLogicalRangeSafe(Math.max(0, bars.length - 85), bars.length + 6, true);
      }
    } else if (
      prevCount > 0 &&
      bars.length === prevCount + 1 &&
      bars[bars.length - 2]?.time === prevLastTime
    ) {
      mainSeries.update(toPoint(last));
      volumeSeriesRef.current?.update(toVol(last));
      if (replayActive) {
        try {
          const vr = chart.timeScale().getVisibleLogicalRange();
          if (vr) {
            const span = Math.max(36, vr.to - vr.from);
            if (bars.length + 4 > vr.to || bars.length - 1 < vr.from) {
              setLogicalRangeSafe(
                Math.max(0, bars.length - Math.max(42, span - 14)),
                bars.length + 14,
                false,
              );
            }
          }
        } catch {
          // ignore transient timeScale state
        }
      }
    } else {
      // Save viewport by TIMESTAMP + span (never stale logical index from bar 0!)
      let savedSpan = 85;
      let savedTimeRange: { from: number; to: number } | null = null;
      const barCountSwitchedDrastically =
        prevCount > 0 && Math.abs(bars.length - prevCount) > Math.max(25, prevCount * 0.15);

      if (hasInitialFitRef.current && !replayJustStarted && !replayJustEnded && !replayActive) {
        try {
          const vr = chart.timeScale().getVisibleLogicalRange();
          if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
            savedSpan = Math.max(20, Math.min(400, Math.round(vr.to - vr.from)));
            if (!pinnedToLiveRef.current && prevBars.length > 0) {
              const fromIdx = Math.max(0, Math.min(prevBars.length - 1, Math.floor(vr.from)));
              const toIdx = Math.max(fromIdx, Math.min(prevBars.length - 1, Math.ceil(vr.to)));
              const fromTime = prevBars[fromIdx]?.time;
              const toTime = prevBars[toIdx]?.time;
              if (Number.isFinite(fromTime) && Number.isFinite(toTime) && toTime > fromTime) {
                savedTimeRange = { from: fromTime, to: toTime };
              }
            }
          }
        } catch {
          savedTimeRange = null;
        }
      }

      programmaticRangeRef.current = true;
      try {
        mainSeries.setData(bars.map(toPoint));
        volumeSeriesRef.current?.setData(bars.map(toVol));
      } finally {
        programmaticRangeRef.current = false;
      }

      if (
        !hasInitialFitRef.current ||
        replayJustStarted ||
        replayJustEnded ||
        (replayActive && isRewind)
      ) {
        hasInitialFitRef.current = true;
        if (bars.length > 90 || replayActive) {
          setLogicalRangeSafe(
            Math.max(0, bars.length - (replayActive ? 68 : 85)),
            bars.length + (replayActive ? 14 : 6),
            !replayActive,
          );
        } else {
          programmaticRangeRef.current = true;
          try {
            chart.timeScale().fitContent();
            pinnedToLiveRef.current = true;
          } finally {
            programmaticRangeRef.current = false;
          }
        }
      } else if (replayActive) {
        try {
          const vr = chart.timeScale().getVisibleLogicalRange();
          if (vr && (bars.length + 4 > vr.to || bars.length - 1 < vr.from)) {
            const span = Math.max(36, vr.to - vr.from);
            setLogicalRangeSafe(
              Math.max(0, bars.length - Math.max(42, span - 14)),
              bars.length + 14,
              false,
            );
          }
        } catch {
          // ignore transient timeScale state
        }
      } else if (pinnedToLiveRef.current || barCountSwitchedDrastically && !savedTimeRange) {
        // Always stay anchored to the current live market price right edge
        setLogicalRangeSafe(
          Math.max(0, bars.length - Math.max(30, savedSpan - 6)),
          bars.length + 6,
          true,
        );
      } else if (savedTimeRange && savedTimeRange.to >= bars[0].time && savedTimeRange.from <= last.time) {
        // User intentionally scrolled back in history: preserve exact timestamps across feed refreshes
        programmaticRangeRef.current = true;
        try {
          const clampedFrom = Math.max(bars[0].time, savedTimeRange.from);
          const clampedTo = Math.min(last.time, Math.max(clampedFrom + 1, savedTimeRange.to));
          if (clampedTo > clampedFrom) {
            chart.timeScale().setVisibleRange({
              from: clampedFrom as UTCTimestamp,
              to: clampedTo as UTCTimestamp,
            });
          }
        } catch {
          setLogicalRangeSafe(
            Math.max(0, bars.length - Math.max(30, savedSpan - 6)),
            bars.length + 6,
            true,
          );
        } finally {
          programmaticRangeRef.current = false;
        }
      } else {
        setLogicalRangeSafe(
          Math.max(0, bars.length - Math.max(30, savedSpan - 6)),
          bars.length + 6,
          true,
        );
      }
    }

    prevBarCountRef.current = bars.length;
    prevLastTimeRef.current = last.time;
    prevBarsRef.current = bars;
    setRenderTick((t) => t + 1);
  }, [bars, chartStyle, chartMode, replayActive]);

  // 3. OVERLAYS & CUSTOM STUDIES
  useEffect(() => {
    const chart = chartRef.current;
    if (chartMode !== 'strategy' || !chart) return;

    for (const s of overlaySeriesRef.current) {
      try {
        chart.removeSeries(s);
      } catch {
        // already disposed
      }
    }
    overlaySeriesRef.current = [];

    const addLine = (data: Array<{ time: number; value: number }>, color: string, lineWidth: 1 | 2, lineStyle = 0) => {
      if (data.length === 0) return;
      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth,
        lineStyle,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      line.setData(data.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      overlaySeriesRef.current.push(line);
    };

    const execInds = activeStrategy?.compilerSpec?.executable_logic?.indicators;
    if (activeStrategy?.compilerSpec?.executable_logic) {
      // Strictly mirror ONLY indicators explicitly extracted from the document/video
      for (const ind of execInds || []) {
        const col =
          ind.color_hex && /^#[0-9a-f]{3,8}$/i.test(ind.color_hex.trim())
            ? ind.color_hex.trim()
            : ind.type === 'sma'
              ? '#F59E0B'
              : ind.type === 'vwap'
                ? '#7C3AED'
                : ind.type === 'supertrend'
                  ? '#089981'
                  : '#2962FF';
        if (ind.type === 'ema') {
          addLine(calcClientEma(bars, ind.period), col, 2);
        } else if (ind.type === 'sma') {
          addLine(calcClientSma(bars, ind.period), col, 2);
        } else if (ind.type === 'vwap') {
          addLine(calcClientVwap(bars), col, 2);
        } else if (ind.type === 'bb') {
          const bb = calcClientBb(bars, ind.period, 2);
          addLine(bb.mid, '#787B86', 1, 2);
          addLine(bb.upper, col, 1, 2);
          addLine(bb.lower, col, 1, 2);
        } else if (ind.type === 'supertrend') {
          const st = calcClientSupertrend(bars, ind.period || 10, 3);
          addLine(st.bull, '#089981', 2);
          addLine(st.bear, '#F23645', 2);
        }
      }
    } else if (overlays && activeStrategy) {
      if (strategyUsesEma && overlays.fastEma.length > 0) {
        addLine(overlays.fastEma, '#2962FF', 2);
      }
      if (strategyUsesEma && overlays.slowEma.length > 0) {
        addLine(overlays.slowEma, '#F59E0B', 2);
      }
      if (overlays.bbUpper && overlays.bbLower) {
        addLine(overlays.bbUpper, 'rgba(120, 123, 134, 0.55)', 1, 2);
        addLine(overlays.bbLower, 'rgba(120, 123, 134, 0.55)', 1, 2);
      }
    }

    for (const study of customStudies) {
      if (study.type === 'ema' || study.type === 'sma' || study.type === 'vwap') {
        addLine(study.type === 'vwap' ? calcClientVwap(bars) : study.series, study.color, 1);
      } else if (study.type === 'bb' && study.upperSeries && study.lowerSeries) {
        addLine(study.series, study.color, 1);
        addLine(study.upperSeries, study.color, 1, 2);
        addLine(study.lowerSeries, study.color, 1, 2);
      } else if (study.type === 'supertrend') {
        const st = calcClientSupertrend(bars, 10, 3);
        addLine(st.bull, '#089981', 2);
        addLine(st.bear, '#F23645', 2);
      }
    }
  }, [chartMode, bars, overlays, activeStrategy, strategyUsesEma, customStudies, symbol, timeframe, chartStyle, darkMode]);

  // 4. CLEAN MARKERS & TRADE PRICE LINES
  useEffect(() => {
    const mainSeries = mainSeriesRef.current;
    if (chartMode !== 'strategy' || !mainSeries) return;

    for (const pl of priceLinesRef.current) {
      try {
        mainSeries.removePriceLine(pl);
      } catch {
        // already removed
      }
    }
    priceLinesRef.current = [];

    const markers: SeriesMarker<Time>[] = [];
    // Session openings/closings are rendered cleanly as crisp vertical lines & thin bottom timeline rails (never dot markers colliding with candles).

    // Distinct, strategy-driven Price Action levels & structural shifts
    if (isPriceActionMode) {
      const vs = activeStrategy?.compilerSpec?.visual_style;
      const showLevels = activeStrategy?.visualSpec?.showKeyLevels ?? true;
      const resStyle = getVisualStyleOverride(vs, ['key res', 'resistance'], '#DC2626', 'KEY RES');
      const supStyle = getVisualStyleOverride(vs, ['key sup', 'support'], '#059669', 'KEY SUP');
      const supplyStyle = getVisualStyleOverride(vs, ['supply', 'bearish ob', 'order block'], '#DC2626', 'SUPPLY');
      const demandStyle = getVisualStyleOverride(vs, ['demand', 'bullish ob', 'order block'], '#059669', 'DEMAND');
      const eqhStyle = getVisualStyleOverride(vs, ['eqh', 'equal high', 'bsl'], '#DB2777', 'EQH LIQ');
      const eqlStyle = getVisualStyleOverride(vs, ['eql', 'equal low', 'ssl'], '#DB2777', 'EQL LIQ');

      if (showLevels && priceActionAnalysis.keyHigh !== null) {
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: priceActionAnalysis.keyHigh,
            color: resStyle.color,
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: resStyle.label,
          }),
        );
      }
      if (showLevels && priceActionAnalysis.keyLow !== null) {
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: priceActionAnalysis.keyLow,
            color: supStyle.color,
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: supStyle.label,
          }),
        );
      }
      // Show capped, non-cluttered price-axis tags for Supply/Demand, HTF D1 zones, and EQH/EQL liquidity pools
      let supplyLineCount = 0;
      let demandLineCount = 0;
      for (const z of priceActionAnalysis.zones) {
        if (z.kind === 'supply' && supplyLineCount < 2) {
          supplyLineCount++;
          priceLinesRef.current.push(
            mainSeries.createPriceLine({
              price: z.topPrice,
              color: z.isHtf ? '#9F1239' : supplyStyle.color,
              lineWidth: 1,
              lineStyle: 0,
              axisLabelVisible: true,
              title: z.isHtf ? 'D1 SUP' : supplyStyle.label,
            }),
          );
        } else if (z.kind === 'demand' && demandLineCount < 2) {
          demandLineCount++;
          priceLinesRef.current.push(
            mainSeries.createPriceLine({
              price: z.bottomPrice,
              color: z.isHtf ? '#065F46' : demandStyle.color,
              lineWidth: 1,
              lineStyle: 0,
              axisLabelVisible: true,
              title: z.isHtf ? 'D1 DEM' : demandStyle.label,
            }),
          );
        }
      }

      for (const liq of priceActionAnalysis.liquidityLines.slice(0, 2)) {
        const liqStyle = liq.kind === 'eqh' ? eqhStyle : eqlStyle;
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: liq.price,
            color: liqStyle.color,
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: liqStyle.label,
          }),
        );
      }

      const bosBullStyle = getVisualStyleOverride(vs, ['bos'], '#059669', 'BOS');
      const bosBearStyle = getVisualStyleOverride(vs, ['bos'], '#DC2626', 'BOS');
      const chochStyle = getVisualStyleOverride(vs, ['choch', 'change of character'], '#7C3AED', 'CHOCH');
      const mssStyle = getVisualStyleOverride(vs, ['mss', 'market structure shift'], '#0D9488', 'MSS');
      const sweepStyle = getVisualStyleOverride(vs, ['sweep', 'liquidity sweep'], '#D97706', 'SWEEP');

      for (const ev of priceActionAnalysis.events) {
        let color = ev.side === 'bull' ? bosBullStyle.color : bosBearStyle.color;
        let text: string = ev.label;
        let shape: SeriesMarker<Time>['shape'] = ev.side === 'bull' ? 'arrowUp' : 'arrowDown';
        if (ev.label === 'BOS') {
          text = ev.side === 'bull' ? bosBullStyle.label : bosBearStyle.label;
        } else if (ev.label === 'CHOCH') {
          color = chochStyle.color;
          text = chochStyle.label;
          shape = ev.side === 'bull' ? 'arrowUp' : 'arrowDown';
        } else if (ev.label === 'MSS') {
          color = mssStyle.color;
          text = mssStyle.label;
          shape = ev.side === 'bull' ? 'arrowUp' : 'arrowDown';
        } else if (ev.label === 'SWEEP') {
          color = sweepStyle.color;
          text = sweepStyle.label;
          shape = 'circle';
        } else if (ev.label === 'SETUP L') {
          color = '#0284C7';
          shape = 'arrowUp';
        } else if (ev.label === 'SETUP S') {
          color = '#E11D48';
          shape = 'arrowDown';
        } else if (ev.label === 'INT') {
          color = '#94A3B8';
          shape = 'circle';
        }
        markers.push({
          time: ev.time as UTCTimestamp,
          position: ev.side === 'bull' ? 'belowBar' : 'aboveBar',
          color,
          shape,
          text:
            ev.event && ev.event.isInternalShift && ev.label === 'CHOCH'
              ? 'CHoCH(i)'
              : ev.event && ev.event.timeframe !== timeframe && (ev.label === 'BOS' || ev.label === 'CHOCH')
                ? `${formatTimeframeBadge(ev.event.timeframe)} ${ev.label}`
                : text,
        });
      }
    }

    if (mtfLayers.executedTrades) {
      for (const bt of backtestTrades) {
        markers.push({
          time: bt.entryTime as UTCTimestamp,
          position: bt.side === 'LONG' ? 'belowBar' : 'aboveBar',
          color: bt.side === 'LONG' ? '#089981' : '#F23645',
          shape: bt.side === 'LONG' ? 'arrowUp' : 'arrowDown',
          text: bt.side === 'LONG' ? 'LONG' : 'SHORT',
        });
        markers.push({
          time: bt.exitTime as UTCTimestamp,
          position: bt.side === 'LONG' ? 'aboveBar' : 'belowBar',
          color: bt.pnl >= 0 ? '#089981' : '#F23645',
          shape: 'square',
          text: bt.pnl >= 0 ? `+${bt.rMultiple}R` : `${bt.rMultiple}R`,
        });
      }
    }

    for (const rt of replayTrades) {
      markers.push({
        time: rt.entryTime as UTCTimestamp,
        position: rt.side === 'LONG' ? 'belowBar' : 'aboveBar',
        color: rt.side === 'LONG' ? '#089981' : '#F23645',
        shape: rt.side === 'LONG' ? 'arrowUp' : 'arrowDown',
        text: rt.side === 'LONG' ? 'SIM B' : 'SIM S',
      });
      if (rt.status === 'CLOSED' && rt.exitTime) {
        markers.push({
          time: rt.exitTime as UTCTimestamp,
          position: rt.side === 'LONG' ? 'aboveBar' : 'belowBar',
          color: rt.pnl >= 0 ? '#089981' : '#F23645',
          shape: 'square',
          text: `${rt.pnl >= 0 ? '+' : ''}$${rt.pnl.toFixed(0)}`,
        });
      }
      if (rt.status === 'OPEN') {
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: rt.entryPrice,
            color: '#2962FF',
            lineWidth: 2,
            lineStyle: 0,
            axisLabelVisible: true,
            title: `REPLAY ${rt.side}`,
          }),
          mainSeries.createPriceLine({
            price: rt.stopLoss,
            color: '#F23645',
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: 'SL',
          }),
          mainSeries.createPriceLine({
            price: rt.takeProfit,
            color: '#089981',
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: 'TP',
          }),
        );
      }
    }

    const symbolTrades = trades.filter((t) => t.symbol === symbol && t.status === 'OPEN');
    for (const t of symbolTrades) {
      priceLinesRef.current.push(
        mainSeries.createPriceLine({
          price: t.entryPrice,
          color: '#2962FF',
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: `${t.side} ENTRY`,
        }),
      );
      if (t.stopLoss > 0) {
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: t.stopLoss,
            color: '#F23645',
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: 'SL',
          }),
        );
      }
      if (t.takeProfit > 0) {
        priceLinesRef.current.push(
          mainSeries.createPriceLine({
            price: t.takeProfit,
            color: '#089981',
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: 'TP',
          }),
        );
      }
    }

    markers.sort((a, b) => Number(a.time) - Number(b.time));
    markersPluginRef.current?.setMarkers(markers.slice(-180));
  }, [
    chartMode,
    bars,
    backtestTrades,
    replayTrades,
    trades,
    symbol,
    timeframe,
    activeSessions,
    appearance.showSessionMarkers,
    chartStyle,
    darkMode,
    isPriceActionMode,
    activeStrategy,
    priceActionAnalysis,
    mtfLayers.executedTrades,
  ]);

  const lastAppliedFocusRef = useRef<string>('');
  useEffect(() => {
    if (chartMode !== 'strategy' || !focusTimestamp || !chartRef.current || replayActive || bars.length < 2) return;
    // Only jump when a genuinely new focusTimestamp is requested, never re-hijacking on routine symbol/tf switches
    if (userFocusedTimestampRef.current === focusTimestamp) return;
    const focusKey = `${symbol}:${timeframe}:${focusTimestamp}`;
    if (lastAppliedFocusRef.current === focusKey) return;
    const spanByTf: Record<Timeframe, number> = {
      '1m': 60 * 60,
      '2m': 60 * 120,
      '3m': 60 * 180,
      '5m': 60 * 300,
      '15m': 3600 * 16,
      '30m': 3600 * 32,
      '45m': 3600 * 48,
      '1h': 86400 * 3,
      '2h': 86400 * 5,
      '3h': 86400 * 7,
      '4h': 86400 * 10,
      '1d': 86400 * 30,
      '1w': 86400 * 180,
      '1M': 86400 * 540,
      '3M': 86400 * 1400,
      '6M': 86400 * 2400,
      '12M': 86400 * 4000,
    };
    const span = spanByTf[timeframe] ?? 86400 * 3;
    const minTime = bars[0].time;
    const maxTime = bars[bars.length - 1].time;
    const from = Math.max(minTime, Math.min(maxTime - 1, focusTimestamp - span));
    const to = Math.min(maxTime, Math.max(from + 1, focusTimestamp + span));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
    programmaticRangeRef.current = true;
    try {
      chartRef.current.timeScale().setVisibleRange({
        from: from as UTCTimestamp,
        to: to as UTCTimestamp,
      });
      pinnedToLiveRef.current = to >= maxTime - span * 0.15;
      lastAppliedFocusRef.current = focusKey;
      userFocusedTimestampRef.current = focusTimestamp;
    } catch {
      // Chart series may still be settling during rapid symbol/timeframe switch
    } finally {
      programmaticRangeRef.current = false;
    }
  }, [focusTimestamp, chartMode, timeframe, symbol, replayActive, bars]);

  useEffect(() => {
    if (chartMode !== 'tradingview_widget' || !widgetRef.current) return;
    const container = widgetRef.current;
    container.innerHTML = '';

    const udfRes = TIMEFRAME_TO_UDF_RESOLUTION[timeframe] || '60';
    const tvInterval =
      udfRes === '1D' ? 'D' : udfRes === '1W' ? 'W' : udfRes === '1M' ? 'M' : udfRes;
    const tvSymbol = symbol
      .replace('CRYPTO:', 'BITSTAMP:')
      .replace('FX_IDC:', 'FX:')
      .replace('METALS:', 'OANDA:');

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol: tvSymbol,
      interval: tvInterval,
      timezone,
      theme: darkMode ? 'dark' : 'light',
      style: '1',
      locale: 'en',
      allow_symbol_change: false,
      calendar: false,
      support_host: 'https://www.tradingview.com',
    });

    const wrapper = document.createElement('div');
    wrapper.className = 'tradingview-widget-container__widget';
    wrapper.style.height = '100%';
    wrapper.style.width = '100%';
    container.appendChild(wrapper);
    container.appendChild(script);

    return () => {
      container.innerHTML = '';
    };
  }, [chartMode, symbol, timeframe, timezone, darkMode]);

  const applyNavLogicalRange = useCallback(
    (from: number, to: number, pinToLive: boolean) => {
      const chart = chartRef.current;
      if (!chart) return;
      programmaticRangeRef.current = true;
      try {
        chart.timeScale().setVisibleLogicalRange({ from, to });
        pinnedToLiveRef.current = pinToLive;
      } catch {
        // ignore transient timeScale state
      } finally {
        programmaticRangeRef.current = false;
      }
      scheduleOverlaySync();
    },
    [scheduleOverlaySync],
  );

  const handleZoomOut = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const vr = chart.timeScale().getVisibleLogicalRange();
    if (!vr || !Number.isFinite(vr.from) || !Number.isFinite(vr.to)) return;
    const span = Math.max(12, vr.to - vr.from);
    const maxSpan = Math.max(60, bars.length + 18);
    const nextSpan = Math.min(maxSpan, span + Math.max(8, span * 0.35));
    if (pinnedToLiveRef.current) {
      const nextTo = Math.max(vr.to, bars.length + 6);
      applyNavLogicalRange(Math.max(-6, nextTo - nextSpan), nextTo, true);
    } else {
      const center = (vr.from + vr.to) / 2;
      const nextFrom = Math.max(-6, center - nextSpan / 2);
      const nextTo = Math.min(bars.length + 12, nextFrom + nextSpan);
      applyNavLogicalRange(nextFrom, nextTo, nextTo >= bars.length - 6);
    }
  }, [bars.length, applyNavLogicalRange]);

  const handleZoomIn = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const vr = chart.timeScale().getVisibleLogicalRange();
    if (!vr || !Number.isFinite(vr.from) || !Number.isFinite(vr.to)) return;
    const span = Math.max(12, vr.to - vr.from);
    const nextSpan = Math.max(12, span * 0.72);
    if (pinnedToLiveRef.current) {
      const nextTo = Math.max(vr.to, bars.length + 6);
      applyNavLogicalRange(Math.max(0, nextTo - nextSpan), nextTo, true);
    } else {
      const center = (vr.from + vr.to) / 2;
      applyNavLogicalRange(center - nextSpan / 2, center + nextSpan / 2, false);
    }
  }, [bars.length, applyNavLogicalRange]);

  const handleScrollBackward = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const vr = chart.timeScale().getVisibleLogicalRange();
    if (!vr || !Number.isFinite(vr.from) || !Number.isFinite(vr.to)) return;
    const span = Math.max(12, vr.to - vr.from);
    const shift = Math.max(5, Math.round(span * 0.28));
    const nextFrom = Math.max(-4, vr.from - shift);
    applyNavLogicalRange(nextFrom, nextFrom + span, false);
  }, [bars.length, applyNavLogicalRange]);

  const handleScrollForward = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const vr = chart.timeScale().getVisibleLogicalRange();
    if (!vr || !Number.isFinite(vr.from) || !Number.isFinite(vr.to)) return;
    const span = Math.max(12, vr.to - vr.from);
    const shift = Math.max(5, Math.round(span * 0.28));
    const maxTo = bars.length + 6;
    const nextTo = Math.min(maxTo, vr.to + shift);
    const nextFrom = Math.max(-4, nextTo - span);
    applyNavLogicalRange(nextFrom, nextTo, nextTo >= bars.length - 4);
  }, [bars.length, applyNavLogicalRange]);

  const handleResetToLive = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    lastAppliedFocusRef.current = '';
    userFocusedTimestampRef.current = null;
    onClearFocusTimestamp?.();
    programmaticRangeRef.current = true;
    try {
      chart.priceScale('right').applyOptions({ autoScale: true });
      const span = replayActive ? 68 : 85;
      const rightPad = replayActive ? 14 : 6;
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, bars.length - span),
        to: bars.length + rightPad,
      });
      chart.timeScale().scrollToRealTime();
      pinnedToLiveRef.current = true;
    } catch {
      // ignore transient empty series state
    } finally {
      programmaticRangeRef.current = false;
    }
    scheduleOverlaySync();
  }, [bars.length, replayActive, onClearFocusTimestamp, scheduleOverlaySync]);

  const handleRangeZoom = useCallback(
    (daysBack: number | 'all') => {
      if (!chartRef.current || bars.length === 0) return;
      onClearFocusTimestamp?.();
      programmaticRangeRef.current = true;
      try {
        chartRef.current.priceScale('right').applyOptions({ autoScale: true });
        if (daysBack === 'all' || bars.length < 2) {
          chartRef.current.timeScale().fitContent();
          pinnedToLiveRef.current = true;
          return;
        }
        const last = bars[bars.length - 1].time;
        const from = Math.max(bars[0].time, last - daysBack * 86400);
        if (last <= from) return;
        chartRef.current.timeScale().setVisibleRange({
          from: from as UTCTimestamp,
          to: last as UTCTimestamp,
        });
        pinnedToLiveRef.current = true;
      } catch {
        // ignore transient empty series state
      } finally {
        programmaticRangeRef.current = false;
      }
      scheduleOverlaySync();
    },
    [bars, onClearFocusTimestamp, scheduleOverlaySync],
  );

  // Exact screen <-> chart anchor helpers (sticks accurately across bars, rightOffset whitespace, and zoom!)
  const resolveAnchorFromClient = useCallback(
    (clientX: number, clientY: number): { x: number; y: number; anchor: AnchorPoint } | null => {
      if (!chartRef.current || !mainSeriesRef.current || !containerRef.current) return null;
      const rect = containerRef.current.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));

      const ts = chartRef.current.timeScale();
      const ms = mainSeriesRef.current;

      let t: number;
      const logical = ts.coordinateToLogical(x);
      if (logical !== null && bars.length > 0) {
        const roundedIdx = Math.round(logical);
        if (roundedIdx >= 0 && roundedIdx < bars.length) {
          t = bars[roundedIdx].time;
        } else if (roundedIdx >= bars.length) {
          t = bars[bars.length - 1].time + (roundedIdx - (bars.length - 1)) * barStepSec;
        } else {
          t = bars[0].time + roundedIdx * barStepSec;
        }
      } else {
        const coordTime = ts.coordinateToTime(x);
        t = typeof coordTime === 'number' ? coordTime : bars[bars.length - 1]?.time ?? Math.floor(Date.now() / 1000);
      }

      const priceRaw = ms.coordinateToPrice(y);
      let p = typeof priceRaw === 'number' ? Number(priceRaw.toFixed(precision)) : latestBar?.close ?? 0;

      if (magnetEnabled && bars.length > 0 && p > 0) {
        let nearest = bars[0];
        let bestDist = Math.abs(bars[0].time - t);
        for (const b of bars) {
          const d = Math.abs(b.time - t);
          if (d < bestDist) {
            bestDist = d;
            nearest = b;
          }
        }
        const candidates = [nearest.open, nearest.high, nearest.low, nearest.close];
        p = candidates.reduce((best, c) => (Math.abs(c - p) < Math.abs(best - p) ? c : best), candidates[0]);
      }

      return { x, y, anchor: { time: t, price: Number(p.toFixed(precision)) } };
    },
    [bars, barStepSec, precision, latestBar, magnetEnabled],
  );

  const anchorTimeToX = useCallback(
    (time: number): number | null => {
      const chart = chartRef.current;
      if (!chart) return null;
      const ts = chart.timeScale();
      const direct = ts.timeToCoordinate(time as UTCTimestamp);
      if (direct !== null) return direct;

      if (bars.length === 0) return null;
      const firstTime = bars[0].time;
      const lastIdx = bars.length - 1;
      const lastTime = bars[lastIdx].time;

      let logicalIdx: number;
      if (time >= lastTime) {
        logicalIdx = lastIdx + (time - lastTime) / Math.max(1, barStepSec);
      } else if (time <= firstTime) {
        logicalIdx = 0 - (firstTime - time) / Math.max(1, barStepSec);
      } else {
        // Interpolate between adjacent bars (preserves sticky position across timeframe switches!)
        let lo = 0;
        let hi = lastIdx;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (bars[mid].time <= time) lo = mid + 1;
          else hi = mid - 1;
        }
        const leftIdx = Math.max(0, hi);
        const rightIdx = Math.min(lastIdx, leftIdx + 1);
        const t0 = bars[leftIdx].time;
        const t1 = bars[rightIdx].time;
        const frac = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
        logicalIdx = leftIdx + frac;
      }

      const coord = ts.logicalToCoordinate(logicalIdx as Logical);
      return coord !== null ? Number(coord) : null;
    },
    [bars, barStepSec],
  );

  const finalizeTool = useCallback(() => {
    if (!stayInDrawingMode && onSelectTool) {
      onSelectTool('cursor');
    }
  }, [stayInDrawingMode, onSelectTool]);

  const buildPositionEndpoints = useCallback(
    (tool: 'long_pos' | 'short_pos', p1: AnchorPoint, p2?: AnchorPoint): AnchorPoint => {
      if (p2 && Math.abs(p2.price - p1.price) > minMove * 2) {
        return {
          time: Math.max(p1.time + barStepSec * 4, p2.time),
          price: p2.price,
        };
      }
      const rangeOffset = Math.max(p1.price * 0.006, minMove * 25);
      const isLong = tool === 'long_pos';
      return {
        time: p1.time + barStepSec * 14,
        price: Number((isLong ? p1.price + rangeOffset * 2 : p1.price - rangeOffset * 2).toFixed(precision)),
      };
    },
    [barStepSec, minMove, precision],
  );

  const commitTextDraft = useCallback(() => {
    if (!textDraft || !onAddDrawing) {
      setTextDraft(null);
      return;
    }
    const clean = textDraft.value.trim();
    if (clean) {
      onAddDrawing({
        id: `drw-${Date.now()}`,
        symbol,
        tool: 'text',
        p1: { time: textDraft.time, price: textDraft.price },
        color: darkMode ? '#D1D4DC' : '#131722',
        text: clean,
      });
      finalizeTool();
    }
    setTextDraft(null);
  }, [textDraft, onAddDrawing, symbol, darkMode, finalizeTool]);

  const startEditDrawingDrag = useCallback(
    (e: React.PointerEvent<SVGElement>, d: ChartDrawing, mode: 'p1' | 'p2' | 'move') => {
      if (e.button !== 0 || drawingsLocked || replaySelecting) return;
      e.stopPropagation();
      const resolved = resolveAnchorFromClient(e.clientX, e.clientY);
      if (!resolved) return;

      setSelectedDrawingId(d.id);
      editDragRef.current = {
        drawing: d,
        mode,
        grabAnchor: resolved.anchor,
        moved: false,
      };
      setEditPreview({
        id: d.id,
        p1: d.p1,
        p2: d.p2,
        points: d.points,
      });
      try {
        canvasWrapperRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    },
    [drawingsLocked, replaySelecting, resolveAnchorFromClient],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || chartMode !== 'strategy') return;
      const resolved = resolveAnchorFromClient(e.clientX, e.clientY);
      if (!resolved) return;

      setHoverPoint({ x: resolved.x, y: resolved.y });
      setCursorAnchor(resolved.anchor);

      if (replaySelecting || activeTool === 'cursor' || activeTool === 'zoom' || drawingsLocked) {
        dragSessionRef.current = {
          startClientX: e.clientX,
          startClientY: e.clientY,
          startAnchor: resolved.anchor,
          isDragging: false,
          lastScreenX: resolved.x,
          lastScreenY: resolved.y,
        };
        return;
      }

      if (activeTool === 'brush') {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragSessionRef.current = {
          startClientX: e.clientX,
          startClientY: e.clientY,
          startAnchor: resolved.anchor,
          isDragging: true,
          lastScreenX: resolved.x,
          lastScreenY: resolved.y,
        };
        setBrushDraftPoints([resolved.anchor]);
        return;
      }

      dragSessionRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startAnchor: resolved.anchor,
        isDragging: false,
        lastScreenX: resolved.x,
        lastScreenY: resolved.y,
      };
      if (!SINGLE_CLICK_TOOLS.has(activeTool) && !pendingPoint) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    },
    [chartMode, resolveAnchorFromClient, replaySelecting, activeTool, drawingsLocked, pendingPoint],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (chartMode !== 'strategy') return;
      if (e.buttons > 0) {
        scheduleOverlaySync();
      }
      const needsLiveCursor =
        replaySelecting ||
        Boolean(editDragRef.current) ||
        Boolean(dragSessionRef.current && !drawingsLocked && activeTool !== 'cursor' && activeTool !== 'zoom') ||
        Boolean(pendingPoint && activeTool !== 'cursor' && activeTool !== 'zoom');
      if (!needsLiveCursor) return;

      const resolved = resolveAnchorFromClient(e.clientX, e.clientY);
      if (!resolved) return;

      if (replaySelecting) {
        setHoverPoint({ x: resolved.x, y: resolved.y });
      }
      if (pendingPoint || (activeTool !== 'cursor' && activeTool !== 'zoom')) {
        setCursorAnchor(resolved.anchor);
      }

      // Priority: Active handle/body drag to rectify an existing drawing
      const edit = editDragRef.current;
      if (edit && !drawingsLocked) {
        edit.moved = true;
        const { drawing, mode, grabAnchor } = edit;
        const dt = Math.round(resolved.anchor.time - grabAnchor.time);
        const dp = resolved.anchor.price - grabAnchor.price;

        if (mode === 'p1') {
          setEditPreview({
            id: drawing.id,
            p1: resolved.anchor,
            p2: drawing.p2,
            points: drawing.points,
          });
        } else if (mode === 'p2') {
          setEditPreview({
            id: drawing.id,
            p1: drawing.p1,
            p2: resolved.anchor,
            points: drawing.points,
          });
        } else {
          const shiftAnchor = (pt: AnchorPoint): AnchorPoint => ({
            time: pt.time + dt,
            price: Number((pt.price + dp).toFixed(precision)),
          });
          setEditPreview({
            id: drawing.id,
            p1: shiftAnchor(drawing.p1),
            p2: drawing.p2 ? shiftAnchor(drawing.p2) : undefined,
            points: drawing.points ? drawing.points.map(shiftAnchor) : undefined,
          });
        }
        return;
      }

      const session = dragSessionRef.current;
      if (!session || drawingsLocked || replaySelecting) return;
      if (activeTool === 'cursor' || activeTool === 'zoom') return;

      if (activeTool === 'brush' && session.isDragging) {
        const dist = Math.hypot(resolved.x - session.lastScreenX, resolved.y - session.lastScreenY);
        if (dist >= 5) {
          session.lastScreenX = resolved.x;
          session.lastScreenY = resolved.y;
          setBrushDraftPoints((prev) => [...prev, resolved.anchor]);
        }
        return;
      }

      if (!SINGLE_CLICK_TOOLS.has(activeTool) && !pendingPoint) {
        const movedPx = Math.hypot(e.clientX - session.startClientX, e.clientY - session.startClientY);
        if (movedPx > 6) {
          session.isDragging = true;
          setDragPreview({ p1: session.startAnchor, p2: resolved.anchor });
        }
      }
    },
    [chartMode, resolveAnchorFromClient, drawingsLocked, replaySelecting, activeTool, pendingPoint, precision],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || chartMode !== 'strategy') return;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      // Commit rectified drawing when dragging a handle or shape body
      const edit = editDragRef.current;
      if (edit) {
        editDragRef.current = null;
        if (edit.moved && editPreview && onUpdateDrawing) {
          onUpdateDrawing({
            ...edit.drawing,
            p1: editPreview.p1,
            p2: editPreview.p2,
            points: editPreview.points,
          });
        }
        setEditPreview(null);
        return;
      }

      const resolved = resolveAnchorFromClient(e.clientX, e.clientY);
      const session = dragSessionRef.current;
      dragSessionRef.current = null;
      setDragPreview(null);
      if (!resolved) return;

      // Priority 1: Replay start bar selection
      if (replaySelecting && onSelectReplayStartTime) {
        onSelectReplayStartTime(resolved.anchor.time);
        return;
      }

      // Priority 2: Zoom tool
      if (activeTool === 'zoom' && chartRef.current) {
        const moved = session ? Math.hypot(e.clientX - session.startClientX, e.clientY - session.startClientY) : 0;
        if (moved < 8) {
          const range = chartRef.current.timeScale().getVisibleLogicalRange();
          if (range) {
            const span = Math.max(15, range.to - range.from);
            const center = chartRef.current.timeScale().coordinateToLogical(resolved.x) ?? (range.from + range.to) / 2;
            const nextSpan = e.shiftKey ? span * 1.6 : span * 0.55;
            chartRef.current.timeScale().setVisibleLogicalRange({
              from: center - nextSpan / 2,
              to: center + nextSpan / 2,
            });
          }
        }
        return;
      }

      if (activeTool === 'cursor') {
        setSelectedDrawingId(null);
        return;
      }

      if (drawingsLocked || !onAddDrawing) return;

      // Freehand brush commit
      if (activeTool === 'brush') {
        const stroke = brushDraftPoints.length > 1 ? brushDraftPoints : [resolved.anchor];
        if (stroke.length >= 2) {
          onAddDrawing({
            id: `drw-${Date.now()}`,
            symbol,
            tool: 'brush',
            p1: stroke[0],
            p2: stroke[stroke.length - 1],
            points: stroke,
            color: getToolColor('brush', darkMode),
          });
          finalizeTool();
        }
        setBrushDraftPoints([]);
        return;
      }

      // Press-Drag-Release two-point commit
      if (session?.isDragging && !SINGLE_CLICK_TOOLS.has(activeTool)) {
        const toolKey = activeTool as Exclude<DrawingToolType, 'cursor' | 'zoom'>;
        const p2Final =
          toolKey === 'long_pos' || toolKey === 'short_pos'
            ? buildPositionEndpoints(toolKey, session.startAnchor, resolved.anchor)
            : resolved.anchor;
        onAddDrawing({
          id: `drw-${Date.now()}`,
          symbol,
          tool: toolKey,
          p1: session.startAnchor,
          p2: p2Final,
          color: getToolColor(toolKey, darkMode),
        });
        setPendingPoint(null);
        finalizeTool();
        return;
      }

      // Click interactions
      if (activeTool === 'text') {
        setTextDraft({
          time: resolved.anchor.time,
          price: resolved.anchor.price,
          x: resolved.x,
          y: resolved.y,
          value: '',
        });
        return;
      }

      if (activeTool === 'long_pos' || activeTool === 'short_pos') {
        const p2Pos = buildPositionEndpoints(activeTool, resolved.anchor);
        onAddDrawing({
          id: `drw-${Date.now()}`,
          symbol,
          tool: activeTool,
          p1: resolved.anchor,
          p2: p2Pos,
          color: getToolColor(activeTool, darkMode),
        });
        finalizeTool();
        return;
      }

      if (SINGLE_CLICK_TOOLS.has(activeTool)) {
        const toolKey = activeTool as Exclude<DrawingToolType, 'cursor' | 'zoom'>;
        onAddDrawing({
          id: `drw-${Date.now()}`,
          symbol,
          tool: toolKey,
          p1: resolved.anchor,
          color: getToolColor(toolKey, darkMode),
        });
        finalizeTool();
        return;
      }

      // Click-Move-Click two-point tools
      if (!pendingPoint) {
        setPendingPoint(resolved.anchor);
      } else {
        const toolKey = activeTool as Exclude<DrawingToolType, 'cursor' | 'zoom'>;
        onAddDrawing({
          id: `drw-${Date.now()}`,
          symbol,
          tool: toolKey,
          p1: pendingPoint,
          p2: resolved.anchor,
          color: getToolColor(toolKey, darkMode),
        });
        setPendingPoint(null);
        finalizeTool();
      }
    },
    [
      chartMode,
      editPreview,
      onUpdateDrawing,
      resolveAnchorFromClient,
      replaySelecting,
      onSelectReplayStartTime,
      activeTool,
      drawingsLocked,
      onAddDrawing,
      brushDraftPoints,
      symbol,
      darkMode,
      finalizeTool,
      buildPositionEndpoints,
      pendingPoint,
    ],
  );

  // Project saved drawings + live rubber-band draft + PA zones using exact coordinate helpers
  const projectedDrawings = useMemo(() => {
    void renderTick;
    if (chartMode !== 'strategy' || !chartRef.current || !mainSeriesRef.current) return [];
    const ms = mainSeriesRef.current;

    const mapDrawing = (orig: ChartDrawing) => {
      const d =
        editPreview && editPreview.id === orig.id
          ? {
              ...orig,
              p1: editPreview.p1,
              p2: editPreview.p2,
              points: editPreview.points,
            }
          : orig;
      const x1 = anchorTimeToX(d.p1.time);
      const y1 = ms.priceToCoordinate(d.p1.price);
      const x2 = d.p2 ? anchorTimeToX(d.p2.time) : null;
      const y2 = d.p2 ? ms.priceToCoordinate(d.p2.price) : null;
      const projectedPoints = d.points
        ? d.points
            .map((pt) => {
              const px = anchorTimeToX(pt.time);
              const py = ms.priceToCoordinate(pt.price);
              return px !== null && py !== null ? ([px, Number(py)] as const) : null;
            })
            .filter((v): v is readonly [number, number] => v !== null)
        : undefined;
      return { d, x1, y1, x2, y2, projectedPoints };
    };

    return symbolDrawings.map(mapDrawing);
  }, [symbolDrawings, editPreview, chartMode, renderTick, anchorTimeToX]);

  const projectedDraft = useMemo(() => {
    void renderTick;
    if (chartMode !== 'strategy' || !chartRef.current || !mainSeriesRef.current) return null;
    const ms = mainSeriesRef.current;

    if (activeTool === 'brush' && brushDraftPoints.length >= 2) {
      const pts = brushDraftPoints
        .map((pt) => {
          const px = anchorTimeToX(pt.time);
          const py = ms.priceToCoordinate(pt.price);
          return px !== null && py !== null ? ([px, Number(py)] as const) : null;
        })
        .filter((v): v is readonly [number, number] => v !== null);
      if (pts.length >= 2) {
        return { kind: 'brush' as const, pts };
      }
    }

    const activePair =
      dragPreview ?? (pendingPoint && cursorAnchor ? { p1: pendingPoint, p2: cursorAnchor } : null);
    if (!activePair || activeTool === 'cursor' || activeTool === 'zoom') return null;

    const x1 = anchorTimeToX(activePair.p1.time);
    const y1 = ms.priceToCoordinate(activePair.p1.price);
    const x2 = anchorTimeToX(activePair.p2.time);
    const y2 = ms.priceToCoordinate(activePair.p2.price);
    if (x1 == null || y1 == null || x2 == null || y2 == null) return null;

    return {
      kind: 'pair' as const,
      tool: activeTool as Exclude<DrawingToolType, 'cursor' | 'zoom'>,
      p1: activePair.p1,
      p2: activePair.p2,
      x1,
      y1,
      x2,
      y2,
      color: getToolColor(activeTool as Exclude<DrawingToolType, 'cursor' | 'zoom'>, darkMode),
    };
  }, [
    chartMode,
    renderTick,
    activeTool,
    brushDraftPoints,
    dragPreview,
    pendingPoint,
    cursorAnchor,
    anchorTimeToX,
    darkMode,
  ]);

  const projectedZones = useMemo(() => {
    void renderTick;
    if (chartMode !== 'strategy' || !mainSeriesRef.current || priceActionAnalysis.zones.length === 0) {
      return [];
    }
    const ms = mainSeriesRef.current;
    const totalWidth = containerRef.current?.clientWidth ?? 800;
    const totalHeight = containerRef.current?.clientHeight ?? 420;
    const rightScaleWidth = Math.max(84, chartRef.current?.priceScale('right').width() || 84);
    const plotRight = Math.max(80, totalWidth - rightScaleWidth);
    const plotBottom = Math.max(100, totalHeight - 28);
    const lastBarX = latestBar ? anchorTimeToX(latestBar.time) : null;
    const targetEndX = lastBarX !== null ? Math.max(lastBarX + 46, 120) : plotRight - 4;

    return priceActionAnalysis.zones
      .map((z) => {
        const rawX1 = anchorTimeToX(z.startTime);
        const yTop = ms.priceToCoordinate(z.topPrice);
        const yBot = ms.priceToCoordinate(z.bottomPrice);
        if (yTop == null || yBot == null) return null;
        if (rawX1 == null && !z.isHtf) return null;
        const topRaw = Math.min(yTop, yBot);
        const botRaw = Math.max(yTop, yBot);
        if (botRaw < 0 || topRaw > plotBottom) return null;
        const x1 = rawX1 == null ? 0 : rawX1;
        // Historical / invalidated / mitigated zones MUST terminate cleanly at their exact endTime!
        const rawEndX = z.endTime ? anchorTimeToX(z.endTime) : null;
        const x2 = z.endTime && rawEndX !== null ? Math.max(x1 + 14, rawEndX) : Math.max(x1 + 16, targetEndX);
        if (x2 < -100 || x1 > plotRight + 100) return null;
        const zWidth = x2 - x1;
        const height = Math.max(4, botRaw - topRaw);
        return {
          ...z,
          x: x1,
          width: zWidth,
          y: topRaw,
          height,
          inWhitespace: lastBarX !== null && x2 - lastBarX >= 36,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [chartMode, renderTick, priceActionAnalysis.zones, anchorTimeToX, latestBar]);

  // Precise horizontal structure lines connecting originating swing point to confirmed break
  const projectedStructureLines = useMemo(() => {
    void renderTick;
    if (chartMode !== 'strategy' || !mainSeriesRef.current || priceActionAnalysis.structureLines.length === 0) {
      return [];
    }
    const ms = mainSeriesRef.current;
    const totalWidth = containerRef.current?.clientWidth ?? 800;
    const rightScaleWidth = Math.max(84, chartRef.current?.priceScale('right').width() || 84);
    const plotRight = Math.max(80, totalWidth - rightScaleWidth);

    return priceActionAnalysis.structureLines
      .map((ev) => {
        const x1 = anchorTimeToX(ev.swingTime);
        const x2 = anchorTimeToX(ev.breakBarTime);
        const y = ms.priceToCoordinate(ev.levelPrice);
        if (y == null || x2 == null) return null;
        const startX = x1 == null ? Math.max(0, x2 - 90) : x1;
        if (Math.max(startX, x2) < -60 || Math.min(startX, x2) > plotRight + 60) return null;
        if (Math.abs(x2 - startX) < 6) return null;
        const isBull = ev.direction === 'bull';
        const isExternal = ev.tier === 'external' && !ev.isInternalShift;
        const tfTag = ev.timeframe !== timeframe ? `${formatTimeframeBadge(ev.timeframe)} ` : '';
        const text =
          ev.kind === 'CHOCH' && ev.isInternalShift
            ? `${tfTag}CHoCH (Int)`
            : ev.kind === 'INTERNAL_SHIFT'
              ? `${tfTag}Shift`
              : `${tfTag}${ev.kind}`;
        return {
          id: ev.id,
          x1: startX,
          x2,
          y,
          text,
          isBull,
          isExternal,
          isInternalShift: ev.isInternalShift,
          explanation: ev.explanation,
          color:
            ev.kind === 'CHOCH' || ev.kind === 'INTERNAL_SHIFT'
              ? isExternal
                ? '#7C3AED'
                : '#94A3B8'
              : ev.kind === 'MSS'
                ? '#0D9488'
                : isBull
                  ? '#059669'
                  : '#DC2626',
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [chartMode, renderTick, priceActionAnalysis.structureLines, anchorTimeToX, timeframe]);

  // Automatic TradingView Long/Short Position Tool boxes bound 1:1 to canonical backtestTrades
  const projectedTradePositions = useMemo(() => {
    void renderTick;
    if (
      chartMode !== 'strategy' ||
      !mtfLayers.executedTrades ||
      !mainSeriesRef.current ||
      backtestTrades.length === 0
    ) {
      return [];
    }
    const ms = mainSeriesRef.current;
    const totalWidth = containerRef.current?.clientWidth ?? 800;
    const rightScaleWidth = Math.max(84, chartRef.current?.priceScale('right').width() || 84);
    const plotRight = Math.max(80, totalWidth - rightScaleWidth);

    return backtestTrades
      .map((t) => {
        const x1 = anchorTimeToX(t.entryTime);
        const x2Raw = anchorTimeToX(t.exitTime);
        const yEntry = ms.priceToCoordinate(t.entryPrice);
        const ySl = ms.priceToCoordinate(t.stopLoss);
        const yTp = ms.priceToCoordinate(t.takeProfit);
        if (x1 == null || yEntry == null || ySl == null || yTp == null) return null;
        const x2 = x2Raw == null ? Math.min(plotRight - 8, x1 + 48) : Math.max(x1 + 14, x2Raw);
        if (x2 < -100 || x1 > plotRight + 100) return null;
        return {
          trade: t,
          x: x1,
          width: Math.max(18, x2 - x1),
          yEntry,
          tpTop: Math.min(yEntry, yTp),
          tpHeight: Math.max(2, Math.abs(yTp - yEntry)),
          slTop: Math.min(yEntry, ySl),
          slHeight: Math.max(2, Math.abs(ySl - yEntry)),
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [chartMode, renderTick, mtfLayers.executedTrades, backtestTrades, anchorTimeToX]);

  // Precompute session bar groups ONCE per bars/symbol/timeframe change (never per pan/zoom frame!)
  const sessionGroups = useMemo(() => {
    const isIntraday = !['1d', '1w', '1M', '3M', '6M', '12M'].includes(timeframe);
    if (
      chartMode !== 'strategy' ||
      !appearance.showSessionMarkers ||
      !isIntraday ||
      bars.length < 2
    ) {
      return [] as Array<{
        key: string;
        defId: TradingSessionId;
        label: string;
        labelColorDark: string;
        labelColorLight: string;
        fillDark: string;
        fillLight: string;
        firstIdx: number;
        lastIdx: number;
        firstTime: number;
        bars: OHLCVBar[];
      }>;
    }

    const allowWeekend = symbol.startsWith('CRYPTO:');
    // Scan up to the latest 4500 intraday bars so history stays rich while keeping initial compute under a few ms
    const startOffset = Math.max(0, bars.length - 4500);
    const sessionDefs: Array<{
      id: TradingSessionId;
      label: string;
      exchangeTimeZone: string;
      labelColorDark: string;
      labelColorLight: string;
      fillDark: string;
      fillLight: string;
    }> = [
      {
        id: 'asian',
        label: MARKET_SESSION_RULES.asian.label,
        exchangeTimeZone: MARKET_SESSION_RULES.asian.exchangeTimeZone,
        labelColorDark: '#60A5FA',
        labelColorLight: '#2563EB',
        fillDark: 'rgba(59, 130, 246, 0.24)',
        fillLight: 'rgba(59, 130, 246, 0.22)',
      },
      {
        id: 'london',
        label: MARKET_SESSION_RULES.london.label,
        exchangeTimeZone: MARKET_SESSION_RULES.london.exchangeTimeZone,
        labelColorDark: '#2DD4BF',
        labelColorLight: '#0F766E',
        fillDark: 'rgba(20, 184, 166, 0.26)',
        fillLight: 'rgba(13, 148, 136, 0.26)',
      },
      {
        id: 'new_york',
        label: MARKET_SESSION_RULES.new_york.label,
        exchangeTimeZone: MARKET_SESSION_RULES.new_york.exchangeTimeZone,
        labelColorDark: '#CBD5E1',
        labelColorLight: '#64748B',
        fillDark: 'rgba(148, 163, 184, 0.22)',
        fillLight: 'rgba(148, 163, 184, 0.20)',
      },
    ];

    const out: Array<{
      key: string;
      defId: TradingSessionId;
      label: string;
      labelColorDark: string;
      labelColorLight: string;
      fillDark: string;
      fillLight: string;
      firstIdx: number;
      lastIdx: number;
      firstTime: number;
      bars: OHLCVBar[];
    }> = [];

    for (const def of sessionDefs) {
      let group: OHLCVBar[] = [];
      let firstIdx = -1;
      let lastIdx = -1;
      let currentDay = '';

      const flush = () => {
        if (group.length >= 2) {
          out.push({
            key: `srange-${def.id}-${group[0].time}`,
            defId: def.id,
            label: def.label,
            labelColorDark: def.labelColorDark,
            labelColorLight: def.labelColorLight,
            fillDark: def.fillDark,
            fillLight: def.fillLight,
            firstIdx,
            lastIdx,
            firstTime: group[0].time,
            bars: group,
          });
        }
        group = [];
        firstIdx = -1;
        lastIdx = -1;
      };

      for (let i = startOffset; i < bars.length; i++) {
        const b = bars[i];
        if (isTimestampInSession(b.time, def.id, 'chart_box', allowWeekend)) {
          const dayKey = getZonedClockParts(b.time, def.exchangeTimeZone).dateKey;
          if (currentDay && dayKey !== currentDay) {
            flush();
          }
          currentDay = dayKey;
          if (firstIdx === -1) firstIdx = i;
          lastIdx = i;
          group.push(b);
        } else if (group.length > 0) {
          flush();
          currentDay = '';
        }
      }
      if (group.length > 0) flush();
    }

    return out;
  }, [chartMode, appearance.showSessionMarkers, timeframe, bars, symbol]);

  const sessionOverlays = useMemo(() => {
    void renderTick;
    const totalWidth = containerRef.current?.clientWidth ?? 800;
    const totalHeight = containerRef.current?.clientHeight ?? 420;
    const rightScaleWidth = Math.max(84, chartRef.current?.priceScale('right').width() || 84);
    const plotRight = Math.max(80, totalWidth - rightScaleWidth);
    const plotBottom = Math.max(100, totalHeight - 28);

    if (chartMode !== 'strategy' || !mainSeriesRef.current || !chartRef.current || sessionGroups.length === 0) {
      return {
        shapes: [] as Array<{
          key: string;
          d: string;
          centerX: number;
          labelY: number;
          width: number;
          labelColor: string;
          fill: string;
          label: string;
          tooltip: string;
        }>,
        plotRight,
        plotBottom,
      };
    }

    const ms = mainSeriesRef.current;
    let visFrom = 0;
    let visTo = bars.length;
    try {
      const vr = chartRef.current.timeScale().getVisibleLogicalRange();
      if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
        visFrom = vr.from - 4;
        visTo = vr.to + 4;
      }
    } catch {
      // fallback to full bounds check via anchorTimeToX
    }

    const shortTz = getShortTimezoneLabel(timezone);
    const shapes: Array<{
      key: string;
      d: string;
      centerX: number;
      labelY: number;
      width: number;
      labelColor: string;
      fill: string;
      label: string;
      tooltip: string;
    }> = [];

    for (const sg of sessionGroups) {
      // Instant O(1) viewport culling — skips hundreds of off-screen historical sessions!
      if (sg.lastIdx < visFrom || sg.firstIdx > visTo) continue;

      const group = sg.bars;
      const upperPts: Array<{ x: number; y: number }> = [];
      const lowerPts: Array<{ x: number; y: number }> = [];
      let runHi = -Infinity;
      let runLo = Infinity;
      let minTopY = Infinity;
      let maxBotY = -Infinity;

      for (let i = 0; i < group.length; i++) {
        const b = group[i];
        const x = anchorTimeToX(b.time);
        if (x == null) continue;
        if (b.high > runHi) runHi = b.high;
        if (b.low < runLo) runLo = b.low;
        const yHi = ms.priceToCoordinate(runHi);
        const yLo = ms.priceToCoordinate(runLo);
        if (yHi == null || yLo == null) continue;
        if (yHi < minTopY) minTopY = yHi;
        if (yLo > maxBotY) maxBotY = yLo;

        if (upperPts.length > 0) {
          const prevTop = upperPts[upperPts.length - 1].y;
          const prevBot = lowerPts[lowerPts.length - 1].y;
          if (Math.abs(yHi - prevTop) > 0.5) upperPts.push({ x, y: prevTop });
          if (Math.abs(yLo - prevBot) > 0.5) lowerPts.push({ x, y: prevBot });
        }
        upperPts.push({ x, y: yHi });
        lowerPts.push({ x, y: yLo });
      }

      if (upperPts.length >= 2 && lowerPts.length >= 2) {
        const rawLeft = upperPts[0].x;
        const rawRight = upperPts[upperPts.length - 1].x;
        const width = rawRight - rawLeft;
        const visibleLeft = Math.max(0, rawLeft);
        const visibleRight = Math.min(plotRight, rawRight);
        const visibleWidth = visibleRight - visibleLeft;

        if (width >= 10 && visibleWidth > 0 && minTopY < plotBottom && maxBotY > 0) {
          const topSegment = upperPts
            .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
            .join(' ');
          const botSegment = [...lowerPts]
            .reverse()
            .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
            .join(' ');
          const localWin = getSessionLocalWindowLabel(sg.defId, timezone, 'chart_box', sg.firstTime);
          shapes.push({
            key: sg.key,
            d: `${topSegment} ${botSegment} Z`,
            centerX: Math.max(28, Math.min(plotRight - 28, visibleLeft + visibleWidth / 2)),
            labelY: Math.max(38, Math.min(plotBottom - 8, minTopY - 6)),
            width: visibleWidth,
            labelColor: darkMode ? sg.labelColorDark : sg.labelColorLight,
            fill: darkMode ? sg.fillDark : sg.fillLight,
            label: sg.label,
            tooltip: `${sg.label} (${localWin} ${shortTz})`,
          });
        }
      }
    }

    return {
      shapes,
      plotRight,
      plotBottom,
    };
  }, [chartMode, sessionGroups, bars.length, darkMode, timezone, anchorTimeToX, renderTick]);

  const projectedBacktestLines = useMemo(() => {
    void renderTick;
    if (chartMode !== 'strategy' || !mainSeriesRef.current || backtestTrades.length === 0) {
      return [];
    }
    const ms = mainSeriesRef.current;
    const totalWidth = containerRef.current?.clientWidth ?? 800;
    const rightScaleWidth = Math.min(88, Math.max(66, chartRef.current?.priceScale('right').width() || 74));
    const plotRight = Math.max(80, totalWidth - rightScaleWidth);

    return backtestTrades
      .slice(-80)
      .map((bt) => {
        const x1 = anchorTimeToX(bt.entryTime);
        const y1 = ms.priceToCoordinate(bt.entryPrice);
        const x2 = anchorTimeToX(bt.exitTime);
        const y2 = ms.priceToCoordinate(bt.exitPrice);
        if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
        if ((x1 < -20 && x2 < -20) || (x1 > plotRight + 20 && x2 > plotRight + 20)) return null;
        return {
          id: bt.id,
          x1,
          y1,
          x2,
          y2,
          isWin: bt.pnl >= 0,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [chartMode, renderTick, backtestTrades, anchorTimeToX]);

  const activeSessionLabel = displayBar
    ? detectSessionAtTime(displayBar.time, symbol.startsWith('CRYPTO:'))
    : 'off_hours';
  const shortTicker = symbol.split(':')[1] || symbol;
  const isForexOrMetal = symbol.startsWith('FX_IDC:') || symbol.startsWith('METALS:');

  const renderProjectedShape = (
    d: ChartDrawing,
    x1: number | null,
    y1: number | null,
    x2: number | null,
    y2: number | null,
    projectedPoints?: Array<readonly [number, number]>,
    isDraft = false,
  ) => {
    const isSelected = !isDraft && selectedDrawingId === d.id;
    const editable = !isDraft && !drawingsLocked && (activeTool === 'cursor' || isSelected);
    const bodyClass = editable ? 'pointer-events-auto cursor-move' : undefined;
    const onBodyDown = (ev: React.PointerEvent<SVGElement>) => {
      if (!editable) return;
      startEditDrawingDrag(ev, d, 'move');
    };
    const renderHandle = (cx: number, cy: number, mode: 'p1' | 'p2') => {
      if (isDraft) {
        return <circle cx={cx} cy={cy} r={3.5} fill="#FFFFFF" stroke={d.color} strokeWidth={1.5} />;
      }
      return (
        <g
          onPointerDown={(ev) => {
            if (drawingsLocked) return;
            startEditDrawingDrag(ev, d, mode);
          }}
          className={drawingsLocked ? undefined : 'pointer-events-auto cursor-grab active:cursor-grabbing'}
        >
          <circle cx={cx} cy={cy} r={9} fill="transparent" />
          <circle
            cx={cx}
            cy={cy}
            r={isSelected ? 5 : 3.75}
            fill="#FFFFFF"
            stroke={isSelected ? '#2962FF' : d.color}
            strokeWidth={isSelected ? 2 : 1.5}
          />
        </g>
      );
    };

    if (d.tool === 'horizontal' && y1 != null) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={editable ? 'pointer-events-auto cursor-ns-resize' : undefined}>
          <line x1={0} y1={y1} x2="100%" y2={y1} stroke="transparent" strokeWidth={12} />
          <line
            x1={0}
            y1={y1}
            x2="100%"
            y2={y1}
            stroke={d.color}
            strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth}
            strokeDasharray="4 4"
          />
          <text x={12} y={y1 - 4} fill={d.color} fontSize="10" fontFamily="monospace">
            {fmtPrice(d.p1.price, precision)}
          </text>
        </g>
      );
    }

    if (d.tool === 'horizontal_ray' && x1 != null && y1 != null) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <line x1={x1} y1={y1} x2="100%" y2={y1} stroke="transparent" strokeWidth={12} />
          <line x1={x1} y1={y1} x2="100%" y2={y1} stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} />
          {renderHandle(x1, y1, 'p1')}
        </g>
      );
    }

    if (d.tool === 'vertical' && x1 != null) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={editable ? 'pointer-events-auto cursor-ew-resize' : undefined}>
          <line x1={x1} y1={0} x2={x1} y2="100%" stroke="transparent" strokeWidth={12} />
          <line x1={x1} y1={0} x2={x1} y2="100%" stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} strokeDasharray="4 3" />
        </g>
      );
    }

    if (d.tool === 'trendline' && x1 != null && y1 != null && x2 != null && y2 != null) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={14} />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} strokeDasharray={isDraft ? '4 3' : undefined} />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if ((d.tool === 'ray' || d.tool === 'extended') && x1 != null && y1 != null && x2 != null && y2 != null) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const extX1 = d.tool === 'extended' ? x1 - nx * 2400 : x1;
      const extY1 = d.tool === 'extended' ? y1 - ny * 2400 : y1;
      const extX2 = x2 + nx * 2400;
      const extY2 = y2 + ny * 2400;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <line x1={extX1} y1={extY1} x2={extX2} y2={extY2} stroke="transparent" strokeWidth={14} />
          <line x1={extX1} y1={extY1} x2={extX2} y2={extY2} stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} strokeDasharray={isDraft ? '4 3' : undefined} />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if (d.tool === 'channel' && x1 != null && y1 != null && x2 != null && y2 != null) {
      const offset = 36;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <polygon
            points={`${x1},${y1} ${x2},${y2} ${x2},${y2 + offset} ${x1},${y1 + offset}`}
            fill="rgba(41, 98, 255, 0.08)"
          />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} />
          <line x1={x1} y1={y1 + offset / 2} x2={x2} y2={y2 + offset / 2} stroke={d.color} strokeWidth={1} strokeDasharray="3 3" />
          <line x1={x1} y1={y1 + offset} x2={x2} y2={y2 + offset} stroke={d.color} strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth} />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if ((d.tool === 'fib' || d.tool === 'fib_ext') && x1 != null && y1 != null && x2 != null && y2 != null) {
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2, left + 90);
      const levels = d.tool === 'fib_ext' ? [0, 0.618, 1, 1.272, 1.618] : [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <rect x={left} y={Math.min(y1, y2)} width={Math.max(10, right - left)} height={Math.max(10, Math.abs(y2 - y1))} fill="transparent" />
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={d.color} strokeWidth={1} strokeDasharray="3 3" strokeOpacity={0.6} />
          {levels.map((lvl) => {
            const ly = y1 + (y2 - y1) * lvl;
            const levelPrice = d.p1.price + ((d.p2?.price ?? d.p1.price) - d.p1.price) * lvl;
            return (
              <g key={lvl}>
                <line x1={left} y1={ly} x2={right} y2={ly} stroke={d.color} strokeWidth={isSelected ? 1.5 : 1} strokeOpacity={0.85} />
                <text x={left + 4} y={ly - 3} fill={d.color} fontSize="9.5" fontFamily="monospace">
                  {lvl.toFixed(3)} ({fmtPrice(levelPrice, precision)})
                </text>
              </g>
            );
          })}
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if (d.tool === 'pattern' && x1 != null && y1 != null && x2 != null && y2 != null) {
      const mx1 = x1 + (x2 - x1) * 0.28;
      const my1 = y1 - (y2 - y1) * 0.45;
      const mx2 = x1 + (x2 - x1) * 0.54;
      const my2 = y1 + (y2 - y1) * 0.22;
      const mx3 = x1 + (x2 - x1) * 0.78;
      const my3 = y1 - (y2 - y1) * 0.2;
      const pts = [
        [x1, y1, 'X'],
        [mx1, my1, 'A'],
        [mx2, my2, 'B'],
        [mx3, my3, 'C'],
        [x2, y2, 'D'],
      ] as const;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <polyline
            points={pts.map((p) => `${p[0]},${p[1]}`).join(' ')}
            fill="rgba(126,87,194,0.08)"
            stroke={d.color}
            strokeWidth={isSelected ? 2.2 : 1.6}
          />
          {pts.map(([px, py, lbl]) => (
            <g key={lbl}>
              <circle cx={px} cy={py} r={3.5} fill="#FFFFFF" stroke={d.color} strokeWidth={1.5} />
              <text x={px} y={py - 7} textAnchor="middle" fill={d.color} fontSize="10" fontWeight="600">
                {lbl}
              </text>
            </g>
          ))}
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if ((d.tool === 'rect' || d.tool === 'date_range' || d.tool === 'price_range') && x1 != null && y1 != null && x2 != null && y2 != null) {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.max(4, Math.abs(x2 - x1));
      const height = Math.max(4, Math.abs(y2 - y1));
      const diff = (d.p2?.price ?? d.p1.price) - d.p1.price;
      const pct = d.p1.price ? (diff / d.p1.price) * 100 : 0;
      const label =
        d.tool === 'price_range'
          ? `${diff >= 0 ? '+' : ''}${fmtPrice(diff, precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
          : d.tool === 'date_range'
            ? `${Math.max(1, Math.round(Math.abs((d.p2?.time ?? d.p1.time) - d.p1.time) / 3600))}h span`
            : '';
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <rect
            x={left}
            y={top}
            width={width}
            height={height}
            fill="rgba(41, 98, 255, 0.12)"
            stroke={d.color}
            strokeWidth={isSelected ? 2 : 1.4}
          />
          {label && (
            <text x={left + width / 2} y={top + height / 2 + 4} textAnchor="middle" fill={d.color} fontSize="10" fontFamily="monospace">
              {label}
            </text>
          )}
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if (d.tool === 'circle' && x1 != null && y1 != null && x2 != null && y2 != null) {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const r = Math.max(8, Math.hypot(x2 - x1, y2 - y1) / 2);
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <circle cx={cx} cy={cy} r={r} fill="rgba(41, 98, 255, 0.1)" stroke={d.color} strokeWidth={isSelected ? 2 : 1.4} />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if (d.tool === 'brush' && projectedPoints && projectedPoints.length >= 2) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <polyline
            points={projectedPoints.map(([px, py]) => `${px},${py}`).join(' ')}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
          />
          <polyline
            points={projectedPoints.map(([px, py]) => `${px},${py}`).join(' ')}
            fill="none"
            stroke={d.color}
            strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    }

    if ((d.tool === 'path' || d.tool === 'brush') && x1 != null && y1 != null && x2 != null && y2 != null) {
      const mx = (x1 + x2) / 2;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <path
            d={`M ${x1} ${y1} L ${mx} ${y1} L ${x2} ${y2}`}
            fill="none"
            stroke={d.color}
            strokeWidth={isSelected ? strokeWidth + 1 : strokeWidth}
            strokeLinecap="round"
          />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
        </g>
      );
    }

    if (d.tool === 'ruler' && x1 != null && y1 != null && x2 != null && y2 != null) {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.max(4, Math.abs(x2 - x1));
      const height = Math.max(4, Math.abs(y2 - y1));
      const diff = (d.p2?.price ?? d.p1.price) - d.p1.price;
      const pct = d.p1.price ? (diff / d.p1.price) * 100 : 0;
      const labelText = `${diff >= 0 ? '+' : ''}${fmtPrice(diff, precision)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <rect x={left} y={top} width={width} height={height} fill="rgba(41, 98, 255, 0.14)" stroke="#2962FF" strokeWidth={1.5} />
          <line x1={(x1 + x2) / 2} y1={y1} x2={(x1 + x2) / 2} y2={y2} stroke="#2962FF" strokeWidth={1.5} />
          {renderHandle(x1, y1, 'p1')}
          {renderHandle(x2, y2, 'p2')}
          <rect x={left + width / 2 - 78} y={top + height + 6} width={156} height={22} rx={4} fill={darkMode ? '#1E222D' : '#FFFFFF'} stroke={darkMode ? '#2A2E39' : '#E0E3EB'} />
          <text x={left + width / 2} y={top + height + 21} textAnchor="middle" fill={darkMode ? '#D1D4DC' : '#131722'} fontSize="10" fontFamily="monospace">
            {labelText}
          </text>
        </g>
      );
    }

    if ((d.tool === 'long_pos' || d.tool === 'short_pos') && x1 != null && y1 != null && mainSeriesRef.current) {
      const ms = mainSeriesRef.current;
      const isLong = d.tool === 'long_pos';
      const tpPrice = d.p2?.price ?? (isLong ? d.p1.price * 1.012 : d.p1.price * 0.988);
      const explicitSl = d.points?.[0]?.price;
      const halfDelta = Math.abs(tpPrice - d.p1.price) / 2;
      const slPrice =
        typeof explicitSl === 'number' && Number.isFinite(explicitSl)
          ? explicitSl
          : isLong
            ? d.p1.price - halfDelta
            : d.p1.price + halfDelta;
      const riskDist = Math.max(1e-8, Math.abs(d.p1.price - slPrice));
      const rrVal = Math.abs(tpPrice - d.p1.price) / riskDist;
      const tpY = ms.priceToCoordinate(tpPrice) ?? (isLong ? y1 - 44 : y1 + 44);
      const slY = ms.priceToCoordinate(slPrice) ?? (isLong ? y1 + 24 : y1 - 24);
      const boxWidth = x2 != null ? Math.max(54, Math.abs(x2 - x1)) : 120;
      const boxX = x2 != null ? Math.min(x1, x2) : x1;
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <rect x={boxX} y={Math.min(y1, tpY)} width={boxWidth} height={Math.max(4, Math.abs(tpY - y1))} fill="rgba(8, 153, 129, 0.16)" stroke="#089981" strokeWidth={1} />
          <rect x={boxX} y={Math.min(y1, slY)} width={boxWidth} height={Math.max(4, Math.abs(slY - y1))} fill="rgba(242, 54, 69, 0.16)" stroke="#F23645" strokeWidth={1} />
          <line x1={boxX} y1={y1} x2={boxX + boxWidth} y2={y1} stroke={darkMode ? '#D1D4DC' : '#131722'} strokeWidth={1} />
          <text x={boxX + 6} y={y1 - 4} fill={darkMode ? '#FFFFFF' : '#131722'} fontSize="10" fontFamily="monospace">
            {isLong ? 'LONG' : 'SHORT'} @ {fmtPrice(d.p1.price, precision)} ({rrVal.toFixed(1)}R)
          </text>
          {renderHandle(x1, y1, 'p1')}
          {x2 != null && renderHandle(x2, tpY, 'p2')}
        </g>
      );
    }

    if (d.tool === 'text' && x1 != null && y1 != null) {
      return (
        <text
          key={d.id}
          x={x1}
          y={y1}
          fill={d.color}
          fontSize="12"
          fontWeight="500"
          fontFamily="Inter, sans-serif"
          onPointerDown={onBodyDown}
          className={bodyClass}
        >
          {d.text || 'Note'}
        </text>
      );
    }

    if (d.tool === 'marker' && x1 != null && y1 != null) {
      return (
        <g key={d.id} onPointerDown={onBodyDown} className={bodyClass}>
          <circle cx={x1} cy={y1} r={9} fill="rgba(245, 158, 11, 0.18)" stroke={d.color} strokeWidth={1.5} />
          <circle cx={x1} cy={y1} r={2.5} fill={d.color} />
        </g>
      );
    }

    return null;
  };

  return (
    <div className="relative w-full h-full flex flex-col bg-white dark:bg-[#131722] select-none overflow-hidden">
      {chartMode === 'strategy' ? (
        <>
          <div
            ref={canvasWrapperRef}
            className={`group/chart relative flex-1 min-h-[180px] w-full overflow-hidden touch-none ${
              replaySelecting || (activeTool !== 'cursor' && activeTool !== 'zoom')
                ? 'cursor-crosshair'
                : activeTool === 'zoom'
                  ? 'cursor-zoom-in'
                  : ''
            }`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onWheel={scheduleOverlaySync}
          >
            {/* Completely Clean Floating Chart Header (Ticker · Timeframe · Exchange · Status Only) */}
            {displayBar && (
              <div className="pointer-events-none absolute top-2 left-2.5 sm:left-3 z-20 max-w-[calc(100%-96px)] flex items-center gap-2 text-[11.5px] bg-white/88 dark:bg-[#131722]/88 px-1.5 py-0.5 rounded">
                <span className="font-semibold text-[#131722] dark:text-white truncate max-w-[180px] sm:max-w-none">
                  <span className="sm:hidden">{shortTicker}</span>
                  <span className="hidden sm:inline">{symbolDescription || symbol}</span>
                  {' · '}
                  {TIMEFRAME_SHORT_LABELS[timeframe] || timeframe.toUpperCase()}
                  <span className="hidden sm:inline text-[#787B86] font-normal">
                    {' · '}
                    {exchange || activeSessionLabel.replace('_', ' ')}
                  </span>
                </span>
                {replayActive ? (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#2962FF]/15 text-[#2962FF] font-semibold text-[10px] tracking-wide shrink-0"
                    title="Bar Replay active"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[#2962FF]" />
                    REPLAY
                  </span>
                ) : marketStatus?.state === 'CLOSED' ? (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24] font-semibold text-[10px] tracking-wide shrink-0"
                    title={`${marketStatus.reason}${marketStatus.nextChangeLabel ? ` · ${marketStatus.nextChangeLabel}` : ''}`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                    MARKET CLOSED
                  </span>
                ) : marketStatus?.state === 'PRE_MARKET' ? (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24] font-semibold text-[10px] tracking-wide shrink-0"
                    title={`${marketStatus.reason}${marketStatus.nextChangeLabel ? ` · ${marketStatus.nextChangeLabel}` : ''}`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                    PRE-MARKET
                  </span>
                ) : marketStatus?.state === 'AFTER_HOURS' ? (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24] font-semibold text-[10px] tracking-wide shrink-0"
                    title={`${marketStatus.reason}${marketStatus.nextChangeLabel ? ` · ${marketStatus.nextChangeLabel}` : ''}`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                    AFTER-HOURS
                  </span>
                ) : (
                  <span
                    className="w-2 h-2 rounded-full inline-block shrink-0 bg-[#089981]"
                    title={marketStatus ? `${marketStatus.label} Open` : 'Market Open'}
                  />
                )}
                {studyReadouts.length > 0 && (
                  <span className="hidden md:inline-flex items-center gap-2 ml-1 text-[10.5px] font-mono tabular-nums text-[#787B86] dark:text-[#9598A1]">
                    {studyReadouts.slice(0, 3).map((sr) => (
                      <span key={sr.label} style={{ color: sr.color }}>
                        {sr.label} {sr.value}
                      </span>
                    ))}
                  </span>
                )}
              </div>
            )}

            {/* Price-axis currency label neatly anchored top-right */}
            <div className="pointer-events-none absolute top-1.5 right-1.5 z-20 px-1 py-0.5 text-[10px] font-mono font-medium bg-white/95 dark:bg-[#131722]/95 border border-[#E0E3EB] dark:border-[#2A2E39] text-[#787B86] dark:text-[#9598A1] rounded-sm">
              {isForexOrMetal ? symbol.slice(-3) : 'USD'}
            </div>

            <div ref={containerRef} className="w-full h-full relative z-10" />

            {/* Synchronized SVG Layer: TradingView-Style Session Range Boxes, High-Contrast Zones, Backtest Lines, Sticky Drawings */}
            <svg className="pointer-events-none absolute inset-0 w-full h-full z-20 overflow-hidden">
              <defs>
                <clipPath id={plotClipId}>
                  <rect x={0} y={0} width={sessionOverlays.plotRight} height={sessionOverlays.plotBottom} />
                </clipPath>
              </defs>
              <g clipPath={`url(#${plotClipId})`}>
                {/* Separate Non-Overlapping Expanding Session Ranges (Asian / London / New York) */}
                {sessionOverlays.shapes.map((s) => (
                  <g key={s.key}>
                    <title>{s.tooltip}</title>
                    <path d={s.d} fill={s.fill} stroke="none" />
                    {s.width >= 34 && (
                      <text
                        x={s.centerX}
                        y={s.labelY}
                        textAnchor="middle"
                        fill={s.labelColor}
                        fontSize="10.5"
                        fontWeight="600"
                        fontFamily="Inter, sans-serif"
                      >
                        {s.label}
                      </text>
                    )}
                  </g>
                ))}

                {/* High-Contrast Supply / Demand / HTF D1 / FVG Zones clipped strictly left of the price scale & above the time axis */}
                {projectedZones.map((z) => {
                  const vs = activeStrategy?.compilerSpec?.visual_style;
                  const isBear = z.kind === 'supply' || z.kind === 'fvg_bear';
                  const isFvg = z.kind === 'fvg_bull' || z.kind === 'fvg_bear';
                  const defaultStroke = isFvg
                    ? isBear
                      ? '#D97706'
                      : '#2563EB'
                    : isBear
                      ? z.isHtf
                        ? '#9F1239'
                        : '#DC2626'
                      : z.isHtf
                        ? '#065F46'
                        : '#059669';
                  const override = getVisualStyleOverride(
                    vs,
                    isFvg
                      ? ['fvg', 'fair value gap', 'imbalance']
                      : isBear
                        ? ['supply', 'bearish ob', 'order block']
                        : ['demand', 'bullish ob', 'order block'],
                    defaultStroke,
                    z.label,
                  );
                  const strokeColor = z.isHtf ? defaultStroke : override.color;
                  const fillColor = hexToRgba(
                    strokeColor,
                    z.isHistorical ? 0.05 : z.isHtf ? 0.14 : 0.12,
                  );
                  const displayLabel = z.isHistorical
                    ? `${z.label} · ${z.state === 'fully_mitigated' ? 'MIT' : z.state === 'invalidated' ? 'INV' : 'EXP'}`
                    : z.isHtf
                      ? z.label
                      : override.label;
                  const textColor = strokeColor;
                  const labelY = Math.max(40, Math.min(sessionOverlays.plotBottom - 6, z.y + Math.min(11, Math.max(8, z.height - 2))));
                  const labelX = Math.max(z.x + 8, Math.min(sessionOverlays.plotRight - 10, z.x + z.width - 6));

                  return (
                    <g key={z.id} opacity={z.isHistorical ? 0.62 : 1}>
                      <title>
                        {`${z.label} [${z.state.toUpperCase()}] · ${z.originRule} · Mitigation: ${z.mitigationPct}% · Citation: ${z.sourceCitation}${z.invalidationReason ? ` · ${z.invalidationReason}` : ''}`}
                      </title>
                      <rect
                        x={z.x}
                        y={z.y}
                        width={z.width}
                        height={z.height}
                        fill={fillColor}
                        stroke={strokeColor}
                        strokeWidth={z.isHtf ? 1.5 : z.isHistorical ? 0.8 : 1.1}
                        strokeDasharray={z.isHistorical ? '4 3' : undefined}
                      />
                      {z.width >= 38 && (
                        <text
                          x={labelX}
                          y={labelY}
                          textAnchor="end"
                          fill={textColor}
                          fontSize="8.5"
                          fontWeight={z.isHistorical ? '500' : '700'}
                          fontFamily="monospace"
                        >
                          {displayLabel}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Precise Horizontal Market Structure Break Lines (External vs Internal hierarchy) */}
                {projectedStructureLines.map((sl) => (
                  <g key={sl.id} opacity={sl.isExternal ? 0.92 : 0.65}>
                    <title>{sl.explanation}</title>
                    <line
                      x1={sl.x1}
                      y1={sl.y}
                      x2={sl.x2}
                      y2={sl.y}
                      stroke={sl.color}
                      strokeWidth={sl.isExternal ? 1.5 : 0.95}
                      strokeDasharray={sl.isExternal ? '5 3' : '2 3'}
                    />
                    <text
                      x={(sl.x1 + sl.x2) / 2}
                      y={sl.y + (sl.isBull ? -4 : 10)}
                      textAnchor="middle"
                      fill={sl.color}
                      fontSize={sl.isExternal ? '9' : '8'}
                      fontWeight={sl.isExternal ? '700' : '600'}
                      fontFamily="monospace"
                    >
                      {sl.text}
                    </text>
                  </g>
                ))}

                {/* Automatic TradingView Long/Short Position Tool Boxes (1:1 bound to executed BacktestTrades) */}
                {projectedTradePositions.map((pos) => {
                  const t = pos.trade;
                  const isSelected = selectedBacktestTradeId === t.id;
                  return (
                    <g
                      key={`pos-${t.id}`}
                      style={{ cursor: 'pointer', pointerEvents: 'all' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedBacktestTradeId(isSelected ? null : t.id);
                      }}
                    >
                      <title>
                        {`${t.side} @ ${t.entryPrice} | SL: ${t.stopLoss} | TP: ${t.takeProfit} | Qty: ${t.quantity} | PnL: ${t.pnl >= 0 ? '+' : ''}$${t.pnl.toFixed(2)} (${t.rMultiple}R) | ${t.explanation || t.signalRule}`}
                      </title>
                      <rect
                        x={pos.x}
                        y={pos.tpTop}
                        width={pos.width}
                        height={pos.tpHeight}
                        fill="rgba(8, 153, 129, 0.16)"
                        stroke="#089981"
                        strokeWidth={isSelected ? 1.6 : 0.8}
                      />
                      <rect
                        x={pos.x}
                        y={pos.slTop}
                        width={pos.width}
                        height={pos.slHeight}
                        fill="rgba(242, 54, 69, 0.16)"
                        stroke="#F23645"
                        strokeWidth={isSelected ? 1.6 : 0.8}
                      />
                      <line
                        x1={pos.x}
                        y1={pos.yEntry}
                        x2={pos.x + pos.width}
                        y2={pos.yEntry}
                        stroke={t.side === 'LONG' ? '#089981' : '#F23645'}
                        strokeWidth={isSelected ? 1.8 : 1.1}
                      />
                    </g>
                  );
                })}
              </g>

              {/* Strategy-Driven Fibonacci Retracement Levels */}
              {strategyToolsAnalysis.fib && mainSeriesRef.current && (() => {
                const fib = strategyToolsAnalysis.fib;
                const ms = mainSeriesRef.current!;
                const xStart = anchorTimeToX(fib.startTime);
                const xEnd = anchorTimeToX(fib.endTime);
                if (xStart == null || xEnd == null) return null;
                const left = Math.max(0, Math.min(xStart, xEnd));
                const right = Math.max(left + 80, xEnd);
                const ratios = [0, 0.382, 0.5, 0.618, 0.786, 1];
                const y05 = ms.priceToCoordinate(
                  fib.isBullishRetrace
                    ? fib.highPrice - (fib.highPrice - fib.lowPrice) * 0.5
                    : fib.lowPrice + (fib.highPrice - fib.lowPrice) * 0.5,
                );
                const y0618 = ms.priceToCoordinate(
                  fib.isBullishRetrace
                    ? fib.highPrice - (fib.highPrice - fib.lowPrice) * 0.618
                    : fib.lowPrice + (fib.highPrice - fib.lowPrice) * 0.618,
                );
                return (
                  <g opacity={0.9}>
                    {y05 != null && y0618 != null && (
                      <rect
                        x={left}
                        y={Math.min(y05, y0618)}
                        width={right - left}
                        height={Math.max(4, Math.abs(y0618 - y05))}
                        fill={hexToRgba(fib.color, 0.14)}
                      />
                    )}
                    {ratios.map((r) => {
                      const price = fib.isBullishRetrace
                        ? fib.highPrice - (fib.highPrice - fib.lowPrice) * r
                        : fib.lowPrice + (fib.highPrice - fib.lowPrice) * r;
                      const ly = ms.priceToCoordinate(price);
                      if (ly == null || ly < 30) return null;
                      return (
                        <g key={`strat-fib-${r}`}>
                          <line
                            x1={left}
                            y1={ly}
                            x2={right}
                            y2={ly}
                            stroke={fib.color}
                            strokeWidth={r === 0.5 || r === 0.618 ? 1.35 : 0.9}
                            strokeOpacity={r === 0.5 || r === 0.618 ? 0.95 : 0.6}
                          />
                          <text
                            x={left + 4}
                            y={ly - 3}
                            fill={fib.color}
                            fontSize="9"
                            fontFamily="monospace"
                          >
                            Fib {r.toFixed(3)} ({fmtPrice(price, precision)})
                          </text>
                        </g>
                      );
                    })}
                  </g>
                );
              })()}

              {/* Strategy-Driven Structural Trendlines */}
              {strategyToolsAnalysis.trendlines.map((tl) => {
                if (!mainSeriesRef.current) return null;
                const x1 = anchorTimeToX(tl.t1);
                const y1 = mainSeriesRef.current.priceToCoordinate(tl.p1);
                const x2 = anchorTimeToX(tl.t2);
                const y2 = mainSeriesRef.current.priceToCoordinate(tl.p2);
                if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
                return (
                  <g key={tl.id} opacity={0.9}>
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={tl.color} strokeWidth={1.6} />
                    <text
                      x={x2 - 4}
                      y={y2 - 5}
                      textAnchor="end"
                      fill={tl.color}
                      fontSize="9"
                      fontWeight="600"
                      fontFamily="monospace"
                    >
                      {tl.label}
                    </text>
                  </g>
                );
              })}

              {/* Backtest entry -> exit trade connector lines */}
              {projectedBacktestLines.map((ln) => (
                <g key={ln.id} opacity={0.82}>
                  <line
                    x1={ln.x1}
                    y1={ln.y1}
                    x2={ln.x2}
                    y2={ln.y2}
                    stroke={ln.isWin ? '#089981' : '#F23645'}
                    strokeWidth={1.35}
                  />
                  <circle cx={ln.x1} cy={ln.y1} r={2.5} fill={ln.isWin ? '#089981' : '#F23645'} />
                  <circle cx={ln.x2} cy={ln.y2} r={2.5} fill={ln.isWin ? '#089981' : '#F23645'} />
                </g>
              ))}

              {replaySelecting && hoverPoint && (
                <g>
                  <rect x={hoverPoint.x} y={0} width="100%" height="100%" fill={darkMode ? 'rgba(19,23,34,0.45)' : 'rgba(240,243,250,0.6)'} />
                  <line x1={hoverPoint.x} y1={0} x2={hoverPoint.x} y2="100%" stroke="#2962FF" strokeWidth={2} />
                </g>
              )}

              {/* Saved Sticky Drawings */}
              {projectedDrawings.map(({ d, x1, y1, x2, y2, projectedPoints }) =>
                renderProjectedShape(d, x1, y1, x2, y2, projectedPoints, false),
              )}

              {/* Live Rubber-Band Preview while clicking or dragging */}
              {projectedDraft?.kind === 'brush' && (
                <polyline
                  points={projectedDraft.pts.map(([px, py]) => `${px},${py}`).join(' ')}
                  fill="none"
                  stroke="#2962FF"
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {projectedDraft?.kind === 'pair' &&
                renderProjectedShape(
                  {
                    id: 'draft-preview',
                    symbol,
                    tool: projectedDraft.tool,
                    p1: projectedDraft.p1,
                    p2: projectedDraft.p2,
                    color: projectedDraft.color,
                  },
                  projectedDraft.x1,
                  projectedDraft.y1,
                  projectedDraft.x2,
                  projectedDraft.y2,
                  undefined,
                  true,
                )}

              {/* First pending click anchor dot */}
              {pendingPoint && (() => {
                const px = anchorTimeToX(pendingPoint.time);
                const py = mainSeriesRef.current?.priceToCoordinate(pendingPoint.price) ?? null;
                if (px == null || py == null) return null;
                return <circle cx={px} cy={py} r={4.5} fill="#2962FF" stroke="#FFFFFF" strokeWidth={1.5} />;
              })()}
            </svg>

            {/* Inline Text Annotation Composer */}
            {textDraft && (
              <input
                type="text"
                autoFocus
                placeholder="Type label, press Enter"
                value={textDraft.value}
                onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
                onBlur={commitTextDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitTextDraft();
                  if (e.key === 'Escape') setTextDraft(null);
                }}
                style={{ left: Math.max(8, textDraft.x), top: Math.max(8, textDraft.y - 14) }}
                className="absolute z-40 rounded border border-[#2962FF] bg-white dark:bg-[#1E222D] px-2 py-1 text-xs text-[#131722] dark:text-white shadow-md outline-none"
              />
            )}

            {/* Hierarchical MTF Bias & Layer Visibility Strip */}
            {isPriceActionMode && hierarchicalAnalysis && !compact && !replayActive && (
              <div className="absolute top-11 left-3 z-30 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                <div className="bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-sm rounded px-2 py-1 flex items-center gap-1.5">
                  <span className="text-[#787B86] uppercase">
                    {formatTimeframeBadge(hierarchicalAnalysis.hierarchy.biasTimeframe)}
                  </span>
                  <span
                    className={`font-bold uppercase ${
                      hierarchicalAnalysis.biasTimeframeState.bias === 'bullish'
                        ? 'text-[#089981]'
                        : hierarchicalAnalysis.biasTimeframeState.bias === 'bearish'
                          ? 'text-[#F23645]'
                          : 'text-[#787B86]'
                    }`}
                  >
                    {hierarchicalAnalysis.biasTimeframeState.bias}
                  </span>
                  {hierarchicalAnalysis.hierarchy.isMultiTimeframe && (
                    <>
                      <span className="text-[#787B86]">·</span>
                      <span className="text-[#787B86] uppercase">
                        {formatTimeframeBadge(timeframe)}
                      </span>
                      <span
                        className={`font-semibold uppercase ${
                          hierarchicalAnalysis.alignmentStatus === 'internal_pullback'
                            ? 'text-[#F59E0B]'
                            : hierarchicalAnalysis.executionTimeframeState.bias === 'bullish'
                              ? 'text-[#089981]'
                              : hierarchicalAnalysis.executionTimeframeState.bias === 'bearish'
                                ? 'text-[#F23645]'
                                : 'text-[#787B86]'
                        }`}
                      >
                        {hierarchicalAnalysis.alignmentStatus === 'internal_pullback'
                          ? `${hierarchicalAnalysis.executionTimeframeState.bias} (Pullback)`
                          : hierarchicalAnalysis.executionTimeframeState.bias}
                      </span>
                    </>
                  )}
                </div>
                <div className="bg-white/90 dark:bg-[#1E222D]/90 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-sm rounded px-1.5 py-0.5 flex items-center gap-1">
                  {(
                    [
                      ['activeZones', 'Zones'],
                      ['historicalZones', 'Hist'],
                      ['externalStructure', 'Ext'],
                      ['internalStructure', 'Int'],
                      ['liquidityEvents', 'Liq'],
                      ['executedTrades', 'Trades'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setMtfLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                      className={`px-1.5 py-0.5 rounded transition-colors ${
                        mtfLayers[key]
                          ? 'bg-[#2962FF]/15 text-[#2962FF] font-semibold'
                          : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Selected Executed Trade Position Inspector Card */}
            {selectedBacktestTradeId && (() => {
              const t = backtestTrades.find((bt) => bt.id === selectedBacktestTradeId);
              if (!t) return null;
              return (
                <div className="absolute bottom-14 left-3 z-40 w-[300px] bg-white/98 dark:bg-[#1E222D]/98 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-lg rounded-md p-2.5 text-[11px] font-mono">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-bold ${t.side === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'}`}>
                      {t.side} · {t.exitReason.replace('_', ' ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedBacktestTradeId(null)}
                      className="text-[#787B86] hover:text-[#131722] dark:hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-[#131722] dark:text-[#D1D4DC]">
                    <span>Entry: {fmtPrice(t.entryPrice, precision)}</span>
                    <span>Exit: {fmtPrice(t.exitPrice, precision)}</span>
                    <span>SL: {fmtPrice(t.stopLoss, precision)}</span>
                    <span>TP: {fmtPrice(t.takeProfit, precision)}</span>
                    <span>Qty: {t.quantity}</span>
                    <span>Risk: ${t.riskAmount ?? 0}</span>
                    <span>R:R: {t.plannedRr ? `1:${t.plannedRr}` : '—'}</span>
                    <span className={t.pnl >= 0 ? 'text-[#089981] font-semibold' : 'text-[#F23645] font-semibold'}>
                      PnL: {t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(2)} ({t.rMultiple}R)
                    </span>
                  </div>
                  {t.explanation && (
                    <p className="mt-1.5 pt-1.5 border-t border-[#E0E3EB] dark:border-[#2A2E39] text-[10px] leading-snug text-[#787B86] font-sans">
                      {t.explanation}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* On-Chart Backtest Summary / Lifecycle Chip */}
            {backtestResult && !compact && !replayActive ? (
              <div className="absolute bottom-3 left-3 z-30 max-w-[calc(100%-160px)] bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-sm rounded-md px-2.5 py-1.5 flex items-center gap-2 text-[11px] font-mono tabular-nums">
                <span
                  className={`font-semibold ${
                    backtestResult.verdict === 'RELIABLE'
                      ? 'text-[#089981]'
                      : backtestResult.verdict === 'MODERATE'
                        ? 'text-[#F59E0B]'
                        : 'text-[#F23645]'
                  }`}
                >
                  Backtest ({backtestResult.timeframe.toUpperCase()} · $
                  {(backtestResult.configUsed?.initialCapital ?? backtestResult.initialCapital).toLocaleString()}):{' '}
                  {backtestResult.winRate}% Win
                </span>
                <span className="text-[#787B86]">·</span>
                <span className={backtestResult.totalReturnPct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                  {backtestResult.totalReturnPct >= 0 ? '+' : ''}
                  {backtestResult.totalReturnPct}%
                </span>
                <span className="text-[#787B86] hidden sm:inline">·</span>
                <span className="text-[#131722] dark:text-[#D1D4DC] hidden sm:inline">
                  PF {backtestResult.profitFactor}
                </span>
                <span className="text-[#787B86]">·</span>
                <span className="text-[#131722] dark:text-[#D1D4DC]">
                  {backtestResult.totalTrades} trades
                </span>
                {backtestResult.totalTrades === 0 && backtestResult.diagnostics?.summary && (
                  <span
                    className="text-[#F59E0B] hidden lg:inline truncate max-w-[220px]"
                    title={backtestResult.diagnostics.summary}
                  >
                    · {backtestResult.diagnostics.qualifiedZonesDetected} zones evaluated
                  </span>
                )}
                <span className="text-[#787B86] hidden md:inline">·</span>
                <span className="text-[#787B86] hidden md:inline uppercase">
                  {backtestResult.verdict.replace('_', ' ')}
                </span>
                {onDismissBacktestOverlay && (
                  <button
                    type="button"
                    onClick={onDismissBacktestOverlay}
                    title="Hide backtest overlay"
                    className="ml-0.5 p-0.5 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : (
              !compact &&
              !replayActive &&
              (backtestLifecycle === 'running' ||
                backtestLifecycle === 'loading_data' ||
                backtestLifecycle === 'blocked' ||
                backtestLifecycle === 'failed') && (
                <div className="absolute bottom-3 left-3 z-30 max-w-[calc(100%-160px)] bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-sm rounded-md px-2.5 py-1.5 flex items-center gap-2 text-[11px] font-mono">
                  <span
                    className={
                      backtestLifecycle === 'blocked' || backtestLifecycle === 'failed'
                        ? 'text-[#F23645] font-semibold'
                        : 'text-[#2962FF] font-semibold'
                    }
                  >
                    {backtestLifecycle === 'blocked'
                      ? 'Backtest Blocked:'
                      : backtestLifecycle === 'failed'
                        ? 'Backtest Failed:'
                        : 'Auto Backtest:'}
                  </span>
                  <span className="text-[#131722] dark:text-[#D1D4DC] truncate max-w-[340px]">
                    {backtestError || backtestStatusMessage || 'Updating…'}
                  </span>
                  {backtestLifecycle === 'failed' && onRetryBacktest && (
                    <button
                      type="button"
                      onClick={onRetryBacktest}
                      className="px-1.5 py-0.5 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white text-[10px] font-sans font-medium shrink-0"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )
            )}

            {/* Quick Drawing Bar */}
            {(symbolDrawings.length > 0 || selectedDrawingId) && !compact && !replayActive && (
              <div className="absolute bottom-3 right-16 z-30 bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-sm rounded-md px-2 py-1 flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setStrokeWidth((w) => (w === 2 ? 1 : 2))}
                  className="px-1.5 py-0.5 rounded font-mono text-[11px] text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]"
                  title="Toggle line thickness"
                >
                  — {strokeWidth}px
                </button>
                <button
                  type="button"
                  onClick={toggleLocked}
                  title={drawingsLocked ? 'Unlock drawings' : 'Lock drawings'}
                  className={`p-1 rounded ${drawingsLocked ? 'text-[#2962FF]' : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white'}`}
                >
                  {drawingsLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>
                {onDeleteDrawing && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = selectedDrawingId || symbolDrawings[symbolDrawings.length - 1]?.id;
                      if (targetId) {
                        onDeleteDrawing(targetId);
                        setSelectedDrawingId(null);
                      }
                      setPendingPoint(null);
                      setDragPreview(null);
                      setBrushDraftPoints([]);
                      setTextDraft(null);
                      onSelectTool?.('cursor');
                    }}
                    title={selectedDrawingId ? 'Delete selected drawing (Del)' : 'Delete last drawing'}
                    className="p-1 rounded text-[#787B86] hover:text-[#F23645]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                {onClearDrawings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClearDrawings();
                      setSelectedDrawingId(null);
                      setPendingPoint(null);
                      setDragPreview(null);
                      setBrushDraftPoints([]);
                      setTextDraft(null);
                      onSelectTool?.('cursor');
                    }}
                    className="text-[11px] text-[#787B86] hover:text-[#F23645] px-1"
                  >
                    Clear
                  </button>
                )}
              </div>
            )}

            {/* Hover Floating Chart Navigation Bar (Zoom Out, Zoom In, Back, Forward, Reset to Live) */}
            {bars.length > 0 && !replaySelecting && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                aria-label="Chart navigation controls"
                className="absolute bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 opacity-0 pointer-events-none translate-y-1 group-hover/chart:opacity-100 group-hover/chart:pointer-events-auto group-hover/chart:translate-y-0 focus-within:opacity-100 focus-within:pointer-events-auto focus-within:translate-y-0 transition-all duration-150"
              >
                <div className="flex items-center rounded-lg bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-[0_2px_8px_rgba(19,23,34,0.12)] overflow-hidden">
                  <button
                    type="button"
                    onClick={handleZoomOut}
                    title="Zoom out"
                    aria-label="Zoom out"
                    className="w-8 h-8 flex items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] transition-colors cursor-pointer"
                  >
                    <Minus className="w-4 h-4" strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    onClick={handleZoomIn}
                    title="Zoom in"
                    aria-label="Zoom in"
                    className="w-8 h-8 flex items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] border-l border-[#E0E3EB] dark:border-[#2A2E39] transition-colors cursor-pointer"
                  >
                    <Plus className="w-4 h-4" strokeWidth={2} />
                  </button>
                </div>

                <div className="flex items-center rounded-lg bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-[0_2px_8px_rgba(19,23,34,0.12)] overflow-hidden">
                  <button
                    type="button"
                    onClick={handleScrollBackward}
                    title="Scroll backward"
                    aria-label="Scroll backward"
                    className="w-8 h-8 flex items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    onClick={handleScrollForward}
                    title="Scroll forward"
                    aria-label="Scroll forward"
                    className="w-8 h-8 flex items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] border-l border-[#E0E3EB] dark:border-[#2A2E39] transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" strokeWidth={2} />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleResetToLive}
                  title="Jump to current live market price & reset chart"
                  aria-label="Jump to current live market price"
                  className="w-8 h-8 flex items-center justify-center rounded-lg bg-white/95 dark:bg-[#1E222D]/95 border border-[#E0E3EB] dark:border-[#2A2E39] shadow-[0_2px_8px_rgba(19,23,34,0.12)] text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={2} />
                </button>
              </div>
            )}

            {activeTool !== 'cursor' && !replaySelecting && (
              <div className="pointer-events-none absolute bottom-[76px] left-1/2 -translate-x-1/2 z-30 px-2.5 py-1 rounded bg-[#2962FF] text-white text-[11px] font-medium shadow-sm whitespace-nowrap">
                {activeTool === 'zoom'
                  ? 'Click chart to zoom in · Shift+Click to zoom out'
                  : activeTool === 'brush'
                    ? 'Press & drag freely on chart to sketch'
                    : pendingPoint
                      ? 'Click second point (Esc to cancel · Cursor to adjust)'
                      : `${activeTool.replace('_', ' ')} — Drag or click two points${stayInDrawingMode ? ' · Continuous' : ''}`}
              </div>
            )}
          </div>

          {/* Bottom Date Range & Clock Bar */}
          {!compact && (
            <div className="h-8 px-2 sm:px-3 border-t border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] flex items-center justify-between gap-2 text-xs shrink-0 overflow-hidden">
              <div className="min-w-0 flex-1 flex items-center gap-0.5 sm:gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(
                  [
                    ['1D', 1],
                    ['5D', 5],
                    ['2W', 14],
                    ['1M', 30],
                    ['2M', 62],
                    ['1Y', 365],
                    ['5Y', 1825],
                    ['All', 'all'],
                  ] as const
                ).map(([label, span]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => handleRangeZoom(span)}
                    className="px-1.5 sm:px-2 py-0.5 rounded text-[11px] font-medium text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] whitespace-nowrap shrink-0 transition-colors"
                  >
                    {label}
                  </button>
                ))}
                <span className="h-3.5 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-1 shrink-0" />
                <button
                  type="button"
                  onClick={() => setJumpDateOpen((v) => !v)}
                  title="Jump to Date"
                  className={`p-1 rounded shrink-0 ${
                    jumpDateOpen
                      ? 'text-[#2962FF] bg-[#2962FF]/10'
                      : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white'
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-[#131722] dark:text-[#B2B5BE] shrink-0 max-w-[46%] overflow-hidden">
                <span className="truncate whitespace-nowrap" title={liveClock}>
                  {liveClock}
                </span>
                {onOpenSettingsModal && (
                  <button
                    type="button"
                    onClick={onOpenSettingsModal}
                    title="Chart Appearance Settings"
                    className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white shrink-0"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {!compact && jumpDateOpen && (
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape') setJumpDateOpen(false);
              }}
              className="absolute bottom-10 left-3 z-50 bg-white dark:bg-[#1E222D] border border-[#E0E3EB] dark:border-[#2A2E39] rounded-md shadow-lg p-2 flex items-center gap-1.5"
            >
              <input
                type="date"
                autoFocus
                min="1998-01-01"
                max={new Date().toISOString().slice(0, 10)}
                value={jumpDateValue}
                onChange={(e) => setJumpDateValue(e.target.value)}
                className="text-[11px] font-mono px-1.5 py-1 rounded border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#131722] text-[#131722] dark:text-white outline-none focus:border-[#2962FF]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!jumpDateValue || !chartRef.current || bars.length === 0) return;
                  const targetSec = Math.floor(Date.parse(`${jumpDateValue}T00:00:00Z`) / 1000);
                  if (!Number.isFinite(targetSec)) return;
                  const halfSpan = Math.max(barStepSec * 30, 86400 * 3);
                  const from = Math.max(bars[0].time, targetSec - halfSpan);
                  const to = Math.min(bars[bars.length - 1].time, targetSec + halfSpan);
                  if (bars.length >= 2 && to > from) {
                    try {
                      chartRef.current.timeScale().setVisibleRange({
                        from: from as UTCTimestamp,
                        to: to as UTCTimestamp,
                      });
                    } catch {
                      // ignore transient empty series state
                    }
                  }
                  setJumpDateOpen(false);
                }}
                className="px-2 py-1 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white text-[11px] font-medium whitespace-nowrap"
              >
                Go
              </button>
              <button
                type="button"
                onClick={() => setJumpDateOpen(false)}
                aria-label="Close calendar"
                className="px-1.5 py-1 rounded text-[11px] text-[#787B86] hover:text-[#131722] dark:hover:text-white"
              >
                Close
              </button>
            </div>
          )}
        </>
      ) : (
        <div
          ref={widgetRef}
          className={`tradingview-widget-container flex-1 w-full ${
            compact ? 'min-h-[180px]' : 'min-h-[300px]'
          }`}
        />
      )}
    </div>
  );
}
