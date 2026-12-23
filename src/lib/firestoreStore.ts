import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  FIELD_LIMITS,
  type BacktestResult,
  type BehaviorProposal,
  type ChartAppearanceConfig,
  type ChartIndicatorInstance,
  type ChatMessage,
  type CustomWatchlist,
  type KnowledgeDocument,
  type PriceAlert,
  type TradeRecord,
  type TraderBehaviorProfile,
  type TradingSettings,
  type TradingStrategy,
} from '../types/trading';
import { OperationType, db, handleFirestoreError, isFirestoreOfflineError } from './firebase';

export const DEFAULT_TRADING_SETTINGS: TradingSettings = {
  maxTradesPerDay: 3,
  tradingFrequency: 'intraday',
  allowedMarkets: ['stocks', 'crypto', 'forex', 'futures'],
  allowedSymbols: [],
  region: 'North America — East (New York)',
  timezone: 'America/New_York',
  activeSessions: ['london', 'new_york'],
  enforceSessionSchedule: true,
  riskPerTradePct: 1.0,
};

export const DEFAULT_CHART_INDICATORS: ChartIndicatorInstance[] = [];

export const DEFAULT_APPEARANCE: ChartAppearanceConfig = {
  upColor: '#089981',
  downColor: '#F23645',
  showGrid: true,
  showVertGrid: true,
  showHorzGrid: true,
  showVolume: false,
  showSessionMarkers: false,
  showWatermark: false,
};

export const DEFAULT_WATCHLISTS: CustomWatchlist[] = [
  {
    id: 'wl-all',
    name: 'All Markets',
    category: 'Watchlist',
    symbols: [
      'FX_IDC:EURUSD',
      'FX_IDC:GBPUSD',
      'FX_IDC:USDJPY',
      'FX_IDC:AUDUSD',
      'METALS:XAUUSD',
      'METALS:XAGUSD',
      'METALS:XPTUSD',
      'CRYPTO:BTCUSD',
      'CRYPTO:ETHUSD',
      'CRYPTO:SOLUSD',
      'CRYPTO:XRPUSD',
      'SP:SPX',
      'CME_MINI:ES1!',
      'NYMEX:CL1!',
      'NASDAQ:NVDA',
      'NASDAQ:AAPL',
      'NASDAQ:TSLA',
    ],
    flaggedSymbols: ['FX_IDC:EURUSD', 'METALS:XAUUSD', 'CRYPTO:BTCUSD'],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'wl-forex',
    name: 'Forex',
    category: 'FX Majors & Crosses',
    symbols: [
      'FX_IDC:EURUSD',
      'FX_IDC:GBPUSD',
      'FX_IDC:USDJPY',
      'FX_IDC:AUDUSD',
      'FX_IDC:USDCAD',
      'FX_IDC:USDCHF',
      'FX_IDC:NZDUSD',
      'FX_IDC:EURGBP',
      'FX_IDC:GBPJPY',
    ],
    flaggedSymbols: ['FX_IDC:EURUSD', 'FX_IDC:USDJPY'],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'wl-metals',
    name: 'Metals & Commodities',
    category: 'Metals',
    symbols: [
      'METALS:XAUUSD',
      'METALS:XAGUSD',
      'METALS:XPTUSD',
      'METALS:XCUUSD',
      'COMEX:GC1!',
      'COMEX:SI1!',
      'NYMEX:CL1!',
      'NYMEX:NG1!',
    ],
    flaggedSymbols: ['METALS:XAUUSD', 'METALS:XAGUSD'],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'wl-crypto',
    name: 'Crypto',
    category: 'Digital Assets',
    symbols: [
      'CRYPTO:BTCUSD',
      'CRYPTO:ETHUSD',
      'CRYPTO:SOLUSD',
      'CRYPTO:XRPUSD',
      'CRYPTO:BNBUSD',
      'CRYPTO:DOGEUSD',
      'CRYPTO:ADAUSD',
      'CRYPTO:AVAXUSD',
      'CRYPTO:PAXGUSD',
    ],
    flaggedSymbols: ['CRYPTO:BTCUSD', 'CRYPTO:ETHUSD'],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'wl-equities',
    name: 'Stocks & Indices',
    category: 'Equities & Futures',
    symbols: [
      'SP:SPX',
      'NASDAQ:NDX',
      'CME_MINI:ES1!',
      'CME_MINI:NQ1!',
      'NASDAQ:NVDA',
      'NASDAQ:AAPL',
      'NASDAQ:TSLA',
      'NASDAQ:MSFT',
      'NASDAQ:AMZN',
      'NASDAQ:META',
      'AMEX:SPY',
      'NASDAQ:QQQ',
    ],
    flaggedSymbols: ['SP:SPX', 'NASDAQ:NVDA'],
    updatedAt: new Date().toISOString(),
  },
];

