import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { predictQueryOutcome, analyzeSystemConsequence } from '../dist/index.mjs';

const mockCorpusStats = {
  totalDocuments: 1000,
  totalTerms: 50000,
  termFrequencies: {
    search: 1200,
    engine: 800,
    client: 450,
    offline: 150,
    rareterm: 5,
  },
};

describe('Statistical Outcome & Consequence Predictor', () => {
  test('predictQueryOutcome normal calculation across multi-term query', () => {
    const outcome = predictQueryOutcome(mockCorpusStats, 'client offline');
    assert.equal(outcome.query, 'client offline');
    assert.equal(outcome.termsAnalyzed, 2);
    assert.ok(outcome.termEntropy > 0, 'entropy should be positive');
    assert.ok(outcome.selectivity > 0 && outcome.selectivity <= 1, 'selectivity should be bounded in (0, 1]');
    assert.equal(outcome.predictedRecallRisk, 'low');
  });

  test('predictQueryOutcome handles empty query string with zero selectivity', () => {
    const outcome = predictQueryOutcome(mockCorpusStats, '   ');
    assert.equal(outcome.query, '');
    assert.equal(outcome.termsAnalyzed, 0);
    assert.equal(outcome.termEntropy, 0);
    assert.equal(outcome.selectivity, 0);
    assert.equal(outcome.predictedRecallRisk, 'high');
  });

  test('predictQueryOutcome throws error on invalid negative corpus stats', () => {
    assert.throws(
      () => predictQueryOutcome({ totalDocuments: -10, totalTerms: 100, termFrequencies: {} }, 'test'),
      /Invalid corpus statistics: totals cannot be negative/
    );
  });

  test('predictQueryOutcome handles boundary single character token', () => {
    const outcome = predictQueryOutcome(mockCorpusStats, 'a');
    assert.equal(outcome.termsAnalyzed, 1);
    assert.ok(outcome.selectivity >= 0, 'boundary single char must have valid selectivity');
  });

  test('predictQueryOutcome handles missing unknown term in vocabulary gracefully', () => {
    const outcome = predictQueryOutcome(mockCorpusStats, 'search nonexistingtermxyz');
    assert.equal(outcome.termsAnalyzed, 2);
    assert.ok(outcome.selectivity < 0.05, 'unknown term should drop selectivity');
    assert.equal(outcome.predictedRecallRisk, 'high');
  });

  test('analyzeSystemConsequence throws error on zero or negative document count', () => {
    assert.throws(
      () => analyzeSystemConsequence(0, 1024),
      /Invalid document parameters: documentCount and avgDocBytes must be strictly positive/
    );
    assert.throws(
      () => analyzeSystemConsequence(-50, 1024),
      /Invalid document parameters: documentCount and avgDocBytes must be strictly positive/
    );
  });

  test('invariant selectivity coefficient remains bounded strictly between zero and one', () => {
    const broadOutcome = predictQueryOutcome(mockCorpusStats, 'search');
    assert.ok(broadOutcome.selectivity >= 0 && broadOutcome.selectivity <= 1);

    const consequence = analyzeSystemConsequence(5000, 2048);
    assert.ok(consequence.estimatedIndexMemoryBytes > 5000 * 2048);
    assert.ok(consequence.scalingFactor > 0);
  });
});
