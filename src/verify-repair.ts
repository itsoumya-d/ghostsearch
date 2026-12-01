// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.
// Contact: soumyadebnath1619@gmail.com

import type { SearchResult } from './types';

export interface RubricCheck {
  id: string;
  name: string;
  weight: number;
  description: string;
}

export interface RubricConfig {
  version: string;
  passThreshold: number;
  checks: RubricCheck[];
}

export interface VerificationReport {
  score: number;
  passed: boolean;
  passedChecks: string[];
  failedChecks: string[];
  details: Record<string, string>;
}

export interface RepairLedgerEntry {
  timestamp: string;
  round: number;
  initialScore: number;
  finalScore: number;
  repairedChecks: string[];
  unresolvedIssues: string[];
}

export interface RepairResult<T> {
  repairedResult: SearchResult<T>;
  rounds: number;
  passed: boolean;
  ledger: RepairLedgerEntry[];
  unresolvableIssues: string[];
}

export const DEFAULT_RUBRIC: RubricConfig = {
  version: '1.0.0',
  passThreshold: 80,
  checks: [
    {
      id: 'hits_array',
      name: 'Hits Array Valid',
      weight: 20,
      description: 'hits must be an array'
    },
    {
      id: 'total_hits_count',
      name: 'Total Hits Consistent',
      weight: 20,
      description: 'totalHits must be a non-negative integer >= hits.length'
    },
    {
      id: 'query_time_positive',
      name: 'Query Time Positive',
      weight: 15,
      description: 'queryTimeMs must be a non-negative number'
    },
    {
      id: 'hit_id_present',
      name: 'Hit IDs Defined',
      weight: 15,
      description: 'Each hit must have a non-empty string id'
    },
    {
      id: 'hit_score_bounded',
      name: 'Hit Scores Bounded',
      weight: 15,
      description: 'Each hit score must be a number between 0 and 1'
    },
    {
      id: 'document_object',
      name: 'Document Present',
      weight: 15,
      description: 'Each hit document must be a non-null object'
    }
  ]
};

/**
 * Scores a SearchResult from 0 to 100 according to a rubric.
 */
export function verifySearchResult<T = any>(
  result: any,
  rubric: RubricConfig = DEFAULT_RUBRIC
): VerificationReport {
  const passedChecks: string[] = [];
  const failedChecks: string[] = [];
  const details: Record<string, string> = {};

  if (!result || typeof result !== 'object') {
    return {
      score: 0,
      passed: false,
      passedChecks: [],
      failedChecks: rubric.checks.map(c => c.id),
      details: { root: 'Result is null, undefined, or not an object' }
    };
  }

  // Check 1: hits_array
  const isHitsArray = Array.isArray(result.hits);
  if (isHitsArray) {
    passedChecks.push('hits_array');
  } else {
    failedChecks.push('hits_array');
    details['hits_array'] = 'result.hits is not an Array';
  }

  // Check 2: total_hits_count
  const hitsLen = isHitsArray ? result.hits.length : 0;
  const isTotalHitsValid =
    typeof result.totalHits === 'number' &&
    Number.isInteger(result.totalHits) &&
    result.totalHits >= hitsLen;
  if (isTotalHitsValid) {
    passedChecks.push('total_hits_count');
  } else {
    failedChecks.push('total_hits_count');
    details['total_hits_count'] = `totalHits (${result.totalHits}) is invalid or smaller than hits count (${hitsLen})`;
  }

  // Check 3: query_time_positive
  const isQueryTimeValid =
    typeof result.queryTimeMs === 'number' &&
    !Number.isNaN(result.queryTimeMs) &&
    result.queryTimeMs >= 0;
  if (isQueryTimeValid) {
    passedChecks.push('query_time_positive');
  } else {
    failedChecks.push('query_time_positive');
    details['query_time_positive'] = `queryTimeMs (${result.queryTimeMs}) is negative or NaN`;
  }

  // Checks 4, 5, 6 on hits
  let allIdsPresent = isHitsArray;
  let allScoresBounded = isHitsArray;
  let allDocsPresent = isHitsArray;

  if (isHitsArray) {
    for (let i = 0; i < result.hits.length; i++) {
      const h = result.hits[i];
      if (!h || typeof h !== 'object') {
        allIdsPresent = false;
        allScoresBounded = false;
        allDocsPresent = false;
        break;
      }

      if (typeof h.id !== 'string' || h.id.trim().length === 0) {
        allIdsPresent = false;
      }

      if (typeof h.score !== 'number' || Number.isNaN(h.score) || h.score < 0 || h.score > 1) {
        allScoresBounded = false;
      }

      if (!h.document || typeof h.document !== 'object') {
        allDocsPresent = false;
      }
    }
  }

  if (allIdsPresent) {
    passedChecks.push('hit_id_present');
  } else {
    failedChecks.push('hit_id_present');
    details['hit_id_present'] = 'One or more hits lack a non-empty string id';
  }

  if (allScoresBounded) {
    passedChecks.push('hit_score_bounded');
  } else {
    failedChecks.push('hit_score_bounded');
    details['hit_score_bounded'] = 'One or more hits have a score outside [0.0, 1.0]';
  }

  if (allDocsPresent) {
    passedChecks.push('document_object');
  } else {
    failedChecks.push('document_object');
    details['document_object'] = 'One or more hits lack a valid document object';
  }

  // Calculate score
  const totalWeight = rubric.checks.reduce((sum, c) => sum + c.weight, 0);
  const earnedWeight = rubric.checks
    .filter(c => passedChecks.includes(c.id))
    .reduce((sum, c) => sum + c.weight, 0);

  const score = totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0;
  const passed = score >= rubric.passThreshold;

  return {
    score,
    passed,
    passedChecks,
    failedChecks,
    details
  };
}

