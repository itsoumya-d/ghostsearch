// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.
// Contact: soumyadebnath1619@gmail.com

import type { SearchOptions, SearchResult } from './types';

export type QuantityDimension = 'latency' | 'memory' | 'ratio';
export type ReleaseReadinessErrorCode =
  | 'EMPTY_INPUT'
  | 'MALFORMED_INPUT'
  | 'MISSING_UNIT'
  | 'INVALID_UNIT'
  | 'DEPENDENCY_FAILURE'
  | 'TIMEOUT';

export class ReleaseReadinessError extends Error {
  readonly code: ReleaseReadinessErrorCode;
  constructor(code: ReleaseReadinessErrorCode, message: string) {
    super(message);
    this.name = 'ReleaseReadinessError';
    this.code = code;
  }
}

export type ExplicitQuantityInput = string | { value: number; unit: string };
export interface ReleaseRunner<T = unknown> { search(query: string, options?: SearchOptions): SearchResult<T>; }
export interface ReleaseCandidateSpec<T = unknown> {
  id: string;
  title: string;
  createRunner: () => ReleaseRunner<T>;
  searchOptions?: SearchOptions;
  estimatedCorpusMemory?: ExplicitQuantityInput;
}
export interface ReleaseEvaluationQuery { id: string; query: string; expectedIds: string[]; }
export interface ReleaseReadinessBudgets {
  maxP95Latency: ExplicitQuantityInput;
  maxCorpusMemory?: ExplicitQuantityInput;
  minRecall: ExplicitQuantityInput;
  abortAfter?: ExplicitQuantityInput;
}
export interface CandidateDecisionMetrics {
  id: string;
  title: string;
  p50Ms: number;
  p95Ms: number;
  recallRatio: number;
  corpusMemoryMb: number;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  compliant: boolean;
  risks: string[];
}
export interface ReleaseDecisionReport {
  verdict: 'SHIP' | 'HOLD' | 'REJECT';
  selectedCandidateId: string | null;
  unitSummary: { latencyUnit: 'ms'; memoryUnit: 'mb'; ratioUnit: 'ratio' };
  budgets: { maxP95Ms: number; maxCorpusMemoryMb: number | null; minRecallRatio: number; abortAfterMs: number | null };
  candidates: CandidateDecisionMetrics[];
}

const FACTORS: Record<QuantityDimension, Record<string, number>> = {
  latency: { ms: 1, s: 1000 },
  memory: { kb: 1 / 1024, mb: 1, gb: 1024 },
  ratio: { ratio: 1, pct: 0.01 },
};

/** Parse an explicit unit-bearing budget into base units (ms, mb, or [0, 1] ratio). */
export function parseExplicitQuantity(raw: unknown, dimension: QuantityDimension): number {
  if (typeof raw === 'number') {
    throw new ReleaseReadinessError('MISSING_UNIT', `${dimension} requires an explicit unit, got number ${raw}`);
  }
  let value: number;
  let unit: string;
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-zA-Z]+)?$/i);
    if (!raw.trim()) throw new ReleaseReadinessError('MISSING_UNIT', `${dimension} budget cannot be empty`);
    if (!m) throw new ReleaseReadinessError('MALFORMED_INPUT', `${dimension} budget "${raw}" is malformed`);
    if (!m[2]) throw new ReleaseReadinessError('MISSING_UNIT', `${dimension} budget "${raw}" is missing an explicit unit`);
    value = Number(m[1]);
    unit = m[2].toLowerCase();
  } else if (raw && typeof raw === 'object' && 'value' in raw && 'unit' in raw) {
    const o = raw as { value: unknown; unit: unknown };
    if (typeof o.unit !== 'string' || !o.unit.trim()) throw new ReleaseReadinessError('MISSING_UNIT', `${dimension} missing unit`);
    if (typeof o.value !== 'number') throw new ReleaseReadinessError('MALFORMED_INPUT', `${dimension} value must be numeric`);
    value = o.value;
    unit = o.unit.trim().toLowerCase();
  } else {
    throw new ReleaseReadinessError('MALFORMED_INPUT', `${dimension} must be "<number><unit>" or { value, unit }`);
  }
  const factors = FACTORS[dimension];
  if (!(unit in factors)) {
    throw new ReleaseReadinessError('INVALID_UNIT', `${dimension} unit "${unit}" invalid; use ${Object.keys(factors).join(', ')}`);
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new ReleaseReadinessError('MALFORMED_INPUT', `${dimension} value must be finite and >= 0, got ${value}`);
  }
  const normalized = Number((value * factors[unit]).toFixed(6));
  if (dimension === 'ratio' && normalized > 1) {
    throw new ReleaseReadinessError('MALFORMED_INPUT', `ratio ${normalized} exceeds 1.0`);
  }
  return normalized;
}

