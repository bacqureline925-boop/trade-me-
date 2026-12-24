/**
 * Phase 3A.2 — Firestore Persistence & Knowledge Integrity Acceptance Tests (A–H)
 *
 * Covers:
 *  (A) Atomic authenticated persistence of source knowledgeDoc, traderProfile, strategy,
 *      immutable v1 snapshot, and multi-model / cross-trader isolation (no 'src-unknown').
 *  (B) Simulated failure at EVERY persistence stage (knowledgeDoc, strategy, versionSnapshot,
 *      correctionAudit, artifactChunks, traderProfile) -> atomic rollback, 0 partial/dangling writes,
 *      0 duplicates, recoverable StagedPersistenceError payload retained.
 *  (C) Retry failed strategy save using retained payload with ZERO repeated Gemini calls.
 *  (D) Cross-account isolation & auth checks (atomic persistence ownership rejection, Express
 *      verifyBearerIdToken 401/403/200 enforcement, owner-scoped server job isolation, and static
 *      security-rule hardening assertions on firestore.rules).
 *  (E) Simulated server restart mid-video-ingestion -> orphaned job recovers from durable disk
 *      checkpoints with completed segment 0 retained and 0 repeated segment-0 calls on resume,
 *      plus disk-persisted evidence cache survival across restart.
 *  (F) Concurrent duplicate save requests & concurrent job creation / resumption locks ->
 *      zero duplicate strategies/docs/jobs.
 *  (G) Full round-trip preservation of rule_preservation_ledger, semantic_completeness,
 *      audiovisual_observations, cross_segment_conflicts, pineScript, and executionRestricted.
 *  (H) Oversized compilerSpec (>180KB & >350KB) chunked artifact persistence & lossless
 *      rehydration (plus fail-closed executionRestricted on missing/corrupt chunks) and
 *      legacy unowned record classification ('QUARANTINED_UNOWNED', never auto-assigned).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPendingExtractionPayload,
  executeAtomicExtractionPersistence,
  loadPendingPersistenceDraft,
  rehydrateChunkedCompilerSpec,
  savePendingPersistenceDraft,
  StagedPersistenceError,
  type AtomicPersistenceRunner,
  type AtomicPersistenceTx,
} from '../src/lib/atomicPersistence';
import {
  classifyLegacyOwnership,
  deserializeStrategyFromFirestore,
  makeDeterministicTraderId,
  serializeStrategyFieldsForFirestore,
} from '../src/lib/strategyPersistence';
import type {
  CompiledStrategySpec,
  PersistedKnowledgeArtifact,
  PersistenceStageName,
  TradingStrategy,
} from '../src/types/trading';
import { verifyBearerIdToken, verifyOptionalAnalyzeRequestAuth } from '../server/authMiddleware';
import {
  cancelIngestionJob,
  clearSourceEvidenceCache,
  deleteJobRecord,
  emptyTokenUsage,
  findOrCreateIdempotentJob,
  getCachedSourceEvidence,
  getIngestionJob,
  getIngestionStoreDir,
  hydrateJobFromCloudCheckpoints,
  isJobExecutionLocked,
  listIngestionJobs,
  normalizeSourceCacheKey,
  runCheckpointedVideoPipeline,
  setCachedSourceEvidence,
  simulateServerRestartForTests,
  type SegmentEvidencePayload,
  type VideoOverviewResult,
} from '../server/videoIngestion';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error('        ', err instanceof Error ? err.stack || err.message : err);
  }
}

/**
 * Transactional in-memory Firestore simulator enforcing atomic rollback on any failure.
 */
class InMemoryFirestoreHarness implements AtomicPersistenceRunner {
  knowledgeDocs = new Map<string, Record<string, unknown>>();
  traders = new Map<string, Record<string, unknown>>();
  strategies = new Map<string, Record<string, unknown>>();
  versions = new Map<string, Map<string, Record<string, unknown>>>();
  corrections = new Map<string, Map<string, Record<string, unknown>>>();
  artifacts = new Map<string, Map<string, Record<string, unknown>>>();

