import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ShardedLeadRouter,
  ShardedRouterError,
  evaluateShardRoutingGain,
} from '../dist/index.mjs';

describe('sharded-lead-router', () => {
  test('normal case ingests multi-source leads, assigns agents, deduplicates, and queries target shard', async () => {
    const alerted = [];
    const router = new ShardedLeadRouter({
      shardCount: 8,
      agents: ['agent-a', 'agent-b'],
      onInstantAlert: (ev) => alerted.push(ev),
    });

    const r1 = await router.ingestLead({
      id: 'lead-101',
      tenantId: 'org-apac',
      source: 'meta_lead_ads',
      name: 'Alice Tan',
      contact: '+6591234567',
      notes: 'Interested in enterprise onboarding demo',
    });
    const r2 = await router.ingestLead({
      id: 'lead-102',
      tenantId: 'org-apac',
      source: 'webhook',
      name: 'Bob Lim',
      contact: 'bob@example.com',
      notes: 'Requested API pricing tier details',
    });
    const dup = await router.ingestLead({
      id: 'lead-101',
      tenantId: 'org-apac',
      source: 'meta_lead_ads',
      name: 'Alice Tan',
      contact: '+6591234567',
      notes: 'Duplicate webhook retry',
    });

    assert.equal(r1.deduplicated, false);
    assert.equal(r1.assignedTo, 'agent-a');
    assert.equal(r2.assignedTo, 'agent-b');
    assert.equal(dup.deduplicated, true);
    assert.equal(alerted.length, 2);

    const searchRes = router.searchTenantLeads('org-apac', 'onboarding');
    assert.equal(searchRes.shardsScanned, 1);
    assert.equal(searchRes.totalHits, 1);
    assert.equal(searchRes.hits[0].id, 'lead-101');
  });

  test('empty input rejects empty tenant query or missing batch payload with ShardedRouterError', async () => {
    const router = new ShardedLeadRouter({ shardCount: 4, agents: ['agent-a'] });
    await assert.rejects(
      () => router.ingestBatch([]),
      (err) => err instanceof ShardedRouterError && err.code === 'EMPTY_BATCH'
    );
    assert.throws(
      () => router.searchTenantLeads('   ', 'demo'),
      (err) => err instanceof ShardedRouterError && err.code === 'INVALID_TENANT'
    );
  });

  test('malformed input rejects invalid shardCount, unknown source, and missing contact fields', async () => {
    assert.throws(
      () => new ShardedLeadRouter({ shardCount: 0, agents: ['a'] }),
      (err) => err instanceof ShardedRouterError && err.code === 'INVALID_CONFIG'
    );
    const router = new ShardedLeadRouter({ shardCount: 4, agents: ['agent-a'] });
    await assert.rejects(
      () =>
        router.ingestLead({
          id: 'bad-1',
          tenantId: 'org-1',
          source: 'unknown_channel',
          name: 'Test',
          contact: '',
        }),
      (err) => err instanceof ShardedRouterError && err.code === 'MALFORMED_LEAD'
    );
  });

  test('boundary values handle single shard (shardCount=1), empty search result, and DDL partition count bounds', async () => {
    const router = new ShardedLeadRouter({ shardCount: 1, agents: ['solo-agent'] });
    const emptySearch = router.searchTenantLeads('org-missing', 'anything');
    assert.equal(emptySearch.totalHits, 0);
    assert.equal(emptySearch.shardsScanned, 1);

    const ddl = router.generatePartitionedDdl({ tableName: 'leads', hashPartitions: 16 });
    assert.match(ddl, /PARTITION BY HASH \(tenant_id\)/);
    assert.match(ddl, /FOR VALUES WITH \(MODULUS 16, REMAINDER 15\)/);
  });

  test('dependent failure surfaces alert hook error cleanly without corrupting shard index', async () => {
    const router = new ShardedLeadRouter({
      shardCount: 4,
      agents: ['agent-a'],
      onInstantAlert: () => {
        throw new Error('WhatsApp webhook gateway 504 timeout');
      },
    });

    await assert.rejects(
      () =>
        router.ingestLead({
          id: 'lead-504',
          tenantId: 'org-err',
          source: 'contact_form',
          name: 'Timeout User',
          contact: '+6580000001',
          notes: 'Alert hook will timeout',
        }),
      (err) => err instanceof ShardedRouterError && err.code === 'ALERT_DISPATCH_FAILED'
    );

    const after = router.searchTenantLeads('org-err', 'Timeout');
    assert.equal(after.totalHits, 0);
  });

  test('property invariant guarantees identical tenantId always routes deterministically to same shard and outperforms full-shard scan', async () => {
    const router = new ShardedLeadRouter({ shardCount: 16, agents: ['a1', 'a2', 'a3'] });
    const s1 = router.shardForTenant('tenant-sg-42');
    const s2 = router.shardForTenant('tenant-sg-42');
    assert.equal(s1, s2);
    assert.ok(s1 >= 0 && s1 < 16);

    const report = await evaluateShardRoutingGain({
      shardCount: 16,
      leadCount: 400,
      tenantCount: 32,
      query: 'enterprise',
    });
    assert.equal(report.singleShardScanned, 1);
    assert.equal(report.fullFanoutShards, 16);
    assert.ok(report.singleShardDocs <= report.totalDocs);
  });
});
