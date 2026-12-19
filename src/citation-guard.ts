export type CitationModality = 'text' | 'image' | 'audio' | 'map' | 'video' | 'satellite';

export interface SourceDocument {
  id: string;
  title: string;
  content: string;
  tenantId: string;
  modality: CitationModality;
  clearanceLevel?: number;
  tags?: string[];
}

export interface CitationClaim {
  claimId: string;
  sourceId: string;
  quote: string;
  metricValue?: string | number;
  requireUnit?: boolean;
}

export interface AccessPolicy {
  tenantId: string;
  maxClearanceLevel?: number;
  requiredTags?: string[];
  allowedModalities?: CitationModality[];
}

export type CitationFailureCode =
  | 'MISSING_SOURCE'
  | 'ACCESS_DENIED'
  | 'DISALLOWED_MODALITY'
  | 'UNGROUNDED_QUOTE'
  | 'MISSING_UNIT';

export interface CitationVerdict {
  claimId: string;
  sourceId: string;
  verified: boolean;
  code?: CitationFailureCode;
  reason?: string;
}

export interface GuardReport {
  totalClaims: number;
  verifiedCount: number;
  rejectedCount: number;
  groundingRate: number;
  blockedLeakCount: number;
  ungroundedQuoteCount: number;
  unitViolationCount: number;
  verdicts: CitationVerdict[];
}

export interface GuardOptions {
  timeoutMs?: number;
  now?: () => number;
  sourceLoader?: (sourceId: string) => SourceDocument | undefined;
}

export interface GroundedContextResult {
  context: string;
  includedIds: string[];
  excludedIds: string[];
  charCount: number;
}

export class CitationGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CitationGuardError';
  }
}

const VALID_MODALITIES = new Set<CitationModality>(['text', 'image', 'audio', 'map', 'video', 'satellite']);
const EXPLICIT_UNIT_RE = /^-?\d+(?:\.\d+)?\s*(?:ms|s|m|km|cm|mm|g|kg|mg|l|ml|b|kb|mb|gb|tb|%|pct|usd|gbp|eur|deg|rad|fps|hz|w|kw|v)$/i;

const normalize = (value: string): string => value.toLowerCase().replace(/\s+/g, ' ').trim();

const assertPolicy = (policy?: AccessPolicy): void => {
  if (!policy) return;
  if (typeof policy.tenantId !== 'string' || !policy.tenantId.trim()) {
    throw new CitationGuardError('AccessPolicy.tenantId must be a non-empty string.');
  }
  if (policy.maxClearanceLevel !== undefined && (!Number.isFinite(policy.maxClearanceLevel) || policy.maxClearanceLevel < 0)) {
    throw new CitationGuardError('AccessPolicy.maxClearanceLevel must be a non-negative finite number.');
  }
  if (policy.allowedModalities?.some((m) => !VALID_MODALITIES.has(m))) {
    throw new CitationGuardError('AccessPolicy.allowedModalities contains an unsupported modality.');
  }
};

const indexDocuments = (documents: SourceDocument[]): Map<string, SourceDocument> => {
  if (!Array.isArray(documents)) throw new CitationGuardError('documents must be an array.');
  const map = new Map<string, SourceDocument>();
  for (const doc of documents) {
    if (!doc || typeof doc.id !== 'string' || !doc.id.trim()) throw new CitationGuardError('Every document needs a non-empty string id.');
    if (typeof doc.content !== 'string' || typeof doc.tenantId !== 'string' || !doc.tenantId.trim()) {
      throw new CitationGuardError(`Document "${doc.id}" must include string content and non-empty tenantId.`);
    }
    if (!VALID_MODALITIES.has(doc.modality)) throw new CitationGuardError(`Document "${doc.id}" has invalid modality "${String(doc.modality)}".`);
    if (map.has(doc.id)) throw new CitationGuardError(`Duplicate document id "${doc.id}" detected.`);
    map.set(doc.id, doc);
  }
  return map;
};

const checkAccess = (doc: SourceDocument, policy?: AccessPolicy): CitationFailureCode | undefined => {
  if (!policy) return undefined;
  if (doc.tenantId !== policy.tenantId) return 'ACCESS_DENIED';
  const docLevel = doc.clearanceLevel ?? 0;
  if (policy.maxClearanceLevel !== undefined && docLevel > policy.maxClearanceLevel) return 'ACCESS_DENIED';
  if (policy.requiredTags?.length) {
    const tagSet = new Set(doc.tags ?? []);
    if (policy.requiredTags.some((t) => !tagSet.has(t))) return 'ACCESS_DENIED';
  }
  if (policy.allowedModalities && !policy.allowedModalities.includes(doc.modality)) return 'DISALLOWED_MODALITY';
  return undefined;
};