/**
 * Repairs only mechanical errors (format, missing field, out-of-range value).
 * Non-mechanical faults (e.g. missing document data) are flagged and reported, never guessed.
 * Runs at most maxRounds (default 3), recording every round into a ledger.
 */
export function repairSearchResult<T = any>(
  rawResult: any,
  rubric: RubricConfig = DEFAULT_RUBRIC,
  maxRounds: number = 3
): RepairResult<T> {
  const ledger: RepairLedgerEntry[] = [];
  const unresolvableIssues: string[] = [];

  // Deep clone to avoid mutating input directly
  let current: any = rawResult ? JSON.parse(JSON.stringify(rawResult)) : {};

  let initialReport = verifySearchResult(current, rubric);
  if (initialReport.failedChecks.length === 0) {
    return {
      repairedResult: current as SearchResult<T>,
      rounds: 0,
      passed: true,
      ledger: [],
      unresolvableIssues: []
    };
  }

  let round = 0;
  let finalReport = initialReport;

  while (round < maxRounds) {
    round++;
    const roundInitialScore = finalReport.score;
    const repairedChecks: string[] = [];

    // 1. Repair hits array if mechanical
    if (!Array.isArray(current.hits)) {
      if (current.hits && typeof current.hits === 'object') {
        current.hits = Object.values(current.hits);
        repairedChecks.push('hits_array');
      } else {
        current.hits = [];
        repairedChecks.push('hits_array');
      }
    }

    // 2. Repair totalHits if mechanical
    const hitsCount = current.hits.length;
    if (
      typeof current.totalHits !== 'number' ||
      !Number.isInteger(current.totalHits) ||
      current.totalHits < hitsCount
    ) {
      current.totalHits = Math.max(hitsCount, Math.round(Number(current.totalHits) || 0));
      repairedChecks.push('total_hits_count');
    }

    // 3. Repair queryTimeMs if mechanical
    if (
      typeof current.queryTimeMs !== 'number' ||
      Number.isNaN(current.queryTimeMs) ||
      current.queryTimeMs < 0
    ) {
      current.queryTimeMs = Math.max(0, Number(current.queryTimeMs) || 0);
      repairedChecks.push('query_time_positive');
    }

    // 4. Hit-level repairs
    for (let i = 0; i < current.hits.length; i++) {
      let hit = current.hits[i];
      if (!hit || typeof hit !== 'object') {
        hit = { id: `auto_${i}`, document: null, score: 0 };
        current.hits[i] = hit;
      }

      // Hit id repair (coerce numbers or generate deterministic fallback if completely absent)
      if (typeof hit.id !== 'string' || hit.id.trim().length === 0) {
        if (typeof hit.id === 'number') {
          hit.id = String(hit.id);
          repairedChecks.push('hit_id_present');
        } else if (hit.document && typeof hit.document === 'object' && hit.document.id) {
          hit.id = String(hit.document.id);
          repairedChecks.push('hit_id_present');
        } else {
          const issue = `Hit at index ${i} has no identifiable ID`;
          if (!unresolvableIssues.includes(issue)) {
            unresolvableIssues.push(issue);
          }
        }
      }

      // Hit score repair (clamp out-of-range, NaN to 0)
      if (typeof hit.score !== 'number' || Number.isNaN(hit.score) || hit.score < 0 || hit.score > 1) {
        const parsed = Number(hit.score);
        if (Number.isNaN(parsed)) {
          hit.score = 0;
        } else if (parsed > 1) {
          hit.score = 1.0;
        } else if (parsed < 0) {
          hit.score = 0.0;
        }
        repairedChecks.push('hit_score_bounded');
      }

      // Document check: NON-MECHANICAL. Do NOT guess documents!
      if (!hit.document || typeof hit.document !== 'object') {
        const issue = `Hit at index ${i} (id: ${hit.id || 'unknown'}) is missing document payload`;
        if (!unresolvableIssues.includes(issue)) {
          unresolvableIssues.push(issue);
        }
      }
    }

    finalReport = verifySearchResult(current, rubric);

    ledger.push({
      timestamp: new Date().toISOString(),
      round,
      initialScore: roundInitialScore,
      finalScore: finalReport.score,
      repairedChecks: Array.from(new Set(repairedChecks)),
      unresolvedIssues: [...unresolvableIssues]
    });

    if (finalReport.failedChecks.length === 0 || repairedChecks.length === 0) {
      break;
    }
  }

  const passed = finalReport.passed && unresolvableIssues.length === 0;

  return {
    repairedResult: current as SearchResult<T>,
    rounds: round,
    passed,
    ledger,
    unresolvableIssues
  };
}

/**
 * High-level verify-and-repair loop orchestrator.
 */
export class VerifyRepairLoop<T = any> {
  private rubric: RubricConfig;
  private maxRounds: number;
  private auditLog: string[] = [];

  constructor(rubric: RubricConfig = DEFAULT_RUBRIC, maxRounds: number = 3) {
    this.rubric = rubric;
    this.maxRounds = maxRounds;
  }

  public verify(result: SearchResult<T>): VerificationReport {
    return verifySearchResult(result, this.rubric);
  }

  public repair(result: SearchResult<T>): RepairResult<T> {
    const res = repairSearchResult<T>(result, this.rubric, this.maxRounds);
    for (const entry of res.ledger) {
      this.auditLog.push(JSON.stringify(entry));
    }
    return res;
  }

  public getAuditLedger(): string[] {
    return [...this.auditLog];
  }

  public clearAuditLedger(): void {
    this.auditLog = [];
  }
}
