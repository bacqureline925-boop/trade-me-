import type {
  CompiledStrategySpec,
  KnowledgeDocument,
  PendingExtractionPersistencePayload,
  PersistedKnowledgeArtifact,
  PersistenceStageError,
  PersistenceStageName,
  StrategyApprovalState,
  TraderGlossaryTerm,
  TradingStrategy,
} from '../types/trading';
import {
  COMPILER_SPEC_JSON_MAX,
  GLOSSARY_JSON_MAX,
  STRATEGY_SCHEMA_VERSION,
  buildCorrectionPayload,
  buildImmutableVersionPayload,
  clampStr,
  computeExecutionRestricted,
  extractGlossaryTermsFromStrategy,
  inferTraderNameFromStrategy,
  makeDeterministicArtifactId,
  makeDeterministicDocId,
  makeDeterministicStrategyId,
  makeDeterministicTraderId,
  makeDeterministicVersionId,
  mergeTraderGlossary,
  normalizeSourceKey,
  normalizeTraderSlug,
  reassembleJsonChunks,
  resolveApprovalStatus,
  safeJsonStringify,
  sanitizeFirestoreId,
  serializeStrategyFieldsForFirestore,
  splitOversizedJsonChunks,
} from './strategyPersistence';

export interface PreparedKnowledgeDocRecord {
  id: string;
  data: Record<string, unknown>;
}

export interface PreparedTraderProfileRecord {
  id: string;
  isNew: boolean;
  data: Record<string, unknown>;
}

export interface PreparedStrategyRecord {
  id: string;
  data: Record<string, unknown>;
  fullStrategy: TradingStrategy;
}

export interface PreparedArtifactChunkRecord {
  id: string;
  parentId: string;
  data: Omit<PersistedKnowledgeArtifact, 'id' | 'createdAt'>;
}

export interface AtomicPersistenceResult {
  docId: string;
  strategyId: string;
  traderId: string;
  traderName: string;
  versionId: string;
  artifactIds: string[];
  chunkCount: number;
  storageState: 'COMPLETE' | 'CHUNKED';
  idempotentReplay: boolean;
}

export interface AtomicPersistenceTx {
  getKnowledgeDoc(docId: string): Promise<Record<string, unknown> | null>;
  getTraderProfile(traderId: string): Promise<Record<string, unknown> | null>;
  getStrategy(strategyId: string): Promise<Record<string, unknown> | null>;
  setKnowledgeDoc(docId: string, data: Record<string, unknown>, isCreate: boolean): void;
  setTraderProfile(traderId: string, data: Record<string, unknown>, isCreate: boolean): void;
  setStrategy(strategyId: string, data: Record<string, unknown>, isCreate: boolean): void;
  setVersion(strategyId: string, versionId: string, data: Record<string, unknown>): void;
  setCorrection(strategyId: string, correctionId: string, data: Record<string, unknown>): void;
  setStrategyArtifact(strategyId: string, artifactId: string, data: Record<string, unknown>): void;
}

export interface AtomicPersistenceRunner {
  runTransaction<T>(fn: (tx: AtomicPersistenceTx) => Promise<T>): Promise<T>;
}

export class StagedPersistenceError extends Error {
  stage: PersistenceStageName;
  retryable: boolean;
  payload: PendingExtractionPersistencePayload;

  constructor(stage: PersistenceStageName, message: string, payload: PendingExtractionPersistencePayload, retryable = true) {
    super(`[${stage}] ${message}`);
    this.name = 'StagedPersistenceError';
    this.stage = stage;
    this.retryable = retryable;
    this.payload = payload;
  }

  toStageError(): PersistenceStageError {
    return {
      stage: this.stage,
      message: this.message,
      retryable: this.retryable,
      occurredAt: new Date().toISOString(),
    };
  }
}

