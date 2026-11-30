// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Licensed under the Business Source License 1.1 (BSL 1.1).
// See LICENSE file for details. Production use requires a paid license.
// Contact: soumyadebnath1619@gmail.com | +91 7031648617

export interface CorpusStats {
  totalDocuments: number;
  totalTerms: number;
  termFrequencies: Record<string, number>;
}

export interface QueryOutcomePrediction {
  query: string;
  termEntropy: number;
  selectivity: number;
  predictedRecallRisk: 'low' | 'moderate' | 'high';
  termsAnalyzed: number;
}

export interface SystemDesignConsequence {
  documentCount: number;
  avgDocLengthBytes: number;
  estimatedIndexMemoryBytes: number;
  scalingFactor: number;
}

/**
 * Predicts search query outcomes using statistical term entropy and document selectivity models.
 */
export function predictQueryOutcome(stats: CorpusStats, query: string): QueryOutcomePrediction {
  if (!stats || typeof stats.totalDocuments !== 'number' || typeof stats.totalTerms !== 'number') {
    throw new TypeError('Invalid corpus statistics: totalDocuments and totalTerms must be numbers');
  }
  if (stats.totalDocuments < 0 || stats.totalTerms < 0) {
    throw new TypeError('Invalid corpus statistics: totals cannot be negative');
  }

  const normalized = (query || '').trim().toLowerCase();
  if (!normalized) {
    return {
      query: '',
      termEntropy: 0,
      selectivity: 0,
      predictedRecallRisk: 'high',
      termsAnalyzed: 0,
    };
  }

  const terms = normalized.split(/\s+/).filter(Boolean);
  if (stats.totalTerms === 0 || stats.totalDocuments === 0) {
    return {
      query: normalized,
      termEntropy: 0,
      selectivity: 0,
      predictedRecallRisk: 'high',
      termsAnalyzed: terms.length,
    };
  }

  let totalEntropy = 0;
  let selectivityProduct = 1;

  for (const term of terms) {
    const freq = (stats.termFrequencies && stats.termFrequencies[term]) || 0;
    const p = freq > 0 ? freq / stats.totalTerms : 1e-9;
    totalEntropy += -p * Math.log2(p);

    const docFraction = Math.min(1, Math.max(0, freq / stats.totalDocuments));
    selectivityProduct *= (docFraction > 0 ? docFraction : (1 / (stats.totalDocuments * 10)));
  }

  const selectivity = Math.min(1, Math.max(0, selectivityProduct));
  let predictedRecallRisk: 'low' | 'moderate' | 'high';
  if (selectivity > 0.4) {
    predictedRecallRisk = 'high';
  } else if (selectivity < 0.0005) {
    predictedRecallRisk = 'high';
  } else if (selectivity >= 0.01 && selectivity <= 0.25) {
    predictedRecallRisk = 'low';
  } else {
    predictedRecallRisk = 'moderate';
  }

  return {
    query: normalized,
    termEntropy: Number(totalEntropy.toFixed(4)),
    selectivity: Number(selectivity.toFixed(6)),
    predictedRecallRisk,
    termsAnalyzed: terms.length,
  };
}

/**
 * Calculates mathematical consequences of corpus scale on client-side memory footprint and index performance.
 */
export function analyzeSystemConsequence(documentCount: number, avgDocBytes: number): SystemDesignConsequence {
  if (typeof documentCount !== 'number' || typeof avgDocBytes !== 'number') {
    throw new TypeError('Invalid document parameters: numbers required');
  }
  if (documentCount <= 0 || avgDocBytes <= 0) {
    throw new TypeError('Invalid document parameters: documentCount and avgDocBytes must be strictly positive');
  }

  const rawCorpusBytes = documentCount * avgDocBytes;
  const indexOverheadFactor = 1.35;
  const fixedPerDocOverhead = 32;
  const estimatedIndexMemoryBytes = Math.round(rawCorpusBytes * indexOverheadFactor + (documentCount * fixedPerDocOverhead));
  const scalingFactor = Number((estimatedIndexMemoryBytes / (10000 * avgDocBytes * indexOverheadFactor)).toFixed(4));

  return {
    documentCount,
    avgDocLengthBytes: avgDocBytes,
    estimatedIndexMemoryBytes,
    scalingFactor,
  };
}
