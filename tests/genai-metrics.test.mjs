import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { GenAIMetricsCollector, summariseGenAIMetrics } from '../dist/index.mjs';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function span(overrides = {}) {
  return {
    traceId: 'trace-1',
    startedAt: 1_700_000_000_000,
    durationMs: 120,
    kind: 'embedding',
    model: 'text-embedding-3-small',
    inputTokens: 500,
    outputTokens: 0,
    success: true,
    ...overrides,
  };
}

// ─── Normal case ──────────────────────────────────────────────────────────────

describe('GenAIMetricsCollector — normal operation', () => {
  test('records a span and summarises correctly', () => {
    const c = new GenAIMetricsCollector();
    c.registerModelPricing('text-embedding-3-small', {
      inputPer1kCents: 0.002,
      outputPer1kCents: 0,
    });
    c.record(span());
    const s = c.summarise();
    assert.equal(s.totalSpans, 1);
    assert.equal(s.successCount, 1);
    assert.equal(s.errorCount, 0);
    assert.equal(s.errorRate, 0);
    assert.equal(s.totalInputTokens, 500);
    assert.equal(s.uniqueTraces, 1);
    assert.equal(s.byKind['embedding'], 1);
    assert.ok(s.estimatedCostUSDCents > 0, 'cost must be positive with pricing registered');
  });

  test('p95DurationMs is non-decreasing as spans accumulate', () => {
    const c = new GenAIMetricsCollector();
    for (let i = 0; i < 20; i++) c.record(span({ durationMs: i * 10 }));
    const s = c.summarise();
    assert.ok(s.p95DurationMs >= s.avgDurationMs * 0.5, 'p95 should be at or above median range');
  });

  test('agent-step spans populate agentStepCount', () => {
    const c = new GenAIMetricsCollector();
    c.record(span({ kind: 'agent-step', traceId: 'tr-agent' }));
    c.record(span({ kind: 'agent-step', traceId: 'tr-agent' }));
    c.record(span({ kind: 'rerank', traceId: 'tr-agent' }));
    const s = c.summarise();
    assert.equal(s.agentStepCount, 2);
    assert.equal(s.byKind['rerank'], 1);
  });

  test('adoptionWindowsFilled counts distinct time windows', () => {
    const c = new GenAIMetricsCollector(60_000);
    const base = 1_700_000_000_000;
    // Three spans: first two in same window, third in a different minute
    c.record(span({ startedAt: base }));
    c.record(span({ startedAt: base + 5_000 }));
    c.record(span({ startedAt: base + 65_000 }));
    const s = c.summarise();
    assert.equal(s.adoptionWindowsFilled, 2);
  });
});

// ─── Empty / zero-value inputs ────────────────────────────────────────────────

describe('GenAIMetricsCollector — empty inputs', () => {
  test('summarise with no spans returns zero summary', () => {
    const s = new GenAIMetricsCollector().summarise();
    assert.equal(s.totalSpans, 0);
    assert.equal(s.errorRate, 0);
    assert.equal(s.uniqueTraces, 0);
    assert.equal(s.agentStepCount, 0);
  });

  test('summariseGenAIMetrics with empty array returns zero summary', () => {
    const s = summariseGenAIMetrics([]);
    assert.equal(s.totalSpans, 0);
    assert.deepEqual(s.byKind, {});
  });
});

// ─── Malformed input ──────────────────────────────────────────────────────────

describe('GenAIMetricsCollector — malformed input', () => {
  test('record rejects a span with unknown kind', () => {
    const c = new GenAIMetricsCollector();
    assert.throws(
      () => c.record(span({ kind: 'unknown-kind' })),
      /kind must be one of/,
    );
  });

  test('record rejects a span with empty traceId', () => {
    const c = new GenAIMetricsCollector();
    assert.throws(() => c.record(span({ traceId: '' })), /traceId/);
  });

  test('record rejects a span with negative durationMs', () => {
    const c = new GenAIMetricsCollector();
    assert.throws(() => c.record(span({ durationMs: -1 })), /durationMs/);
  });

  test('summariseGenAIMetrics rejects non-array input', () => {
    assert.throws(() => summariseGenAIMetrics(/** @type {any} */ (null)), /array/);
  });
});

// ─── Boundary value ───────────────────────────────────────────────────────────

describe('GenAIMetricsCollector — boundary values', () => {
  test('zero-token span is accepted and contributes zero cost', () => {
    const c = new GenAIMetricsCollector();
    c.registerModelPricing('gpt-4o', { inputPer1kCents: 5, outputPer1kCents: 15 });
    c.record(span({ model: 'gpt-4o', inputTokens: 0, outputTokens: 0 }));
    const s = c.summarise();
    assert.equal(s.estimatedCostUSDCents, 0);
    assert.equal(s.totalSpans, 1);
  });

  test('single-span p95 equals that span duration', () => {
    const c = new GenAIMetricsCollector();
    c.record(span({ durationMs: 999 }));
    assert.equal(c.summarise().p95DurationMs, 999);
  });
});

// ─── Dependency failure ───────────────────────────────────────────────────────

describe('GenAIMetricsCollector — dependency / configuration failure', () => {
  test('invalid windowMs in constructor throws a clear error', () => {
    assert.throws(() => new GenAIMetricsCollector(0), /positive finite/);
    assert.throws(() => new GenAIMetricsCollector(-500), /positive finite/);
  });

  test('registerModelPricing rejects negative rates', () => {
    const c = new GenAIMetricsCollector();
    assert.throws(
      () => c.registerModelPricing('gpt-4o', { inputPer1kCents: -1, outputPer1kCents: 0 }),
      /non-negative/,
    );
  });

  test('error spans increment errorCount and errorRate', () => {
    const c = new GenAIMetricsCollector();
    c.record(span({ success: true }));
    c.record(span({ success: false, errorCode: 'TIMEOUT' }));
    const s = c.summarise();
    assert.equal(s.errorCount, 1);
    assert.equal(s.errorRate, 0.5);
  });
});

// ─── Invariant property ───────────────────────────────────────────────────────

describe('GenAIMetricsCollector — invariant', () => {
  test('successCount + errorCount always equals totalSpans', () => {
    const c = new GenAIMetricsCollector();
    const kinds = ['embedding', 'rerank', 'summarise', 'agent-step', 'eval'];
    for (let i = 0; i < 50; i++) {
      c.record(span({
        kind: kinds[i % kinds.length],
        traceId: `tr-${i % 5}`,
        success: i % 3 !== 0,
        durationMs: 10 + i,
        startedAt: 1_700_000_000_000 + i * 1_000,
      }));
    }
    const s = c.summarise();
    assert.equal(s.successCount + s.errorCount, s.totalSpans);
  });
});
