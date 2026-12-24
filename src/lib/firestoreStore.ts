import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  FIELD_LIMITS,
  type AgentInvocationRecord,
  type AgentStageNumber,
  type BacktestConfigSnapshot,
  type BacktestFailureCategory,
  type BacktestResult,
  type BehaviorProposal,
  type ChartAppearanceConfig,
  type ChartIndicatorInstance,
  type ChatMessage,
  type CompiledStrategySpec,
  type CustomWatchlist,
  type ExternalTradingViewVerificationEntry,
  type ExternalTradingViewVerificationReport,
  type KnowledgeDocument,
  type PendingExtractionPersistencePayload,
  type PersistedEvidenceCacheEntry,
  type PersistedIngestionJobRecord,
  type PersistedKnowledgeArtifact,
  type PineCodeAuditReport,
  type PriceAlert,
  type StrategyApprovalState,
  type StrategyAuditEntry,
  type StrategyCorrectionCategory,
  type StrategyCorrectionEntry,
  type StrategyParityEntry,
  type StrategyParityReport,
  type StrategyValidationEntry,
  type StrategyValidationReport,
  type StrategyVersionSnapshot,
  type StrategyVisualSpec,
  type TradeRecord,
  type TraderBehaviorProfile,
  type TraderGlossaryTerm,
  type TraderMethodologyProfile,
  type TradingSettings,
  type TradingStrategy,
  type WorkflowArtifactFingerprints,
  type WorkflowIntentTier,
  type WorkflowRun,
  type WorkflowStatus,
} from '../types/trading';
import {
  buildPendingExtractionPayload,
  clearPendingPersistenceDraft,
  executeAtomicExtractionPersistence,
  rehydrateChunkedCompilerSpec,
  savePendingPersistenceDraft,
  type AtomicPersistenceResult,
  type AtomicPersistenceRunner,
} from './atomicPersistence';
import { OperationType, db, handleFirestoreError, isFirestoreOfflineError } from './firebase';
import {
  GLOSSARY_JSON_MAX,
  STRATEGY_SCHEMA_VERSION,
  buildCorrectionPayload,
  buildImmutableVersionPayload,
  buildValidationEntryPayload,
  computeExecutionRestricted,
  computeHexFingerprint,
  deserializeStrategyFromFirestore,
  extractGlossaryTermsFromStrategy,
  inferTraderNameFromStrategy,
  makeDeterministicArtifactId,
  makeDeterministicDocId,
  makeDeterministicTraderId,
  mergeLocalCacheAsFallbackOnly,
  mergeTraderGlossary,
  normalizeSourceKey,
  normalizeStrategyParams,
  normalizeTraderSlug,
  reassembleJsonChunks,
  resolveApprovalStatus,
  safeJsonParse,
  safeJsonStringify,
  sanitizeFirestoreId,
  serializeStrategyFieldsForFirestore,
  splitOversizedJsonChunks,
  type StrategyLocalCacheFallback,
} from './strategyPersistence';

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
  options?: { id?: string; idempotencyKey?: string },
): Promise<string> {
  const id = options?.id
    ? sanitizeFirestoreId(options.id, makeDeterministicDocId(uid, docData.sourceType, docData.sourceRef, options?.idempotencyKey))
    : options?.idempotencyKey
      ? makeDeterministicDocId(uid, docData.sourceType, docData.sourceRef, options.idempotencyKey)
      : makeDocId('doc');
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
      normalizedSourceKey: clampString(
        docData.normalizedSourceKey || normalizeSourceKey(docData.sourceType, docData.sourceRef),
        256,
      ),
      idempotencyKey: clampString(options?.idempotencyKey || docData.idempotencyKey || '', 160),
      evidenceProfileJson: docData.evidenceProfile ? safeJsonStringify(docData.evidenceProfile, 16_000) : '',
      artifactRefId: docData.artifactRefId ? sanitizeFirestoreId(docData.artifactRefId, '') : '',
      evidenceCacheKey: docData.evidenceCacheKey ? sanitizeFirestoreId(docData.evidenceCacheKey, '') : '',
      storageState: docData.storageState || 'COMPLETE',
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

function deserializeTraderProfile(id: string, data: Record<string, unknown>): TraderMethodologyProfile {
  const glossary = safeJsonParse<TraderGlossaryTerm[]>(data.terminologyGlossaryJson);
  return {
    id,
    ownerId: String(data.ownerId || ''),
    displayName: String(data.displayName || 'Unassigned Trader'),
    slug: String(data.slug || normalizeTraderSlug(String(data.displayName || ''))),
    summary: String(data.summary || ''),
    terminologyGlossary: Array.isArray(glossary) ? glossary : [],
    sourceDocIds: Array.isArray(data.sourceDocIds) ? (data.sourceDocIds as string[]) : [],
    strategyIds: Array.isArray(data.strategyIds) ? (data.strategyIds as string[]) : [],
    createdAt: timestampToIso(data.createdAt),
    updatedAt: timestampToIso(data.updatedAt),
  };
}

export async function ensureTraderProfile(
  uid: string,
  traderName: string,
  options?: {
    traderId?: string;
    summary?: string;
    sourceDocId?: string;
    strategyId?: string;
    glossaryTerms?: TraderGlossaryTerm[];
  },
): Promise<string> {
  const displayName = clampString((traderName || 'Unassigned Trader').trim(), 120);
  const slug = normalizeTraderSlug(displayName);
  const traderId = sanitizeFirestoreId(
    options?.traderId || makeDeterministicTraderId(uid, displayName),
    'trd-default',
  );
  const path = `traders/${traderId}`;
  const ref = doc(db, 'traders', traderId);

  try {
    // Use a Firestore transaction so concurrent saves never race or overwrite glossary/links
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        const glossary = (options?.glossaryTerms || []).slice(0, 80);
        tx.set(ref, {
          ownerId: uid,
          displayName,
          slug,
          summary: clampString(options?.summary || `Isolated methodology profile for ${displayName}.`, 1200),
          terminologyGlossaryJson: safeJsonStringify(glossary, GLOSSARY_JSON_MAX) || '[]',
          sourceDocIds: options?.sourceDocId ? [clampString(options.sourceDocId, 128)] : [],
          strategyIds: options?.strategyId ? [clampString(options.strategyId, 128)] : [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return;
      }

      const rawData = snap.data();
      if (String(rawData.ownerId || '') !== uid) {
        throw new Error(`Trader profile ${traderId} is unowned or belongs to another account.`);
      }
      const existing = deserializeTraderProfile(snap.id, rawData);
      const nextGlossary = mergeTraderGlossary(existing.terminologyGlossary, options?.glossaryTerms || []);
      const nextSourceDocIds = Array.from(
        new Set([...existing.sourceDocIds, ...(options?.sourceDocId ? [clampString(options.sourceDocId, 128)] : [])]),
      ).slice(0, 100);
      const nextStrategyIds = Array.from(
        new Set([...existing.strategyIds, ...(options?.strategyId ? [clampString(options.strategyId, 128)] : [])]),
      ).slice(0, 100);

      tx.update(ref, {
        displayName,
        summary: clampString(options?.summary || existing.summary, 1200),
        terminologyGlossaryJson: safeJsonStringify(nextGlossary, GLOSSARY_JSON_MAX) || '[]',
        sourceDocIds: nextSourceDocIds,
        strategyIds: nextStrategyIds,
        updatedAt: serverTimestamp(),
      });
    });
    return traderId;
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
    return traderId;
  }
}

export async function saveTraderMethodologyProfile(
  uid: string,
  profile: Omit<TraderMethodologyProfile, 'id' | 'ownerId' | 'slug' | 'createdAt' | 'updatedAt'> & { id?: string },
): Promise<string> {
  return ensureTraderProfile(uid, profile.displayName, {
    traderId: profile.id,
    summary: profile.summary,
    glossaryTerms: profile.terminologyGlossary,
  });
}

export async function updateTraderGlossaryForStrategy(
  uid: string,
  strategy: TradingStrategy,
): Promise<string> {
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const terms = extractGlossaryTermsFromStrategy(strategy);
  return ensureTraderProfile(uid, traderName, {
    traderId: strategy.traderId,
    sourceDocId: strategy.sourceId || strategy.docId || undefined,
    strategyId: strategy.id,
    glossaryTerms: terms,
  });
}

function createFirestoreAtomicRunner(): AtomicPersistenceRunner {
  return {
    async runTransaction<T>(fn: (tx: import('./atomicPersistence').AtomicPersistenceTx) => Promise<T>): Promise<T> {
      return runTransaction(db, async (fsTx) => {
        return fn({
          async getKnowledgeDoc(docId: string) {
            const snap = await fsTx.get(doc(db, 'knowledgeDocs', docId));
            return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
          },
          async getTraderProfile(traderId: string) {
            const snap = await fsTx.get(doc(db, 'traders', traderId));
            return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
          },
          async getStrategy(strategyId: string) {
            const snap = await fsTx.get(doc(db, 'strategies', strategyId));
            return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
          },
          setKnowledgeDoc(docId: string, data: Record<string, unknown>, isCreate: boolean) {
            const ref = doc(db, 'knowledgeDocs', docId);
            if (isCreate) {
              fsTx.set(ref, { ...data, createdAt: serverTimestamp() });
            }
          },
          setTraderProfile(traderId: string, data: Record<string, unknown>, isCreate: boolean) {
            const ref = doc(db, 'traders', traderId);
            if (isCreate) {
              fsTx.set(ref, { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
            } else {
              fsTx.update(ref, {
                displayName: data.displayName,
                summary: data.summary,
                terminologyGlossaryJson: data.terminologyGlossaryJson,
                sourceDocIds: data.sourceDocIds,
                strategyIds: data.strategyIds,
                updatedAt: serverTimestamp(),
              });
            }
          },
          setStrategy(strategyId: string, data: Record<string, unknown>, isCreate: boolean) {
            const ref = doc(db, 'strategies', strategyId);
            if (isCreate) {
              fsTx.set(ref, { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
            }
          },
          setVersion(strategyId: string, versionId: string, data: Record<string, unknown>) {
            fsTx.set(doc(db, 'strategies', strategyId, 'versions', versionId), {
              ...data,
              createdAt: serverTimestamp(),
            });
          },
          setCorrection(strategyId: string, correctionId: string, data: Record<string, unknown>) {
            fsTx.set(doc(db, 'strategies', strategyId, 'corrections', correctionId), {
              ...data,
              createdAt: serverTimestamp(),
            });
          },
          setStrategyArtifact(strategyId: string, artifactId: string, data: Record<string, unknown>) {
            fsTx.set(doc(db, 'strategies', strategyId, 'artifacts', artifactId), {
              ...data,
              createdAt: serverTimestamp(),
            });
          },
        });
      });
    },
  };
}

/**
 * Atomically persists an extracted knowledge document, isolated trader profile,
 * strategy document, initial immutable v1 snapshot, optional approval audit,
 * and any chunked overflow compilerSpec artifacts in ONE Firestore transaction.
 * Saves a recoverable draft buffer if persistence fails so retries NEVER rerun Gemini.
 */
export async function persistExtractedKnowledgeAtomically(
  uid: string,
  payload: PendingExtractionPersistencePayload,
  options?: { persistKnowledgeDoc?: boolean; changeNote?: string },
): Promise<AtomicPersistenceResult> {
  const runner = createFirestoreAtomicRunner();
  try {
    const result = await executeAtomicExtractionPersistence(runner, uid, payload, options);
    clearPendingPersistenceDraft(uid);
    return result;
  } catch (error) {
    savePendingPersistenceDraft(uid, {
      ...payload,
      lastError: error instanceof Error ? error.message : String(error),
      attemptCount: (payload.attemptCount || 0) + 1,
      savedAt: new Date().toISOString(),
    });
    handleFirestoreError(error, OperationType.WRITE, `strategies/${payload.strategyId}`);
  }
}

export async function saveStrategyToFirestore(
  uid: string,
  strategy: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  options?: {
    traderId?: string;
    traderName?: string;
    sourceId?: string;
    changeNote?: string;
    idempotencyKey?: string;
    strategyId?: string;
    modelVariantName?: string;
  },
): Promise<{ id: string; traderId: string; traderName: string; sourceId: string; docId: string; idempotentReplay: boolean }> {
  const idempotencyKey =
    options?.idempotencyKey ||
    strategy.idempotencyKey ||
    `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const existingDocId = String(options?.sourceId ?? strategy.docId ?? strategy.sourceId ?? '').trim();
  const payload = buildPendingExtractionPayload({
    uid,
    idempotencyKey,
    stratBase: strategy,
    inferredTraderName: options?.traderName,
    modelVariantName: options?.modelVariantName,
    existingDocId: existingDocId || undefined,
    existingStrategyId: options?.strategyId,
  });
  if (options?.traderId) {
    payload.traderId = sanitizeFirestoreId(options.traderId, payload.traderId);
  }
  const result = await persistExtractedKnowledgeAtomically(uid, payload, {
    persistKnowledgeDoc: false,
    changeNote: options?.changeNote,
  });
  return {
    id: result.strategyId,
    traderId: result.traderId,
    traderName: result.traderName,
    sourceId: result.docId,
    docId: result.docId,
    idempotentReplay: result.idempotentReplay,
  };
}

export async function fetchStrategyArtifacts(
  uid: string,
  strategyId: string,
): Promise<PersistedKnowledgeArtifact[]> {
  try {
    const snap = await getDocs(
      query(
        collection(db, 'strategies', strategyId, 'artifacts'),
        where('ownerId', '==', uid),
        limit(50),
      ),
    );
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        parentType: 'strategy',
        parentId: String(data.parentId || strategyId),
        artifactKind: (data.artifactKind as PersistedKnowledgeArtifact['artifactKind']) || 'compiler_spec_chunk',
        chunkIndex: Number(data.chunkIndex || 0),
        chunkCount: Number(data.chunkCount || 1),
        payloadHash: String(data.payloadHash || ''),
        byteLength: Number(data.byteLength || 0),
        payloadJson: String(data.payloadJson || ''),
        createdAt: timestampToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `strategies/${strategyId}/artifacts`);
  }
}

export async function loadStrategyWithArtifacts(
  uid: string,
  strategy: TradingStrategy,
): Promise<TradingStrategy> {
  if (strategy.compilerSpec || strategy.storageState !== 'CHUNKED') {
    return strategy;
  }
  const artifacts = await fetchStrategyArtifacts(uid, strategy.id);
  return rehydrateChunkedCompilerSpec(strategy, artifacts);
}

export async function syncIngestionJobToFirestore(
  uid: string,
  job: {
    id: string;
    idempotencyKey?: string;
    sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
    sourceRef: string;
    title?: string;
    status: PersistedIngestionJobRecord['status'];
    progressPct: number;
    currentStep: string;
    error?: string;
    checkpoints?: {
      overview?: unknown;
      plannedWindows?: unknown[];
      durationSeconds?: number;
      plannedSegmentCount?: number;
      completedSegmentIndices?: number[];
      segmentCoveragePct?: number;
      conflictCount?: number;
    };
    metrics?: {
      apiCalls?: number;
      retries?: number;
      cacheHits?: number;
      tokens?: { totalTokens?: number; videoTokens?: number };
    };
    artifactRefId?: string;
  },
): Promise<boolean> {
  const jobId = sanitizeFirestoreId(job.id, '');
  if (!jobId) return false;
  const ref = doc(db, 'ingestionJobs', jobId);
  const normalizedSourceKey = normalizeSourceKey(job.sourceType, job.sourceRef);
  const idempotencyKey = clampString(job.idempotencyKey || `${jobId}`, 160);
  try {
    let artifactRefId = job.artifactRefId ? sanitizeFirestoreId(job.artifactRefId, '') : '';
    if (!artifactRefId && (job.checkpoints?.plannedWindows?.length ?? 0) > 0) {
      const metaJson = JSON.stringify({
        overview: job.checkpoints?.overview ?? null,
        plannedWindows: job.checkpoints?.plannedWindows ?? [],
      });
      if (metaJson.length <= 195_000) {
        const metaArtId = makeDeterministicArtifactId(jobId, 'audiovisual_evidence', 0);
        const metaRef = doc(db, 'knowledgeArtifacts', metaArtId);
        const existingMeta = await getDoc(metaRef);
        if (!existingMeta.exists()) {
          await setDoc(metaRef, {
            ownerId: uid,
            parentType: 'ingestionJob',
            parentId: jobId,
            artifactKind: 'audiovisual_evidence',
            chunkIndex: 0,
            chunkCount: 1,
            payloadHash: computeHexFingerprint(metaJson),
            byteLength: metaJson.length,
            payloadJson: metaJson,
            createdAt: serverTimestamp(),
          });
        }
        artifactRefId = metaArtId;
      }
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const existingArtId = snap.exists() ? String(snap.data().artifactRefId || '') : '';
      const baseFields = {
        title: clampString(job.title || '', 200),
        status: job.status,
        progressPct: Math.max(0, Math.min(100, Math.round(job.progressPct || 0))),
        currentStep: clampString(job.currentStep || '', 600),
        error: clampString(job.error || '', 2000),
        durationSeconds: Math.max(0, Math.round(job.checkpoints?.durationSeconds || 0)),
        plannedSegmentCount: Math.max(0, Math.round(job.checkpoints?.plannedSegmentCount || 0)),
        completedSegmentIndicesJson: JSON.stringify(job.checkpoints?.completedSegmentIndices || []).slice(0, 2000),
        segmentCoveragePct: Math.max(0, Math.min(100, Math.round(job.checkpoints?.segmentCoveragePct || 0))),
        conflictCount: Math.max(0, Math.round(job.checkpoints?.conflictCount || 0)),
        apiCalls: Math.max(0, Math.round(job.metrics?.apiCalls || 0)),
        retries: Math.max(0, Math.round(job.metrics?.retries || 0)),
        cacheHits: Math.max(0, Math.round(job.metrics?.cacheHits || 0)),
        totalTokens: Math.max(0, Math.round(job.metrics?.tokens?.totalTokens || 0)),
        videoTokens: Math.max(0, Math.round(job.metrics?.tokens?.videoTokens || 0)),
        artifactRefId: artifactRefId || existingArtId || '',
        updatedAt: serverTimestamp(),
      };
      if (!snap.exists()) {
        tx.set(ref, {
          ownerId: uid,
          idempotencyKey,
          normalizedSourceKey: clampString(normalizedSourceKey, 256),
          sourceType: job.sourceType,
          sourceRef: clampString(job.sourceRef, 500),
          ...baseFields,
          createdAt: serverTimestamp(),
        });
      } else {
        const existing = snap.data();
        if (String(existing.ownerId || '') !== uid || existing.status === 'completed') {
          return;
        }
        tx.update(ref, baseFields);
      }
    });
    return true;
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn(`[Firestore] Ingestion job cloud sync skipped for ${jobId}:`, error);
    }
    return false;
  }
}

export async function syncIngestionJobSegmentToFirestore(
  uid: string,
  jobId: string,
  segment: {
    window: { index: number; startSec: number; endSec: number; label: string };
    [key: string]: unknown;
  },
): Promise<boolean> {
  const safeJobId = sanitizeFirestoreId(jobId, '');
  const segIndex = Math.max(0, Math.min(199, Math.round(Number(segment?.window?.index ?? 0))));
  if (!safeJobId) return false;
  const segId = sanitizeFirestoreId(`seg-${segIndex}`, 'seg-0');
  const payloadJson = JSON.stringify(segment);
  if (payloadJson.length > 195_000) {
    console.warn(`[Firestore] Segment ${segIndex} payload exceeds 195KB bound; skipping segment cloud mirror.`);
    return false;
  }
  const ref = doc(db, 'ingestionJobs', safeJobId, 'segments', segId);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) return true;
    await setDoc(ref, {
      ownerId: uid,
      jobId: safeJobId,
      segmentIndex: segIndex,
      startSec: Math.max(0, Math.min(86400, Math.round(Number(segment.window.startSec || 0)))),
      endSec: Math.max(
        Math.max(0, Math.round(Number(segment.window.startSec || 0))),
        Math.min(86400, Math.round(Number(segment.window.endSec || 0))),
      ),
      label: clampString(segment.window.label || `Segment ${segIndex + 1}`, 200),
      payloadHash: computeHexFingerprint(payloadJson),
      payloadJson,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn(`[Firestore] Segment checkpoint sync skipped for ${safeJobId}/${segId}:`, error);
    }
    return false;
  }
}

export async function loadIngestionJobWithSegmentsFromFirestore(
  uid: string,
  jobId: string,
): Promise<{
  job: PersistedIngestionJobRecord;
  overview?: unknown;
  plannedWindows?: unknown[];
  completedSegments: Array<{ window: { index: number }; [key: string]: unknown }>;
} | null> {
  const safeJobId = sanitizeFirestoreId(jobId, '');
  if (!safeJobId) return null;
  try {
    const jobSnap = await getDoc(doc(db, 'ingestionJobs', safeJobId));
    if (!jobSnap.exists()) return null;
    const data = jobSnap.data();
    if (String(data.ownerId || '') !== uid) return null;

    let completedSegmentIndices: number[] = [];
    try {
      const parsed = JSON.parse(String(data.completedSegmentIndicesJson || '[]'));
      if (Array.isArray(parsed)) completedSegmentIndices = parsed.map(Number).filter(Number.isFinite);
    } catch {
      completedSegmentIndices = [];
    }

    const job: PersistedIngestionJobRecord = {
      id: jobSnap.id,
      ownerId: String(data.ownerId || uid),
      idempotencyKey: String(data.idempotencyKey || jobSnap.id),
      normalizedSourceKey: String(data.normalizedSourceKey || ''),
      sourceType: (data.sourceType as PersistedIngestionJobRecord['sourceType']) || 'youtube',
      sourceRef: String(data.sourceRef || ''),
      title: String(data.title || ''),
      status: (data.status as PersistedIngestionJobRecord['status']) || 'queued',
      progressPct: Number(data.progressPct || 0),
      currentStep: String(data.currentStep || ''),
      error: data.error ? String(data.error) : undefined,
      durationSeconds: Number(data.durationSeconds || 0),
      plannedSegmentCount: Number(data.plannedSegmentCount || 0),
      completedSegmentIndices,
      segmentCoveragePct: Number(data.segmentCoveragePct || 0),
      conflictCount: Number(data.conflictCount || 0),
      apiCalls: Number(data.apiCalls || 0),
      retries: Number(data.retries || 0),
      cacheHits: Number(data.cacheHits || 0),
      totalTokens: Number(data.totalTokens || 0),
      videoTokens: Number(data.videoTokens || 0),
      artifactRefId: data.artifactRefId ? String(data.artifactRefId) : undefined,
      createdAt: timestampToIso(data.createdAt),
      updatedAt: timestampToIso(data.updatedAt),
    };

    let overview: unknown;
    let plannedWindows: unknown[] | undefined;
    if (job.artifactRefId) {
      const metaSnap = await getDoc(doc(db, 'knowledgeArtifacts', job.artifactRefId));
      if (metaSnap.exists() && String(metaSnap.data().ownerId || '') === uid) {
        const metaRaw = String(metaSnap.data().payloadJson || '');
        const expectedHash = String(metaSnap.data().payloadHash || '');
        if (metaRaw && computeHexFingerprint(metaRaw) === expectedHash) {
          const parsedMeta = JSON.parse(metaRaw) as { overview?: unknown; plannedWindows?: unknown[] };
          overview = parsedMeta.overview ?? undefined;
          if (Array.isArray(parsedMeta.plannedWindows)) {
            plannedWindows = parsedMeta.plannedWindows;
          }
        }
      }
    }

    const segSnap = await getDocs(
      query(
        collection(db, 'ingestionJobs', safeJobId, 'segments'),
        where('ownerId', '==', uid),
        limit(200),
      ),
    );
    const completedSegments: Array<{ window: { index: number }; [key: string]: unknown }> = [];
    for (const d of segSnap.docs) {
      const sd = d.data();
      const rawJson = String(sd.payloadJson || '');
      const expectedHash = String(sd.payloadHash || '');
      if (!rawJson || computeHexFingerprint(rawJson) !== expectedHash) continue;
      try {
        const parsedSeg = JSON.parse(rawJson) as { window?: { index?: number }; [key: string]: unknown };
        if (parsedSeg?.window && typeof parsedSeg.window.index === 'number') {
          completedSegments.push(parsedSeg as { window: { index: number }; [key: string]: unknown });
        }
      } catch {
        // Skip corrupt segment payload
      }
    }
    completedSegments.sort((a, b) => a.window.index - b.window.index);
    return { job, overview, plannedWindows, completedSegments };
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn(`[Firestore] Failed to load cloud checkpoints for ${safeJobId}:`, error);
    }
    return null;
  }
}

export async function loadIngestionJobsFromFirestore(
  uid: string,
  maxItems = 25,
): Promise<PersistedIngestionJobRecord[]> {
  const safeLimit = Math.max(1, Math.min(100, maxItems));
  const mapSnap = (snap: Awaited<ReturnType<typeof getDocs>>) =>
    snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      let completedSegmentIndices: number[] = [];
      try {
        const parsed = JSON.parse(String(data.completedSegmentIndicesJson || '[]'));
        if (Array.isArray(parsed)) completedSegmentIndices = parsed.map(Number).filter(Number.isFinite);
      } catch {
        completedSegmentIndices = [];
      }
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        idempotencyKey: String(data.idempotencyKey || d.id),
        normalizedSourceKey: String(data.normalizedSourceKey || ''),
        sourceType: (data.sourceType as PersistedIngestionJobRecord['sourceType']) || 'youtube',
        sourceRef: String(data.sourceRef || ''),
        title: String(data.title || ''),
        status: (data.status as PersistedIngestionJobRecord['status']) || 'queued',
        progressPct: Number(data.progressPct || 0),
        currentStep: String(data.currentStep || ''),
        error: data.error ? String(data.error) : undefined,
        durationSeconds: Number(data.durationSeconds || 0),
        plannedSegmentCount: Number(data.plannedSegmentCount || 0),
        completedSegmentIndices,
        segmentCoveragePct: Number(data.segmentCoveragePct || 0),
        conflictCount: Number(data.conflictCount || 0),
        apiCalls: Number(data.apiCalls || 0),
        retries: Number(data.retries || 0),
        cacheHits: Number(data.cacheHits || 0),
        totalTokens: Number(data.totalTokens || 0),
        videoTokens: Number(data.videoTokens || 0),
        artifactRefId: data.artifactRefId ? String(data.artifactRefId) : undefined,
        createdAt: timestampToIso(data.createdAt),
        updatedAt: timestampToIso(data.updatedAt),
      };
    });

  try {
    const snap = await getDocs(
      query(
        collection(db, 'ingestionJobs'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(safeLimit),
      ),
    );
    return mapSnap(snap);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (code === 'failed-precondition') {
      try {
        const fallbackSnap = await getDocs(
          query(collection(db, 'ingestionJobs'), where('ownerId', '==', uid), limit(100)),
        );
        return mapSnap(fallbackSnap)
          .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
          .slice(0, safeLimit);
      } catch {
        return [];
      }
    }
    if (!isFirestoreOfflineError(error)) {
      handleFirestoreError(error, OperationType.LIST, 'ingestionJobs');
    }
    return [];
  }
}

export async function saveEvidenceCacheToFirestore(
  uid: string,
  entry: Omit<PersistedEvidenceCacheEntry, 'ownerId' | 'createdAt' | 'updatedAt' | 'cacheKey'> & { cacheKey?: string },
): Promise<string> {
  const cacheKey = sanitizeFirestoreId(
    entry.cacheKey || `evc-${computeHexFingerprint(`${uid}:${entry.normalizedSourceKey}`).slice(0, 20)}`,
  );
  const ref = doc(db, 'evidenceCache', cacheKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const mutable = {
        payloadHash: entry.payloadHash.toLowerCase(),
        artifactRefId: sanitizeFirestoreId(entry.artifactRefId, 'art-missing'),
        durationSeconds: Math.max(0, Math.round(entry.durationSeconds || 0)),
        segmentCount: Math.max(0, Math.round(entry.segmentCount || 0)),
        expiresAtIso: clampString(entry.expiresAtIso, 64),
        updatedAt: serverTimestamp(),
      };
      if (!snap.exists()) {
        tx.set(ref, {
          ownerId: uid,
          normalizedSourceKey: clampString(entry.normalizedSourceKey, 256),
          sourceType: entry.sourceType,
          sourceRef: clampString(entry.sourceRef, 500),
          ...mutable,
          createdAt: serverTimestamp(),
        });
      } else if (String(snap.data().ownerId || '') === uid) {
        tx.update(ref, mutable);
      }
    });
    return cacheKey;
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      handleFirestoreError(error, OperationType.WRITE, `evidenceCache/${cacheKey}`);
    }
    return cacheKey;
  }
}

export async function loadEvidenceCacheFromFirestore(
  uid: string,
  normalizedSourceKey: string,
): Promise<PersistedEvidenceCacheEntry | null> {
  const cacheKey = sanitizeFirestoreId(`evc-${computeHexFingerprint(`${uid}:${normalizedSourceKey}`).slice(0, 20)}`);
  try {
    const snap = await getDoc(doc(db, 'evidenceCache', cacheKey));
    if (!snap.exists()) return null;
    const data = snap.data();
    if (String(data.ownerId || '') !== uid) return null;
    return {
      cacheKey: snap.id,
      ownerId: String(data.ownerId || uid),
      normalizedSourceKey: String(data.normalizedSourceKey || normalizedSourceKey),
      sourceType: (data.sourceType as PersistedEvidenceCacheEntry['sourceType']) || 'youtube',
      sourceRef: String(data.sourceRef || ''),
      payloadHash: String(data.payloadHash || ''),
      artifactRefId: String(data.artifactRefId || ''),
      durationSeconds: Number(data.durationSeconds || 0),
      segmentCount: Number(data.segmentCount || 0),
      expiresAtIso: String(data.expiresAtIso || ''),
      createdAt: timestampToIso(data.createdAt),
      updatedAt: timestampToIso(data.updatedAt),
    };
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn('[Firestore] Evidence cache lookup skipped:', error);
    }
    return null;
  }
}

export async function saveEvidenceArtifactAndCacheToFirestore(
  uid: string,
  input: {
    sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
    sourceRef: string;
    durationSeconds?: number;
    segmentCount?: number;
    payload: unknown;
    ttlMs?: number;
  },
): Promise<string | null> {
  const normalizedSourceKey = normalizeSourceKey(input.sourceType, input.sourceRef);
  const rawJson = JSON.stringify(input.payload);
  const { payloadHash, chunks } = splitOversizedJsonChunks(rawJson);
  if (chunks.length === 0 || chunks.length > 50) return null;

  const parentId = sanitizeFirestoreId(
    `evp-${computeHexFingerprint(`${uid}:${normalizedSourceKey}`).slice(0, 16)}`,
  );
  const primaryArtifactId = makeDeterministicArtifactId(parentId, 'source_evidence_cache', 0);
  try {
    await Promise.all(
      chunks.map(async (slice) => {
        const artId = makeDeterministicArtifactId(parentId, 'source_evidence_cache', slice.chunkIndex);
        const artRef = doc(db, 'knowledgeArtifacts', artId);
        const snap = await getDoc(artRef);
        if (!snap.exists()) {
          await setDoc(artRef, {
            ownerId: uid,
            parentType: 'ingestionJob',
            parentId,
            artifactKind: 'source_evidence_cache',
            chunkIndex: slice.chunkIndex,
            chunkCount: slice.chunkCount,
            payloadHash: slice.payloadHash,
            byteLength: slice.byteLength,
            payloadJson: slice.payloadJson,
            createdAt: serverTimestamp(),
          });
        }
      }),
    );

    const ttl = input.ttlMs ?? 7 * 24 * 60 * 60 * 1000;
    return await saveEvidenceCacheToFirestore(uid, {
      normalizedSourceKey,
      sourceType: input.sourceType,
      sourceRef: input.sourceRef,
      payloadHash,
      artifactRefId: primaryArtifactId,
      durationSeconds: input.durationSeconds ?? 0,
      segmentCount: input.segmentCount ?? 0,
      expiresAtIso: new Date(Date.now() + ttl).toISOString(),
    });
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn('[Firestore] Evidence artifact cache write skipped:', error);
    }
    return null;
  }
}

export async function loadEvidenceCacheWithArtifactFromFirestore<T = unknown>(
  uid: string,
  sourceType: 'pdf' | 'book' | 'youtube' | 'notes',
  sourceRef: string,
): Promise<{ entry: PersistedEvidenceCacheEntry; payload: T } | null> {
  const normalizedSourceKey = normalizeSourceKey(sourceType, sourceRef);
  try {
    const entry = await loadEvidenceCacheFromFirestore(uid, normalizedSourceKey);
    if (!entry) return null;
    if (entry.expiresAtIso && new Date(entry.expiresAtIso).getTime() <= Date.now()) {
      return null;
    }
    const parentId = sanitizeFirestoreId(
      `evp-${computeHexFingerprint(`${uid}:${normalizedSourceKey}`).slice(0, 16)}`,
    );
    const firstId = makeDeterministicArtifactId(parentId, 'source_evidence_cache', 0);
    const firstSnap = await getDoc(doc(db, 'knowledgeArtifacts', firstId));
    if (!firstSnap.exists()) return null;
    const firstData = firstSnap.data();
    if (String(firstData.ownerId || '') !== uid || firstData.artifactKind !== 'source_evidence_cache') {
      return null;
    }
    const chunkCount = Math.max(1, Math.min(50, Number(firstData.chunkCount || 1)));
    const snaps: Array<Awaited<ReturnType<typeof getDoc>>> = [firstSnap];
    if (chunkCount > 1) {
      const rest = await Promise.all(
        Array.from({ length: chunkCount - 1 }, (_, i) =>
          getDoc(doc(db, 'knowledgeArtifacts', makeDeterministicArtifactId(parentId, 'source_evidence_cache', i + 1))),
        ),
      );
      snaps.push(...rest);
    }
    const chunks = snaps
      .filter((s) => {
        const d = s.data() as Record<string, unknown> | undefined;
        return s.exists() && String(d?.ownerId || '') === uid;
      })
      .map((s) => {
        const d = (s.data() ?? {}) as Record<string, unknown>;
        return {
          chunkIndex: Number(d.chunkIndex || 0),
          chunkCount: Number(d.chunkCount || 1),
          payloadHash: String(d.payloadHash || ''),
          payloadJson: String(d.payloadJson || ''),
        };
      });
    const assembled = reassembleJsonChunks(chunks);
    if (!assembled.ok) return null;
    if (computeHexFingerprint(assembled.json) !== entry.payloadHash) return null;
    const parsed = JSON.parse(assembled.json) as T;
    return { entry, payload: parsed };
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      console.warn('[Firestore] Evidence artifact cache load skipped:', error);
    }
    return null;
  }
}

export async function approveStrategyVersionInFirestore(
  uid: string,
  strategy: TradingStrategy,
  note?: string,
): Promise<TradingStrategy> {
  const path = `strategies/${strategy.id}`;
  const version = Math.max(1, strategy.strategyVersion ?? 1);
  const nextCorrectionCount = (strategy.correctionCount ?? 0) + 1;
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const rawSourceId = String(strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';

  const updatedSpec: CompiledStrategySpec | undefined = strategy.compilerSpec
    ? {
        ...strategy.compilerSpec,
        learning_stage: '03_IMPLEMENTED',
        implementation_spec: {
          ...(strategy.compilerSpec.implementation_spec || {
            strategy_identification: strategy.name,
            market_conditions: 'Unspecified',
            market_structure: 'Unspecified',
            liquidity: 'Unspecified',
            confirmation: 'Unspecified',
            entry_conditions: strategy.entryRules.join('; ') || 'Unspecified',
            risk_management: 'Unspecified',
            trade_invalidation: strategy.exitRules.join('; ') || 'Unspecified',
            chart_representation: 'Unspecified',
            backtesting_conditions: 'Unspecified',
            unresolved_gaps: [],
            revision_number: version,
            revision_notes: [],
          }),
          approval_status: 'APPROVED',
        },
      }
    : undefined;

  const nextStrategy: TradingStrategy = {
    ...strategy,
    ownerId: uid,
    traderId,
    traderName,
    sourceId,
    strategyVersion: version,
    latestApprovedVersion: version,
    approvalStatus: 'APPROVED',
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount: nextCorrectionCount,
    compilerSpec: updatedSpec,
  };
  nextStrategy.executionRestricted = computeExecutionRestricted(nextStrategy);

  try {
    // 1. Update parent strategy document first so subcollection Master Gate sees committed state.
    await updateDoc(doc(db, 'strategies', strategy.id), {
      traderId,
      traderName,
      sourceId,
      strategyVersion: version,
      latestApprovedVersion: version,
      approvalStatus: 'APPROVED',
      executionRestricted: Boolean(nextStrategy.executionRestricted),
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      correctionCount: nextCorrectionCount,
      compilerSpecJson: updatedSpec ? safeJsonStringify(updatedSpec, 180_000) : '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  // 2. Append immutable version snapshot and approval audit entry.
  const snapId = sanitizeFirestoreId(`v${version}-approved-${Date.now().toString(36)}`);
  const corrId = makeDocId('corr');
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'strategies', strategy.id, 'versions', snapId), {
      ...buildImmutableVersionPayload(
        uid,
        nextStrategy,
        version,
        'APPROVED',
        note || `Trader approved strategy v${version}`,
      ),
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'strategies', strategy.id, 'corrections', corrId), {
      ...buildCorrectionPayload(
        uid,
        strategy.id,
        traderId,
        strategy.latestApprovedVersion ?? 0,
        version,
        note || `Approved immutable snapshot v${version}`,
        'approval',
      ),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `strategies/${strategy.id}/versions/${snapId}`);
  }

  await updateTraderGlossaryForStrategy(uid, nextStrategy);
  return { ...nextStrategy, updatedAt: new Date().toISOString() };
}

export async function recordStrategyRevisionInFirestore(
  uid: string,
  strategy: TradingStrategy,
  note: string,
  updatedSpec?: CompiledStrategySpec,
  category: StrategyCorrectionCategory = 'user_revision',
): Promise<TradingStrategy> {
  const path = `strategies/${strategy.id}`;
  const prevVersion = Math.max(1, strategy.strategyVersion ?? 1);
  const nextVersion = prevVersion + 1;
  const nextCorrectionCount = (strategy.correctionCount ?? 0) + 1;
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const rawSourceId = String(strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';

  const specCandidate = updatedSpec ?? strategy.compilerSpec;
  const nextSpec: CompiledStrategySpec | undefined = specCandidate
    ? {
        ...specCandidate,
        learning_stage: '02_SPEC_PENDING',
        implementation_spec: specCandidate.implementation_spec
          ? {
              ...specCandidate.implementation_spec,
              approval_status: 'REVISION_REQUESTED',
              revision_number: nextVersion,
            }
          : undefined,
      }
    : undefined;

  const nextStrategy: TradingStrategy = {
    ...strategy,
    ownerId: uid,
    traderId,
    traderName,
    sourceId,
    strategyVersion: nextVersion,
    latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
    approvalStatus: 'REVISION_REQUESTED',
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount: nextCorrectionCount,
    compilerSpec: nextSpec,
  };
  nextStrategy.executionRestricted = computeExecutionRestricted(nextStrategy);

  try {
    await updateDoc(doc(db, 'strategies', strategy.id), {
      traderId,
      traderName,
      sourceId,
      strategyVersion: nextVersion,
      latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
      approvalStatus: 'REVISION_REQUESTED',
      executionRestricted: Boolean(nextStrategy.executionRestricted),
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      correctionCount: nextCorrectionCount,
      compilerSpecJson: nextSpec ? safeJsonStringify(nextSpec, 180_000) : '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const snapId = sanitizeFirestoreId(`v${nextVersion}-rev-${Date.now().toString(36)}`);
  const corrId = makeDocId('corr');
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'strategies', strategy.id, 'versions', snapId), {
      ...buildImmutableVersionPayload(uid, nextStrategy, nextVersion, 'REVISION_REQUESTED', note),
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'strategies', strategy.id, 'corrections', corrId), {
      ...buildCorrectionPayload(uid, strategy.id, traderId, prevVersion, nextVersion, note, category),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `strategies/${strategy.id}/corrections/${corrId}`);
  }
  return { ...nextStrategy, updatedAt: new Date().toISOString() };
}

export async function recordStrategyValidationInFirestore(
  uid: string,
  strategy: TradingStrategy,
  report: StrategyValidationReport,
): Promise<TradingStrategy> {
  const path = `strategies/${strategy.id}`;
  const version = Math.max(1, strategy.strategyVersion ?? 1);
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const rawSourceId = String(strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';

  const nextSpec: CompiledStrategySpec | undefined = strategy.compilerSpec
    ? {
        ...strategy.compilerSpec,
        validation_report: report,
        learning_stage:
          report.overallStatus === 'BLOCKED'
            ? strategy.compilerSpec.learning_stage
            : '04_VALIDATED',
      }
    : undefined;

  const nextStrategy: TradingStrategy = {
    ...strategy,
    ownerId: uid,
    traderId,
    traderName,
    sourceId,
    strategyVersion: version,
    latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount: strategy.correctionCount ?? 0,
    compilerSpec: nextSpec,
  };
  nextStrategy.executionRestricted = computeExecutionRestricted(nextStrategy);

  try {
    await updateDoc(doc(db, 'strategies', strategy.id), {
      traderId,
      traderName,
      sourceId,
      strategyVersion: version,
      latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
      executionRestricted: Boolean(nextStrategy.executionRestricted),
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      correctionCount: strategy.correctionCount ?? 0,
      compilerSpecJson: nextSpec ? safeJsonStringify(nextSpec, 180_000) : '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const valId = makeDocId('val');
  try {
    await setDoc(doc(db, 'strategies', strategy.id, 'validations', valId), {
      ...buildValidationEntryPayload(uid, nextStrategy, report),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `strategies/${strategy.id}/validations/${valId}`);
  }
  return { ...nextStrategy, updatedAt: new Date().toISOString() };
}

export async function updateStrategyPineInFirestore(
  uid: string,
  strategy: TradingStrategy,
  patch: {
    pineScript?: string;
    visualSpec?: StrategyVisualSpec;
    engineType?: TradingStrategy['engineType'];
    compilerSpec?: CompiledStrategySpec;
  },
): Promise<TradingStrategy> {
  const path = `strategies/${strategy.id}`;
  const wasApproved = strategy.approvalStatus === 'APPROVED';
  const prevVersion = Math.max(1, strategy.strategyVersion ?? 1);
  const nextVersion = wasApproved ? prevVersion + 1 : prevVersion;
  const nextCorrectionCount = wasApproved
    ? (strategy.correctionCount ?? 0) + 1
    : strategy.correctionCount ?? 0;
  const nextApprovalStatus: StrategyApprovalState = wasApproved
    ? 'REVISION_REQUESTED'
    : resolveApprovalStatus(strategy);

  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const rawSourceId = String(strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';

  const nextStrategy: TradingStrategy = {
    ...strategy,
    ownerId: uid,
    traderId,
    traderName,
    sourceId,
    strategyVersion: nextVersion,
    latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
    approvalStatus: nextApprovalStatus,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount: nextCorrectionCount,
    pineScript: patch.pineScript !== undefined ? patch.pineScript : strategy.pineScript,
    visualSpec: patch.visualSpec !== undefined ? patch.visualSpec : strategy.visualSpec,
    engineType: patch.engineType !== undefined ? patch.engineType : strategy.engineType,
    compilerSpec: patch.compilerSpec !== undefined ? patch.compilerSpec : strategy.compilerSpec,
  };
  nextStrategy.executionRestricted = computeExecutionRestricted(nextStrategy);

  try {
    await updateDoc(doc(db, 'strategies', strategy.id), {
      traderId,
      traderName,
      sourceId,
      strategyVersion: nextVersion,
      latestApprovedVersion: strategy.latestApprovedVersion ?? 0,
      approvalStatus: nextApprovalStatus,
      executionRestricted: Boolean(nextStrategy.executionRestricted),
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      correctionCount: nextCorrectionCount,
      engineType: nextStrategy.engineType,
      pineScript: clampString(nextStrategy.pineScript || '', 120_000),
      visualSpecJson: nextStrategy.visualSpec
        ? safeJsonStringify(nextStrategy.visualSpec, 32_000)
        : '',
      compilerSpecJson: nextStrategy.compilerSpec
        ? safeJsonStringify(nextStrategy.compilerSpec, 180_000)
        : '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  if (wasApproved) {
    const snapId = sanitizeFirestoreId(`v${nextVersion}-pine-${Date.now().toString(36)}`);
    const corrId = makeDocId('corr');
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'strategies', strategy.id, 'versions', snapId), {
        ...buildImmutableVersionPayload(
          uid,
          nextStrategy,
          nextVersion,
          'REVISION_REQUESTED',
          'Pine Script / visual spec updated after approval — requires re-approval',
        ),
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'strategies', strategy.id, 'corrections', corrId), {
        ...buildCorrectionPayload(
          uid,
          strategy.id,
          traderId,
          prevVersion,
          nextVersion,
          'Pine Script or visual spec updated; previous approved snapshot preserved unchanged.',
          'pine_update',
        ),
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `strategies/${strategy.id}/versions/${snapId}`);
    }
  }
  return { ...nextStrategy, updatedAt: new Date().toISOString() };
}

export async function migrateLegacyStrategyToV2(
  uid: string,
  strategy: TradingStrategy,
  localCacheEntry?: StrategyLocalCacheFallback,
): Promise<TradingStrategy> {
  const path = `strategies/${strategy.id}`;
  const merged = mergeLocalCacheAsFallbackOnly(strategy, localCacheEntry);
  const traderName = merged.traderName || inferTraderNameFromStrategy(merged);
  const traderId = sanitizeFirestoreId(
    merged.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const rawSourceId = String(merged.sourceId ?? merged.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';
  const version = Math.max(1, merged.strategyVersion ?? 1);
  const approvalStatus = resolveApprovalStatus(merged);
  const latestApprovedVersion =
    merged.latestApprovedVersion ?? (approvalStatus === 'APPROVED' ? version : 0);
  const correctionCount = Math.max(0, merged.correctionCount ?? 0) + 1;
  const executionRestricted = computeExecutionRestricted(merged);

  const upgraded: TradingStrategy = {
    ...merged,
    ownerId: uid,
    traderId,
    traderName,
    sourceId,
    strategyVersion: version,
    latestApprovedVersion,
    approvalStatus,
    executionRestricted,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount,
  };

  const safeEntryRules = (upgraded.entryRules?.length ? upgraded.entryRules : ['Unspecified entry rule'])
    .slice(0, 15)
    .map((r) => clampString(String(r || 'Unspecified entry rule').trim() || 'Unspecified entry rule', 280));
  const safeExitRules = (upgraded.exitRules?.length ? upgraded.exitRules : ['Unspecified exit rule'])
    .slice(0, 15)
    .map((r) => clampString(String(r || 'Unspecified exit rule').trim() || 'Unspecified exit rule', 280));
  const safeDescription = clampString(upgraded.description || upgraded.name || 'Strategy specification', FIELD_LIMITS.descriptionMax);
  const safeCompilerSpecJson = (() => {
    if (!upgraded.compilerSpec) return '';
    try {
      return safeJsonStringify(upgraded.compilerSpec, 180_000);
    } catch {
      return '';
    }
  })();
  const safeVisualSpecJson = (() => {
    if (!upgraded.visualSpec) return '';
    try {
      return safeJsonStringify(upgraded.visualSpec, 32_000);
    } catch {
      return '';
    }
  })();

  const migratedStrategy: TradingStrategy = {
    ...upgraded,
    entryRules: safeEntryRules,
    exitRules: safeExitRules,
    description: safeDescription,
  };

  try {
    // 1. Upgrade parent strategy document first (never mix parent update + child get() in same batch).
    await updateDoc(doc(db, 'strategies', strategy.id), {
      traderId,
      traderName,
      sourceId,
      strategyVersion: version,
      latestApprovedVersion,
      approvalStatus,
      executionRestricted,
      schemaVersion: STRATEGY_SCHEMA_VERSION,
      correctionCount,
      params: normalizeStrategyParams(migratedStrategy.params),
      entryRules: safeEntryRules,
      exitRules: safeExitRules,
      description: safeDescription,
      compilerSpecJson: safeCompilerSpecJson,
      visualSpecJson: safeVisualSpecJson,
      pineScript: clampString(migratedStrategy.pineScript || '', 120_000),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code || '') : '';
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[Migration] Skipped v2 upgrade for ${path} (${code || msg})`);
    }
    return migratedStrategy;
  }

  // 2. Write immutable initial snapshot + migration audit entry as a separate batch.
  try {
    const batch = writeBatch(db);
    const snapId = sanitizeFirestoreId(`v${version}-migrated-${Date.now().toString(36)}`);
    batch.set(doc(db, 'strategies', strategy.id, 'versions', snapId), {
      ...buildImmutableVersionPayload(
        uid,
        migratedStrategy,
        version,
        approvalStatus,
        'Automated legacy v1 → v2 migration preserving all available spec fields',
      ),
      compilerSpecJson: safeCompilerSpecJson,
      visualSpecJson: safeVisualSpecJson,
      pineScript: clampString(migratedStrategy.pineScript || '', 120_000),
      createdAt: serverTimestamp(),
    });

    const corrId = makeDocId('corr');
    batch.set(doc(db, 'strategies', strategy.id, 'corrections', corrId), {
      ...buildCorrectionPayload(
        uid,
        strategy.id,
        traderId,
        0,
        version,
        'Migrated legacy v1 strategy document into authoritative v2 Firestore schema.',
        'migration',
      ),
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[Migration] Snapshot/audit write skipped for strategies/${strategy.id}/versions: ${msg}`);
    }
  }

  try {
    await ensureTraderProfile(uid, traderName, {
      traderId,
      sourceDocId: sourceId,
      strategyId: strategy.id,
      glossaryTerms: extractGlossaryTermsFromStrategy(migratedStrategy),
    });
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[Migration] Trader profile sync skipped for traders/${traderId}: ${msg}`);
    }
  }
  return { ...migratedStrategy, updatedAt: new Date().toISOString() };
}

export async function recordStrategyAuditInFirestore(
  uid: string,
  strategy: TradingStrategy,
  report: PineCodeAuditReport,
): Promise<StrategyAuditEntry> {
  const auditId = makeDocId('audit');
  const path = `strategies/${strategy.id}/audits/${auditId}`;
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const strategyVersion = Math.max(1, Math.min(10000, Math.round(report.strategyVersion || strategy.strategyVersion || 1)));
  const payload = {
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: clampString(report.irVersion || '2b.1', 32),
    specFingerprint: report.specFingerprint.toLowerCase(),
    codeFingerprint: report.codeFingerprint.toLowerCase(),
    status: report.status,
    passed: Boolean(report.passed),
    findingCount: Math.max(0, Math.min(500, report.findings.length)),
    reportJson: safeJsonStringify(report, 60_000),
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'strategies', strategy.id, 'audits', auditId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
  return {
    id: auditId,
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: payload.irVersion,
    specFingerprint: payload.specFingerprint,
    codeFingerprint: payload.codeFingerprint,
    status: report.status,
    passed: payload.passed,
    findingCount: payload.findingCount,
    report,
    createdAt: new Date().toISOString(),
  };
}

export async function recordStrategyParityInFirestore(
  uid: string,
  strategy: TradingStrategy,
  report: StrategyParityReport,
): Promise<StrategyParityEntry> {
  const reportId = makeDocId('parity');
  const path = `strategies/${strategy.id}/parityReports/${reportId}`;
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const strategyVersion = Math.max(1, Math.min(10000, Math.round(report.strategyVersion || strategy.strategyVersion || 1)));
  const payload = {
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: clampString(report.irVersion || '2b.1', 32),
    specFingerprint: report.specFingerprint.toLowerCase(),
    codeFingerprint: report.codeFingerprint.toLowerCase(),
    symbol: clampString(report.symbol || '', 40),
    timeframe: clampString(report.timeframe || '', 20),
    status: report.status,
    passed: Boolean(report.passed),
    discrepancyCount: Math.max(0, Math.min(5000, report.discrepancies.length)),
    tradingViewVerified: false as const,
    reportJson: safeJsonStringify(report, 80_000),
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'strategies', strategy.id, 'parityReports', reportId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
  return {
    id: reportId,
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: payload.irVersion,
    specFingerprint: payload.specFingerprint,
    codeFingerprint: payload.codeFingerprint,
    symbol: payload.symbol,
    timeframe: payload.timeframe,
    status: report.status,
    passed: payload.passed,
    discrepancyCount: payload.discrepancyCount,
    tradingViewVerified: false,
    report,
    createdAt: new Date().toISOString(),
  };
}

function normalizeFingerprintForRule(val: string | undefined): string {
  const lower = String(val || '').trim().toLowerCase();
  return /^[a-f0-9]{16,128}$/.test(lower) ? lower : '0'.repeat(64);
}

export async function recordTradingViewVerificationInFirestore(
  uid: string,
  strategy: TradingStrategy,
  report: ExternalTradingViewVerificationReport,
): Promise<ExternalTradingViewVerificationEntry> {
  const verificationId = makeDocId('tvver');
  const path = `strategies/${strategy.id}/tvVerifications/${verificationId}`;
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  const strategyVersion = Math.max(
    1,
    Math.min(10000, Math.round(report.strategyVersion || strategy.strategyVersion || 1)),
  );
  const specFingerprint = normalizeFingerprintForRule(report.specFingerprint);
  const codeFingerprint = normalizeFingerprintForRule(report.codeFingerprint);
  const datasetHash = normalizeFingerprintForRule(report.datasetHash);
  const isVerified =
    Boolean(report.tradingViewVerified) &&
    report.status === 'VERIFIED' &&
    report.verificationScope === 'EXTERNAL_TRADINGVIEW_CSV';
  const payload = {
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: clampString(report.irVersion || '2b.1', 32),
    specFingerprint,
    codeFingerprint,
    datasetHash,
    symbol: clampString(report.symbol || '', 40),
    timeframe: clampString(report.timeframe || '', 20),
    status: report.status,
    tradingViewVerified: isVerified,
    verificationScope: report.verificationScope,
    csvRowsParsed: Math.max(0, Math.min(20000, Math.round(report.csvRowsParsed || 0))),
    tvTradesPaired: Math.max(0, Math.min(5000, Math.round(report.tvTradesPaired || 0))),
    canonicalTradeCount: Math.max(0, Math.min(5000, Math.round(report.canonicalTradeCount || 0))),
    matchedTrades: Math.max(0, Math.min(5000, Math.round(report.matchedTrades || 0))),
    reportJson: safeJsonStringify(report, 80_000) || '{}',
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'strategies', strategy.id, 'tvVerifications', verificationId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
  return {
    id: verificationId,
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion,
    irVersion: payload.irVersion,
    specFingerprint,
    codeFingerprint,
    datasetHash,
    symbol: payload.symbol,
    timeframe: payload.timeframe,
    status: report.status,
    tradingViewVerified: isVerified,
    verificationScope: report.verificationScope,
    csvRowsParsed: payload.csvRowsParsed,
    tvTradesPaired: payload.tvTradesPaired,
    canonicalTradeCount: payload.canonicalTradeCount,
    matchedTrades: payload.matchedTrades,
    report,
    createdAt: new Date().toISOString(),
  };
}

function serializeInvocationsBounded(invocations: AgentInvocationRecord[]): string {
  const full = JSON.stringify(invocations);
  if (full.length <= 118_000) return full;
  const trimmed = invocations.map((inv) => {
    const out = inv.output ? { ...inv.output } : undefined;
    if (out && typeof out.pineCode === 'string' && out.pineCode.length > 600) {
      out.pineCode = `${out.pineCode.slice(0, 600)}\n// [truncated for Firestore history]`;
    }
    return { ...inv, output: out };
  });
  const trimmedStr = JSON.stringify(trimmed);
  if (trimmedStr.length <= 118_000) return trimmedStr;
  const metadataOnly = invocations.map((inv) => ({
    ...inv,
    output: undefined,
  }));
  const metaStr = JSON.stringify(metadataOnly);
  return metaStr.length <= 118_000 ? metaStr : '[]';
}

export async function saveWorkflowRunToFirestore(uid: string, run: WorkflowRun): Promise<void> {
  const runId = sanitizeFirestoreId(run.id, makeDocId('wf'));
  const path = `workflowRuns/${runId}`;
  const fpJson = safeJsonStringify(run.artifactFingerprints || {}, 4_000) || '{}';
  const invJson = serializeInvocationsBounded(run.agentInvocations || []);
  try {
    await setDoc(doc(db, 'workflowRuns', runId), {
      ownerId: uid,
      idempotencyKey: clampString(run.idempotencyKey || runId, 160),
      intentTier: run.intentTier,
      intentReason: clampString(run.intentReason || '', 600),
      status: run.status,
      currentStage: run.currentStage,
      targetStartStage: run.targetStartStage,
      completedStages: (run.completedStages || []).slice(0, 10).map((s) => clampString(s, 10)),
      strategyId: clampString(run.strategyId || '', 128),
      strategyVersion: Math.max(0, Math.min(10000, Math.round(run.strategyVersion || 0))),
      traderId: clampString(run.traderId || '', 128),
      sourceId: clampString(run.sourceId || '', 128),
      symbol: clampString(run.symbol || 'FX_IDC:EURUSD', 40),
      timeframe: run.timeframe || '1h',
      cancelRequested: Boolean(run.cancelRequested),
      totalDurationMs: Math.max(0, Math.min(3_600_000, Math.round(run.totalDurationMs || 0))),
      totalTokensPrompt: Math.max(0, Math.min(10_000_000, Math.round(run.totalTokens?.promptTokens || 0))),
      totalTokensOutput: Math.max(0, Math.min(10_000_000, Math.round(run.totalTokens?.outputTokens || 0))),
      totalTokensThought: Math.max(0, Math.min(10_000_000, Math.round(run.totalTokens?.thoughtTokens || 0))),
      totalTokensCount: Math.max(0, Math.min(20_000_000, Math.round(run.totalTokens?.totalTokens || 0))),
      totalTokensEstimated: Boolean(run.totalTokens?.estimated),
      artifactFingerprintsJson: fpJson,
      agentInvocationsJson: invJson,
      finalReply: clampString(run.finalReply || '', 16_000),
      failureReason: clampString(run.failureReason || '', 2_000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (!isFirestoreOfflineError(error)) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

export async function fetchStrategyHistory(
  uid: string,
  strategyId: string,
): Promise<{
  versions: StrategyVersionSnapshot[];
  corrections: StrategyCorrectionEntry[];
  validations: StrategyValidationEntry[];
  audits: StrategyAuditEntry[];
  parityReports: StrategyParityEntry[];
  tvVerifications: ExternalTradingViewVerificationEntry[];
}> {
  try {
    const [verSnap, corrSnap, valSnap, auditSnap, paritySnap, tvSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'versions'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'corrections'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'validations'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'audits'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'parityReports'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
      getDocs(
        query(
          collection(db, 'strategies', strategyId, 'tvVerifications'),
          where('ownerId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(30),
        ),
      ),
    ]);

    const versions: StrategyVersionSnapshot[] = verSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        sourceId: String(data.sourceId || ''),
        version: Number(data.version || 1),
        approvalStatus: (data.approvalStatus as StrategyApprovalState) || 'DRAFT_PENDING_APPROVAL',
        executionRestricted: Boolean(data.executionRestricted),
        name: String(data.name || ''),
        methodology: String(data.methodology || ''),
        timeframe: data.timeframe as TradingStrategy['timeframe'],
        engineType: data.engineType as TradingStrategy['engineType'],
        params: normalizeStrategyParams(data.params as TradingStrategy['params']),
        entryRules: Array.isArray(data.entryRules) ? (data.entryRules as string[]) : [],
        exitRules: Array.isArray(data.exitRules) ? (data.exitRules as string[]) : [],
        description: String(data.description || ''),
        compilerSpec: safeJsonParse<CompiledStrategySpec>(data.compilerSpecJson),
        visualSpec: safeJsonParse<StrategyVisualSpec>(data.visualSpecJson),
        pineScript: typeof data.pineScript === 'string' && data.pineScript ? data.pineScript : undefined,
        validationSummary: String(data.validationSummary || ''),
        changeNote: String(data.changeNote || ''),
        createdAt: timestampToIso(data.createdAt),
      };
    });

    const corrections: StrategyCorrectionEntry[] = corrSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        fromVersion: Number(data.fromVersion || 0),
        toVersion: Number(data.toVersion || 1),
        note: String(data.note || ''),
        category: (data.category as StrategyCorrectionCategory) || 'user_revision',
        createdAt: timestampToIso(data.createdAt),
      };
    });

    const validations: StrategyValidationEntry[] = valSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        strategyVersion: Number(data.strategyVersion || 1),
        overallStatus: (data.overallStatus as StrategyValidationEntry['overallStatus']) || 'NEEDS_REFINEMENT',
        evidenceAccessLevel: String(data.evidenceAccessLevel || 'unspecified'),
        symbol: String(data.symbol || ''),
        timeframe: String(data.timeframe || ''),
        signalsTriggered: Number(data.signalsTriggered || 0),
        report: safeJsonParse<StrategyValidationReport>(data.reportJson),
        createdAt: timestampToIso(data.createdAt),
      };
    });

    const audits: StrategyAuditEntry[] = auditSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        strategyVersion: Number(data.strategyVersion || 1),
        irVersion: String(data.irVersion || '2b.1'),
        specFingerprint: String(data.specFingerprint || ''),
        codeFingerprint: String(data.codeFingerprint || ''),
        status: (data.status as StrategyAuditEntry['status']) || 'BLOCKED',
        passed: Boolean(data.passed),
        findingCount: Number(data.findingCount || 0),
        report: safeJsonParse<PineCodeAuditReport>(data.reportJson),
        createdAt: timestampToIso(data.createdAt),
      };
    });

    const parityReports: StrategyParityEntry[] = paritySnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        strategyVersion: Number(data.strategyVersion || 1),
        irVersion: String(data.irVersion || '2b.1'),
        specFingerprint: String(data.specFingerprint || ''),
        codeFingerprint: String(data.codeFingerprint || ''),
        symbol: String(data.symbol || ''),
        timeframe: String(data.timeframe || ''),
        status: (data.status as StrategyParityEntry['status']) || 'BLOCKED',
        passed: Boolean(data.passed),
        discrepancyCount: Number(data.discrepancyCount || 0),
        tradingViewVerified: false,
        report: safeJsonParse<StrategyParityReport>(data.reportJson),
        createdAt: timestampToIso(data.createdAt),
      };
    });

    const tvVerifications: ExternalTradingViewVerificationEntry[] = tvSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        strategyId: String(data.strategyId || strategyId),
        traderId: String(data.traderId || ''),
        strategyVersion: Number(data.strategyVersion || 1),
        irVersion: String(data.irVersion || '2b.1'),
        specFingerprint: String(data.specFingerprint || ''),
        codeFingerprint: String(data.codeFingerprint || ''),
        datasetHash: String(data.datasetHash || ''),
        symbol: String(data.symbol || ''),
        timeframe: String(data.timeframe || ''),
        status: (data.status as ExternalTradingViewVerificationEntry['status']) || 'INCOMPLETE',
        tradingViewVerified: Boolean(data.tradingViewVerified),
        verificationScope:
          (data.verificationScope as ExternalTradingViewVerificationEntry['verificationScope']) ||
          'INTERNAL_ONLY_NO_CSV',
        csvRowsParsed: Number(data.csvRowsParsed || 0),
        tvTradesPaired: Number(data.tvTradesPaired || 0),
        canonicalTradeCount: Number(data.canonicalTradeCount || 0),
        matchedTrades: Number(data.matchedTrades || 0),
        report: safeJsonParse<ExternalTradingViewVerificationReport>(data.reportJson),
        createdAt: timestampToIso(data.createdAt),
      };
    });

    return { versions, corrections, validations, audits, parityReports, tvVerifications };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `strategies/${strategyId}/versions`);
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