export function buildPendingExtractionPayload(input: {
  uid: string;
  idempotencyKey: string;
  docData?: Omit<KnowledgeDocument, 'id' | 'ownerId' | 'createdAt'>;
  stratBase: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  inferredTraderName?: string;
  modelVariantName?: string;
  existingDocId?: string;
  existingStrategyId?: string;
}): PendingExtractionPersistencePayload {
  const inferredTraderName = clampStr(
    input.inferredTraderName || input.stratBase.traderName || inferTraderNameFromStrategy(input.stratBase),
    120,
  );
  const traderId = makeDeterministicTraderId(input.uid, inferredTraderName);
  const docId = input.existingDocId
    ? sanitizeFirestoreId(input.existingDocId, '')
    : input.docData
      ? makeDeterministicDocId(input.uid, input.docData.sourceType, input.docData.sourceRef, input.idempotencyKey)
      : '';
  const variantSlug = input.modelVariantName || input.stratBase.modelVariantName || input.stratBase.modelVariantId || 'primary';
  const strategyId = input.existingStrategyId
    ? sanitizeFirestoreId(input.existingStrategyId, '')
    : makeDeterministicStrategyId(input.uid, docId, variantSlug, input.idempotencyKey);

  const normalizedDocData = input.docData
    ? {
        ...input.docData,
        normalizedSourceKey: input.docData.normalizedSourceKey || normalizeSourceKey(input.docData.sourceType, input.docData.sourceRef),
        idempotencyKey: input.idempotencyKey,
      }
    : undefined;

  const modelVariantId = input.modelVariantName || input.stratBase.modelVariantName
    ? sanitizeFirestoreId(`var-${normalizeTraderSlug(input.modelVariantName || input.stratBase.modelVariantName || 'primary').slice(0, 48)}`)
    : input.stratBase.modelVariantId;

  const stratBase: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> = {
    ...input.stratBase,
    docId,
    sourceId: docId,
    traderId,
    traderName: inferredTraderName,
    modelVariantId,
    modelVariantName: input.modelVariantName || input.stratBase.modelVariantName,
    idempotencyKey: input.idempotencyKey,
  };

  return {
    ownerId: input.uid,
    idempotencyKey: input.idempotencyKey,
    docId,
    strategyId,
    traderId,
    inferredTraderName,
    docData: normalizedDocData || {
      title: stratBase.sourceLabel || stratBase.name,
      sourceType: 'notes',
      sourceRef: 'manual',
      summary: stratBase.description || stratBase.name,
      concepts: [],
      indicators: [],
      rulesSummary: stratBase.entryRules.join('; ').slice(0, 4000) || 'Manual strategy',
    },
    stratBase,
    attemptCount: 0,
    savedAt: new Date().toISOString(),
  };
}

function buildEvidenceProfileJson(docData: Omit<KnowledgeDocument, 'id' | 'ownerId' | 'createdAt'>, strat: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>): string {
  const ep = strat.compilerSpec?.evidence_profile;
  const profile = docData.evidenceProfile ?? (ep
    ? {
        ingestionMechanism: ep.ingestion_mechanism,
        durationSeconds: ep.duration_seconds,
        segmentCount: ep.segment_count,
        segmentsCompleted: ep.segments_completed,
        segmentCoveragePct: ep.segment_coverage_pct,
        hasSpokenAudio: ep.has_spoken_audio,
        hasChartDemonstrations: ep.has_chart_demonstrations,
        totalTokens: ep.total_tokens,
        videoTokensUsed: ep.video_tokens_used,
        conflictCount: ep.cross_segment_conflicts?.length ?? 0,
      }
    : undefined);
  if (!profile) return '';
  try {
    return safeJsonStringify(profile, 16_000);
  } catch {
    return '';
  }
}

// Per-process in-flight promise deduplication for concurrent identical saves
const inFlightAtomicSaves = new Map<string, Promise<AtomicPersistenceResult>>();

/**
 * Executes an atomic, idempotent, owner-scoped Firestore transaction persisting:
 *   1. knowledgeDoc (if supplied and not yet created)
 *   2. trader methodology profile (created or glossary/links merged atomically)
 *   3. strategy parent doc (with real docId / sourceId — NEVER fabricated 'src-unknown')
 *   4. immutable v1 snapshot in strategies/{id}/versions/{versionId}
 *   5. optional approval correction audit entry
 *   6. chunked strategy artifact docs in strategies/{id}/artifacts/* when compilerSpec exceeds 180KB
 *
 * Guarantees:
 * - Zero partial writes or dangling source references on failure (transaction rollback).
 * - Safe idempotent retry: re-running with the same idempotencyKey returns existing IDs without duplicates.
 * - Preserves full rule preservation ledger, semantic completeness report, audiovisual evidence, Pine Script, and executionRestricted.
 */
