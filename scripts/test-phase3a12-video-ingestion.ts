/**
 * Phase 3A.1.2 — Video Intelligence & Source Ingestion Reliability Acceptance Tests
 *
 * Covers:
 *  1. Gemini SDK capability reporting (v2.32.0, v1beta, background, cancel, segmentation, Files API)
 *  2. Long-form timeline segmentation (chapter-aware + 90m chapterless + overlap + 100% coverage)
 *  3. Cross-segment chronological consolidation, deduplication & contradiction detection
 *  4. Timeout recovery & checkpoint resumability (skips already-completed segments on resume)
 *  5. Mid-job cancellation with retained checkpoints
 *  6. Source evidence caching & owner-scoped job isolation
 *  7. Incomplete-source & thumbnail-only integrity gate (never marked complete / never executable)
 *  8. LIVE real YouTube end-to-end test (f5P3jnPzFZg) through native Gemini segmented video
 *     pipeline -> consolidation -> rule preservation ledger -> semantic completeness -> canonical IR
 *     -> Pine Script v6 generation & audit (skips gracefully only if GEMINI_API_KEY absent).
 */

import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  cancelIngestionJob,
  clearSourceEvidenceCache,
  computeSegmentCoveragePct,
  consolidateSegmentEvidence,
  createJobRecord,
  deleteJobRecord,
  emptyTokenUsage,
  getCachedSourceEvidence,
  getEvidenceCacheStats,
  getIngestionJob,
  normalizeSourceCacheKey,
  runCheckpointedVideoPipeline,
  segmentTimelineWindows,
  setCachedSourceEvidence,
  type SegmentEvidencePayload,
  type VideoOverviewResult,
} from '../server/videoIngestion';
import {
  analyzeKnowledgeSource,
  getGeminiVideoCapabilities,
  sanitizeExtractedOutput,
} from '../server/geminiService';
import { computeExecutionRestricted } from '../src/lib/strategyPersistence';
import { buildCanonicalStrategyIR } from '../src/lib/canonicalStrategyIR';
import { generateCanonicalPineV6 } from '../server/pineInterpreter';
import { auditPineScriptAgainstIR } from '../server/pineAuditor';
import type { TradingStrategy } from '../src/types/trading';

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
    console.error('        ', err instanceof Error ? err.message : err);
  }
}

function makeFakeSegment(
  window: ReturnType<typeof segmentTimelineWindows>[number],
  overrides: Partial<SegmentEvidencePayload> = {},
): SegmentEvidencePayload {
  return {
    window,
    segment_summary: `Summary for ${window.label}`,
    audiovisual_observations: [
      {
        timestamp: `${String(Math.floor(window.startSec / 60)).padStart(2, '0')}:10`,
        spoken: `Spoken explanation in segment ${window.index + 1}`,
        visual: `Chart showing candles in segment ${window.index + 1}`,
      },
    ],
    rules: [
      {
        category: 'entry',
        description: `Rule from segment ${window.index + 1}`,
        source_citation: `Video ${String(Math.floor(window.startSec / 60)).padStart(2, '0')}:15`,
        status: 'EXPLICIT',
      },
    ],
    golden_examples: [],
    visual_style: [],
    unspecified_gaps: [],
    detected_model_variants: [],
    durationMs: 2500,
    attempts: 1,
    modelUsed: 'gemini-helium',
    usage: {
      promptTokens: 5000,
      outputTokens: 300,
      thoughtTokens: 120,
      videoTokens: 4600,
      textTokens: 400,
      totalTokens: 5420,
    },
    ...overrides,
  };
}