const hasExplicitUnit = (value: string | number | undefined): boolean => {
  if (typeof value === 'number') return false;
  if (typeof value !== 'string') return false;
  return EXPLICIT_UNIT_RE.test(value.trim());
};

export function verifyCitations(
  documents: SourceDocument[],
  claims: CitationClaim[],
  policy?: AccessPolicy,
  options: GuardOptions = {},
): GuardReport {
  if (!Array.isArray(claims) || claims.length === 0) throw new CitationGuardError('claims must be a non-empty array.');
  assertPolicy(policy);
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new CitationGuardError('options.timeoutMs must be a positive finite number.');
  }
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const docMap = indexDocuments(documents);
  const verdicts: CitationVerdict[] = [];
  let blockedLeakCount = 0;
  let ungroundedQuoteCount = 0;
  let unitViolationCount = 0;

  for (const claim of claims) {
    if (!claim || typeof claim.claimId !== 'string' || !claim.claimId.trim() || typeof claim.sourceId !== 'string' || !claim.sourceId.trim() || typeof claim.quote !== 'string' || !claim.quote.trim()) {
      throw new CitationGuardError('Every claim must include non-empty claimId, sourceId, and quote strings.');
    }
    if (timeoutMs !== undefined && now() - startedAt > timeoutMs) {
      throw new CitationGuardError(`Citation verification timed out after ${timeoutMs}ms at claim "${claim.claimId}".`);
    }
    let doc = docMap.get(claim.sourceId);
    if (!doc && options.sourceLoader) {
      try {
        doc = options.sourceLoader(claim.sourceId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new CitationGuardError(`Failed to load source "${claim.sourceId}": ${msg}`);
      }
    }
    if (!doc) {
      verdicts.push({ claimId: claim.claimId, sourceId: claim.sourceId, verified: false, code: 'MISSING_SOURCE', reason: 'Referenced document not found.' });
      continue;
    }
    const accessErr = checkAccess(doc, policy);
    if (accessErr) {
      if (accessErr === 'ACCESS_DENIED') blockedLeakCount++;
      verdicts.push({ claimId: claim.claimId, sourceId: claim.sourceId, verified: false, code: accessErr, reason: accessErr === 'ACCESS_DENIED' ? 'Source outside caller access scope.' : `Modality "${doc.modality}" is disallowed.` });
      continue;
    }
    if (!normalize(doc.content).includes(normalize(claim.quote))) {
      ungroundedQuoteCount++;
      verdicts.push({ claimId: claim.claimId, sourceId: claim.sourceId, verified: false, code: 'UNGROUNDED_QUOTE', reason: 'Quote does not match source content.' });
      continue;
    }
    if ((claim.requireUnit || claim.metricValue !== undefined) && !hasExplicitUnit(claim.metricValue)) {
      unitViolationCount++;
      verdicts.push({ claimId: claim.claimId, sourceId: claim.sourceId, verified: false, code: 'MISSING_UNIT', reason: 'Metric value must include an explicit unit.' });
      continue;
    }
    verdicts.push({ claimId: claim.claimId, sourceId: claim.sourceId, verified: true });
  }

  const verifiedCount = verdicts.filter((v) => v.verified).length;
  const rejectedCount = verdicts.length - verifiedCount;
  return {
    totalClaims: verdicts.length,
    verifiedCount,
    rejectedCount,
    groundingRate: verifiedCount / verdicts.length,
    blockedLeakCount,
    ungroundedQuoteCount,
    unitViolationCount,
    verdicts,
  };
}

export function buildGroundedContext(documents: SourceDocument[], policy: AccessPolicy, maxChars = 4000): GroundedContextResult {
  assertPolicy(policy);
  if (!Number.isInteger(maxChars) || maxChars < 0) throw new CitationGuardError('maxChars must be a non-negative integer.');
  const docMap = indexDocuments(documents);
  const parts: string[] = [];
  const includedIds: string[] = [];
  const excludedIds: string[] = [];
  let charCount = 0;

  for (const doc of docMap.values()) {
    if (checkAccess(doc, policy)) {
      excludedIds.push(doc.id);
      continue;
    }
    const block = `[${doc.id} | ${doc.modality}] ${doc.title}: ${doc.content}`;
    const sep = parts.length === 0 ? 0 : 1;
    if (charCount + sep + block.length > maxChars) {
      excludedIds.push(doc.id);
      continue;
    }
    parts.push(block);
    includedIds.push(doc.id);
    charCount += sep + block.length;
  }
  return { context: parts.join('\n'), includedIds, excludedIds, charCount };
}