export async function executeAtomicExtractionPersistence(
  runner: AtomicPersistenceRunner,
  uid: string,
  payload: PendingExtractionPersistencePayload,
  options?: {
    persistKnowledgeDoc?: boolean;
    changeNote?: string;
    injectFailureAtStage?: PersistenceStageName;
  },
): Promise<AtomicPersistenceResult> {
  const dedupKey = `${uid}:${payload.idempotencyKey}:${payload.strategyId}`;
  if (!options?.injectFailureAtStage) {
    const existingFlight = inFlightAtomicSaves.get(dedupKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const runPromise = (async (): Promise<AtomicPersistenceResult> => {
    const persistKnowledgeDoc = options?.persistKnowledgeDoc !== false && Boolean(payload.docId);
    const docId = persistKnowledgeDoc ? sanitizeFirestoreId(payload.docId, '') : '';
    const strategyId = sanitizeFirestoreId(payload.strategyId, '');
    const traderName = clampStr(payload.inferredTraderName || payload.stratBase.traderName || 'Unassigned Trader', 120);
    const traderId = sanitizeFirestoreId(payload.traderId || makeDeterministicTraderId(uid, traderName), 'trd-default');
    const versionId = makeDeterministicVersionId(strategyId, 1, 'initial');
    const approvalCorrId = makeDeterministicVersionId(strategyId, 1, 'approval').replace(/^v/, 'corr-');

    if (!uid) {
      throw new StagedPersistenceError('strategy', 'Authenticated user ID is required for durable persistence.', payload, false);
    }
    if (!strategyId) {
      throw new StagedPersistenceError('strategy', 'Valid deterministic strategy ID is required.', payload, false);
    }

    const failIf = (stage: PersistenceStageName) => {
      if (options?.injectFailureAtStage === stage) {
        throw new StagedPersistenceError(stage, `Simulated failure during ${stage} stage.`, {
          ...payload,
          failedStage: stage,
          attemptCount: (payload.attemptCount || 0) + 1,
        });
      }
    };

    try {
      return await runner.runTransaction<AtomicPersistenceResult>(async (tx) => {
        // PHASE 1: ALL READS FIRST (Firestore transaction requirement!)
        const existingDoc = docId ? await tx.getKnowledgeDoc(docId) : null;
        const existingTrader = await tx.getTraderProfile(traderId);
        const existingStrat = await tx.getStrategy(strategyId);

        // Enforce ownership safety on existing records (never hijack foreign/unowned legacy docs!)
        if (existingDoc && String(existingDoc.ownerId || '') !== uid) {
          throw new StagedPersistenceError(
            'knowledgeDoc',
            `Knowledge document ${docId} is owned by another account or unowned.`,
            payload,
            false,
          );
        }
        if (existingTrader && String(existingTrader.ownerId || '') !== uid) {
          throw new StagedPersistenceError(
            'traderProfile',
            `Trader profile ${traderId} is owned by another account or legacy unowned (quarantined).`,
            payload,
            false,
          );
        }
        if (existingStrat && String(existingStrat.ownerId || '') !== uid) {
          throw new StagedPersistenceError(
            'strategy',
            `Strategy ${strategyId} is owned by another account.`,
            payload,
            false,
          );
        }

        // Idempotent replay: if strategy already committed for this owner & ID, return cleanly with zero duplicates!
        if (existingStrat) {
          return {
            docId,
            strategyId,
            traderId,
            traderName,
            versionId,
            artifactIds: [],
            chunkCount: Number(existingStrat.compilerSpecChunkCount || 0),
            storageState: existingStrat.storageState === 'CHUNKED' ? 'CHUNKED' : 'COMPLETE',
            idempotentReplay: true,
          };
        }

        // Prepare compilerSpec chunking when oversized (>180KB) so nothing is silently truncated or dropped
        const rawSpecJson = payload.stratBase.compilerSpec ? JSON.stringify(payload.stratBase.compilerSpec) : '';
        const needsChunking = rawSpecJson.length > COMPILER_SPEC_JSON_MAX;
        const chunkPlan = needsChunking ? splitOversizedJsonChunks(rawSpecJson) : { payloadHash: '', totalBytes: 0, chunks: [] };
        const artifactIds = chunkPlan.chunks.map((c) =>
          makeDeterministicArtifactId(strategyId, 'compiler_spec_chunk', c.chunkIndex),
        );
        const primaryArtifactId = artifactIds[0] || '';
        const storageState: 'COMPLETE' | 'CHUNKED' = needsChunking ? 'CHUNKED' : 'COMPLETE';

        // PHASE 2: ALL WRITES
        // 2a. Knowledge Document
        if (persistKnowledgeDoc && docId && !existingDoc) {
          failIf('knowledgeDoc');
          const d = payload.docData;
          const concepts = (d.concepts || []).slice(0, 20).map((c) => clampStr(c, 280)).filter(Boolean);
          const indicators = (d.indicators || []).slice(0, 15).map((i) => clampStr(i, 120)).filter(Boolean);
          tx.setKnowledgeDoc(
            docId,
            {
              ownerId: uid,
              title: clampStr(d.title || payload.stratBase.sourceLabel || 'Untitled Source', 200),
              sourceType: d.sourceType,
              sourceRef: clampStr(d.sourceRef || 'manual', 500),
              summary: clampStr(d.summary || d.title || 'Source summary', 4000),
              concepts,
              indicators,
              rulesSummary: clampStr(d.rulesSummary || 'Extracted rules summary', 4000),
              normalizedSourceKey: clampStr(d.normalizedSourceKey || normalizeSourceKey(d.sourceType, d.sourceRef), 256),
              idempotencyKey: clampStr(payload.idempotencyKey, 160),
              evidenceProfileJson: buildEvidenceProfileJson(d, payload.stratBase),
              artifactRefId: primaryArtifactId,
              evidenceCacheKey: d.evidenceCacheKey ? sanitizeFirestoreId(d.evidenceCacheKey, '') : '',
              storageState,
            },
            true,
          );
        }

        // 2b. Strategy Parent Document
        failIf('strategy');
        const stratInput: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> = {
          ...payload.stratBase,
          docId,
          sourceId: docId,
          traderId,
          traderName,
          idempotencyKey: payload.idempotencyKey,
          compilerSpecArtifactId: primaryArtifactId || undefined,
          compilerSpecChunkCount: chunkPlan.chunks.length,
          storageState,
        };
        const serialized = serializeStrategyFieldsForFirestore(uid, stratInput, {
          traderId,
          traderName,
          sourceId: docId,
          strategyVersion: 1,
          latestApprovedVersion: resolveApprovalStatus(stratInput) === 'APPROVED' ? 1 : 0,
          correctionCount: 0,
        });
        tx.setStrategy(strategyId, serialized, true);

        const fullStrategy: TradingStrategy = {
          ...stratInput,
          id: strategyId,
          ownerId: uid,
          traderId,
          traderName,
          sourceId: docId,
          strategyVersion: 1,
          latestApprovedVersion: Number(serialized.latestApprovedVersion || 0),
          approvalStatus: serialized.approvalStatus as StrategyApprovalState,
          executionRestricted: Boolean(serialized.executionRestricted),
          schemaVersion: STRATEGY_SCHEMA_VERSION,
          correctionCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        // 2c. Immutable v1 Snapshot
        failIf('versionSnapshot');
        const versionStrat = needsChunking ? { ...fullStrategy, compilerSpec: undefined } : fullStrategy;
        tx.setVersion(
          strategyId,
          versionId,
          buildImmutableVersionPayload(
            uid,
            versionStrat,
            1,
            fullStrategy.approvalStatus || 'DRAFT_PENDING_APPROVAL',
            options?.changeNote || `Initial strategy v1 persisted from ${payload.stratBase.sourceLabel || 'source'}`,
          ),
        );

        // 2d. Optional Approval Correction Entry
        if (fullStrategy.approvalStatus === 'APPROVED') {
          failIf('correctionAudit');
          tx.setCorrection(
            strategyId,
            approvalCorrId,
            buildCorrectionPayload(uid, strategyId, traderId, 0, 1, 'Initial approved snapshot created', 'approval'),
          );
        }

        // 2e. Chunked Overflow Artifact Docs (if compilerSpec > 180KB)
        if (needsChunking) {
          failIf('artifactChunks');
          chunkPlan.chunks.forEach((slice, idx) => {
            tx.setStrategyArtifact(strategyId, artifactIds[idx], {
              ownerId: uid,
              parentType: 'strategy',
              parentId: strategyId,
              artifactKind: 'compiler_spec_chunk',
              chunkIndex: slice.chunkIndex,
              chunkCount: slice.chunkCount,
              payloadHash: slice.payloadHash,
              byteLength: slice.byteLength,
              payloadJson: slice.payloadJson,
            });
          });
        }

        // 2f. Isolated Trader Methodology Profile & Glossary Merge
        failIf('traderProfile');
        const extractedTerms: TraderGlossaryTerm[] = extractGlossaryTermsFromStrategy(fullStrategy);
        if (!existingTrader) {
          tx.setTraderProfile(
            traderId,
            {
              ownerId: uid,
              displayName: traderName,
              slug: normalizeTraderSlug(traderName),
              summary: clampStr(`Isolated methodology profile for ${traderName}.`, 1200),
              terminologyGlossaryJson: safeJsonStringify(extractedTerms.slice(0, 80), GLOSSARY_JSON_MAX) || '[]',
              sourceDocIds: docId ? [docId] : [],
              strategyIds: [strategyId],
            },
            true,
          );
        } else {
          const prevGlossary = (() => {
            try {
              const parsed = JSON.parse(String(existingTrader.terminologyGlossaryJson || '[]'));
              return Array.isArray(parsed) ? (parsed as TraderGlossaryTerm[]) : [];
            } catch {
              return [];
            }
          })();
          const nextGlossary = mergeTraderGlossary(prevGlossary, extractedTerms);
          const prevDocs = Array.isArray(existingTrader.sourceDocIds) ? (existingTrader.sourceDocIds as string[]) : [];
          const prevStrats = Array.isArray(existingTrader.strategyIds) ? (existingTrader.strategyIds as string[]) : [];
          tx.setTraderProfile(
            traderId,
            {
              ownerId: uid,
              displayName: traderName,
              slug: String(existingTrader.slug || normalizeTraderSlug(traderName)),
              summary: clampStr(existingTrader.summary || `Isolated methodology profile for ${traderName}.`, 1200),
              terminologyGlossaryJson: safeJsonStringify(nextGlossary, GLOSSARY_JSON_MAX) || '[]',
              sourceDocIds: Array.from(new Set([...prevDocs, ...(docId ? [docId] : [])])).slice(0, 100),
              strategyIds: Array.from(new Set([...prevStrats, strategyId])).slice(0, 100),
            },
            false,
          );
        }

        return {
          docId,
          strategyId,
          traderId,
          traderName,
          versionId,
          artifactIds,
          chunkCount: chunkPlan.chunks.length,
          storageState,
          idempotentReplay: false,
        };
      });
    } catch (err) {
      if (err instanceof StagedPersistenceError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new StagedPersistenceError('strategy', msg, {
        ...payload,
        lastError: msg,
        attemptCount: (payload.attemptCount || 0) + 1,
      });
    }
  })();

  if (!options?.injectFailureAtStage) {
    inFlightAtomicSaves.set(dedupKey, runPromise);
  }
  try {
    return await runPromise;
  } finally {
    if (!options?.injectFailureAtStage) {
      inFlightAtomicSaves.delete(dedupKey);
    }
  }
}

/**
 * Rehydrates an oversized chunked compilerSpec seamlessly while preserving executionRestricted.
 */
export function rehydrateChunkedCompilerSpec(
  strategy: TradingStrategy,
  artifactChunks: PersistedKnowledgeArtifact[],
): TradingStrategy {
  if (strategy.compilerSpec || strategy.storageState !== 'CHUNKED' || artifactChunks.length === 0) {
    return strategy;
  }
  const specChunks = artifactChunks.filter((a) => a.artifactKind === 'compiler_spec_chunk');
  const assembled = reassembleJsonChunks(specChunks);
  if (!assembled.ok) {
    console.warn(`[Persistence] Could not reassemble chunked spec for ${strategy.id}: ${assembled.error}`);
    return { ...strategy, executionRestricted: true };
  }
  try {
    const parsed = JSON.parse(assembled.json) as CompiledStrategySpec;
    const next: TradingStrategy = { ...strategy, compilerSpec: parsed };
    next.executionRestricted = Boolean(strategy.executionRestricted || computeExecutionRestricted(next));
    return next;
  } catch {
    return { ...strategy, executionRestricted: true };
  }
}

// ============================================================================
// Client-side recoverable draft buffer (localStorage only — NOT authoritative DB)
// ============================================================================
const PENDING_DRAFT_PREFIX = 'stratview_pending_persistence_v1_';

export function savePendingPersistenceDraft(
  uid: string,
  payload: PendingExtractionPersistencePayload,
): void {
  try {
    if (!uid || typeof window === 'undefined' || !window.localStorage) return;
    if (payload.ownerId && payload.ownerId !== uid) return;
    window.localStorage.setItem(
      `${PENDING_DRAFT_PREFIX}${uid}`,
      JSON.stringify({ ...payload, ownerId: uid }),
    );
  } catch {
    // Non-fatal if storage quota exceeded
  }
}

export function loadPendingPersistenceDraft(
  uid: string,
): PendingExtractionPersistencePayload | null {
  try {
    if (!uid || typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${PENDING_DRAFT_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingExtractionPersistencePayload;
    if (!parsed || typeof parsed !== 'object') return null;
    // Reject any draft belonging to another account or failing deterministic traderId ownership check
    if (parsed.ownerId && parsed.ownerId !== uid) return null;
    const expectedTraderId = makeDeterministicTraderId(uid, parsed.inferredTraderName || 'Unassigned Trader');
    if (parsed.traderId && parsed.traderId !== expectedTraderId) return null;
    return { ...parsed, ownerId: uid };
  } catch {
    return null;
  }
}

export function clearPendingPersistenceDraft(uid: string): void {
  try {
    if (!uid || typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(`${PENDING_DRAFT_PREFIX}${uid}`);
  } catch {
    // ignore
  }
}
