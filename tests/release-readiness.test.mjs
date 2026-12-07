import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GhostSearch, ReleaseReadinessError, BAD_DECISION_INPUTS,
  parseExplicitQuantity, evaluateReleaseReadiness, measureInvalidBudgetRefusals,
} from '../dist/index.mjs';

const corpus = [
  { id: 'doc-1', title: 'Preventive Care Schedule', content: 'annual screening blood pressure lipid panel wellness check' },
  { id: 'doc-2', title: 'Telehealth Triage Guide', content: 'primary care video consultation after hours clinical routing' },
];
const queries = [
  { id: 'q-screening', query: 'Preventive Care', expectedIds: ['doc-1'] },
  { id: 'q-triage', query: 'Telehealth Triage', expectedIds: ['doc-2'] },
];
const makeCandidate = (id, fuzzy) => ({
  id, title: `Strategy ${id}`, estimatedCorpusMemory: '4mb',
  createRunner() { const gs = new GhostSearch({ fields: ['title', 'content'], fuzzy }); gs.addDocuments(corpus); return gs; },
});

describe('release-readiness', () => {
  test('normal case compares candidates with explicit units and confirms 10/10 bad-input refusal', () => {
    const report = evaluateReleaseReadiness(
      [makeCandidate('strict', false), makeCandidate('fuzzy-1', 1)],
      queries,
      { maxP95Latency: '50ms', maxCorpusMemory: '16mb', minRecall: '90pct', abortAfter: '250ms' },
      { iterations: 2 }
    );
    assert.equal(report.verdict, 'SHIP');
    assert.ok(report.selectedCandidateId !== null);
    assert.deepEqual(report.unitSummary, { latencyUnit: 'ms', memoryUnit: 'mb', ratioUnit: 'ratio' });
    const m = measureInvalidBudgetRefusals();
    assert.equal(BAD_DECISION_INPUTS.length, 10);
    assert.equal(m.refused, 10);
    assert.equal(m.accepted, 0);
  });

  test('empty input rejects empty candidates or queries', () => {
    assert.throws(() => evaluateReleaseReadiness([], queries, { maxP95Latency: '25ms', minRecall: '0.8ratio' }),
      (e) => e instanceof ReleaseReadinessError && e.code === 'EMPTY_INPUT');
    assert.throws(() => evaluateReleaseReadiness([makeCandidate('a', false)], [], { maxP95Latency: '25ms', minRecall: '0.8ratio' }),
      (e) => e instanceof ReleaseReadinessError && e.code === 'EMPTY_INPUT');
  });

  test('malformed input refuses unit-less, bare numeric, wrong-unit, and out-of-range ratios', () => {
    assert.throws(() => parseExplicitQuantity('25', 'latency'), (e) => e instanceof ReleaseReadinessError && e.code === 'MISSING_UNIT');
    assert.throws(() => parseExplicitQuantity(25, 'latency'), (e) => e instanceof ReleaseReadinessError && e.code === 'MISSING_UNIT');
    assert.throws(() => parseExplicitQuantity('25mb', 'latency'), (e) => e instanceof ReleaseReadinessError && e.code === 'INVALID_UNIT');
    assert.throws(() => parseExplicitQuantity('110pct', 'ratio'), (e) => e instanceof ReleaseReadinessError && e.code === 'MALFORMED_INPUT');
    assert.throws(() => evaluateReleaseReadiness([makeCandidate('dup', false), makeCandidate('dup', true)], queries,
      { maxP95Latency: '20ms', minRecall: '80pct' }), (e) => e instanceof ReleaseReadinessError && e.code === 'MALFORMED_INPUT');
  });

  test('boundary values pass exact SLA equality and trigger HOLD on 0.1ms breach', () => {
    let t = 0;
    const exactRunner = {
      id: 'boundary', title: 'Boundary', estimatedCorpusMemory: '8mb',
      createRunner: () => ({ search: () => ({ hits: [{ id: 'doc-1', document: corpus[0], score: 1 }], totalHits: 1, queryTimeMs: 10 }) }),
    };
    const passTimes = [0, 10, 0, 10];
    const ship = evaluateReleaseReadiness([exactRunner], [{ id: 'q1', query: 'Preventive', expectedIds: ['doc-1'] }],
      { maxP95Latency: '10ms', maxCorpusMemory: '8mb', minRecall: '100pct' }, { iterations: 2, now: () => passTimes[t++] });
    assert.equal(ship.verdict, 'SHIP');
    t = 0;
    const failTimes = [0, 10.1, 0, 10.1];
    const hold = evaluateReleaseReadiness([exactRunner], [{ id: 'q1', query: 'Preventive', expectedIds: ['doc-1'] }],
      { maxP95Latency: '10ms', maxCorpusMemory: '8mb', minRecall: '100pct' }, { iterations: 2, now: () => failTimes[t++] });
    assert.equal(hold.verdict, 'HOLD');
    assert.ok(hold.candidates[0].risks.some((r) => /latency/i.test(r)));
  });

  test('dependency failure surfaces runner crashes, invalid runners, and abortAfter timeouts', () => {
    const crash = { id: 'crash', title: 'Crash', createRunner: () => ({ search() { throw new Error('corrupted shard'); } }) };
    assert.throws(() => evaluateReleaseReadiness([crash], queries, { maxP95Latency: '50ms', minRecall: '50pct' }),
      (e) => e instanceof ReleaseReadinessError && e.code === 'DEPENDENCY_FAILURE' && /corrupted shard/i.test(e.message));
    const nil = { id: 'nil', title: 'Nil', createRunner: () => null };
    assert.throws(() => evaluateReleaseReadiness([nil], queries, { maxP95Latency: '50ms', minRecall: '50pct' }),
      (e) => e instanceof ReleaseReadinessError && e.code === 'DEPENDENCY_FAILURE');
    let tick = 0;
    assert.throws(() => evaluateReleaseReadiness([makeCandidate('slow', false)], queries,
      { maxP95Latency: '50ms', minRecall: '50pct', abortAfter: '20ms' }, { iterations: 1, now: () => (tick++ === 0 ? 100 : 145) }),
      (e) => e instanceof ReleaseReadinessError && e.code === 'TIMEOUT');
  });

  test('property invariants: check count conservation, finite bounds, and compliant selection priority hold', () => {
    const missAll = { id: 'miss', title: 'Miss', estimatedCorpusMemory: '1mb', createRunner: () => ({ search: () => ({ hits: [], totalHits: 0, queryTimeMs: 0.1 }) }) };
    const report = evaluateReleaseReadiness([missAll, makeCandidate('compliant', false)], queries,
      { maxP95Latency: '100ms', maxCorpusMemory: '16mb', minRecall: '1ratio' }, { iterations: 2 });
    assert.equal(report.selectedCandidateId, 'compliant');
    for (const c of report.candidates) {
      assert.equal(c.passedChecks + c.failedChecks, c.totalChecks);
      assert.equal(c.risks.length, c.failedChecks);
      assert.ok(c.p50Ms <= c.p95Ms);
      assert.ok(Number.isFinite(c.recallRatio) && c.recallRatio >= 0 && c.recallRatio <= 1);
      assert.ok(Number.isFinite(c.corpusMemoryMb) && c.corpusMemoryMb >= 0);
    }
  });
});
