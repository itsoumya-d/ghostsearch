import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyCitations,
  buildGroundedContext,
  formatGuardSummary,
  measureCitationGuardEval,
  CitationGuardError,
} from '../dist/index.mjs';

const docs = [
  { id: 's1', title: 'Satellite', content: 'Runway cleared at 12.5 km visibility.', tenantId: 'org-a', modality: 'satellite', clearanceLevel: 1, tags: ['curated'] },
  { id: 'a1', title: 'Audio', content: 'Response latency stayed at 42 ms.', tenantId: 'org-a', modality: 'audio', clearanceLevel: 2, tags: ['curated'] },
  { id: 'b1', title: 'Other Tenant', content: 'Confidential forecast 400 usd.', tenantId: 'org-b', modality: 'text', clearanceLevel: 1, tags: ['curated'] },
];

const policy = { tenantId: 'org-a', maxClearanceLevel: 2, requiredTags: ['curated'], allowedModalities: ['satellite', 'audio', 'text'] };

describe('citation-guard', () => {
  test('normal case verifies grounded multimodal claims and builds scoped context', () => {
    const report = verifyCitations(docs, [
      { claimId: 'c1', sourceId: 's1', quote: '12.5 km visibility', metricValue: '12.5 km' },
      { claimId: 'c2', sourceId: 'a1', quote: 'stayed at 42 ms', metricValue: '42 ms' },
    ], policy);
    assert.equal(report.verifiedCount, 2);
    assert.equal(report.rejectedCount, 0);
    assert.equal(report.groundingRate, 1);

    const ctx = buildGroundedContext(docs, policy, 500);
    assert.deepEqual(ctx.includedIds, ['s1', 'a1']);
    assert.deepEqual(ctx.excludedIds, ['b1']);
    assert.ok(!ctx.context.includes('Confidential'));
    assert.ok(formatGuardSummary(report).includes('Verified: 2 (100.0%)'));
  });

  test('empty input throws on empty claims and flags missing sources when documents are empty', () => {
    assert.throws(
      () => verifyCitations(docs, [], policy),
      (err) => err instanceof CitationGuardError && /non-empty array/i.test(err.message),
    );
    const report = verifyCitations([], [{ claimId: 'c1', sourceId: 's1', quote: 'anything' }], policy);
    assert.equal(report.verifiedCount, 0);
    assert.equal(report.verdicts[0].code, 'MISSING_SOURCE');
  });

  test('malformed inputs and duplicate document IDs throw CitationGuardError', () => {
    assert.throws(
      () => verifyCitations([docs[0], docs[0]], [{ claimId: 'c1', sourceId: 's1', quote: 'runway' }], policy),
      (err) => err instanceof CitationGuardError && /Duplicate document id/i.test(err.message),
    );
    assert.throws(
      () => verifyCitations(docs, [{ claimId: ' ', sourceId: 's1', quote: 'runway' }], policy),
      (err) => err instanceof CitationGuardError && /non-empty claimId/i.test(err.message),
    );
    assert.throws(
      () => verifyCitations(docs, [{ claimId: 'c1', sourceId: 's1', quote: 'runway' }], { tenantId: '' }),
      (err) => err instanceof CitationGuardError && /tenantId/i.test(err.message),
    );
    assert.throws(
      () => buildGroundedContext(docs, policy, -1),
      (err) => err instanceof CitationGuardError && /non-negative integer/i.test(err.message),
    );
  });

  test('boundary values enforce exact clearance, maxChars, normalized quote, and explicit unit', () => {
    const exactFit = `[s1 | satellite] Satellite: Runway cleared at 12.5 km visibility.`.length;
    const ctx = buildGroundedContext([docs[0]], policy, exactFit);
    assert.equal(ctx.charCount, exactFit);
    assert.deepEqual(ctx.includedIds, ['s1']);
    assert.equal(buildGroundedContext([docs[0]], policy, exactFit - 1).includedIds.length, 0);

    const report = verifyCitations(docs, [
      { claimId: 'eq-clearance', sourceId: 'a1', quote: '  RESPONSE   latency   stayed at 42 ms. ', metricValue: '42 ms' },
      { claimId: 'unitless', sourceId: 'a1', quote: '42 ms', metricValue: 42, requireUnit: true },
    ], policy);
    assert.equal(report.verdicts[0].verified, true);
    assert.equal(report.verdicts[1].code, 'MISSING_UNIT');
  });

  test('dependency failures: sourceLoader exception and timeout raise clear CitationGuardError', () => {
    assert.throws(
      () => verifyCitations([], [{ claimId: 'c1', sourceId: 'remote-9', quote: 'data' }], policy, {
        sourceLoader: () => { throw new Error('storage offline'); },
      }),
      (err) => err instanceof CitationGuardError && /remote-9.*storage offline/i.test(err.message),
    );
    let tick = 0;
    assert.throws(
      () => verifyCitations(docs, [{ claimId: 'slow', sourceId: 's1', quote: '12.5 km' }], policy, {
        timeoutMs: 50,
        now: () => (tick++ === 0 ? 100 : 200),
      }),
      (err) => err instanceof CitationGuardError && /timed out/i.test(err.message),
    );
  });

  test('property: verdict counts conserve and grounded context never leaks foreign tenants', () => {
    const mixed = [
      { claimId: 'p1', sourceId: 's1', quote: '12.5 km' },
      { claimId: 'p2', sourceId: 'b1', quote: '400 usd' },
      { claimId: 'p3', sourceId: 's1', quote: 'not present' },
      { claimId: 'p4', sourceId: 'missing', quote: 'ghost' },
    ];
    const report = verifyCitations(docs, mixed, policy);
    assert.equal(report.verifiedCount + report.rejectedCount, report.totalClaims);
    assert.ok(report.groundingRate >= 0 && report.groundingRate <= 1);
    assert.equal(report.blockedLeakCount, 1);
    assert.equal(report.ungroundedQuoteCount, 1);

    const ctx = buildGroundedContext(docs, policy, 1000);
    const seen = new Set([...ctx.includedIds, ...ctx.excludedIds]);
    assert.equal(ctx.includedIds.length + ctx.excludedIds.length, docs.length);
    assert.equal(seen.size, docs.length);
    assert.ok(ctx.includedIds.every((id) => docs.find((d) => d.id === id).tenantId === policy.tenantId));
  });

  test('fixed 12-case eval rejects 8/8 invalid claims and retains 4/4 valid claims', () => {
    const res = measureCitationGuardEval();
    assert.equal(res.baselineCaught, 0);
    assert.equal(res.guardedCaught, 8);
    assert.equal(res.totalBad, 8);
    assert.equal(res.validRetained, 4);
    assert.equal(res.totalValid, 4);
  });
});
