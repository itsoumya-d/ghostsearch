import { GhostSearch } from './ghost-search';
import type { GhostDocument } from './types';

export class WorkflowGroundingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowGroundingError';
  }
}

export interface WorkflowDocument extends GhostDocument {
  id: string;
  title: string;
  content: string;
}

export interface WorkflowStepSpec {
  stepId: string;
  query: string;
  confidenceThreshold: number;
  timeoutMs: number;
  requiresHumanApproval?: boolean;
}

export interface WorkflowRunSpec {
  workflowId: string;
  idempotencyKey: string;
  steps: WorkflowStepSpec[];
}

export interface GroundedCitation {
  docId: string;
  score: number;
  snippet: string;
  evidenceHash: string;
}

export type StepExtractor = (
  step: WorkflowStepSpec,
  citations: GroundedCitation[],
) => Promise<{ confidence: number; summary?: string }>;

export interface StepOutcome {
  stepId: string;
  status: 'APPROVED' | 'NEEDS_APPROVAL' | 'UNMATCHED' | 'FAILED';
  citations: GroundedCitation[];
  confidence: number;
  summary?: string;
  error?: string;
}

export interface WorkflowRunResult {
  workflowId: string;
  idempotencyKey: string;
  status: 'COMPLETED' | 'NEEDS_REVIEW' | 'FAILED';
  replayed: boolean;
  stepsEvaluated: number;
  rowsApproved: number;
  rowsEscalated: number;
  stepResults: StepOutcome[];
}

export interface JudgedWorkflowQuery {
  query: string;
  expectedDocId: string;
}

export const JUDGED_WORKFLOW_QUERIES: JudgedWorkflowQuery[] = [
  { query: 'change of control notice', expectedDocId: 'doc-1' },
  { query: 'written notice assignment', expectedDocId: 'doc-1' },
  { query: 'escrow reconciliation', expectedDocId: 'doc-2' },
  { query: 'lease termination 90 days', expectedDocId: 'doc-2' },
  { query: 'breach 72 hours', expectedDocId: 'doc-3' },
  { query: 'data breach awareness', expectedDocId: 'doc-3' },
  { query: 'subprocessor privacy approval', expectedDocId: 'doc-4' },
  { query: 'audit logs annual retention', expectedDocId: 'doc-5' },
  { query: 'disaster recovery failover rto', expectedDocId: 'doc-6' },
  { query: 'sanctions screening export control', expectedDocId: 'doc-7' },
  { query: 'invoice payment net 30', expectedDocId: 'doc-8' },
  { query: 'encryption aes-256 tls key', expectedDocId: 'doc-9' },
];

const EVAL_DOCS: WorkflowDocument[] = [
  { id: 'doc-1', title: 'Vendor MSA Addendum', content: 'Change of control requires 30 days written notice before assignment.' },
  { id: 'doc-2', title: 'Property Lease', content: 'Commercial lease termination requires 90 days notice and escrow reconciliation.' },
  { id: 'doc-3', title: 'Cyber Policy', content: 'Data breach notifications must dispatch within 72 hours of awareness.' },
  { id: 'doc-4', title: 'DPA Schedule', content: 'Customer must authorize subprocessor privacy updates via advance approval notice.' },
  { id: 'doc-5', title: 'SOC2 Controls', content: 'Immutable audit logs maintain annual retention across seven fiscal years.' },
  { id: 'doc-6', title: 'Continuity Plan', content: 'Disaster recovery failover meets a 15-minute RTO across active availability zones.' },
  { id: 'doc-7', title: 'Trade Compliance', content: 'Export control sanctions screening validates counterparties prior to onboarding.' },
  { id: 'doc-8', title: 'Billing Terms', content: 'Undisputed invoice payment settles net 30 from receipt date.' },
  { id: 'doc-9', title: 'Crypto Standard', content: 'Data encryption enforces AES-256 at rest and TLS 1.3 key rotation.' },
];

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildSnippet(doc: WorkflowDocument, query: string): string {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = doc.content.toLowerCase();
  const idx = tokens.reduce((best, tok) => {
    const pos = lower.indexOf(tok);
    return pos !== -1 && (best === -1 || pos < best) ? pos : best;
  }, -1);
  if (idx === -1) return doc.content.slice(0, 120);
  const start = Math.max(0, idx - 24);
  return doc.content.slice(start, start + 140);
}