export const BAD_DECISION_INPUTS: Array<{ input: unknown; dimension: QuantityDimension }> = [
  { input: '25', dimension: 'latency' }, { input: 25, dimension: 'latency' },
  { input: '25mb', dimension: 'latency' }, { input: '-5ms', dimension: 'latency' },
  { input: 'NaNms', dimension: 'latency' }, { input: '110pct', dimension: 'ratio' },
  { input: '1.5ratio', dimension: 'ratio' }, { input: '', dimension: 'memory' },
  { input: '50kb', dimension: 'ratio' }, { input: { value: Infinity, unit: 'ms' }, dimension: 'latency' },
];

export function measureInvalidBudgetRefusals() {
  let refused = 0;
  for (const item of BAD_DECISION_INPUTS) {
    try { parseExplicitQuantity(item.input, item.dimension); } catch (err) {
      if (err instanceof ReleaseReadinessError) refused++;
    }
  }
  return { total: BAD_DECISION_INPUTS.length, refused, accepted: BAD_DECISION_INPUTS.length - refused, refusedRate: refused / BAD_DECISION_INPUTS.length };
}

const pct = (sorted: number[], p: number) =>
  sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))].toFixed(4)) : 0;

/** Evaluate competing search candidates against explicit unit-checked release budgets. */
export function evaluateReleaseReadiness<T>(
  candidates: ReleaseCandidateSpec<T>[],
  queries: ReleaseEvaluationQuery[],
  budgets: ReleaseReadinessBudgets,
  options: { iterations?: number; now?: () => number } = {}
): ReleaseDecisionReport {
  if (!Array.isArray(candidates) || !candidates.length) throw new ReleaseReadinessError('EMPTY_INPUT', 'candidates cannot be empty');
  if (!Array.isArray(queries) || !queries.length) throw new ReleaseReadinessError('EMPTY_INPUT', 'queries cannot be empty');
  if (!budgets || typeof budgets !== 'object') throw new ReleaseReadinessError('MALFORMED_INPUT', 'budgets object is required');
  const iterations = options.iterations ?? 1;
  if (!Number.isInteger(iterations) || iterations < 1) throw new ReleaseReadinessError('MALFORMED_INPUT', 'iterations must be integer >= 1');
  const now = options.now ?? (() => performance.now());

  const maxP95Ms = parseExplicitQuantity(budgets.maxP95Latency, 'latency');
  const minRecallRatio = parseExplicitQuantity(budgets.minRecall, 'ratio');
  const maxCorpusMemoryMb = budgets.maxCorpusMemory !== undefined ? parseExplicitQuantity(budgets.maxCorpusMemory, 'memory') : null;
  const abortAfterMs = budgets.abortAfter !== undefined ? parseExplicitQuantity(budgets.abortAfter, 'latency') : null;

  for (const q of queries) {
    if (!q || !q.id?.trim() || !q.query?.trim() || !Array.isArray(q.expectedIds) || !q.expectedIds.length) {
      throw new ReleaseReadinessError('MALFORMED_INPUT', 'each query requires non-empty id, query, and expectedIds');
    }
  }

  const seen = new Set<string>();
  const results: CandidateDecisionMetrics[] = [];
  for (const spec of candidates) {
    if (!spec || !spec.id?.trim() || !spec.title?.trim() || typeof spec.createRunner !== 'function') {
      throw new ReleaseReadinessError('MALFORMED_INPUT', 'each candidate requires id, title, and createRunner');
    }
    if (seen.has(spec.id)) throw new ReleaseReadinessError('MALFORMED_INPUT', `duplicate candidate "${spec.id}"`);
    seen.add(spec.id);

    const mem0 = typeof process !== 'undefined' && process.memoryUsage ? process.memoryUsage().heapUsed : 0;
    let runner: ReleaseRunner<T>;
    try { runner = spec.createRunner(); } catch (err) {
      throw new ReleaseReadinessError('DEPENDENCY_FAILURE', `candidate "${spec.id}" createRunner failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!runner || typeof runner.search !== 'function') {
      throw new ReleaseReadinessError('DEPENDENCY_FAILURE', `candidate "${spec.id}" returned invalid runner`);
    }
    const corpusMemoryMb = spec.estimatedCorpusMemory !== undefined
      ? parseExplicitQuantity(spec.estimatedCorpusMemory, 'memory')
      : Number((Math.max(0, ((typeof process !== 'undefined' && process.memoryUsage ? process.memoryUsage().heapUsed : 0) - mem0) / 1048576)).toFixed(4));

    const samples: number[] = [];
    let expectedTotal = 0;
    let matchedTotal = 0;
    for (const q of queries) {
      let hitIds: string[] = [];
      for (let i = 0; i < iterations; i++) {
        const t0 = now();
        let res: SearchResult<T>;
        try { res = runner.search(q.query, spec.searchOptions); } catch (err) {
          throw new ReleaseReadinessError('DEPENDENCY_FAILURE', `candidate "${spec.id}" search failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        const dt = Math.max(0, now() - t0);
        if (abortAfterMs !== null && dt > abortAfterMs) {
          throw new ReleaseReadinessError('TIMEOUT', `candidate "${spec.id}" exceeded abortAfter (${dt.toFixed(2)}ms > ${abortAfterMs}ms)`);
        }
        if (!res || !Array.isArray(res.hits)) throw new ReleaseReadinessError('DEPENDENCY_FAILURE', `candidate "${spec.id}" returned invalid result`);
        samples.push(dt);
        hitIds = res.hits.map((h) => String(h.id));
      }
      const hitSet = new Set(hitIds);
      expectedTotal += q.expectedIds.length;
      matchedTotal += q.expectedIds.filter((id) => hitSet.has(id)).length;
    }

    const sorted = [...samples].sort((a, b) => a - b);
    const p50Ms = pct(sorted, 50);
    const p95Ms = pct(sorted, 95);
    const recallRatio = expectedTotal ? Number((matchedTotal / expectedTotal).toFixed(4)) : 0;
    const risks: string[] = [];
    let totalChecks = 2;
    if (p95Ms > maxP95Ms) risks.push(`p95 latency ${p95Ms}ms exceeds ${maxP95Ms}ms`);
    if (recallRatio < minRecallRatio) risks.push(`recall ratio ${recallRatio} below ${minRecallRatio}`);
    if (maxCorpusMemoryMb !== null) {
      totalChecks++;
      if (corpusMemoryMb > maxCorpusMemoryMb) risks.push(`corpus memory ${corpusMemoryMb}mb exceeds ${maxCorpusMemoryMb}mb`);
    }
    results.push({
      id: spec.id, title: spec.title, p50Ms, p95Ms, recallRatio, corpusMemoryMb,
      totalChecks, passedChecks: totalChecks - risks.length, failedChecks: risks.length, compliant: risks.length === 0, risks,
    });
  }

  const compliant = results.filter((r) => r.compliant).sort((a, b) => b.recallRatio - a.recallRatio || a.p95Ms - b.p95Ms);
  const selectedCandidateId = compliant.length ? compliant[0].id : null;
  const verdict: 'SHIP' | 'HOLD' | 'REJECT' = selectedCandidateId ? 'SHIP' : results.some((r) => r.recallRatio >= minRecallRatio) ? 'HOLD' : 'REJECT';
  return {
    verdict, selectedCandidateId,
    unitSummary: { latencyUnit: 'ms', memoryUnit: 'mb', ratioUnit: 'ratio' },
    budgets: { maxP95Ms, maxCorpusMemoryMb, minRecallRatio, abortAfterMs },
    candidates: results,
  };
}
