import {
  FIELD_LIMITS,
  type CompiledStrategySpec,
  type LegacyOwnershipClassification,
  type PersistedKnowledgeArtifact,
  type SemanticCompletenessReport,
  type SemanticGapAssessment,
  type SemanticGapDomain,
  type StrategyApprovalState,
  type StrategyCorrectionCategory,
  type StrategyValidationReport,
  type StrategyVisualSpec,
  type TraderGlossaryTerm,
  type TraderMethodologyProfile,
  type TradingStrategy,
  type Timeframe,
} from '../types/trading';

export const STRATEGY_SCHEMA_VERSION = 2;
export const COMPILER_SPEC_JSON_MAX = 180_000;
export const VISUAL_SPEC_JSON_MAX = 32_000;
export const PINE_SCRIPT_MAX = 120_000;
export const VALIDATION_REPORT_JSON_MAX = 40_000;
export const GLOSSARY_JSON_MAX = 24_000;

export interface StrategyLocalCacheFallback {
  pineScript?: string;
  visualSpec?: StrategyVisualSpec;
  engineType?: TradingStrategy['engineType'];
  compilerSpec?: CompiledStrategySpec;
}

export function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val : val == null ? fallback : String(val);
  return s.slice(0, maxLen);
}

export function sanitizeFirestoreId(raw: string, fallback = 'item'): string {
  const clean = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  return clean || fallback;
}

export function normalizeTraderSlug(name: string): string {
  return (
    String(name || 'unassigned-trader')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'unassigned-trader'
  );
}

function hashShort(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Deterministic, owner-scoped trader methodology ID.
 * Guarantees Trader A belonging to User 1 is isolated from Trader B AND from User 2.
 */
export function makeDeterministicTraderId(ownerId: string, traderName: string): string {
  const slug = normalizeTraderSlug(traderName);
  const scopeHash = hashShort(`${ownerId}:${slug}`);
  return sanitizeFirestoreId(`trd-${slug.slice(0, 42)}-${scopeHash}`, 'trd-default');
}

/**
 * Pure cross-runtime 32-hex-char deterministic fingerprint (matches Firestore `^[a-f0-9]{16,128}$`).
 */
export function computeHexFingerprint(input: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35];
  const parts = seeds.map((seed, idx) => {
    let h = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i) + idx * 31;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= input.length >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  });
  return parts.map((p) => p.toString(16).padStart(8, '0')).join('');
}

export function normalizeSourceKey(
  sourceType: string,
  sourceRef: string,
): string {
  let normalizedRef = String(sourceRef || '').trim().toLowerCase();
  if (sourceType === 'youtube') {
    const match =
      sourceRef.match(/[?&]v=([A-Za-z0-9_-]{6,})/) ||
      sourceRef.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/) ||
      sourceRef.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,})/);
    if (match?.[1]) {
      normalizedRef = `yt:${match[1]}`;
    }
  }
  return `${String(sourceType || 'notes').toLowerCase()}:${normalizedRef}`;
}

export function makeDeterministicDocId(
  ownerId: string,
  sourceType: string,
  sourceRef: string,
  idempotencyKey?: string,
): string {
  const norm = normalizeSourceKey(sourceType, sourceRef);
  const key = idempotencyKey ? `${ownerId}:${norm}:${idempotencyKey}` : `${ownerId}:${norm}`;
  const fp = computeHexFingerprint(key).slice(0, 16);
  const typePrefix = sanitizeFirestoreId(sourceType || 'src', 'src').slice(0, 8);
  return sanitizeFirestoreId(`doc-${typePrefix}-${fp}`, `doc-${fp}`);
}

export function makeDeterministicStrategyId(
  ownerId: string,
  docId: string,
  modelVariantSlug: string,
  idempotencyKey: string,
): string {
  const variant = normalizeTraderSlug(modelVariantSlug || 'primary').slice(0, 20);
  const fp = computeHexFingerprint(`${ownerId}:${docId || 'nodoc'}:${variant}:${idempotencyKey}`).slice(0, 16);
  return sanitizeFirestoreId(`strat-${variant}-${fp}`, `strat-${fp}`);
}

export function makeDeterministicVersionId(
  strategyId: string,
  version: number,
  tag = 'initial',
): string {
  const cleanTag = normalizeTraderSlug(tag).slice(0, 16);
  const fp = computeHexFingerprint(`${strategyId}:v${version}:${cleanTag}`).slice(0, 10);
  return sanitizeFirestoreId(`v${Math.max(1, Math.round(version))}-${cleanTag}-${fp}`);
}

export function makeDeterministicArtifactId(
  parentId: string,
  artifactKind: string,
  chunkIndex: number,
): string {
  const cleanKind = normalizeTraderSlug(artifactKind).slice(0, 18);
  const fp = computeHexFingerprint(`${parentId}:${cleanKind}:${chunkIndex}`).slice(0, 12);
  return sanitizeFirestoreId(`art-${cleanKind}-${chunkIndex}-${fp}`);
}

export const ARTIFACT_CHUNK_MAX_CHARS = 150_000;

export interface ArtifactChunkSlice {
  chunkIndex: number;
  chunkCount: number;
  payloadHash: string;
  byteLength: number;
  payloadJson: string;
}

/**
 * Splits oversized JSON strings into bounded Firestore-safe chunks (<180KB/200KB per document)
 * while attaching the SHA/FNV-family payload fingerprint of the FULL original payload.
 */
export function splitOversizedJsonChunks(
  jsonStr: string,
  maxChunkChars = ARTIFACT_CHUNK_MAX_CHARS,
): { payloadHash: string; totalBytes: number; chunks: ArtifactChunkSlice[] } {
  const safeMax = Math.max(1024, Math.min(180_000, Math.floor(maxChunkChars)));
  const raw = String(jsonStr || '');
  const payloadHash = computeHexFingerprint(raw);
  const totalBytes = raw.length;
  if (raw.length === 0) {
    return { payloadHash, totalBytes: 0, chunks: [] };
  }
  const slices: string[] = [];
  for (let i = 0; i < raw.length; i += safeMax) {
    slices.push(raw.slice(i, i + safeMax));
  }
  const chunkCount = slices.length;
  const chunks: ArtifactChunkSlice[] = slices.map((payloadJson, chunkIndex) => ({
    chunkIndex,
    chunkCount,
    payloadHash,
    byteLength: payloadJson.length,
    payloadJson,
  }));
  return { payloadHash, totalBytes, chunks };
}

