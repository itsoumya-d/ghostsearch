// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Dual-licensed: AGPL-3.0-or-later OR Commercial License.
// Contact: soumyadebnath1619@gmail.com

import { GhostSearch } from './ghost-search';
import type { GhostDocument } from './types';

export type LeadSourceChannel = 'meta_lead_ads' | 'webhook' | 'contact_form' | 'whatsapp' | 'api';

const VALID_SOURCES: ReadonlySet<LeadSourceChannel> = new Set([
  'meta_lead_ads',
  'webhook',
  'contact_form',
  'whatsapp',
  'api',
]);

export type ShardedRouterErrorCode =
  | 'INVALID_CONFIG'
  | 'EMPTY_BATCH'
  | 'MALFORMED_LEAD'
  | 'INVALID_TENANT'
  | 'ALERT_DISPATCH_FAILED';

export class ShardedRouterError extends Error {
  public readonly code: ShardedRouterErrorCode;

  constructor(code: ShardedRouterErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'ShardedRouterError';
    this.code = code;
  }
}

export interface LeadRecord extends GhostDocument {
  id: string;
  tenantId: string;
  source: LeadSourceChannel;
  name: string;
  contact: string;
  notes?: string;
}

export interface LeadAlertEvent {
  leadId: string;
  tenantId: string;
  source: LeadSourceChannel;
  shardIndex: number;
  assignedTo: string;
}

export interface ShardedLeadRouterOptions {
  shardCount?: number;
  agents?: string[];
  onInstantAlert?: (event: LeadAlertEvent) => void | Promise<void>;
}

export interface IngestLeadResult {
  leadId: string;
  shardIndex: number;
  assignedTo: string;
  deduplicated: boolean;
}

export interface ShardSearchResult {
  tenantId: string;
  shardIndex: number;
  shardsScanned: number;
  totalHits: number;
  queryTimeMs: number;
  hits: Array<LeadRecord & { assignedTo: string }>;
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export class ShardedLeadRouter {
  public readonly shardCount: number;
  private readonly agents: string[];
  private readonly onInstantAlert?: (event: LeadAlertEvent) => void | Promise<void>;
  private readonly shards: Array<GhostSearch<LeadRecord & { assignedTo: string }>>;
  private readonly seenKeys: Map<string, { shardIndex: number; assignedTo: string }> = new Map();
  private readonly shardDocCounts: number[];
  private rrCursor = 0;

  constructor(options: ShardedLeadRouterOptions = {}) {
    const shardCount = options.shardCount ?? 8;
    if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 1024) {
      throw new ShardedRouterError('INVALID_CONFIG', 'shardCount must be an integer between 1 and 1024.');
    }
    const agents = Array.isArray(options.agents) && options.agents.length > 0 ? [...options.agents] : ['default-agent'];
    for (const a of agents) {
      if (typeof a !== 'string' || !a.trim()) {
        throw new ShardedRouterError('INVALID_CONFIG', 'All agent identifiers must be non-empty strings.');
      }
    }
    if (options.onInstantAlert !== undefined && typeof options.onInstantAlert !== 'function') {
      throw new ShardedRouterError('INVALID_CONFIG', 'onInstantAlert must be a function when provided.');
    }

    this.shardCount = shardCount;
    this.agents = agents;
    this.onInstantAlert = options.onInstantAlert;
    this.shards = Array.from(
      { length: shardCount },
      () => new GhostSearch<LeadRecord & { assignedTo: string }>({ fields: ['name', 'contact', 'notes', 'source'] })
    );
    this.shardDocCounts = new Array(shardCount).fill(0);
  }

  /** Deterministically maps a tenant identifier onto its dedicated search shard. */
  shardForTenant(tenantId: string): number {
    if (typeof tenantId !== 'string' || !tenantId.trim()) {
      throw new ShardedRouterError('INVALID_TENANT', 'tenantId must be a non-empty string.');
    }
    return fnv1a32(tenantId.trim()) % this.shardCount;
  }