async function runWithTimeout<T>(fn: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new WorkflowGroundingError(`step timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class DocumentWorkflowEngine {
  private readonly completed = new Map<string, WorkflowRunResult>();

  async execute(docs: WorkflowDocument[], spec: WorkflowRunSpec, extractor?: StepExtractor): Promise<WorkflowRunResult> {
    if (!Array.isArray(docs) || docs.length === 0) throw new WorkflowGroundingError('docs must be a non-empty array');
    if (!spec || typeof spec.workflowId !== 'string' || !spec.workflowId.trim()) throw new WorkflowGroundingError('workflowId is required');
    if (typeof spec.idempotencyKey !== 'string' || !spec.idempotencyKey.trim()) throw new WorkflowGroundingError('idempotencyKey is required');
    if (!Array.isArray(spec.steps) || spec.steps.length === 0) throw new WorkflowGroundingError('steps must be a non-empty array');

    const cacheKey = `${spec.workflowId}::${spec.idempotencyKey}`;
    const existing = this.completed.get(cacheKey);
    if (existing) return { ...existing, replayed: true };

    for (const s of spec.steps) {
      if (!s.stepId?.trim() || !s.query?.trim()) throw new WorkflowGroundingError('every step requires stepId and query');
      if (typeof s.confidenceThreshold !== 'number' || !Number.isFinite(s.confidenceThreshold) || s.confidenceThreshold < 0 || s.confidenceThreshold > 1) {
        throw new WorkflowGroundingError(`invalid confidenceThreshold for step ${s.stepId}`);
      }
      if (typeof s.timeoutMs !== 'number' || !Number.isFinite(s.timeoutMs) || s.timeoutMs <= 0) {
        throw new WorkflowGroundingError(`timeoutMs must be > 0 for step ${s.stepId}`);
      }
    }

    const index = new GhostSearch<WorkflowDocument>({ fields: ['title', 'content'] });
    index.addDocuments(docs);

    const stepResults: StepOutcome[] = [];
    let rowsApproved = 0;
    let rowsEscalated = 0;
    let hasFailure = false;

    for (const step of spec.steps) {
      const searchRes = index.search(step.query, { limit: 3 });
      const citations: GroundedCitation[] = searchRes.hits.map((h) => {
        const snippet = buildSnippet(h.document, step.query);
        return { docId: h.document.id, score: h.score, snippet, evidenceHash: fnv1aHex(`${h.document.id}|${snippet}`) };
      });
      if (citations.length === 0) {
        rowsEscalated++;
        stepResults.push({ stepId: step.stepId, status: 'UNMATCHED', citations: [], confidence: 0 });
        continue;
      }
      try {
        const qTerms = step.query.toLowerCase().split(/\s+/).filter(Boolean);
        const topDoc = docs.find((d) => d.id === citations[0].docId);
        const hay = `${topDoc?.title ?? ''} ${topDoc?.content ?? ''}`.toLowerCase();
        const termRecall = qTerms.filter((t) => hay.includes(t)).length / Math.max(1, qTerms.length);
        const defaultConfidence = Number(Math.min(1, Math.max(citations[0].score, termRecall)).toFixed(4));
        const extracted = extractor
          ? await runWithTimeout(() => extractor(step, citations), step.timeoutMs)
          : { confidence: defaultConfidence, summary: citations[0].snippet };
        const needsReview = step.requiresHumanApproval || extracted.confidence < step.confidenceThreshold;
        if (needsReview) rowsEscalated++;
        else rowsApproved++;
        stepResults.push({
          stepId: step.stepId,
          status: needsReview ? 'NEEDS_APPROVAL' : 'APPROVED',
          citations,
          confidence: extracted.confidence,
          summary: extracted.summary,
        });
      } catch (err) {
        hasFailure = true;
        rowsEscalated++;
        stepResults.push({
          stepId: step.stepId,
          status: 'FAILED',
          citations,
          confidence: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const result: WorkflowRunResult = {
      workflowId: spec.workflowId,
      idempotencyKey: spec.idempotencyKey,
      status: hasFailure ? 'FAILED' : rowsEscalated > 0 ? 'NEEDS_REVIEW' : 'COMPLETED',
      replayed: false,
      stepsEvaluated: spec.steps.length,
      rowsApproved,
      rowsEscalated,
      stepResults,
    };
    this.completed.set(cacheKey, result);
    return result;
  }
}

export async function evaluateWorkflowGrounding(queries: JudgedWorkflowQuery[] = JUDGED_WORKFLOW_QUERIES) {
  const index = new GhostSearch<WorkflowDocument>({ fields: ['title', 'content'] });
  index.addDocuments(EVAL_DOCS);

  let baselineHits = 0;
  let ghostHits = 0;
  for (const q of queries) {
    const tokens = q.query.toLowerCase().split(/\s+/).filter(Boolean);
    const titleMatched = EVAL_DOCS.filter((d) => tokens.some((t) => d.title.toLowerCase().includes(t))).slice(0, 3);
    if (titleMatched.some((d) => d.id === q.expectedDocId)) baselineHits++;
    const gs = index.search(q.query, { limit: 3 });
    if (gs.hits.some((h) => h.document.id === q.expectedDocId)) ghostHits++;
  }
  return {
    totalQueries: queries.length,
    baselineHits,
    ghostHits,
    baselineRecallAt3: Number((baselineHits / queries.length).toFixed(4)),
    ghostsearchRecallAt3: Number((ghostHits / queries.length).toFixed(4)),
  };
}