/**
 * Reassembles ordered artifact chunks and verifies integrity (no missing indices, hash match).
 */
export function reassembleJsonChunks(
  chunks: Array<Pick<PersistedKnowledgeArtifact, 'chunkIndex' | 'chunkCount' | 'payloadHash' | 'payloadJson'>>,
): { ok: boolean; json: string; error?: string } {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { ok: false, json: '', error: 'No artifact chunks provided.' };
  }
  const ordered = chunks.slice().sort((a, b) => a.chunkIndex - b.chunkIndex);
  const expectedCount = ordered[0].chunkCount;
  const expectedHash = ordered[0].payloadHash;
  if (ordered.length !== expectedCount) {
    return {
      ok: false,
      json: '',
      error: `Missing artifact chunks: expected ${expectedCount}, received ${ordered.length}.`,
    };
  }
  for (let i = 0; i < expectedCount; i++) {
    if (ordered[i].chunkIndex !== i) {
      return {
        ok: false,
        json: '',
        error: `Corrupt chunk sequence: expected index ${i}, found ${ordered[i].chunkIndex}.`,
      };
    }
    if (ordered[i].payloadHash !== expectedHash) {
      return {
        ok: false,
        json: '',
        error: `Artifact hash mismatch at chunk ${i}.`,
      };
    }
  }
  const json = ordered.map((c) => c.payloadJson).join('');
  const actualHash = computeHexFingerprint(json);
  if (actualHash !== expectedHash) {
    return {
      ok: false,
      json: '',
      error: `Reassembled payload hash mismatch (expected ${expectedHash}, got ${actualHash}).`,
    };
  }
  return { ok: true, json };
}

/**
 * Safe legacy ownership policy: NEVER auto-assign unowned legacy documents to an arbitrary user.
 */
export function classifyLegacyOwnership(
  record: { ownerId?: unknown } | null | undefined,
  currentUid: string | null | undefined,
): LegacyOwnershipClassification {
  const ownerId = typeof record?.ownerId === 'string' ? record.ownerId.trim() : '';
  if (!ownerId) {
    return 'QUARANTINED_UNOWNED';
  }
  if (currentUid && ownerId === currentUid) {
    return 'OWNED';
  }
  return 'FOREIGN_OWNER';
}

export function inferTraderNameFromStrategy(
  strategy: Pick<Partial<TradingStrategy>, 'traderName' | 'sourceLabel' | 'name' | 'methodology'>,
): string {
  if (strategy.traderName && strategy.traderName.trim()) {
    return clampStr(strategy.traderName.trim(), 120);
  }
  const source = (strategy.sourceLabel || '').trim();
  if (source) {
    // Strip common prefixes like "YouTube:", "Doc:", "PDF:", "Notes:"
    const stripped = source
      .replace(/^(?:youtube|video|pdf|doc|document|book|notes|pine)\s*[:—-]\s*/i, '')
      .trim();
    const authorPart = stripped.split(/\s*[|—]\s*|\s+by\s+/i)[0]?.trim();
    if (authorPart && authorPart.length >= 2 && authorPart.length <= 80) {
      return clampStr(authorPart, 120);
    }
    return clampStr(source, 120);
  }
  return 'Unassigned Trader';
}

