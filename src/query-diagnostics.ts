// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.
// Contact: soumyadebnath1619@gmail.com

import type { SearchOptions, SearchResult } from './types';

export interface QueryRunner<T = unknown> {
  search(query: string, options?: SearchOptions): SearchResult<T>;
}

export interface QueryProbeSpec {
  label: string;
  query: string;
  expectedMinHits?: number;
  maxLatencyMs?: number;
  searchOptions?: SearchOptions;
}

export interface ProfilerOptions {
  iterations?: number;
  abortAfterMs?: number;
  now?: () => number;
}

export interface QueryProbeOutcome {
  label: string;
  query: string;
  iterations: number;
  totalHits: number;
  returnedHits: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  passed: boolean;
  failures: string[];
}

export interface QueryDiagnosticsReport {
  totalProbes: number;
  passedCount: number;
  failedCount: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  meanMs: number;
  throughputQps: number;
  slowQueries: string[];
  zeroHitQueries: string[];
  recommendations: string[];
  probes: QueryProbeOutcome[];
}

export class QueryDiagnosticsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryDiagnosticsError';
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(4));
}

const roundMs = (ms: number): number => Number(Math.max(0, ms).toFixed(4));

/** Run query probes against a GhostSearch runner to audit hits, latency SLAs, and markdown diagnostics. */
export function profileQueries<T>(
  runner: QueryRunner<T>,
  specs: QueryProbeSpec[],
  options: ProfilerOptions = {}
): QueryDiagnosticsReport {
  if (!runner || typeof runner.search !== 'function') {
    throw new QueryDiagnosticsError('runner must expose a callable search(query, options) method');
  }
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new QueryDiagnosticsError('specs must be a non-empty array of query probe definitions');
  }
  const iterations = options.iterations ?? 1;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new QueryDiagnosticsError(`iterations must be a positive integer, got ${iterations}`);
  }
  const abortAfterMs = options.abortAfterMs;
  if (abortAfterMs !== undefined && (typeof abortAfterMs !== 'number' || abortAfterMs <= 0)) {
    throw new QueryDiagnosticsError(`abortAfterMs must be positive, got ${abortAfterMs}`);
  }

  const now = options.now ?? (() => performance.now());
  const allSamples: number[] = [];
  const probes: QueryProbeOutcome[] = [];
  const slowQueries: string[] = [];
  const zeroHitQueries: string[] = [];

  for (const spec of specs) {
    if (!spec || typeof spec.label !== 'string' || spec.label.trim().length === 0) {
      throw new QueryDiagnosticsError('each query probe spec requires a non-empty string label');
    }
    if (typeof spec.query !== 'string') {
      throw new QueryDiagnosticsError(`probe "${spec.label}" requires a string query`);
    }
    if (spec.expectedMinHits !== undefined && (!Number.isInteger(spec.expectedMinHits) || spec.expectedMinHits < 0)) {
      throw new QueryDiagnosticsError(`probe "${spec.label}" expectedMinHits must be a non-negative integer`);
    }
    if (spec.maxLatencyMs !== undefined && (typeof spec.maxLatencyMs !== 'number' || Number.isNaN(spec.maxLatencyMs) || spec.maxLatencyMs < 0)) {
      throw new QueryDiagnosticsError(`probe "${spec.label}" maxLatencyMs must be a non-negative number`);
    }

    const samples: number[] = [];
    let lastResult: SearchResult<T> | undefined;
    for (let i = 0; i < iterations; i++) {
      const start = now();
      let res: SearchResult<T>;
      try {
        res = runner.search(spec.query, spec.searchOptions);
      } catch (err) {
        throw new QueryDiagnosticsError(`probe "${spec.label}" failed during search(): ${err instanceof Error ? err.message : String(err)}`);
      }
      const elapsed = now() - start;
      if (elapsed < 0 || !Number.isFinite(elapsed)) {
        throw new QueryDiagnosticsError(`probe "${spec.label}" measured invalid clock delta ${elapsed}`);
      }
      if (abortAfterMs !== undefined && elapsed > abortAfterMs) {
        throw new QueryDiagnosticsError(`probe "${spec.label}" timed out: ${elapsed.toFixed(2)}ms exceeded abortAfterMs=${abortAfterMs}ms`);
      }
      if (!res || !Array.isArray(res.hits) || typeof res.totalHits !== 'number') {
        throw new QueryDiagnosticsError(`probe "${spec.label}" returned malformed SearchResult (expected hits[] and numeric totalHits)`);
      }
      samples.push(elapsed);
      allSamples.push(elapsed);
      lastResult = res;
    }

    const sorted = [...samples].sort((a, b) => a - b);
    const p95Ms = percentile(sorted, 95);
    const totalHits = lastResult ? lastResult.totalHits : 0;
    const failures: string[] = [];
    if (totalHits === 0) zeroHitQueries.push(spec.label);
    if (spec.expectedMinHits !== undefined && totalHits < spec.expectedMinHits) {
      failures.push(`expected >= ${spec.expectedMinHits} hits, got ${totalHits}`);
    }
    if (spec.maxLatencyMs !== undefined && p95Ms > spec.maxLatencyMs) {
      failures.push(`p95 latency ${p95Ms}ms exceeded SLA ${spec.maxLatencyMs}ms`);
      slowQueries.push(spec.label);
    }

    probes.push({
      label: spec.label,
      query: spec.query,
      iterations,
      totalHits,
      returnedHits: lastResult ? lastResult.hits.length : 0,
      minMs: roundMs(sorted[0]),
      meanMs: roundMs(samples.reduce((a, v) => a + v, 0) / samples.length),
      p50Ms: percentile(sorted, 50),
      p95Ms,
      p99Ms: percentile(sorted, 99),
      maxMs: roundMs(sorted[sorted.length - 1]),
      passed: failures.length === 0,
      failures,
    });
  }

  const allSorted = [...allSamples].sort((a, b) => a - b);
  const totalElapsedMs = allSamples.reduce((a, v) => a + v, 0);
  const passedCount = probes.filter((p) => p.passed).length;
  const recommendations: string[] = [];
  if (slowQueries.length > 0) {
    recommendations.push(`Optimize slow queries (${slowQueries.join(', ')}): lower limit, enable worker offload, or narrow indexed fields.`);
  }
  if (zeroHitQueries.length > 0) {
    recommendations.push(`Inspect zero-hit queries (${zeroHitQueries.join(', ')}): verify tokenization, fuzzy threshold, or missing field weights.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('All profiled queries met latency SLAs and hit expectations.');
  }

  return {
    totalProbes: probes.length,
    passedCount,
    failedCount: probes.length - passedCount,
    p50Ms: percentile(allSorted, 50),
    p95Ms: percentile(allSorted, 95),
    p99Ms: percentile(allSorted, 99),
    meanMs: roundMs(totalElapsedMs / allSamples.length),
    throughputQps: totalElapsedMs > 0 ? Number(((allSamples.length * 1000) / totalElapsedMs).toFixed(2)) : 0,
    slowQueries,
    zeroHitQueries,
    recommendations,
    probes,
  };
}

/** Format a diagnostics report as Markdown for regression debugging and knowledge sharing. */
export function formatDiagnosticsMarkdown(report: QueryDiagnosticsReport): string {
  if (!report || !Array.isArray(report.probes)) {
    throw new QueryDiagnosticsError('report must contain a valid probes array');
  }
  const lines = [
    '# GhostSearch Query Diagnostics Report',
    '',
    `- **Probes:** ${report.passedCount}/${report.totalProbes} passed`,
    `- **Latency (p50 / p95 / p99):** ${report.p50Ms}ms / ${report.p95Ms}ms / ${report.p99Ms}ms`,
    `- **Throughput:** ${report.throughputQps} QPS`,
    '',
    '| Probe | Query | Hits | p50 (ms) | p95 (ms) | Status |',
    '|---|---|---:|---:|---:|---|',
    ...report.probes.map((p) => `| ${p.label} | \`${p.query}\` | ${p.totalHits} | ${p.p50Ms} | ${p.p95Ms} | ${p.passed ? 'PASS' : `FAIL (${p.failures.join('; ')})`} |`),
    '',
    '## Recommendations',
    ...report.recommendations.map((r) => `- ${r}`),
  ];
  return lines.join('\n');
}
