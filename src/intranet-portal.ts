// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.
// Contact: soumyadebnath1619@gmail.com

import { GhostSearch } from './ghost-search';
import type { GhostDocument } from './types';

export type IntranetRecordKind = 'directory' | 'knowledge_doc' | 'announcement' | 'approval_request' | 'onboarding_flow';
export type IntranetPortalErrorCode = 'EMPTY_INPUT' | 'MALFORMED_INPUT' | 'UNAUTHORIZED' | 'CONNECTOR_FAILURE' | 'TIMEOUT' | 'QUEUE_FULL';

export class IntranetPortalError extends Error {
  readonly code: IntranetPortalErrorCode;
  constructor(code: IntranetPortalErrorCode, message: string) {
    super(message);
    this.name = 'IntranetPortalError';
    this.code = code;
  }
}

export interface IntranetRecord extends GhostDocument {
  id: string;
  kind: IntranetRecordKind;
  title: string;
  body: string;
  department?: string;
  ownerId?: string;
  allowedRoles: string[];
  workflowStatus?: 'open' | 'pending_approval' | 'approved' | 'rejected' | 'completed';
  updatedAtMs: number;
}

export interface SsoPrincipal { sub: string; roles: string[]; ssoProvider: string; issuedAtMs: number; }
export interface IntranetPortalOptions { staleAfterMs?: number; maxQueueSize?: number; now?: () => number; }
export interface ConnectorSyncAlert { source: string; severity: 'warn' | 'critical'; code: 'STALE_SYNC' | 'FUTURE_CLOCK_SKEW' | 'SILENT_PAYLOAD'; message: string; }
export interface ConnectorSyncPayload { source: string; syncedAtMs: number; records: IntranetRecord[]; }
export interface IntranetQueryResult { hits: IntranetRecord[]; totalMatched: number; blockedCount: number; alerts: ConnectorSyncAlert[]; pendingApprovals: number; activeOnboarding: number; }

const VALID_KINDS: ReadonlySet<IntranetRecordKind> = new Set(['directory', 'knowledge_doc', 'announcement', 'approval_request', 'onboarding_flow']);

function nonEmptyStr(val: unknown, label: string, code: IntranetPortalErrorCode = 'MALFORMED_INPUT'): string {
  if (typeof val !== 'string' || !val.trim()) throw new IntranetPortalError(code, `${label} must be a non-empty string`);
  return val.trim();
}

function nonEmptyRoles(roles: unknown, label: string, code: IntranetPortalErrorCode): string[] {
  if (!Array.isArray(roles) || roles.length === 0 || roles.some((x) => typeof x !== 'string' || !x.trim())) {
    throw new IntranetPortalError(code, `${label} must be a non-empty string array`);
  }
  return roles.map((x) => (x as string).trim());
}

export function validateIntranetRecord(raw: unknown): IntranetRecord {
  if (!raw || typeof raw !== 'object') throw new IntranetPortalError('MALFORMED_INPUT', 'Intranet record must be an object');
  const r = raw as Record<string, unknown>;
  const id = nonEmptyStr(r.id, 'record.id');
  const title = nonEmptyStr(r.title, 'record.title');
  const body = nonEmptyStr(r.body, 'record.body');
  if (typeof r.kind !== 'string' || !VALID_KINDS.has(r.kind as IntranetRecordKind)) {
    throw new IntranetPortalError('MALFORMED_INPUT', `record.kind "${String(r.kind)}" is invalid`);
  }
  const allowedRoles = nonEmptyRoles(r.allowedRoles, 'record.allowedRoles', 'MALFORMED_INPUT');
  if (typeof r.updatedAtMs !== 'number' || !Number.isFinite(r.updatedAtMs) || r.updatedAtMs < 0) {
    throw new IntranetPortalError('MALFORMED_INPUT', 'record.updatedAtMs must be finite >= 0');
  }
  return { ...(r as unknown as IntranetRecord), id, kind: r.kind as IntranetRecordKind, title, body, allowedRoles };
}

export function validatePrincipal(raw: unknown): SsoPrincipal {
  if (!raw || typeof raw !== 'object') throw new IntranetPortalError('MALFORMED_INPUT', 'SSO principal must be an object');
  const p = raw as Record<string, unknown>;
  const sub = nonEmptyStr(p.sub, 'principal.sub', 'UNAUTHORIZED');
  const ssoProvider = nonEmptyStr(p.ssoProvider, 'principal.ssoProvider', 'UNAUTHORIZED');
  const roles = nonEmptyRoles(p.roles, 'principal.roles', 'EMPTY_INPUT');
  if (typeof p.issuedAtMs !== 'number' || !Number.isFinite(p.issuedAtMs) || p.issuedAtMs < 0) {
    throw new IntranetPortalError('MALFORMED_INPUT', 'principal.issuedAtMs must be finite >= 0');
  }
  return { sub, ssoProvider, roles, issuedAtMs: p.issuedAtMs };
}