const EXEC_CRITICAL_PATTERNS: Array<{ domain: SemanticGapDomain; regex: RegExp; justification: string }> = [
  {
    domain: 'directional_bias_htf',
    regex: /\b(htf|higher[\s-]timeframe|multi[\s-]timeframe|mtf\s+(?:filter|bias|rule|alignment)|(?:\d+[mhdw])\s+(?:contextual\s+reference|directional|trend|bias)\s+(?:rule|filter)?|directional\s+(?:bias|filter|alignment)|bias\s+formula|filter\s+formula|external\s+structure\s+(?:filter|bias)|top[\s-]down\s+(?:bias|filter)|trend\s+filter)\b/i,
    justification: 'Missing directional bias or higher-timeframe filter rule can alter trade direction and entry eligibility.',
  },
  {
    domain: 'stop_loss_atr',
    regex: /\b(atr\s+(?:lookback|period|length|window|multiplier)|stop[\s-]?loss|sl\s+(?:placement|buffer|rule|mode|value|distance)|invalidation\s+buffer|zone\s+buffer|trailing\s+stop|break[\s-]?even|move\s+stop)\b/i,
    justification: 'Missing stop-loss or ATR lookback specification directly changes downside risk and exit placement.',
  },
  {
    domain: 'take_profit',
    regex: /\b(take[\s-]?profit|tp\s+(?:placement|rule|target|mode|value|floor)|risk[\s:]?to[\s:]?reward|risk[\s:]?reward|r:r|partial\s+profit|scale[\s-]?out|forced\s+exit|session[\s-]close\s+exit|time[\s-]stop|exit\s+(?:rule|criteria|condition|trigger))\b/i,
    justification: 'Missing take-profit or exit rule directly changes realized reward, exit timing, and strategy expectancy.',
  },
  {
    domain: 'liquidity_sweep',
    regex: /\b(sweep\s+(?:confirmation|granularity|criteria|definition|rule)|wick\s+breach|wick[\s-]only|close\s+back\s+inside|liquidity\s+sweep|stop[\s-]hunt|\bbsl\b|\bssl\b|displacement\s+(?:rule|threshold|definition)|mitigation\s+(?:rule|criteria)|consequent\s+encroachment|golden\s+pocket|fair\s+value\s+gap|\bfvg\b|order\s+block|\bbos\b|\bchoch\b|\bmss\b)\b/i,
    justification: 'Ambiguous structural or liquidity sweep confirmation criteria directly change which setups trigger entries.',
  },
  {
    domain: 'news_session_blackout',
    regex: /\b(news\s+blackout|blackout\s+(?:minute|window|period|duration)|central\s+bank\s+news|high[\s-]impact\s+news|\bcpi\b|\bnfp\b|\bfomc\b|kill[\s-]?zone|session\s+(?:window|filter|tz|timezone|restriction)|outside\s+the\s+(?:asian|london|new\s+york)\s+session|do\s+not\s+trade|avoid\s+entering|prohibited\s+entry)\b/i,
    justification: 'Unresolved news blackout or session restriction can permit entries during trader-prohibited market conditions.',
  },
  {
    domain: 'trade_invalidation',
    regex: /\b(trade\s+invalidation|setup\s+invalidation|zone\s+invalidation|invalidat(?:e|es|ed|ion)|cancels?\s+(?:the\s+)?setup|voids?\s+(?:the\s+)?setup|order\s+expir(?:y|ation)|setup\s+expir(?:y|ation))\b/i,
    justification: 'Missing invalidation rule can allow stale or invalidated setups to execute.',
  },
  {
    domain: 'position_sizing',
    regex: /\b(position\s+siz(?:e|ing)|risk\s+per\s+trade|lot\s+size|risk\s*%|percent\s+of\s+equity|max\s+daily\s+loss|drawdown\s+limit|sizing\s+formula)\b/i,
    justification: 'Missing position-sizing specification changes capital exposure and risk per trade.',
  },
  {
    domain: 'confirmation_sequence',
    regex: /\b(confirmation\s+(?:sequence|rule|criteria|candle|granularity)|chronological|multi[\s-]step|entry\s+trigger|entry\s+condition|entry\s+rule|trigger\s+candle|retest\s+(?:rule|criteria)|breakout\s+(?:rule|criteria)|pivot[\s_]?len|impulse[\s_]?atr[\s_]?mult|touch[\s_]?tolerance|swing\s+length|lookback\s+period)\b/i,
    justification: 'Unresolved confirmation sequence or entry trigger parameter directly changes trade entry eligibility.',
  },
  {
    domain: 'entry_eligibility',
    regex: /\b(missing\s+required|unsupported|invalid\s+(?:session_window|session_tz|zone_source|pivot_len|impulse_atr_mult|touch_tolerance_atr|zone_buffer_atr|stop_loss|take_profit|period|strategy\s+timeframe)|refusing\s+silent\s+substitution|contradict(?:ory|ing)|ambiguous\s+rule|conflicting\s+rule|cannot\s+be\s+(?:accessed|verified)|unable\s+to\s+(?:access|verify)|evidence\s+gate|thumbnail_only|metadata_only|no\s+(?:captions|transcript)\s+accessible)\b/i,
    justification: 'Unresolved structural, validation, or evidence gap prevents faithful verification of execution rules.',
  },
];

const OPTIONAL_VISUAL_RE =
  /\b(visual\s+(?:chart\s+)?(?:styl(?:e|ing)|preference|spec|appearance)|chart\s+(?:styl(?:e|ing)|appearance|color|colour)|colou?rs?|hex\s+codes?|line\s+styles?|dashed|dotted|solid\s+line|marker\s+shapes?|font\s+size|badge|tooltip|opacity|annotation\s+style|golden\s+(?:trade\s+)?examples?|screenshot\s+style|aesthetic|panel\s+layout)\b/i;

const USER_CONFIG_RE =
  /\b(commissions?|slippage|initial\s+capital|fictional\s+capital|account\s+balance|broker\s+spread|mintick|fees?|max(?:imum)?\s+trades\s+per\s+day|daily\s+trade\s+limit|pyramiding|margin\s+rate|swap\s+rate|leverage\s+cap|qty\s*step|min\s*qty)\b/i;

const CONTEXTUAL_OBS_RE =
  /\b(mentioned\s+in\s+(?:the\s+)?title|omitted\s+from\s+(?:the\s+)?document\s+body|title\s+(?:mentions?|is\s+omitted)|author\s+bio|disclaimer|not\s+financial\s+advice|educational\s+purposes?|background\s+(?:note|commentary)|anecdote|marketing|intro(?:duction)?\s+note|outro|subscribe|discord|telegram|sponsor|course\s+link|general\s+philosophy|psychology\s+tip|mindset\s+note|terminology\s+only|commentary\s+only)\b/i;

export function classifySemanticGap(
  rawText: string,
  sourceArray: SemanticGapAssessment['sourceArray'],
  index: number,
  evidenceRef?: string,
): SemanticGapAssessment {
  const text = String(rawText || '').trim().slice(0, 320);
  const id = `${sourceArray}[${index}]`;

  // 1. Check execution-critical rule domains FIRST so mixed sentences (e.g., "max trades per day or forced exit at session close")
  //    or contextual phrasing ("4h contextual reference rule has no explicit bullish/bearish filter formula") are never downgraded!
  for (const rule of EXEC_CRITICAL_PATTERNS) {
    if (rule.regex.test(text)) {
      return {
        id,
        sourceArray,
        text,
        category: 'execution_critical',
        blocksExecution: true,
        domain: rule.domain,
        justification: rule.justification,
        evidenceRef,
      };
    }
  }

  // 2. Pure optional visual / chart styling preferences (non-blocking)
  if (OPTIONAL_VISUAL_RE.test(text)) {
    return {
      id,
      sourceArray,
      text,
      category: 'optional_visual_preference',
      blocksExecution: false,
      domain: 'visual_style',
      justification: 'Optional chart styling or visual presentation preference does not affect trade signals, sizing, or exits.',
      evidenceRef,
    };
  }

  // 3. Workspace / broker user-configurable execution defaults (non-blocking when not tied to missing mandatory exit/risk rule)
  if (USER_CONFIG_RE.test(text)) {
    return {
      id,
      sourceArray,
      text,
      category: 'user_configurable_parameter',
      blocksExecution: false,
      domain: 'workspace_config',
      justification: 'User-configurable workspace or broker simulation setting; does not indicate an ambiguous trader entry/exit rule.',
      evidenceRef,
    };
  }

  // 4. Explicitly non-executable contextual observations (non-blocking)
  if (CONTEXTUAL_OBS_RE.test(text)) {
    return {
      id,
      sourceArray,
      text,
      category: 'contextual_observation',
      blocksExecution: false,
      domain: 'context_note',
      justification: 'Descriptive editorial or title-level context that does not alter execution conditions or risk parameters.',
      evidenceRef,
    };
  }

  // 5. Fail-safe: unrecognized unresolved requirements or GAP_UNSPECIFIED operational definitions block unrestricted execution
  return {
    id,
    sourceArray,
    text,
    category: 'execution_critical',
    blocksExecution: true,
    domain: 'entry_eligibility',
    justification: 'Unclassified unresolved requirement; conservatively treated as execution-critical until clarified or explicitly categorized.',
    evidenceRef,
  };
}