async function main() {
  console.log('\n=== Phase 3A.1.2 Video Intelligence & Source Ingestion Tests ===\n');

  // 1. Capability probe
  await test('Capability report detects @google/genai surface accurately', () => {
    const caps = getGeminiVideoCapabilities();
    assert.equal(caps.sdkPackage, '@google/genai');
    assert.ok(caps.sdkVersion.startsWith('2.'), `Expected 2.x SDK, got ${caps.sdkVersion}`);
    assert.equal(caps.defaultApiVersion, 'v1beta');
    assert.equal(caps.interactionsCreateSupported, true);
    assert.equal(caps.interactionsGetSupported, true);
    assert.equal(caps.interactionsCancelSupported, true);
    assert.equal(caps.interactionsBackgroundSupported, true);
    assert.equal(caps.staticMediaOffsetSegmentationSupported, true);
    assert.equal(caps.filesApiSupported, true);
    console.log('         Capabilities:', JSON.stringify({
      sdk: `${caps.sdkPackage}@${caps.sdkVersion}`,
      api: caps.defaultApiVersion,
      primary: caps.primaryModel,
      overview: caps.overviewModel,
      background: caps.interactionsBackgroundSupported,
      cancel: caps.interactionsCancelSupported,
      filesApi: caps.filesApiSupported,
    }));
  });

  // 2. Timeline segmentation (chapter-aware 20m41s course)
  await test('Chapter-aware segmentation preserves chronology, overlap, and 100% coverage (1241s)', () => {
    const windows = segmentTimelineWindows(
      1241,
      [
        { start_sec: 0, end_sec: 58, topic: 'Introduction' },
        { start_sec: 58, end_sec: 490, topic: 'Identifying Market Direction' },
        { start_sec: 490, end_sec: 700, topic: 'Identify Supply & Demand' },
        { start_sec: 700, end_sec: 926, topic: 'Aggressive Trading Model' },
        { start_sec: 926, end_sec: 1241, topic: 'Conservative Trading Model' },
      ],
      { maxWindowSec: 360, overlapSec: 25 },
    );
    assert.ok(windows.length >= 4 && windows.length <= 6, `Unexpected segment count: ${windows.length}`);
    assert.equal(windows[0].startSec, 0);
    assert.equal(windows[windows.length - 1].endSec, 1241);
    for (let i = 1; i < windows.length; i++) {
      assert.ok(windows[i].startSec >= windows[i - 1].startSec, 'Segments must be chronologically ordered');
      assert.ok(windows[i].startSec < windows[i - 1].endSec, 'Adjacent segments must overlap for continuity');
    }
    assert.equal(computeSegmentCoveragePct(1241, windows), 100);
  });

  // 3. Long-form 90-minute chapterless course segmentation
  await test('Long-form 90-minute video splits cleanly with 100% coverage and bounded segment count', () => {
    const windows = segmentTimelineWindows(5400, [], { maxWindowSec: 360, overlapSec: 25, maxSegments: 24 });
    assert.ok(windows.length >= 15 && windows.length <= 24, `Unexpected 90m count: ${windows.length}`);
    assert.equal(windows[0].startSec, 0);
    assert.equal(windows[windows.length - 1].endSec, 5400);
    assert.equal(computeSegmentCoveragePct(5400, windows), 100);
  });

  // 4. Consolidation: deduplication, chronology & conflict detection
  await test('Consolidation deduplicates rules, sorts observations, and flags conflicts instead of overwriting', () => {
    const windows = segmentTimelineWindows(900, [], { maxWindowSec: 300, overlapSec: 20 });
    assert.ok(windows.length >= 3);
    const seg0 = makeFakeSegment(windows[0], {
      audiovisual_observations: [
        { timestamp: '03:45', spoken: 'Wait for demand zone', visual: 'Blue box' },
        { timestamp: '01:10', spoken: 'Start on 4H bias', visual: '4H chart' },
      ],
      rules: [
        { category: 'risk', description: 'Use fixed 1:2 risk reward target', source_citation: 'Video 02:10', status: 'EXPLICIT' },
        { category: 'risk', description: 'Place stop loss below the demand zone', source_citation: 'Video 02:25', status: 'EXPLICIT' },
        { category: 'definition', description: 'BOS means body close above high', source_citation: 'Video 01:40', status: 'UNSPECIFIED_EXPLICIT_RULE' },
      ],
      detected_model_variants: ['Aggressive Trading Model'],
    });
    const seg1 = makeFakeSegment(windows[1], {
      audiovisual_observations: [
        { timestamp: '05:20', spoken: 'Switch to 15m CHoCH', visual: '15m chart' },
      ],
      rules: [
        { category: 'definition', description: 'BOS means body close above high', source_citation: 'Video 05:00', status: 'EXPLICIT' },
        { category: 'risk', description: 'Target 1:3 risk reward on swing setups', source_citation: 'Video 06:12', status: 'EXPLICIT' },
        { category: 'risk', description: 'Place stop loss below the swing low', source_citation: 'Video 06:30', status: 'EXPLICIT' },
      ],
      detected_model_variants: ['Conservative Trading Model'],
    });
    const seg2 = makeFakeSegment(windows[2]);
    const extraSegs = windows.slice(3).map((w) => makeFakeSegment(w));

    const cons = consolidateSegmentEvidence([seg2, seg0, seg1, ...extraSegs], windows, 900);
    assert.equal(cons.completeCoverage, true);
    assert.equal(cons.segmentCoveragePct, 100);
    assert.equal(cons.audiovisual_observations[0].timestamp, '01:10', 'Observations must be sorted chronologically');
    assert.ok(
      cons.audiovisual_observations.every((obs, i, arr) => {
        if (i === 0) return true;
        const toSec = (t: string) => {
          const m = t.match(/(\d+):(\d+)/);
          return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
        };
        return toSec(obs.timestamp) >= toSec(arr[i - 1].timestamp);
      }),
      'All observations must be in non-decreasing chronological order',
    );
    const bosRules = cons.rules.filter((r) => r.description.includes('BOS means body close'));
    assert.equal(bosRules.length, 1, 'Duplicate definition must be deduplicated');
    assert.equal(bosRules[0].status, 'EXPLICIT', 'EXPLICIT definition must win over UNSPECIFIED');
    const topics = new Set(cons.conflicts.map((c) => c.topic));
    assert.ok(topics.has('risk_reward_ratio'), 'Must detect 1:2 vs 1:3 R:R conflict');
    assert.ok(topics.has('stop_loss_rule'), 'Must detect zone_edge vs swing SL conflict');
    assert.ok(topics.has('multiple_strategy_models'), 'Must detect Aggressive vs Conservative model variants');
  });

  // 5. Timeout recovery & checkpoint resumability
  await test('Transient timeout checkpoints completed segments and resumes without re-running them', async () => {
    const job = createJobRecord<{ ok: boolean; segs: number }>({
      ownerId: 'owner-recovery-test',
      sourceType: 'youtube',
      sourceRef: 'https://www.youtube.com/watch?v=TEST_RECOVER_1',
    });
    const callCounts: Record<number, number> = {};
    let failSeg1Once = true;

    const overview: VideoOverviewResult = {
      duration_seconds: 900,
      has_spoken_audio: true,
      has_chart_demonstrations: true,
      chapters: [],
      durationMs: 1200,
      modelUsed: 'gemini-3.5-flash-lite',
      usage: emptyTokenUsage(),
    };

    const runOnce = () =>
      runCheckpointedVideoPipeline(job, {
        segmentOpts: { maxWindowSec: 320, overlapSec: 20 },
        probeOverview: async () => overview,
        analyzeSegment: async (window) => {
          callCounts[window.index] = (callCounts[window.index] ?? 0) + 1;
          if (window.index === 1 && failSeg1Once) {
            failSeg1Once = false;
            throw new Error('INTERACTION_POLL_TIMEOUT_150000ms');
          }
          return makeFakeSegment(window);
        },
        finalize: async (consolidated) => ({
          result: { ok: true, segs: consolidated.segmentsCompleted },
          apiCalls: 1,
          mechanism: 'native_gemini_youtube',
        }),
      });

    const first = await runOnce();
    assert.equal(first.status, 'partial', 'Job must be marked partial when 1 segment fails');
    assert.deepEqual(Object.keys(first.checkpoints.completedSegments).map(Number).sort(), [0, 2]);
    assert.ok(first.checkpoints.failedSegments[1]?.includes('TIMEOUT'));
    assert.ok((first.checkpoints.consolidated?.segmentCoveragePct ?? 0) < 80);

    // Resume — MUST NOT re-run segments 0 or 2!
    const resumed = await runOnce();
    assert.equal(resumed.status, 'completed', 'Resumed job must reach completed');
    assert.equal(resumed.checkpoints.consolidated?.segmentCoveragePct, 100);
    assert.equal(callCounts[0], 1, 'Segment 0 must NOT be re-analyzed on resume');
    assert.equal(callCounts[2], 1, 'Segment 2 must NOT be re-analyzed on resume');
    assert.equal(callCounts[1], 2, 'Only failed segment 1 should be retried on resume');
    deleteJobRecord(job.id, 'owner-recovery-test');
  });

  // 6. Mid-job cancellation with retained checkpoints
  await test('Mid-job cancellation halts cleanly and retains completed checkpoints', async () => {
    const job = createJobRecord<{ ok: boolean }>({
      ownerId: 'owner-cancel-test',
      sourceType: 'youtube',
      sourceRef: 'https://www.youtube.com/watch?v=TEST_CANCEL_1',
    });

    const overview: VideoOverviewResult = {
      duration_seconds: 900,
      has_spoken_audio: true,
      has_chart_demonstrations: true,
      chapters: [],
      durationMs: 500,
      modelUsed: 'gemini-3.5-flash-lite',
      usage: emptyTokenUsage(),
    };

    const result = await runCheckpointedVideoPipeline(job, {
      segmentOpts: { maxWindowSec: 320, overlapSec: 20 },
      probeOverview: async () => overview,
      analyzeSegment: async (window, signal) => {
        if (window.index === 1) {
          // Trigger cancellation mid-segment
          cancelIngestionJob(job.id, 'owner-cancel-test');
          await new Promise<void>((_, reject) => {
            if (signal.aborted) {
              const e = new Error('INGESTION_CANCELLED');
              e.name = 'AbortError';
              reject(e);
            }
          });
        }
        return makeFakeSegment(window);
      },
      finalize: async () => ({ result: { ok: true }, apiCalls: 1 }),
    });

    assert.equal(result.status, 'cancelled');
    assert.ok(result.checkpoints.completedSegments[0], 'Segment 0 checkpoint must be retained');
    assert.equal(result.checkpoints.completedSegments[1], undefined);
    deleteJobRecord(job.id, 'owner-cancel-test');
  });

  // 7. Evidence cache & owner-scoped job isolation
  await test('Source evidence cache normalizes YouTube URLs and enforces owner-scoped job lookup', () => {
    clearSourceEvidenceCache();
    const k1 = normalizeSourceCacheKey('youtube', 'https://www.youtube.com/watch?v=f5P3jnPzFZg&t=12s');
    const k2 = normalizeSourceCacheKey('youtube', 'https://youtu.be/f5P3jnPzFZg');
    assert.equal(k1, k2, 'Different YouTube URL formats must map to the same cache key');
    setCachedSourceEvidence(k1, { cached: true }, 'youtube');
    assert.deepEqual(getCachedSourceEvidence<{ cached: boolean }>(k2), { cached: true });
    assert.equal(getEvidenceCacheStats().totalHits, 1);
    clearSourceEvidenceCache();

    const j = createJobRecord({
      ownerId: 'alice',
      sourceType: 'youtube',
      sourceRef: 'https://www.youtube.com/watch?v=f5P3jnPzFZg',
    });
    assert.ok(getIngestionJob(j.id, 'alice'), 'Owner can read own job');
    assert.equal(getIngestionJob(j.id, 'bob'), null, 'Different owner MUST NOT read job');
    deleteJobRecord(j.id, 'alice');
  });

  // 8. Incomplete / thumbnail-only integrity gate
  await test('Thumbnail-only output stays strictly incomplete, executionRestricted, and IR-blocked', () => {
    const out = sanitizeExtractedOutput(
      {
        document: {
          title: 'Thumbnail Only Test',
          summary: 'Only thumbnail accessible',
          concepts: ['Supply and Demand'],
          indicators: [],
          rulesSummary: 'Insufficient evidence.',
        },
        strategy: {
          name: 'Thumbnail Only Strategy',
          methodology: 'price_action',
          timeframe: '15m',
          preferredSymbols: ['FX_IDC:EURUSD'],
          preferredSessions: ['london'],
          engineType: 'price_action',
          params: {
            fastPeriod: 9,
            slowPeriod: 21,
            rsiPeriod: 14,
            rsiOverbought: 70,
            rsiOversold: 30,
            stopLossAtrMult: 1.5,
            takeProfitRr: 2,
            riskPerTradePct: 1,
          },
          entryRules: ['Unverified rule from thumbnail'],
          exitRules: ['Unspecified'],
          description: 'Thumbnail only',
          compilerSpec: {
            explicit_entry_rules: [],
            explicit_exit_rules: [],
            risk_management_rules: [],
            avoid_conditions: [],
            pre_entry_checklist: [],
            risk_reward_ratio: 'UNSPECIFIED_EXPLICIT_RULE',
            unspecified_rules: ['Spoken rules unavailable'],
            golden_examples: [],
            visual_style: [],
            executable_logic: {
              direction: 'both',
              htf_timeframe: undefined,
              session_filter: [],
              indicators: [],
              execution_mode: 'all_conditions',
              long_conditions: [],
              short_conditions: [],
              stop_loss_rule: { mode: 'swing_low_high', value: 0, description: 'Unspecified', source_citation: 'UNSPECIFIED_EXPLICIT_RULE' },
              take_profit_rule: { mode: 'fixed_rr', value: 2, description: 'Unspecified', source_citation: 'UNSPECIFIED_EXPLICIT_RULE' },
              fidelity_status: 'PARTIAL_RULES_NEED_CLARIFICATION',
              missing_details: ['No video frames or transcript'],
            },
          },
        },
      },
      'Thumbnail Only Test',
      {
        access_level: 'thumbnail_only',
        is_complete: false,
        has_transcript: false,
        transcript_chars: 0,
        has_storyboard: false,
        frame_count: 1,
        keyframe_count: 0,
        has_chapters: false,
        has_user_notes: false,
        citation_coverage_pct: 0,
        timestamp_citations_found: 0,
        limitations: ['Thumbnail only'],
        verification_note: 'Thumbnail-only access.',
        ingestion_mechanism: 'thumbnail_only',
        frame_source_kind: 'thumbnail',
      },
    );

    const strat: TradingStrategy = {
      id: 'thumb-test',
      ownerId: 'test',
      docId: 'doc-1',
      sourceLabel: 'Thumbnail Only Test',
      isActive: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...out.strategy,
    };
    const restricted = computeExecutionRestricted(strat);
    assert.equal(restricted, true, 'Thumbnail-only strategy MUST be executionRestricted');
    const ir = buildCanonicalStrategyIR(strat);
    assert.equal(ir.blocked, true, 'Thumbnail-only canonical IR MUST be blocked');
    assert.equal(out.strategy.compilerSpec?.evidence_profile?.frame_source_kind, 'thumbnail');
    assert.equal(out.strategy.compilerSpec?.evidence_profile?.is_complete, false);
  });

  // 9. LIVE real YouTube end-to-end test (f5P3jnPzFZg)
  const hasKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  if (hasKey && process.env.SKIP_LIVE_YT !== '1') {
    await test('LIVE YouTube native video ingestion end-to-end (f5P3jnPzFZg)', async () => {
      const t0 = Date.now();
      const progressSteps: string[] = [];
      const extracted = await analyzeKnowledgeSource({
        sourceType: 'youtube',
        sourceRef: 'https://www.youtube.com/watch?v=f5P3jnPzFZg',
        ownerId: 'phase3a12-live-verify',
        bypassCache: true,
        maxSegmentSec: 420,
        overlapSec: 25,
        onProgress: (step) => {
          progressSteps.push(step);
          console.log(`         [progress +${Math.round((Date.now() - t0) / 1000)}s] ${step}`);
        },
      });
      const elapsedMs = Date.now() - t0;
      const spec = extracted.strategy.compilerSpec;
      const ep = spec?.evidence_profile;
      assert.ok(spec, 'compilerSpec must be populated');
      assert.ok(ep, 'evidence_profile must be populated');
      assert.equal(ep.ingestion_mechanism, 'native_gemini_youtube', 'Must use native Gemini YouTube video pipeline');
      assert.equal(ep.frame_source_kind, 'native_video_stream', 'Frames must come from native video stream, not thumbnails');
      assert.ok((ep.video_tokens_used ?? 0) > 0, 'Must consume real video modality tokens');
      assert.ok((ep.duration_seconds ?? 0) >= 700 && (ep.duration_seconds ?? 0) <= 900, `Expected ~761s (12:41) video, got ${ep.duration_seconds}s`);
      assert.ok((ep.segment_count ?? 0) >= 2, '12m41s video must be segmented');
      assert.equal(ep.segments_completed, ep.segment_count, 'All planned segments should complete cleanly');
      assert.equal(ep.segment_coverage_pct, 100, 'Expected 100% real timeline coverage');
      assert.ok((ep.audiovisual_observations?.length ?? 0) >= 3, 'Must capture timestamped audiovisual observations');
      assert.ok(ep.timestamp_citations_found >= 2, 'Must produce verifiable MM:SS timestamp citations');
      assert.ok(spec.rule_preservation_ledger && spec.rule_preservation_ledger.totalRules > 0, 'Rule preservation ledger must be populated');
      assert.ok(spec.semantic_completeness, 'semantic_completeness report must be populated');

      const strat: TradingStrategy = {
        id: 'live-yt-f5p3',
        ownerId: 'phase3a12-live-verify',
        docId: 'doc-yt-f5p3',
        sourceLabel: extracted.document.title,
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...extracted.strategy,
      };
      const pineRes = generateCanonicalPineV6(strat);
      const audit = auditPineScriptAgainstIR(pineRes.pineCode, pineRes.ir);
      const ir = pineRes.ir;
      const restricted = computeExecutionRestricted(strat);

      console.log('         === LIVE YOUTUBE EVIDENCE SUMMARY ===');
      console.log('         Title:', extracted.document.title);
      console.log('         Duration:', `${ep.duration_seconds}s`, '| Wall time:', `${Math.round(elapsedMs / 1000)}s`);
      console.log('         Mechanism:', ep.ingestion_mechanism, '| Access:', ep.access_level, '| Complete:', ep.is_complete);
      console.log('         Segments:', `${ep.segments_completed}/${ep.segment_count} (${ep.segment_coverage_pct}%)`);
      console.log('         API calls:', ep.api_calls, '| Video tokens:', ep.video_tokens_used, '| Total tokens:', ep.total_tokens);
      console.log('         Timestamp citations:', ep.timestamp_citations_found, '| Audiovisual obs:', ep.audiovisual_observations?.length);
      console.log('         Cross-segment conflicts:', ep.cross_segment_conflicts?.length ?? 0, ep.cross_segment_conflicts?.map((c) => c.topic));
      console.log('         Ledger:', `${spec.rule_preservation_ledger.totalRules} total (preserved=${spec.rule_preservation_ledger.preservedCount}, norm=${spec.rule_preservation_ledger.normalizedCount}, unresolved=${spec.rule_preservation_ledger.unresolvedCount}, unsupported=${spec.rule_preservation_ledger.unsupportedCount})`);
      console.log('         Semantic gaps:', spec.semantic_completeness?.executionCriticalCount, 'critical | executionRestricted:', restricted);
      console.log('         Canonical IR blocked:', ir.blocked, '| Pine Audit:', audit.status);
      console.log('         Sample audiovisual observations:');
      for (const obs of (ep.audiovisual_observations || []).slice(0, 4)) {
        console.log(`           - [${obs.timestamp}] SPOKEN: "${obs.spoken.slice(0, 90)}" | VISUAL: ${obs.visual.slice(0, 90)}`);
      }
      console.log('         Sample rules:');
      for (const r of (spec.explicit_entry_rules || []).slice(0, 4)) {
        console.log(`           - [${r.id} | ${r.status} | ${r.source_citation}] ${r.description.slice(0, 110)}`);
      }

      // Verify evidence cache reuse immediately after live run
      const cached = await analyzeKnowledgeSource({
        sourceType: 'youtube',
        sourceRef: 'https://youtu.be/f5P3jnPzFZg',
        ownerId: 'phase3a12-live-verify',
      });
      assert.equal(cached.strategy.compilerSpec?.evidence_profile?.from_cache, true, 'Second request must reuse cached evidence');
      assert.equal(cached.strategy.compilerSpec?.evidence_profile?.ingestion_mechanism, 'cache_hit');
    });
  } else {
    console.log(
      process.env.SKIP_LIVE_YT === '1'
        ? '  [SKIP] LIVE YouTube test skipped (SKIP_LIVE_YT=1)'
        : '  [SKIP] LIVE YouTube test skipped (GEMINI_API_KEY not configured)',
    );
  }

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