export function buildBacktestFirestorePayload(
  uid: string,
  bt: BacktestResult,
  createdAtField: unknown = serverTimestamp(),
): Record<string, unknown> {
  const riskPct = bt.configUsed?.riskPerTradePct ?? 1;
  return {
    ownerId: uid,
    strategyId: clampString(bt.strategyId || 'unknown-strategy', FIELD_LIMITS.idMax),
    strategyName: clampString(bt.strategyName || 'Strategy', FIELD_LIMITS.nameMax),
    strategyVersion: Math.max(1, Math.min(10000, Math.round(bt.strategyVersion || 1))),
    symbol: clampString(bt.symbol || 'FX_IDC:EURUSD', FIELD_LIMITS.symbolMax),
    timeframe: bt.timeframe || '1h',
    initialCapital: Math.max(1, Number(bt.initialCapital || 10000)),
    finalEquity: Math.max(0, Number(bt.finalEquity || 0)),
    totalReturnPct: Number(bt.totalReturnPct || 0),
    winRate: Math.max(0, Math.min(100, Number(bt.winRate || 0))),
    profitFactor: Math.max(0, Number(bt.profitFactor || 0)),
    maxDrawdownPct: Math.max(0, Number(bt.maxDrawdownPct || 0)),
    totalTrades: Math.max(0, Math.min(5000, Math.round(bt.totalTrades || 0))),
    verdict: bt.verdict || 'NEEDS_REFINEMENT',
    sessionRespect: Boolean(bt.sessionRespect),
    maxTradesPerDay: Math.max(1, Math.min(50, Math.round(bt.maxTradesPerDay || 5))),
    summary: clampString(bt.verdictReason || 'Backtest completed.', FIELD_LIMITS.backtestSummaryMax),
    datasetHash: clampString(bt.datasetHash || '', 80),
    executionFingerprint: clampString(bt.executionFingerprint || '', 80),
    status: bt.status || 'COMPLETED',
    failureCategory: (bt.failureCategory || 'NONE') as BacktestFailureCategory,
    riskPerTradePct: Math.max(0.1, Math.min(10, Number(riskPct))),
    windowStart: clampString(bt.windowStart || '', 24),
    windowEnd: clampString(bt.windowEnd || '', 24),
    barsEvaluated: Math.max(0, Math.min(100000, Math.round(bt.barsEvaluated || 0))),
    dataSource: clampString(bt.dataSource || '', 120),
    configUsedJson: bt.configUsed ? safeJsonStringify(bt.configUsed, 2400) : '',
    htfDataStatusText: clampString(bt.htfDataStatus?.detail || '', 400),
    diagnosticsSummary: clampString(bt.diagnostics?.summary || '', 800),
    requestedWindowJson: bt.requestedWindow ? safeJsonStringify(bt.requestedWindow, 800) : '',
    timeframeHierarchyJson: bt.timeframeHierarchy ? safeJsonStringify(bt.timeframeHierarchy, 400) : '',
    tradesPreview: (bt.trades || []).slice(0, 100).map((t) => ({
      id: t.id,
      side: t.side,
      entryTime: t.entryTime,
      exitTime: t.exitTime,
      entryPrice: t.entryPrice,
      exitPrice: t.exitPrice,
      quantity: t.quantity ?? 0,
      stopLoss: t.stopLoss ?? 0,
      takeProfit: t.takeProfit ?? 0,
      pnl: t.pnl,
      pnlPct: t.pnlPct,
      rMultiple: t.rMultiple,
      plannedRr: t.plannedRr ?? 0,
      session: t.session,
      exitReason: t.exitReason,
      signalRule: clampString(t.signalRule || '', 200),
      htfBiasAtEntry: clampString(t.htfBiasAtEntry || '', 80),
      explanation: clampString(t.explanation || '', 300),
    })),
    createdAt: createdAtField,
  };
}