export function evaluateSemanticCompleteness(
  spec: CompiledStrategySpec | undefined,
): SemanticCompletenessReport {
  if (!spec) {
    return {
      version: '1.0',
      totalGaps: 0,
      executionCriticalCount: 0,
      contextualCount: 0,
      optionalVisualCount: 0,
      userConfigurableCount: 0,
      hasExecutionCriticalGaps: false,
      assessments: [],
    };
  }

  const assessments: SemanticGapAssessment[] = [];
  const seen = new Set<string>();
  const pushUnique = (
    raw: string,
    sourceArray: SemanticGapAssessment['sourceArray'],
    idx: number,
    evidenceRef?: string,
  ) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    assessments.push(classifySemanticGap(clean, sourceArray, idx, evidenceRef));
  };

  (spec.executable_logic?.missing_details ?? []).forEach((item, idx) =>
    pushUnique(item, 'missing_details', idx),
  );
  (spec.implementation_spec?.unresolved_gaps ?? []).forEach((item, idx) =>
    pushUnique(item, 'unresolved_gaps', idx),
  );
  (spec.unspecified_rules ?? []).forEach((item, idx) =>
    pushUnique(item, 'unspecified_rules', idx),
  );
  (spec.operational_definitions ?? []).forEach((def, idx) => {
    if (def?.status === 'GAP_UNSPECIFIED') {
      pushUnique(
        `${def.concept}: ${def.operational_definition}`,
        'operational_definitions',
        idx,
        def.source_citation,
      );
    }
  });

  const bounded = assessments.slice(0, 48);
  let executionCriticalCount = 0;
  let contextualCount = 0;
  let optionalVisualCount = 0;
  let userConfigurableCount = 0;

  for (const a of bounded) {
    if (a.category === 'execution_critical') executionCriticalCount++;
    else if (a.category === 'contextual_observation') contextualCount++;
    else if (a.category === 'optional_visual_preference') optionalVisualCount++;
    else if (a.category === 'user_configurable_parameter') userConfigurableCount++;
  }

  return {
    version: '1.0',
    totalGaps: bounded.length,
    executionCriticalCount,
    contextualCount,
    optionalVisualCount,
    userConfigurableCount,
    hasExecutionCriticalGaps: executionCriticalCount > 0,
    assessments: bounded,
  };
}

/**
 * Phase 1 + Phase 2A + Phase 3A.1.1 safeguard: computes whether a strategy MUST remain restricted
 * from unverified live execution across all devices and sessions.
 */
export function computeExecutionRestricted(
  strategy: Pick<Partial<TradingStrategy>, 'compilerSpec' | 'executionRestricted'>,
): boolean {
  const spec = strategy.compilerSpec;
  if (!spec) {
    return Boolean(strategy.executionRestricted);
  }
  const ep = spec.evidence_profile;
  if (ep && !ep.is_complete) return true;
  if (ep && (ep.access_level === 'thumbnail_only' || ep.access_level === 'metadata_only')) return true;

  const exec = spec.executable_logic;
  if (exec && exec.fidelity_status !== 'EXACT_COMPILED') return true;
  if (exec && exec.long_conditions.length === 0 && exec.short_conditions.length === 0) return true;

  if (spec.rule_preservation_ledger?.hasBlockingIssues) return true;

  const semanticReport = spec.semantic_completeness ?? evaluateSemanticCompleteness(spec);
  if (semanticReport.hasExecutionCriticalGaps) return true;

  const po = spec.parameter_origins;
  if (
    po &&
    (po.risk_reward_ratio === 'unresolved' ||
      po.stop_loss_rule === 'unresolved' ||
      po.take_profit_rule === 'unresolved')
  ) {
    return true;
  }

  const vr = spec.validation_report;
  if (vr && vr.overallStatus === 'BLOCKED') return true;

  return false;
}

export function extractGlossaryTermsFromStrategy(
  strategy: Pick<Partial<TradingStrategy>, 'compilerSpec' | 'sourceId' | 'docId'>,
): TraderGlossaryTerm[] {
  const defs = strategy.compilerSpec?.operational_definitions;
  if (!Array.isArray(defs) || defs.length === 0) return [];
  const sourceId = clampStr(strategy.sourceId || strategy.docId || 'unknown-source', 128);
  return defs
    .filter((d) => d && typeof d.concept === 'string' && d.concept.trim().length > 0)
    .slice(0, 40)
    .map((d) => ({
      term: clampStr(d.concept.trim(), 80),
      definition: clampStr(d.operational_definition || 'Not explicitly specified in source.', 420),
      sourceId,
      sourceCitation: clampStr(d.source_citation || 'UNSPECIFIED_EXPLICIT_RULE', 120),
      status: d.status === 'GAP_UNSPECIFIED' ? 'GAP_UNSPECIFIED' : 'DEFINED',
    }));
}

export function mergeTraderGlossary(
  existing: TraderGlossaryTerm[],
  incoming: TraderGlossaryTerm[],
): TraderGlossaryTerm[] {
  const byKey = new Map<string, TraderGlossaryTerm>();
  for (const item of existing) {
    const key = `${item.term.trim().toLowerCase()}::${item.sourceId}`;
    byKey.set(key, item);
  }
  for (const item of incoming) {
    const key = `${item.term.trim().toLowerCase()}::${item.sourceId}`;
    byKey.set(key, item);
  }
  return Array.from(byKey.values()).slice(0, 80);
}

