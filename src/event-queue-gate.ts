/**
 * Deterministic indexing event-queue, dead-letter, and webhook health gate
 * for incremental full-text search index synchronization (browser & Node safe).
 */

export type IndexEventAction = 'upsert' | 'delete';

export interface IndexSyncEvent {
  eventId: string;
  action: IndexEventAction;
  documentId: string;
  endpointUrl: string;
  actorRole: string;
  attempt: number;
  ageSeconds: number;
  auditLogged: boolean;
  payload?: { title: string; content: string };
}

export interface EventQueueLimits {
  maxAttempts: number;
  maxAgeSeconds: number;
  maxQueueDepth: number;
  allowedRoles: readonly string[];
}

export interface EventGateDecision {
  eventId: string;
  documentId: string;
  status: 'processed' | 'deduplicated' | 'dead_lettered';
  reason: string | null;
}

export interface EventQueueBatchReport {
  eventsIn: number;
  processed: number;
  deduplicated: number;
  deadLettered: number;
  conservationOk: boolean;
  decisions: EventGateDecision[];
}

export class EventQueueError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'EventQueueError';
  }
}

export class EventQueueDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventQueueDependencyError';
  }
}

export const DEFAULT_EVENT_QUEUE_LIMITS: EventQueueLimits = {
  maxAttempts: 3,
  maxAgeSeconds: 300,
  maxQueueDepth: 500,
  allowedRoles: ['indexer', 'admin', 'service'],
};

function validateEvent(event: IndexSyncEvent, limits: EventQueueLimits): string | null {
  if (!event || typeof event !== 'object') {
    throw new EventQueueError('MALFORMED_EVENT', 'Event entry must be a non-null object');
  }
  const eventId = typeof event.eventId === 'string' ? event.eventId.trim() : '';
  const documentId = typeof event.documentId === 'string' ? event.documentId.trim() : '';
  if (!eventId || !documentId) {
    throw new EventQueueError('MALFORMED_EVENT', 'Each event requires non-empty eventId and documentId');
  }
  if (event.action !== 'upsert' && event.action !== 'delete') {
    throw new EventQueueError('MALFORMED_EVENT', `Event ${eventId}: invalid action '${String(event.action)}'`);
  }
  if (!Number.isInteger(event.attempt) || event.attempt < 1) {
    throw new EventQueueError('MALFORMED_EVENT', `Event ${eventId}: attempt must be an integer >= 1`);
  }
  if (typeof event.ageSeconds !== 'number' || !Number.isFinite(event.ageSeconds) || event.ageSeconds < 0) {
    throw new EventQueueError('MALFORMED_EVENT', `Event ${eventId}: ageSeconds must be a non-negative finite number`);
  }

  if (!event.endpointUrl || !event.endpointUrl.startsWith('https://')) {
    return 'insecure_endpoint_requires_https';
  }
  if (!limits.allowedRoles.includes(event.actorRole)) {
    return `unauthorized_role:${event.actorRole || 'empty'}`;
  }
  if (!event.auditLogged) {
    return 'missing_audit_log';
  }
  if (event.attempt > limits.maxAttempts) {
    return `retry_limit_exceeded:${event.attempt}>${limits.maxAttempts}`;
  }
  if (event.ageSeconds > limits.maxAgeSeconds) {
    return `stale_event_age:${event.ageSeconds}>${limits.maxAgeSeconds}`;
  }
  if (event.action === 'upsert') {
    const title = event.payload?.title?.trim() ?? '';
    const content = event.payload?.content?.trim() ?? '';
    if (!title || !content) {
      return 'missing_upsert_payload';
    }
  }
  return null;
}

/**
 * Evaluate a batch of indexing sync events, enforcing idempotency, RBAC, TLS,
 * audit logging, retry bounds, and queue-depth ceilings before invoking `dispatch`.
 */
export function evaluateEventQueueBatch(
  events: readonly IndexSyncEvent[],
  options: {
    limits?: Partial<EventQueueLimits>;
    dispatch?: (event: IndexSyncEvent) => void;
  } = {},
): EventQueueBatchReport {
  if (!Array.isArray(events) || events.length === 0) {
    throw new EventQueueError('EMPTY_BATCH', 'Event batch must be a non-empty array');
  }
  const limits: EventQueueLimits = { ...DEFAULT_EVENT_QUEUE_LIMITS, ...options.limits };
  if (events.length > limits.maxQueueDepth) {
    throw new EventQueueError(
      'QUEUE_OVERFLOW',
      `Batch size ${events.length} exceeds maxQueueDepth ${limits.maxQueueDepth}`,
    );
  }

  const seenIds = new Set<string>();
  const decisions: EventGateDecision[] = [];
  let processed = 0;
  let deduplicated = 0;
  let deadLettered = 0;

  for (const event of events) {
    const rejection = validateEvent(event, limits);
    const id = event.eventId.trim();
    const docId = event.documentId.trim();

    if (seenIds.has(id)) {
      deduplicated += 1;
      decisions.push({ eventId: id, documentId: docId, status: 'deduplicated', reason: 'duplicate_event_id' });
      continue;
    }
    seenIds.add(id);

    if (rejection !== null) {
      deadLettered += 1;
      decisions.push({ eventId: id, documentId: docId, status: 'dead_lettered', reason: rejection });
      continue;
    }

    if (options.dispatch) {
      try {
        options.dispatch(event);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new EventQueueDependencyError(`Event sink failed for ${id}: ${msg}`);
      }
    }

    processed += 1;
    decisions.push({ eventId: id, documentId: docId, status: 'processed', reason: null });
  }

  const eventsIn = events.length;
  return {
    eventsIn,
    processed,
    deduplicated,
    deadLettered,
    conservationOk: eventsIn === processed + deduplicated + deadLettered,
    decisions,
  };
}

export function measureEventQueueGateSuite(): {
  totalCases: number;
  baselineMatched: number;
  gatedMatched: number;
} {
  const base: IndexSyncEvent = {
    eventId: 'evt-1',
    action: 'upsert',
    documentId: 'doc-1',
    endpointUrl: 'https://search.internal.example/hook',
    actorRole: 'indexer',
    attempt: 1,
    ageSeconds: 12,
    auditLogged: true,
    payload: { title: 'Runbook', content: 'Queue recovery procedure' },
  };
  const cases: Array<{ event: IndexSyncEvent; expected: EventGateDecision['status'] }> = [
    { event: base, expected: 'processed' },
    { event: { ...base, eventId: 'evt-2', action: 'delete', payload: undefined }, expected: 'processed' },
    { event: { ...base, eventId: 'evt-3', endpointUrl: 'http://search.internal.example/hook' }, expected: 'dead_lettered' },
    { event: { ...base, eventId: 'evt-4', actorRole: 'guest' }, expected: 'dead_lettered' },
    { event: { ...base, eventId: 'evt-5', auditLogged: false }, expected: 'dead_lettered' },
    { event: { ...base, eventId: 'evt-6', attempt: 4 }, expected: 'dead_lettered' },
    { event: { ...base, eventId: 'evt-7', ageSeconds: 900 }, expected: 'dead_lettered' },
    { event: { ...base, eventId: 'evt-8', payload: { title: '', content: '' } }, expected: 'dead_lettered' },
  ];

  // Naive accept-all baseline marks every event as processed
  const baselineMatched = cases.filter((c) => c.expected === 'processed').length;
  const report = evaluateEventQueueBatch(cases.map((c) => c.event));
  const gatedMatched = cases.filter((c, i) => report.decisions[i].status === c.expected).length;
  return { totalCases: cases.length, baselineMatched, gatedMatched };
}
