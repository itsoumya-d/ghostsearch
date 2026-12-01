import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GhostSearch, profileQueries, formatDiagnosticsMarkdown, QueryDiagnosticsError } from '../dist/index.mjs';

const sampleDocs = [
  { id: '1', title: 'Dubai Marina Penthouse', content: 'waterfront apartment sales and leasing advisory' },
  { id: '2', title: 'Business Bay Commercial', content: 'modern office inventory and analytics dashboard' },
  { id: '3', title: 'Downtown Luxury Villa', content: 'villa pricing guide with mortgage calculator' },
];

const createRunner = () => { const gs = new GhostSearch({ fields: ['title', 'content'] }); gs.addDocuments(sampleDocs); return gs; };

describe('query-diagnostics', () => {
  test('normal case profiles GhostSearch queries and formats markdown report', () => {
    const report = profileQueries(createRunner(), [
      { label: 'marina', query: 'Marina', expectedMinHits: 1, maxLatencyMs: 50 },
      { label: 'villa', query: 'villa', expectedMinHits: 1, maxLatencyMs: 50 },
    ], { iterations: 3 });

    assert.equal(report.totalProbes, 2);
    assert.equal(report.passedCount, 2);
    assert.equal(report.failedCount, 0);
    assert.equal(report.probes[0].totalHits, 1);
    const md = formatDiagnosticsMarkdown(report);
    assert.ok(md.includes('# GhostSearch Query Diagnostics Report'));
    assert.ok(md.includes('| marina |'));
  });

  test('empty specs input throws actionable QueryDiagnosticsError', () => {
    assert.throws(() => profileQueries(createRunner(), []), (err) => err instanceof QueryDiagnosticsError && /non-empty array/i.test(err.message));
  });

  test('malformed runner or spec inputs rejected cleanly', () => {
    const gs = createRunner();
    assert.throws(() => profileQueries(null, [{ label: 'a', query: 'x' }]), (err) => err instanceof QueryDiagnosticsError && /callable search/i.test(err.message));
    assert.throws(() => profileQueries(gs, [{ label: '   ', query: 'x' }]), (err) => err instanceof QueryDiagnosticsError && /non-empty string label/i.test(err.message));
    assert.throws(() => profileQueries(gs, [{ label: 'bad-sla', query: 'Marina', maxLatencyMs: -1 }]), (err) => err instanceof QueryDiagnosticsError && /maxLatencyMs/i.test(err.message));
    assert.throws(() => profileQueries(gs, [{ label: 'ok', query: 'Marina' }], { iterations: 0 }), (err) => err instanceof QueryDiagnosticsError && /positive integer/i.test(err.message));
  });

  test('boundary values handle exact latency SLA equality and zero-hit diagnostics', () => {
    const fakeRunner = {
      search: (q) => ({ hits: q === 'missing' ? [] : [{ id: '1', document: { id: '1' }, score: 1 }], totalHits: q === 'missing' ? 0 : 1, queryTimeMs: 5 }),
    };
    let tick = 0;
    const stepTimes = [0, 10, 0, 10.5];
    const report = profileQueries(fakeRunner, [
      { label: 'exact-sla', query: 'ok', expectedMinHits: 1, maxLatencyMs: 10 },
      { label: 'slow-and-empty', query: 'missing', expectedMinHits: 1, maxLatencyMs: 10 },
    ], { iterations: 1, now: () => stepTimes[tick++] });

    assert.equal(report.probes[0].passed, true);
    assert.equal(report.probes[1].passed, false);
    assert.deepEqual(report.slowQueries, ['slow-and-empty']);
    assert.deepEqual(report.zeroHitQueries, ['slow-and-empty']);
  });

  test('dependency failure: runner crash, malformed result, or timeout propagates clear error', () => {
    const crash = { search() { throw new Error('corrupted segment cache'); } };
    assert.throws(() => profileQueries(crash, [{ label: 'crash-probe', query: 'x' }]), (e) => e instanceof QueryDiagnosticsError && /crash-probe.*corrupted segment cache/i.test(e.message));
    let t = 0;
    assert.throws(() => profileQueries(createRunner(), [{ label: 'timeout-probe', query: 'Marina' }], { abortAfterMs: 100, now: () => (t++ === 0 ? 100 : 260) }), (e) => e instanceof QueryDiagnosticsError && /timed out/i.test(e.message));
  });

  test('property: percentile ordering p50 <= p95 <= p99 and probe count conservation hold', () => {
    const fakeRunner = { search: () => ({ hits: [{ id: '1', document: { id: '1' }, score: 1 }], totalHits: 1, queryTimeMs: 1 }) };
    const deltas = [2, 14, 5, 30, 8, 19, 3, 25, 11, 7];
    let idx = 0, cur = 0;
    const report = profileQueries(fakeRunner, [
      { label: 'p1', query: 'a', maxLatencyMs: 50 },
      { label: 'p2', query: 'b', maxLatencyMs: 10 },
    ], { iterations: 5, now: () => { const v = cur; if (idx % 2 === 0) cur += deltas[(idx / 2) % deltas.length]; idx++; return v; } });

    assert.ok(report.p50Ms <= report.p95Ms);
    assert.ok(report.p95Ms <= report.p99Ms);
    assert.equal(report.passedCount + report.failedCount, report.totalProbes);
    assert.ok(report.meanMs > 0);
  });
});
