import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DocumentWorkflowEngine,
  JUDGED_WORKFLOW_QUERIES,
  WorkflowGroundingError,
  evaluateWorkflowGrounding,
} from '../dist/index.mjs';

const DOCS = [
  { id: 'doc-1', title: 'Vendor MSA Addendum', content: 'Change of control requires 30 days written notice before assignment.' },
  { id: 'doc-2', title: 'Property Lease', content: 'Commercial lease termination requires 90 days notice and escrow reconciliation.' },
  { id: 'doc-3', title: 'Cyber Policy', content: 'Data breach notifications must dispatch within 72 hours of awareness.' },
];

describe('DocumentWorkflowEngine — cited document workflows', () => {
  test('1. Normal case: executes cited workflow, anchors snippets, and computes hashes', async () => {
    const engine = new DocumentWorkflowEngine();
    const res = await engine.execute(DOCS, {
      workflowId: 'wf-diligence',
      idempotencyKey: 'run-1',
      steps: [
        { stepId: 'coc', query: 'change of control notice', confidenceThreshold: 0.4, timeoutMs: 250 },
        { stepId: 'breach', query: 'breach 72 hours', confidenceThreshold: 0.4, timeoutMs: 250 },
      ],
    });
    assert.equal(res.status, 'COMPLETED');
    assert.equal(res.replayed, false);
    assert.equal(res.stepsEvaluated, 2);
    assert.equal(res.rowsApproved, 2);
    assert.equal(res.stepResults[0].citations[0].docId, 'doc-1');
    assert.ok(res.stepResults[0].citations[0].evidenceHash.length >= 8);
  });

  test('2. Empty input: rejects empty docs, empty steps, or blank workflow/idempotency keys', async () => {
    const engine = new DocumentWorkflowEngine();
    await assert.rejects(
      () => engine.execute([], { workflowId: 'wf', idempotencyKey: 'k1', steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 100 }] }),
      WorkflowGroundingError,
    );
    await assert.rejects(
      () => engine.execute(DOCS, { workflowId: 'wf', idempotencyKey: 'k1', steps: [] }),
      WorkflowGroundingError,
    );
    await assert.rejects(
      () => engine.execute(DOCS, { workflowId: 'wf', idempotencyKey: '  ', steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 100 }] }),
      WorkflowGroundingError,
    );
  });

  test('3. Malformed input: rejects out-of-range threshold, non-positive timeout, or empty query', async () => {
    const engine = new DocumentWorkflowEngine();
    await assert.rejects(
      () => engine.execute(DOCS, { workflowId: 'wf', idempotencyKey: 'k2', steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 1.5, timeoutMs: 100 }] }),
      WorkflowGroundingError,
    );
    await assert.rejects(
      () => engine.execute(DOCS, { workflowId: 'wf', idempotencyKey: 'k3', steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 0 }] }),
      WorkflowGroundingError,
    );
  });

  test('4. Boundary value: confidence === threshold passes while below-threshold routes to NEEDS_APPROVAL', async () => {
    const engine = new DocumentWorkflowEngine();
    const passAtBoundary = await engine.execute(DOCS, {
      workflowId: 'wf-bound',
      idempotencyKey: 'bound-pass',
      steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 200 }],
    }, async () => ({ confidence: 0.5, summary: 'matched' }));
    assert.equal(passAtBoundary.stepResults[0].status, 'APPROVED');

    const failBelowBoundary = await engine.execute(DOCS, {
      workflowId: 'wf-bound',
      idempotencyKey: 'bound-hold',
      steps: [{ stepId: 's1', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 200 }],
    }, async () => ({ confidence: 0.49, summary: 'uncertain' }));
    assert.equal(failBelowBoundary.status, 'NEEDS_REVIEW');
    assert.equal(failBelowBoundary.stepResults[0].status, 'NEEDS_APPROVAL');
    assert.equal(failBelowBoundary.rowsEscalated, 1);
  });

  test('5. Dependency failure: step extractor timeout isolates failure cleanly without hanging', async () => {
    const engine = new DocumentWorkflowEngine();
    const res = await engine.execute(DOCS, {
      workflowId: 'wf-timeout',
      idempotencyKey: 'timeout-1',
      steps: [{ stepId: 'slow', query: 'notice', confidenceThreshold: 0.5, timeoutMs: 25 }],
    }, () => new Promise((resolve) => setTimeout(() => resolve({ confidence: 0.9 }), 200)));
    assert.equal(res.status, 'FAILED');
    assert.equal(res.stepResults[0].status, 'FAILED');
    assert.match(res.stepResults[0].error || '', /timed out/i);
  });

  test('6. Property invariants: idempotent replay matches original & 12-query judged recall beats baseline', async () => {
    const engine = new DocumentWorkflowEngine();
    const wf = {
      workflowId: 'wf-idem',
      idempotencyKey: 'idem-42',
      steps: [{ stepId: 's1', query: 'escrow reconciliation', confidenceThreshold: 0.3, timeoutMs: 200 }],
    };
    const first = await engine.execute(DOCS, wf);
    const second = await engine.execute(DOCS, wf);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.deepEqual(second.stepResults, first.stepResults);
    assert.equal(first.rowsApproved + first.rowsEscalated, first.stepsEvaluated);

    const evalSummary = await evaluateWorkflowGrounding(JUDGED_WORKFLOW_QUERIES);
    assert.equal(evalSummary.totalQueries, 12);
    assert.ok(evalSummary.ghostsearchRecallAt3 > evalSummary.baselineRecallAt3, `expected GhostSearch (${evalSummary.ghostsearchRecallAt3}) > baseline (${evalSummary.baselineRecallAt3})`);
    assert.equal(evalSummary.ghostsearchRecallAt3, 1);
  });
});
