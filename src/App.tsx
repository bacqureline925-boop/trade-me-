import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlarmClock,
  BarChart3,
  BookOpen,
  BrainCircuit,
  Camera,
  CandlestickChart,
  Check,
  ChevronDown,
  FlaskConical,
  Lightbulb,
  LogIn,
  LogOut,
  Magnet,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  Percent,
  Plus,
  Redo2,
  Rewind,
  Ruler,
  Search,
  Settings,
  Star,
  Sun,
  Trash2,
  TrendingDown,
  TrendingUp,
  Undo2,
  Upload,
  X,
  Crosshair,
  Layers,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiChatPanel } from './components/AiChatPanel';
import { BacktesterView } from './components/BacktesterView';
import { BehaviorCoachView } from './components/BehaviorCoachView';
import { BottomTradingDock } from './components/BottomTradingDock';
import { DrawingToolbar } from './components/DrawingToolbar';
import { IndicatorsModal } from './components/IndicatorsModal';
import { KnowledgeBaseView } from './components/KnowledgeBaseView';
import { OnboardingModal } from './components/OnboardingModal';
import { ReplaySimulatorBar } from './components/ReplaySimulatorBar';
import { ReplaySummaryModal } from './components/ReplaySummaryModal';
import { RightIconRail } from './components/RightIconRail';
import { SettingsView } from './components/SettingsView';
import { SymbolSearchModal } from './components/SymbolSearchModal';
import { TradeLedgerView } from './components/TradeLedgerView';
import {
  TradingViewChart,
  type ComputedCustomStudyClient,
} from './components/TradingViewChart';
import { WatchlistAlertsDock } from './components/WatchlistAlertsDock';
import {
  auth,
  handleGoogleRedirectResult,
  signInWithGooglePopup,
  signOutUser,
} from './lib/firebase';
import { uploadFileInChunks } from './lib/chunkedUpload';
import { evaluateCausalReplaySignal } from './lib/liveReplayEngine';
import { resolveTraderTimeframeHierarchy } from './lib/marketStructureEngine';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_BEHAVIOR_PROFILE,
  DEFAULT_CHART_INDICATORS,
  DEFAULT_TRADING_SETTINGS,
  DEFAULT_WATCHLISTS,
  INITIAL_STRATEGIES,
  approveStrategyVersionInFirestore,
  closeTradeInFirestore,
  createBehaviorProposalToFirestore,
  createTradeInFirestore,
  deleteAlertFromFirestore,
  deleteKnowledgeDocFromFirestore,
  deleteStrategyFromFirestore,
  deleteWatchlistFromFirestore,
  ensureUserProfileAndSettings,
  fetchStrategyHistory,
  loadEvidenceCacheWithArtifactFromFirestore,
  loadIngestionJobWithSegmentsFromFirestore,
  loadIngestionJobsFromFirestore,
  migrateLegacyStrategyToV2,
  persistExtractedKnowledgeAtomically,
  recordStrategyAuditInFirestore,
  recordStrategyParityInFirestore,
  recordStrategyRevisionInFirestore,
  recordStrategyValidationInFirestore,
  recordTradingViewVerificationInFirestore,
  resolveBehaviorProposalInFirestore,
  saveAlertToFirestore,
  saveBacktestToFirestore,
  saveBehaviorProfileToFirestore,
  saveChatMessageToFirestore,
  saveEvidenceArtifactAndCacheToFirestore,
  saveStrategyToFirestore,
  saveUserTradingSettings,
  saveWatchlistToFirestore,
  saveWorkflowRunToFirestore,
  subscribeUserCollections,
  syncIngestionJobSegmentToFirestore,
  syncIngestionJobToFirestore,
  updateAlertStatusInFirestore,
  updateStrategyParamsInFirestore,
  updateStrategyPineInFirestore,
} from './lib/firestoreStore';
import {
  buildPendingExtractionPayload,
  clearPendingPersistenceDraft,
  loadPendingPersistenceDraft,
} from './lib/atomicPersistence';
import {
  computeExecutionRestricted,
  computeHexFingerprint,
  inferTraderNameFromStrategy,
  makeDeterministicTraderId,
  mergeLocalCacheAsFallbackOnly,
  needsLegacyMigration,
  normalizeSourceKey,
} from './lib/strategyPersistence';
import {
  computeBacktestExecutionFingerprint,
  computeIsomorphicDatasetIdentity,
  doesBacktestOverlayMatchPane,
  resolveAccountCapital,
  resolveUnifiedBacktestConfig,
  validateBacktestEligibility,
} from './lib/backtestConfig';
import {
  ALL_TIMEFRAMES,
  TIMEFRAME_GROUPS,
  TIMEFRAME_SHORT_LABELS,
  TIMEFRAME_TO_UDF_RESOLUTION,
  type AgentStageNumber,
  type BacktestLifecycleState,
  type BacktestResult,
  type BehaviorProposal,
  type ChartAppearanceConfig,
  type ChartDrawing,
  type ChartIndicatorInstance,
  type ChartLayoutMode,
  type ChartStyle,
  type ChatMessage,
  type CompiledStrategySpec,
  type CustomWatchlist,
  type DrawingToolType,
  type IndicatorOverlayData,
  type IpLocationInfo,
  type PendingExtractionPersistencePayload,
  type PersistedIngestionJobRecord,
  type KnowledgeDocument,
  type MarketAnalysisReport,
  type OHLCVBar,
  type PineCodeAuditReport,
  type PriceAlert,
  type ReplaySessionSummary,
  type ReplayTrade,
  type SessionStatusSnapshot,
  type StrategyParityReport,
  type ExternalTradingViewVerificationReport,
  type StrategyValidationReport,
  type StrategyVisualSpec,
  type Timeframe,
  type TradeRecord,
  type TraderBehaviorProfile,
  type TraderBehaviorReport,
  type TraderMethodologyProfile,
  type TraderProfile,
  type TradingSessionId,
  type TradingSettings,
  type TradingStrategy,
  type TradingViewSymbolMeta,
  type WorkflowRun,
} from './types/trading';

type WorkspaceTab = 'workspace' | 'knowledge' | 'backtester' | 'coach' | 'ledger' | 'settings';
type RightDrawerTab = 'none' | 'watchlist' | 'alerts' | 'order' | 'objects' | 'ai_chat';

interface RegionPreset {
  region: string;
  timezone: string;
  defaultSessions: TradingSessionId[];
}

interface ChartPaneConfig {
  id: string;
  symbol: string;
  timeframe: Timeframe;
}

const LOCAL_STORAGE_KEY = 'stratview_local_state_v4';
const TRADER_PROFILE_STORAGE_PREFIX = 'stratview_trader_profile_v1';
const WATCHLIST_PREFS_PREFIX = 'stratview_wl_prefs_v1';
const WL_CUSTOMIZED_PREFIX = 'stratview_wl_customized_v1';
const WORKSPACE_PREFS_PREFIX = 'stratview_workspace_v1';
const ALLOWED_MARKETS_PREFIX = 'stratview_allowed_markets_v1';
const FAV_TIMEFRAMES_PREFIX = 'stratview_fav_tfs_v1';
const STRATEGY_PINE_CACHE_KEY = 'stratview_pine_cache_v1';
const MANUAL_TZ_STORAGE_KEY = 'stratview_tz_manual_v1';

function getBrowserDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function readManualTimezoneFlag(): boolean {
  try {
    return localStorage.getItem(MANUAL_TZ_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeManualTimezoneFlag(isManual: boolean) {
  try {
    if (isManual) localStorage.setItem(MANUAL_TZ_STORAGE_KEY, '1');
    else localStorage.removeItem(MANUAL_TZ_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

const DEFAULT_FAVORITE_TIMEFRAMES: Timeframe[] = ['15m', '1h', '4h', '1d'];
const DEFAULT_PANES: ChartPaneConfig[] = [
  { id: 'pane-0', symbol: 'FX_IDC:EURUSD', timeframe: '1h' },
  { id: 'pane-1', symbol: 'CRYPTO:BTCUSD', timeframe: '1h' },
  { id: 'pane-2', symbol: 'NASDAQ:NVDA', timeframe: '1h' },
  { id: 'pane-3', symbol: 'SP:SPX', timeframe: '1h' },
];

interface StrategyPineCacheEntry {
  pineScript?: string;
  visualSpec?: StrategyVisualSpec;
  engineType?: TradingStrategy['engineType'];
  compilerSpec?: CompiledStrategySpec;
}

function readStrategyPineCache(): Record<string, StrategyPineCacheEntry> {
  try {
    const raw = localStorage.getItem(STRATEGY_PINE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StrategyPineCacheEntry>) : {};
  } catch {
    return {};
  }
}

function writeStrategyPineMeta(keys: string[], entry: StrategyPineCacheEntry): void {
  try {
    const cache = readStrategyPineCache();
    for (const key of keys) {
      if (!key) continue;
      cache[key] = { ...cache[key], ...entry };
    }
    localStorage.setItem(STRATEGY_PINE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota
  }
}

function hydrateStrategyPineMeta(s: TradingStrategy): TradingStrategy {
  const cache = readStrategyPineCache();
  const cached = cache[s.id] ?? cache[`name:${s.name}`];
  return mergeLocalCacheAsFallbackOnly(s, cached);
}

function readFavoriteTimeframes(uidKey: string): Timeframe[] {
  try {
    const raw = localStorage.getItem(`${FAV_TIMEFRAMES_PREFIX}:${uidKey}`);
    if (!raw) return DEFAULT_FAVORITE_TIMEFRAMES;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_FAVORITE_TIMEFRAMES;
    const valid = parsed.filter((tf): tf is Timeframe => ALL_TIMEFRAMES.includes(tf as Timeframe));
    return valid.length > 0 ? valid : DEFAULT_FAVORITE_TIMEFRAMES;
  } catch {
    return DEFAULT_FAVORITE_TIMEFRAMES;
  }
}

function writeFavoriteTimeframes(uidKey: string, list: Timeframe[]): void {
  try {
    localStorage.setItem(`${FAV_TIMEFRAMES_PREFIX}:${uidKey}`, JSON.stringify(list));
  } catch {
    // ignore quota
  }
}

function parseTimeframeShortcut(raw: string): Timeframe | null {
  const clean = raw.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const directMap: Record<string, Timeframe> = {
    '1': '1m',
    '1m': '1m',
    '2': '2m',
    '2m': '2m',
    '3': '3m',
    '3m': '3m',
    '5': '5m',
    '5m': '5m',
    '15': '15m',
    '15m': '15m',
    '30': '30m',
    '30m': '30m',
    '45': '45m',
    '45m': '45m',
    '60': '1h',
    '1h': '1h',
    '120': '2h',
    '2h': '2h',
    '180': '3h',
    '3h': '3h',
    '240': '4h',
    '4h': '4h',
    'd': '1d',
    '1d': '1d',
    'w': '1w',
    '1w': '1w',
    '1mo': '1M',
    '3mo': '3M',
    '6mo': '6M',
    '12mo': '12M',
    '1y': '12M',
  };
  if (clean === '1M' || clean === '3M' || clean === '6M' || clean === '12M') return clean;
  if (directMap[lower]) return directMap[lower];
  return null;
}

function readDeletedWatchlistIds(uidKey: string): string[] {
  try {
    const raw = localStorage.getItem(`${WATCHLIST_PREFS_PREFIX}:${uidKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeDeletedWatchlistIds(uidKey: string, ids: string[]): void {
  try {
    localStorage.setItem(`${WATCHLIST_PREFS_PREFIX}:${uidKey}`, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // ignore quota
  }
}

function readSavedAllowedMarkets(uidKey: string): TradingSettings['allowedMarkets'] | null {
  try {
    const raw = localStorage.getItem(`${ALLOWED_MARKETS_PREFIX}:${uidKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as TradingSettings['allowedMarkets'];
    }
    return null;
  } catch {
    return null;
  }
}

function writeSavedAllowedMarkets(uidKey: string, markets: TradingSettings['allowedMarkets']): void {
  try {
    if (Array.isArray(markets) && markets.length > 0) {
      localStorage.setItem(`${ALLOWED_MARKETS_PREFIX}:${uidKey}`, JSON.stringify(markets));
    }
  } catch {
    // ignore quota
  }
}

function isWatchlistCustomized(uidKey: string): boolean {
  try {
    return localStorage.getItem(`${WL_CUSTOMIZED_PREFIX}:${uidKey}`) === '1';
  } catch {
    return false;
  }
}

function markWatchlistCustomized(uidKey: string): void {
  try {
    localStorage.setItem(`${WL_CUSTOMIZED_PREFIX}:${uidKey}`, '1');
  } catch {
    // ignore quota
  }
}

interface WorkspacePrefsPayload {
  panes?: ChartPaneConfig[];
  activePaneIdx?: number;
  layoutMode?: ChartLayoutMode;
  activeWatchlistId?: string;
  drawings?: ChartDrawing[];
  chartStyle?: ChartStyle;
  appearance?: ChartAppearanceConfig;
  indicators?: ChartIndicatorInstance[];
  darkMode?: boolean;
  stayInDrawingMode?: boolean;
  magnetEnabled?: boolean;
  drawingsLocked?: boolean;
  drawingsHidden?: boolean;
}

function readWorkspacePrefs(uidKey: string): WorkspacePrefsPayload | null {
  try {
    const raw = localStorage.getItem(`${WORKSPACE_PREFS_PREFIX}:${uidKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspacePrefsPayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeWorkspacePrefs(uidKey: string, payload: WorkspacePrefsPayload): void {
  try {
    localStorage.setItem(`${WORKSPACE_PREFS_PREFIX}:${uidKey}`, JSON.stringify(payload));
  } catch {
    // ignore quota
  }
}

const DEFAULT_TRADER_PROFILE: TraderProfile = {
  preferredName: '',
  traderType: 'intraday',
  tradesPerDay: 3,
  targetRr: 2,
  riskPerTradePct: 1,
  fictionalCapital: 200,
  allowedMarkets: ['forex', 'crypto', 'stocks', 'futures'],
  activeSessions: ['london', 'new_york'],
  detectedLocation: null,
  onboardingCompleted: false,
  updatedAt: new Date(0).toISOString(),
};

function normalizeStrategyEngine(s: TradingStrategy): TradingStrategy {
  const text = `${s.name} ${s.methodology} ${s.description} ${s.entryRules.join(' ')}`.toLowerCase();
  const explicitlyForbidsMa =
    /\b(no|without|avoid|zero|pure|naked)\s+(?:\w+\s+){0,2}(ema|sma|moving average|ma|indicator)/i.test(
      text,
    ) || /\bpure price action\b|\bnaked chart\b/.test(text);
  const hasExplicitMaRule = /\b(\d+\s*[- ]?(?:ema|sma|wma)|ema\s*\(\d+\)|sma\s*\(\d+\)|ema crossover|moving average crossover)\b/i.test(
    text,
  );
  const isPriceActionConcept =
    /\b(price action|top[- ]?down|htf|ltf|smc|smart money|ict|order block|fair value gap|fvg|break of structure|bos|choch|change of character|liquidity sweep|supply and demand|support and resistance|support\/resistance|key level|key zone|zone|breaker|candlestick|pin bar|engulfing|market structure)\b/i.test(
      text,
    );
  if (explicitlyForbidsMa || (isPriceActionConcept && !hasExplicitMaRule)) {
    return s.engineType === 'price_action' ? s : { ...s, engineType: 'price_action' };
  }
  return s;
}

export default function App() {
  const initialGuestPrefsEarly = useMemo(() => readWorkspacePrefs('guest'), []);
  const [darkMode, setDarkMode] = useState<boolean>(() => Boolean(initialGuestPrefsEarly?.darkMode));
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('workspace');
  const [rightDrawer, setRightDrawer] = useState<RightDrawerTab>('none');
  const [headerPopover, setHeaderPopover] = useState<{
    id: 'tv' | 'tf' | 'style' | 'layout' | 'save';
    top: number;
    left: number;
    alignRight?: boolean;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const headerRef = useRef<HTMLElement | null>(null);
  const headerPopoverRef = useRef<HTMLDivElement | null>(null);
  const deletedWatchlistIdsRef = useRef<Set<string>>(new Set());
  const migratedStrategyIdsRef = useRef<Set<string>>(new Set());
  const refetchingHistoryKeysRef = useRef<Map<string, number>>(new Map());
  const workspaceHydratedUidRef = useRef<string | null>(null);
  const prevAuthUidRef = useRef<string | null>(null);

  // Auth & Firestore Readiness
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [persistenceWarning, setPersistenceWarning] = useState<PendingExtractionPersistencePayload | null>(null);
  const [retryingPersistence, setRetryingPersistence] = useState(false);
  const [, setCloudIngestionJobs] = useState<PersistedIngestionJobRecord[]>([]);

  const handleRetryPersistence = async () => {
    if (!persistenceWarning || !user?.uid || retryingPersistence) return;
    setRetryingPersistence(true);
    try {
      const saved = await persistExtractedKnowledgeAtomically(user.uid, persistenceWarning, {
        persistKnowledgeDoc: Boolean(persistenceWarning.docId),
        changeNote: `Extracted and persisted from ${persistenceWarning.docData.title}`,
      });
      migratedStrategyIdsRef.current.add(saved.strategyId);
      setActiveStrategyId(saved.strategyId);
      setPersistenceWarning(null);
      clearPendingPersistenceDraft(user.uid);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPersistenceWarning((prev) =>
        prev ? { ...prev, lastError: msg, attemptCount: (prev.attemptCount || 0) + 1 } : prev,
      );
      console.error('Retry persistence failed:', err);
    } finally {
      setRetryingPersistence(false);
    }
  };

  // Market & Supercharts State (hydrated from saved workspace prefs immediately to prevent refresh reset)
  const initialWorkspacePrefs = useMemo(() => readWorkspacePrefs('guest'), []);
  const [symbols, setSymbols] = useState<TradingViewSymbolMeta[]>([]);
  const [layoutMode, setLayoutMode] = useState<ChartLayoutMode>(() =>
    initialWorkspacePrefs?.layoutMode &&
    (['1x1', '2x1', '2x2'] as ChartLayoutMode[]).includes(initialWorkspacePrefs.layoutMode)
      ? initialWorkspacePrefs.layoutMode
      : '1x1',
  );
  const [activePaneIdx, setActivePaneIdx] = useState(() =>
    typeof initialWorkspacePrefs?.activePaneIdx === 'number' &&
    initialWorkspacePrefs.activePaneIdx >= 0 &&
    initialWorkspacePrefs.activePaneIdx < 4
      ? initialWorkspacePrefs.activePaneIdx
      : 0,
  );
  const [panes, setPanes] = useState<ChartPaneConfig[]>(() => {
    if (
      Array.isArray(initialWorkspacePrefs?.panes) &&
      initialWorkspacePrefs.panes.length === 4 &&
      initialWorkspacePrefs.panes.every((p) => typeof p?.symbol === 'string' && typeof p?.timeframe === 'string')
    ) {
      return initialWorkspacePrefs.panes;
    }
    return DEFAULT_PANES;
  });

  const activePane = panes[activePaneIdx] ?? panes[0];
  const activeSymbol = activePane.symbol;
  const timeframe = activePane.timeframe;

  const setActiveSymbol = useCallback(
    (sym: string) => {
      setPanes((prev) =>
        prev.map((p, idx) => (idx === activePaneIdx ? { ...p, symbol: sym } : p)),
      );
    },
    [activePaneIdx],
  );

  const setTimeframe = useCallback(
    (tf: Timeframe) => {
      setPanes((prev) =>
        prev.map((p, idx) => (idx === activePaneIdx ? { ...p, timeframe: tf } : p)),
      );
    },
    [activePaneIdx],
  );

  const [favoriteTimeframes, setFavoriteTimeframes] = useState<Timeframe[]>(() =>
    readFavoriteTimeframes('guest'),
  );
  const [tfSearchQuery, setTfSearchQuery] = useState('');

  const toggleFavoriteTimeframe = useCallback(
    (tf: Timeframe) => {
      setFavoriteTimeframes((prev) => {
        const exists = prev.includes(tf);
        const next = exists
          ? prev.length > 1
            ? prev.filter((item) => item !== tf)
            : prev
          : ALL_TIMEFRAMES.filter((item) => item === tf || prev.includes(item));
        writeFavoriteTimeframes(user?.uid || 'guest', next);
        return next;
      });
    },
    [user?.uid],
  );

  const pinnedTopBarTimeframes = useMemo(() => {
    const pinned = ALL_TIMEFRAMES.filter((tf) => favoriteTimeframes.includes(tf) || tf === timeframe);
    return pinned.length > 0 ? pinned : [timeframe];
  }, [favoriteTimeframes, timeframe]);

  const [barsByKey, setBarsByKey] = useState<Record<string, OHLCVBar[]>>({});
  const [overlays, setOverlays] = useState<IndicatorOverlayData | null>(null);
  const [customStudies, setCustomStudies] = useState<ComputedCustomStudyClient[]>([]);
  const [marketAnalysis, setMarketAnalysis] = useState<MarketAnalysisReport | null>(null);
  const [chartMode, setChartMode] = useState<'strategy' | 'tradingview_widget'>('strategy');
  const [chartStyle, setChartStyle] = useState<ChartStyle>(() =>
    initialWorkspacePrefs?.chartStyle &&
    (['candles', 'hollow_candles', 'line', 'area'] as ChartStyle[]).includes(
      initialWorkspacePrefs.chartStyle,
    )
      ? initialWorkspacePrefs.chartStyle
      : 'candles',
  );
  const [appearance, setAppearance] = useState<ChartAppearanceConfig>(() => {
    const saved = initialWorkspacePrefs?.appearance;
    if (!saved) return DEFAULT_APPEARANCE;
    const baseGrid = typeof saved.showGrid === 'boolean' ? saved.showGrid : true;
    return {
      ...DEFAULT_APPEARANCE,
      ...saved,
      showVertGrid: typeof saved.showVertGrid === 'boolean' ? saved.showVertGrid : baseGrid,
      showHorzGrid: typeof saved.showHorzGrid === 'boolean' ? saved.showHorzGrid : baseGrid,
    };
  });
  const [indicators, setIndicators] = useState<ChartIndicatorInstance[]>(() =>
    Array.isArray(initialWorkspacePrefs?.indicators)
      ? initialWorkspacePrefs.indicators
      : DEFAULT_CHART_INDICATORS,
  );
  const [activeTool, setActiveTool] = useState<DrawingToolType>('cursor');
  const [magnetEnabled, setMagnetEnabled] = useState<boolean>(() =>
    Boolean(initialWorkspacePrefs?.magnetEnabled),
  );
  const [stayInDrawingMode, setStayInDrawingMode] = useState<boolean>(() =>
    Boolean(initialWorkspacePrefs?.stayInDrawingMode),
  );
  const [drawingsLocked, setDrawingsLocked] = useState<boolean>(() =>
    Boolean(initialWorkspacePrefs?.drawingsLocked),
  );
  const [drawingsHidden, setDrawingsHidden] = useState<boolean>(() =>
    Boolean(initialWorkspacePrefs?.drawingsHidden),
  );
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() =>
    Array.isArray(initialWorkspacePrefs?.drawings) ? initialWorkspacePrefs.drawings : [],
  );
  const [redoDrawings, setRedoDrawings] = useState<ChartDrawing[]>([]);
  const [loadingChart, setLoadingChart] = useState(false);
  const [focusTimestamp, setFocusTimestamp] = useState<number | null>(null);
  const [currentPrices, setCurrentPrices] = useState<Record<string, number>>({});
  const [quotesBySymbol, setQuotesBySymbol] = useState<Record<string, { price: number; changePct: number }>>({});

  // Trader Onboarding & Real IP Location State
  const [traderProfile, setTraderProfile] = useState<TraderProfile>(DEFAULT_TRADER_PROFILE);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [detectingLocation, setDetectingLocation] = useState(false);

  // Bar Replay & Persistent Multi-Timeframe Practice Simulator State
  const [replayMode, setReplayMode] = useState<'idle' | 'selecting' | 'playing'>('idle');
  const [replayTime, setReplayTime] = useState<number | null>(null);
  const [replayStartTime, setReplayStartTime] = useState<number | null>(null);
  const [replayTimeframesUsed, setReplayTimeframesUsed] = useState<Timeframe[]>(['1h']);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<number>(1);
  const [replayTrades, setReplayTrades] = useState<ReplayTrade[]>([]);
  const [replayStartingCapital, setReplayStartingCapital] = useState<number>(200);
  const [replayEquity, setReplayEquity] = useState<number>(200);
  const [replaySummaryOpen, setReplaySummaryOpen] = useState(false);
  const [lastReplaySummary, setLastReplaySummary] = useState<ReplaySessionSummary | null>(null);
  const [aiReplayStatus, setAiReplayStatus] = useState<string | null>(null);
  const [aiOrderPreview, setAiOrderPreview] = useState<{
    side: 'LONG' | 'SHORT';
    stopLoss: string;
    takeProfit: string;
    riskPct: number;
    actionLabel: string;
    focusedControl?: 'buy_btn' | 'sell_btn' | 'submit_order_btn' | null;
  } | null>(null);
  const [aiFocusedControl, setAiFocusedControl] = useState<
    'replay_btn' | 'period_selector' | 'step_btn' | null
  >(null);
  const aiReplayTokenRef = useRef(0);
  const replaySpeedRef = useRef<number>(1);
  const replayPlayingRef = useRef<boolean>(false);
  const replayModeRef = useRef<'idle' | 'selecting' | 'playing'>('idle');
  replayModeRef.current = replayMode;
  const activePaneKeysRef = useRef<Set<string>>(new Set());
  activePaneKeysRef.current = new Set(panes.map((p) => `${p.symbol}:${p.timeframe}`));
  const [autoTradeEnabled, setAutoTradeEnabled] = useState<boolean>(false);
  const lastAutoTradeBarKeyRef = useRef<string>('');
  const autoEnterInFlightRef = useRef<boolean>(false);
  const autoCloseInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    replaySpeedRef.current = replaySpeed;
  }, [replaySpeed]);

  useEffect(() => {
    replayPlayingRef.current = replayPlaying;
  }, [replayPlaying]);

  // Modals & Bottom Dock (closed by default so chart keeps full TradingView height)
  const [symbolSearchOpen, setSymbolSearchOpen] = useState(false);
  const [indicatorsModalOpen, setIndicatorsModalOpen] = useState(false);
  const [indicatorsModalTab, setIndicatorsModalTab] = useState<'studies' | 'appearance'>('studies');
  const [bottomDockOpen, setBottomDockOpen] = useState(false);
  const [bottomDockTab, setBottomDockTab] = useState<'pine' | 'screener' | 'tester' | 'trading'>(
    'pine',
  );

  // Persistent Platform State (Strategies strictly empty until uploaded from PDF/book/YouTube/Pine)
  const [settings, setSettings] = useState<TradingSettings>(() => ({
    ...DEFAULT_TRADING_SETTINGS,
    timezone: getBrowserDefaultTimezone(),
    region: getBrowserDefaultTimezone(),
  }));
  const [sessionStatus, setSessionStatus] = useState<SessionStatusSnapshot | null>(null);
  const [regionPresets, setRegionPresets] = useState<RegionPreset[]>([]);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [strategies, setStrategies] = useState<TradingStrategy[]>(INITIAL_STRATEGIES);
  const [traders, setTraders] = useState<TraderMethodologyProfile[]>([]);
  const [activeStrategyId, setActiveStrategyId] = useState<string>('');
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latestBacktest, setLatestBacktest] = useState<BacktestResult | null>(null);
  const [overlayBacktestOnChart, setOverlayBacktestOnChart] = useState(false);
  const [backtestLifecycle, setBacktestLifecycle] = useState<BacktestLifecycleState>('idle');
  const [backtestStatusMessage, setBacktestStatusMessage] = useState<string | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [backtestRetryNonce, setBacktestRetryNonce] = useState(0);
  const completedBacktestCacheRef = useRef<Map<string, BacktestResult>>(new Map());
  const inFlightBacktestFpRef = useRef<string>('');
  const htfInFlightKeysRef = useRef<Set<string>>(new Set());
  const htfRetryCountRef = useRef<Map<string, number>>(new Map());
  const barsByKeyRef = useRef<Record<string, OHLCVBar[]>>({});
  barsByKeyRef.current = barsByKey;
  const defaultUnifiedCapital = useMemo(
    () => resolveAccountCapital(traderProfile).initialCapital,
    [traderProfile],
  );
  const defaultRiskPerTradePct = settings.riskPerTradePct || traderProfile.riskPerTradePct || 1;
  const [watchlists, setWatchlists] = useState<CustomWatchlist[]>(DEFAULT_WATCHLISTS);
  const [activeWatchlistId, setActiveWatchlistId] = useState<string>(DEFAULT_WATCHLISTS[0].id);
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);

  // Behavior & Multi-Agent State
  const [behaviorProfile, setBehaviorProfile] = useState<TraderBehaviorProfile>(
    DEFAULT_BEHAVIOR_PROFILE,
  );
  const [behaviorReport, setBehaviorReport] = useState<TraderBehaviorReport | null>(null);
  const [proposals, setProposals] = useState<BehaviorProposal[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [analyzingBehavior, setAnalyzingBehavior] = useState(false);

  const activeBars = useMemo(
    () => barsByKey[`${activeSymbol}:${timeframe}`] ?? [],
    [barsByKey, activeSymbol, timeframe],
  );

  // Dynamic index aligned to the timestamp anchor so switching timeframes keeps replay intact
  const replayIndex = useMemo(() => {
    if (activeBars.length === 0) return 0;
    if (replayTime === null) return activeBars.length - 1;
    let idx = 0;
    for (let i = 0; i < activeBars.length; i++) {
      if (activeBars[i].time <= replayTime) idx = i;
      else break;
    }
    return idx;
  }, [activeBars, replayTime]);

  const currentReplayBar = activeBars[replayIndex] ?? null;
  const openReplayTrade = useMemo(
    () => replayTrades.find((t) => t.status === 'OPEN') ?? null,
    [replayTrades],
  );

  // Close fixed header popovers on outside click, Escape, or resize
  useEffect(() => {
    if (!headerPopover) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        headerPopoverRef.current?.contains(target) ||
        headerRef.current?.contains(target)
      ) {
        return;
      }
      setHeaderPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHeaderPopover(null);
    };
    const onResize = () => setHeaderPopover(null);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [headerPopover]);

  // Sync dark class
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  // Fullscreen listener
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Load local preview state when signed out (respecting deleted watchlists & saved allowedMarkets)
  useEffect(() => {
    try {
      const deletedIds = new Set(readDeletedWatchlistIds('guest'));
      deletedWatchlistIdsRef.current = deletedIds;
      const savedMarkets = readSavedAllowedMarkets('guest');
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.settings || savedMarkets) {
          const loadedMarkets =
            savedMarkets ??
            (Array.isArray(parsed.settings?.allowedMarkets) && parsed.settings.allowedMarkets.length > 0
              ? parsed.settings.allowedMarkets
              : DEFAULT_TRADER_PROFILE.allowedMarkets);
          const isManualTz = readManualTimezoneFlag();
          const loadedTz = parsed.settings?.timezone;
          const resolvedTz =
            isManualTz || (loadedTz && loadedTz !== DEFAULT_TRADING_SETTINGS.timezone)
              ? loadedTz || getBrowserDefaultTimezone()
              : getBrowserDefaultTimezone();
          setSettings({
            ...DEFAULT_TRADING_SETTINGS,
            ...(parsed.settings || {}),
            timezone: resolvedTz,
            allowedMarkets: loadedMarkets,
          });
        }
        if (Array.isArray(parsed.documents)) setDocuments(parsed.documents);
        if (Array.isArray(parsed.strategies)) {
          const normalized = parsed.strategies.map((s: TradingStrategy) =>
            hydrateStrategyPineMeta(normalizeStrategyEngine(s)),
          );
          setStrategies(normalized);
          if (normalized.length > 0 && parsed.activeStrategyId) {
            setActiveStrategyId(parsed.activeStrategyId);
          }
        }
        if (Array.isArray(parsed.trades)) setTrades(parsed.trades);
        if (Array.isArray(parsed.messages)) setMessages(parsed.messages);
        if (Array.isArray(parsed.watchlists)) {
          const filtered = parsed.watchlists.filter((w: CustomWatchlist) => !deletedIds.has(w.id));
          setWatchlists(filtered);
          if (filtered.length > 0) {
            setActiveWatchlistId((prev) =>
              filtered.some((w: CustomWatchlist) => w.id === prev) ? prev : filtered[0].id,
            );
          }
        } else if (isWatchlistCustomized('guest')) {
          setWatchlists([]);
          setActiveWatchlistId('');
        } else if (deletedIds.size > 0) {
          const filteredDefaults = DEFAULT_WATCHLISTS.filter((w) => !deletedIds.has(w.id));
          setWatchlists(filteredDefaults);
          if (filteredDefaults.length > 0) setActiveWatchlistId(filteredDefaults[0].id);
        }
        if (Array.isArray(parsed.alerts)) setAlerts(parsed.alerts);
        if (Array.isArray(parsed.drawings) && parsed.drawings.length > 0) {
          setDrawings((prev) => (prev.length > 0 ? prev : parsed.drawings));
        }
        if (parsed.behaviorProfile) setBehaviorProfile(parsed.behaviorProfile);
        if (Array.isArray(parsed.proposals)) setProposals(parsed.proposals);
      } else if (savedMarkets) {
        setSettings((prev) => ({ ...prev, allowedMarkets: savedMarkets }));
      }
    } catch {
      // ignore local storage issues
    }
  }, []);

  useEffect(() => {
    if (user) return;
    try {
      localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({
          settings,
          documents,
          strategies,
          activeStrategyId,
          trades,
          messages: messages.slice(-60),
          watchlists,
          alerts,
          drawings,
          behaviorProfile,
          proposals,
        }),
      );
    } catch {
      // ignore quota
    }
  }, [
    user,
    settings,
    documents,
    strategies,
    activeStrategyId,
    trades,
    messages,
    watchlists,
    alerts,
    drawings,
    behaviorProfile,
    proposals,
  ]);

  // Hydrate & Persist per-user workspace preferences (chart style, appearance, indicators, symbols, layouts, active watchlist, drawings, drawing toggles)
  useEffect(() => {
    if (!authReady) return;
    const uidKey = user?.uid || 'guest';
    const saved = readWorkspacePrefs(uidKey);
    if (saved) {
      if (
        Array.isArray(saved.panes) &&
        saved.panes.length === 4 &&
        saved.panes.every((p) => typeof p?.symbol === 'string' && typeof p?.timeframe === 'string')
      ) {
        setPanes(saved.panes);
      }
      if (saved.layoutMode && (['1x1', '2x1', '2x2'] as ChartLayoutMode[]).includes(saved.layoutMode)) {
        setLayoutMode(saved.layoutMode);
      }
      if (typeof saved.activePaneIdx === 'number' && saved.activePaneIdx >= 0 && saved.activePaneIdx < 4) {
        setActivePaneIdx(saved.activePaneIdx);
      }
      if (typeof saved.activeWatchlistId === 'string' && saved.activeWatchlistId) {
        setActiveWatchlistId(saved.activeWatchlistId);
      }
      if (Array.isArray(saved.drawings)) {
        setDrawings(saved.drawings);
      }
      if (
        saved.chartStyle &&
        (['candles', 'hollow_candles', 'line', 'area'] as ChartStyle[]).includes(saved.chartStyle)
      ) {
        setChartStyle(saved.chartStyle);
      }
      if (saved.appearance && typeof saved.appearance === 'object') {
        const baseGrid = typeof saved.appearance.showGrid === 'boolean' ? saved.appearance.showGrid : true;
        setAppearance({
          ...DEFAULT_APPEARANCE,
          ...saved.appearance,
          showVertGrid:
            typeof saved.appearance.showVertGrid === 'boolean'
              ? saved.appearance.showVertGrid
              : baseGrid,
          showHorzGrid:
            typeof saved.appearance.showHorzGrid === 'boolean'
              ? saved.appearance.showHorzGrid
              : baseGrid,
        });
      }
      if (Array.isArray(saved.indicators)) {
        setIndicators(saved.indicators);
      }
      if (typeof saved.darkMode === 'boolean') setDarkMode(saved.darkMode);
      if (typeof saved.stayInDrawingMode === 'boolean') setStayInDrawingMode(saved.stayInDrawingMode);
      if (typeof saved.magnetEnabled === 'boolean') setMagnetEnabled(saved.magnetEnabled);
      if (typeof saved.drawingsLocked === 'boolean') setDrawingsLocked(saved.drawingsLocked);
      if (typeof saved.drawingsHidden === 'boolean') setDrawingsHidden(saved.drawingsHidden);
    }
    workspaceHydratedUidRef.current = uidKey;
  }, [authReady, user?.uid]);

  useEffect(() => {
    if (!authReady) return;
    const uidKey = user?.uid || 'guest';
    if (workspaceHydratedUidRef.current !== uidKey) return;
    writeWorkspacePrefs(uidKey, {
      panes,
      activePaneIdx,
      layoutMode,
      activeWatchlistId,
      drawings,
      chartStyle,
      appearance,
      indicators,
      darkMode,
      stayInDrawingMode,
      magnetEnabled,
      drawingsLocked,
      drawingsHidden,
    });
  }, [
    authReady,
    user?.uid,
    panes,
    activePaneIdx,
    layoutMode,
    activeWatchlistId,
    drawings,
    chartStyle,
    appearance,
    indicators,
    darkMode,
    stayInDrawingMode,
    magnetEnabled,
    drawingsLocked,
    drawingsHidden,
  ]);

  // Load Trader Profile & Favorite Timeframes (per-user UID or guest) & auto-open onboarding on first visit
  useEffect(() => {
    if (!authReady) return;
    const uidKey = user?.uid || 'guest';
    setFavoriteTimeframes(readFavoriteTimeframes(uidKey));
    const key = `${TRADER_PROFILE_STORAGE_PREFIX}:${uidKey}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<TraderProfile>;
        const merged: TraderProfile = {
          ...DEFAULT_TRADER_PROFILE,
          ...parsed,
          preferredName: parsed.preferredName || user?.displayName || '',
        };
        setTraderProfile(merged);
        setReplayStartingCapital(merged.fictionalCapital || 200);
        setReplayEquity(merged.fictionalCapital || 200);
        if (!merged.onboardingCompleted) setOnboardingOpen(true);
      } else {
        const initial: TraderProfile = {
          ...DEFAULT_TRADER_PROFILE,
          preferredName: user?.displayName || '',
        };
        setTraderProfile(initial);
        setReplayStartingCapital(initial.fictionalCapital);
        setReplayEquity(initial.fictionalCapital);
        setOnboardingOpen(true);
      }
    } catch {
      setOnboardingOpen(true);
    }
  }, [authReady, user?.uid, user?.displayName]);

  // Real-time IP Geolocation detector (browser ipwho.is FIRST so Cloud Run proxy IP is never used!)
  const detectIpLocation = useCallback(async (applyToSettings = true): Promise<IpLocationInfo | null> => {
    setDetectingLocation(true);
    try {
      let loc: IpLocationInfo | null = null;
      // 1. Direct browser lookup sees the user's actual public ISP IP
      try {
        const browserGeo = await fetch('https://ipwho.is/');
        if (browserGeo.ok) {
          const data = (await browserGeo.json()) as {
            success?: boolean;
            ip?: string;
            city?: string;
            region?: string;
            country?: string;
            country_code?: string;
            timezone?: { id?: string } | string;
            latitude?: number;
            longitude?: number;
            connection?: { isp?: string; org?: string };
          };
          if (data && data.success !== false && data.ip) {
            const tz =
              typeof data.timezone === 'string'
                ? data.timezone
                : data.timezone?.id || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
            loc = {
              ip: data.ip,
              city: data.city || '',
              region: data.region || '',
              country: data.country || '',
              countryCode: data.country_code || '',
              timezone: tz,
              latitude: typeof data.latitude === 'number' ? data.latitude : undefined,
              longitude: typeof data.longitude === 'number' ? data.longitude : undefined,
              isp: data.connection?.isp || data.connection?.org || undefined,
              source: 'client_ip',
              detectedAt: new Date().toISOString(),
            };
          }
        }
      } catch {
        // fallback below if blocked by adblocker/network
      }

      // 2. Fallback to backend header-based IP detection
      if (!loc) {
        try {
          const res = await fetch('/api/location/detect');
          if (res.ok) {
            const data = (await res.json()) as { location?: IpLocationInfo; usedFallback?: boolean };
            if (data?.location && !data.usedFallback) {
              loc = data.location;
            }
          }
        } catch {
          // fallback below
        }
      }

      // 3. Final fallback to browser Intl timezone
      if (!loc) {
        const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        loc = {
          ip: 'Unknown',
          city: '',
          region: '',
          country: '',
          countryCode: '',
          timezone: browserTz,
          source: 'browser_tz',
          detectedAt: new Date().toISOString(),
        };
      }

      setTraderProfile((prev) => {
        const next = { ...prev, detectedLocation: loc, updatedAt: new Date().toISOString() };
        try {
          localStorage.setItem(`${TRADER_PROFILE_STORAGE_PREFIX}:${user?.uid || 'guest'}`, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });

      if (applyToSettings && loc.timezone) {
        writeManualTimezoneFlag(false);
        const regionLabel = [loc.city, loc.country].filter(Boolean).join(', ') || loc.timezone;
        setSettings((prev) => ({
          ...prev,
          region: regionLabel,
          timezone: loc!.timezone,
        }));
      }

      return loc;
    } finally {
      setDetectingLocation(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    if (!authReady) return;
    if (!traderProfile.detectedLocation || traderProfile.detectedLocation.source !== 'client_ip') {
      detectIpLocation(true).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady]);

  // Firebase Auth Subscription + Redirect Fallback Result
  useEffect(() => {
    handleGoogleRedirectResult().catch((err) => {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    });
    const unsub = onAuthStateChanged(auth, async (u) => {
      const nextUid = u?.uid ?? null;
      const switchedAccount = prevAuthUidRef.current !== null && prevAuthUidRef.current !== nextUid;
      prevAuthUidRef.current = nextUid;
      setUser(u);
      setAuthReady(true);

      if (!u || switchedAccount) {
        setPersistenceWarning(null);
        setDocuments([]);
        setStrategies(INITIAL_STRATEGIES);
        setTraders([]);
        setActiveStrategyId('');
        setCloudIngestionJobs([]);
      }

      if (u) {
        setAuthError(null);
        deletedWatchlistIdsRef.current = new Set(readDeletedWatchlistIds(u.uid));
        const pendingDraft = loadPendingPersistenceDraft(u.uid);
        setPersistenceWarning(pendingDraft || null);
        loadIngestionJobsFromFirestore(u.uid)
          .then((jobs) => setCloudIngestionJobs(jobs))
          .catch(() => {});
        try {
          const loadedSettings = await ensureUserProfileAndSettings(u);
          const localMarkets = readSavedAllowedMarkets(u.uid);
          const isManualTz = readManualTimezoneFlag();
          const hasCustomLoadedTz =
            Boolean(loadedSettings.timezone) &&
            loadedSettings.timezone !== DEFAULT_TRADING_SETTINGS.timezone;
          setSettings((prev) => {
            const keepDetectedTz = !isManualTz && !hasCustomLoadedTz && Boolean(prev.timezone);
            return {
              ...loadedSettings,
              ...(localMarkets ? { allowedMarkets: localMarkets } : {}),
              ...(keepDetectedTz ? { timezone: prev.timezone, region: prev.region } : {}),
            };
          });
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : 'Failed to initialize profile.');
        }
      } else {
        deletedWatchlistIdsRef.current = new Set(readDeletedWatchlistIds('guest'));
      }
    });
    return unsub;
  }, []);

  // Auth-gated Firestore Subscriptions
  useEffect(() => {
    if (!authReady || !user?.uid) return;
    const uid = user.uid;
    deletedWatchlistIdsRef.current = new Set(readDeletedWatchlistIds(uid));
    const unsub = subscribeUserCollections(uid, {
      onSettings: (s) => {
        const localMarkets = readSavedAllowedMarkets(uid);
        const isManualTz = readManualTimezoneFlag();
        const hasCustomLoadedTz =
          Boolean(s.timezone) && s.timezone !== DEFAULT_TRADING_SETTINGS.timezone;
        setSettings((prev) => {
          const keepDetectedTz = !isManualTz && !hasCustomLoadedTz && Boolean(prev.timezone);
          return {
            ...s,
            ...(localMarkets ? { allowedMarkets: localMarkets } : {}),
            ...(keepDetectedTz ? { timezone: prev.timezone, region: prev.region } : {}),
          };
        });
      },
      onDocs: (docs) => setDocuments(docs),
      onTraders: (list) => setTraders(list),
      onStrategies: (userStrats) => {
        const normalized = userStrats.map((s) =>
          hydrateStrategyPineMeta(normalizeStrategyEngine(s)),
        );
        setStrategies(normalized);
        setActiveStrategyId((prev) =>
          normalized.some((s) => s.id === prev) ? prev : normalized[0]?.id ?? '',
        );
      },
      onTrades: (t) => setTrades(t),
      onMessages: (msgs) => {
        if (msgs.length > 0) setMessages(msgs);
      },
      onWatchlists: (lists) => {
        const deletedIds = deletedWatchlistIdsRef.current;
        if (lists.length > 0) {
          const visible = lists.filter((w) => !deletedIds.has(w.id));
          setWatchlists(visible);
          setActiveWatchlistId((prev) =>
            visible.some((w) => w.id === prev) ? prev : visible[0]?.id ?? '',
          );
        } else if (isWatchlistCustomized(uid)) {
          setWatchlists([]);
          setActiveWatchlistId('');
        } else {
          // Only seed defaults that the user has never explicitly deleted
          const seed = DEFAULT_WATCHLISTS.filter((dw) => !deletedIds.has(dw.id));
          setWatchlists(seed);
          setActiveWatchlistId((prev) =>
            seed.some((w) => w.id === prev) ? prev : seed[0]?.id ?? '',
          );
        }
      },
      onAlerts: (a) => setAlerts(a),
      onBehaviorProfile: (p) => setBehaviorProfile(p),
      onProposals: (props) => setProposals(props),
      onWorkflowRuns: (runs) => setWorkflowRuns(runs),
      onLatestBacktest: (bt) => {
        if (bt) setLatestBacktest((prev) => prev || bt);
      },
    });
    return unsub;
  }, [authReady, user?.uid]);

  // Idempotent legacy v1 -> v2 Firestore strategy migration (sequential, single-attempt per session per doc)
  useEffect(() => {
    if (!authReady || !user?.uid || strategies.length === 0) return;
    const uid = user.uid;
    const pending = strategies.filter(
      (s) => s.ownerId === uid && needsLegacyMigration(s) && !migratedStrategyIdsRef.current.has(s.id),
    );
    if (pending.length === 0) return;

    let cancelled = false;
    const cache = readStrategyPineCache();
    (async () => {
      for (const strat of pending) {
        if (cancelled) break;
        if (migratedStrategyIdsRef.current.has(strat.id)) continue;
        migratedStrategyIdsRef.current.add(strat.id);
        const cached = cache[strat.id] ?? cache[`name:${strat.name}`];
        try {
          await migrateLegacyStrategyToV2(uid, strat, cached);
        } catch (err) {
          console.warn('[Migration] Failed to migrate strategy to v2:', strat.id, err);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user?.uid, strategies]);

  // Fetch TradingView UDF Symbol Directory
  useEffect(() => {
    fetch('/api/datafeed/search?limit=50')
      .then((r) => r.json())
      .then((rows) => {
        if (Array.isArray(rows)) {
          const mapped: TradingViewSymbolMeta[] = rows.map((row) => ({
            symbol: row.symbol,
            ticker: row.ticker,
            name: row.symbol.split(':')[1] || row.symbol,
            description: row.description,
            exchange: row.exchange,
            market: row.market,
            type: row.type,
            session: '0930-1600',
            timezone: 'America/New_York',
            pricescale:
              typeof row.pricescale === 'number' && row.pricescale > 0
                ? row.pricescale
                : row.market === 'forex'
                  ? /JPY/i.test(row.symbol)
                    ? 1000
                    : 100000
                  : 100,
            minmov: typeof row.minmov === 'number' && row.minmov > 0 ? row.minmov : 1,
            supported_resolutions: ['15', '60', '240', '1D'],
            has_intraday: true,
            data_status: 'streaming',
            basePrice: 0,
          }));
          setSymbols(mapped);
        }
      })
      .catch(() => {});
  }, []);

  // Session Status Refresh
  const refreshSessionStatus = useCallback(() => {
    fetch('/api/sessions/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timezone: settings.timezone,
        region: settings.region,
        activeSessions: settings.activeSessions,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.snapshot) setSessionStatus(data.snapshot);
        if (data.presets) setRegionPresets(data.presets);
      })
      .catch(() => {});
  }, [settings.timezone, settings.region, settings.activeSessions]);

  useEffect(() => {
    refreshSessionStatus();
    const timer = setInterval(refreshSessionStatus, 60000);
    return () => clearInterval(timer);
  }, [refreshSessionStatus]);

  // Strictly scope visible assets, watchlists, and active panes to user's selected allowedMarkets
  const allowedSymbols = useMemo(() => {
    if (!settings.allowedMarkets || settings.allowedMarkets.length === 0) return symbols;
    const filtered = symbols.filter((s) => settings.allowedMarkets.includes(s.market));
    return filtered.length > 0 ? filtered : symbols;
  }, [symbols, settings.allowedMarkets]);

  const allowedSymbolSet = useMemo(
    () => new Set(allowedSymbols.map((s) => s.symbol)),
    [allowedSymbols],
  );

  const allowedWatchlists = useMemo(() => {
    if (symbols.length === 0 || !settings.allowedMarkets || settings.allowedMarkets.length === 0) {
      return watchlists;
    }
    return watchlists
      .map((wl) => ({
        ...wl,
        symbols: wl.symbols.filter((sym) => allowedSymbolSet.has(sym)),
        flaggedSymbols: wl.flaggedSymbols.filter((sym) => allowedSymbolSet.has(sym)),
      }))
      .filter((wl) => wl.symbols.length > 0);
  }, [watchlists, symbols.length, settings.allowedMarkets, allowedSymbolSet]);

  useEffect(() => {
    if (allowedWatchlists.length === 0) return;
    if (!allowedWatchlists.some((w) => w.id === activeWatchlistId)) {
      setActiveWatchlistId(allowedWatchlists[0].id);
    }
  }, [allowedWatchlists, activeWatchlistId]);

  useEffect(() => {
    if (allowedSymbols.length === 0) return;
    const fallbackSym = allowedSymbols[0].symbol;
    setPanes((prev) => {
      const needsFix = prev.some((p) => !allowedSymbolSet.has(p.symbol));
      if (!needsFix) return prev;
      return prev.map((p, idx) =>
        allowedSymbolSet.has(p.symbol)
          ? p
          : { ...p, symbol: allowedSymbols[idx % allowedSymbols.length]?.symbol || fallbackSym },
      );
    });
  }, [allowedSymbols, allowedSymbolSet]);

  const activeStrategy = useMemo(
    () => strategies.find((s) => s.id === activeStrategyId) ?? null,
    [strategies, activeStrategyId],
  );

  const syncStrategyIndicatorsToChart = useCallback((strat: TradingStrategy | null) => {
    if (!strat) {
      setIndicators((prev) => prev.filter((ind) => !ind.id.startsWith('strat-ind-')));
      return;
    }
    const exec = strat.compilerSpec?.executable_logic;
    const specIndicators = exec?.indicators ?? [];
    const condTypes = new Set([
      ...(exec?.long_conditions ?? []).map((c) => c.type),
      ...(exec?.short_conditions ?? []).map((c) => c.type),
    ]);
    const supported = new Set<ChartIndicatorInstance['type']>([
      'ema',
      'sma',
      'bb',
      'rsi',
      'macd',
      'stoch',
      'supertrend',
      'vwap',
    ]);
    const palette: Record<ChartIndicatorInstance['type'], string> = {
      ema: '#2962FF',
      sma: '#F59E0B',
      bb: '#8B5CF6',
      rsi: '#AB47BC',
      macd: '#26A69A',
      stoch: '#FF6D00',
      supertrend: '#089981',
      vwap: '#E91E63',
    };
    const mapped: ChartIndicatorInstance[] = [];
    const seen = new Set<string>();
    const addStudy = (type: ChartIndicatorInstance['type'], period: number, label?: string) => {
      const p = Math.max(2, Math.round(period));
      const key = `${type}:${p}`;
      if (seen.has(key)) return;
      seen.add(key);
      mapped.push({
        id: `strat-ind-${type}-${p}`,
        type,
        label: label || `${type.toUpperCase()}(${p})`,
        period: p,
        color: palette[type] || '#2962FF',
        visible: true,
      });
    };

    for (const spec of specIndicators) {
      const t = spec.type as ChartIndicatorInstance['type'];
      if (!supported.has(t)) continue;
      const defaultPeriod = t === 'rsi' ? 14 : t === 'bb' ? 20 : t === 'stoch' ? 14 : t === 'supertrend' ? 10 : 20;
      addStudy(t, spec.period || defaultPeriod, spec.label);
    }
    if (condTypes.has('price_above_vwap') || condTypes.has('price_below_vwap')) {
      addStudy('vwap', 20, 'VWAP');
    }
    if (condTypes.has('supertrend_bull') || condTypes.has('supertrend_bear')) {
      addStudy('supertrend', 10, 'Supertrend(10,3)');
    }
    if (
      condTypes.has('stoch_cross_up') ||
      condTypes.has('stoch_cross_down') ||
      condTypes.has('stoch_oversold') ||
      condTypes.has('stoch_overbought')
    ) {
      addStudy('stoch', 14, 'Stochastic(14)');
    }

    setIndicators((prev) => {
      const manual = prev.filter((ind) => !ind.id.startsWith('strat-ind-'));
      return [...manual, ...mapped];
    });
  }, []);

  const lastSyncedStratIdRef = useRef<string>('');
  useEffect(() => {
    if (!activeStrategyId) {
      if (lastSyncedStratIdRef.current) {
        lastSyncedStratIdRef.current = '';
        syncStrategyIndicatorsToChart(null);
      }
      return;
    }
    if (activeStrategy && lastSyncedStratIdRef.current !== activeStrategy.id) {
      lastSyncedStratIdRef.current = activeStrategy.id;
      syncStrategyIndicatorsToChart(activeStrategy);
    }
  }, [activeStrategyId, activeStrategy, syncStrategyIndicatorsToChart]);

  // Prefetch trader-specific HTF bias & setup bars without spinning on barsByKey state changes
  useEffect(() => {
    if (!activeStrategy) return;
    let cancelled = false;
    const hierarchy = resolveTraderTimeframeHierarchy(activeStrategy, timeframe);
    const needed = [hierarchy.biasTimeframe, hierarchy.setupTimeframe].filter(
      (tf): tf is Timeframe => Boolean(tf && tf !== timeframe),
    );
    const uniqueTfs = Array.from(new Set(needed));
    for (const tf of uniqueTfs) {
      const cacheKey = `${activeSymbol}:${tf}`;
      if (barsByKeyRef.current[cacheKey]?.length) continue;
      if (htfInFlightKeysRef.current.has(cacheKey)) continue;
      const attempts = htfRetryCountRef.current.get(cacheKey) || 0;
      if (attempts >= 2) continue;
      const resStr = TIMEFRAME_TO_UDF_RESOLUTION[tf];
      if (!resStr) continue;
      htfInFlightKeysRef.current.add(cacheKey);
      fetch(`/api/datafeed/history?symbol=${encodeURIComponent(activeSymbol)}&resolution=${resStr}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then((json) => {
          if (!cancelled && json.s === 'ok' && Array.isArray(json.bars) && json.bars.length > 0) {
            htfRetryCountRef.current.delete(cacheKey);
            setBarsByKey((prev) => (prev[cacheKey]?.length ? prev : { ...prev, [cacheKey]: json.bars }));
          } else {
            htfRetryCountRef.current.set(cacheKey, attempts + 1);
          }
        })
        .catch(() => {
          htfRetryCountRef.current.set(cacheKey, attempts + 1);
        })
        .finally(() => {
          htfInFlightKeysRef.current.delete(cacheKey);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [activeStrategy, activeSymbol, timeframe]);

  // Load OHLCV history for visible panes + active 2M analysis
  const visiblePanesCount = layoutMode === '1x1' ? 1 : layoutMode === '2x1' ? 2 : 4;
  const visiblePaneSpecs = panes.slice(0, visiblePanesCount);

  useEffect(() => {
    let cancelled = false;
    const resMap = TIMEFRAME_TO_UDF_RESOLUTION;

    const loadAll = async () => {
      setLoadingChart(true);
      try {
        await Promise.all(
          visiblePaneSpecs.map(async (pane) => {
            const key = `${pane.symbol}:${pane.timeframe}`;
            const histRes = await fetch(
              `/api/datafeed/history?symbol=${encodeURIComponent(pane.symbol)}&resolution=${resMap[pane.timeframe]}`,
            );
            const histJson = await histRes.json();
            if (!cancelled && histJson.s === 'ok' && Array.isArray(histJson.bars)) {
              setBarsByKey((prev) => ({ ...prev, [key]: histJson.bars }));
              const lastClose = histJson.bars[histJson.bars.length - 1]?.close;
              if (lastClose) {
                setCurrentPrices((prev) => ({ ...prev, [pane.symbol]: lastClose }));
              }
            }
          }),
        );

        // Prefetch Daily (1d) bars for active intraday symbols so HTF Supply/Demand zones persist across timeframe shifts
        const dailyKey = `${activeSymbol}:1d`;
        const dailyAttempts = htfRetryCountRef.current.get(dailyKey) || 0;
        if (
          !['1d', '1w', '1M', '3M', '6M', '12M'].includes(timeframe) &&
          !(barsByKeyRef.current[dailyKey]?.length) &&
          !htfInFlightKeysRef.current.has(dailyKey) &&
          dailyAttempts < 2
        ) {
          htfInFlightKeysRef.current.add(dailyKey);
          fetch(`/api/datafeed/history?symbol=${encodeURIComponent(activeSymbol)}&resolution=1D`)
            .then((r) => r.json())
            .then((htfJson) => {
              if (!cancelled && htfJson.s === 'ok' && Array.isArray(htfJson.bars) && htfJson.bars.length > 0) {
                setBarsByKey((prev) => ({ ...prev, [dailyKey]: htfJson.bars }));
              } else {
                htfRetryCountRef.current.set(dailyKey, dailyAttempts + 1);
              }
            })
            .catch(() => {
              htfRetryCountRef.current.set(dailyKey, dailyAttempts + 1);
            })
            .finally(() => {
              htfInFlightKeysRef.current.delete(dailyKey);
            });
        }

        const analysisRes = await fetch(
          `/api/market/analysis?symbol=${encodeURIComponent(activeSymbol)}&timeframe=${timeframe}`,
        );
        const analysisJson = await analysisRes.json();
        if (!cancelled && analysisJson.symbol) {
          setMarketAnalysis(analysisJson);
        }
      } finally {
        if (!cancelled) setLoadingChart(false);
      }
    };

    loadAll();
    const resStr = resMap[timeframe];
    const silentTimer = setInterval(() => {
      fetch(`/api/datafeed/history?symbol=${encodeURIComponent(activeSymbol)}&resolution=${resStr}`)
        .then((r) => r.json())
        .then((histJson) => {
          if (!cancelled && histJson.s === 'ok' && Array.isArray(histJson.bars)) {
            setBarsByKey((prev) => ({ ...prev, [`${activeSymbol}:${timeframe}`]: histJson.bars }));
            const lastClose = histJson.bars[histJson.bars.length - 1]?.close;
            if (lastClose) {
              setCurrentPrices((prev) => ({ ...prev, [activeSymbol]: lastClose }));
            }
          }
        })
        .catch(() => {});
    }, 30000);

    return () => {
      cancelled = true;
      clearInterval(silentTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSymbol, timeframe, layoutMode, panes[0].symbol, panes[1].symbol, panes[2].symbol, panes[3].symbol]);

  // Live 10s Watchlist & Chart Price Quote Feed (patches latest candle close in-place without chart reload!)
  const trackedSymbolsKey = useMemo(() => {
    const all = new Set<string>();
    for (const p of panes) all.add(p.symbol);
    for (const wl of watchlists) {
      for (const s of wl.symbols) all.add(s);
    }
    return Array.from(all).slice(0, 35).join(',');
  }, [watchlists, panes]);

  useEffect(() => {
    if (!trackedSymbolsKey) return;
    let cancelled = false;
    const pollQuotes = () => {
      if (document.hidden) return;
      fetch(`/api/market/quotes?symbols=${encodeURIComponent(trackedSymbolsKey)}`)
        .then((r) => r.json())
        .then((data) => {
          if (cancelled || !data?.quotes) return;
          setQuotesBySymbol(data.quotes);
          const flat: Record<string, number> = {};
          for (const [sym, q] of Object.entries(data.quotes as Record<string, { price: number }>)) {
            if (q && typeof q.price === 'number') flat[sym] = q.price;
          }
          setCurrentPrices((prev) => ({ ...prev, ...flat }));
          // Never mutate historical bar arrays while Bar Replay is active!
          if (replayModeRef.current !== 'idle') return;
          // Patch ONLY visible pane series and tighten FX/Metals spike guard so stale quotes never stretch giant wicks
          const staleKeysToRefetch: Array<{ key: string; sym: string; tf: Timeframe }> = [];
          const visibleKeys = activePaneKeysRef.current;
          setBarsByKey((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const [key, barList] of Object.entries(prev)) {
              if (!visibleKeys.has(key)) continue;
              const splitIdx = key.lastIndexOf(':');
              const sym = key.slice(0, splitIdx);
              const tf = key.slice(splitIdx + 1) as Timeframe;
              const livePrice = flat[sym];
              if (!livePrice || !barList || barList.length === 0) continue;
              const last = barList[barList.length - 1];
              if (last.close <= 0 || last.close === livePrice) continue;
              const jumpPct = Math.abs(livePrice - last.close) / last.close;
              const maxAllowedJump = sym.startsWith('FX_IDC:') || sym.startsWith('METALS:')
                ? 0.015
                : sym.startsWith('CRYPTO:')
                  ? 0.08
                  : 0.05;
              if (jumpPct > maxAllowedJump) {
                staleKeysToRefetch.push({ key, sym, tf });
                continue;
              }
              const updatedLast: OHLCVBar = {
                ...last,
                close: livePrice,
                high: Math.max(last.high, livePrice),
                low: Math.min(last.low, livePrice),
              };
              next[key] = [...barList.slice(0, -1), updatedLast];
              changed = true;
            }
            return changed ? next : prev;
          });
          for (const item of staleKeysToRefetch) {
            const lastAttempt = refetchingHistoryKeysRef.current.get(item.key) ?? 0;
            if (Date.now() - lastAttempt < 20000) continue;
            refetchingHistoryKeysRef.current.set(item.key, Date.now());
            const resCode = TIMEFRAME_TO_UDF_RESOLUTION[item.tf] ?? '60';
            fetch(`/api/datafeed/history?symbol=${encodeURIComponent(item.sym)}&resolution=${resCode}`)
              .then((r) => r.json())
              .then((histJson) => {
                if (!cancelled && histJson?.s === 'ok' && Array.isArray(histJson.bars) && histJson.bars.length > 0) {
                  setBarsByKey((prev) => ({ ...prev, [item.key]: histJson.bars }));
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    };
    pollQuotes();
    const id = setInterval(pollQuotes, 10000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [trackedSymbolsKey]);

  // Compute Strategy Overlays ONLY when a user-uploaded strategy exists & Custom Studies when added
  useEffect(() => {
    if (activeBars.length === 0) return;

    if (activeStrategy) {
      fetch('/api/market/overlays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: activeSymbol,
          timeframe,
          strategy: activeStrategy,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.overlays) setOverlays(data.overlays);
        })
        .catch(() => {});
    } else {
      setOverlays(null);
    }

    if (indicators.length > 0) {
      fetch('/api/market/indicators', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: activeSymbol,
          timeframe,
          indicators,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (Array.isArray(data.studies)) setCustomStudies(data.studies);
        })
        .catch(() => {});
    } else {
      setCustomStudies([]);
    }
  }, [activeSymbol, timeframe, activeStrategy, indicators, activeBars.length]);

  // Evaluate Price & RSI Alerts live against latest market telemetry
  useEffect(() => {
    if (!marketAnalysis) return;
    const activeForSymbol = alerts.filter(
      (a) => a.symbol === marketAnalysis.symbol && a.status === 'ACTIVE',
    );
    for (const al of activeForSymbol) {
      const triggered =
        (al.condition === 'crossing_up' && marketAnalysis.currentPrice >= al.targetValue) ||
        (al.condition === 'crossing_down' && marketAnalysis.currentPrice <= al.targetValue) ||
        (al.condition === 'rsi_overbought' && marketAnalysis.rsi14 >= al.targetValue) ||
        (al.condition === 'rsi_oversold' && marketAnalysis.rsi14 <= al.targetValue);

      if (triggered) {
        if (user?.uid) {
          updateAlertStatusInFirestore(al.id, 'TRIGGERED').catch(() => {});
        } else {
          setAlerts((prev) =>
            prev.map((item) => (item.id === al.id ? { ...item, status: 'TRIGGERED' } : item)),
          );
        }
      }
    }
  }, [marketAnalysis, alerts, user?.uid]);

  // Bar Replay Execution Engine: advance by timestamp anchor so switching timeframes keeps replay alive!
  const processReplayStep = useCallback(
    (bar: OHLCVBar | undefined) => {
      if (!bar) return;

      setReplayTrades((prev) => {
        let equityDelta = 0;
        const next = prev.map((t) => {
          if (t.status !== 'OPEN') return t;

          let hitPrice: number | null = null;
          let exitReason: ReplayTrade['exitReason'] | undefined;

          if (t.side === 'LONG') {
            if (bar.low <= t.stopLoss) {
              hitPrice = t.stopLoss;
              exitReason = 'STOP_LOSS';
            } else if (bar.high >= t.takeProfit) {
              hitPrice = t.takeProfit;
              exitReason = 'TAKE_PROFIT';
            }
          } else {
            if (bar.high >= t.stopLoss) {
              hitPrice = t.stopLoss;
              exitReason = 'STOP_LOSS';
            } else if (bar.low <= t.takeProfit) {
              hitPrice = t.takeProfit;
              exitReason = 'TAKE_PROFIT';
            }
          }

          if (hitPrice !== null && exitReason) {
            const diff = t.side === 'LONG' ? hitPrice - t.entryPrice : t.entryPrice - hitPrice;
            const pnl = Number((diff * t.quantity).toFixed(2));
            equityDelta += pnl;
            return {
              ...t,
              status: 'CLOSED' as const,
              exitTime: bar.time,
              exitPrice: hitPrice,
              pnl,
              exitReason,
            };
          }
          return t;
        });

        if (equityDelta !== 0) {
          setReplayEquity((eq) => Number((eq + equityDelta).toFixed(2)));
        }
        return next;
      });
    },
    [],
  );

  // Build accurate post-session replay summary report
  const buildAndOpenReplaySummary = useCallback(
    (finalTrades: ReplayTrade[], finalEquity: number, endBarTime: number | null) => {
      const closed = finalTrades.filter((t) => t.status === 'CLOSED');
      const wins = closed.filter((t) => t.pnl > 0);
      const losses = closed.filter((t) => t.pnl < 0);
      const breakeven = closed.filter((t) => t.pnl === 0).length;
      const grossProfit = wins.reduce((sum, t) => sum + t.pnl, 0);
      const grossLoss = Math.abs(losses.reduce((sum, t) => sum + t.pnl, 0));
      const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;
      const avgWin = wins.length > 0 ? grossProfit / wins.length : 0;
      const avgLoss = losses.length > 0 ? grossLoss / losses.length : 0;
      const avgRr = avgLoss > 0 ? avgWin / avgLoss : 0;

      // Max drawdown from realized equity curve
      let running = replayStartingCapital;
      let peak = running;
      let maxDdPct = 0;
      for (const t of closed) {
        running += t.pnl;
        if (running > peak) peak = running;
        const dd = peak > 0 ? ((peak - running) / peak) * 100 : 0;
        if (dd > maxDdPct) maxDdPct = dd;
      }

      const netPnl = Number((finalEquity - replayStartingCapital).toFixed(2));
      const netPnlPct =
        replayStartingCapital > 0
          ? Number(((netPnl / replayStartingCapital) * 100).toFixed(2))
          : 0;
      const pnls = closed.map((t) => t.pnl);
      const summary: ReplaySessionSummary = {
        id: `rs-${Date.now()}`,
        symbol: activeSymbol,
        startingCapital: replayStartingCapital,
        endingBalance: Number(finalEquity.toFixed(2)),
        netPnl,
        netPnlPct,
        totalTrades: closed.length,
        wins: wins.length,
        losses: losses.length,
        breakeven,
        winRate: closed.length > 0 ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0,
        profitFactor: Number.isFinite(profitFactor) ? Number(profitFactor.toFixed(2)) : Infinity,
        avgRr: Number(avgRr.toFixed(2)),
        maxDrawdownPct: Number(maxDdPct.toFixed(2)),
        bestTradePnl: pnls.length ? Math.max(...pnls) : 0,
        worstTradePnl: pnls.length ? Math.min(...pnls) : 0,
        timeframesUsed: replayTimeframesUsed.length ? replayTimeframesUsed : [timeframe],
        startTime: replayStartTime,
        endTime: endBarTime,
        trades: closed,
        completedAt: new Date().toISOString(),
      };
      setLastReplaySummary(summary);
      setReplaySummaryOpen(true);
    },
    [activeSymbol, replayStartingCapital, replayStartTime, replayTimeframesUsed, timeframe],
  );

  const handleFinishReplay = useCallback(() => {
    setReplayPlaying(false);
    const bar = activeBars[replayIndex] ?? activeBars[activeBars.length - 1] ?? null;
    let equityDelta = 0;
    const finalizedTrades: ReplayTrade[] = replayTrades.map((t) => {
      if (t.status !== 'OPEN' || !bar) return t;
      const diff = t.side === 'LONG' ? bar.close - t.entryPrice : t.entryPrice - bar.close;
      const pnl = Number((diff * t.quantity).toFixed(2));
      equityDelta += pnl;
      return {
        ...t,
        status: 'CLOSED' as const,
        exitTime: bar.time,
        exitPrice: bar.close,
        pnl,
        exitReason: 'SESSION_END' as const,
      };
    });
    const finalEquity = Number((replayEquity + equityDelta).toFixed(2));
    setReplayTrades(finalizedTrades);
    setReplayEquity(finalEquity);
    setReplayMode('idle');
    setReplayTime(null);
    buildAndOpenReplaySummary(finalizedTrades, finalEquity, bar?.time ?? replayTime);
  }, [activeBars, buildAndOpenReplaySummary, replayEquity, replayIndex, replayTime, replayTrades]);

  useEffect(() => {
    if (replayMode !== 'playing' || !replayPlaying || aiReplayStatus) return;
    const delayMs = Math.max(120, Math.round(1200 / Math.max(0.25, replaySpeed)));
    const timer = setInterval(() => {
      if (replayIndex >= activeBars.length - 1) {
        handleFinishReplay();
        return;
      }
      const nextBar = activeBars[replayIndex + 1];
      if (!nextBar) {
        setReplayPlaying(false);
        return;
      }
      setReplayTime(nextBar.time);
      processReplayStep(nextBar);
    }, delayMs);
    return () => clearInterval(timer);
  }, [replayMode, replayPlaying, replaySpeed, replayIndex, activeBars, processReplayStep, handleFinishReplay, aiReplayStatus]);

  // Track every timeframe the trader switches across during the SAME active replay session
  useEffect(() => {
    if (replayMode === 'playing') {
      setReplayTimeframesUsed((prev) => (prev.includes(timeframe) ? prev : [...prev, timeframe]));
    }
  }, [replayMode, timeframe]);

  // Reset replay ONLY when symbol changes — NEVER when timeframe changes!
  const prevReplaySymbolRef = useRef(activeSymbol);
  useEffect(() => {
    if (prevReplaySymbolRef.current !== activeSymbol) {
      prevReplaySymbolRef.current = activeSymbol;
      setReplayMode('idle');
      setReplayPlaying(false);
      setReplayTime(null);
      setReplayStartTime(null);
      setReplayTrades([]);
      setReplayEquity(replayStartingCapital);
    }
  }, [activeSymbol, replayStartingCapital]);

  const handleToggleReplayMode = () => {
    setActiveTab('workspace');
    setChartMode('strategy');
    if (replayMode === 'idle') {
      const cap = Math.max(10, traderProfile.fictionalCapital || replayStartingCapital || 200);
      setReplayStartingCapital(cap);
      setReplayEquity(cap);
      setReplayMode('selecting');
      setReplayPlaying(false);
      setReplayTime(null);
      setReplayStartTime(null);
      setReplayTrades([]);
      setReplayTimeframesUsed([timeframe]);
    } else {
      setReplayMode('idle');
      setReplayPlaying(false);
      setReplayTime(null);
    }
  };

  const handleSelectReplayStartTime = (barTime: number) => {
    if (activeBars.length < 5) return;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < activeBars.length; i++) {
      const dist = Math.abs(activeBars[i].time - barTime);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    const clamped = Math.min(Math.max(bestIdx, Math.min(5, activeBars.length - 2)), activeBars.length - 2);
    const chosenTime = activeBars[clamped].time;
    setReplayTime(chosenTime);
    setReplayStartTime(chosenTime);
    setReplayTimeframesUsed([timeframe]);
    setReplayMode('playing');
    setReplayPlaying(false);
    setReplayTrades([]);
    setReplayEquity(replayStartingCapital);
  };

  const handleJumpReplayPreset = (barsFromEnd: number) => {
    if (activeBars.length < 5) return;
    const targetIdx = Math.max(Math.min(10, activeBars.length - 2), activeBars.length - barsFromEnd);
    const chosenTime = activeBars[targetIdx].time;
    setReplayTime(chosenTime);
    setReplayStartTime(chosenTime);
    setReplayTimeframesUsed([timeframe]);
    setReplayMode('playing');
    setReplayPlaying(false);
    setReplayTrades([]);
    setReplayEquity(replayStartingCapital);
  };

  const handleStepForwardReplay = () => {
    if (replayIndex >= activeBars.length - 1) return;
    const nextBar = activeBars[replayIndex + 1];
    if (!nextBar) return;
    setReplayTime(nextBar.time);
    processReplayStep(nextBar);
  };

  const handlePlaceReplayOrder = (order: {
    side: 'LONG' | 'SHORT';
    stopLoss: number;
    takeProfit: number;
    riskPct: number;
  }) => {
    const bar = activeBars[replayIndex];
    if (!bar) return;
    const meta = symbols.find((s) => s.symbol === activeSymbol);
    const decimals = meta?.pricescale
      ? Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, meta.pricescale)))))
      : 4;
    const entry = bar.close;
    const stopDist = Math.max(1e-6, Math.abs(entry - order.stopLoss));
    const riskDollars = replayEquity * (order.riskPct / 100);
    const qty = Number((riskDollars / stopDist).toFixed(meta?.market === 'forex' ? 0 : 4));

    const newTrade: ReplayTrade = {
      id: `rt-${Date.now()}`,
      symbol: activeSymbol,
      side: order.side,
      entryTime: bar.time,
      entryPrice: Number(entry.toFixed(decimals)),
      stopLoss: Number(order.stopLoss.toFixed(decimals)),
      takeProfit: Number(order.takeProfit.toFixed(decimals)),
      quantity: qty,
      status: 'OPEN',
      pnl: 0,
    };
    setReplayTrades((prev) => [...prev, newTrade]);
  };

  const handleCloseOpenReplayTrade = () => {
    const bar = activeBars[replayIndex];
    if (!bar) return;
    let delta = 0;
    setReplayTrades((prev) =>
      prev.map((t) => {
        if (t.status !== 'OPEN') return t;
        const diff = t.side === 'LONG' ? bar.close - t.entryPrice : t.entryPrice - bar.close;
        const pnl = Number((diff * t.quantity).toFixed(2));
        delta += pnl;
        return {
          ...t,
          status: 'CLOSED',
          exitTime: bar.time,
          exitPrice: bar.close,
          pnl,
          exitReason: 'MANUAL',
        };
      }),
    );
    if (delta !== 0) setReplayEquity((eq) => Number((eq + delta).toFixed(2)));
  };

  const stopLiveAiReplay = useCallback(() => {
    aiReplayTokenRef.current += 1;
    setAiReplayStatus(null);
    setAiOrderPreview(null);
    setAiFocusedControl(null);
    setReplayPlaying(false);
  }, []);

  const startLiveAiReplay = useCallback(
    async (opts: {
      symbol?: string;
      timeframe?: Timeframe;
      startDate?: string;
      endDate?: string;
      plannedTrades?: import('./types/trading').BacktestTrade[];
    }) => {
      const token = aiReplayTokenRef.current + 1;
      aiReplayTokenRef.current = token;
      const alive = () => aiReplayTokenRef.current === token;
      const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const waitWithPaceAndPause = async (multiplier = 1) => {
        while (alive() && !replayPlayingRef.current) {
          await pause(120);
        }
        if (!alive()) return;
        let elapsed = 0;
        while (alive()) {
          while (alive() && !replayPlayingRef.current) {
            await pause(120);
          }
          if (!alive()) return;
          const targetMs = Math.max(
            45,
            Math.round((1200 / Math.max(0.25, replaySpeedRef.current)) * multiplier),
          );
          if (elapsed >= targetMs) break;
          const slice = Math.min(60, targetMs - elapsed);
          await pause(slice);
          elapsed += slice;
        }
      };

      const targetSym = opts.symbol || activeSymbol;
      const targetTf = opts.timeframe || timeframe;

      setActiveTab('workspace');
      setChartMode('strategy');
      setOverlayBacktestOnChart(false);
      // Prevent the symbol-switch effect from cancelling this AI replay
      prevReplaySymbolRef.current = targetSym;
      if (targetSym !== activeSymbol) setActiveSymbol(targetSym);
      if (targetTf !== timeframe) setTimeframe(targetTf);

      // Step 1: Visibly highlight and press the real top-bar Replay button
      setAiFocusedControl('replay_btn');
      setAiReplayStatus(`AI selecting Replay on ${targetSym} (${targetTf.toUpperCase()})`);
      await pause(550);
      if (!alive()) return;

      // Load full real historical bars for this symbol/timeframe and store into barsByKey
      const cacheKey = `${targetSym}:${targetTf}`;
      let replayBars: OHLCVBar[] = barsByKey[cacheKey] ?? [];
      if (replayBars.length < 40) {
        try {
          const resParam =
            targetTf === '1m'
              ? '1'
              : targetTf === '5m'
                ? '5'
                : targetTf === '15m'
                  ? '15'
                  : targetTf === '30m'
                    ? '30'
                    : targetTf === '1h'
                      ? '60'
                      : targetTf === '4h'
                        ? '240'
                        : targetTf === '1d'
                          ? '1D'
                          : targetTf === '1w'
                            ? '1W'
                            : targetTf;
          const res = await fetch(
            `/api/datafeed/history?symbol=${encodeURIComponent(targetSym)}&resolution=${encodeURIComponent(resParam)}`,
          );
          const json = (await res.json()) as {
            s?: string;
            bars?: OHLCVBar[];
            t?: number[];
            o?: number[];
            h?: number[];
            l?: number[];
            c?: number[];
            v?: number[];
          };
          if (Array.isArray(json.bars) && json.bars.length > 0) {
            replayBars = json.bars;
          } else if (json.s === 'ok' && json.t && json.o && json.h && json.l && json.c) {
            replayBars = json.t.map((t, i) => ({
              time: t,
              open: json.o![i],
              high: json.h![i],
              low: json.l![i],
              close: json.c![i],
              volume: json.v?.[i] ?? 0,
            }));
          }
          if (replayBars.length >= 40) {
            setBarsByKey((prev) => ({ ...prev, [cacheKey]: replayBars }));
          }
        } catch {
          // fall back to activeBars below
        }
      }
      if (!alive()) return;
      if (replayBars.length < 40) replayBars = activeBars;
      if (replayBars.length < 35) {
        setAiFocusedControl(null);
        setAiReplayStatus(null);
        return;
      }

      // Allow symbol/timeframe switch effect to settle before starting Replay state
      await pause(250);
      if (!alive()) return;

      const cap = Math.max(100, traderProfile.fictionalCapital || 10000);
      setReplayStartingCapital(cap);
      setReplayEquity(cap);
      setReplayTrades([]);
      setReplayTimeframesUsed([targetTf]);
      setReplayPlaying(false);

      // Step 2: Open Bar Replay period selector and visibly choose the start date/time
      setReplayMode('selecting');
      setAiFocusedControl('period_selector');

      const findNearestBarIdx = (targetSec: number, minIdx = 30, maxIdx = replayBars.length - 2) => {
        let best = Math.min(Math.max(minIdx, 30), maxIdx);
        let bestDist = Infinity;
        for (let i = minIdx; i <= maxIdx; i++) {
          const d = Math.abs(replayBars[i].time - targetSec);
          if (d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
        return best;
      };

      const plannedList = (opts.plannedTrades || []).filter(
        (t) => t.entryTime >= replayBars[0].time && t.entryTime <= replayBars[replayBars.length - 1].time,
      );
      const plannedEntryIdxs = plannedList.map((t) => findNearestBarIdx(t.entryTime, 30, replayBars.length - 2));

      let startIdx = Math.max(32, replayBars.length - 140);
      let endIdx = replayBars.length - 1;

      if (opts.startDate) {
        const targetSec = Math.floor(Date.parse(`${opts.startDate}T00:00:00Z`) / 1000);
        if (Number.isFinite(targetSec)) {
          startIdx = findNearestBarIdx(targetSec, 30, replayBars.length - 10);
        }
        if (opts.endDate) {
          const endSec = Math.floor(Date.parse(`${opts.endDate}T23:59:59Z`) / 1000);
          if (Number.isFinite(endSec)) {
            endIdx = Math.max(startIdx + 12, findNearestBarIdx(endSec, startIdx + 10, replayBars.length - 1));
          }
        } else {
          endIdx = Math.min(replayBars.length - 1, startIdx + 260);
        }
      } else if (plannedList.length > 0 && plannedEntryIdxs.length > 0) {
        const firstEntryIdx = plannedEntryIdxs[0];
        const capTrades = plannedList.slice(0, 6);
        const lastTrade = capTrades[capTrades.length - 1];
        const lastExitIdx = findNearestBarIdx(lastTrade.exitTime || lastTrade.entryTime, firstEntryIdx, replayBars.length - 1);
        startIdx = Math.max(30, firstEntryIdx - 16);
        endIdx = Math.min(replayBars.length - 1, Math.max(lastExitIdx + 14, startIdx + 140));
      } else if (activeStrategy) {
        const scanFrom = Math.max(32, replayBars.length - 450);
        const matchedIdxs: number[] = [];
        for (let scanIdx = scanFrom; scanIdx < replayBars.length - 4; scanIdx++) {
          const { signal } = evaluateCausalReplaySignal(
            replayBars.slice(Math.max(0, scanIdx - 260), scanIdx + 1),
            activeStrategy,
          );
          if (signal) matchedIdxs.push(scanIdx);
        }
        if (matchedIdxs.length > 0) {
          startIdx = Math.max(30, matchedIdxs[0] - 14);
          endIdx = Math.min(
            replayBars.length - 1,
            Math.max(matchedIdxs[Math.min(matchedIdxs.length - 1, 8)] + 18, startIdx + 160),
          );
        }
      }

      const startTime = replayBars[startIdx].time;
      const startDateStr = new Date(startTime * 1000).toISOString().slice(0, 10);
      setAiReplayStatus(
        plannedList.length > 0
          ? `AI choosing replay start ${startDateStr} (${plannedList.length} detected setup${plannedList.length === 1 ? '' : 's'})`
          : `AI choosing replay start ${startDateStr} (${endIdx - startIdx + 1} candles)`,
      );
      await pause(700);
      if (!alive()) return;

      // Step 3: Engage live Bar Replay at the chosen start candle & open Order Ticket
      setReplayStartTime(startTime);
      setReplayTime(startTime);
      setReplayMode('playing');
      setReplayPlaying(true);
      replayPlayingRef.current = true;
      setRightDrawer('order');
      setAiFocusedControl('step_btn');
      await pause(400);
      if (!alive()) return;

      const meta = symbols.find((s) => s.symbol === targetSym);
      const decimals = meta?.pricescale
        ? Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, meta.pricescale)))))
        : targetSym.startsWith('FX_IDC:')
          ? targetSym.includes('JPY')
            ? 3
            : 5
          : 2;
      const riskPct = Math.max(0.25, Math.min(5, settings.riskPerTradePct || 1));

      let runningEquity = cap;
      const recorded: ReplayTrade[] = [];
      let openTrade: ReplayTrade | null = null;
      let activeDrawingId: string | null = null;
      let reportedBlocked = false;

      // Step 4: Strictly causal candle-by-candle execution (NO lookahead to future bars!)
      let idx = startIdx;
      while (idx <= endIdx) {
        if (!alive()) return;
        const bar = replayBars[idx];
        setReplayTime(bar.time);
        setAiFocusedControl('step_btn');

        // Manage open trade strictly against the current candle's real High / Low
        if (openTrade) {
          if (activeDrawingId) {
            const drawId = activeDrawingId;
            setDrawings((prev) =>
              prev.map((d) =>
                d.id === drawId && d.p2
                  ? { ...d, p2: { ...d.p2, time: bar.time } }
                  : d,
              ),
            );
          }

          const hitSl =
            openTrade.side === 'LONG'
              ? bar.low <= openTrade.stopLoss
              : bar.high >= openTrade.stopLoss;
          const hitTp =
            openTrade.side === 'LONG'
              ? bar.high >= openTrade.takeProfit
              : bar.low <= openTrade.takeProfit;

          if (hitSl || hitTp) {
            const exitPrice = hitSl ? openTrade.stopLoss : openTrade.takeProfit;
            const diff =
              openTrade.side === 'LONG'
                ? exitPrice - openTrade.entryPrice
                : openTrade.entryPrice - exitPrice;
            const pnl = Number((diff * openTrade.quantity).toFixed(2));
            runningEquity = Number((runningEquity + pnl).toFixed(2));
            recorded[recorded.length - 1] = {
              ...openTrade,
              status: 'CLOSED',
              exitTime: bar.time,
              exitPrice: Number(exitPrice.toFixed(decimals)),
              pnl,
              exitReason: hitSl ? 'STOP_LOSS' : 'TAKE_PROFIT',
            };
            openTrade = null;
            activeDrawingId = null;
            setReplayTrades([...recorded]);
            setReplayEquity(runningEquity);
            setAiOrderPreview(null);
            setAiReplayStatus(
              `${hitSl ? 'Stop loss' : 'Take profit'} hit (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}) · Equity $${runningEquity.toFixed(2)}`,
            );
            await waitWithPaceAndPause(1.1);
          } else {
            const unreal =
              (openTrade.side === 'LONG'
                ? bar.close - openTrade.entryPrice
                : openTrade.entryPrice - bar.close) * openTrade.quantity;
            setAiReplayStatus(
              `Holding ${openTrade.side} (${unreal >= 0 ? '+' : ''}$${unreal.toFixed(2)}) · Candle ${idx - startIdx + 1}/${endIdx - startIdx + 1}`,
            );
            await waitWithPaceAndPause(0.85);
          }
          idx += 1;
          continue;
        }

        // No open trade: evaluate strictly causal signal using ONLY candles seen up to idx (260-bar lookback window)
        const evalWindowStart = Math.max(0, idx - 260);
        const { signal, blockedReason } = evaluateCausalReplaySignal(
          replayBars.slice(evalWindowStart, idx + 1),
          activeStrategy,
        );
        if (blockedReason && !reportedBlocked) {
          reportedBlocked = true;
          setAiFocusedControl(null);
          setReplayPlaying(false);
          replayPlayingRef.current = false;
          setAiReplayStatus(`Paused: ${blockedReason}`);
          await pause(3200);
          if (!alive()) return;
          setAiReplayStatus(null);
          return;
        }

        if (signal && recorded.length < 15) {
          const slStr = signal.stopLoss.toFixed(decimals);
          const tpStr = signal.takeProfit.toFixed(decimals);
          const entryNum = Number(signal.entryPrice.toFixed(decimals));
          const slNum = Number(slStr);
          const tpNum = Number(tpStr);
          const sideLabel = signal.side === 'LONG' ? 'BUY / LONG' : 'SELL / SHORT';
          const posTool = signal.side === 'LONG' ? 'long_pos' : 'short_pos';

          setAiFocusedControl(null);
          setRightDrawer('order');

          // Visibly activate the Long Position or Short Position drawing tool
          setActiveTool(posTool);
          setAiOrderPreview({
            side: signal.side,
            stopLoss: slStr,
            takeProfit: tpStr,
            riskPct,
            focusedControl: signal.side === 'LONG' ? 'buy_btn' : 'sell_btn',
            actionLabel: `${sideLabel} (${signal.reason})`,
          });
          setAiReplayStatus(
            `AI signal: ${sideLabel} — ${signal.reason} (${signal.riskReward}R)`,
          );
          await waitWithPaceAndPause(1);
          if (!alive()) return;

          // Place real persistent Long/Short Position drawing with exact SL & TP prices
          const drawId = `ai-pos-${Date.now()}-${recorded.length}`;
          const posDrawing: ChartDrawing = {
            id: drawId,
            symbol: targetSym,
            tool: posTool,
            p1: { time: bar.time, price: entryNum },
            p2: { time: bar.time, price: tpNum },
            points: [{ time: bar.time, price: slNum }],
            color: signal.side === 'LONG' ? '#089981' : '#F23645',
            note: signal.reason,
          };
          activeDrawingId = drawId;
          setDrawings((prev) => [...prev, posDrawing]);

          // Visibly click Place Replay Order button
          setAiOrderPreview({
            side: signal.side,
            stopLoss: slStr,
            takeProfit: tpStr,
            riskPct,
            focusedControl: 'submit_order_btn',
            actionLabel: `Placing ${sideLabel} @ ${entryNum.toFixed(decimals)}`,
          });
          await waitWithPaceAndPause(0.8);
          if (!alive()) return;

          // Explain WHY this trade is about to be taken right in the AI Chat panel BEFORE placing it
          const matchedRuleList = signal.matchedRules?.length ? signal.matchedRules.join(', ') : signal.reason;
          const citeSuffix =
            signal.sourceCitations && signal.sourceCitations.length > 0
              ? ` (source: ${signal.sourceCitations.join(', ')})`
              : '';
          const avoidNote = activeStrategy?.compilerSpec?.avoid_conditions?.length
            ? ` No avoid/invalidation condition triggered across ${activeStrategy.compilerSpec.avoid_conditions.length} documented rule(s).`
            : '';
          const preTradeMsg: ChatMessage = {
            id: `msg-replay-${Date.now()}-${recorded.length}`,
            role: 'assistant',
            content: `Taking ${sideLabel} on ${targetSym} (${targetTf.toUpperCase()}) at ${entryNum.toFixed(decimals)}. Why: ${matchedRuleList}${citeSuffix}. Stop Loss at ${slStr}, Take Profit at ${tpStr}, Risk:Reward 1:${signal.riskReward}.${avoidNote}`,
            symbol: targetSym,
            createdAt: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, preTradeMsg]);
          if (user?.uid) saveChatMessageToFirestore(user.uid, preTradeMsg).catch(() => {});

          const riskDollars = runningEquity * (riskPct / 100);
          const stopDist = Math.max(1e-6, Math.abs(signal.entryPrice - signal.stopLoss));
          const qty = Number((riskDollars / stopDist).toFixed(meta?.market === 'forex' ? 0 : 4));
          openTrade = {
            id: `ai-rt-${Date.now()}-${recorded.length}`,
            symbol: targetSym,
            side: signal.side,
            entryTime: bar.time,
            entryPrice: entryNum,
            stopLoss: slNum,
            takeProfit: tpNum,
            quantity: qty,
            status: 'OPEN',
            pnl: 0,
          };
          recorded.push(openTrade);
          setReplayTrades([...recorded]);
          setActiveTool('cursor');
          setAiOrderPreview({
            side: signal.side,
            stopLoss: slStr,
            takeProfit: tpStr,
            riskPct,
            focusedControl: null,
            actionLabel: `Active ${sideLabel} @ ${entryNum.toFixed(decimals)}`,
          });
          await waitWithPaceAndPause(1.1);
          idx += 1;
        } else {
          // Strict steady 1-bar pace at the trader's selected replaySpeed — NEVER suddenly speed up or skip candles
          setAiReplayStatus(
            `Watching candle ${idx - startIdx + 1}/${endIdx - startIdx + 1} (${new Date(bar.time * 1000).toISOString().slice(0, 10)}) · ${replaySpeedRef.current}x`,
          );
          await waitWithPaceAndPause(1.0);
          idx += 1;
        }
      }

      if (!alive()) return;

      // Close any open trade cleanly at session end & lock its drawing right edge
      const finalBar = replayBars[endIdx];
      if (openTrade && finalBar) {
        if (activeDrawingId) {
          const drawId = activeDrawingId;
          setDrawings((prev) =>
            prev.map((d) =>
              d.id === drawId && d.p2
                ? { ...d, p2: { ...d.p2, time: finalBar.time } }
                : d,
            ),
          );
        }
        const diff =
          openTrade.side === 'LONG'
            ? finalBar.close - openTrade.entryPrice
            : openTrade.entryPrice - finalBar.close;
        const pnl = Number((diff * openTrade.quantity).toFixed(2));
        runningEquity = Number((runningEquity + pnl).toFixed(2));
        recorded[recorded.length - 1] = {
          ...openTrade,
          status: 'CLOSED',
          exitTime: finalBar.time,
          exitPrice: Number(finalBar.close.toFixed(decimals)),
          pnl,
          exitReason: 'SESSION_END',
        };
        setReplayTrades([...recorded]);
        setReplayEquity(runningEquity);
      }

      setActiveTool('cursor');
      setReplayPlaying(false);
      replayPlayingRef.current = false;
      setAiFocusedControl(null);
      setAiOrderPreview(null);
      setAiReplayStatus(null);
      buildAndOpenReplaySummary(recorded, runningEquity, finalBar?.time ?? startTime);
    },
    [
      activeBars,
      activeStrategy,
      activeSymbol,
      barsByKey,
      buildAndOpenReplaySummary,
      settings.riskPerTradePct,
      symbols,
      timeframe,
      traderProfile.fictionalCapital,
      user?.uid,
    ],
  );

  // Drawings Undo / Redo / Edit Handlers
  const handleAddDrawing = (d: ChartDrawing) => {
    setDrawings((prev) => [...prev, d]);
    setRedoDrawings([]);
  };

  const handleUpdateDrawing = useCallback((updated: ChartDrawing) => {
    setDrawings((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const handleDeleteDrawing = (id: string) => {
    setDrawings((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) setRedoDrawings((r) => [...r, target]);
      return prev.filter((item) => item.id !== id);
    });
    setActiveTool('cursor');
  };

  const handleUndoDrawing = () => {
    const symbolItems = drawings.filter((d) => d.symbol === activeSymbol);
    const last = symbolItems[symbolItems.length - 1];
    if (!last) return;
    handleDeleteDrawing(last.id);
  };

  const handleRedoDrawing = () => {
    const symbolRedo = redoDrawings.filter((d) => d.symbol === activeSymbol);
    const last = symbolRedo[symbolRedo.length - 1];
    if (!last) return;
    setRedoDrawings((prev) => prev.filter((d) => d.id !== last.id));
    setDrawings((prev) => [...prev, last]);
  };

  // Compute Adaptive Trader Behavior Report
  const runBehaviorAnalysis = useCallback(
    async (syncProposals = false) => {
      setAnalyzingBehavior(true);
      try {
        const res = await fetch('/api/behavior/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trades,
            backtests: latestBacktest ? [latestBacktest] : [],
            settings,
            activeStrategy,
            profile: behaviorProfile,
          }),
        });
        const report = (await res.json()) as TraderBehaviorReport;
        if (report && typeof report.detectedStyle === 'string') {
          setBehaviorReport(report);

          if (syncProposals && report.recommendedAdjustments.length > 0) {
            for (const rec of report.recommendedAdjustments) {
              const alreadyExists = proposals.some(
                (p) => p.title === rec.title && p.status === 'PENDING',
              );
              if (!alreadyExists) {
                if (user?.uid) {
                  await createBehaviorProposalToFirestore(user.uid, rec);
                } else {
                  setProposals((prev) => [
                    {
                      id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      ...rec,
                      status: 'PENDING',
                      createdAt: new Date().toISOString(),
                    },
                    ...prev,
                  ]);
                }
              }
            }
          }
        }
      } finally {
        setAnalyzingBehavior(false);
      }
    },
    [trades, latestBacktest, settings, activeStrategy, behaviorProfile, proposals, user?.uid],
  );

  useEffect(() => {
    runBehaviorAnalysis(false).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trades.length, behaviorProfile.retentionEnabled, behaviorProfile.dismissedKeys.length]);

  const tradesTodayCount = useMemo(() => {
    const today = sessionStatus?.tradeDateLocal || new Date().toISOString().slice(0, 10);
    return trades.filter((t) => t.tradeDate === today).length;
  }, [trades, sessionStatus?.tradeDateLocal]);

  const openTradesCount = useMemo(
    () => trades.filter((t) => t.status === 'OPEN').length,
    [trades],
  );

  // Platform Handlers
  const handleSaveSettings = async (next: TradingSettings) => {
    if (activeTab === 'settings' && next.timezone !== settings.timezone) {
      writeManualTimezoneFlag(true);
    }
    setSettings(next);
    const uidKey = user?.uid || 'guest';
    writeSavedAllowedMarkets(uidKey, next.allowedMarkets);
    if (user?.uid) {
      await saveUserTradingSettings(user.uid, next);
    }
  };

  const handleSaveTraderProfile = async (nextProfile: TraderProfile) => {
    setTraderProfile(nextProfile);
    setReplayStartingCapital(nextProfile.fictionalCapital);
    if (replayMode === 'idle') setReplayEquity(nextProfile.fictionalCapital);
    try {
      localStorage.setItem(
        `${TRADER_PROFILE_STORAGE_PREFIX}:${user?.uid || 'guest'}`,
        JSON.stringify(nextProfile),
      );
    } catch {
      // ignore quota
    }

    const loc = nextProfile.detectedLocation;
    const regionLabel = loc
      ? [loc.city, loc.country].filter(Boolean).join(', ') || settings.region
      : settings.region;
    const nextSettings: TradingSettings = {
      ...settings,
      tradingFrequency: nextProfile.traderType,
      maxTradesPerDay: nextProfile.tradesPerDay,
      riskPerTradePct: nextProfile.riskPerTradePct,
      allowedMarkets: nextProfile.allowedMarkets,
      activeSessions: nextProfile.activeSessions,
      region: regionLabel,
      timezone: loc?.timezone || settings.timezone,
    };
    await handleSaveSettings(nextSettings);
  };

  const handleSaveReplayToAiLearning = async (summary: ReplaySessionSummary) => {
    const symMeta = symbols.find((s) => s.symbol === summary.symbol);
    const market = symMeta?.market || 'stocks';
    for (const rt of summary.trades) {
      const payload: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'> = {
        symbol: rt.symbol,
        market,
        side: rt.side,
        entryPrice: rt.entryPrice,
        exitPrice: rt.exitPrice ?? rt.entryPrice,
        quantity: rt.quantity,
        stopLoss: rt.stopLoss,
        takeProfit: rt.takeProfit,
        status: 'CLOSED',
        pnl: rt.pnl,
        pnlPct:
          summary.startingCapital > 0
            ? Number(((rt.pnl / summary.startingCapital) * 100).toFixed(2))
            : 0,
        session: sessionStatus?.currentPrimarySession ?? 'london',
        strategyId: activeStrategy?.id ?? '',
        strategyName: activeStrategy?.name ?? 'Replay Practice Session',
        rationale: {
          whyConsidered: `Simulated replay trade (${summary.timeframesUsed.join('/')}) starting with $${summary.startingCapital}.`,
          marketConditions: `Exit reason: ${rt.exitReason || 'MANUAL'}.`,
          prevailingTrend: `Session P&L: ${summary.netPnl >= 0 ? '+' : ''}$${summary.netPnl.toFixed(2)} (${summary.netPnlPct}%).`,
          entryReasoning: `Entry ${rt.entryPrice} -> Exit ${rt.exitPrice ?? rt.entryPrice} (SL ${rt.stopLoss} / TP ${rt.takeProfit}).`,
        },
        tradeDate: new Date(rt.entryTime * 1000).toISOString().slice(0, 10),
      };
      if (user?.uid) {
        await createTradeInFirestore(user.uid, payload);
      } else {
        setTrades((prev) => [
          {
            id: `trade-rp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            ...payload,
            executedAt: new Date(rt.entryTime * 1000).toISOString(),
            closedAt: new Date((rt.exitTime ?? rt.entryTime) * 1000).toISOString(),
          },
          ...prev,
        ]);
      }
    }
    await runBehaviorAnalysis(true);
  };

  const recordWorkflowRun = useCallback(
    (run?: WorkflowRun) => {
      if (!run) return;
      setWorkflowRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)].slice(0, 30));
      if (user?.uid) {
        saveWorkflowRunToFirestore(user.uid, run).catch(() => {});
      }
    },
    [user?.uid],
  );

  const handleAnalyzeKnowledgeSource = async (
    payload: {
      sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
      title: string;
      sourceRef: string;
      textContent?: string;
      pdfBase64?: string;
      fileBase64?: string;
      file?: File;
      fileMimeType?: string;
      fileName?: string;
      fileSizeBytes?: number;
    },
    onProgress?: (step: string) => void,
  ) => {
    const { file, ...restPayload } = payload;
    let kbIdempotencyKey = `kb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const normalizedKey = normalizeSourceKey(payload.sourceType, payload.sourceRef);
    const inlineTextHash = payload.textContent ? computeHexFingerprint(payload.textContent) : undefined;

    let data: any = null;
    if (user?.uid && !file) {
      try {
        const cached = await loadEvidenceCacheWithArtifactFromFirestore<{
          document?: unknown;
          strategy?: unknown;
          workflowRun?: unknown;
          _sourceTextHash?: string;
        }>(user.uid, payload.sourceType, payload.sourceRef);
        const textMatches =
          !inlineTextHash ||
          cached?.payload?._sourceTextHash === inlineTextHash;
        if (cached?.payload?.document && cached?.payload?.strategy && textMatches) {
          onProgress?.('Loaded validated evidence & strategy directly from Firestore cloud cache…');
          data = cached.payload;
        }
      } catch {
        // Proceed with live ingestion on cache read failure
      }
    }

    if (!data) {
      let requestBody: Record<string, unknown> = {
        ...restPayload,
        ownerId: user?.uid || 'guest',
        symbol: activeSymbol,
        traders,
        settings,
        idempotencyKey: kbIdempotencyKey,
      };

      if (user?.uid) {
        try {
          const cloudJobs = await loadIngestionJobsFromFirestore(user.uid, 30);
          setCloudIngestionJobs(cloudJobs);
          const resumableMatch = cloudJobs.find(
            (j) =>
              j.normalizedSourceKey === normalizedKey &&
              ['partial', 'cancelled', 'failed', 'analyzing_segments', 'segmenting', 'probing', 'queued'].includes(
                j.status,
              ),
          );
          if (resumableMatch) {
            const hydrated = await loadIngestionJobWithSegmentsFromFirestore(user.uid, resumableMatch.id);
            if (
              hydrated &&
              (hydrated.completedSegments.length > 0 ||
                hydrated.overview ||
                (hydrated.plannedWindows?.length ?? 0) > 0)
            ) {
              kbIdempotencyKey = hydrated.job.idempotencyKey || kbIdempotencyKey;
              requestBody = {
                ...requestBody,
                idempotencyKey: kbIdempotencyKey,
                jobId: hydrated.job.id,
                cloudCheckpoints: {
                  overview: hydrated.overview,
                  plannedWindows: hydrated.plannedWindows,
                  completedSegments: hydrated.completedSegments,
                },
              };
              onProgress?.(
                `Resuming from Firestore cloud checkpoint (${hydrated.completedSegments.length}/${hydrated.job.plannedSegmentCount || '?'} segments saved)…`,
              );
            }
          }
        } catch {
          // Proceed normally if cloud checkpoint lookup fails
        }
      }

      if (file) {
        const uploaded = await uploadFileInChunks(file, onProgress);
        requestBody = {
          ...requestBody,
          uploadId: uploaded.uploadId,
          fileName: uploaded.fileName,
          fileMimeType: uploaded.mimeType,
          fileSizeBytes: uploaded.sizeBytes,
        };
      }

      let idTokenHeader: Record<string, string> = {};
      if (user) {
        try {
          const tok = await user.getIdToken();
          if (tok) idTokenHeader = { Authorization: `Bearer ${tok}` };
        } catch {
          // Proceed cleanly without header if token refresh temporarily fails
        }
      }

      if (onProgress || user?.uid) {
        const res = await fetch('/api/knowledge/analyze/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...idTokenHeader },
          body: JSON.stringify(requestBody),
        });
        if (!res.ok || !res.body) {
          let errText = 'Knowledge extraction stream failed.';
          try {
            const errJson = await res.json();
            if (errJson?.error) errText = String(errJson.error);
          } catch {
            // ignore non-JSON body
          }
          throw new Error(errText);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let cloudSyncChain: Promise<void> = Promise.resolve();
        let lastSyncedStatus = '';
        let lastSyncedAt = 0;
        let lastSyncedCompletedCount = -1;
        let hasSyncedJobDoc = false;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const evt = JSON.parse(line);
            if (evt.type === 'progress' && evt.step) {
              onProgress?.(evt.step);
            } else if (evt.type === 'job_checkpoint' && evt.job && user?.uid) {
              const jobUid = user.uid;
              const jobPayload = evt.job;
              const isTerminal = ['completed', 'partial', 'cancelled', 'failed'].includes(String(jobPayload.status));
              const completedCount = Array.isArray(jobPayload.checkpoints?.completedSegmentIndices)
                ? jobPayload.checkpoints.completedSegmentIndices.length
                : 0;
              const now = Date.now();
              if (
                !hasSyncedJobDoc ||
                isTerminal ||
                lastSyncedStatus !== jobPayload.status ||
                completedCount > lastSyncedCompletedCount ||
                now - lastSyncedAt > 2500
              ) {
                hasSyncedJobDoc = true;
                lastSyncedStatus = String(jobPayload.status || '');
                lastSyncedCompletedCount = completedCount;
                lastSyncedAt = now;
                cloudSyncChain = cloudSyncChain.then(() =>
                  syncIngestionJobToFirestore(jobUid, jobPayload)
                    .then(() => undefined)
                    .catch(() => undefined),
                );
              }
            } else if (evt.type === 'segment_checkpoint' && evt.jobId && evt.segment && user?.uid) {
              const jobUid = user.uid;
              const segJobId = String(evt.jobId);
              const segData = evt.segment;
              cloudSyncChain = cloudSyncChain.then(() =>
                syncIngestionJobSegmentToFirestore(jobUid, segJobId, segData)
                  .then(() => undefined)
                  .catch(() => undefined),
              );
            } else if (evt.type === 'evidence_cache' && evt.cache && user?.uid) {
              const cacheUid = user.uid;
              const cachePayload = {
                ...evt.cache,
                payload:
                  inlineTextHash && evt.cache.payload && typeof evt.cache.payload === 'object'
                    ? { ...evt.cache.payload, _sourceTextHash: inlineTextHash }
                    : evt.cache.payload,
              };
              cloudSyncChain = cloudSyncChain.then(() =>
                saveEvidenceArtifactAndCacheToFirestore(cacheUid, cachePayload)
                  .then(() => undefined)
                  .catch(() => undefined),
              );
            } else if (evt.type === 'error') {
              await cloudSyncChain;
              throw new Error(evt.error || 'Knowledge extraction failed.');
            } else if (evt.type === 'result') {
              data = evt.data;
            }
          }
        }
        await cloudSyncChain;
        if (user?.uid) {
          loadIngestionJobsFromFirestore(user.uid, 30)
            .then((jobs) => setCloudIngestionJobs(jobs))
            .catch(() => {});
        }
        if (!data) throw new Error('No strategy result returned.');
      } else {
        const res = await fetch('/api/knowledge/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...idTokenHeader },
          body: JSON.stringify(requestBody),
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Knowledge extraction failed.');
      }
    }

    // Keep sourceType strictly in Firestore's allowed enum ['pdf', 'book', 'youtube', 'notes']
    const docBase = {
      title: data.document.title,
      sourceType: payload.sourceType,
      sourceRef: payload.sourceRef,
      summary: data.document.summary,
      concepts: data.document.concepts,
      indicators: data.document.indicators,
      rulesSummary: data.document.rulesSummary,
      evidenceProfile: data.strategy.compilerSpec?.evidence_profile
        ? {
            ingestionMechanism: data.strategy.compilerSpec.evidence_profile.ingestion_mechanism,
            durationSeconds: data.strategy.compilerSpec.evidence_profile.duration_seconds,
            segmentCount: data.strategy.compilerSpec.evidence_profile.segment_count,
            segmentsCompleted: data.strategy.compilerSpec.evidence_profile.segments_completed,
            segmentCoveragePct: data.strategy.compilerSpec.evidence_profile.segment_coverage_pct,
            hasSpokenAudio: data.strategy.compilerSpec.evidence_profile.has_spoken_audio,
            hasChartDemonstrations: data.strategy.compilerSpec.evidence_profile.has_chart_demonstrations,
            totalTokens: data.strategy.compilerSpec.evidence_profile.total_tokens,
            videoTokensUsed: data.strategy.compilerSpec.evidence_profile.video_tokens_used,
            conflictCount: data.strategy.compilerSpec.evidence_profile.cross_segment_conflicts?.length ?? 0,
          }
        : undefined,
    };

    const inferredTraderName = inferTraderNameFromStrategy({
      sourceLabel: docBase.title,
      name: data.strategy.name,
      methodology: data.strategy.methodology,
    });
    const pineMeta: StrategyPineCacheEntry = {
      pineScript: typeof data.strategy.pineScript === 'string' ? data.strategy.pineScript : undefined,
      visualSpec: data.strategy.visualSpec as StrategyVisualSpec | undefined,
      engineType: data.strategy.engineType,
      compilerSpec: data.strategy.compilerSpec as CompiledStrategySpec | undefined,
    };

    const stratBase = {
      docId: '',
      traderName: inferredTraderName,
      name: data.strategy.name,
      sourceLabel: docBase.title,
      methodology: data.strategy.methodology,
      timeframe: data.strategy.timeframe,
      preferredSymbols: data.strategy.preferredSymbols,
      preferredSessions: data.strategy.preferredSessions,
      engineType: data.strategy.engineType,
      params: data.strategy.params,
      entryRules: data.strategy.entryRules,
      exitRules: data.strategy.exitRules,
      description: data.strategy.description,
      pineScript: pineMeta.pineScript,
      visualSpec: pineMeta.visualSpec,
      compilerSpec: pineMeta.compilerSpec,
      isActive: true,
    };

    let createdDocId = '';
    let persistedStrategyId = '';
    if (user?.uid) {
      // Build deterministic, idempotent persistence bundle (doc + trader + strategy + v1 + chunked overflow artifacts)
      const pendingPayload = buildPendingExtractionPayload({
        uid: user.uid,
        idempotencyKey: kbIdempotencyKey,
        docData: docBase,
        stratBase,
        inferredTraderName,
      });
      createdDocId = pendingPayload.docId;
      persistedStrategyId = pendingPayload.strategyId;
      try {
        const saved = await persistExtractedKnowledgeAtomically(user.uid, pendingPayload, {
          persistKnowledgeDoc: true,
          changeNote: `Extracted and persisted from ${docBase.title}`,
        });
        createdDocId = saved.docId;
        persistedStrategyId = saved.strategyId;
        migratedStrategyIdsRef.current.add(saved.strategyId);
        setActiveStrategyId(saved.strategyId);
        setPersistenceWarning(null);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        // Surface extracted result immediately in local UI WITHOUT losing it or rerunning Gemini on retry
        setDocuments((prev) => {
          if (prev.some((d) => d.id === createdDocId)) return prev;
          return [{ id: createdDocId, ...docBase, createdAt: new Date().toISOString() }, ...prev];
        });
        setStrategies((prev) => {
          if (prev.some((s) => s.id === persistedStrategyId)) return prev;
          return [
            {
              id: persistedStrategyId,
              ...pendingPayload.stratBase,
              traderId: pendingPayload.traderId,
              traderName: inferredTraderName,
              strategyVersion: 1,
              latestApprovedVersion: 0,
              approvalStatus: 'DRAFT_PENDING_APPROVAL',
              executionRestricted: computeExecutionRestricted(pendingPayload.stratBase),
              schemaVersion: 2,
              correctionCount: 0,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            ...prev,
          ];
        });
        setActiveStrategyId(persistedStrategyId);
        setPersistenceWarning({
          ...pendingPayload,
          lastError: errMsg,
          attemptCount: 1,
        });
      }
    } else {
      createdDocId = `doc-${Date.now()}`;
      setDocuments((prev) => [
        { id: createdDocId, ...docBase, createdAt: new Date().toISOString() },
        ...prev,
      ]);
      const localId = `strat-${Date.now()}`;
      persistedStrategyId = localId;
      writeStrategyPineMeta([localId, `name:${stratBase.name}`], pineMeta);
      const localTraderId = makeDeterministicTraderId('guest', inferredTraderName);
      setStrategies((prev) => [
        {
          id: localId,
          ...stratBase,
          docId: createdDocId,
          traderId: localTraderId,
          traderName: inferredTraderName,
          strategyVersion: 1,
          latestApprovedVersion: 0,
          approvalStatus: 'DRAFT_PENDING_APPROVAL',
          executionRestricted: computeExecutionRestricted(stratBase),
          schemaVersion: 2,
          correctionCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setActiveStrategyId(localId);
    }

    if (data.workflowRun) {
      const boundRun: WorkflowRun = {
        ...(data.workflowRun as WorkflowRun),
        strategyId: persistedStrategyId,
        strategyVersion: 1,
        sourceId: createdDocId || undefined,
      };
      data.workflowRun = boundRun;
      recordWorkflowRun(boundRun);
    }

    // Sync extracted strategy indicators cleanly (zero unrequested MAs on pure price action)
    syncStrategyIndicatorsToChart(data.strategy as TradingStrategy);

    // Automatically apply strategy's preferred timeframe on the chart when not mid-replay
    if (replayMode === 'idle' && data.strategy.timeframe) {
      setTimeframe(data.strategy.timeframe);
    }

    return data;
  };

  const formatStrategyExtractionChatSummary = (label: string, extracted: any): string => {
    const strat = extracted?.strategy;
    const spec = strat?.compilerSpec;
    const tfLabel = (strat?.timeframe || timeframe).toUpperCase();
    const parts: string[] = [
      `Analyzed ${label} and applied ${strat?.name || 'the extracted strategy'} (${tfLabel}) with its compiled Pine Script v6 indicator.`,
    ];
    if (strat?.methodology) {
      parts.push(`Methodology: ${strat.methodology}.`);
    }
    if (Array.isArray(strat?.entryRules) && strat.entryRules.length > 0) {
      parts.push(`Entry rules: ${strat.entryRules.join('; ')}.`);
    }
    if (Array.isArray(spec?.pre_entry_checklist) && spec.pre_entry_checklist.length > 0) {
      parts.push(`Check before entering: ${spec.pre_entry_checklist.join('; ')}.`);
    }
    const rrText =
      spec?.risk_reward_ratio && spec.risk_reward_ratio !== 'UNSPECIFIED_EXPLICIT_RULE'
        ? spec.risk_reward_ratio
        : `1:${strat?.params?.takeProfitRr ?? 2}`;
    const exitPreview = Array.isArray(strat?.exitRules) && strat.exitRules.length > 0
      ? strat.exitRules.join('; ')
      : 'Stop loss at structural invalidation.';
    parts.push(`Risk:Reward: ${rrText}. Exit & risk rules: ${exitPreview}.`);
    if (Array.isArray(spec?.avoid_conditions) && spec.avoid_conditions.length > 0) {
      const avoids = spec.avoid_conditions
        .map((a: { description?: string }) => a?.description)
        .filter(Boolean)
        .join('; ');
      if (avoids) parts.push(`When to avoid trades: ${avoids}.`);
    }
    const gaps = spec?.implementation_spec?.unresolved_gaps || spec?.executable_logic?.missing_details || [];
    if (Array.isArray(gaps) && gaps.length > 0) {
      parts.push(`Missing or unspecified details flagged: ${gaps.slice(0, 4).join('; ')}.`);
    }
    parts.push('Say "run backtest" to test these exact rules live across Bar Replay and step through each setup candle by candle.');
    return parts.join('\n\n');
  };

  const handleQuickFileInChat = async (file: File, onProgress?: (step: string) => void) => {
    const extracted = await handleAnalyzeKnowledgeSource(
      {
        sourceType: 'pdf',
        title: file.name.replace(/\.[^.]+$/, ''),
        sourceRef: file.name,
        file,
        fileMimeType: file.type || 'application/octet-stream',
        fileName: file.name,
        fileSizeBytes: file.size,
      },
      onProgress,
    );

    const notice: ChatMessage = {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      content: formatStrategyExtractionChatSummary(`"${file.name}"`, extracted),
      symbol: activeSymbol,
      createdAt: new Date().toISOString(),
      intentTier: extracted?.workflowRun?.intentTier,
      workflowRun: extracted?.workflowRun,
    };
    setMessages((prev) => [...prev, notice]);
    if (user?.uid) await saveChatMessageToFirestore(user.uid, notice);
  };

  const handleQuickYouTubeInChat = async (
    url: string,
    extraNotes?: string,
    onProgress?: (step: string) => void,
  ) => {
    const userMsg: ChatMessage = {
      id: `msg-u-${Date.now()}`,
      role: 'user',
      content: extraNotes ? `${url}\n${extraNotes}` : url,
      symbol: activeSymbol,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    if (user?.uid) await saveChatMessageToFirestore(user.uid, userMsg);

    const extracted = await handleAnalyzeKnowledgeSource(
      {
        sourceType: 'youtube',
        title: 'YouTube Trading Strategy',
        sourceRef: url,
        textContent: extraNotes,
      },
      onProgress,
    );

    const notice: ChatMessage = {
      id: `msg-a-${Date.now()}`,
      role: 'assistant',
      content: formatStrategyExtractionChatSummary('the YouTube video', extracted),
      symbol: activeSymbol,
      createdAt: new Date().toISOString(),
      intentTier: extracted?.workflowRun?.intentTier,
      workflowRun: extracted?.workflowRun,
    };
    setMessages((prev) => [...prev, notice]);
    if (user?.uid) await saveChatMessageToFirestore(user.uid, notice);
  };

  const handleCompilePineStrategy = async (
    pineCode: string,
  ): Promise<{ comprehensionSummary?: string }> => {
    const res = await fetch('/api/pine/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pineCode, timeframe, symbol: activeSymbol }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Pine compile failed.');

    const rawStrat = data.strategy as Omit<
      TradingStrategy,
      'id' | 'ownerId' | 'createdAt' | 'updatedAt'
    >;
    const {
      pineScript: returnedPine,
      visualSpec,
      compilerSpec,
      ...stratBase
    } = rawStrat;
    const finalPine = returnedPine || pineCode;
    const inferredTraderName = inferTraderNameFromStrategy({
      sourceLabel: stratBase.sourceLabel,
      name: stratBase.name,
      methodology: stratBase.methodology,
    });
    const fullStratBase = {
      ...stratBase,
      traderName: inferredTraderName,
      pineScript: finalPine,
      visualSpec,
      compilerSpec,
    };
    const pineMeta: StrategyPineCacheEntry = {
      pineScript: finalPine,
      visualSpec,
      engineType: stratBase.engineType,
      compilerSpec,
    };

    let newId = `strat-${Date.now()}`;
    if (user?.uid) {
      const saved = await saveStrategyToFirestore(user.uid, fullStratBase, {
        traderName: inferredTraderName,
        changeNote: 'Compiled from custom Pine Script editor',
      });
      newId = saved.id;
      migratedStrategyIdsRef.current.add(newId);
    } else {
      writeStrategyPineMeta([newId, `name:${stratBase.name}`], pineMeta);
      setStrategies((prev) => [
        {
          id: newId,
          ...fullStratBase,
          traderId: makeDeterministicTraderId('guest', inferredTraderName),
          strategyVersion: 1,
          latestApprovedVersion: 0,
          approvalStatus: 'DRAFT_PENDING_APPROVAL',
          executionRestricted: computeExecutionRestricted(fullStratBase),
          schemaVersion: 2,
          correctionCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
    setActiveStrategyId(newId);
    return { comprehensionSummary: data.comprehensionSummary };
  };

  const handleUpdateStrategyPineMeta = useCallback(
    (
      strategyId: string,
      patch: {
        pineScript: string;
        visualSpec?: StrategyVisualSpec;
        engineType?: TradingStrategy['engineType'];
      },
    ) => {
      const target = strategies.find((s) => s.id === strategyId);
      setStrategies((prev) =>
        prev.map((s) => {
          if (s.id !== strategyId) return s;
          if (!user?.uid) {
            writeStrategyPineMeta([s.id, `name:${s.name}`], patch);
          }
          return {
            ...s,
            pineScript: patch.pineScript,
            visualSpec: patch.visualSpec ?? s.visualSpec,
            engineType: patch.engineType ?? s.engineType,
            updatedAt: new Date().toISOString(),
          };
        }),
      );
      if (user?.uid && target) {
        updateStrategyPineInFirestore(user.uid, target, patch).catch((err) => {
          console.warn('[Firestore] Failed to persist Pine update:', err);
        });
      }
    },
    [strategies, user?.uid],
  );

  const handleSendChatMessage = async (text: string, onProgress?: (step: string) => void) => {
    const userMsg: ChatMessage = {
      id: `msg-u-${Date.now()}`,
      role: 'user',
      content: text,
      symbol: activeSymbol,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    if (user?.uid) await saveChatMessageToFirestore(user.uid, userMsg);

    const payloadBody = JSON.stringify({
      ownerId: user?.uid || 'guest',
      idempotencyKey: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      message: text,
      history: messages.slice(-8).map((m) => ({ role: m.role, content: m.content })),
      symbol: activeSymbol,
      timeframe,
      activeStrategy,
      strategies,
      traders,
      settings,
      tradesTodayCount,
      openTradesCount,
      behaviorReport,
      latestBacktest,
      traderProfile: {
        ...traderProfile,
        preferredName: traderProfile.preferredName || user?.displayName || '',
      },
    });

    let data: any = null;
    if (onProgress) {
      const res = await fetch('/api/ai/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadBody,
      });
      if (!res.ok || !res.body) throw new Error('Multi-agent chat stream failed.');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const evt = JSON.parse(line);
          if (evt.type === 'progress' && evt.step) onProgress(evt.step);
          else if (evt.type === 'error') throw new Error(evt.error || 'Multi-agent chat failed.');
          else if (evt.type === 'result') data = evt.data;
        }
      }
      if (!data) throw new Error('No assistant response returned.');
    } else {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadBody,
      });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Multi-agent chat failed.');
    }

    if (data.marketAnalysis) setMarketAnalysis(data.marketAnalysis);
    if (data.sessionStatus) setSessionStatus(data.sessionStatus);

    // Execute autonomous AI chart control actions directly on the workspace
    if (data.chartAction) {
      const ca = data.chartAction as import('./types/trading').ChartControlAction;
      if (ca.symbol && ca.symbol !== activeSymbol) {
        setActiveSymbol(ca.symbol);
      }
      if (ca.timeframe && ca.timeframe !== timeframe) {
        setTimeframe(ca.timeframe);
      }
      if (typeof ca.showSessionMarkers === 'boolean') {
        setAppearance((prev) => ({ ...prev, showSessionMarkers: ca.showSessionMarkers! }));
      }
      if (ca.focusTimestamp && Number.isFinite(ca.focusTimestamp)) {
        setFocusTimestamp(ca.focusTimestamp);
      }
      if (typeof ca.enableAutoTrade === 'boolean') {
        setAutoTradeEnabled(ca.enableAutoTrade);
      }
    }

    // If the AI executed a live backtest directly, overlay valid completed trades & summary on the chart
    let backtestSummary: ChatMessage['backtestSummary'] | undefined;
    if (data.backtestResult) {
      const bt = data.backtestResult as BacktestResult;
      setLatestBacktest(bt);
      if (bt.executionFingerprint) {
        completedBacktestCacheRef.current.set(bt.executionFingerprint, bt);
      }
      const isCompleted = bt.status !== 'BLOCKED' && bt.status !== 'FAILED' && bt.status !== 'INSUFFICIENT_DATA';
      setOverlayBacktestOnChart(isCompleted);
      setBacktestLifecycle(
        bt.status === 'BLOCKED'
          ? 'blocked'
          : bt.status === 'FAILED' || bt.status === 'INSUFFICIENT_DATA'
            ? 'failed'
            : 'completed',
      );
      setBacktestStatusMessage(isCompleted ? null : bt.verdictReason);
      setBacktestError(bt.status === 'FAILED' ? bt.verdictReason : null);

      if (isCompleted) {
        if (bt.strategyId && bt.strategyId !== activeStrategyId && strategies.some((s) => s.id === bt.strategyId)) {
          setActiveStrategyId(bt.strategyId);
        }
        if (bt.symbol && bt.symbol !== activeSymbol) {
          setActiveSymbol(bt.symbol);
        }
        if (bt.timeframe && bt.timeframe !== timeframe) {
          setTimeframe(bt.timeframe);
        }
        if (bt.trades.length > 0) {
          const focusTrade = bt.trades[bt.trades.length - 1];
          setFocusTimestamp(focusTrade.entryTime);
        }
      }
      if (user?.uid) saveBacktestToFirestore(user.uid, bt).catch(() => {});
      backtestSummary = {
        strategyId: bt.strategyId,
        strategyVersion: bt.strategyVersion,
        strategyName: bt.strategyName,
        symbol: bt.symbol,
        timeframe: bt.timeframe,
        windowStart: bt.windowStart,
        windowEnd: bt.windowEnd,
        totalTrades: bt.totalTrades,
        winRate: bt.winRate,
        profitFactor: bt.profitFactor,
        totalReturnPct: bt.totalReturnPct,
        maxDrawdownPct: bt.maxDrawdownPct,
        verdict: bt.verdict,
        verdictReason: bt.verdictReason,
        status: bt.status,
        failureCategory: bt.failureCategory,
        initialCapital: bt.configUsed?.initialCapital ?? bt.initialCapital,
        riskPerTradePct: bt.configUsed?.riskPerTradePct,
        enforceSessionSchedule: bt.configUsed?.enforceSessionSchedule ?? bt.sessionRespect,
        executionFingerprint: bt.executionFingerprint,
        htfDataStatus: bt.htfDataStatus,
      };
      if (isCompleted && data.chartAction?.startLiveReplay) {
        void startLiveAiReplay({
          symbol: bt.symbol,
          timeframe: bt.timeframe,
          startDate: data.chartAction.startDate,
          endDate: data.chartAction.endDate,
          plannedTrades: bt.trades,
        });
      }
    } else if (data.chartAction?.startLiveReplay) {
      void startLiveAiReplay({
        symbol: data.chartAction.symbol,
        timeframe: data.chartAction.timeframe,
        startDate: data.chartAction.startDate,
        endDate: data.chartAction.endDate,
      });
    }

    let executedTrade: TradeRecord | undefined;
    if (data.tradeTicket?.executed && data.tradeTicket.proposedTrade) {
      const baseTrade = data.tradeTicket.proposedTrade;
      if (user?.uid) {
        const tradeId = await createTradeInFirestore(user.uid, baseTrade);
        executedTrade = {
          id: tradeId,
          ...baseTrade,
          executedAt: new Date().toISOString(),
          closedAt: new Date().toISOString(),
        };
      } else {
        executedTrade = {
          id: `trade-${Date.now()}`,
          ...baseTrade,
          executedAt: new Date().toISOString(),
          closedAt: new Date().toISOString(),
        };
        setTrades((prev) => [executedTrade!, ...prev]);
      }

      // Plot Long/Short Position drawing tool automatically onto the chart
      const targetBars = barsByKey[`${baseTrade.symbol}:${timeframe}`] ?? activeBars;
      const anchorTime = targetBars[targetBars.length - 1]?.time ?? Math.floor(Date.now() / 1000);
      const posTool = baseTrade.side === 'LONG' ? 'long_pos' : 'short_pos';
      setDrawings((prev) => [
        ...prev,
        {
          id: `ai-live-pos-${Date.now()}`,
          symbol: baseTrade.symbol,
          tool: posTool,
          p1: { time: anchorTime, price: baseTrade.entryPrice },
          p2: { time: anchorTime, price: baseTrade.takeProfit },
          points: [{ time: anchorTime, price: baseTrade.stopLoss }],
          color: baseTrade.side === 'LONG' ? '#089981' : '#F23645',
          note: baseTrade.rationale?.entryReasoning || `${baseTrade.side} AI execution`,
        },
      ]);
    }

    if (data.workflowRun) {
      recordWorkflowRun(data.workflowRun as WorkflowRun);
    }

    const assistantMsg: ChatMessage = {
      id: `msg-a-${Date.now()}`,
      role: 'assistant',
      content: data.reply,
      symbol: activeSymbol,
      createdAt: new Date().toISOString(),
      intentTier: data.intentTier,
      workflowRun: data.workflowRun,
      agentTrace: data.agentTrace,
      backtestSummary,
      tradeTicket: data.tradeTicket
        ? {
            executed: data.tradeTicket.executed,
            blockedReason: data.tradeTicket.blockedReason,
            trade: executedTrade,
          }
        : undefined,
    };
    setMessages((prev) => [...prev, assistantMsg]);
    if (user?.uid) {
      await saveChatMessageToFirestore(user.uid, {
        role: assistantMsg.role,
        content: assistantMsg.content,
        symbol: assistantMsg.symbol,
      });
    }
  };

  const handleReviseWorkflowStage = async (
    strategyId: string,
    fromStage: AgentStageNumber,
    note?: string,
  ) => {
    const target = strategies.find((s) => s.id === strategyId);
    if (!target) throw new Error('Strategy not found.');
    const previousWorkflowRun = workflowRuns.find(
      (r) =>
        (r.strategyId && r.strategyId === strategyId) ||
        (target.sourceId && r.sourceId && r.sourceId === target.sourceId),
    );
    const res = await fetch('/api/workflows/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerId: user?.uid || 'guest',
        idempotencyKey: `rev-${strategyId}-${fromStage}-${Date.now()}`,
        message: note || `Targeted revision from Stage ${fromStage} for ${target.name}`,
        symbol: activeSymbol,
        timeframe: target.timeframe || timeframe,
        strategy: target,
        traders,
        settings,
        traderProfile,
        behaviorReport,
        revisionFromStage: fromStage,
        previousWorkflowRun,
        revisionNote: note,
        forceFullPipeline: true,
      }),
    });
    const json = (await res.json()) as {
      workflowRun?: WorkflowRun;
      pineCode?: string;
      strategyVersionSnapshot?: { newVersion: number };
      error?: string;
    };
    if (!res.ok || !json.workflowRun) {
      throw new Error(json.error || 'Workflow stage revision failed.');
    }
    const boundRun: WorkflowRun = {
      ...json.workflowRun,
      strategyId,
      strategyVersion:
        json.strategyVersionSnapshot?.newVersion ??
        json.workflowRun.strategyVersion ??
        target.strategyVersion ??
        1,
    };
    recordWorkflowRun(boundRun);

    const nextVer = json.strategyVersionSnapshot?.newVersion;
    if (nextVer || json.pineCode) {
      setStrategies((prev) =>
        prev.map((s) =>
          s.id === strategyId
            ? {
                ...s,
                ...(nextVer ? { strategyVersion: nextVer, approvalStatus: 'REVISION_REQUESTED' } : {}),
                ...(json.pineCode ? { pineScript: json.pineCode } : {}),
                updatedAt: new Date().toISOString(),
              }
            : s,
        ),
      );
      if (user?.uid && json.pineCode) {
        await updateStrategyPineInFirestore(user.uid, target, { pineScript: json.pineCode }).catch(
          () => {},
        );
      }
    }
  };

  const handleResumeWorkflowRun = async (runId: string, fromStage?: AgentStageNumber) => {
    const res = await fetch('/api/workflows/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId, fromStage }),
    });
    const json = (await res.json()) as { workflowRun?: WorkflowRun; error?: string };
    if (!res.ok || !json.workflowRun) {
      throw new Error(json.error || 'Unable to resume workflow run.');
    }
    recordWorkflowRun(json.workflowRun);
  };

  const handleCancelWorkflowRun = async (runId: string) => {
    const res = await fetch('/api/workflows/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId }),
    });
    const json = (await res.json()) as { run?: WorkflowRun; error?: string };
    if (!res.ok || !json.run) {
      throw new Error(json.error || 'Unable to cancel workflow run.');
    }
    recordWorkflowRun(json.run);
  };

  // Paper Order Ticket Handler
  const handlePlacePaperOrder = async (order: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    stopLoss: number;
    takeProfit: number;
    riskPct: number;
  }) => {
    const symMeta = symbols.find((s) => s.symbol === order.symbol);
    const market = symMeta?.market || 'stocks';
    if (!settings.allowedMarkets.includes(market)) {
      throw new Error(`Market "${market}" is disabled in your Trading Settings.`);
    }
    if (tradesTodayCount >= settings.maxTradesPerDay) {
      throw new Error(
        `Daily trade limit reached (${tradesTodayCount}/${settings.maxTradesPerDay} trades today).`,
      );
    }
    if (settings.enforceSessionSchedule && sessionStatus && !sessionStatus.isWithinUserSchedule) {
      throw new Error(
        `Outside scheduled trading sessions (${settings.activeSessions.join(', ')}).`,
      );
    }
    const entryPrice = currentPrices[order.symbol] ?? marketAnalysis?.currentPrice;
    if (!entryPrice || entryPrice <= 0) throw new Error('Waiting for live market price.');

    const riskDollars = Math.max(10, traderProfile.fictionalCapital || 200) * (order.riskPct / 100);
    const stopDist = Math.max(1e-6, Math.abs(entryPrice - order.stopLoss));
    const quantity = Number((riskDollars / stopDist).toFixed(market === 'forex' ? 0 : 4));

    const tradePayload: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'> = {
      symbol: order.symbol,
      market,
      side: order.side,
      entryPrice,
      exitPrice: 0,
      quantity,
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
      status: 'OPEN',
      pnl: 0,
      pnlPct: 0,
      session: sessionStatus?.currentPrimarySession ?? 'off_hours',
      strategyId: activeStrategy?.id ?? '',
      strategyName: activeStrategy?.name ?? 'Manual Order Ticket',
      rationale: {
        whyConsidered: `Direct ${order.side} paper order placed from chart order panel.`,
        marketConditions: `RSI(14)=${marketAnalysis?.rsi14 ?? 'N/A'}, ATR%=${marketAnalysis?.atrPct ?? 'N/A'}.`,
        prevailingTrend: `${marketAnalysis?.trend ?? 'Intraday'} (${marketAnalysis?.periodChangePct ?? 0}% 2M).`,
        entryReasoning: `Entry ${entryPrice} with SL ${order.stopLoss} and TP ${order.takeProfit} (${order.riskPct}% risk).`,
      },
      tradeDate: sessionStatus?.tradeDateLocal ?? new Date().toISOString().slice(0, 10),
    };

    if (user?.uid) {
      await createTradeInFirestore(user.uid, tradePayload);
    } else {
      setTrades((prev) => [
        {
          id: `trade-${Date.now()}`,
          ...tradePayload,
          executedAt: new Date().toISOString(),
          closedAt: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
  };

  // Watchlists & Alerts CRUD
  const handleCreateWatchlist = async (name: string, category: string) => {
    const uidKey = user?.uid || 'guest';
    markWatchlistCustomized(uidKey);
    const base: Omit<CustomWatchlist, 'id' | 'updatedAt'> = {
      name,
      category,
      symbols: [activeSymbol],
      flaggedSymbols: [],
    };
    if (user?.uid) {
      const id = await saveWatchlistToFirestore(user.uid, base);
      setActiveWatchlistId(id);
    } else {
      const id = `custom-${Date.now()}`;
      setWatchlists((prev) => [
        { id, ...base, updatedAt: new Date().toISOString() },
        ...prev,
      ]);
      setActiveWatchlistId(id);
    }
  };

  const handleRenameWatchlist = async (id: string, name: string) => {
    await handleMutateWatchlist(id, (wl) => ({
      ...wl,
      name,
      updatedAt: new Date().toISOString(),
    }));
  };

  const handleDeleteWatchlist = async (id: string) => {
    const uidKey = user?.uid || 'guest';
    markWatchlistCustomized(uidKey);
    deletedWatchlistIdsRef.current.add(id);
    writeDeletedWatchlistIds(uidKey, Array.from(deletedWatchlistIdsRef.current));
    const fallbackId = watchlists.find((w) => w.id !== id)?.id ?? '';
    setWatchlists((prev) => prev.filter((w) => w.id !== id));
    if (user?.uid) await deleteWatchlistFromFirestore(id);
    if (activeWatchlistId === id) {
      setActiveWatchlistId(fallbackId);
    }
  };

  const handleMutateWatchlist = async (
    watchlistId: string,
    mutator: (wl: CustomWatchlist) => CustomWatchlist,
  ) => {
    const target = watchlists.find((w) => w.id === watchlistId);
    if (!target) return;
    const uidKey = user?.uid || 'guest';
    markWatchlistCustomized(uidKey);
    const next = mutator(target);
    setWatchlists((prev) => prev.map((w) => (w.id === watchlistId ? next : w)));
    if (user?.uid) {
      const savedId = await saveWatchlistToFirestore(user.uid, next);
      if (savedId !== watchlistId) {
        deletedWatchlistIdsRef.current.add(watchlistId);
        writeDeletedWatchlistIds(user.uid, Array.from(deletedWatchlistIdsRef.current));
        setWatchlists((prev) =>
          prev.map((w) => (w.id === watchlistId || w.id === savedId ? { ...next, id: savedId } : w)),
        );
        if (activeWatchlistId === watchlistId) setActiveWatchlistId(savedId);
      }
    }
  };

  const handleCreateAlert = async (
    alert: Omit<PriceAlert, 'id' | 'ownerId' | 'createdAt'>,
  ) => {
    if (user?.uid) await saveAlertToFirestore(user.uid, alert);
    else {
      setAlerts((prev) => [
        { id: `alert-${Date.now()}`, ...alert, createdAt: new Date().toISOString() },
        ...prev,
      ]);
    }
  };

  const handleToggleAlertStatus = async (id: string, status: PriceAlert['status']) => {
    if (user?.uid) await updateAlertStatusInFirestore(id, status);
    else setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
  };

  const handleDeleteAlert = async (id: string) => {
    if (user?.uid) await deleteAlertFromFirestore(id);
    else setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  // Behavior Profile & Strict Approval Gate Handlers
  const handleToggleRetention = async (enabled: boolean) => {
    const next: TraderBehaviorProfile = {
      ...behaviorProfile,
      retentionEnabled: enabled,
      updatedAt: new Date().toISOString(),
    };
    setBehaviorProfile(next);
    if (user?.uid) await saveBehaviorProfileToFirestore(user.uid, next);
  };

  const handleDismissObservation = async (key: string) => {
    const next: TraderBehaviorProfile = {
      ...behaviorProfile,
      dismissedKeys: Array.from(new Set([...behaviorProfile.dismissedKeys, key])),
      updatedAt: new Date().toISOString(),
    };
    setBehaviorProfile(next);
    if (user?.uid) await saveBehaviorProfileToFirestore(user.uid, next);
  };

  const handleResetBehaviorMemory = async () => {
    const next: TraderBehaviorProfile = {
      ...DEFAULT_BEHAVIOR_PROFILE,
      retentionEnabled: behaviorProfile.retentionEnabled,
      updatedAt: new Date().toISOString(),
    };
    setBehaviorProfile(next);
    if (user?.uid) await saveBehaviorProfileToFirestore(user.uid, next);
    await runBehaviorAnalysis(false);
  };

  const handleApproveProposal = async (prop: BehaviorProposal) => {
    if (prop.targetScope === 'strategy_params' && activeStrategy) {
      const patch = prop.patch as Partial<TradingStrategy['params']>;
      if (user?.uid && !activeStrategy.id.startsWith('strat-')) {
        await updateStrategyParamsInFirestore(activeStrategy, patch);
      } else {
        setStrategies((prev) =>
          prev.map((s) =>
            s.id === activeStrategy.id
              ? { ...s, params: { ...s.params, ...patch }, updatedAt: new Date().toISOString() }
              : s,
          ),
        );
      }
    } else if (prop.targetScope === 'trading_settings') {
      const patch = prop.patch as Partial<TradingSettings>;
      await handleSaveSettings({ ...settings, ...patch });
    }

    if (user?.uid) await resolveBehaviorProposalInFirestore(prop.id, 'APPROVED');
    else {
      setProposals((prev) =>
        prev.map((p) => (p.id === prop.id ? { ...p, status: 'APPROVED' } : p)),
      );
    }
  };

  const handleDismissProposal = async (prop: BehaviorProposal) => {
    if (user?.uid) await resolveBehaviorProposalInFirestore(prop.id, 'DISMISSED');
    else {
      setProposals((prev) =>
        prev.map((p) => (p.id === prop.id ? { ...p, status: 'DISMISSED' } : p)),
      );
    }
  };

  const handleRunBacktest = async (params: {
    strategy: TradingStrategy;
    symbol: string;
    timeframe: Timeframe;
    initialCapital: number;
    enforceSessionSchedule: boolean;
    riskPerTradePct?: number;
    configSourceOfTruth?: 'user_profile' | 'manual_override' | 'chat_override' | 'default';
    startDate?: string;
    endDate?: string;
  }): Promise<BacktestResult> => {
    setBacktestLifecycle('running');
    setBacktestError(null);
    setBacktestStatusMessage(null);
    try {
      const res = await fetch('/api/backtest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...params,
          riskPerTradePct: params.riskPerTradePct ?? defaultRiskPerTradePct,
          timezone: settings.timezone,
          activeSessions: settings.activeSessions,
          maxTradesPerDay: settings.maxTradesPerDay,
          traderProfile,
          settings,
        }),
      });
      const data = (await res.json()) as BacktestResult & { error?: string };
      if (!res.ok) {
        const errMsg = data.error || `Backtest failed (${res.status}).`;
        setBacktestLifecycle('failed');
        setBacktestError(errMsg);
        setBacktestStatusMessage(errMsg);
        throw new Error(errMsg);
      }
      setLatestBacktest(data);
      if (data.executionFingerprint && data.status !== 'FAILED') {
        completedBacktestCacheRef.current.set(data.executionFingerprint, data);
      }
      const isCompleted =
        data.status !== 'BLOCKED' &&
        data.status !== 'FAILED' &&
        data.status !== 'INSUFFICIENT_DATA';
      setOverlayBacktestOnChart(isCompleted);
      setBacktestLifecycle(
        data.status === 'BLOCKED'
          ? 'blocked'
          : data.status === 'FAILED' || data.status === 'INSUFFICIENT_DATA'
            ? 'failed'
            : 'completed',
      );
      setBacktestStatusMessage(isCompleted ? null : data.verdictReason);
      setBacktestError(data.status === 'FAILED' ? data.verdictReason : null);
      if (user?.uid) await saveBacktestToFirestore(user.uid, data);
      return data;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Backtest failed.';
      setBacktestLifecycle('failed');
      setBacktestError(msg);
      setBacktestStatusMessage(msg);
      throw err instanceof Error ? err : new Error(msg);
    }
  };

  // Automatic lifecycle-managed backtesting orchestration with fingerprint deduplication, AbortController, and retry support
  useEffect(() => {
    if (activeTab !== 'workspace' || replayMode !== 'idle' || !activeStrategy) {
      return;
    }

    const eligibility = validateBacktestEligibility(activeStrategy, timeframe);
    if (!eligibility.eligible) {
      setBacktestLifecycle('blocked');
      setBacktestError(null);
      setBacktestStatusMessage(
        eligibility.reasons[0] ||
          `Strategy "${activeStrategy.name}" is blocked from autonomous execution until missing rules are resolved.`,
      );
      if (latestBacktest && latestBacktest.strategyId !== activeStrategy.id) {
        setOverlayBacktestOnChart(false);
      }
      return;
    }

    const loadedBars = barsByKey[`${activeSymbol}:${timeframe}`];
    if (!loadedBars || loadedBars.length < 15) {
      setBacktestLifecycle('loading_data');
      setBacktestStatusMessage(`Loading ${activeSymbol} (${timeframe.toUpperCase()}) bars…`);
      return;
    }

    const unifiedCfg = resolveUnifiedBacktestConfig({
      strategy: activeStrategy,
      traderProfile,
      settings,
    });
    const dsIdentity = computeIsomorphicDatasetIdentity(loadedBars);
    const executionFingerprint = computeBacktestExecutionFingerprint({
      strategy: activeStrategy,
      symbol: activeSymbol,
      timeframe,
      datasetIdentity: dsIdentity,
      config: unifiedCfg.snapshot,
    });

    const cached = completedBacktestCacheRef.current.get(executionFingerprint);
    if (cached && cached.status !== 'FAILED') {
      const isCompleted =
        cached.status !== 'BLOCKED' &&
        cached.status !== 'INSUFFICIENT_DATA';
      setLatestBacktest((prev) =>
        prev?.executionFingerprint === executionFingerprint ? prev : cached,
      );
      setOverlayBacktestOnChart(isCompleted);
      setBacktestLifecycle(
        cached.status === 'BLOCKED'
          ? 'blocked'
          : cached.status === 'INSUFFICIENT_DATA'
            ? 'failed'
            : 'completed',
      );
      setBacktestError(null);
      setBacktestStatusMessage(isCompleted ? null : cached.verdictReason);
      return;
    }

    if (inFlightBacktestFpRef.current === executionFingerprint) return;

    const controller = new AbortController();
    inFlightBacktestFpRef.current = executionFingerprint;
    setBacktestLifecycle('running');
    setBacktestError(null);
    setBacktestStatusMessage(
      `Evaluating ${activeStrategy.name} on ${activeSymbol} (${timeframe.toUpperCase()})…`,
    );

    fetch('/api/backtest/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        strategy: activeStrategy,
        symbol: activeSymbol,
        timeframe,
        initialCapital: unifiedCfg.initialCapital,
        riskPerTradePct: unifiedCfg.riskPerTradePct,
        enforceSessionSchedule: unifiedCfg.enforceSessionSchedule,
        timezone: unifiedCfg.timezone,
        activeSessions: unifiedCfg.activeSessions,
        maxTradesPerDay: unifiedCfg.maxTradesPerDay,
        executionAssumptions: unifiedCfg.assumptions,
        configSourceOfTruth: unifiedCfg.snapshot.sourceOfTruth,
        traderProfile,
        settings,
      }),
    })
      .then(async (res) => {
        const json = (await res.json()) as BacktestResult & { error?: string };
        if (!res.ok) {
          throw new Error(json.error || `Automatic backtest failed (${res.status}).`);
        }
        return json;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        completedBacktestCacheRef.current.set(executionFingerprint, data);
        if (data.executionFingerprint) {
          completedBacktestCacheRef.current.set(data.executionFingerprint, data);
        }
        const isCompleted =
          data.status !== 'BLOCKED' &&
          data.status !== 'FAILED' &&
          data.status !== 'INSUFFICIENT_DATA';
        setLatestBacktest(data);
        setOverlayBacktestOnChart(isCompleted);
        setBacktestLifecycle(
          data.status === 'BLOCKED'
            ? 'blocked'
            : data.status === 'FAILED' || data.status === 'INSUFFICIENT_DATA'
              ? 'failed'
              : 'completed',
        );
        setBacktestError(data.status === 'FAILED' ? data.verdictReason : null);
        setBacktestStatusMessage(isCompleted ? null : data.verdictReason);
        if (user?.uid) {
          saveBacktestToFirestore(user.uid, data).catch(() => {});
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Automatic backtest failed.';
        setBacktestLifecycle('failed');
        setBacktestError(msg);
        setBacktestStatusMessage(msg);
      })
      .finally(() => {
        if (inFlightBacktestFpRef.current === executionFingerprint) {
          inFlightBacktestFpRef.current = '';
        }
      });

    return () => {
      controller.abort();
      if (inFlightBacktestFpRef.current === executionFingerprint) {
        inFlightBacktestFpRef.current = '';
      }
    };
  }, [
    activeTab,
    replayMode,
    activeStrategy,
    activeSymbol,
    timeframe,
    barsByKey,
    traderProfile,
    settings,
    user?.uid,
    backtestRetryNonce,
  ]);

  const handleCloseTrade = useCallback(
    async (trade: TradeRecord, exitPrice: number) => {
      if (user?.uid) await closeTradeInFirestore(trade, exitPrice);
      else {
        const diff =
          trade.side === 'LONG' ? exitPrice - trade.entryPrice : trade.entryPrice - exitPrice;
        const pnl = Number((diff * trade.quantity).toFixed(2));
        const pnlPct = Number(
          ((pnl / Math.max(1, trade.entryPrice * trade.quantity)) * 100).toFixed(2),
        );
        setTrades((prev) =>
          prev.map((t) =>
            t.id === trade.id
              ? { ...t, status: 'CLOSED', exitPrice, pnl, pnlPct, closedAt: new Date().toISOString() }
              : t,
          ),
        );
      }
    },
    [user?.uid],
  );

  // Autonomous SL/TP closing monitor for OPEN live paper trades
  useEffect(() => {
    if (replayMode !== 'idle') return;
    const openList = trades.filter((t) => t.status === 'OPEN');
    if (openList.length === 0) return;

    for (const trade of openList) {
      if (autoCloseInFlightRef.current.has(trade.id)) continue;
      const symBars = barsByKey[`${trade.symbol}:${timeframe}`] ?? [];
      const lastBar = symBars[symBars.length - 1];
      const livePrice = currentPrices[trade.symbol] ?? lastBar?.close;
      if (!livePrice || livePrice <= 0) continue;

      const barHigh = lastBar ? Math.max(lastBar.high, livePrice) : livePrice;
      const barLow = lastBar ? Math.min(lastBar.low, livePrice) : livePrice;
      const hitSl = trade.side === 'LONG' ? barLow <= trade.stopLoss : barHigh >= trade.stopLoss;
      const hitTp = trade.side === 'LONG' ? barHigh >= trade.takeProfit : barLow <= trade.takeProfit;
      if (!hitSl && !hitTp) continue;

      const exitPrice = hitSl ? trade.stopLoss : trade.takeProfit;
      autoCloseInFlightRef.current.add(trade.id);
      void handleCloseTrade(trade, exitPrice)
        .then(() => {
          const symShort = trade.symbol.split(':')[1] || trade.symbol;
          const note: ChatMessage = {
            id: `msg-auto-close-${Date.now()}`,
            role: 'assistant',
            content: `Auto-closed ${trade.side} ${symShort} at ${exitPrice} (${hitSl ? 'Stop Loss' : 'Take Profit'} triggered automatically).`,
            symbol: trade.symbol,
            createdAt: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, note]);
          if (user?.uid) {
            saveChatMessageToFirestore(user.uid, {
              role: note.role,
              content: note.content,
              symbol: note.symbol,
            }).catch(() => {});
          }
        })
        .catch(() => {
          autoCloseInFlightRef.current.delete(trade.id);
        });
    }
  }, [trades, currentPrices, barsByKey, timeframe, replayMode, handleCloseTrade, user?.uid]);

  // Autonomous continuous live strategy execution when Auto-Trade AI is ON
  useEffect(() => {
    if (!autoTradeEnabled || replayMode !== 'idle' || !activeStrategy) return;
    if (activeBars.length < 35 || openTradesCount > 0) return;
    if (tradesTodayCount >= settings.maxTradesPerDay) return;
    if (autoEnterInFlightRef.current) return;

    const symMeta = symbols.find((s) => s.symbol === activeSymbol);
    const market = symMeta?.market || 'stocks';
    if (!settings.allowedMarkets.includes(market)) return;
    if (settings.enforceSessionSchedule && sessionStatus && !sessionStatus.isWithinUserSchedule) return;

    const lastBar = activeBars[activeBars.length - 1];
    if (!lastBar) return;
    const barKey = `${activeSymbol}:${timeframe}:${lastBar.time}:${activeStrategy.id}`;
    if (lastAutoTradeBarKeyRef.current === barKey) return;

    const { signal } = evaluateCausalReplaySignal(activeBars.slice(-260), activeStrategy);
    if (!signal) return;

    lastAutoTradeBarKeyRef.current = barKey;
    autoEnterInFlightRef.current = true;

    const decimals = symMeta?.pricescale
      ? Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, symMeta.pricescale)))))
      : activeSymbol.startsWith('FX_IDC:')
        ? activeSymbol.includes('JPY')
          ? 3
          : 5
        : 2;
    const entryPrice = Number(signal.entryPrice.toFixed(decimals));
    const stopLoss = Number(signal.stopLoss.toFixed(decimals));
    const takeProfit = Number(signal.takeProfit.toFixed(decimals));
    const riskPct = Math.max(0.25, Math.min(5, settings.riskPerTradePct || 1));
    const riskDollars = Math.max(10, traderProfile.fictionalCapital || 200) * (riskPct / 100);
    const stopDist = Math.max(1e-6, Math.abs(entryPrice - stopLoss));
    const quantity = Number((riskDollars / stopDist).toFixed(market === 'forex' ? 0 : 4));

    const tradePayload: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'> = {
      symbol: activeSymbol,
      market,
      side: signal.side,
      entryPrice,
      exitPrice: 0,
      quantity,
      stopLoss,
      takeProfit,
      status: 'OPEN',
      pnl: 0,
      pnlPct: 0,
      session: sessionStatus?.currentPrimarySession ?? 'off_hours',
      strategyId: activeStrategy.id,
      strategyName: activeStrategy.name,
      rationale: {
        whyConsidered: `Autonomous ${activeStrategy.name} signal detected on ${activeSymbol} (${timeframe.toUpperCase()}).`,
        marketConditions: `Automated rule evaluation across ${Math.min(260, activeBars.length)} bars.`,
        prevailingTrend: `${marketAnalysis?.trend ?? 'Intraday'} · ${signal.riskReward}R target.`,
        entryReasoning: signal.reason,
      },
      tradeDate: sessionStatus?.tradeDateLocal ?? new Date().toISOString().slice(0, 10),
    };

    const posTool = signal.side === 'LONG' ? 'long_pos' : 'short_pos';
    setDrawings((prev) => [
      ...prev,
      {
        id: `ai-auto-pos-${Date.now()}`,
        symbol: activeSymbol,
        tool: posTool,
        p1: { time: lastBar.time, price: entryPrice },
        p2: { time: lastBar.time, price: takeProfit },
        points: [{ time: lastBar.time, price: stopLoss }],
        color: signal.side === 'LONG' ? '#089981' : '#F23645',
        note: signal.reason,
      },
    ]);

    const persistAutoTrade = async () => {
      try {
        if (user?.uid) {
          await createTradeInFirestore(user.uid, tradePayload);
        } else {
          setTrades((prev) => [
            {
              id: `trade-auto-${Date.now()}`,
              ...tradePayload,
              executedAt: new Date().toISOString(),
              closedAt: new Date().toISOString(),
            },
            ...prev,
          ]);
        }
        const shortSym = activeSymbol.split(':')[1] || activeSymbol;
        const autoMsg: ChatMessage = {
          id: `msg-auto-enter-${Date.now()}`,
          role: 'assistant',
          content: `Auto-executed ${signal.side} ${shortSym} at ${entryPrice} (SL ${stopLoss}, TP ${takeProfit}, ${signal.riskReward}R) via ${activeStrategy.name}: ${signal.reason}`,
          symbol: activeSymbol,
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, autoMsg]);
        if (user?.uid) {
          saveChatMessageToFirestore(user.uid, {
            role: autoMsg.role,
            content: autoMsg.content,
            symbol: autoMsg.symbol,
          }).catch(() => {});
        }
      } finally {
        autoEnterInFlightRef.current = false;
      }
    };
    void persistAutoTrade();
  }, [
    autoTradeEnabled,
    replayMode,
    activeStrategy,
    activeBars,
    openTradesCount,
    tradesTodayCount,
    settings,
    symbols,
    activeSymbol,
    timeframe,
    sessionStatus,
    traderProfile.fictionalCapital,
    marketAnalysis?.trend,
    user?.uid,
  ]);

  const handleDeleteDoc = async (docId: string) => {
    if (user?.uid) await deleteKnowledgeDocFromFirestore(docId);
    else setDocuments((prev) => prev.filter((d) => d.id !== docId));
  };

  const handleDeleteStrategy = async (stratId: string) => {
    if (user?.uid) await deleteStrategyFromFirestore(stratId);
    else setStrategies((prev) => prev.filter((s) => s.id !== stratId));
    if (activeStrategyId === stratId) setActiveStrategyId('');
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGooglePopup();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in canceled.');
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      // ignore fullscreen denial in iframe
    }
  };

  const openHeaderPopover = (
    id: 'tv' | 'tf' | 'style' | 'layout' | 'save',
    e: React.MouseEvent<HTMLButtonElement>,
    alignRight = false,
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const estimatedWidth = id === 'tf' ? 384 : 240;
    const clampedLeft = alignRight
      ? Math.max(8, window.innerWidth - rect.right)
      : Math.max(8, Math.min(rect.left, window.innerWidth - estimatedWidth - 8));
    setHeaderPopover((prev) =>
      prev?.id === id
        ? null
        : {
            id,
            top: rect.bottom + 4,
            left: clampedLeft,
            alignRight,
          },
    );
  };

  const handleSnapshotChart = () => {
    try {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      const mainCanvas = canvases.sort(
        (a, b) => b.width * b.height - a.width * a.height,
      )[0];
      if (!mainCanvas) return;
      const url = mainCanvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${symbolShortName}-${timeframe}.png`;
      a.click();
    } catch {
      // ignore snapshot taint error if any
    }
  };

  const handleQuickSaveWorkspace = () => {
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const toggleRightDrawer = (drawer: Exclude<RightDrawerTab, 'none'>) => {
    setActiveTab('workspace');
    setRightDrawer((prev) => (prev === drawer ? 'none' : drawer));
  };

  const pendingProposalsCount = proposals.filter((p) => p.status === 'PENDING').length;
  const symbolMap = useMemo(() => new Map(symbols.map((s) => [s.symbol, s])), [symbols]);
  const activeMeta = symbolMap.get(activeSymbol);
  const symbolShortName = activeMeta?.name || activeSymbol.split(':')[1] || activeSymbol;
  const activeSymbolDrawingsCount = drawings.filter((d) => d.symbol === activeSymbol).length;
  const activeSymbolRedoCount = redoDrawings.filter((d) => d.symbol === activeSymbol).length;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-white dark:bg-[#131722] text-[#131722] dark:text-[#D1D4DC]">
      {/* TradingView Top Bar faithfully mirroring reference layout — zero overflow clipping, fixed popovers */}
      <header
        ref={headerRef}
        className="relative z-40 h-11 shrink-0 px-2 border-b border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] flex items-center justify-between gap-2 overflow-hidden select-none"
      >
        {/* Left Toolbar Group — cleanly scrolls horizontally instead of painting over the right group */}
        <div className="flex items-center gap-0.5 sm:gap-1 min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {/* Menu Button */}
          <button
            type="button"
            onClick={(e) => openHeaderPopover('tv', e)}
            title="StratView Menu"
            aria-label="StratView Menu"
            className={`w-8 h-8 shrink-0 rounded-md flex items-center justify-center transition-colors ${
              headerPopover?.id === 'tv'
                ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#131722] dark:text-white'
                : 'text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          </button>

          {/* Rounded-Pill Symbol Search (matches AAPL pill in TradingView screenshot) */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('workspace');
              setSymbolSearchOpen(true);
            }}
            title="Search Symbols (Forex, Metals, Crypto, Stocks)"
            className="h-8 pl-3 pr-1.5 rounded-full bg-[#F0F3FA] dark:bg-[#2A2E39] hover:bg-[#E6EBF5] dark:hover:bg-[#363A45] text-[#131722] dark:text-white font-semibold text-xs flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <span className="tracking-tight">{symbolShortName}</span>
            <span className="w-6 h-6 rounded-full flex items-center justify-center text-[#131722] dark:text-[#D1D4DC]">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <line x1="9" y1="4" x2="9" y2="20" />
                <rect x="6.5" y="7.5" width="5" height="8" rx="0.8" fill="white" className="dark:fill-[#2A2E39]" />
                <line x1="16" y1="5" x2="16" y2="19" />
                <rect x="13.5" y="9" width="5" height="6" rx="0.8" fill="white" className="dark:fill-[#2A2E39]" />
              </svg>
            </span>
          </button>

          {/* Compare / Add Symbol (+) Circle */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('workspace');
              setSymbolSearchOpen(true);
            }}
            title="Compare or Add Symbol"
            className="w-7 h-7 rounded-full border border-[#D1D4DC] dark:border-[#363A45] text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center justify-center shrink-0 transition-colors ml-0.5"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2]" />
          </button>

          <span className="h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-1 shrink-0" />

          {/* Top Navigation Pinned & Selected Timeframes + Chart Interval Dropdown */}
          <div className="flex items-center gap-0.5 shrink-0">
            {pinnedTopBarTimeframes.map((tf) => {
              const isSelected = tf === timeframe;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => {
                    setActiveTab('workspace');
                    setTimeframe(tf);
                  }}
                  title={`Switch timeframe to ${tf}`}
                  className={`h-7 px-2 rounded text-xs font-medium flex items-center justify-center whitespace-nowrap shrink-0 transition-colors ${
                    isSelected
                      ? 'bg-[#2962FF]/12 text-[#2962FF] font-semibold'
                      : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
                  }`}
                >
                  {TIMEFRAME_SHORT_LABELS[tf] || tf}
                </button>
              );
            })}
            <button
              type="button"
              onClick={(e) => {
                setTfSearchQuery('');
                openHeaderPopover('tf', e);
              }}
              title="All Chart Intervals"
              aria-label="All Chart Intervals"
              className={`h-7 w-6 rounded flex items-center justify-center shrink-0 transition-colors ${
                headerPopover?.id === 'tf'
                  ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#2962FF]'
                  : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
              }`}
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-0.5 shrink-0" />

          {/* Chart Style Candlestick Dropdown */}
          <button
            type="button"
            onClick={(e) => openHeaderPopover('style', e)}
            title="Chart Style"
            aria-label="Chart Style"
            className={`h-8 w-8 rounded flex items-center justify-center shrink-0 transition-colors ${
              headerPopover?.id === 'style'
                ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#2962FF]'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <CandlestickChart className="w-[18px] h-[18px] stroke-[1.6]" />
          </button>

          <span className="h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-0.5 shrink-0" />

          {/* Indicators */}
          <button
            type="button"
            onClick={() => {
              setIndicatorsModalTab('studies');
              setIndicatorsModalOpen(true);
            }}
            title="Indicators & Studies"
            className="h-8 px-2 rounded hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] text-[#131722] dark:text-[#D1D4DC] text-[13px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12l4-4 4 3 6-6 4 3" />
              <line x1="5" y1="20" x2="5" y2="16" />
              <line x1="10" y1="20" x2="10" y2="14" />
              <line x1="15" y1="20" x2="15" y2="13" />
              <line x1="20" y1="20" x2="20" y2="11" />
            </svg>
            <span className="hidden xl:inline">Indicators</span>
            {indicators.filter((i) => i.visible).length > 0 && (
              <span className="text-[11px] font-mono text-[#2962FF]">
                ({indicators.filter((i) => i.visible).length})
              </span>
            )}
            <ChevronDown className="w-3 h-3 text-[#787B86] hidden xl:inline" />
          </button>

          <span className="h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-0.5 shrink-0" />

          {/* Alert */}
          <button
            type="button"
            onClick={() => toggleRightDrawer('alerts')}
            title="Create Price Alert"
            className={`h-8 px-1.5 xl:px-2 rounded flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              rightDrawer === 'alerts'
                ? 'bg-[#2962FF]/10 text-[#2962FF]'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <AlarmClock className="w-[17px] h-[17px] stroke-[1.6]" />
            <span className="hidden 2xl:inline">Alert</span>
          </button>

          {/* Replay */}
          <button
            type="button"
            onClick={handleToggleReplayMode}
            title="Bar Replay & Practice Simulator"
            className={`h-8 px-1.5 xl:px-2 rounded text-[13px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
              replayMode !== 'idle' || aiFocusedControl === 'replay_btn'
                ? 'bg-[#2962FF] text-white'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            } ${aiFocusedControl === 'replay_btn' ? 'ring-2 ring-[#2962FF]/50 scale-[1.03]' : ''}`}
          >
            <Rewind className="w-[16px] h-[16px] stroke-[1.7]" />
            <span className="hidden xl:inline">Replay</span>
          </button>

          {/* Undo / Redo */}
          <button
            type="button"
            disabled={activeSymbolDrawingsCount === 0}
            onClick={handleUndoDrawing}
            title="Undo Drawing"
            className="hidden lg:flex w-7 h-7 rounded items-center justify-center text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] disabled:opacity-35 shrink-0"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={activeSymbolRedoCount === 0}
            onClick={handleRedoDrawing}
            title="Redo Drawing"
            className="hidden lg:flex w-7 h-7 rounded items-center justify-center text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] disabled:opacity-35 shrink-0"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right Toolbar Group (mirrors Layout, Save, Snapshot, Ideas/AI, Trade, Upload) */}
        <div className="flex items-center gap-1 shrink-0 pl-1.5 bg-white dark:bg-[#1E222D] border-l border-[#E0E3EB]/60 dark:border-[#2A2E39]/60">
          {/* Layout Square Button */}
          <button
            type="button"
            onClick={(e) => openHeaderPopover('layout', e, true)}
            title={`Chart Layout (${layoutMode})`}
            aria-label="Chart Layout"
            className={`h-8 w-8 rounded flex items-center justify-center transition-colors shrink-0 ${
              headerPopover?.id === 'layout'
                ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#2962FF]'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            {layoutMode === '1x1' ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="4" y="4" width="16" height="16" rx="2" />
              </svg>
            ) : layoutMode === '2x1' ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <line x1="12" y1="4" x2="12" y2="20" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <line x1="12" y1="4" x2="12" y2="20" />
                <line x1="4" y1="12" x2="20" y2="12" />
              </svg>
            )}
          </button>

          {/* Save Dropdown (contains Strategy switcher, Appearance, Profile, Google Auth) */}
          <button
            type="button"
            onClick={(e) => openHeaderPopover('save', e, true)}
            title="Save Workspace, Strategy & Account"
            className={`hidden lg:flex h-8 px-2 rounded text-[13px] font-medium items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              headerPopover?.id === 'save'
                ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#2962FF]'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <span>{savedNotice ? 'Saved' : 'Save'}</span>
            {savedNotice ? (
              <Check className="w-3.5 h-3.5 text-[#089981]" />
            ) : (
              <ChevronDown className="w-3 h-3 text-[#787B86]" />
            )}
          </button>

          <span className="hidden lg:block h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-0.5 shrink-0" />

          {/* Camera Snapshot */}
          <button
            type="button"
            onClick={handleSnapshotChart}
            title="Take Chart Snapshot (PNG)"
            className="hidden lg:flex w-8 h-8 rounded items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] shrink-0"
          >
            <Camera className="w-[17px] h-[17px] stroke-[1.6]" />
          </button>

          {/* Chart Properties / Gridlines Settings */}
          <button
            type="button"
            onClick={() => {
              setIndicatorsModalTab('appearance');
              setIndicatorsModalOpen(true);
            }}
            title="Chart Appearance & Gridlines"
            aria-label="Chart Appearance & Gridlines"
            className="hidden sm:flex w-8 h-8 rounded items-center justify-center text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] shrink-0"
          >
            <Settings className="w-[17px] h-[17px] stroke-[1.6]" />
          </button>

          {/* AI Desk / Strategy Ideas Lightbulb */}
          <button
            type="button"
            onClick={() => toggleRightDrawer('ai_chat')}
            title="AI Strategy Dialogue"
            aria-label="AI Strategy Dialogue"
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors shrink-0 relative ${
              activeTab === 'workspace' && rightDrawer === 'ai_chat'
                ? 'bg-[#2962FF]/15 text-[#2962FF]'
                : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <Lightbulb className="w-[17px] h-[17px] stroke-[1.6]" />
            {messages.length > 0 && rightDrawer !== 'ai_chat' && (
              <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#2962FF]" />
            )}
          </button>

          {/* Quick Sign In / Trader Name Pill */}
          {!user ? (
            <button
              type="button"
              onClick={handleSignIn}
              title="Sign in with Google / Gmail"
              className="hidden xl:flex h-8 px-2.5 rounded-full border border-[#E0E3EB] dark:border-[#363A45] text-[#2962FF] hover:bg-[#2962FF]/10 text-xs font-medium items-center gap-1 whitespace-nowrap transition-colors"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign in
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              title={user.email || 'Trader Profile'}
              className="hidden xl:flex h-8 px-2.5 rounded-full border border-[#E0E3EB] dark:border-[#363A45] text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] text-xs font-medium items-center whitespace-nowrap transition-colors"
            >
              {(traderProfile.preferredName || user.displayName || 'Trader').split(/\s+/)[0]}
            </button>
          )}

          {/* Trade Rounded Pill Button */}
          <button
            type="button"
            onClick={() => toggleRightDrawer('order')}
            className={`h-8 px-3 rounded-full border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              rightDrawer === 'order'
                ? 'border-[#2962FF] bg-[#2962FF]/10 text-[#2962FF]'
                : 'border-[#E0E3EB] dark:border-[#363A45] text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            Trade
          </button>

          {/* Dark Pill Action Button (replaces Upgrade in TradingView screenshot) */}
          <button
            type="button"
            onClick={() => setActiveTab((t) => (t === 'knowledge' ? 'workspace' : 'knowledge'))}
            className="h-8 px-3.5 rounded-full bg-[#131722] dark:bg-white text-white dark:text-[#131722] hover:opacity-90 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-opacity"
          >
            <Upload className="w-3.5 h-3.5 sm:hidden" />
            <span className="hidden sm:inline">
              {activeTab === 'knowledge' ? 'Chart' : 'Upload'}
            </span>
          </button>
        </div>
      </header>

      {/* Fixed-position Header Popovers (NEVER clipped by header or rendered behind chart) */}
      {headerPopover && (
        <div
          ref={headerPopoverRef}
          style={
            headerPopover.alignRight
              ? { top: headerPopover.top, right: headerPopover.left }
              : { top: headerPopover.top, left: headerPopover.left }
          }
          className="fixed z-[120] bg-white dark:bg-[#1E222D] border border-[#E0E3EB] dark:border-[#2A2E39] rounded-lg shadow-2xl py-1.5 text-xs"
        >
          {headerPopover.id === 'tv' && (
            <div className="w-60">
              <div className="px-3 py-1.5 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center justify-between">
                <span className="font-semibold text-[#131722] dark:text-white">
                  StratView Workspace
                </span>
                <button
                  type="button"
                  onClick={() => setDarkMode((v) => !v)}
                  className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white"
                  title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                >
                  {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                </button>
              </div>
              {(
                [
                  ['workspace', 'Supercharts Workspace', CandlestickChart],
                  ['knowledge', 'Knowledge Library (PDF/Book/YT)', BookOpen],
                  ['backtester', '2-Month Strategy Backtester', FlaskConical],
                  [
                    'coach',
                    pendingProposalsCount > 0 ? `AI Coach (${pendingProposalsCount})` : 'AI Coach & Agents',
                    BrainCircuit,
                  ],
                  ['ledger', `Trade Ledger (${trades.length})`, BarChart3],
                  ['settings', 'Trading & Session Settings', Settings],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveTab(id);
                    setHeaderPopover(null);
                  }}
                  className={`w-full px-3 py-2 text-left flex items-center gap-2 transition-colors ${
                    activeTab === id
                      ? 'bg-[#2962FF]/10 text-[#2962FF] font-medium'
                      : 'text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
              <div className="my-1 border-t border-[#E0E3EB] dark:border-[#2A2E39]" />
              <button
                type="button"
                onClick={() => {
                  setOnboardingOpen(true);
                  setHeaderPopover(null);
                }}
                className="w-full px-3 py-2 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2"
              >
                <Settings className="w-3.5 h-3.5 text-[#2962FF]" />
                Trader Profile & Onboarding
              </button>
              {user ? (
                <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] text-[#787B86]">
                    {user.displayName || user.email}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      signOutUser();
                      setHeaderPopover(null);
                    }}
                    className="text-[#F23645] hover:underline flex items-center gap-1 shrink-0"
                  >
                    <LogOut className="w-3 h-3" />
                    Sign Out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setHeaderPopover(null);
                    handleSignIn();
                  }}
                  className="w-full px-3 py-2 text-left text-[#2962FF] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2 font-medium"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign in with Google
                </button>
              )}
            </div>
          )}

          {headerPopover.id === 'tf' && (
            <div className="w-[min(352px,calc(100vw-16px))] p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#131722] dark:text-white">
                  Chart interval
                </span>
                <span className="text-[11px] text-[#787B86]">
                  Star intervals to pin on top bar
                </span>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#787B86] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={tfSearchQuery}
                  onChange={(e) => setTfSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    const shortcut = parseTimeframeShortcut(tfSearchQuery);
                    if (shortcut) {
                      setActiveTab('workspace');
                      setTimeframe(shortcut);
                      setHeaderPopover(null);
                      return;
                    }
                    const q = tfSearchQuery.trim().toLowerCase();
                    if (!q) return;
                    const firstMatch = TIMEFRAME_GROUPS.flatMap((g) => g.items).find(
                      (item) =>
                        item.label.toLowerCase().includes(q) ||
                        item.short.toLowerCase().includes(q) ||
                        item.id.toLowerCase().includes(q),
                    );
                    if (firstMatch) {
                      setActiveTab('workspace');
                      setTimeframe(firstMatch.id);
                      setHeaderPopover(null);
                    }
                  }}
                  placeholder="Search or add: 5m, 2h, 1D"
                  className="w-full h-8 pl-8 pr-2.5 text-xs rounded-md border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#131722] text-[#131722] dark:text-white placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#2962FF]"
                />
              </div>

              <div className="max-h-[360px] overflow-y-auto space-y-3 pr-0.5">
                {TIMEFRAME_GROUPS.map((group) => {
                  const q = tfSearchQuery.trim().toLowerCase();
                  const filteredItems = q
                    ? group.items.filter(
                        (item) =>
                          item.label.toLowerCase().includes(q) ||
                          item.short.toLowerCase().includes(q) ||
                          item.id.toLowerCase().includes(q),
                      )
                    : group.items;
                  if (filteredItems.length === 0) return null;

                  return (
                    <div key={group.label} className="space-y-1.5">
                      <div className="text-[10.5px] font-medium tracking-wider text-[#787B86] uppercase">
                        {group.label}
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {filteredItems.map((item) => {
                          const active = timeframe === item.id;
                          const isFav = favoriteTimeframes.includes(item.id);
                          const pillLabel =
                            item.id === '1d' ? '1D' : item.id === '1w' ? '1W' : item.short;

                          return (
                            <div
                              key={item.id}
                              className={`group relative h-8 rounded-md border transition-colors ${
                                active
                                  ? 'bg-[#2A2E39] dark:bg-white border-[#2A2E39] dark:border-white text-white dark:text-[#131722]'
                                  : 'bg-white dark:bg-[#131722] border-[#E0E3EB] dark:border-[#2A2E39] text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
                              }`}
                            >
                              <button
                                type="button"
                                title={item.label}
                                onClick={() => {
                                  setActiveTab('workspace');
                                  setTimeframe(item.id);
                                  setHeaderPopover(null);
                                }}
                                className="w-full h-full flex items-center justify-center text-[12px] font-medium pr-2"
                              >
                                {pillLabel}
                              </button>
                              <button
                                type="button"
                                title={isFav ? 'Remove from top bar favorites' : 'Pin to top bar'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleFavoriteTimeframe(item.id);
                                }}
                                className={`absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full flex items-center justify-center bg-white dark:bg-[#1E222D] border border-[#E0E3EB] dark:border-[#363A45] shadow-sm transition-opacity ${
                                  isFav || active
                                    ? 'opacity-100'
                                    : 'opacity-0 group-hover:opacity-100'
                                }`}
                              >
                                <Star
                                  className={`w-2.5 h-2.5 ${
                                    isFav
                                      ? 'fill-[#F59E0B] text-[#F59E0B]'
                                      : 'text-[#787B86]'
                                  }`}
                                />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {headerPopover.id === 'style' && (
            <div className="w-44">
              {(
                [
                  ['candles', 'Candles'],
                  ['hollow_candles', 'Hollow Candles'],
                  ['line', 'Line'],
                  ['area', 'Area'],
                ] as const
              ).map(([st, lbl]) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setChartStyle(st);
                    setHeaderPopover(null);
                  }}
                  className={`w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] ${
                    chartStyle === st
                      ? 'text-[#2962FF] font-semibold'
                      : 'text-[#131722] dark:text-[#D1D4DC]'
                  }`}
                >
                  <span>{lbl}</span>
                  {chartStyle === st && <Check className="w-3.5 h-3.5" />}
                </button>
              ))}
            </div>
          )}

          {headerPopover.id === 'layout' && (
            <div className="w-36">
              {(
                [
                  ['1x1', 'Single (1x1)'],
                  ['2x1', 'Split (2x1)'],
                  ['2x2', 'Quad (2x2)'],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setLayoutMode(m);
                    if (m === '1x1') setActivePaneIdx(0);
                    setHeaderPopover(null);
                  }}
                  className={`w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] ${
                    layoutMode === m
                      ? 'text-[#2962FF] font-semibold'
                      : 'text-[#131722] dark:text-[#D1D4DC]'
                  }`}
                >
                  <span>{lbl}</span>
                  {layoutMode === m && <Check className="w-3.5 h-3.5" />}
                </button>
              ))}
            </div>
          )}

          {headerPopover.id === 'save' && (
            <div className="w-60">
              <button
                type="button"
                onClick={() => {
                  handleQuickSaveWorkspace();
                  setHeaderPopover(null);
                }}
                className="w-full px-3 py-2 text-left text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2 font-medium"
              >
                <Check className="w-3.5 h-3.5 text-[#089981]" />
                Save Workspace Layout
              </button>

              <div className="px-3 pt-2 pb-1 text-[10px] font-mono uppercase text-[#787B86]">
                Active Strategy
              </div>
              <div className="px-2.5 pb-2">
                <select
                  value={activeStrategyId}
                  onChange={(e) => {
                    if (e.target.value === '__upload__') {
                      setActiveTab('knowledge');
                    } else {
                      setActiveStrategyId(e.target.value);
                    }
                    setHeaderPopover(null);
                  }}
                  className="w-full h-8 px-2 text-xs rounded border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#131722] text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
                >
                  <option value="">No Strategy Loaded</option>
                  {strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                  <option value="__upload__">+ Upload PDF / Video / Book...</option>
                </select>
              </div>

              <div className="my-1 border-t border-[#E0E3EB] dark:border-[#2A2E39]" />

              <div className="px-3 pt-1 pb-1 text-[10px] font-mono uppercase text-[#787B86]">
                Gridlines
              </div>
              <label className="w-full px-3 py-1 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center justify-between cursor-pointer">
                <span>Vertical Gridlines</span>
                <input
                  type="checkbox"
                  checked={appearance.showVertGrid ?? appearance.showGrid}
                  onChange={(e) => {
                    const vert = e.target.checked;
                    const horz = appearance.showHorzGrid ?? appearance.showGrid;
                    setAppearance((prev) => ({
                      ...prev,
                      showVertGrid: vert,
                      showGrid: vert || horz,
                    }));
                  }}
                />
              </label>
              <label className="w-full px-3 py-1 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center justify-between cursor-pointer">
                <span>Horizontal Gridlines</span>
                <input
                  type="checkbox"
                  checked={appearance.showHorzGrid ?? appearance.showGrid}
                  onChange={(e) => {
                    const horz = e.target.checked;
                    const vert = appearance.showVertGrid ?? appearance.showGrid;
                    setAppearance((prev) => ({
                      ...prev,
                      showHorzGrid: horz,
                      showGrid: vert || horz,
                    }));
                  }}
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  setIndicatorsModalTab('appearance');
                  setIndicatorsModalOpen(true);
                  setHeaderPopover(null);
                }}
                className="w-full px-3 py-1.5 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2"
              >
                <Settings className="w-3.5 h-3.5 text-[#787B86]" />
                Chart Appearance
              </button>
              <button
                type="button"
                onClick={() => {
                  toggleFullscreen();
                  setHeaderPopover(null);
                }}
                className="w-full px-3 py-1.5 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5 text-[#787B86]" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5 text-[#787B86]" />
                )}
                {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Mode'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDarkMode((v) => !v);
                  setHeaderPopover(null);
                }}
                className="w-full px-3 py-1.5 text-left text-[#131722] dark:text-[#D1D4DC] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2"
              >
                {darkMode ? (
                  <Sun className="w-3.5 h-3.5 text-[#787B86]" />
                ) : (
                  <Moon className="w-3.5 h-3.5 text-[#787B86]" />
                )}
                {darkMode ? 'Light Theme' : 'Dark Theme'}
              </button>

              <div className="my-1 border-t border-[#E0E3EB] dark:border-[#2A2E39]" />

              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    signOutUser();
                    setHeaderPopover(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[#F23645] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out ({(traderProfile.preferredName || user.displayName || user.email || 'User').split(/\s+/)[0]})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setHeaderPopover(null);
                    handleSignIn();
                  }}
                  className="w-full px-3 py-2 text-left text-[#2962FF] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] flex items-center gap-2 font-medium"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign in with Google
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {authError && (
        <div className="relative z-40 px-4 py-1.5 text-xs bg-[#F23645]/10 text-[#F23645] border-b border-[#F23645]/30 flex items-center justify-between gap-2">
          <span>{authError}</span>
          <button
            type="button"
            onClick={() => setAuthError(null)}
            aria-label="Dismiss auth error"
            className="p-0.5 rounded hover:bg-[#F23645]/15 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {persistenceWarning && (
        <div className="relative z-40 px-4 py-2 text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-b border-amber-500/30 flex items-center justify-between gap-3">
          <div className="min-w-0 truncate">
            <span className="font-medium">Analysis saved locally — cloud sync incomplete.</span>{' '}
            <span className="opacity-80">
              Retry saves directly without rerunning AI analysis ({persistenceWarning.attemptCount} attempt{persistenceWarning.attemptCount === 1 ? '' : 's'}).
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={retryingPersistence}
              onClick={handleRetryPersistence}
              className="px-2.5 py-1 text-xs font-medium bg-amber-500 text-white rounded hover:bg-amber-600 disabled:opacity-60 transition-colors shadow-sm"
            >
              {retryingPersistence ? 'Retrying…' : 'Retry saving'}
            </button>
            <button
              type="button"
              aria-label="Dismiss persistence warning"
              onClick={() => {
                if (user?.uid) clearPendingPersistenceDraft(user.uid);
                setPersistenceWarning(null);
              }}
              className="p-0.5 rounded hover:bg-amber-500/20"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Body */}
      <main className="flex-1 min-h-0 flex">
        {/* Left Main Content Area (Supercharts Workspace or Sub-views) */}
        <div className="flex-1 min-w-0 flex flex-col">
          {activeTab === 'workspace' && (
            <div className="flex-1 min-h-0 flex">
              {/* TradingView Left Drawing Toolbar (faithful replica of reference image with flyouts, eye, lock, trash) */}
              <div className="hidden md:flex h-full shrink-0">
                <DrawingToolbar
                  activeTool={activeTool}
                  onSelectTool={setActiveTool}
                  magnetMode={magnetEnabled}
                  onToggleMagnet={() => setMagnetEnabled((v) => !v)}
                  stayInDrawingMode={stayInDrawingMode}
                  onToggleStayInDrawingMode={() => setStayInDrawingMode((v) => !v)}
                  drawingsLocked={drawingsLocked}
                  onToggleLockDrawings={() => setDrawingsLocked((v) => !v)}
                  drawingsHidden={drawingsHidden}
                  onToggleHideDrawings={() => setDrawingsHidden((v) => !v)}
                  drawingsCount={activeSymbolDrawingsCount}
                  onClearDrawings={() =>
                    setDrawings((prev) => prev.filter((d) => d.symbol !== activeSymbol))
                  }
                  darkMode={darkMode}
                />
              </div>

              {/* Center Chart Canvas + Interactive Replay Simulator */}
              <section className="relative flex-1 min-w-0 flex flex-col overflow-hidden">
                {/* Mobile Compact Drawing & Feature Strip (< md) */}
                <div className="md:hidden h-9 shrink-0 px-2 border-b border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#181C27] flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {(
                    [
                      ['cursor', Crosshair, 'Cursor'],
                      ['trendline', TrendingUp, 'Trend'],
                      ['horizontal', Minus, 'S/R'],
                      ['fib', Percent, 'Fib'],
                      ['ruler', Ruler, 'Measure'],
                      ['long_pos', TrendingUp, 'Long'],
                      ['short_pos', TrendingDown, 'Short'],
                    ] as Array<[DrawingToolType, typeof Crosshair, string]>
                  ).map(([toolId, Icon, label]) => (
                    <button
                      key={toolId}
                      type="button"
                      title={label}
                      onClick={() => setActiveTool(toolId)}
                      className={`h-7 px-2 rounded flex items-center gap-1 text-[11px] shrink-0 ${
                        activeTool === toolId
                          ? 'bg-[#2962FF] text-white'
                          : 'text-[#434651] dark:text-[#B2B5BE]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  ))}
                  <button
                    type="button"
                    title="Snap Magnet"
                    onClick={() => setMagnetEnabled((v) => !v)}
                    className={`h-7 px-2 rounded shrink-0 ${
                      magnetEnabled ? 'bg-[#2962FF]/15 text-[#2962FF]' : 'text-[#787B86]'
                    }`}
                  >
                    <Magnet className="w-3.5 h-3.5" />
                  </button>
                  <span className="h-4 border-l border-[#E0E3EB] dark:border-[#2A2E39] mx-0.5 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setActiveTab('backtester')}
                    className="h-7 px-2 rounded text-[11px] font-medium text-[#2962FF] whitespace-nowrap shrink-0"
                  >
                    Backtest
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('knowledge')}
                    className="h-7 px-2 rounded text-[11px] font-medium text-[#131722] dark:text-[#D1D4DC] whitespace-nowrap shrink-0"
                  >
                    PDF / YT
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('coach')}
                    className="h-7 px-2 rounded text-[11px] font-medium text-[#131722] dark:text-[#D1D4DC] whitespace-nowrap shrink-0"
                  >
                    AI Coach
                  </button>
                </div>
                <div
                  className={`flex-1 min-h-0 grid gap-px bg-[#E0E3EB] dark:bg-[#2A2E39] ${
                    layoutMode === '1x1'
                      ? 'grid-cols-1 grid-rows-1'
                      : layoutMode === '2x1'
                        ? 'grid-cols-2 grid-rows-1'
                        : 'grid-cols-2 grid-rows-2'
                  }`}
                >
                  {visiblePaneSpecs.map((pane, idx) => {
                    const isFocused = idx === activePaneIdx;
                    const fullPaneBars = barsByKey[`${pane.symbol}:${pane.timeframe}`] ?? [];
                    const isReplayPane = pane.symbol === activeSymbol && replayMode === 'playing' && replayTime !== null;
                    const displayedBars = (() => {
                      if (isReplayPane) {
                        const sliced = fullPaneBars.filter((b) => b.time <= replayTime);
                        return sliced.length > 0 ? sliced : fullPaneBars.slice(0, 1);
                      }
                      return fullPaneBars;
                    })();
                    const paneMeta = symbolMap.get(pane.symbol);

                    return (
                      <div
                        key={pane.id}
                        onClick={() => setActivePaneIdx(idx)}
                        className={`relative bg-white dark:bg-[#131722] min-h-0 flex flex-col ${
                          layoutMode !== '1x1' && isFocused ? 'ring-1 ring-inset ring-[#2962FF]' : ''
                        }`}
                      >
                        {loadingChart && fullPaneBars.length === 0 ? (
                          <div className="flex-1 flex items-center justify-center text-xs font-mono text-[#787B86]">
                            Loading historical data for {pane.symbol}...
                          </div>
                        ) : (
                          <TradingViewChart
                            symbol={pane.symbol}
                            symbolDescription={paneMeta?.description || pane.symbol}
                            exchange={paneMeta?.exchange}
                            pricescale={paneMeta?.pricescale}
                            timeframe={pane.timeframe}
                            bars={displayedBars}
                            htfBars={(() => {
                              const paneHierarchy = resolveTraderTimeframeHierarchy(
                                activeStrategy,
                                pane.timeframe,
                              );
                              const biasTf = paneHierarchy.biasTimeframe;
                              if (biasTf && biasTf !== pane.timeframe) {
                                const resolved = barsByKey[`${pane.symbol}:${biasTf}`];
                                if (resolved && resolved.length > 0) return resolved;
                              }
                              return !['1d', '1w', '1M', '3M', '6M', '12M'].includes(pane.timeframe)
                                ? barsByKey[`${pane.symbol}:1d`] ?? []
                                : [];
                            })()}
                            marketStatus={
                              paneMeta ? sessionStatus?.marketHours?.[paneMeta.market] : undefined
                            }
                            overlays={isFocused ? overlays : null}
                            customStudies={isFocused ? customStudies : []}
                            activeStrategy={isFocused ? activeStrategy : null}
                            trades={trades}
                            backtestTrades={(() => {
                              if (!isFocused || !overlayBacktestOnChart || replayMode !== 'idle' || !latestBacktest) {
                                return [];
                              }
                              return doesBacktestOverlayMatchPane(
                                latestBacktest,
                                { symbol: pane.symbol, timeframe: pane.timeframe },
                                activeStrategy,
                                fullPaneBars,
                              )
                                ? latestBacktest.trades
                                : [];
                            })()}
                            backtestResult={(() => {
                              if (!isFocused || !overlayBacktestOnChart || replayMode !== 'idle' || !latestBacktest) {
                                return null;
                              }
                              return doesBacktestOverlayMatchPane(
                                latestBacktest,
                                { symbol: pane.symbol, timeframe: pane.timeframe },
                                activeStrategy,
                                fullPaneBars,
                              )
                                ? latestBacktest
                                : null;
                            })()}
                            backtestLifecycle={isFocused ? backtestLifecycle : 'idle'}
                            backtestStatusMessage={isFocused ? backtestStatusMessage : null}
                            backtestError={isFocused ? backtestError : null}
                            onRetryBacktest={
                              isFocused
                                ? () => {
                                    inFlightBacktestFpRef.current = '';
                                    setBacktestRetryNonce((n) => n + 1);
                                  }
                                : undefined
                            }
                            onDismissBacktestOverlay={() => setOverlayBacktestOnChart(false)}
                            replayTrades={
                              pane.symbol === activeSymbol && replayMode === 'playing' ? replayTrades : []
                            }
                            replaySelecting={isFocused && replayMode === 'selecting'}
                            replayActive={pane.symbol === activeSymbol && replayMode === 'playing'}
                            onSelectReplayStartTime={
                              isFocused ? handleSelectReplayStartTime : undefined
                            }
                            timezone={settings.timezone}
                            activeSessions={settings.activeSessions}
                            appearance={appearance}
                            chartStyle={chartStyle}
                            darkMode={darkMode}
                            chartMode={chartMode}
                            focusTimestamp={isFocused ? focusTimestamp : null}
                            onClearFocusTimestamp={isFocused ? () => setFocusTimestamp(null) : undefined}
                            activeTool={isFocused ? activeTool : 'cursor'}
                            onSelectTool={isFocused ? setActiveTool : undefined}
                            drawings={drawings}
                            onAddDrawing={handleAddDrawing}
                            onUpdateDrawing={handleUpdateDrawing}
                            onDeleteDrawing={handleDeleteDrawing}
                            onClearDrawings={() =>
                              setDrawings((prev) => prev.filter((d) => d.symbol !== pane.symbol))
                            }
                            onOpenSettingsModal={() => {
                              setIndicatorsModalTab('appearance');
                              setIndicatorsModalOpen(true);
                            }}
                            magnetEnabled={magnetEnabled}
                            stayInDrawingMode={stayInDrawingMode}
                            drawingsLocked={drawingsLocked}
                            onToggleLockDrawings={() => setDrawingsLocked((v) => !v)}
                            drawingsHidden={drawingsHidden}
                            compact={layoutMode !== '1x1'}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Interactive Multi-Timeframe Bar Replay Bar (No inline Buy/Sell buttons) */}
                <ReplaySimulatorBar
                  mode={replayMode}
                  isPlaying={replayPlaying}
                  speed={replaySpeed}
                  currentBar={currentReplayBar}
                  currentIndex={replayIndex}
                  totalBars={activeBars.length}
                  replayTrades={replayTrades}
                  replayEquity={replayEquity}
                  startingCapital={replayStartingCapital}
                  timeframeLabel={timeframe}
                  onChangeStartingCapital={(amt) => {
                    setReplayStartingCapital(amt);
                    setReplayEquity(amt);
                  }}
                  onJumpPreset={handleJumpReplayPreset}
                  onScrubIndex={(idx) => {
                    setReplayPlaying(false);
                    const targetBar = activeBars[Math.max(0, Math.min(activeBars.length - 1, idx))];
                    if (targetBar) setReplayTime(targetBar.time);
                  }}
                  onTogglePlay={() => setReplayPlaying((p) => !p)}
                  onStepForward={handleStepForwardReplay}
                  onChangeSpeed={setReplaySpeed}
                  onCloseOpenReplayTrade={handleCloseOpenReplayTrade}
                  onResetReplay={() => {
                    stopLiveAiReplay();
                    setReplayMode('selecting');
                    setReplayTime(null);
                    setReplayTrades([]);
                    setReplayEquity(replayStartingCapital);
                  }}
                  onFinishReplay={() => {
                    stopLiveAiReplay();
                    handleFinishReplay();
                  }}
                  onExitReplay={() => {
                    stopLiveAiReplay();
                    setReplayMode('idle');
                    setReplayTime(null);
                  }}
                  onOpenTradePanel={() => {
                    setRightDrawer('order');
                  }}
                  aiStatusText={aiReplayStatus}
                  aiFocusedControl={
                    aiFocusedControl === 'period_selector' || aiFocusedControl === 'step_btn'
                      ? aiFocusedControl
                      : null
                  }
                  onStopAiReplay={stopLiveAiReplay}
                />

                {/* Collapsible Bottom Dock — only rendered when opened so chart has 100% height by default */}
                {bottomDockOpen && (
                  <BottomTradingDock
                    isOpen={bottomDockOpen}
                    activeTab={bottomDockTab}
                    activeSymbol={activeSymbol}
                    timeframe={timeframe}
                    activeStrategy={activeStrategy}
                    latestBacktest={latestBacktest}
                    trades={trades}
                    currentPrices={currentPrices}
                    allowedMarkets={settings.allowedMarkets}
                    onToggleOpen={() => setBottomDockOpen((v) => !v)}
                    onChangeTab={setBottomDockTab}
                    onSelectSymbol={(sym) => {
                      setActiveSymbol(sym);
                      setOverlayBacktestOnChart(false);
                    }}
                    onCompilePineStrategy={handleCompilePineStrategy}
                    onUpdateStrategyPineMeta={handleUpdateStrategyPineMeta}
                    onOpenFullBacktester={() => setActiveTab('backtester')}
                    onCloseTrade={handleCloseTrade}
                  />
                )}
              </section>

              {/* On-Demand Slide-Over Right Drawer (Clean solid overlay on mobile with zero chart bleed-through; side panel on md+) */}
              {rightDrawer !== 'none' && (
                <div className="fixed inset-x-0 top-11 bottom-0 z-50 md:static md:inset-auto md:z-auto md:w-[340px] lg:w-[372px] shrink-0 h-[calc(100dvh-2.75rem)] md:h-full overflow-hidden bg-white dark:bg-[#1E222D] md:shadow-none shadow-2xl">
                  {(rightDrawer === 'watchlist' ||
                    rightDrawer === 'alerts' ||
                    rightDrawer === 'order') && (
                    <WatchlistAlertsDock
                      initialTab={rightDrawer}
                      watchlists={allowedWatchlists}
                      activeWatchlistId={activeWatchlistId}
                      allSymbols={allowedSymbols}
                      activeSymbol={activeSymbol}
                      currentPrices={currentPrices}
                      quotes={quotesBySymbol}
                      sessionStatus={sessionStatus}
                      alerts={alerts}
                      marketAnalysis={marketAnalysis}
                      settings={settings}
                      tradesTodayCount={tradesTodayCount}
                      onSelectWatchlist={setActiveWatchlistId}
                      onSelectSymbol={(sym) => {
                        setActiveSymbol(sym);
                        setOverlayBacktestOnChart(false);
                      }}
                      onCreateWatchlist={handleCreateWatchlist}
                      onRenameWatchlist={handleRenameWatchlist}
                      onDeleteWatchlist={handleDeleteWatchlist}
                      onToggleFlagSymbol={(wlId, sym) =>
                        handleMutateWatchlist(wlId, (wl) => ({
                          ...wl,
                          flaggedSymbols: wl.flaggedSymbols.includes(sym)
                            ? wl.flaggedSymbols.filter((s) => s !== sym)
                            : [...wl.flaggedSymbols, sym],
                        }))
                      }
                      onRemoveSymbolFromWatchlist={(wlId, sym) =>
                        handleMutateWatchlist(wlId, (wl) => ({
                          ...wl,
                          symbols: wl.symbols.filter((s) => s !== sym),
                          flaggedSymbols: wl.flaggedSymbols.filter((s) => s !== sym),
                        }))
                      }
                      onOpenSymbolSearch={() => setSymbolSearchOpen(true)}
                      onCreateAlert={handleCreateAlert}
                      onToggleAlertStatus={handleToggleAlertStatus}
                      onDeleteAlert={handleDeleteAlert}
                      onPlacePaperOrder={handlePlacePaperOrder}
                      replayActive={replayMode === 'playing'}
                      replayPrice={currentReplayBar?.close ?? null}
                      replayEquity={replayEquity}
                      fictionalCapital={traderProfile.fictionalCapital}
                      openReplayTrade={openReplayTrade}
                      onPlaceReplayOrder={handlePlaceReplayOrder}
                      onCloseReplayTrade={handleCloseOpenReplayTrade}
                      aiOrderPreview={aiOrderPreview}
                      onClose={() => setRightDrawer('none')}
                    />
                  )}

                  {rightDrawer === 'ai_chat' && (
                    <AiChatPanel
                      messages={messages}
                      activeSymbol={activeSymbol}
                      activeStrategy={activeStrategy}
                      marketAnalysis={marketAnalysis}
                      sessionStatus={sessionStatus}
                      settings={settings}
                      tradesTodayCount={tradesTodayCount}
                      traderName={traderProfile.preferredName || user?.displayName || ''}
                      onSendMessage={handleSendChatMessage}
                      onOpenKnowledgeBase={() => setActiveTab('knowledge')}
                      onQuickUploadFile={handleQuickFileInChat}
                      onQuickUploadYouTube={handleQuickYouTubeInChat}
                      onViewBacktestOnChart={(sym, tf) => {
                        setActiveSymbol(sym);
                        setTimeframe(tf);
                        setOverlayBacktestOnChart(true);
                        if (latestBacktest?.trades.length) {
                          setFocusTimestamp(latestBacktest.trades[latestBacktest.trades.length - 1].entryTime);
                        }
                        setActiveTab('workspace');
                      }}
                      onWatchLiveReplay={() => {
                        void startLiveAiReplay({
                          symbol: latestBacktest?.symbol || activeSymbol,
                          timeframe: latestBacktest?.timeframe || timeframe,
                          plannedTrades: latestBacktest?.trades,
                        });
                      }}
                      onResumeWorkflow={handleResumeWorkflowRun}
                      onCancelWorkflow={handleCancelWorkflowRun}
                      autoTradeEnabled={autoTradeEnabled}
                      onToggleAutoTrade={() => setAutoTradeEnabled((v) => !v)}
                      onClose={() => setRightDrawer('none')}
                    />
                  )}

                  {rightDrawer === 'objects' && (
                    <aside className="h-full flex flex-col border-l border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="px-3.5 py-2.5 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#131722] dark:text-white flex items-center gap-2">
                          <Layers className="w-4 h-4 text-[#2962FF]" />
                          Object Tree & Active Strategy
                        </span>
                        <button
                          type="button"
                          onClick={() => setRightDrawer('none')}
                          className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
                        <div className="space-y-2">
                          <div className="text-[11px] font-mono uppercase text-[#787B86]">
                            Active Uploaded Strategy
                          </div>
                          {activeStrategy ? (
                            <div className="p-2.5 rounded border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] space-y-1">
                              <div className="font-semibold text-[#131722] dark:text-white">
                                {activeStrategy.name}
                              </div>
                              <div className="text-[11px] text-[#787B86]">
                                Source: {activeStrategy.sourceLabel}
                              </div>
                              <div className="flex items-center justify-between pt-1">
                                <button
                                  type="button"
                                  onClick={() => setActiveStrategyId('')}
                                  className="text-[11px] text-[#F23645] hover:underline"
                                >
                                  Unload from chart
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab('backtester')}
                                  className="text-[11px] text-[#2962FF] hover:underline"
                                >
                                  2M Backtest →
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="p-2.5 rounded border border-dashed border-[#E0E3EB] dark:border-[#2A2E39] text-[#787B86] space-y-2">
                              <p>No strategy loaded on chart. Upload your PDF, book, or YouTube video.</p>
                              <button
                                type="button"
                                onClick={() => setActiveTab('knowledge')}
                                className="text-[#2962FF] font-medium hover:underline"
                              >
                                Open Knowledge Library →
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[11px] font-mono uppercase text-[#787B86]">
                            <span>Indicators ({indicators.length})</span>
                            <button
                              type="button"
                              onClick={() => {
                                setIndicatorsModalTab('studies');
                                setIndicatorsModalOpen(true);
                              }}
                              className="text-[#2962FF] hover:underline normal-case font-sans"
                            >
                              + Add
                            </button>
                          </div>
                          {indicators.length === 0 ? (
                            <div className="text-[#787B86] text-[11px]">No overlays added.</div>
                          ) : (
                            <div className="divide-y divide-[#E0E3EB] dark:divide-[#2A2E39] border border-[#E0E3EB] dark:border-[#2A2E39] rounded">
                              {indicators.map((ind) => (
                                <div key={ind.id} className="px-2.5 py-1.5 flex items-center justify-between">
                                  <span className="font-mono">{ind.label}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setIndicators((prev) => prev.filter((item) => item.id !== ind.id))
                                    }
                                    className="text-[#787B86] hover:text-[#F23645]"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="space-y-2">
                          <div className="text-[11px] font-mono uppercase text-[#787B86]">
                            Drawings on {symbolShortName} ({activeSymbolDrawingsCount})
                          </div>
                          {activeSymbolDrawingsCount === 0 ? (
                            <div className="text-[#787B86] text-[11px]">No drawings on this symbol.</div>
                          ) : (
                            <div className="divide-y divide-[#E0E3EB] dark:divide-[#2A2E39] border border-[#E0E3EB] dark:border-[#2A2E39] rounded">
                              {drawings
                                .filter((d) => d.symbol === activeSymbol)
                                .map((d) => (
                                  <div key={d.id} className="px-2.5 py-1.5 flex items-center justify-between">
                                    <span className="font-mono uppercase text-[11px]">
                                      {d.tool.replace('_', ' ')} @ {d.p1.price}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteDrawing(d.id)}
                                      className="text-[#787B86] hover:text-[#F23645]"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </aside>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'knowledge' && (
            <KnowledgeBaseView
              documents={documents}
              strategies={strategies}
              activeStrategyId={activeStrategyId}
              activeSymbol={activeSymbol}
              onAnalyzeSource={handleAnalyzeKnowledgeSource}
              onSelectStrategy={(id) => {
                setActiveStrategyId(id);
                setActiveTab('workspace');
              }}
              onSendToBacktest={(id) => {
                setActiveStrategyId(id);
                setActiveTab('backtester');
              }}
              onApproveStrategySpec={async (id) => {
                const target = strategies.find((s) => s.id === id);
                if (!target?.compilerSpec) return;
                const version = Math.max(1, target.strategyVersion ?? 1);
                const updatedSpec: CompiledStrategySpec = {
                  ...target.compilerSpec,
                  learning_stage: '03_IMPLEMENTED',
                  implementation_spec: target.compilerSpec.implementation_spec
                    ? {
                        ...target.compilerSpec.implementation_spec,
                        approval_status: 'APPROVED',
                      }
                    : undefined,
                };
                setStrategies((prev) =>
                  prev.map((s) =>
                    s.id === id
                      ? {
                          ...s,
                          approvalStatus: 'APPROVED',
                          latestApprovedVersion: version,
                          compilerSpec: updatedSpec,
                          updatedAt: new Date().toISOString(),
                        }
                      : s,
                  ),
                );
                if (user?.uid) {
                  await approveStrategyVersionInFirestore(
                    user.uid,
                    { ...target, compilerSpec: updatedSpec },
                    `Trader approved strategy v${version}`,
                  );
                } else {
                  writeStrategyPineMeta([target.id, `name:${target.name}`], { compilerSpec: updatedSpec });
                }
              }}
              onAddSpecRevisionNote={async (id, note) => {
                const target = strategies.find((s) => s.id === id);
                if (!target?.compilerSpec?.implementation_spec) return;
                const spec = target.compilerSpec.implementation_spec;
                const nextVersion = Math.max(1, target.strategyVersion ?? 1) + 1;
                const updatedSpec: CompiledStrategySpec = {
                  ...target.compilerSpec,
                  learning_stage: '02_SPEC_PENDING',
                  implementation_spec: {
                    ...spec,
                    approval_status: 'REVISION_REQUESTED',
                    revision_number: nextVersion,
                    revision_notes: [
                      ...(spec.revision_notes || []),
                      { note, createdAt: new Date().toISOString() },
                    ].slice(-20),
                  },
                };
                setStrategies((prev) =>
                  prev.map((s) =>
                    s.id === id
                      ? {
                          ...s,
                          strategyVersion: nextVersion,
                          approvalStatus: 'REVISION_REQUESTED',
                          compilerSpec: updatedSpec,
                          updatedAt: new Date().toISOString(),
                        }
                      : s,
                  ),
                );
                if (user?.uid) {
                  await recordStrategyRevisionInFirestore(
                    user.uid,
                    target,
                    note,
                    updatedSpec,
                    'user_revision',
                  );
                } else {
                  writeStrategyPineMeta([target.id, `name:${target.name}`], { compilerSpec: updatedSpec });
                }
              }}
              onValidateStrategy={async (id) => {
                const target = strategies.find((s) => s.id === id);
                if (!target) throw new Error('Strategy not found.');
                const res = await fetch('/api/strategies/validate', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    strategy: target,
                    symbol: activeSymbol,
                    timeframe: target.timeframe || timeframe,
                  }),
                });
                const json = (await res.json()) as { report?: StrategyValidationReport; error?: string };
                if (!res.ok || !json.report) {
                  throw new Error(json.error || 'Strategy validation failed.');
                }
                const report = json.report;
                const updatedSpec: CompiledStrategySpec | undefined = target.compilerSpec
                  ? {
                      ...target.compilerSpec,
                      learning_stage:
                        report.overallStatus === 'BLOCKED'
                          ? target.compilerSpec.learning_stage
                          : '04_VALIDATED',
                      validation_report: report,
                    }
                  : undefined;
                setStrategies((prev) =>
                  prev.map((s) =>
                    s.id === id && updatedSpec
                      ? {
                          ...s,
                          compilerSpec: updatedSpec,
                          executionRestricted: computeExecutionRestricted({ ...s, compilerSpec: updatedSpec }),
                          updatedAt: new Date().toISOString(),
                        }
                      : s,
                  ),
                );
                if (user?.uid) {
                  await recordStrategyValidationInFirestore(user.uid, target, report);
                } else if (updatedSpec) {
                  writeStrategyPineMeta([target.id, `name:${target.name}`], { compilerSpec: updatedSpec });
                }
              }}
              onRunParityAudit={async (id) => {
                const target = strategies.find((s) => s.id === id);
                if (!target) throw new Error('Strategy not found.');
                const res = await fetch('/api/strategies/parity', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    strategy: target,
                    symbol: activeSymbol,
                    timeframe: target.timeframe || timeframe,
                  }),
                });
                const json = (await res.json()) as {
                  audit?: PineCodeAuditReport;
                  parity?: StrategyParityReport;
                  error?: string;
                };
                if (!res.ok || !json.audit || !json.parity) {
                  throw new Error(json.error || 'Audit & parity verification failed.');
                }
                if (user?.uid) {
                  await Promise.all([
                    recordStrategyAuditInFirestore(user.uid, target, json.audit),
                    recordStrategyParityInFirestore(user.uid, target, json.parity),
                  ]);
                }
                return { audit: json.audit, parity: json.parity };
              }}
              onVerifyTradingViewCsv={async (id, csvText) => {
                const target = strategies.find((s) => s.id === id);
                if (!target) throw new Error('Strategy not found.');
                const res = await fetch('/api/strategies/verify-tradingview', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    strategy: target,
                    symbol: activeSymbol,
                    timeframe: target.timeframe || timeframe,
                    csvText,
                  }),
                });
                const json = (await res.json()) as {
                  report?: ExternalTradingViewVerificationReport;
                  error?: string;
                };
                if (!res.ok || !json.report) {
                  throw new Error(json.error || 'TradingView CSV verification failed.');
                }
                if (user?.uid) {
                  const savedEntry = await recordTradingViewVerificationInFirestore(
                    user.uid,
                    target,
                    json.report,
                  );
                  setStrategies((prev) =>
                    prev.map((s) =>
                      s.id === id
                        ? {
                            ...s,
                            tvVerificationHistory: [
                              savedEntry,
                              ...(s.tvVerificationHistory || []),
                            ].slice(0, 30),
                          }
                        : s,
                    ),
                  );
                }
                return json.report;
              }}
              workflowRuns={workflowRuns}
              onReviseWorkflowStage={handleReviseWorkflowStage}
              onResumeWorkflowRun={handleResumeWorkflowRun}
              onCancelWorkflowRun={handleCancelWorkflowRun}
              onLoadStrategyHistory={
                user?.uid
                  ? async (id) => {
                      const hist = await fetchStrategyHistory(user.uid, id);
                      return { tvVerifications: hist.tvVerifications };
                    }
                  : undefined
              }
              onDeleteDoc={handleDeleteDoc}
              onDeleteStrategy={handleDeleteStrategy}
            />
          )}

          {activeTab === 'backtester' && (
            <BacktesterView
              strategies={strategies}
              symbols={allowedSymbols}
              selectedStrategyId={activeStrategyId}
              selectedSymbol={activeSymbol}
              settings={settings}
              defaultInitialCapital={defaultUnifiedCapital}
              defaultRiskPerTradePct={defaultRiskPerTradePct}
              lifecycleState={backtestLifecycle}
              lifecycleError={backtestError}
              darkMode={darkMode}
              latestResult={latestBacktest}
              onRunBacktest={handleRunBacktest}
              onRetryAutoBacktest={() => {
                inFlightBacktestFpRef.current = '';
                setBacktestRetryNonce((n) => n + 1);
              }}
              onDeployStrategyToWorkspace={(stratId, sym, tf) => {
                setActiveStrategyId(stratId);
                setPanes((prev) =>
                  prev.map((p, idx) =>
                    idx === activePaneIdx ? { ...p, symbol: sym, timeframe: tf } : p,
                  ),
                );
                setOverlayBacktestOnChart(true);
                setChartMode('strategy');
                setActiveTab('workspace');
              }}
              onInspectTradeOnChart={(sym, tf, timestamp, result) => {
                setLatestBacktest(result);
                setPanes((prev) =>
                  prev.map((p, idx) =>
                    idx === activePaneIdx ? { ...p, symbol: sym, timeframe: tf } : p,
                  ),
                );
                setOverlayBacktestOnChart(true);
                setChartMode('strategy');
                setFocusTimestamp(timestamp);
                setActiveTab('workspace');
              }}
              onOpenKnowledgeBase={() => setActiveTab('knowledge')}
            />
          )}

          {activeTab === 'coach' && (
            <BehaviorCoachView
              report={behaviorReport}
              profile={behaviorProfile}
              proposals={proposals}
              analyzing={analyzingBehavior}
              onRefreshAnalysis={() => runBehaviorAnalysis(true)}
              onToggleRetention={handleToggleRetention}
              onDismissObservation={handleDismissObservation}
              onResetBehaviorMemory={handleResetBehaviorMemory}
              onApproveProposal={handleApproveProposal}
              onDismissProposal={handleDismissProposal}
            />
          )}

          {activeTab === 'ledger' && (
            <TradeLedgerView
              trades={trades}
              currentPrices={currentPrices}
              onCloseTrade={handleCloseTrade}
              onFocusSymbol={(sym) => {
                setActiveSymbol(sym);
                setActiveTab('workspace');
              }}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={settings}
              sessionStatus={sessionStatus}
              regionPresets={regionPresets}
              allSymbols={symbols}
              activeSymbol={activeSymbol}
              onSaveSettings={handleSaveSettings}
            />
          )}
        </div>

        {/* Rightmost Vertical Icon Rail faithfully matching TradingView reference screenshot */}
        <RightIconRail
          activeTab={activeTab}
          rightDrawer={rightDrawer}
          bottomDockOpen={bottomDockOpen}
          bottomDockTab={bottomDockTab}
          hasChatMessages={messages.length > 0}
          pendingProposalsCount={pendingProposalsCount}
          alertsActiveCount={alerts.filter((a) => a.status === 'ACTIVE').length}
          onToggleRightDrawer={toggleRightDrawer}
          onSelectTab={setActiveTab}
          onToggleBottomDock={(tab) => {
            setActiveTab('workspace');
            setBottomDockTab(tab);
            setBottomDockOpen((o) => (bottomDockTab === tab ? !o : true));
          }}
          onOpenHelpProfile={() => setOnboardingOpen(true)}
        />
      </main>

      {/* TradingView Symbol Search Modal */}
      <SymbolSearchModal
        isOpen={symbolSearchOpen}
        symbols={allowedSymbols}
        allowedMarkets={settings.allowedMarkets}
        activeSymbol={activeSymbol}
        activeWatchlistName={allowedWatchlists.find((w) => w.id === activeWatchlistId)?.name}
        watchlistSymbols={
          allowedWatchlists.find((w) => w.id === activeWatchlistId)?.symbols ?? []
        }
        onClose={() => setSymbolSearchOpen(false)}
        onSelectSymbol={(sym) => {
          setActiveSymbol(sym);
          setOverlayBacktestOnChart(false);
        }}
        onAddToWatchlist={(sym) =>
          handleMutateWatchlist(activeWatchlistId, (wl) => ({
            ...wl,
            symbols: wl.symbols.includes(sym) ? wl.symbols : [...wl.symbols, sym],
          }))
        }
        onRemoveFromWatchlist={(sym) =>
          handleMutateWatchlist(activeWatchlistId, (wl) => ({
            ...wl,
            symbols: wl.symbols.length > 1 ? wl.symbols.filter((s) => s !== sym) : wl.symbols,
            flaggedSymbols: wl.flaggedSymbols.filter((s) => s !== sym),
          }))
        }
        onRegisterDiscoveredSymbols={(discovered) => {
          setSymbols((prev) => {
            const existing = new Set(prev.map((s) => s.symbol));
            const additions = discovered.filter((d) => !existing.has(d.symbol));
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
        }}
      />

      {/* TradingView Indicators & Appearance Modal */}
      <IndicatorsModal
        isOpen={indicatorsModalOpen}
        initialTab={indicatorsModalTab}
        indicators={indicators}
        appearance={appearance}
        onClose={() => setIndicatorsModalOpen(false)}
        onAddIndicator={(ind) => setIndicators((prev) => [...prev, ind])}
        onToggleIndicator={(id) =>
          setIndicators((prev) =>
            prev.map((ind) => (ind.id === id ? { ...ind, visible: !ind.visible } : ind)),
          )
        }
        onRemoveIndicator={(id) =>
          setIndicators((prev) => prev.filter((ind) => ind.id !== id))
        }
        onUpdateAppearance={setAppearance}
        onOpenPineEditor={() => {
          setBottomDockTab('pine');
          setBottomDockOpen(true);
        }}
      />

      {/* Trader Onboarding & Profile Modal */}
      <OnboardingModal
        isOpen={onboardingOpen}
        user={user}
        profile={traderProfile}
        detectingLocation={detectingLocation}
        onDetectLocation={() => detectIpLocation(true)}
        onSignInGoogle={handleSignIn}
        onSaveProfile={handleSaveTraderProfile}
        onClose={() => setOnboardingOpen(false)}
      />

      {/* Post-Replay Accurate Session Results Modal */}
      <ReplaySummaryModal
        summary={lastReplaySummary}
        isOpen={replaySummaryOpen}
        onSaveToAiLearning={handleSaveReplayToAiLearning}
        onStartNewReplay={() => {
          setReplaySummaryOpen(false);
          setActiveTab('workspace');
          setReplayMode('selecting');
          setReplayTime(null);
          setReplayTrades([]);
          setReplayEquity(replayStartingCapital);
        }}
        onClose={() => setReplaySummaryOpen(false)}
      />
    </div>
  );
}
