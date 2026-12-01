import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  verifySearchResult,
  repairSearchResult,
  VerifyRepairLoop,
  DEFAULT_RUBRIC
} from '../dist/index.mjs';

function validResult() {
  return {
    hits: [
      { id: 'doc-1', document: { title: 'First Post' }, score: 0.95 },
      { id: 'doc-2', document: { title: 'Second Post' }, score: 0.82 }
    ],
    totalHits: 2,
    queryTimeMs: 1.4
  };
}

describe('verifySearchResult — scoring & validation', () => {
  test('testVerifyValidResult: pristine result achieves score 100 and passes', () => {
    const res = validResult();
    const report = verifySearchResult(res);
    assert.equal(report.score, 100);
    assert.equal(report.passed, true);
    assert.equal(report.failedChecks.length, 0);
    assert.equal(report.passedChecks.length, DEFAULT_RUBRIC.checks.length);
  });

  test('scores 0 on null or non-object result', () => {
    const report = verifySearchResult(null);
    assert.equal(report.score, 0);
    assert.equal(report.passed, false);
    assert.equal(report.passedChecks.length, 0);
  });

  test('flags missing hits array, invalid totalHits, and negative queryTime', () => {
    const broken = {
      hits: 'not an array',
      totalHits: -5,
      queryTimeMs: -10
    };
    const report = verifySearchResult(broken);
    assert.ok(report.score < DEFAULT_RUBRIC.passThreshold);
    assert.ok(report.failedChecks.includes('hits_array'));
    assert.ok(report.failedChecks.includes('total_hits_count'));
    assert.ok(report.failedChecks.includes('query_time_positive'));
  });

  test('flags out-of-bounds hit scores and missing ids', () => {
    const broken = {
      hits: [
        { id: '', document: { title: 'No ID' }, score: 1.5 },
        { id: 'doc-2', document: { title: 'Negative Score' }, score: -0.2 }
      ],
      totalHits: 2,
      queryTimeMs: 2
    };
    const report = verifySearchResult(broken);
    assert.ok(report.failedChecks.includes('hit_id_present'));
    assert.ok(report.failedChecks.includes('hit_score_bounded'));
  });
});

describe('repairSearchResult — mechanical repairs & ledger', () => {
  test('testRepairMissingTotalHits: mechanically repairs missing totalHits and negative queryTimeMs to pass', () => {
    const broken = {
      hits: [
        { id: 'doc-1', document: { title: 'Doc One' }, score: 0.8 },
        { id: 'doc-2', document: { title: 'Doc Two' }, score: 0.7 }
      ],
      totalHits: undefined,
      queryTimeMs: -5
    };

    const repair = repairSearchResult(broken);
    assert.equal(repair.passed, true);
    assert.equal(repair.repairedResult.totalHits, 2);
    assert.equal(repair.repairedResult.queryTimeMs, 0);
    assert.ok(repair.rounds >= 1);
    assert.ok(repair.ledger.length >= 1);

    const firstRound = repair.ledger[0];
    assert.ok(firstRound.repairedChecks.includes('total_hits_count'));
    assert.ok(firstRound.repairedChecks.includes('query_time_positive'));
    assert.equal(firstRound.finalScore, 100);
  });

  test('testRepairHitScoresOutOfBounds: clamps hit scores > 1.0 and < 0.0 into bounds', () => {
    const broken = {
      hits: [
        { id: 'doc-1', document: { title: 'Doc One' }, score: 1.85 },
        { id: 'doc-2', document: { title: 'Doc Two' }, score: -0.5 }
      ],
      totalHits: 2,
      queryTimeMs: 1.2
    };

    const repair = repairSearchResult(broken);
    assert.equal(repair.passed, true);
    assert.equal(repair.repairedResult.hits[0].score, 1.0);
    assert.equal(repair.repairedResult.hits[1].score, 0.0);
    assert.equal(repair.ledger[0].finalScore, 100);
  });

  test('testUnrepairableMissingDocument: reports non-mechanical fault for human without guessing', () => {
    const nonMechanicalFault = {
      hits: [
        { id: 'doc-1', document: null, score: 0.9 },
        { id: 'doc-2', document: undefined, score: 0.8 }
      ],
      totalHits: 2,
      queryTimeMs: 1.5
    };

    const repair = repairSearchResult(nonMechanicalFault);
    // Non-mechanical document loss cannot be passed without guessing
    assert.equal(repair.passed, false);
    assert.ok(repair.unresolvableIssues.length >= 1);
    assert.ok(
      repair.unresolvableIssues.some(msg => msg.includes('missing document payload')),
      'must explicitly report missing document payload'
    );
    // Verify document was left null/undefined, NOT invented
    assert.equal(repair.repairedResult.hits[0].document, null);
  });

  test('testMaxThreeRoundsLedger: enforces maximum 3 rounds and logs every round', () => {
    const unfixable = {
      hits: [
        { id: '', document: null, score: 999 }
      ],
      totalHits: 'invalid',
      queryTimeMs: -100
    };

    const repair = repairSearchResult(unfixable, DEFAULT_RUBRIC, 3);
    assert.ok(repair.rounds <= 3);
    assert.equal(repair.ledger.length, repair.rounds);
    for (let r = 0; r < repair.ledger.length; r++) {
      assert.equal(repair.ledger[r].round, r + 1);
      assert.ok(typeof repair.ledger[r].timestamp === 'string');
    }
  });

  test('testOriginalObjectImmutability: does not mutate the original input object', () => {
    const original = {
      hits: [
        { id: 'd1', document: { title: 'T1' }, score: 5.0 }
      ],
      totalHits: -1,
      queryTimeMs: -10
    };
    const copy = JSON.parse(JSON.stringify(original));
    repairSearchResult(original);
    assert.deepEqual(original, copy);
  });
});

describe('VerifyRepairLoop class orchestrator', () => {
  test('maintains audit ledger in JSONL format', () => {
    const loop = new VerifyRepairLoop();
    const broken = {
      hits: [{ id: '1', document: { a: 1 }, score: 1.2 }],
      totalHits: 1,
      queryTimeMs: 1
    };

    const res = loop.repair(broken);
    assert.equal(res.passed, true);
    const ledger = loop.getAuditLedger();
    assert.ok(ledger.length >= 1);

    const parsed = JSON.parse(ledger[0]);
    assert.equal(parsed.round, 1);
    assert.equal(parsed.finalScore, 100);

    loop.clearAuditLedger();
    assert.equal(loop.getAuditLedger().length, 0);
  });
});