const DEFAULT_WATCHLIST_IDS = new Set(DEFAULT_WATCHLISTS.map((w) => w.id));

export const DEFAULT_BEHAVIOR_PROFILE: TraderBehaviorProfile = {
  retentionEnabled: true,
  detectedStyle: 'Adaptive Intraday Trader',
  strengths: [],
  weaknesses: [],
  dismissedKeys: [],
  updatedAt: new Date().toISOString(),
};

export const INITIAL_STRATEGIES: TradingStrategy[] = [];

function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function clampString(val: string, maxLen: number): string {
  return String(val || '').slice(0, maxLen);
}

export async function ensureUserProfileAndSettings(user: User): Promise<TradingSettings> {
  const userRef = doc(db, 'users', user.uid);
  const settingsRef = doc(db, 'users', user.uid, 'settings', 'trading');

  try {
    let userSnap;
    try {
      userSnap = await getDoc(userRef);
    } catch (err) {
      if (!isFirestoreOfflineError(err)) throw err;
      await new Promise((r) => setTimeout(r, 900));
      try {
        userSnap = await getDoc(userRef);
      } catch (retryErr) {
        if (!isFirestoreOfflineError(retryErr)) throw retryErr;
        userSnap = await getDocFromCache(userRef).catch(() => null);
      }
    }

    if (userSnap && !userSnap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        displayName: clampString(user.displayName || user.email || 'Trader', 120),
        email: clampString(user.email || 'trader@example.com', 160),
        role: 'trader',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
    }
  }

  try {
    let settingsSnap;
    try {
      settingsSnap = await getDoc(settingsRef);
    } catch (err) {
      if (!isFirestoreOfflineError(err)) throw err;
      await new Promise((r) => setTimeout(r, 900));
      try {
        settingsSnap = await getDoc(settingsRef);
      } catch (retryErr) {
        if (!isFirestoreOfflineError(retryErr)) throw retryErr;
        settingsSnap = await getDocFromCache(settingsRef).catch(() => null);
      }
    }

    if (settingsSnap && settingsSnap.exists()) {
      return settingsSnap.data() as TradingSettings;
    }
    if (!settingsSnap) {
      // Offline with empty local cache — return defaults cleanly; live onSnapshot syncs once back online
      return DEFAULT_TRADING_SETTINGS;
    }
    const payload = {
      ...DEFAULT_TRADING_SETTINGS,
      ownerId: user.uid,
      updatedAt: serverTimestamp(),
    };
    await setDoc(settingsRef, payload);
    return DEFAULT_TRADING_SETTINGS;
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      return DEFAULT_TRADING_SETTINGS;
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}/settings/trading`);
  }
}

export async function saveUserTradingSettings(uid: string, settings: TradingSettings): Promise<void> {
  const path = `users/${uid}/settings/trading`;
  try {
    const ref = doc(db, 'users', uid, 'settings', 'trading');
    await setDoc(ref, {
      ownerId: uid,
      maxTradesPerDay: Math.min(50, Math.max(1, Math.round(settings.maxTradesPerDay))),
      tradingFrequency: settings.tradingFrequency,
      allowedMarkets: settings.allowedMarkets.slice(0, 10),
      allowedSymbols: settings.allowedSymbols.slice(0, 50),
      region: clampString(settings.region, FIELD_LIMITS.regionMax),
      timezone: clampString(settings.timezone, FIELD_LIMITS.timezoneMax),
      activeSessions: settings.activeSessions.slice(0, 3),
      enforceSessionSchedule: Boolean(settings.enforceSessionSchedule),
      riskPerTradePct: Math.min(10, Math.max(0.1, Number(settings.riskPerTradePct))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveKnowledgeDocToFirestore(
  uid: string,
  docData: Omit<KnowledgeDocument, 'id' | 'ownerId' | 'createdAt'>,
): Promise<string> {
  const id = makeDocId('doc');
  const path = `knowledgeDocs/${id}`;
  try {
    await setDoc(doc(db, 'knowledgeDocs', id), {
      ownerId: uid,
      title: clampString(docData.title, FIELD_LIMITS.titleMax),
      sourceType: docData.sourceType,
      sourceRef: clampString(docData.sourceRef, FIELD_LIMITS.sourceRefMax),
      summary: clampString(docData.summary, FIELD_LIMITS.summaryMax),
      concepts: docData.concepts.slice(0, 20).map((c) => clampString(c, 280)),
      indicators: docData.indicators.slice(0, 15).map((i) => clampString(i, 120)),
      rulesSummary: clampString(docData.rulesSummary, FIELD_LIMITS.rulesSummaryMax),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteKnowledgeDocFromFirestore(id: string): Promise<void> {
  const path = `knowledgeDocs/${id}`;
  try {
    await deleteDoc(doc(db, 'knowledgeDocs', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveStrategyToFirestore(
  uid: string,
  strategy: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
): Promise<string> {
  const id = makeDocId('strat');
  const path = `strategies/${id}`;
  try {
    await setDoc(doc(db, 'strategies', id), {
      ownerId: uid,
      docId: clampString(strategy.docId, FIELD_LIMITS.idMax),
      name: clampString(strategy.name, FIELD_LIMITS.nameMax),
      sourceLabel: clampString(strategy.sourceLabel, FIELD_LIMITS.titleMax),
      methodology: clampString(strategy.methodology, FIELD_LIMITS.methodologyMax),
      timeframe: strategy.timeframe,
      preferredSymbols: strategy.preferredSymbols.slice(0, 20).map((s) => clampString(s, 40)),
      preferredSessions: strategy.preferredSessions.slice(0, 3),
      engineType: strategy.engineType,
      params: {
        fastPeriod: Math.round(strategy.params.fastPeriod),
        slowPeriod: Math.round(strategy.params.slowPeriod),
        rsiPeriod: Math.round(strategy.params.rsiPeriod),
        rsiOverbought: Number(strategy.params.rsiOverbought),
        rsiOversold: Number(strategy.params.rsiOversold),
        stopLossAtrMult: Number(strategy.params.stopLossAtrMult),
        takeProfitRr: Number(strategy.params.takeProfitRr),
        riskPerTradePct: Number(strategy.params.riskPerTradePct),
      },
      entryRules: strategy.entryRules.slice(0, 15).map((r) => clampString(r, 280)),
      exitRules: strategy.exitRules.slice(0, 15).map((r) => clampString(r, 280)),
      description: clampString(strategy.description, FIELD_LIMITS.descriptionMax),
      isActive: Boolean(strategy.isActive),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteStrategyFromFirestore(id: string): Promise<void> {
  const path = `strategies/${id}`;
  try {
    await deleteDoc(doc(db, 'strategies', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createTradeInFirestore(
  uid: string,
  trade: Omit<TradeRecord, 'id' | 'ownerId' | 'executedAt' | 'closedAt'>,
): Promise<string> {
  const id = makeDocId('trade');
  const path = `trades/${id}`;
  try {
    await setDoc(doc(db, 'trades', id), {
      ownerId: uid,
      symbol: clampString(trade.symbol, FIELD_LIMITS.symbolMax),
      market: trade.market,
      side: trade.side,
      entryPrice: Number(trade.entryPrice),
      exitPrice: 0,
      quantity: Number(trade.quantity),
      stopLoss: Number(trade.stopLoss),
      takeProfit: Number(trade.takeProfit),
      status: 'OPEN',
      pnl: 0,
      pnlPct: 0,
      session: trade.session,
      strategyId: clampString(trade.strategyId, FIELD_LIMITS.idMax),
      strategyName: clampString(trade.strategyName, FIELD_LIMITS.nameMax),
      rationale: {
        whyConsidered: clampString(trade.rationale.whyConsidered, FIELD_LIMITS.rationaleLongMax),
        marketConditions: clampString(trade.rationale.marketConditions, FIELD_LIMITS.rationaleLongMax),
        prevailingTrend: clampString(trade.rationale.prevailingTrend, FIELD_LIMITS.rationaleTrendMax),
        entryReasoning: clampString(trade.rationale.entryReasoning, FIELD_LIMITS.rationaleLongMax),
      },
      tradeDate: clampString(trade.tradeDate, 12),
      executedAt: serverTimestamp(),
      closedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function closeTradeInFirestore(
  trade: TradeRecord,
  exitPrice: number,
): Promise<void> {
  const path = `trades/${trade.id}`;
  const diff = trade.side === 'LONG' ? exitPrice - trade.entryPrice : trade.entryPrice - exitPrice;
  const pnl = Number((diff * trade.quantity).toFixed(2));
  const notional = trade.entryPrice * trade.quantity;
  const pnlPct = Number(((pnl / Math.max(1, notional)) * 100).toFixed(2));

  try {
    await updateDoc(doc(db, 'trades', trade.id), {
      status: 'CLOSED',
      exitPrice: Number(exitPrice),
      pnl,
      pnlPct,
      closedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveBacktestToFirestore(uid: string, bt: BacktestResult): Promise<string> {
  const id = makeDocId('bt');
  const path = `backtests/${id}`;
  try {
    await setDoc(doc(db, 'backtests', id), {
      ownerId: uid,
      strategyId: clampString(bt.strategyId, FIELD_LIMITS.idMax),
      strategyName: clampString(bt.strategyName, FIELD_LIMITS.nameMax),
      symbol: clampString(bt.symbol, FIELD_LIMITS.symbolMax),
      timeframe: bt.timeframe,
      initialCapital: Number(bt.initialCapital),
      finalEquity: Number(bt.finalEquity),
      totalReturnPct: Number(bt.totalReturnPct),
      winRate: Number(bt.winRate),
      profitFactor: Number(bt.profitFactor),
      maxDrawdownPct: Number(bt.maxDrawdownPct),
      totalTrades: Math.round(bt.totalTrades),
      verdict: bt.verdict,
      sessionRespect: Boolean(bt.sessionRespect),
      maxTradesPerDay: Math.round(bt.maxTradesPerDay),
      summary: clampString(bt.verdictReason, FIELD_LIMITS.backtestSummaryMax),
      tradesPreview: bt.trades.slice(0, 100).map((t) => ({
        id: t.id,
        side: t.side,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        pnl: t.pnl,
        pnlPct: t.pnlPct,
        rMultiple: t.rMultiple,
        session: t.session,
        exitReason: t.exitReason,
      })),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveChatMessageToFirestore(
  uid: string,
  msg: Omit<ChatMessage, 'id' | 'createdAt'>,
): Promise<string> {
  const id = makeDocId('msg');
  const path = `chatMessages/${id}`;
  try {
    await setDoc(doc(db, 'chatMessages', id), {
      ownerId: uid,
      role: msg.role,
      content: clampString(msg.content, FIELD_LIMITS.chatContentMax),
      symbol: clampString(msg.symbol, FIELD_LIMITS.symbolMax),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateStrategyParamsInFirestore(
  strategy: TradingStrategy,
  patch: Partial<TradingStrategy['params']>,
): Promise<void> {
  const path = `strategies/${strategy.id}`;
  const nextParams = {
    fastPeriod: Math.min(200, Math.max(2, Math.round(patch.fastPeriod ?? strategy.params.fastPeriod))),
    slowPeriod: Math.min(300, Math.max(3, Math.round(patch.slowPeriod ?? strategy.params.slowPeriod))),
    rsiPeriod: Math.min(100, Math.max(2, Math.round(patch.rsiPeriod ?? strategy.params.rsiPeriod))),
    rsiOverbought: Math.min(95, Math.max(50, Number(patch.rsiOverbought ?? strategy.params.rsiOverbought))),
    rsiOversold: Math.min(50, Math.max(5, Number(patch.rsiOversold ?? strategy.params.rsiOversold))),
    stopLossAtrMult: Math.min(10, Math.max(0.2, Number(patch.stopLossAtrMult ?? strategy.params.stopLossAtrMult))),
    takeProfitRr: Math.min(20, Math.max(0.5, Number(patch.takeProfitRr ?? strategy.params.takeProfitRr))),
    riskPerTradePct: Math.min(10, Math.max(0.1, Number(patch.riskPerTradePct ?? strategy.params.riskPerTradePct))),
  };
  try {
    await updateDoc(doc(db, 'strategies', strategy.id), {
      params: nextParams,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveWatchlistToFirestore(
  uid: string,
  wl: Omit<CustomWatchlist, 'id' | 'updatedAt'> & { id?: string },
): Promise<string> {
  const id = wl.id && !DEFAULT_WATCHLIST_IDS.has(wl.id) ? wl.id : makeDocId('wl');
  const path = `watchlists/${id}`;
  try {
    await setDoc(doc(db, 'watchlists', id), {
      ownerId: uid,
      name: clampString(wl.name, 80),
      category: clampString(wl.category || 'Custom', 60),
      symbols: wl.symbols.slice(0, 50).map((s) => clampString(s, 40)),
      flaggedSymbols: wl.flaggedSymbols.slice(0, 50).map((s) => clampString(s, 40)),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteWatchlistFromFirestore(id: string): Promise<void> {
  const path = `watchlists/${id}`;
  try {
    await deleteDoc(doc(db, 'watchlists', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveAlertToFirestore(
  uid: string,
  alert: Omit<PriceAlert, 'id' | 'ownerId' | 'createdAt'>,
): Promise<string> {
  const id = makeDocId('alert');
  const path = `alerts/${id}`;
  try {
    await setDoc(doc(db, 'alerts', id), {
      ownerId: uid,
      symbol: clampString(alert.symbol, 40),
      condition: alert.condition,
      targetValue: Number(alert.targetValue),
      note: clampString(alert.note || '', 300),
      status: alert.status || 'ACTIVE',
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateAlertStatusInFirestore(
  id: string,
  status: PriceAlert['status'],
): Promise<void> {
  const path = `alerts/${id}`;
  try {
    await updateDoc(doc(db, 'alerts', id), { status });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteAlertFromFirestore(id: string): Promise<void> {
  const path = `alerts/${id}`;
  try {
    await deleteDoc(doc(db, 'alerts', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveBehaviorProfileToFirestore(
  uid: string,
  profile: TraderBehaviorProfile,
): Promise<void> {
  const path = `users/${uid}/behavior/profile`;
  try {
    await setDoc(doc(db, 'users', uid, 'behavior', 'profile'), {
      ownerId: uid,
      retentionEnabled: Boolean(profile.retentionEnabled),
      detectedStyle: clampString(profile.detectedStyle || 'Adaptive Trader', 120),
      strengths: profile.strengths.slice(0, 20).map((s) => clampString(s, 280)),
      weaknesses: profile.weaknesses.slice(0, 20).map((s) => clampString(s, 280)),
      dismissedKeys: profile.dismissedKeys.slice(0, 50).map((s) => clampString(s, 100)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createBehaviorProposalToFirestore(
  uid: string,
  proposal: Omit<BehaviorProposal, 'id' | 'ownerId' | 'status' | 'createdAt'>,
): Promise<string> {
  const id = makeDocId('prop');
  const path = `behaviorProposals/${id}`;
  try {
    await setDoc(doc(db, 'behaviorProposals', id), {
      ownerId: uid,
      agentRole: clampString(proposal.agentRole, 80),
      title: clampString(proposal.title, 160),
      rationale: clampString(proposal.rationale, 1200),
      targetScope: proposal.targetScope,
      patch: proposal.patch,
      status: 'PENDING',
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function resolveBehaviorProposalInFirestore(
  id: string,
  status: 'APPROVED' | 'DISMISSED',
): Promise<void> {
  const path = `behaviorProposals/${id}`;
  try {
    await updateDoc(doc(db, 'behaviorProposals', id), { status });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function timestampToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function subscribeUserCollections(
  uid: string,
  callbacks: {
    onSettings: (s: TradingSettings) => void;
    onDocs: (docs: KnowledgeDocument[]) => void;
    onStrategies: (strats: TradingStrategy[]) => void;
    onTrades: (trades: TradeRecord[]) => void;
    onMessages: (msgs: ChatMessage[]) => void;
    onWatchlists?: (lists: CustomWatchlist[]) => void;
    onAlerts?: (alerts: PriceAlert[]) => void;
    onBehaviorProfile?: (p: TraderBehaviorProfile) => void;
    onProposals?: (props: BehaviorProposal[]) => void;
  },
): () => void {
  const unsubs: Array<() => void> = [];

  // Settings
  const settingsRef = doc(db, 'users', uid, 'settings', 'trading');
  unsubs.push(
    onSnapshot(
      settingsRef,
      (snap) => {
        if (snap.exists()) {
          callbacks.onSettings(snap.data() as TradingSettings);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}/settings/trading`),
    ),
  );

  // Behavior Profile
  if (callbacks.onBehaviorProfile) {
    const behaviorRef = doc(db, 'users', uid, 'behavior', 'profile');
    unsubs.push(
      onSnapshot(
        behaviorRef,
        (snap) => {
          if (snap.exists()) {
            const d = snap.data();
            callbacks.onBehaviorProfile!({
              ownerId: d.ownerId,
              retentionEnabled: Boolean(d.retentionEnabled),
              detectedStyle: d.detectedStyle,
              strengths: d.strengths || [],
              weaknesses: d.weaknesses || [],
              dismissedKeys: d.dismissedKeys || [],
              updatedAt: timestampToIso(d.updatedAt),
            });
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}/behavior/profile`),
      ),
    );
  }

  // Knowledge Docs
  const docsQ = query(
    collection(db, 'knowledgeDocs'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  unsubs.push(
    onSnapshot(
      docsQ,
      (snap) => {
        callbacks.onDocs(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              ownerId: data.ownerId,
              title: data.title,
              sourceType: data.sourceType,
              sourceRef: data.sourceRef,
              summary: data.summary,
              concepts: data.concepts || [],
              indicators: data.indicators || [],
              rulesSummary: data.rulesSummary,
              createdAt: timestampToIso(data.createdAt),
            } as KnowledgeDocument;
          }),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'knowledgeDocs'),
    ),
  );

  // Strategies
  const stratQ = query(
    collection(db, 'strategies'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  unsubs.push(
    onSnapshot(
      stratQ,
      (snap) => {
        callbacks.onStrategies(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              ...data,
              createdAt: timestampToIso(data.createdAt),
              updatedAt: timestampToIso(data.updatedAt),
            } as TradingStrategy;
          }),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'strategies'),
    ),
  );

  // Trades
  const tradesQ = query(
    collection(db, 'trades'),
    where('ownerId', '==', uid),
    orderBy('executedAt', 'desc'),
    limit(100),
  );
  unsubs.push(
    onSnapshot(
      tradesQ,
      (snap) => {
        callbacks.onTrades(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              ...data,
              executedAt: timestampToIso(data.executedAt),
              closedAt: timestampToIso(data.closedAt),
            } as TradeRecord;
          }),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'trades'),
    ),
  );

  // Chat Messages
  const msgQ = query(
    collection(db, 'chatMessages'),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc'),
    limit(80),
  );
  unsubs.push(
    onSnapshot(
      msgQ,
      (snap) => {
        callbacks.onMessages(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              role: data.role,
              content: data.content,
              symbol: data.symbol,
              createdAt: timestampToIso(data.createdAt),
            } as ChatMessage;
          }),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'chatMessages'),
    ),
  );

  // Watchlists
  if (callbacks.onWatchlists) {
    const wlQ = query(
      collection(db, 'watchlists'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(20),
    );
    unsubs.push(
      onSnapshot(
        wlQ,
        (snap) => {
          callbacks.onWatchlists!(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                ownerId: data.ownerId,
                name: data.name,
                category: data.category,
                symbols: data.symbols || [],
                flaggedSymbols: data.flaggedSymbols || [],
                updatedAt: timestampToIso(data.updatedAt),
              } as CustomWatchlist;
            }),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'watchlists'),
      ),
    );
  }

  // Alerts
  if (callbacks.onAlerts) {
    const alertsQ = query(
      collection(db, 'alerts'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50),
    );
    unsubs.push(
      onSnapshot(
        alertsQ,
        (snap) => {
          callbacks.onAlerts!(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                ownerId: data.ownerId,
                symbol: data.symbol,
                condition: data.condition,
                targetValue: data.targetValue,
                note: data.note || '',
                status: data.status,
                createdAt: timestampToIso(data.createdAt),
              } as PriceAlert;
            }),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'alerts'),
      ),
    );
  }

  // Behavior Proposals
  if (callbacks.onProposals) {
    const propQ = query(
      collection(db, 'behaviorProposals'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(30),
    );
    unsubs.push(
      onSnapshot(
        propQ,
        (snap) => {
          callbacks.onProposals!(
            snap.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                ownerId: data.ownerId,
                agentRole: data.agentRole,
                title: data.title,
                rationale: data.rationale,
                targetScope: data.targetScope,
                patch: data.patch || {},
                status: data.status,
                createdAt: timestampToIso(data.createdAt),
              } as BehaviorProposal;
            }),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'behaviorProposals'),
      ),
    );
  }

  return () => {
    for (const u of unsubs) u();
  };
}
