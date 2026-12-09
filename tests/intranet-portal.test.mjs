import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IntranetPortalIndex,
  IntranetPortalError,
  validateIntranetRecord,
  measureIntranetGuardrailSuite,
} from '../dist/index.mjs';

const NOW = 1_700_000_000_000;
const employeePrincipal = { sub: 'emp-42', roles: ['employee', 'ops_lead'], ssoProvider: 'okta', issuedAtMs: NOW };

const sampleRecords = [
  { id: 'dir-1', kind: 'directory', title: 'Alice Tan Fleet Operations Lead', body: 'field dispatch singapore hub', allowedRoles: ['employee'], updatedAtMs: NOW },
  { id: 'doc-1', kind: 'knowledge_doc', title: 'Fleet Lockout Procedure', body: 'isolation checklist field maintenance', allowedRoles: ['employee'], updatedAtMs: NOW },
  { id: 'app-1', kind: 'approval_request', title: 'Substation Site Access', body: 'shift approval dispatch request', allowedRoles: ['ops_lead'], workflowStatus: 'pending_approval', updatedAtMs: NOW },
  { id: 'onb-1', kind: 'onboarding_flow', title: 'Field Operator Onboarding', body: 'badge sso safety induction', allowedRoles: ['employee'], workflowStatus: 'open', updatedAtMs: NOW },
  { id: 'sec-1', kind: 'approval_request', title: 'Executive Payroll Approval', body: 'restricted executive grant', allowedRoles: ['finance_admin'], workflowStatus: 'pending_approval', updatedAtMs: NOW },
];

describe('intranet-portal-index', () => {
  test('normal case indexes portal workflows, filters by SSO role, and handles 12/12 fault cases', async () => {
    const portal = new IntranetPortalIndex({ staleAfterMs: 60_000, maxQueueSize: 16, now: () => NOW });
    const ingested = portal.ingestRecords(sampleRecords, 'okta-hr');
    assert.equal(ingested.ingested, 5);
    const res = portal.query('Approval', employeePrincipal, 'approval_request');
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0].id, 'app-1');
    assert.equal(res.blockedCount, 1);
    assert.equal(res.pendingApprovals, 1);
    const bench = await measureIntranetGuardrailSuite();
    assert.equal(bench.totalCases, 12);
    assert.equal(bench.beforeHandled, 0);
    assert.equal(bench.afterHandled, 12);
  });

  test('empty input rejects empty query, empty batch, and empty principal roles', () => {
    const portal = new IntranetPortalIndex({ now: () => NOW });
    assert.throws(() => portal.ingestRecords([]), (e) => e instanceof IntranetPortalError && e.code === 'EMPTY_INPUT');
    assert.throws(() => portal.query('   ', employeePrincipal), (e) => e instanceof IntranetPortalError && e.code === 'EMPTY_INPUT');
    assert.throws(
      () => portal.query('Fleet', { sub: 'u-1', roles: [], ssoProvider: 'okta', issuedAtMs: NOW }),
      (e) => e instanceof IntranetPortalError && e.code === 'EMPTY_INPUT'
    );
  });

  test('malformed input rejects invalid record kinds, missing IDs, and negative stale bounds', () => {
    assert.throws(() => validateIntranetRecord(null), (e) => e instanceof IntranetPortalError && e.code === 'MALFORMED_INPUT');
    assert.throws(
      () => validateIntranetRecord({ id: 'x', kind: 'unknown', title: 't', body: 'b', allowedRoles: ['employee'], updatedAtMs: NOW }),
      (e) => e instanceof IntranetPortalError && e.code === 'MALFORMED_INPUT'
    );
    assert.throws(() => new IntranetPortalIndex({ staleAfterMs: 0 }), (e) => e instanceof IntranetPortalError && e.code === 'MALFORMED_INPUT');
  });

  test('boundary values enforce exact staleAfterMs cutoff and maxQueueSize cap', async () => {
    const portal = new IntranetPortalIndex({ staleAfterMs: 10_000, maxQueueSize: 2, now: () => NOW });
    const exactOk = await portal.syncFromConnector('hr', () => ({ source: 'hr', syncedAtMs: NOW - 10_000, records: [sampleRecords[0]] }));
    assert.equal(exactOk.alerts.length, 0);
    const staleHit = await portal.syncFromConnector('hr', () => ({ source: 'hr', syncedAtMs: NOW - 10_001, records: [sampleRecords[1]] }));
    assert.equal(staleHit.alerts[0].code, 'STALE_SYNC');
    assert.equal(portal.queueLength(), 2);
    assert.throws(() => portal.ingestRecords([sampleRecords[2]]), (e) => e instanceof IntranetPortalError && e.code === 'QUEUE_FULL');
    assert.equal(portal.queueLength(), 2);
  });

  test('dependency failure catches failing SSO/HR connectors and timeout stalls without corrupting state', async () => {
    const portal = new IntranetPortalIndex({ now: () => NOW });
    portal.ingestRecords([sampleRecords[0]], 'seed');
    await assert.rejects(
      () => portal.syncFromConnector('okta', () => { throw new Error('SSO endpoint 503'); }),
      (e) => e instanceof IntranetPortalError && e.code === 'CONNECTOR_FAILURE' && /SSO endpoint 503/.test(e.message)
    );
    await assert.rejects(
      () => portal.syncFromConnector('slow-erp', () => new Promise((resolve) => setTimeout(() => resolve({ source: 'slow-erp', syncedAtMs: NOW, records: [] }), 80)), 10),
      (e) => e instanceof IntranetPortalError && e.code === 'TIMEOUT'
    );
    assert.equal(portal.query('Alice', employeePrincipal).hits.length, 1);
  });

  test('property invariants: unauthorized records never leak and queue length never exceeds maxQueueSize', () => {
    const portal = new IntranetPortalIndex({ maxQueueSize: 10, now: () => NOW });
    portal.ingestRecords(sampleRecords, 'sync');
    for (const roles of [['intern'], ['employee'], ['ops_lead'], ['finance_admin']]) {
      const principal = { sub: 'u-prop', roles, ssoProvider: 'saml', issuedAtMs: NOW };
      for (const term of ['Fleet', 'Approval', 'Executive', 'Onboarding', 'Alice']) {
        const res = portal.query(term, principal);
        for (const hit of res.hits) {
          assert.ok(hit.allowedRoles.some((r) => roles.includes(r)), `Unauthorized hit ${hit.id} leaked to roles ${roles.join(',')}`);
        }
      }
    }
    assert.ok(portal.queueLength() <= 10);
  });
});