  /** Ingests and deduplicates a lead, triggers instant alert hook, and indexes on the tenant shard. */
  async ingestLead(lead: LeadRecord): Promise<IngestLeadResult> {
    if (!lead || typeof lead !== 'object') {
      throw new ShardedRouterError('MALFORMED_LEAD', 'Lead record must be a plain object.');
    }
    if (typeof lead.id !== 'string' || !lead.id.trim()) {
      throw new ShardedRouterError('MALFORMED_LEAD', 'Lead id must be a non-empty string.');
    }
    if (typeof lead.tenantId !== 'string' || !lead.tenantId.trim()) {
      throw new ShardedRouterError('MALFORMED_LEAD', 'Lead tenantId must be a non-empty string.');
    }
    if (!VALID_SOURCES.has(lead.source)) {
      throw new ShardedRouterError('MALFORMED_LEAD', `Unsupported lead source channel: ${String(lead.source)}`);
    }
    if (typeof lead.name !== 'string' || !lead.name.trim() || typeof lead.contact !== 'string' || !lead.contact.trim()) {
      throw new ShardedRouterError('MALFORMED_LEAD', 'Lead name and contact must be non-empty strings.');
    }

    const dedupeKey = `${lead.tenantId.trim()}::${lead.id.trim()}`;
    const existing = this.seenKeys.get(dedupeKey);
    if (existing) {
      return {
        leadId: lead.id,
        shardIndex: existing.shardIndex,
        assignedTo: existing.assignedTo,
        deduplicated: true,
      };
    }

    const shardIndex = this.shardForTenant(lead.tenantId);
    const assignedTo = this.agents[this.rrCursor % this.agents.length];

    if (this.onInstantAlert) {
      try {
        await this.onInstantAlert({
          leadId: lead.id,
          tenantId: lead.tenantId,
          source: lead.source,
          shardIndex,
          assignedTo,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new ShardedRouterError('ALERT_DISPATCH_FAILED', `Instant alert hook failed: ${msg}`);
      }
    }

    this.rrCursor += 1;
    const stored: LeadRecord & { assignedTo: string } = { ...lead, assignedTo };
    this.shards[shardIndex].addDocuments([stored]);
    this.shardDocCounts[shardIndex] += 1;
    this.seenKeys.set(dedupeKey, { shardIndex, assignedTo });

    return {
      leadId: lead.id,
      shardIndex,
      assignedTo,
      deduplicated: false,
    };
  }

  /** Ingests a non-empty batch of leads sequentially with per-lead validation. */
  async ingestBatch(leads: LeadRecord[]): Promise<IngestLeadResult[]> {
    if (!Array.isArray(leads) || leads.length === 0) {
      throw new ShardedRouterError('EMPTY_BATCH', 'Lead batch must be a non-empty array.');
    }
    const results: IngestLeadResult[] = [];
    for (const lead of leads) {
      results.push(await this.ingestLead(lead));
    }
    return results;
  }

  /** Searches only the single shard assigned to `tenantId`, avoiding full-cluster fanout. */
  searchTenantLeads(tenantId: string, query: string, limit = 25): ShardSearchResult {
    const shardIndex = this.shardForTenant(tenantId);
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) {
      return { tenantId, shardIndex, shardsScanned: 1, totalHits: 0, queryTimeMs: 0, hits: [] };
    }
    const start = performance.now();
    const res = this.shards[shardIndex].search(q, { limit });
    const filtered = res.hits
      .map((h) => h.document)
      .filter((doc) => doc && doc.tenantId === tenantId);
    const elapsed = Number((performance.now() - start).toFixed(4));
    return {
      tenantId,
      shardIndex,
      shardsScanned: 1,
      totalHits: filtered.length,
      queryTimeMs: elapsed,
      hits: filtered,
    };
  }

  /** Emits hash-partitioned PostgreSQL schema DDL scaled for multi-billion-row lead tables. */
  generatePartitionedDdl(opts: { tableName?: string; hashPartitions?: number } = {}): string {
    const table = (opts.tableName || 'leads').replace(/[^a-zA-Z0-9_]/g, '');
    const modulus = Math.max(1, Math.min(256, Number(opts.hashPartitions || this.shardCount)));
    const lines = [
      `CREATE TABLE IF NOT EXISTS ${table} (`,
      `  tenant_id TEXT NOT NULL,`,
      `  id TEXT NOT NULL,`,
      `  source TEXT NOT NULL,`,
      `  assigned_to TEXT NOT NULL,`,
      `  contact TEXT NOT NULL,`,
      `  name TEXT NOT NULL,`,
      `  notes TEXT DEFAULT '',`,
      `  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),`,
      `  PRIMARY KEY (tenant_id, id)`,
      `) PARTITION BY HASH (tenant_id);`,
    ];
    for (let rem = 0; rem < modulus; rem += 1) {
      lines.push(
        `CREATE TABLE IF NOT EXISTS ${table}_p${rem} PARTITION OF ${table} FOR VALUES WITH (MODULUS ${modulus}, REMAINDER ${rem});`
      );
    }
    lines.push(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant_created ON ${table} (tenant_id, created_at DESC);`);
    return lines.join('\n');
  }

  getShardStats(): { shardCount: number; shardDocCounts: number[]; totalDocs: number } {
    return {
      shardCount: this.shardCount,
      shardDocCounts: [...this.shardDocCounts],
      totalDocs: this.shardDocCounts.reduce((a, b) => a + b, 0),
    };
  }
}

export async function evaluateShardRoutingGain(opts: {
  shardCount?: number;
  leadCount?: number;
  tenantCount?: number;
  query?: string;
} = {}) {
  const shardCount = opts.shardCount ?? 16;
  const leadCount = opts.leadCount ?? 400;
  const tenantCount = opts.tenantCount ?? 32;
  const query = opts.query ?? 'enterprise';

  const router = new ShardedLeadRouter({ shardCount, agents: ['a1', 'a2', 'a3'] });
  const batch: LeadRecord[] = [];
  for (let i = 0; i < leadCount; i += 1) {
    const t = `tenant-${i % tenantCount}`;
    batch.push({
      id: `lead-${i}`,
      tenantId: t,
      source: i % 2 === 0 ? 'meta_lead_ads' : 'webhook',
      name: `Contact ${i}`,
      contact: `+658100${String(i).padStart(4, '0')}`,
      notes: i % 5 === 0 ? 'enterprise priority lead alert' : 'standard follow up sequence',
    });
  }
  await router.ingestBatch(batch);

  const stats = router.getShardStats();
  const res = router.searchTenantLeads('tenant-0', query, 50);
  return {
    totalDocs: stats.totalDocs,
    singleShardDocs: stats.shardDocCounts[res.shardIndex],
    singleShardScanned: res.shardsScanned,
    fullFanoutShards: shardCount,
    hits: res.totalHits,
    queryTimeMs: res.queryTimeMs,
  };
}