export function hydrateBacktestFromFirestoreDoc(
  docId: string,
  data: Record<string, unknown>,
  createdAtIso: string,
): BacktestResult {
  const trades = Array.isArray(data.tradesPreview) ? (data.tradesPreview as BacktestResult['trades']) : [];
  const winningTrades = trades.filter((t) => Number(t.pnl || 0) > 0).length;
  const totalTrades = Number(data.totalTrades || trades.length || 0);
  const parsedConfig = safeJsonParse<BacktestConfigSnapshot>(
    typeof data.configUsedJson === 'string' ? data.configUsedJson : '',
  );
  const parsedReqWindow = safeJsonParse<BacktestResult['requestedWindow']>(
    typeof data.requestedWindowJson === 'string' ? data.requestedWindowJson : '',
  );
  const parsedHierarchy = safeJsonParse<BacktestResult['timeframeHierarchy']>(
    typeof data.timeframeHierarchyJson === 'string' ? data.timeframeHierarchyJson : '',
  );
  const initialCapital = Number(data.initialCapital || 10000);
  const finalEquity = Number(data.finalEquity ?? initialCapital);
  const barsEvaluated = typeof data.barsEvaluated === 'number' ? data.barsEvaluated : undefined;

  return {
    id: docId,
    strategyId: String(data.strategyId || ''),
    strategyVersion:
      typeof data.strategyVersion === 'number' && data.strategyVersion >= 1
        ? data.strategyVersion
        : undefined,
    strategyName: String(data.strategyName || 'Strategy'),
    symbol: String(data.symbol || 'FX_IDC:EURUSD'),
    timeframe: (data.timeframe as BacktestResult['timeframe']) || '1h',
    initialCapital,
    finalEquity,
    totalReturnPct: Number(data.totalReturnPct || 0),
    winRate: Number(data.winRate || 0),
    profitFactor: Number(data.profitFactor || 0),
    maxDrawdownPct: Number(data.maxDrawdownPct || 0),
    sharpeRatio: 0,
    expectancyDollar:
      totalTrades > 0
        ? Number(((finalEquity - initialCapital) / totalTrades).toFixed(2))
        : 0,
    totalTrades,
    winningTrades,
    losingTrades: Math.max(0, totalTrades - winningTrades),
    verdict: (data.verdict as BacktestResult['verdict']) || 'NEEDS_REFINEMENT',
    verdictReason: String(data.summary || ''),
    sessionRespect: Boolean(data.sessionRespect),
    maxTradesPerDay: Number(data.maxTradesPerDay || 5),
    skippedBySession: 0,
    skippedByDailyCap: 0,
    sessionBreakdown: {
      asian: { trades: 0, winRate: 0, pnl: 0 },
      london: { trades: 0, winRate: 0, pnl: 0 },
      new_york: { trades: 0, winRate: 0, pnl: 0 },
      off_hours: { trades: 0, winRate: 0, pnl: 0 },
    },
    equityCurve: [],
    trades,
    windowStart: data.windowStart ? String(data.windowStart) : undefined,
    windowEnd: data.windowEnd ? String(data.windowEnd) : undefined,
    barsEvaluated,
    dataSource:
      data.dataSource === 'live_feed' || data.dataSource === 'historical_model'
        ? data.dataSource
        : undefined,
    datasetHash: data.datasetHash ? String(data.datasetHash) : undefined,
    executionFingerprint: data.executionFingerprint ? String(data.executionFingerprint) : undefined,
    status: (data.status as BacktestResult['status']) || 'COMPLETED',
    failureCategory: (data.failureCategory as BacktestFailureCategory) || undefined,
    configUsed: parsedConfig || undefined,
    requestedWindow: parsedReqWindow || undefined,
    timeframeHierarchy: parsedHierarchy || undefined,
    htfDataStatus: data.htfDataStatusText
      ? {
          mode: 'single_tf',
          barsCount: 0,
          detail: String(data.htfDataStatusText),
        }
      : undefined,
    diagnostics: data.diagnosticsSummary
      ? {
          barsEvaluated: barsEvaluated ?? 0,
          qualifiedZonesDetected: 0,
          activeZonesCount: 0,
          historicalZonesCount: 0,
          externalEventsCount: 0,
          internalEventsCount: 0,
          htfChochCount: 0,
          ltfChochCount: 0,
          sweepsCount: 0,
          potentialSetupsIdentified: 0,
          htfAlignmentFailures: 0,
          confirmationFailures: 0,
          rejectedEntryConditions: [],
          executionRestrictions: [],
          isLegitimateZeroTrade: totalTrades === 0,
          summary: String(data.diagnosticsSummary),
        }
      : undefined,
    createdAt: createdAtIso,
  };
}