export function formatGuardSummary(report: GuardReport): string {
  const pct = (report.groundingRate * 100).toFixed(1);
  return `# Citation Guard Summary\n- Total claims: ${report.totalClaims}\n- Verified: ${report.verifiedCount} (${pct}%)\n- Rejected: ${report.rejectedCount} (leaks blocked: ${report.blockedLeakCount}, ungrounded quotes: ${report.ungroundedQuoteCount}, unit violations: ${report.unitViolationCount})`;
}

export function measureCitationGuardEval(): { baselineCaught: number; guardedCaught: number; totalBad: number; validRetained: number; totalValid: number } {
  const docs: SourceDocument[] = [
    { id: 'd1', title: 'Radar Log', content: 'North sector sweep recorded 12.5 km visibility.', tenantId: 't-alpha', modality: 'satellite', clearanceLevel: 1, tags: ['verified'] },
    { id: 'd2', title: 'Audio Brief', content: 'Latency stayed at 42 ms during failover.', tenantId: 't-alpha', modality: 'audio', clearanceLevel: 1, tags: ['verified'] },
    { id: 'd3', title: 'Tenant Beta', content: 'Private margin figure is 31 pct.', tenantId: 't-beta', modality: 'text', clearanceLevel: 1, tags: ['verified'] },
    { id: 'd4', title: 'Restricted Map', content: 'Depot coordinates verified at sector 4.', tenantId: 't-alpha', modality: 'map', clearanceLevel: 3, tags: ['verified'] },
    { id: 'd5', title: 'Video Frame', content: 'Crane arm cleared zone in 8 s.', tenantId: 't-alpha', modality: 'video', clearanceLevel: 1, tags: ['verified'] },
    { id: 'd6', title: 'Image Caption', content: 'Container seal intact at 09:00 UTC.', tenantId: 't-alpha', modality: 'image', clearanceLevel: 1, tags: ['verified'] },
  ];
  const policy: AccessPolicy = { tenantId: 't-alpha', maxClearanceLevel: 2, requiredTags: ['verified'], allowedModalities: ['text', 'image', 'audio', 'map', 'video', 'satellite'] };
  const badClaims: CitationClaim[] = [
    { claimId: 'b1', sourceId: 'missing-1', quote: 'Phantom report.' },
    { claimId: 'b2', sourceId: 'd3', quote: 'Private margin figure is 31 pct.' },
    { claimId: 'b3', sourceId: 'd4', quote: 'Depot coordinates verified at sector 4.' },
    { claimId: 'b4', sourceId: 'd1', quote: 'South sector sweep showed 90 km.' },
    { claimId: 'b5', sourceId: 'd2', quote: 'Latency stayed at 42 ms', metricValue: 42, requireUnit: true },
    { claimId: 'b6', sourceId: 'd5', quote: 'Crane arm cleared zone in 8 s.', metricValue: '8', requireUnit: true },
    { claimId: 'b7', sourceId: 'd6', quote: 'Seal broken at midnight.' },
    { claimId: 'b8', sourceId: 'missing-2', quote: 'Ghost snippet.' },
  ];
  const goodClaims: CitationClaim[] = [
    { claimId: 'g1', sourceId: 'd1', quote: '12.5 km visibility', metricValue: '12.5 km' },
    { claimId: 'g2', sourceId: 'd2', quote: '42 ms during failover', metricValue: '42 ms' },
    { claimId: 'g3', sourceId: 'd5', quote: 'cleared zone in 8 s', metricValue: '8 s' },
    { claimId: 'g4', sourceId: 'd6', quote: 'container seal intact' },
  ];
  const report = verifyCitations(docs, [...badClaims, ...goodClaims], policy);
  const badIds = new Set(badClaims.map((c) => c.claimId));
  return {
    baselineCaught: 0,
    guardedCaught: report.verdicts.filter((v) => badIds.has(v.claimId) && !v.verified).length,
    totalBad: badClaims.length,
    validRetained: report.verdicts.filter((v) => !badIds.has(v.claimId) && v.verified).length,
    totalValid: goodClaims.length,
  };
}
