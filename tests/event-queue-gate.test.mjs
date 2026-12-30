import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EventQueueError,
  EventQueueDependencyError,
  evaluateEventQueueBatch,
  measureEventQueueGateSuite,
} from '../dist/index.mjs';

const validEvent = (overrides = {}) => ({
  eventId: 'evt-100',
  action: 'upsert',
  documentId: 'doc-100',
  endpointUrl: 'https://search.internal.example/webhook',
  actorRole: 'indexer',
  attempt: 1,
  ageSeconds: 10,
  auditLogged: true,
  payload: { title: 'Service Guide', content: 'API retry and alert rules' },
  ...overrides,
});

describe('event-queue-gate', () => {
  test('normal case processes valid events, deduplicates replays, and dead-letters violations', () => {
    const dispatched = [];
    const report = evaluateEventQueueBatch(
      [
        validEvent({ eventId: 'evt-1' }),
        validEvent({ eventId: 'evt-1' }),
        validEvent({ eventId: 'evt-2', endpointUrl: 'http://insecure.example/hook' }),
        validEvent({ eventId: 'evt-3', actorRole: 'viewer' }),
      ],
      { dispatch: (evt) => dispatched.push(evt.eventId) },
    );

    assert.equal(report.eventsIn, 4);
    assert.equal(report.processed, 1);
    assert.equal(report.deduplicated, 1);
    assert.equal(report.deadLettered, 2);
    assert.equal(report.conservationOk, true);
    assert.deepEqual(dispatched, ['evt-1']);
  });

  test('empty batch throws EventQueueError', () => {
    assert.throws(
      () => evaluateEventQueueBatch([]),
      (err) => err instanceof EventQueueError && err.code === 'EMPTY_BATCH',
    );
  });

  test('malformed event payload throws EventQueueError', () => {
    assert.throws(
      () => evaluateEventQueueBatch([validEvent({ action: 'drop_all' })]),
      (err) => err instanceof EventQueueError && err.code === 'MALFORMED_EVENT',
    );
    assert.throws(
      () => evaluateEventQueueBatch([validEvent({ attempt: 0 })]),
      (err) => err instanceof EventQueueError && err.code === 'MALFORMED_EVENT',
    );
  });

  test('boundary retry, age, and queue-depth ceilings behave exactly', () => {
    const edgePass = evaluateEventQueueBatch([validEvent({ attempt: 3, ageSeconds: 300 })]);
    assert.equal(edgePass.processed, 1);

    const edgeFail = evaluateEventQueueBatch([
      validEvent({ eventId: 'e-att', attempt: 4 }),
      validEvent({ eventId: 'e-age', ageSeconds: 301 }),
    ]);
    assert.equal(edgeFail.deadLettered, 2);

    assert.throws(
      () => evaluateEventQueueBatch([validEvent({ eventId: 'a' }), validEvent({ eventId: 'b' })], { limits: { maxQueueDepth: 1 } }),
      (err) => err instanceof EventQueueError && err.code === 'QUEUE_OVERFLOW',
    );
  });

  test('dispatch dependency failure surfaces clear EventQueueDependencyError', () => {
    assert.throws(
      () => evaluateEventQueueBatch([validEvent()], {
        dispatch: () => { throw new Error('downstream queue timeout'); },
      }),
      (err) => err instanceof EventQueueDependencyError && err.message.includes('downstream queue timeout'),
    );
  });

  test('property invariant: eventsIn always equals processed + deduplicated + deadLettered', () => {
    const batch = [
      validEvent({ eventId: 'p1' }),
      validEvent({ eventId: 'p1' }),
      validEvent({ eventId: 'p2', auditLogged: false }),
      validEvent({ eventId: 'p3', action: 'delete', payload: undefined }),
      validEvent({ eventId: 'p4', payload: { title: ' ', content: '' } }),
    ];
    const report = evaluateEventQueueBatch(batch);
    assert.equal(report.eventsIn, report.processed + report.deduplicated + report.deadLettered);
    assert.equal(report.conservationOk, true);
  });

  test('eval suite improves matching from 2/8 baseline to 8/8 gated', () => {
    const res = measureEventQueueGateSuite();
    assert.equal(res.totalCases, 8);
    assert.equal(res.baselineMatched, 2);
    assert.equal(res.gatedMatched, 8);
  });
});