/**
 * Strictly isolated terminology lookup: resolves a concept (e.g. "CE", "OB", "BOS")
 * ONLY within the requested traderId's own glossary/strategies.
 * Never borrows definitions from another trader even when terminology is identical.
 */
export function resolveTermDefinitionForTrader(
  traderId: string,
  traders: TraderMethodologyProfile[],
  strategies: TradingStrategy[],
  term: string,
): TraderGlossaryTerm | null {
  const normalizedTerm = term.trim().toLowerCase();
  if (!traderId || !normalizedTerm) return null;

  const trader = traders.find((t) => t.id === traderId);
  if (trader) {
    const found = trader.terminologyGlossary.find(
      (g) => g.term.trim().toLowerCase() === normalizedTerm,
    );
    if (found) return found;
  }

  for (const strat of strategies) {
    if (strat.traderId !== traderId) continue;
    const def = strat.compilerSpec?.operational_definitions?.find(
      (d) => d.concept.trim().toLowerCase() === normalizedTerm,
    );
    if (def) {
      return {
        term: def.concept,
        definition: def.operational_definition,
        sourceId: strat.sourceId || strat.docId || strat.id,
        sourceCitation: def.source_citation,
        status: def.status,
      };
    }
  }
  return null;
}

export function safeJsonStringify(value: unknown, maxBytes: number): string {
  if (value === undefined || value === null) return '';
  try {
    const raw = JSON.stringify(value);
    if (raw.length <= maxBytes) return raw;
    // Graceful truncation guard so a single oversized doc never crashes Firestore 1MB limit
    throw new Error(`Serialized payload exceeds safe limit (${raw.length} > ${maxBytes} chars).`);
  } catch (err) {
    if (err instanceof Error && err.message.includes('safe limit')) {
      throw err;
    }
    return '';
  }
}

export function safeJsonParse<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function normalizeStrategyParams(params: TradingStrategy['params']): TradingStrategy['params'] {
  const clampNum = (v: unknown, min: number, max: number, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
  };
  return {
    fastPeriod: Math.round(clampNum(params?.fastPeriod, 2, 200, 12)),
    slowPeriod: Math.round(clampNum(params?.slowPeriod, 3, 300, 26)),
    rsiPeriod: Math.round(clampNum(params?.rsiPeriod, 2, 100, 14)),
    rsiOverbought: clampNum(params?.rsiOverbought, 50, 95, 70),
    rsiOversold: clampNum(params?.rsiOversold, 5, 50, 30),
    stopLossAtrMult: clampNum(params?.stopLossAtrMult, 0.2, 10, 1.5),
    takeProfitRr: clampNum(params?.takeProfitRr, 0.5, 20, 2.0),
    riskPerTradePct: clampNum(params?.riskPerTradePct, 0.1, 10, 1.0),
  };
}

export function resolveApprovalStatus(
  strategy: Pick<Partial<TradingStrategy>, 'approvalStatus' | 'compilerSpec'>,
): StrategyApprovalState {
  const candidate =
    strategy.approvalStatus || strategy.compilerSpec?.implementation_spec?.approval_status;
  if (candidate === 'APPROVED' || candidate === 'REVISION_REQUESTED' || candidate === 'DRAFT_PENDING_APPROVAL') {
    return candidate;
  }
  return 'DRAFT_PENDING_APPROVAL';
}

const SUPPORTED_TIMEFRAMES_SET = new Set<Timeframe>([
  '1m', '2m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1d', '1w', '1M', '3M', '6M', '12M',
]);

export function isSupportedTimeframe(tf: unknown): tf is Timeframe {
  return typeof tf === 'string' && SUPPORTED_TIMEFRAMES_SET.has(tf as Timeframe);
}

/**
 * Case-sensitive-first timeframe normalization.
 * Resolves exact monthly/quarterly/yearly codes ('1M', '3M', '6M', '12M', 'M', '1Y')
 * BEFORE lowercased minute checks so '1M' never collapses to '1m' and '3M' never collapses to '3m'.
 * Never silently substitutes an unsupported timeframe string.
 */