/** RBAC-scoped intranet search and workflow sync index built over GhostSearch. */
export class IntranetPortalIndex {
  private readonly staleAfterMs: number;
  private readonly maxQueueSize: number;
  private readonly now: () => number;
  private searchEngine: GhostSearch<IntranetRecord>;
  private readonly records = new Map<string, IntranetRecord>();
  private readonly syncQueue: Array<{ source: string; recordId: string }> = [];
  private readonly alerts: ConnectorSyncAlert[] = [];

  constructor(options: IntranetPortalOptions = {}) {
    const staleAfterMs = options.staleAfterMs ?? 300_000;
    const maxQueueSize = options.maxQueueSize ?? 256;
    if (!Number.isFinite(staleAfterMs) || staleAfterMs <= 0) throw new IntranetPortalError('MALFORMED_INPUT', 'staleAfterMs must be positive');
    if (!Number.isInteger(maxQueueSize) || maxQueueSize <= 0) throw new IntranetPortalError('MALFORMED_INPUT', 'maxQueueSize must be a positive integer');
    this.staleAfterMs = staleAfterMs;
    this.maxQueueSize = maxQueueSize;
    this.now = options.now ?? (() => Date.now());
    this.searchEngine = new GhostSearch<IntranetRecord>({ fields: ['title', 'body', 'department', 'kind'] });
  }

  ingestRecords(rawRecords: unknown[], source = 'manual'): { ingested: number; alerts: ConnectorSyncAlert[] } {
    if (!Array.isArray(rawRecords) || rawRecords.length === 0) throw new IntranetPortalError('EMPTY_INPUT', 'rawRecords must be a non-empty array');
    if (this.syncQueue.length + rawRecords.length > this.maxQueueSize) {
      throw new IntranetPortalError('QUEUE_FULL', `Queue limit ${this.maxQueueSize} exceeded; drain sync queue first`);
    }
    const validated = rawRecords.map(validateIntranetRecord);
    for (const rec of validated) {
      this.records.set(rec.id, rec);
      this.syncQueue.push({ source, recordId: rec.id });
    }
    this.searchEngine.addDocuments(validated);
    return { ingested: validated.length, alerts: [...this.alerts] };
  }