export async function saveBacktestToFirestore(uid: string, bt: BacktestResult): Promise<string> {
  const id = makeDocId('bt');
  const path = `backtests/${id}`;
  try {
    await setDoc(doc(db, 'backtests', id), buildBacktestFirestorePayload(uid, bt));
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
    onTraders?: (traders: TraderMethodologyProfile[]) => void;
    onTrades: (trades: TradeRecord[]) => void;
    onMessages: (msgs: ChatMessage[]) => void;
    onWatchlists?: (lists: CustomWatchlist[]) => void;
    onAlerts?: (alerts: PriceAlert[]) => void;
    onBehaviorProfile?: (p: TraderBehaviorProfile) => void;
    onProposals?: (props: BehaviorProposal[]) => void;
    onWorkflowRuns?: (runs: WorkflowRun[]) => void;
    onLatestBacktest?: (bt: BacktestResult | null) => void;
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
              normalizedSourceKey: data.normalizedSourceKey ? String(data.normalizedSourceKey) : undefined,
              idempotencyKey: data.idempotencyKey ? String(data.idempotencyKey) : undefined,
              evidenceProfile: safeJsonParse<KnowledgeDocument['evidenceProfile']>(data.evidenceProfileJson),
              artifactRefId: data.artifactRefId ? String(data.artifactRefId) : undefined,
              evidenceCacheKey: data.evidenceCacheKey ? String(data.evidenceCacheKey) : undefined,
              storageState:
                data.storageState === 'CHUNKED' || data.storageState === 'PARTIAL'
                  ? data.storageState
                  : 'COMPLETE',
              createdAt: timestampToIso(data.createdAt),
            } as KnowledgeDocument;
          }),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'knowledgeDocs'),
    ),
  );

  // Isolated Studied Trader Methodology Profiles
  if (callbacks.onTraders) {
    const tradersQ = query(
      collection(db, 'traders'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(50),
    );
    unsubs.push(
      onSnapshot(
        tradersQ,
        (snap) => {
          callbacks.onTraders!(
            snap.docs.map((d) => deserializeTraderProfile(d.id, d.data() as Record<string, unknown>)),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'traders'),
      ),
    );
  }

  // Strategies (Lossless v2 + backward-compatible v1 deserialization + chunked artifact rehydration)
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
        const list = snap.docs.map((d) =>
          deserializeStrategyFromFirestore(d.id, d.data() as Record<string, unknown>),
        );
        callbacks.onStrategies(list);
        const chunked = list.filter((s) => s.storageState === 'CHUNKED' && !s.compilerSpec);
        if (chunked.length > 0) {
          void Promise.all(
            list.map((s) =>
              s.storageState === 'CHUNKED' && !s.compilerSpec
                ? loadStrategyWithArtifacts(uid, s).catch(() => s)
                : Promise.resolve(s),
            ),
          ).then((hydrated) => {
            callbacks.onStrategies(hydrated);
          });
        }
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

  // Workflow Runs (Phase 2C Multi-Agent Telemetry)
  if (callbacks.onWorkflowRuns) {
    const wfQ = query(
      collection(db, 'workflowRuns'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(30),
    );
    unsubs.push(
      onSnapshot(
        wfQ,
        (snap) => {
          callbacks.onWorkflowRuns!(
            snap.docs.map((d) => {
              const data = d.data();
              const fingerprints =
                safeJsonParse<WorkflowArtifactFingerprints>(data.artifactFingerprintsJson) || {};
              const invocations =
                safeJsonParse<AgentInvocationRecord[]>(data.agentInvocationsJson) || [];
              return {
                id: d.id,
                ownerId: String(data.ownerId || uid),
                idempotencyKey: String(data.idempotencyKey || d.id),
                intentTier: (data.intentTier as WorkflowIntentTier) || 'FULL_STRATEGY_PIPELINE',
                intentReason: String(data.intentReason || ''),
                status: (data.status as WorkflowStatus) || 'COMPLETED',
                currentStage: (data.currentStage as AgentStageNumber) || '08',
                targetStartStage: (data.targetStartStage as AgentStageNumber) || '01',
                completedStages: Array.isArray(data.completedStages)
                  ? (data.completedStages as AgentStageNumber[])
                  : [],
                strategyId: data.strategyId ? String(data.strategyId) : undefined,
                strategyVersion:
                  typeof data.strategyVersion === 'number' && data.strategyVersion > 0
                    ? data.strategyVersion
                    : undefined,
                traderId: data.traderId ? String(data.traderId) : undefined,
                sourceId: data.sourceId ? String(data.sourceId) : undefined,
                symbol: String(data.symbol || 'FX_IDC:EURUSD'),
                timeframe: (data.timeframe as TradingStrategy['timeframe']) || '1h',
                cancelRequested: Boolean(data.cancelRequested),
                artifactFingerprints: fingerprints,
                totalDurationMs: Number(data.totalDurationMs || 0),
                totalTokens: {
                  promptTokens: Number(data.totalTokensPrompt || 0),
                  outputTokens: Number(data.totalTokensOutput || 0),
                  thoughtTokens: Number(data.totalTokensThought || 0),
                  totalTokens: Number(data.totalTokensCount || 0),
                  estimated: Boolean(data.totalTokensEstimated),
                },
                agentInvocations: Array.isArray(invocations) ? invocations : [],
                finalReply: String(data.finalReply || ''),
                failureReason: data.failureReason ? String(data.failureReason) : undefined,
                createdAt: timestampToIso(data.createdAt),
                updatedAt: timestampToIso(data.updatedAt),
              } as WorkflowRun;
            }),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'workflowRuns'),
      ),
    );
  }

  // Latest Historical Backtest Run (hydrates metrics & trade markers across page refresh)
  if (callbacks.onLatestBacktest) {
    const btQ = query(
      collection(db, 'backtests'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(1),
    );
    unsubs.push(
      onSnapshot(
        btQ,
        (snap) => {
          const d = snap.docs[0];
          if (!d) {
            callbacks.onLatestBacktest!(null);
            return;
          }
          const data = d.data() as Record<string, unknown>;
          callbacks.onLatestBacktest!(
            hydrateBacktestFromFirestoreDoc(d.id, data, timestampToIso(data.createdAt)),
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'backtests'),
      ),
    );
  }

  return () => {
    for (const u of unsubs) u();
  };
}