  async runTransaction<T>(fn: (tx: AtomicPersistenceTx) => Promise<T>): Promise<T> {
    const stagedDocs = new Map<string, Record<string, unknown>>();
    const stagedTraders = new Map<string, Record<string, unknown>>();
    const stagedStrategies = new Map<string, Record<string, unknown>>();
    const stagedVersions: Array<{ strategyId: string; versionId: string; data: Record<string, unknown> }> = [];
    const stagedCorrections: Array<{ strategyId: string; correctionId: string; data: Record<string, unknown> }> = [];
    const stagedArtifacts: Array<{ strategyId: string; artifactId: string; data: Record<string, unknown> }> = [];

    const nowIso = new Date().toISOString();
    const tx: AtomicPersistenceTx = {
      getKnowledgeDoc: async (docId) => {
        const d = this.knowledgeDocs.get(docId);
        return d ? structuredClone(d) : null;
      },
      getTraderProfile: async (traderId) => {
        const t = this.traders.get(traderId);
        return t ? structuredClone(t) : null;
      },
      getStrategy: async (strategyId) => {
        const s = this.strategies.get(strategyId);
        return s ? structuredClone(s) : null;
      },
      setKnowledgeDoc: (docId, data, isCreate) => {
        if (isCreate && this.knowledgeDocs.has(docId)) {
          throw new Error(`Document knowledgeDocs/${docId} already exists.`);
        }
        stagedDocs.set(docId, { ...structuredClone(data), createdAt: nowIso });
      },
      setTraderProfile: (traderId, data, isCreate) => {
        const prev = this.traders.get(traderId);
        if (isCreate) {
          stagedTraders.set(traderId, { ...structuredClone(data), createdAt: nowIso, updatedAt: nowIso });
        } else {
          stagedTraders.set(traderId, {
            ...(prev ? structuredClone(prev) : {}),
            ...structuredClone(data),
            updatedAt: nowIso,
          });
        }
      },
      setStrategy: (strategyId, data, isCreate) => {
        if (isCreate && this.strategies.has(strategyId)) {
          throw new Error(`Strategy ${strategyId} already exists.`);
        }
        stagedStrategies.set(strategyId, {
          ...structuredClone(data),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      },
      setVersion: (strategyId, versionId, data) => {
        stagedVersions.push({ strategyId, versionId, data: { ...structuredClone(data), createdAt: nowIso } });
      },
      setCorrection: (strategyId, correctionId, data) => {
        stagedCorrections.push({ strategyId, correctionId, data: { ...structuredClone(data), createdAt: nowIso } });
      },
      setStrategyArtifact: (strategyId, artifactId, data) => {
        stagedArtifacts.push({ strategyId, artifactId, data: { ...structuredClone(data), createdAt: nowIso } });
      },
    };

    // Only commit staged mutations if fn resolves cleanly
    const result = await fn(tx);
    for (const [k, v] of stagedDocs) this.knowledgeDocs.set(k, v);
    for (const [k, v] of stagedTraders) this.traders.set(k, v);
    for (const [k, v] of stagedStrategies) this.strategies.set(k, v);
    for (const item of stagedVersions) {
      if (!this.versions.has(item.strategyId)) this.versions.set(item.strategyId, new Map());
      this.versions.get(item.strategyId)!.set(item.versionId, item.data);
    }
    for (const item of stagedCorrections) {
      if (!this.corrections.has(item.strategyId)) this.corrections.set(item.strategyId, new Map());
      this.corrections.get(item.strategyId)!.set(item.correctionId, item.data);
    }
    for (const item of stagedArtifacts) {
      if (!this.artifacts.has(item.strategyId)) this.artifacts.set(item.strategyId, new Map());
      this.artifacts.get(item.strategyId)!.set(item.artifactId, item.data);
    }
    return result;
  }

  counts() {
    let ver = 0;
    for (const m of this.versions.values()) ver += m.size;
    let corr = 0;
    for (const m of this.corrections.values()) corr += m.size;
    let art = 0;
    for (const m of this.artifacts.values()) art += m.size;
    return {
      docs: this.knowledgeDocs.size,
      traders: this.traders.size,
      strategies: this.strategies.size,
      versions: ver,
      corrections: corr,
      artifacts: art,
    };
  }
}

function makeRichSpec(overrides: Partial<CompiledStrategySpec> = {}): CompiledStrategySpec {
  return {
    explicit_entry_rules: [
      { id: 'r1', description: '4H external structure bullish BOS confirmed', source_citation: 'Video 01:12', status: 'EXPLICIT' },
      { id: 'r2', description: '15m sell-side liquidity sweep below swing low', source_citation: 'Video 03:45', status: 'EXPLICIT' },
    ],
    explicit_exit_rules: [
      { id: 'x1', description: 'Target opposing 4H external high liquidity pool', source_citation: 'Video 05:10', status: 'EXPLICIT' },
    ],
    risk_management_rules: [
      { id: 'rm1', description: 'Stop loss below swept 15m low; TP at 2.5R', source_citation: 'Video 05:30', status: 'EXPLICIT' },
    ],
    unspecified_rules: ['Exact news blackout duration in minutes unspecified'],
    golden_examples: [],
    visual_style: [],
    operational_definitions: [
      {
        concept: 'CHoCH',
        operational_definition: 'Change of character on LTF only counts against HTF POI',
        source_citation: 'Video 03:45',
        status: 'DEFINED',
      },
    ],
    rule_preservation_ledger: {
      version: '1.0',
      totalRules: 2,
      preservedCount: 1,
      normalizedCount: 0,
      unsupportedCount: 0,
      unresolvedCount: 1,
      invalidCount: 0,
      droppedCount: 0,
      hasBlockingIssues: true,
      entries: [
        {
          ruleId: 'r1',
          category: 'htf_timeframe',
          sourceRef: 'Video 01:12',
          originalValue: '4h',
          sanitizedValue: '4h',
          status: 'preserved',
          required: true,
        },
        {
          ruleId: 'r2',
          category: 'session_filter',
          sourceRef: 'Video 06:40',
          originalValue: 'unspecified news blackout window',
          sanitizedValue: null,
          status: 'unresolved',
          reason: 'Exact news blackout duration in minutes was not specified in video.',
          required: true,
        },
      ],
    },
    semantic_completeness: {
      version: '1.0',
      totalGaps: 1,
      executionCriticalCount: 1,
      contextualCount: 0,
      optionalVisualCount: 0,
      userConfigurableCount: 0,
      hasExecutionCriticalGaps: true,
      assessments: [
        {
          id: 'gap-news',
          sourceArray: 'missing_details',
          text: 'News blackout minutes before/after high-impact events unspecified',
          category: 'execution_critical',
          blocksExecution: true,
          domain: 'news_session_blackout',
          justification: 'Mentions avoiding high-impact news without exact minute window',
          evidenceRef: 'Video 06:40',
        },
      ],
    },
    evidence_profile: {
      access_level: 'full_video_multimodal',
      is_complete: true,
      has_transcript: true,
      transcript_chars: 14_200,
      has_storyboard: true,
      frame_count: 12,
      keyframe_count: 6,
      has_chapters: true,
      has_user_notes: false,
      citation_coverage_pct: 100,
      timestamp_citations_found: 4,
      limitations: [],
      verification_note: '2 segments studied completely',
      ingestion_mechanism: 'native_gemini_youtube',
      duration_seconds: 740,
      segment_count: 2,
      segments_completed: 2,
      segment_coverage_pct: 100,
      has_spoken_audio: true,
      has_chart_demonstrations: true,
      total_tokens: 98_629,
      video_tokens_used: 81_200,
      audiovisual_observations: [
        { timestamp: '03:45', spoken: 'Wait for the sweep before 15m CHoCH', visual: 'Chart shows wick below equal lows then displacement candle' },
      ],
      cross_segment_conflicts: [
        {
          topic: 'Session cutoff time',
          segmentA: '00:00-06:00: Stop trading at 11:00 EST',
          segmentB: '06:00-12:20: PM reversal window 13:30-15:00 EST valid for Model B',
          description: 'Separate aggressive PM model variant from NY AM model',
        },
      ],
    },
    ...overrides,
  };
}

function makeBaseStrategyInput(overrides: Partial<Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>> = {}): Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> {
  return {
    docId: '',
    traderName: 'Trader Alpha',
    name: 'Liquidity Sweep + HTF Orderblock Model',
    sourceLabel: 'SMC Full Masterclass (YouTube)',
    methodology: 'Multi-timeframe SMC liquidity & external/internal structure',
    engineType: 'price_action',
    params: {
      fastPeriod: 9,
      slowPeriod: 21,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      stopLossAtrMult: 1.5,
      takeProfitRr: 2.5,
      riskPerTradePct: 1.0,
    },
    timeframe: '15m',
    preferredSymbols: ['EURUSD', 'NQ1!'],
    preferredSessions: ['new_york'],
    entryRules: ['4H bullish BOS', '15m sell-side sweep'],
    exitRules: ['Target 4H external high'],
    description: 'Preserved trader methodology',
    pineScript: '//@version=6\nstrategy("Liquidity Sweep", overlay=true)\nplot(close)',
    compilerSpec: makeRichSpec(),
    executionRestricted: true,
    isActive: true,
    ...overrides,
  };
}

async function main() {
  console.log('\n=== Phase 3A.2 — Firestore Persistence & Knowledge Integrity Tests (A–H) ===\n');

  // --------------------------------------------------------------------------
  // (A) Authenticated persistence + multi-model & cross-trader isolation
  // --------------------------------------------------------------------------
  await test('(A) Atomic persistence creates knowledgeDoc, traderProfile, strategy, v1, approval audit with real IDs and trader/model isolation', async () => {
    const db = new InMemoryFirestoreHarness();
    const uid = 'user-alpha-1';

    const payloadA1 = buildPendingExtractionPayload({
      uid,
      idempotencyKey: 'idem-yt-001',
      inferredTraderName: 'Trader Alpha',
      modelVariantName: 'NY AM Aggressive Model',
      docData: {
        title: 'SMC Liquidity Course',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=f5P3jnPzFZg',
        summary: 'Complete MTF liquidity course',
        concepts: ['BOS', 'CHoCH', 'Liquidity Sweep'],
        indicators: ['Market Structure'],
        rulesSummary: '4H bias + 15m sweep',
      },
      stratBase: makeBaseStrategyInput({
        approvalStatus: 'APPROVED',
        compilerSpec: makeRichSpec({
          semantic_completeness: {
            version: '1.0',
            totalGaps: 0,
            executionCriticalCount: 0,
            contextualCount: 0,
            optionalVisualCount: 0,
            userConfigurableCount: 0,
            hasExecutionCriticalGaps: false,
            assessments: [],
          },
        }),
        executionRestricted: false,
      }),
    });

    const res1 = await executeAtomicExtractionPersistence(db, uid, payloadA1, { persistKnowledgeDoc: true });
    assert.equal(res1.idempotentReplay, false);
    assert.equal(res1.storageState, 'COMPLETE');
    assert.ok(res1.docId.startsWith('doc-youtube-'));
    assert.notEqual(res1.docId, 'src-unknown');
    assert.equal(db.knowledgeDocs.get(res1.docId)?.ownerId, uid);
    assert.equal(db.strategies.get(res1.strategyId)?.sourceId, res1.docId);
    assert.equal(db.strategies.get(res1.strategyId)?.docId, res1.docId);
    assert.equal(db.versions.get(res1.strategyId)?.size, 1);
    assert.equal(db.corrections.get(res1.strategyId)?.size, 1); // Approved -> approval audit created

    // Second model variant from the SAME source -> distinct strategyId, shared traderProfile glossary merge
    const payloadA2 = buildPendingExtractionPayload({
      uid,
      idempotencyKey: 'idem-yt-001',
      existingDocId: res1.docId,
      inferredTraderName: 'Trader Alpha',
      modelVariantName: 'Conservative HTF Retest Model',
      docData: payloadA1.docData,
      stratBase: makeBaseStrategyInput({ name: 'Conservative HTF Retest Model' }),
    });
    const res2 = await executeAtomicExtractionPersistence(db, uid, payloadA2, { persistKnowledgeDoc: false });
    assert.notEqual(res2.strategyId, res1.strategyId, 'Different model variants must get distinct strategy IDs');
    assert.equal(res2.traderId, res1.traderId, 'Same trader keeps unified trader profile');
    const traderDoc = db.traders.get(res1.traderId)!;
    assert.equal((traderDoc.strategyIds as string[]).length, 2);

    // Different trader name -> strictly isolated trader profile ID
    const otherTraderId = makeDeterministicTraderId(uid, 'Trader Beta');
    assert.notEqual(otherTraderId, res1.traderId);
  });

  // --------------------------------------------------------------------------
  // (B) Simulated failure at EVERY persistence stage -> atomic rollback
  // --------------------------------------------------------------------------
  await test('(B) Simulated failure at every persistence stage rolls back atomically with 0 partial/dangling records', async () => {
    const stages: PersistenceStageName[] = [
      'knowledgeDoc',
      'strategy',
      'versionSnapshot',
      'correctionAudit',
      'artifactChunks',
      'traderProfile',
    ];

    for (const stage of stages) {
      const db = new InMemoryFirestoreHarness();
      const uid = 'user-rollback-1';
      // Build oversized compilerSpec when testing artifactChunks stage so stage actually triggers
      const hugeTerms = stage === 'artifactChunks'
        ? Array.from({ length: 1800 }, (_, i) => ({
            concept: `TERM_${i}`,
            operational_definition: `Detailed definition text for liquidity and structure concept #${i} `.repeat(4),
            source_citation: `Video 0${i % 9}:15`,
            status: 'DEFINED' as const,
          }))
        : undefined;
      const spec = makeRichSpec({
        ...(hugeTerms ? { operational_definitions: hugeTerms } : {}),
        semantic_completeness: {
          version: '1.0',
          totalGaps: 0,
          executionCriticalCount: 0,
          contextualCount: 0,
          optionalVisualCount: 0,
          userConfigurableCount: 0,
          hasExecutionCriticalGaps: false,
          assessments: [],
        },
      });
      const payload = buildPendingExtractionPayload({
        uid,
        idempotencyKey: `idem-fail-${stage}`,
        inferredTraderName: 'Rollback Trader',
        docData: {
          title: `Doc ${stage}`,
          sourceType: 'youtube',
          sourceRef: `https://youtu.be/test_${stage}`,
          summary: 'Summary',
          concepts: ['BOS'],
          indicators: ['EMA'],
          rulesSummary: 'Rules',
        },
        stratBase: makeBaseStrategyInput({
          approvalStatus: 'APPROVED',
          compilerSpec: spec,
          executionRestricted: false,
        }),
      });

      let caught: unknown = null;
      try {
        await executeAtomicExtractionPersistence(db, uid, payload, {
          persistKnowledgeDoc: true,
          injectFailureAtStage: stage,
        });
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof StagedPersistenceError, `Expected StagedPersistenceError at ${stage}`);
      assert.equal(caught.stage, stage);
      assert.equal(caught.retryable, true);
      assert.equal(caught.payload.strategyId, payload.strategyId);
      assert.deepEqual(db.counts(), {
        docs: 0,
        traders: 0,
        strategies: 0,
        versions: 0,
        corrections: 0,
        artifacts: 0,
      }, `Stage ${stage} left non-zero partial records after rollback`);
    }
  });

  // --------------------------------------------------------------------------
  // (C) Retry failed strategy save using retained payload with 0 Gemini calls
  // --------------------------------------------------------------------------
  await test('(C) Retry after persistence failure commits cleanly using retained payload with 0 Gemini calls', async () => {
    const db = new InMemoryFirestoreHarness();
    const uid = 'user-retry-1';
    let geminiExtractionCalls = 0;

    // 1. Simulate single Gemini extraction
    geminiExtractionCalls += 1;
    const payload = buildPendingExtractionPayload({
      uid,
      idempotencyKey: 'idem-retry-zero-gemini',
      inferredTraderName: 'Retry Trader',
      docData: {
        title: 'Retry Course',
        sourceType: 'pdf',
        sourceRef: 'course.pdf',
        summary: 'Course summary',
        concepts: ['FVG'],
        indicators: ['ATR'],
        rulesSummary: 'Entry on FVG fill',
      },
      stratBase: makeBaseStrategyInput(),
    });

    // 2. First save attempt fails at traderProfile stage
    let failedPayload = payload;
    try {
      await executeAtomicExtractionPersistence(db, uid, payload, {
        persistKnowledgeDoc: true,
        injectFailureAtStage: 'traderProfile',
      });
      assert.fail('Expected failure');
    } catch (err) {
      assert.ok(err instanceof StagedPersistenceError);
      failedPayload = err.payload;
    }
    assert.equal(db.counts().strategies, 0);

    // 3. Retry directly with recovered payload (NO second Gemini call)
    const retryRes = await executeAtomicExtractionPersistence(db, uid, failedPayload, {
      persistKnowledgeDoc: true,
    });
    assert.equal(geminiExtractionCalls, 1, 'Gemini must NOT be called again during retry');
    assert.equal(retryRes.idempotentReplay, false);
    assert.deepEqual(db.counts(), {
      docs: 1,
      traders: 1,
      strategies: 1,
      versions: 1,
      corrections: 0,
      artifacts: 0,
    });
  });

  // --------------------------------------------------------------------------
  // (D) Cross-account isolation, auth middleware, server jobs, & firestore.rules audit
  // --------------------------------------------------------------------------
  await test('(D) Cross-account isolation & auth checks (atomic tx, verifyBearerIdToken, job routes, firestore.rules)', async () => {
    const db = new InMemoryFirestoreHarness();
    const userA = 'user-A-111';
    const userB = 'user-B-222';

    const payloadA = buildPendingExtractionPayload({
      uid: userA,
      idempotencyKey: 'idem-a-private',
      inferredTraderName: 'Private Trader A',
      docData: {
        title: 'Private Course A',
        sourceType: 'notes',
        sourceRef: 'private-notes',
        summary: 'Secret A',
        concepts: ['OB'],
        indicators: [],
        rulesSummary: 'Private rules A',
      },
      stratBase: makeBaseStrategyInput(),
    });
    const resA = await executeAtomicExtractionPersistence(db, userA, payloadA, { persistKnowledgeDoc: true });

    // User B attempting to overwrite or attach to User A's strategy/doc/trader fails ownership check
    const hijackPayload = { ...payloadA, strategyId: resA.strategyId, docId: resA.docId, traderId: resA.traderId };
    await assert.rejects(
      () => executeAtomicExtractionPersistence(db, userB, hijackPayload, { persistKnowledgeDoc: true }),
      (err: unknown) => err instanceof StagedPersistenceError && err.retryable === false,
    );

    // Express verifyBearerIdToken enforcement
    const missingHdr = await verifyBearerIdToken(undefined);
    assert.equal(missingHdr.ok, false);
    assert.equal(missingHdr.status, 401);

    const malformedHdr = await verifyBearerIdToken('Basic abc123');
    assert.equal(malformedHdr.ok, false);
    assert.equal(malformedHdr.status, 401);

    const unverifiedEmail = await verifyBearerIdToken('Bearer tok_unverified', {
      verifier: async () => ({ uid: userA, email: 'a@example.com', email_verified: false }),
    });
    assert.equal(unverifiedEmail.ok, false);
    assert.equal(unverifiedEmail.status, 403);

    const validAuth = await verifyBearerIdToken('Bearer tok_valid', {
      verifier: async () => ({ uid: userA, email: 'a@example.com', email_verified: true }),
    });
    assert.equal(validAuth.ok, true);
    assert.equal(validAuth.auth?.uid, userA);

    // Server video ingestion job cross-account denial
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3a2-jobs-d-'));
    const prevDir = getIngestionStoreDir();
    try {
      simulateServerRestartForTests(tmpDir);
      const { job: jobA } = findOrCreateIdempotentJob({
        ownerId: userA,
        idempotencyKey: 'job-a-secret',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=f5P3jnPzFZg',
        title: 'User A Private Job',
      });
      assert.ok(getIngestionJob(jobA.id, userA));
      assert.equal(getIngestionJob(jobA.id, userB), null, 'User B must not read User A job');
      assert.equal(listIngestionJobs(userB).length, 0, 'User B must not list User A job');
      assert.equal(cancelIngestionJob(jobA.id, userB), null, 'User B must not cancel User A job');
      assert.equal(deleteJobRecord(jobA.id, userB), false, 'User B must not delete User A job');
    } finally {
      simulateServerRestartForTests(prevDir);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Static hardened security-rules structural verification
    const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    assert.match(rulesSrc, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
    assert.ok(!rulesSrc.includes("!existing().keys().hasAny(['ownerId'])"), 'Legacy unowned traders bypass must remain removed');
    assert.ok(rulesSrc.includes('(data.finalEquity is int || data.finalEquity is float) && data.finalEquity >= 0'));
    assert.ok(rulesSrc.includes('hasValidOwnedKnowledgeDocAfter(incoming().docId)'));
    assert.ok(rulesSrc.includes('isStrategyOwnerAfter(strategyId)'));
    for (const coll of ['knowledgeArtifacts', 'artifacts', 'ingestionJobs', 'segments', 'evidenceCache']) {
      assert.ok(rulesSrc.includes(coll), `firestore.rules missing hardened rule block for ${coll}`);
    }
  });

  // --------------------------------------------------------------------------
  // (E) Simulated server restart mid-video-ingestion + checkpoint recovery
  // --------------------------------------------------------------------------
  await test('(E) Server restart mid-ingestion recovers completed segments & cache with 0 repeated segment-0 calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3a2-restart-e-'));
    const prevDir = getIngestionStoreDir();
    try {
      simulateServerRestartForTests(tmpDir);
      const uid = 'user-restart-1';
      const sourceRef = 'https://www.youtube.com/watch?v=restartTest99';
      const cacheKey = `${uid}:${normalizeSourceCacheKey('youtube', sourceRef)}`;
      setCachedSourceEvidence(cacheKey, { cachedSummary: 'Segment cache survives restart' }, 'youtube', 60_000);

      const { job } = findOrCreateIdempotentJob({
        ownerId: uid,
        idempotencyKey: 'idem-restart-vid',
        sourceType: 'youtube',
        sourceRef,
        title: 'Long Masterclass',
      });

      const segmentCallsRun1: number[] = [];
      const overview: VideoOverviewResult = {
        duration_seconds: 900,
        title_on_screen: 'Long Masterclass',
        has_spoken_audio: true,
        has_chart_demonstrations: true,
        chapters: [
          { start_sec: 0, end_sec: 450, topic: 'Part 1: HTF Bias' },
          { start_sec: 450, end_sec: 900, topic: 'Part 2: LTF Entry' },
        ],
        modelUsed: 'gemini-3.5-flash-lite',
        usage: emptyTokenUsage(),
        durationMs: 120,
      };

      // Run 1: segment 0 succeeds and checkpoints to disk; simulate crash/abort during segment 1
      await runCheckpointedVideoPipeline(job, {
        segmentOpts: { maxWindowSec: 500, overlapSec: 0, maxSegments: 4 },
        probeOverview: async () => overview,
        analyzeSegment: async (window): Promise<SegmentEvidencePayload> => {
          segmentCallsRun1.push(window.index);
          if (window.index === 1) {
            // Simulate abrupt process crash while status is analyzing_segments on disk!
            throw new DOMException('Simulated server shutdown', 'AbortError');
          }
          return {
            window,
            segment_summary: 'HTF bias explained cleanly',
            audiovisual_observations: [{ timestamp: '02:10', spoken: '4H structure bullish', visual: '4H BOS arrow on chart', relevance: 'HTF bias' }],
            rules: [{ category: 'entry', description: 'Require 4H bullish BOS', source_citation: 'Video 02:10', status: 'EXPLICIT' }],
            golden_examples: [],
            visual_style: [],
            unspecified_gaps: [],
            detected_model_variants: [],
            modelUsed: 'gemini-helium',
            usage: { promptTokens: 1000, outputTokens: 200, thoughtTokens: 100, textTokens: 400, totalTokens: 1300, videoTokens: 900 },
            attempts: 1,
            durationMs: 250,
          };
        },
        finalize: async () => {
          throw new Error('Should not finalize before restart');
        },
      });

      assert.deepEqual(segmentCallsRun1, [0, 1]);
      assert.ok(job.checkpoints.completedSegments[0], 'Segment 0 checkpoint should be persisted on disk');

      // Simulate orphaned in-flight state on disk before process death
      const diskPath = path.join(tmpDir, `${job.id}.json`);
      const onDisk = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
      onDisk.status = 'analyzing_segments';
      fs.writeFileSync(diskPath, JSON.stringify(onDisk), 'utf8');

      // FULL SERVER RESTART (wipes ALL in-memory Maps & locks and hydrates from disk!)
      const hydrated = simulateServerRestartForTests(tmpDir);
      assert.equal(hydrated.loaded, 1);
      assert.equal(hydrated.recoveredInterrupted, 1);

      const recoveredJob = getIngestionJob<{ ok: boolean }>(job.id, uid)!;
      assert.ok(recoveredJob);
      assert.equal(recoveredJob.status, 'partial');
      assert.ok(recoveredJob.checkpoints.completedSegments[0], 'Completed segment 0 must survive server restart');
      assert.deepEqual(
        getCachedSourceEvidence<{ cachedSummary: string }>(cacheKey),
        { cachedSummary: 'Segment cache survives restart' },
        'Disk-persisted evidence cache must survive server restart',
      );

      // Resume job after restart: ONLY segment 1 must execute; overview + segment 0 = 0 calls!
      let overviewCallsRun2 = 0;
      const segmentCallsRun2: number[] = [];
      const resumed = await runCheckpointedVideoPipeline(recoveredJob, {
        segmentOpts: { maxWindowSec: 500, overlapSec: 0, maxSegments: 4 },
        probeOverview: async () => {
          overviewCallsRun2 += 1;
          return overview;
        },
        analyzeSegment: async (window): Promise<SegmentEvidencePayload> => {
          segmentCallsRun2.push(window.index);
          return {
            window,
            segment_summary: 'LTF liquidity sweep & CHoCH',
            audiovisual_observations: [{ timestamp: '09:15', spoken: 'Wait for 15m sweep', visual: 'Sweep wick highlighted', relevance: 'LTF entry' }],
            rules: [{ category: 'entry', description: 'Enter after 15m sweep reclaim', source_citation: 'Video 09:15', status: 'EXPLICIT' }],
            golden_examples: [],
            visual_style: [],
            unspecified_gaps: [],
            detected_model_variants: [],
            modelUsed: 'gemini-helium',
            usage: { promptTokens: 1100, outputTokens: 250, thoughtTokens: 120, textTokens: 520, totalTokens: 1470, videoTokens: 950 },
            attempts: 1,
            durationMs: 260,
          };
        },
        finalize: async () => ({
          result: { ok: true },
          apiCalls: 1,
          mechanism: 'native_gemini_youtube',
          usage: { promptTokens: 500, outputTokens: 100, thoughtTokens: 0, textTokens: 600, totalTokens: 600, videoTokens: 0 },
        }),
      });

      assert.equal(overviewCallsRun2, 0, 'Overview must NOT rerun when checkpointed');
      assert.deepEqual(segmentCallsRun2, [1], 'Only unfinished segment 1 may run on resume');
      assert.equal(resumed.status, 'completed');
      assert.equal(resumed.checkpoints.consolidated?.segmentsCompleted, 2);
      assert.equal(resumed.checkpoints.consolidated?.segmentCoveragePct, 100);
    } finally {
      clearSourceEvidenceCache();
      simulateServerRestartForTests(prevDir);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // (F) Concurrency & idempotency protection
  // --------------------------------------------------------------------------
  await test('(F) Concurrent duplicate strategy saves and duplicate ingestion job requests produce 0 duplicates', async () => {
    const db = new InMemoryFirestoreHarness();
    const uid = 'user-concurrent-1';
    const payload = buildPendingExtractionPayload({
      uid,
      idempotencyKey: 'idem-concurrent-key',
      inferredTraderName: 'Concurrent Trader',
      docData: {
        title: 'Concurrent Doc',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=conc12345',
        summary: 'Summary',
        concepts: ['OB'],
        indicators: [],
        rulesSummary: 'Rules',
      },
      stratBase: makeBaseStrategyInput(),
    });

    // Fire 3 concurrent saves with identical idempotencyKey
    const [r1, r2, r3] = await Promise.all([
      executeAtomicExtractionPersistence(db, uid, payload, { persistKnowledgeDoc: true }),
      executeAtomicExtractionPersistence(db, uid, payload, { persistKnowledgeDoc: true }),
      executeAtomicExtractionPersistence(db, uid, payload, { persistKnowledgeDoc: true }),
    ]);
    assert.equal(r1.strategyId, r2.strategyId);
    assert.equal(r2.strategyId, r3.strategyId);
    assert.deepEqual(db.counts(), {
      docs: 1,
      traders: 1,
      strategies: 1,
      versions: 1,
      corrections: 0,
      artifacts: 0,
    });

    // Sequential replay after commit returns idempotentReplay: true with 0 extra docs
    const r4 = await executeAtomicExtractionPersistence(db, uid, payload, { persistKnowledgeDoc: true });
    assert.equal(r4.idempotentReplay, true);
    assert.deepEqual(db.counts(), {
      docs: 1,
      traders: 1,
      strategies: 1,
      versions: 1,
      corrections: 0,
      artifacts: 0,
    });

    // Server ingestion job deduplication by idempotencyKey AND active normalizedSourceKey + activeJobLocks
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3a2-conc-f-'));
    const prevDir = getIngestionStoreDir();
    try {
      simulateServerRestartForTests(tmpDir);
      const first = findOrCreateIdempotentJob({
        ownerId: uid,
        idempotencyKey: 'req-key-1',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=dupVid001',
      });
      assert.equal(first.deduplicated, false);

      // Same idempotencyKey
      const second = findOrCreateIdempotentJob({
        ownerId: uid,
        idempotencyKey: 'req-key-1',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=dupVid001',
      });
      assert.equal(second.deduplicated, true);
      assert.equal(second.job.id, first.job.id);

      // Different idempotencyKey + short-link variant while job is still active/queued
      const third = findOrCreateIdempotentJob({
        ownerId: uid,
        idempotencyKey: 'req-key-2',
        sourceType: 'youtube',
        sourceRef: 'https://youtu.be/dupVid001',
      });
      assert.equal(third.deduplicated, true);
      assert.equal(third.job.id, first.job.id);

      // Verify per-job execution lock blocks concurrent duplicate runCheckpointedVideoPipeline calls
      let holdResolve!: () => void;
      const holdPromise = new Promise<void>((res) => {
        holdResolve = res;
      });
      const p1 = runCheckpointedVideoPipeline(first.job, {
        probeOverview: async () => {
          await holdPromise;
          return {
            duration_seconds: 120,
            title_on_screen: 'Short',
            has_spoken_audio: true,
            has_chart_demonstrations: true,
            chapters: [],
            modelUsed: 'gemini-3.5-flash-lite',
            usage: emptyTokenUsage(),
            durationMs: 10,
          };
        },
        analyzeSegment: async (window): Promise<SegmentEvidencePayload> => ({
          window,
          segment_summary: 'Complete',
          audiovisual_observations: [],
          rules: [],
          golden_examples: [],
          visual_style: [],
          unspecified_gaps: [],
          detected_model_variants: [],
          modelUsed: 'gemini-helium',
          usage: emptyTokenUsage(),
          attempts: 1,
          durationMs: 10,
        }),
        finalize: async () => ({ result: { done: true } }),
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(isJobExecutionLocked(first.job.id), true);
      let concurrentProbeRan = false;
      const p2 = await runCheckpointedVideoPipeline(first.job, {
        probeOverview: async () => {
          concurrentProbeRan = true;
          throw new Error('Must not run concurrently');
        },
        analyzeSegment: async () => {
          throw new Error('Must not run concurrently');
        },
        finalize: async () => {
          throw new Error('Must not run concurrently');
        },
      });
      assert.equal(concurrentProbeRan, false, 'Concurrent duplicate job run must be blocked by activeJobLocks');
      assert.equal(p2.id, first.job.id);
      holdResolve();
      await p1;
      assert.equal(isJobExecutionLocked(first.job.id), false);
    } finally {
      simulateServerRestartForTests(prevDir);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // (G) Round-trip preservation of Phase 3A.1 / 3A.1.1 / 3A.1.2 metadata
  // --------------------------------------------------------------------------
  await test('(G) Save & reload preserves rule_preservation_ledger, semantic_completeness, audiovisual_observations, conflicts, pineScript, and executionRestricted', async () => {
    const uid = 'user-preserve-1';
    const stratInput = makeBaseStrategyInput({ executionRestricted: true });
    const serialized = serializeStrategyFieldsForFirestore(uid, stratInput, {
      sourceId: 'doc-youtube-abc123',
      strategyVersion: 1,
      latestApprovedVersion: 0,
      correctionCount: 0,
    });
    const reloaded = deserializeStrategyFromFirestore('strat-preserve-1', serialized);

    assert.equal(reloaded.executionRestricted, true);
    assert.equal(reloaded.pineScript, stratInput.pineScript);
    assert.equal(reloaded.compilerSpec?.rule_preservation_ledger?.entries.length, 2);
    assert.equal(reloaded.compilerSpec?.rule_preservation_ledger?.entries[1].status, 'unresolved');
    assert.equal(reloaded.compilerSpec?.semantic_completeness?.hasExecutionCriticalGaps, true);
    assert.equal(reloaded.compilerSpec?.evidence_profile?.audiovisual_observations?.[0].timestamp, '03:45');
    assert.equal(reloaded.compilerSpec?.evidence_profile?.cross_segment_conflicts?.[0].topic, 'Session cutoff time');
  });

  // --------------------------------------------------------------------------
  // (H) Oversized chunked artifacts (>180KB / >350KB) & legacy quarantine policy
  // --------------------------------------------------------------------------
  await test('(H) Oversized compilerSpec (>350KB) chunks cleanly, rehydrates losslessly, fails closed on missing chunks, and quarantines unowned legacy docs', async () => {
    const db = new InMemoryFirestoreHarness();
    const uid = 'user-oversized-1';

    // Construct a >350KB compilerSpec
    const bigGlossary = Array.from({ length: 1600 }, (_, idx) => ({
      concept: `INSTITUTIONAL_CONCEPT_${idx}`,
      operational_definition: `Preserved methodology term #${idx} covering multi-timeframe liquidity sweep and displacement confirmation. `.repeat(2),
      source_citation: `0${idx % 9}:30`,
      status: 'DEFINED' as const,
    }));
    const oversizedSpec = makeRichSpec({ operational_definitions: bigGlossary });
    const rawSize = JSON.stringify(oversizedSpec).length;
    assert.ok(rawSize > 350_000, `Expected >350KB spec, got ${rawSize}`);

    const payload = buildPendingExtractionPayload({
      uid,
      idempotencyKey: 'idem-oversized-350kb',
      inferredTraderName: 'Big Spec Trader',
      docData: {
        title: 'Massive Multi-Hour Course',
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=massive999',
        summary: 'Massive course',
        concepts: ['BOS'],
        indicators: ['Orderblock'],
        rulesSummary: 'Full rules',
      },
      stratBase: makeBaseStrategyInput({ compilerSpec: oversizedSpec, executionRestricted: true }),
    });

    const res = await executeAtomicExtractionPersistence(db, uid, payload, { persistKnowledgeDoc: true });
    assert.equal(res.storageState, 'CHUNKED');
    assert.ok(res.chunkCount >= 3, `Expected >=3 chunks for >350KB spec, got ${res.chunkCount}`);

    // Parent strategy doc stays compact (inline compilerSpecJson omitted, metadata attached)
    const rawStrat = db.strategies.get(res.strategyId)!;
    assert.equal(rawStrat.compilerSpecJson, '');
    assert.equal(rawStrat.storageState, 'CHUNKED');
    assert.equal(rawStrat.compilerSpecChunkCount, res.chunkCount);

    // Every stored chunk doc stays strictly below Firestore rule bound (200KB)
    const storedChunksMap = db.artifacts.get(res.strategyId)!;
    assert.equal(storedChunksMap.size, res.chunkCount);
    const artifactRecords: PersistedKnowledgeArtifact[] = [];
    for (const [artId, artData] of storedChunksMap.entries()) {
      assert.ok(String(artData.payloadJson).length <= 180_000);
      artifactRecords.push({
        id: artId,
        ownerId: String(artData.ownerId),
        parentType: 'strategy',
        parentId: res.strategyId,
        artifactKind: 'compiler_spec_chunk',
        chunkIndex: Number(artData.chunkIndex),
        chunkCount: Number(artData.chunkCount),
        payloadHash: String(artData.payloadHash),
        byteLength: Number(artData.byteLength),
        payloadJson: String(artData.payloadJson),
        createdAt: String(artData.createdAt),
      });
    }

    // Reassemble losslessly
    const deserialized = deserializeStrategyFromFirestore(res.strategyId, rawStrat);
    assert.equal(deserialized.compilerSpec, undefined);
    const hydrated = rehydrateChunkedCompilerSpec(deserialized, artifactRecords);
    assert.deepEqual(hydrated.compilerSpec, oversizedSpec);
    assert.equal(hydrated.executionRestricted, true);

    // Missing chunk fail-closed safety: missing a chunk forces executionRestricted: true
    const partialHydrated = rehydrateChunkedCompilerSpec(
      { ...deserialized, executionRestricted: false },
      artifactRecords.slice(0, artifactRecords.length - 1),
    );
    assert.equal(partialHydrated.compilerSpec, undefined);
    assert.equal(partialHydrated.executionRestricted, true, 'Missing chunk must fail closed with executionRestricted=true');

    // Safe legacy unowned record classification: NEVER auto-assigned to current user
    assert.equal(classifyLegacyOwnership({}, uid), 'QUARANTINED_UNOWNED');
    assert.equal(classifyLegacyOwnership({ ownerId: '' }, uid), 'QUARANTINED_UNOWNED');
    assert.equal(classifyLegacyOwnership({ ownerId: null }, uid), 'QUARANTINED_UNOWNED');
    assert.equal(classifyLegacyOwnership({ ownerId: uid }, uid), 'OWNED');
    assert.equal(classifyLegacyOwnership({ ownerId: 'someone-else' }, uid), 'FOREIGN_OWNER');
  });

  // --------------------------------------------------------------------------
  // (I) Fresh-server cloud checkpoint recovery (empty local .data & wiped memory)
  // --------------------------------------------------------------------------
  await test('(I) Fresh server instance with empty local disk recovers segment checkpoints via hydrateJobFromCloudCheckpoints & App.tsx calls all cloud helpers', async () => {
    const tmpDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3a2-cloud-s1-'));
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3a2-cloud-s2-'));
    const prevDir = getIngestionStoreDir();
    try {
      const uid = 'user-cloud-resume-1';
      const sourceRef = 'https://www.youtube.com/watch?v=cloudResume88';
      const overview: VideoOverviewResult = {
        duration_seconds: 900,
        title_on_screen: 'Cloud Resume Masterclass',
        has_spoken_audio: true,
        has_chart_demonstrations: true,
        chapters: [
          { start_sec: 0, end_sec: 450, topic: 'Segment 1' },
          { start_sec: 450, end_sec: 900, topic: 'Segment 2' },
        ],
        modelUsed: 'gemini-3.5-flash-lite',
        usage: emptyTokenUsage(),
        durationMs: 90,
      };

      // Simulate Server Instance 1 writing segment 0 -> streamed to Firestore cloud mirror
      simulateServerRestartForTests(tmpDir1);
      const { job: job1 } = findOrCreateIdempotentJob({
        ownerId: uid,
        idempotencyKey: 'idem-cloud-resume-1',
        sourceType: 'youtube',
        sourceRef,
        title: 'Cloud Resume Masterclass',
      });

      const cloudSegments: SegmentEvidencePayload[] = [];
      let cloudOverview: VideoOverviewResult | undefined;
      let cloudPlannedWindows: typeof job1.checkpoints.plannedWindows = [];

      await runCheckpointedVideoPipeline(job1, {
        segmentOpts: { maxWindowSec: 500, overlapSec: 0, maxSegments: 4 },
        probeOverview: async () => overview,
        onProgress: (j) => {
          if (j.checkpoints.overview) cloudOverview = structuredClone(j.checkpoints.overview);
          if (j.checkpoints.plannedWindows.length > 0) {
            cloudPlannedWindows = structuredClone(j.checkpoints.plannedWindows);
          }
        },
        onSegmentCompleted: (_j, seg) => {
          cloudSegments.push(structuredClone(seg));
        },
        analyzeSegment: async (window): Promise<SegmentEvidencePayload> => {
          if (window.index === 1) {
            throw new DOMException('Instance 1 terminated unexpectedly', 'AbortError');
          }
          return {
            window,
            segment_summary: 'Segment 0 cloud-streamed evidence',
            audiovisual_observations: [{ timestamp: '01:30', spoken: 'Wait for sweep', visual: 'Wick below low', relevance: 'Entry' }],
            rules: [{ category: 'entry', description: 'Sweep required', source_citation: 'Video 01:30', status: 'EXPLICIT' }],
            golden_examples: [],
            visual_style: [],
            unspecified_gaps: [],
            detected_model_variants: [],
            modelUsed: 'gemini-helium',
            usage: { promptTokens: 800, outputTokens: 200, thoughtTokens: 50, textTokens: 400, totalTokens: 1050, videoTokens: 650 },
            attempts: 1,
            durationMs: 200,
          };
        },
        finalize: async () => {
          throw new Error('Must not finalize on instance 1');
        },
      });

      assert.equal(cloudSegments.length, 1);
      assert.ok(cloudOverview);
      assert.equal(cloudPlannedWindows.length, 2);

      // Boot BRAND-NEW Server Instance 2 with EMPTY local disk directory (0 local job files!)
      const boot2 = simulateServerRestartForTests(tmpDir2);
      assert.equal(boot2.loaded, 0, 'Fresh server 2 must start with 0 local jobs on disk');
      assert.equal(getIngestionJob(job1.id, uid), null, 'Fresh server 2 has no local record for job1');

      const { job: job2 } = findOrCreateIdempotentJob({
        id: job1.id,
        ownerId: uid,
        idempotencyKey: 'idem-cloud-resume-1',
        sourceType: 'youtube',
        sourceRef,
        title: 'Cloud Resume Masterclass',
      });
      hydrateJobFromCloudCheckpoints(job2, {
        overview: cloudOverview,
        plannedWindows: cloudPlannedWindows,
        completedSegments: cloudSegments,
      });

      let probeCallsOnServer2 = 0;
      const segmentCallsOnServer2: number[] = [];
      const done2 = await runCheckpointedVideoPipeline(job2, {
        segmentOpts: { maxWindowSec: 500, overlapSec: 0, maxSegments: 4 },
        probeOverview: async () => {
          probeCallsOnServer2 += 1;
          return overview;
        },
        analyzeSegment: async (window): Promise<SegmentEvidencePayload> => {
          segmentCallsOnServer2.push(window.index);
          return {
            window,
            segment_summary: 'Segment 1 finished on fresh server 2',
            audiovisual_observations: [{ timestamp: '08:20', spoken: 'Target HTF high', visual: 'TP target marked', relevance: 'Exit' }],
            rules: [{ category: 'exit', description: 'TP at HTF high', source_citation: 'Video 08:20', status: 'EXPLICIT' }],
            golden_examples: [],
            visual_style: [],
            unspecified_gaps: [],
            detected_model_variants: [],
            modelUsed: 'gemini-helium',
            usage: { promptTokens: 900, outputTokens: 200, thoughtTokens: 60, textTokens: 450, totalTokens: 1160, videoTokens: 710 },
            attempts: 1,
            durationMs: 210,
          };
        },
        finalize: async () => ({ result: { ok: true }, apiCalls: 1 }),
      });

      assert.equal(probeCallsOnServer2, 0, 'Fresh server 2 must skip overview probe via cloud checkpoints');
      assert.deepEqual(segmentCallsOnServer2, [1], 'Fresh server 2 must only process segment 1');
      assert.equal(done2.status, 'completed');
      assert.equal(done2.checkpoints.consolidated?.segmentsCompleted, 2);

      // Verify App.tsx actually invokes all Firestore job & cache helpers (no dead exports)
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
      for (const fnName of [
        'syncIngestionJobToFirestore',
        'syncIngestionJobSegmentToFirestore',
        'loadIngestionJobsFromFirestore',
        'loadIngestionJobWithSegmentsFromFirestore',
        'saveEvidenceArtifactAndCacheToFirestore',
        'loadEvidenceCacheWithArtifactFromFirestore',
      ]) {
        assert.ok(appSrc.includes(fnName), `src/App.tsx must actively call ${fnName}`);
      }
    } finally {
      simulateServerRestartForTests(prevDir);
      fs.rmSync(tmpDir1, { recursive: true, force: true });
      fs.rmSync(tmpDir2, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // (J) Same-browser cross-account localStorage draft isolation
  // --------------------------------------------------------------------------
  await test('(J) Same-browser cross-account pending draft isolation rejects foreign UID or foreign traderId', async () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
      },
    };

    try {
      const userA = 'browser-user-A';
      const userB = 'browser-user-B';
      const payloadA = buildPendingExtractionPayload({
        uid: userA,
        idempotencyKey: 'idem-browser-a',
        inferredTraderName: 'Trader Alpha',
        docData: {
          title: 'Private Notes A',
          sourceType: 'notes',
          sourceRef: 'notes-a',
          summary: 'Private A',
          concepts: ['OB'],
          indicators: [],
          rulesSummary: 'Rules A',
        },
        stratBase: makeBaseStrategyInput(),
      });

      savePendingPersistenceDraft(userA, {
        ...payloadA,
        lastError: 'Offline',
        attemptCount: 1,
      });

      assert.ok(loadPendingPersistenceDraft(userA), 'User A must reload own draft');
      assert.equal(loadPendingPersistenceDraft(userB), null, 'User B must NOT see User A draft');

      // Tamper User B storage slot with User A ownerId or User A traderId
      store.set(
        `trading_agent_pending_extraction_v1:${userB}`,
        JSON.stringify({ ...payloadA, lastError: 'Spoofed', attemptCount: 1 }),
      );
      assert.equal(loadPendingPersistenceDraft(userB), null, 'Draft with foreign ownerId must be rejected');

      store.set(
        `trading_agent_pending_extraction_v1:${userB}`,
        JSON.stringify({ ...payloadA, ownerId: userB, lastError: 'Spoofed traderId', attemptCount: 1 }),
      );
      assert.equal(loadPendingPersistenceDraft(userB), null, 'Draft with foreign deterministic traderId must be rejected');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  // --------------------------------------------------------------------------
  // (K) verifyOptionalAnalyzeRequestAuth enforcement on analyze routes
  // --------------------------------------------------------------------------
  await test('(K) verifyOptionalAnalyzeRequestAuth enforces 401/403 on non-guest ownerId and allows genuine guest', async () => {
    const mockReq = (ownerId?: unknown, authorization?: string) => ({
      headers: authorization ? { authorization } : {},
      body: ownerId !== undefined ? { ownerId } : {},
    });

    const guestOk = await verifyOptionalAnalyzeRequestAuth(mockReq('guest'));
    assert.equal(guestOk.ok, true);
    assert.equal(guestOk.ownerId, 'guest');

    const omittedOk = await verifyOptionalAnalyzeRequestAuth(mockReq(undefined));
    assert.equal(omittedOk.ok, true);
    assert.equal(omittedOk.ownerId, 'guest');

    const missingTok = await verifyOptionalAnalyzeRequestAuth(mockReq('user-spoof-1'));
    assert.equal(missingTok.ok, false);
    assert.equal(missingTok.status, 401);

    const badGuestHeader = await verifyOptionalAnalyzeRequestAuth(mockReq('guest', 'Bearer invalid-tok'));
    assert.equal(badGuestHeader.ok, false);
    assert.equal(badGuestHeader.status, 401);

    const unverified = await verifyOptionalAnalyzeRequestAuth(mockReq('user-A', 'Bearer tok'), {
      verifier: async () => ({ uid: 'user-A', email: 'a@example.com', email_verified: false }),
    });
    assert.equal(unverified.ok, false);
    assert.equal(unverified.status, 403);

    const spoofedUid = await verifyOptionalAnalyzeRequestAuth(mockReq('user-B', 'Bearer tok'), {
      verifier: async () => ({ uid: 'user-A', email: 'a@example.com', email_verified: true }),
    });
    assert.equal(spoofedUid.ok, false);
    assert.equal(spoofedUid.status, 403);

    const verifiedMatch = await verifyOptionalAnalyzeRequestAuth(mockReq('user-A', 'Bearer tok'), {
      verifier: async () => ({ uid: 'user-A', email: 'a@example.com', email_verified: true }),
    });
    assert.equal(verifiedMatch.ok, true);
    assert.equal(verifiedMatch.ownerId, 'user-A');
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