  async syncFromConnector(source: string, fetcher: () => Promise<ConnectorSyncPayload> | ConnectorSyncPayload, timeoutMs = 5_000): Promise<{ ingested: number; alerts: ConnectorSyncAlert[] }> {
    nonEmptyStr(source, 'source');
    if (typeof fetcher !== 'function') throw new IntranetPortalError('CONNECTOR_FAILURE', 'Connector fetcher must be a function');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new IntranetPortalError('MALFORMED_INPUT', 'timeoutMs must be positive');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let payload: ConnectorSyncPayload;
    try {
      payload = await Promise.race([
        Promise.resolve().then(() => fetcher()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new IntranetPortalError('TIMEOUT', `Connector "${source}" timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } catch (err) {
      if (err instanceof IntranetPortalError) throw err;
      throw new IntranetPortalError('CONNECTOR_FAILURE', `Connector "${source}" failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.records) || typeof payload.syncedAtMs !== 'number' || !Number.isFinite(payload.syncedAtMs)) {
      throw new IntranetPortalError('CONNECTOR_FAILURE', `Connector "${source}" returned malformed sync payload`);
    }
    const localAlerts: ConnectorSyncAlert[] = [];
    if (payload.records.length === 0) localAlerts.push({ source, severity: 'warn', code: 'SILENT_PAYLOAD', message: `Connector "${source}" synced 0 records.` });
    const lagMs = this.now() - payload.syncedAtMs;
    if (lagMs > this.staleAfterMs) localAlerts.push({ source, severity: 'critical', code: 'STALE_SYNC', message: `Connector "${source}" stale (${lagMs}ms > ${this.staleAfterMs}ms).` });
    else if (-lagMs > this.staleAfterMs) localAlerts.push({ source, severity: 'warn', code: 'FUTURE_CLOCK_SKEW', message: `Connector "${source}" clock ahead by ${-lagMs}ms.` });
    this.alerts.push(...localAlerts);
    if (payload.records.length === 0) return { ingested: 0, alerts: localAlerts };
    return { ingested: this.ingestRecords(payload.records, source).ingested, alerts: localAlerts };
  }

  drainSyncQueue(): number { const n = this.syncQueue.length; this.syncQueue.length = 0; return n; }
  queueLength(): number { return this.syncQueue.length; }

  query(queryText: string, rawPrincipal: unknown, kindFilter?: IntranetRecordKind): IntranetQueryResult {
    const q = nonEmptyStr(queryText, 'queryText', 'EMPTY_INPUT');
    const principal = validatePrincipal(rawPrincipal);
    if (kindFilter !== undefined && !VALID_KINDS.has(kindFilter)) throw new IntranetPortalError('MALFORMED_INPUT', `kindFilter "${String(kindFilter)}" invalid`);
    const roleSet = new Set(principal.roles);
    const rawHits = this.searchEngine.search(q, { limit: Math.max(20, this.records.size) }).hits;
    const hits: IntranetRecord[] = [];
    let blockedCount = 0;
    for (const h of rawHits) {
      const rec = this.records.get(h.id) ?? h.document;
      if (kindFilter && rec.kind !== kindFilter) continue;
      if (rec.allowedRoles.some((r) => roleSet.has(r))) hits.push(rec);
      else blockedCount++;
    }
    return {
      hits, totalMatched: hits.length, blockedCount, alerts: [...this.alerts],
      pendingApprovals: hits.filter((r) => r.kind === 'approval_request' && r.workflowStatus === 'pending_approval').length,
      activeOnboarding: hits.filter((r) => r.kind === 'onboarding_flow' && r.workflowStatus === 'open').length,
    };
  }
}

/** Measures before (unguarded GhostSearch) vs after (IntranetPortalIndex) across 12 leak/stale/malformed cases. */
export async function measureIntranetGuardrailSuite(): Promise<{ totalCases: number; beforeHandled: number; afterHandled: number; leakBlocked: number; staleAndSilentCaught: number; malformedRejected: number; }> {
  const nowMs = 1_700_000_000_000;
  const fixture: IntranetRecord[] = [
    { id: 'app-1', kind: 'approval_request', title: 'Payroll Override Batch', body: 'executive compensation ledger', allowedRoles: ['finance_admin'], workflowStatus: 'pending_approval', updatedAtMs: nowMs },
    { id: 'onb-1', kind: 'onboarding_flow', title: 'Security Key Provisioning', body: 'root vault provisioning token', allowedRoles: ['sec_admin'], workflowStatus: 'open', updatedAtMs: nowMs },
    { id: 'ann-1', kind: 'announcement', title: 'Executive M&A Memo', body: 'confidential board briefing', allowedRoles: ['exec'], updatedAtMs: nowMs },
    { id: 'dir-1', kind: 'directory', title: 'On-Call Incident Roster', body: 'private pager escalation', allowedRoles: ['sre_lead'], updatedAtMs: nowMs },
  ];
  const unguarded = new GhostSearch<IntranetRecord>({ fields: ['title', 'body'] });
  unguarded.addDocuments(fixture);
  const queries = ['Payroll', 'Security', 'Executive', 'Roster'];
  const beforeHandled = queries.filter((q) => unguarded.search(q).hits.length === 0).length;
  const portal = new IntranetPortalIndex({ staleAfterMs: 60_000, maxQueueSize: 6, now: () => nowMs });
  portal.ingestRecords(fixture, 'hr-sync');
  const guest: SsoPrincipal = { sub: 'u-guest', roles: ['viewer'], ssoProvider: 'okta', issuedAtMs: nowMs };
  const leakBlocked = queries.filter((q) => { const r = portal.query(q, guest); return r.hits.length === 0 && r.blockedCount > 0; }).length;
  let staleAndSilentCaught = 0;
  if ((await portal.syncFromConnector('sso-dir', () => ({ source: 'sso-dir', syncedAtMs: nowMs, records: [] }))).alerts.some((a) => a.code === 'SILENT_PAYLOAD')) staleAndSilentCaught++;
  if ((await portal.syncFromConnector('hr-late', () => ({ source: 'hr-late', syncedAtMs: nowMs - 120_000, records: [] }))).alerts.some((a) => a.code === 'STALE_SYNC')) staleAndSilentCaught++;
  if ((await portal.syncFromConnector('ntp-skew', () => ({ source: 'ntp-skew', syncedAtMs: nowMs + 120_000, records: [] }))).alerts.some((a) => a.code === 'FUTURE_CLOCK_SKEW')) staleAndSilentCaught++;
  try { await portal.syncFromConnector('bad-feed', () => null as unknown as ConnectorSyncPayload); } catch (e) { if (e instanceof IntranetPortalError) staleAndSilentCaught++; }
  let malformedRejected = 0;
  for (const fn of [
    () => portal.ingestRecords([{ id: 'x', kind: 'bad_kind', title: 't', body: 'b', allowedRoles: ['viewer'], updatedAtMs: 1 }]),
    () => portal.ingestRecords([{ id: '', kind: 'directory', title: 't', body: 'b', allowedRoles: ['viewer'], updatedAtMs: 1 }]),
    () => portal.query('', guest),
    () => portal.ingestRecords([fixture[0], fixture[1], fixture[2]], 'overflow'),
  ]) { try { fn(); } catch (e) { if (e instanceof IntranetPortalError) malformedRejected++; } }
  return { totalCases: 12, beforeHandled, afterHandled: leakBlocked + staleAndSilentCaught + malformedRejected, leakBlocked, staleAndSilentCaught, malformedRejected };
}