export function normalizeTimeframeStrict(tf: unknown): {
  timeframe: Timeframe | null;
  status: 'preserved' | 'equivalently_normalized' | 'unsupported';
  raw: unknown;
} {
  if (typeof tf !== 'string') {
    return { timeframe: null, status: 'unsupported', raw: tf };
  }
  const raw = tf.trim();
  if (!raw) {
    return { timeframe: null, status: 'unsupported', raw: tf };
  }

  // Exact canonical match first (preserves '1m' vs '1M', '3m' vs '3M', '1w', etc.)
  if (SUPPORTED_TIMEFRAMES_SET.has(raw as Timeframe)) {
    return {
      timeframe: raw as Timeframe,
      status: raw === tf ? 'preserved' : 'equivalently_normalized',
      raw: tf,
    };
  }

  // Exact uppercase month/quarter/year codes BEFORE any case-folding
  if (raw === 'M') return { timeframe: '1M', status: 'equivalently_normalized', raw: tf };
  if (raw === '1Y' || raw === 'Y') return { timeframe: '12M', status: 'equivalently_normalized', raw: tf };

  const lower = raw.toLowerCase();
  // Unambiguous month/quarter/year aliases
  if (lower === '1mo' || lower === 'monthly' || lower === 'month') {
    return { timeframe: '1M', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '3mo' || lower === 'quarterly') {
    return { timeframe: '3M', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '6mo') {
    return { timeframe: '6M', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '12mo' || lower === '1y' || lower === 'yearly' || lower === 'annual') {
    return { timeframe: '12M', status: 'equivalently_normalized', raw: tf };
  }

  // Minute aliases (safe now that uppercase '1M', '3M', '6M', '12M', 'M' have already matched)
  if (lower === '1min') return { timeframe: '1m', status: 'equivalently_normalized', raw: tf };
  if (lower === '2min') return { timeframe: '2m', status: 'equivalently_normalized', raw: tf };
  if (lower === '3min') return { timeframe: '3m', status: 'equivalently_normalized', raw: tf };
  if (lower === '5min' || lower === '5') return { timeframe: '5m', status: 'equivalently_normalized', raw: tf };
  if (lower === '15min' || lower === '15') return { timeframe: '15m', status: 'equivalently_normalized', raw: tf };
  if (lower === '30min' || lower === '30') return { timeframe: '30m', status: 'equivalently_normalized', raw: tf };
  if (lower === '45min' || lower === '45') return { timeframe: '45m', status: 'equivalently_normalized', raw: tf };

  // Hour / Day / Week aliases
  if (lower === '1h' || lower === '60' || lower === '60m' || lower === 'h1') {
    return { timeframe: '1h', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '2h' || lower === '120' || lower === 'h2') {
    return { timeframe: '2h', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '3h' || lower === '180' || lower === 'h3') {
    return { timeframe: '3h', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === '4h' || lower === '240' || lower === 'h4') {
    return { timeframe: '4h', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === 'd' || lower === 'daily' || lower === '1d') {
    return { timeframe: '1d', status: 'equivalently_normalized', raw: tf };
  }
  if (lower === 'w' || lower === 'weekly' || lower === '1w') {
    return { timeframe: '1w', status: 'equivalently_normalized', raw: tf };
  }

  return { timeframe: null, status: 'unsupported', raw: tf };
}

export function normalizeTimeframe(tf: unknown): Timeframe {
  const result = normalizeTimeframeStrict(tf);
  if (result.timeframe !== null) return result.timeframe;
  return '1h';
}

export function normalizeEngineType(engine: unknown): TradingStrategy['engineType'] {
  const VALID_ENGINES = new Set<TradingStrategy['engineType']>([
    'price_action',
    'ema_crossover',
    'rsi_reversion',
    'macd_trend',
    'bollinger_breakout',
    'vwap_pullback',
    'session_breakout',
  ]);
  if (typeof engine === 'string' && VALID_ENGINES.has(engine as TradingStrategy['engineType'])) {
    return engine as TradingStrategy['engineType'];
  }
  return 'price_action';
}

export function serializeStrategyFieldsForFirestore(
  uid: string,
  strategy: Omit<TradingStrategy, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  options?: {
    traderId?: string;
    traderName?: string;
    sourceId?: string;
    strategyVersion?: number;
    latestApprovedVersion?: number;
    approvalStatus?: StrategyApprovalState;
    correctionCount?: number;
  },
): Record<string, unknown> {
  const rawTraderName = String(
    options?.traderName || strategy.traderName || inferTraderNameFromStrategy(strategy) || '',
  ).trim();
  const traderName = clampStr(rawTraderName || 'Unassigned Trader', 120);
  const traderId = sanitizeFirestoreId(
    options?.traderId || strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  // Never fabricate fake document references ('src-unknown' / 'src-<slug>').
  // Preserve genuine doc/source ID when present, or empty string '' for non-document strategies.
  const rawSourceId = String(options?.sourceId ?? strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';
  const approvalStatus = options?.approvalStatus ?? resolveApprovalStatus(strategy);
  const strategyVersion = Math.max(
    1,
    Math.min(10_000, Math.round(options?.strategyVersion ?? strategy.strategyVersion ?? 1)),
  );
  const latestApprovedVersion = Math.max(
    0,
    Math.min(strategyVersion, Math.round(options?.latestApprovedVersion ?? strategy.latestApprovedVersion ?? 0)),
  );
  const correctionCount = Math.max(
    0,
    Math.min(10_000, Math.round(options?.correctionCount ?? strategy.correctionCount ?? 0)),
  );
  const executionRestricted = computeExecutionRestricted(strategy);

  // If compilerSpec fits within inline Firestore bound (180KB), store inline.
  // If oversized, defer to chunked artifact storage rather than silently truncating or throwing!
  let compilerSpecJson = '';
  let needsSpecChunking = false;
  if (strategy.compilerSpec) {
    const rawSpecJson = JSON.stringify(strategy.compilerSpec);
    if (rawSpecJson.length <= COMPILER_SPEC_JSON_MAX) {
      compilerSpecJson = rawSpecJson;
    } else {
      needsSpecChunking = true;
    }
  }
  const visualSpecJson = strategy.visualSpec
    ? safeJsonStringify(strategy.visualSpec, VISUAL_SPEC_JSON_MAX)
    : '';
  const pineScript = clampStr(strategy.pineScript || '', PINE_SCRIPT_MAX);

  const cleanSymbols = (strategy.preferredSymbols || [])
    .map((s) => clampStr(s, 40).trim())
    .filter((s) => s.length > 0)
    .slice(0, 20);
  const preferredSymbols = cleanSymbols.length > 0 ? cleanSymbols : ['FX_IDC:EURUSD'];

  const cleanSessions = (strategy.preferredSessions || []).filter(
    (s) => s === 'asian' || s === 'london' || s === 'new_york',
  );
  const preferredSessions = (cleanSessions.length > 0 ? cleanSessions : ['london', 'new_york']).slice(0, 3);

  const cleanEntryRules = (strategy.entryRules || [])
    .map((r) => clampStr(r, 280).trim())
    .filter((r) => r.length > 0)
    .slice(0, 15);
  const entryRules = cleanEntryRules.length > 0 ? cleanEntryRules : ['Follow the defined entry criteria.'];

  const cleanExitRules = (strategy.exitRules || [])
    .map((r) => clampStr(r, 280).trim())
    .filter((r) => r.length > 0)
    .slice(0, 15);
  const exitRules = cleanExitRules.length > 0 ? cleanExitRules : ['Follow the defined exit criteria.'];

  const name = clampStr((strategy.name || '').trim() || 'Untitled Strategy', FIELD_LIMITS.nameMax);
  const sourceLabel = clampStr((strategy.sourceLabel || '').trim() || 'Strategy Source', FIELD_LIMITS.titleMax);
  const methodology = clampStr((strategy.methodology || '').trim() || 'Custom Methodology', FIELD_LIMITS.methodologyMax);
  const description = clampStr((strategy.description || strategy.name || '').trim() || 'Strategy specification', FIELD_LIMITS.descriptionMax);
  const timeframe = normalizeTimeframe(strategy.timeframe);
  const engineType = normalizeEngineType(strategy.engineType);

  return {
    ownerId: uid,
    docId: clampStr(strategy.docId || '', FIELD_LIMITS.idMax),
    traderId,
    traderName,
    sourceId,
    strategyVersion,
    latestApprovedVersion,
    approvalStatus,
    executionRestricted,
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    correctionCount,
    name,
    sourceLabel,
    methodology,
    timeframe,
    preferredSymbols,
    preferredSessions,
    engineType,
    params: normalizeStrategyParams(strategy.params),
    entryRules,
    exitRules,
    description,
    compilerSpecJson,
    visualSpecJson,
    pineScript,
    modelVariantId: strategy.modelVariantId ? sanitizeFirestoreId(strategy.modelVariantId, '') : '',
    modelVariantName: clampStr(strategy.modelVariantName || '', 160),
    idempotencyKey: clampStr(strategy.idempotencyKey || '', 160),
    compilerSpecArtifactId: strategy.compilerSpecArtifactId
      ? sanitizeFirestoreId(strategy.compilerSpecArtifactId, '')
      : '',
    compilerSpecChunkCount: Math.max(0, Math.min(50, Math.round(strategy.compilerSpecChunkCount || 0))),
    storageState: needsSpecChunking || strategy.storageState === 'CHUNKED' ? 'CHUNKED' : 'COMPLETE',
    isActive: Boolean(strategy.isActive),
  };
}

function toIsoFallback(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function deserializeStrategyFromFirestore(
  id: string,
  data: Record<string, unknown>,
): TradingStrategy {
  const compilerSpec =
    safeJsonParse<CompiledStrategySpec>(data.compilerSpecJson) ??
    (data.compilerSpec && typeof data.compilerSpec === 'object'
      ? (data.compilerSpec as CompiledStrategySpec)
      : undefined);
  const visualSpec =
    safeJsonParse<StrategyVisualSpec>(data.visualSpecJson) ??
    (data.visualSpec && typeof data.visualSpec === 'object'
      ? (data.visualSpec as StrategyVisualSpec)
      : undefined);
  const pineScript =
    typeof data.pineScript === 'string' && data.pineScript.length > 0
      ? data.pineScript
      : undefined;

  const base: TradingStrategy = {
    id,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : undefined,
    docId: typeof data.docId === 'string' ? data.docId : '',
    traderId: typeof data.traderId === 'string' && data.traderId ? data.traderId : undefined,
    traderName: typeof data.traderName === 'string' && data.traderName ? data.traderName : undefined,
    sourceId: typeof data.sourceId === 'string' && data.sourceId ? data.sourceId : undefined,
    strategyVersion: typeof data.strategyVersion === 'number' ? data.strategyVersion : 1,
    latestApprovedVersion: typeof data.latestApprovedVersion === 'number' ? data.latestApprovedVersion : 0,
    approvalStatus:
      data.approvalStatus === 'APPROVED' ||
      data.approvalStatus === 'REVISION_REQUESTED' ||
      data.approvalStatus === 'DRAFT_PENDING_APPROVAL'
        ? data.approvalStatus
        : compilerSpec?.implementation_spec?.approval_status ?? 'DRAFT_PENDING_APPROVAL',
    executionRestricted:
      typeof data.executionRestricted === 'boolean'
        ? data.executionRestricted
        : undefined,
    schemaVersion: typeof data.schemaVersion === 'number' ? data.schemaVersion : 1,
    correctionCount: typeof data.correctionCount === 'number' ? data.correctionCount : 0,
    name: String(data.name || 'Untitled Strategy'),
    sourceLabel: String(data.sourceLabel || 'Strategy Source'),
    methodology: String(data.methodology || 'Custom Methodology'),
    timeframe: (data.timeframe as TradingStrategy['timeframe']) || '1h',
    preferredSymbols: Array.isArray(data.preferredSymbols) ? (data.preferredSymbols as string[]) : [],
    preferredSessions: Array.isArray(data.preferredSessions)
      ? (data.preferredSessions as TradingStrategy['preferredSessions'])
      : ['london', 'new_york'],
    engineType: (data.engineType as TradingStrategy['engineType']) || 'price_action',
    params: normalizeStrategyParams(data.params as TradingStrategy['params']),
    entryRules: Array.isArray(data.entryRules) ? (data.entryRules as string[]) : [],
    exitRules: Array.isArray(data.exitRules) ? (data.exitRules as string[]) : [],
    description: String(data.description || ''),
    pineScript,
    visualSpec,
    compilerSpec,
    modelVariantId: typeof data.modelVariantId === 'string' && data.modelVariantId ? data.modelVariantId : undefined,
    modelVariantName: typeof data.modelVariantName === 'string' && data.modelVariantName ? data.modelVariantName : undefined,
    idempotencyKey: typeof data.idempotencyKey === 'string' && data.idempotencyKey ? data.idempotencyKey : undefined,
    compilerSpecArtifactId:
      typeof data.compilerSpecArtifactId === 'string' && data.compilerSpecArtifactId
        ? data.compilerSpecArtifactId
        : undefined,
    compilerSpecChunkCount:
      typeof data.compilerSpecChunkCount === 'number' && data.compilerSpecChunkCount > 0
        ? data.compilerSpecChunkCount
        : undefined,
    storageState: data.storageState === 'CHUNKED' ? 'CHUNKED' : 'COMPLETE',
    isActive: Boolean(data.isActive),
    createdAt: toIsoFallback(data.createdAt),
    updatedAt: toIsoFallback(data.updatedAt),
  };

  // Always recompute restriction safeguard from authoritative spec if present
  if (base.executionRestricted === undefined || base.compilerSpec) {
    base.executionRestricted = Boolean(base.executionRestricted || computeExecutionRestricted(base));
  }
  return base;
}

/**
 * localStorage is strictly a temporary read cache and MUST NEVER override
 * authoritative Firestore data. For v2+ Firestore documents, cached data is ignored.
 * Only legacy v1 documents lacking compilerSpec/pineScript/visualSpec may borrow
 * missing fields temporarily until migration promotes them into Firestore.
 */
export function mergeLocalCacheAsFallbackOnly(
  firestoreStrategy: TradingStrategy,
  cachedEntry: StrategyLocalCacheFallback | undefined,
): TradingStrategy {
  if (!cachedEntry) return firestoreStrategy;
  const isAuthoritativeV2 = (firestoreStrategy.schemaVersion ?? 1) >= STRATEGY_SCHEMA_VERSION;
  if (isAuthoritativeV2) {
    return firestoreStrategy;
  }
  const merged: TradingStrategy = {
    ...firestoreStrategy,
    pineScript: firestoreStrategy.pineScript || cachedEntry.pineScript,
    visualSpec: firestoreStrategy.visualSpec || cachedEntry.visualSpec,
    compilerSpec: firestoreStrategy.compilerSpec || cachedEntry.compilerSpec,
    // NEVER allow cached engineType to override authoritative Firestore engineType!
    engineType: firestoreStrategy.engineType,
  };
  merged.executionRestricted = Boolean(
    merged.executionRestricted || computeExecutionRestricted(merged),
  );
  return merged;
}

export function needsLegacyMigration(strategy: TradingStrategy): boolean {
  return (
    (strategy.schemaVersion ?? 1) < STRATEGY_SCHEMA_VERSION ||
    !strategy.traderId ||
    !strategy.sourceId ||
    !strategy.strategyVersion
  );
}

export function buildImmutableVersionPayload(
  uid: string,
  strategy: TradingStrategy,
  version: number,
  approvalStatus: StrategyApprovalState,
  changeNote: string,
): Record<string, unknown> {
  const rawTraderName = String(strategy.traderName || inferTraderNameFromStrategy(strategy) || '').trim();
  const traderName = clampStr(rawTraderName || 'Unassigned Trader', 120);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  // Never fabricate fake document IDs ('src-unknown' / 'src-<slug>').
  const rawSourceId = String(strategy.sourceId ?? strategy.docId ?? '').trim();
  const sourceId = rawSourceId ? sanitizeFirestoreId(rawSourceId, '') : '';

  const cleanEntryRules = (strategy.entryRules || [])
    .map((r) => clampStr(r, 280).trim())
    .filter((r) => r.length > 0)
    .slice(0, 15);
  const entryRules = cleanEntryRules.length > 0 ? cleanEntryRules : ['Follow the defined entry criteria.'];

  const cleanExitRules = (strategy.exitRules || [])
    .map((r) => clampStr(r, 280).trim())
    .filter((r) => r.length > 0)
    .slice(0, 15);
  const exitRules = cleanExitRules.length > 0 ? cleanExitRules : ['Follow the defined exit criteria.'];

  const name = clampStr((strategy.name || '').trim() || 'Untitled Strategy', FIELD_LIMITS.nameMax);
  const methodology = clampStr((strategy.methodology || '').trim() || 'Custom Methodology', FIELD_LIMITS.methodologyMax);
  const description = clampStr((strategy.description || strategy.name || '').trim() || 'Strategy specification', FIELD_LIMITS.descriptionMax);
  const timeframe = normalizeTimeframe(strategy.timeframe);
  const engineType = normalizeEngineType(strategy.engineType);

  return {
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    sourceId,
    version: Math.max(1, Math.min(10_000, Math.round(version))),
    approvalStatus,
    executionRestricted: computeExecutionRestricted(strategy),
    name,
    methodology,
    timeframe,
    engineType,
    params: normalizeStrategyParams(strategy.params),
    entryRules,
    exitRules,
    description,
    compilerSpecJson: strategy.compilerSpec
      ? safeJsonStringify(strategy.compilerSpec, COMPILER_SPEC_JSON_MAX)
      : '',
    visualSpecJson: strategy.visualSpec
      ? safeJsonStringify(strategy.visualSpec, VISUAL_SPEC_JSON_MAX)
      : '',
    pineScript: clampStr(strategy.pineScript || '', PINE_SCRIPT_MAX),
    validationSummary: clampStr(
      strategy.compilerSpec?.validation_report?.comparisons.source_comparison.summary || '',
      600,
    ),
    changeNote: clampStr(changeNote || `Snapshot v${version}`, 1000),
  };
}

export function buildCorrectionPayload(
  uid: string,
  strategyId: string,
  traderId: string,
  fromVersion: number,
  toVersion: number,
  note: string,
  category: StrategyCorrectionCategory,
): Record<string, unknown> {
  return {
    ownerId: uid,
    strategyId,
    traderId: sanitizeFirestoreId(traderId, 'trd-default'),
    fromVersion: Math.max(0, Math.min(10_000, Math.round(fromVersion))),
    toVersion: Math.max(1, Math.min(10_000, Math.round(toVersion))),
    note: clampStr(note || 'Strategy updated', 2000),
    category,
  };
}

export function buildValidationEntryPayload(
  uid: string,
  strategy: TradingStrategy,
  report: StrategyValidationReport,
): Record<string, unknown> {
  const traderName = strategy.traderName || inferTraderNameFromStrategy(strategy);
  const traderId = sanitizeFirestoreId(
    strategy.traderId || makeDeterministicTraderId(uid, traderName),
    'trd-default',
  );
  return {
    ownerId: uid,
    strategyId: strategy.id,
    traderId,
    strategyVersion: Math.max(1, Math.min(10_000, Math.round(strategy.strategyVersion ?? 1))),
    overallStatus: report.overallStatus,
    evidenceAccessLevel: clampStr(
      strategy.compilerSpec?.evidence_profile?.access_level || 'unspecified',
      60,
    ),
    symbol: clampStr(report.symbol, 40),
    timeframe: clampStr(report.timeframe, 20),
    signalsTriggered: Math.max(0, Math.round(report.signalsTriggered || 0)),
    reportJson: safeJsonStringify(report, VALIDATION_REPORT_JSON_MAX),
  };
}
