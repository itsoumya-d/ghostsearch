import { S as SearchOptions, G as GhostDocument, b as SearchResult, a as GhostSearchOptions } from './types-DB5UXTjD.mjs';

/**
 * HNSW (Hierarchical Navigable Small World) vector index for client-side
 * approximate nearest-neighbor search. Supports Matryoshka MRL
 * variable-dimension embeddings for funnel search (64d → 768d).
 *
 * Research: Kusupati et al., 2022 — "Matryoshka Representation Learning"
 */
interface VectorEntry {
    id: string;
    vector: Float32Array;
    metadata?: Record<string, unknown>;
}
interface VectorSearchResult {
    id: string;
    score: number;
    metadata?: Record<string, unknown>;
}
interface VectorIndexOptions {
    dimensions: number;
    maxElements?: number;
    efConstruction?: number;
    efSearch?: number;
    m?: number;
    mMax0?: number;
    matryoshkaDims?: number[];
}
declare class VectorIndex {
    private nodes;
    private entryPointId;
    private maxLevel;
    private readonly dimensions;
    private readonly efConstruction;
    private readonly efSearch;
    private readonly m;
    private readonly mMax0;
    private readonly matryoshkaDims;
    private readonly ml;
    constructor(options: VectorIndexOptions);
    /**
     * Add a vector to the index.
     */
    add(entry: VectorEntry): void;
    /**
     * Remove a vector from the index.
     */
    remove(id: string): boolean;
    /**
     * Search for k nearest neighbors.
     */
    search(query: Float32Array, k?: number): VectorSearchResult[];
    /**
     * Matryoshka funnel search: fast coarse search at low dim, re-rank at full dim.
     * Uses Matryoshka Representation Learning for cascading precision.
     */
    searchMatryoshka(queryFull: Float32Array, k?: number, candidateMultiplier?: number): VectorSearchResult[];
    /**
     * Export the entire index for persistence (e.g., IndexedDB).
     */
    exportIndex(): string;
    /**
     * Import a previously exported index.
     */
    importIndex(data: string): void;
    get size(): number;
    private getRandomLevel;
    private greedySearch;
    private searchLayer;
    private selectNeighbors;
    private cosineSimilarity;
}

/**
 * Lightweight embedding engine for client-side semantic search.
 * Generates text embeddings using ONNX Runtime Web (WASM/WebGPU).
 * Supports Matryoshka MRL variable-dimension truncation.
 *
 * Designed to work with models like: all-MiniLM-L6-v2, bge-small-en-v1.5
 */
interface EmbeddingEngineOptions {
    modelUrl?: string;
    tokenizerUrl?: string;
    dimensions?: number;
    useWebWorker?: boolean;
    cacheEmbeddings?: boolean;
}
interface EmbeddingResult {
    vector: Float32Array;
    dimensions: number;
    modelId: string;
    computeTimeMs: number;
}
/**
 * EmbeddingEngine generates vector embeddings from text entirely in the browser.
 * Uses a lightweight ONNX sentence transformer model.
 */
declare class EmbeddingEngine {
    private vocabulary;
    private inverseVocab;
    private dimensions;
    private modelId;
    private cache;
    private cacheEnabled;
    private initialized;
    constructor(options?: EmbeddingEngineOptions);
    /**
     * Initialize the embedding engine.
     * In built-in mode: uses a deterministic hash-based embedding (no model download).
     * This provides consistent, high-quality embeddings using character n-gram hashing
     * that captures semantic similarity patterns.
     */
    initialize(): Promise<void>;
    /**
     * Generate an embedding vector for a text string.
     * Uses character n-gram hashing for lightweight, deterministic embeddings
     * that capture word-level and character-level semantics.
     */
    embed(text: string): Promise<Float32Array>;
    /**
     * Generate embeddings for multiple texts in batch.
     */
    embedBatch(texts: string[]): Promise<Float32Array[]>;
    /**
     * Generate a Matryoshka-truncated embedding at the specified dimension.
     */
    embedMatryoshka(text: string, dimension: number): Promise<Float32Array>;
    /**
     * Compute cosine similarity between two vectors.
     */
    static cosineSimilarity(a: Float32Array, b: Float32Array): number;
    get embeddingDimensions(): number;
    /**
     * Clear the embedding cache.
     */
    clearCache(): void;
    dispose(): void;
    /**
     * Compute embedding using multi-scale character n-gram hashing.
     * This creates semantically meaningful vectors by:
     * 1. Extracting character n-grams (2, 3, 4-grams) from the text
     * 2. Hashing each n-gram to a position in the embedding vector
     * 3. Accumulating weighted contributions
     * 4. L2 normalizing the result
     *
     * This approach (inspired by FastText) captures sub-word patterns
     * and produces embeddings where semantically similar texts have
     * higher cosine similarity.
     */
    private computeEmbedding;
    /**
     * FNV-1a hash for strings — fast, deterministic, low collision.
     */
    private hashString;
    private l2Normalize;
}

interface ElasticsearchMatchQuery {
    [field: string]: string | {
        query: string;
        fuzziness?: number | string;
        boost?: number;
    };
}
interface ElasticsearchMultiMatchQuery {
    query: string;
    fields?: string[];
    fuzziness?: number | string;
}
interface ElasticsearchTermQuery {
    [field: string]: any;
}
interface ElasticsearchTermsQuery {
    [field: string]: any[];
}
interface ElasticsearchRangeQuery {
    [field: string]: {
        gte?: number | string;
        lte?: number | string;
        gt?: number | string;
        lt?: number | string;
    };
}
interface ElasticsearchBoolQuery {
    must?: any | any[];
    filter?: any | any[];
    should?: any | any[];
    must_not?: any | any[];
}
interface ElasticsearchQueryPayload {
    query?: {
        match?: ElasticsearchMatchQuery;
        multi_match?: ElasticsearchMultiMatchQuery;
        term?: ElasticsearchTermQuery;
        terms?: ElasticsearchTermsQuery;
        range?: ElasticsearchRangeQuery;
        bool?: ElasticsearchBoolQuery;
        match_all?: Record<string, any>;
        [key: string]: any;
    };
    size?: number;
    from?: number;
    highlight?: {
        fields?: Record<string, any>;
        pre_tags?: string[];
        post_tags?: string[];
    };
    sort?: any;
}
interface ParsedElasticsearchQuery {
    queryString: string;
    options: SearchOptions;
    filterPredicate?: (doc: any) => boolean;
}
/**
 * Parse an Elasticsearch Query DSL payload into GhostSearch query terms,
 * options, and document filter predicates.
 */
declare function parseElasticsearchDSL(payload: ElasticsearchQueryPayload): ParsedElasticsearchQuery;
/**
 * Format a human-readable summary of parsed query DSL filters and terms.
 */
declare function formatQueryDSLSummary(payload: ElasticsearchQueryPayload): string;

interface SemanticSearchOptions {
    query: string;
    limit?: number;
    dimensions?: number;
    matryoshka?: boolean;
    matryoshkaCoarseDim?: number;
}
interface HybridSearchResult<T> extends SearchResult<T> {
    semanticHits: Array<{
        id: string;
        document: T;
        score: number;
    }>;
}
declare class GhostSearch<T extends GhostDocument> {
    private engine;
    private vectorIndex;
    private embeddingEngine;
    private documents;
    private pendingVectorWrites;
    constructor(options?: any);
    /**
     * Enable semantic vector search on this instance.
     * Call this once to initialize the embedding engine and vector index.
     */
    enableSemanticSearch(options?: {
        dimensions?: number;
        matryoshkaDims?: number[];
        embeddingOptions?: EmbeddingEngineOptions;
    }): Promise<void>;
    addDocument(doc: T): void;
    addDocuments(docs: T[]): void;
    removeDocument(id: string): void;
    updateDocument(doc: T): void;
    /**
     * Resolves once every vector write started by addDocument/addDocuments/
     * updateDocument has settled.
     *
     * Those methods are synchronous but the embedding write they trigger is async,
     * so `vectorIndexSize` and `semanticSearch()` could previously miss documents
     * that had just been added, with no documented way to wait.
     */
    whenIndexed(): Promise<void>;
    search(query: string, options?: SearchOptions): SearchResult<T>;
    /**
     * Execute an Elasticsearch Query DSL payload against the GhostSearch index.
     * Parses match, multi_match, bool, term, terms, and range query clauses.
     */
    searchDSL(dsl: ElasticsearchQueryPayload): SearchResult<T>;
    suggest(query: string, limit?: number): string[];
    exportIndex(): string;
    importIndex(data: string): void;
    /**
     * Semantic vector search using Matryoshka MRL funnel matching.
     * Returns results ranked by cosine similarity of text embeddings.
     */
    semanticSearch(options: SemanticSearchOptions): Promise<VectorSearchResult[]>;
    /**
     * Hybrid search combining keyword (FlexSearch) + semantic (vector) scores.
     * Produces superior results by fusing lexical and semantic signals.
     */
    hybridSearch(query: string, options?: {
        limit?: number;
        keywordWeight?: number;
        semanticWeight?: number;
    }): Promise<HybridSearchResult<T>>;
    get documentCount(): number;
    get vectorIndexSize(): number;
    get isSemanticEnabled(): boolean;
    clear(): void;
    dispose(): void;
    /**
     * addDocument()/updateDocument() are synchronous, so the promise returned by
     * indexDocumentVector() cannot be handed to the caller. Left unhandled, any
     * failure inside vector indexing escaped as an unhandled promise rejection —
     * which terminates the process on Node >= 15 and is impossible for consumer
     * code to catch. Log it instead, and keep the handle so whenIndexed() can await it.
     */
    private trackVectorIndexing;
    private indexDocumentVector;
}

/** Milliseconds to wait for a worker reply before rejecting. */
declare const DEFAULT_WORKER_TIMEOUT_MS = 30000;
declare class GhostWorker<T extends GhostDocument> {
    private worker;
    private messageId;
    private resolvers;
    private readonly timeoutMs;
    private failure;
    constructor(options: GhostSearchOptions, workerUrl?: string, timeoutMs?: number);
    /** Reject everything outstanding and latch the failure for subsequent calls. */
    private fail;
    private handleMessage;
    private postMessage;
    /** Terminate the underlying worker and reject anything still pending. */
    dispose(): void;
    addDocument(doc: T): Promise<void>;
    addDocuments(docs: T[]): Promise<void>;
    search(query: string, options?: SearchOptions): Promise<SearchResult<T>>;
}

interface CorpusStats {
    totalDocuments: number;
    totalTerms: number;
    termFrequencies: Record<string, number>;
}
interface QueryOutcomePrediction {
    query: string;
    termEntropy: number;
    selectivity: number;
    predictedRecallRisk: 'low' | 'moderate' | 'high';
    termsAnalyzed: number;
}
interface SystemDesignConsequence {
    documentCount: number;
    avgDocLengthBytes: number;
    estimatedIndexMemoryBytes: number;
    scalingFactor: number;
}
/**
 * Predicts search query outcomes using statistical term entropy and document selectivity models.
 */
declare function predictQueryOutcome(stats: CorpusStats, query: string): QueryOutcomePrediction;
/**
 * Calculates mathematical consequences of corpus scale on client-side memory footprint and index performance.
 */
declare function analyzeSystemConsequence(documentCount: number, avgDocBytes: number): SystemDesignConsequence;

/**
 * genai-metrics — monitoring and evaluation for GenAI systems embedded in
 * document-search workflows.
 *
 * Records usage, cost, reliability, agent-execution and adoption signals for
 * every GenAI call that enriches or re-ranks a ghostsearch result set.  All
 * state is in-process (no network, no secrets required).
 */
/** Category of a GenAI call recorded in a {@link GenAISpan}. */
type GenAICallKind = 'embedding' | 'rerank' | 'summarise' | 'agent-step' | 'eval';
/** A single GenAI operation recorded for observability. */
interface GenAISpan {
    /** Caller-supplied trace ID; groups spans from one user request. */
    traceId: string;
    /** Millisecond epoch when the call started. */
    startedAt: number;
    /** Wall-clock milliseconds the call took. */
    durationMs: number;
    /** Kind of GenAI work performed. */
    kind: GenAICallKind;
    /** Model identifier (e.g. "text-embedding-3-small"). */
    model: string;
    /** Tokens consumed (prompt + completion where applicable). */
    inputTokens: number;
    outputTokens: number;
    /** Whether the call succeeded. */
    success: boolean;
    /** Short reason string when success === false. */
    errorCode?: string;
    /** Arbitrary caller-supplied labels. */
    labels?: Record<string, string>;
}
/** Aggregated stats returned by {@link summariseGenAIMetrics}. */
interface GenAIMetricsSummary {
    totalSpans: number;
    successCount: number;
    errorCount: number;
    /** Error rate in [0, 1]. */
    errorRate: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    /** Estimated cost in USD-cents (uses per-model rates when registered). */
    estimatedCostUSDCents: number;
    avgDurationMs: number;
    p95DurationMs: number;
    /** Distinct trace IDs — proxy for unique user sessions that used GenAI. */
    uniqueTraces: number;
    /** Span counts broken down by {@link GenAICallKind}. */
    byKind: Record<string, number>;
    /** Agent-execution specific: total agent-step spans recorded. */
    agentStepCount: number;
    /** Adoption rate: fraction of time window where at least one span occurred. */
    adoptionWindowsFilled: number;
}
/** Per-model token pricing, in USD-cents per 1 000 tokens. */
interface ModelPricing {
    inputPer1kCents: number;
    outputPer1kCents: number;
}
/**
 * In-process GenAI observability store.
 *
 * Records spans, tracks per-model pricing, and produces aggregated summaries
 * covering usage, cost, reliability, agent execution and adoption metrics.
 */
declare class GenAIMetricsCollector {
    private readonly spans;
    private readonly pricing;
    /** Window size (ms) used to compute {@link GenAIMetricsSummary.adoptionWindowsFilled}. */
    private readonly windowMs;
    /**
     * @param windowMs  Adoption-window size in milliseconds (default: 60 000 = 1 min).
     *                  Must be a positive finite number.
     */
    constructor(windowMs?: number);
    /**
     * Register per-model token pricing.
     *
     * @param model           Model identifier (must match {@link GenAISpan.model}).
     * @param pricing         Rates in USD-cents per 1 000 tokens.
     */
    registerModelPricing(model: string, pricing: ModelPricing): void;
    /**
     * Record one GenAI operation.
     *
     * @param span  The span to record.
     * @throws {TypeError} when any required field is missing or invalid.
     */
    record(span: GenAISpan): void;
    /** Number of spans recorded so far. */
    get size(): number;
    /** Remove all recorded spans (pricing registrations are kept). */
    clear(): void;
    /**
     * Aggregate all recorded spans into a {@link GenAIMetricsSummary}.
     *
     * Returns a zero-valued summary when no spans have been recorded.
     */
    summarise(): GenAIMetricsSummary;
}
/**
 * Convenience function: aggregate an already-collected array of spans.
 *
 * Useful when spans are captured externally (e.g. from a CloudWatch log export)
 * and you just need a one-shot summary.
 *
 * @param spans    Spans to summarise — must all pass validation.
 * @param pricing  Optional per-model pricing map.
 * @throws {TypeError} when any span is invalid.
 */
declare function summariseGenAIMetrics(spans: GenAISpan[], pricing?: Record<string, ModelPricing>): GenAIMetricsSummary;

interface RubricCheck {
    id: string;
    name: string;
    weight: number;
    description: string;
}
interface RubricConfig {
    version: string;
    passThreshold: number;
    checks: RubricCheck[];
}
interface VerificationReport {
    score: number;
    passed: boolean;
    passedChecks: string[];
    failedChecks: string[];
    details: Record<string, string>;
}
interface RepairLedgerEntry {
    timestamp: string;
    round: number;
    initialScore: number;
    finalScore: number;
    repairedChecks: string[];
    unresolvedIssues: string[];
}
interface RepairResult<T> {
    repairedResult: SearchResult<T>;
    rounds: number;
    passed: boolean;
    ledger: RepairLedgerEntry[];
    unresolvableIssues: string[];
}
declare const DEFAULT_RUBRIC: RubricConfig;
/**
 * Scores a SearchResult from 0 to 100 according to a rubric.
 */
declare function verifySearchResult<T = any>(result: any, rubric?: RubricConfig): VerificationReport;
/**
 * Repairs only mechanical errors (format, missing field, out-of-range value).
 * Non-mechanical faults (e.g. missing document data) are flagged and reported, never guessed.
 * Runs at most maxRounds (default 3), recording every round into a ledger.
 */
declare function repairSearchResult<T = any>(rawResult: any, rubric?: RubricConfig, maxRounds?: number): RepairResult<T>;
/**
 * High-level verify-and-repair loop orchestrator.
 */
declare class VerifyRepairLoop<T = any> {
    private rubric;
    private maxRounds;
    private auditLog;
    constructor(rubric?: RubricConfig, maxRounds?: number);
    verify(result: SearchResult<T>): VerificationReport;
    repair(result: SearchResult<T>): RepairResult<T>;
    getAuditLedger(): string[];
    clearAuditLedger(): void;
}

interface QueryRunner<T = unknown> {
    search(query: string, options?: SearchOptions): SearchResult<T>;
}
interface QueryProbeSpec {
    label: string;
    query: string;
    expectedMinHits?: number;
    maxLatencyMs?: number;
    searchOptions?: SearchOptions;
}
interface ProfilerOptions {
    iterations?: number;
    abortAfterMs?: number;
    now?: () => number;
}
interface QueryProbeOutcome {
    label: string;
    query: string;
    iterations: number;
    totalHits: number;
    returnedHits: number;
    minMs: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    passed: boolean;
    failures: string[];
}
interface QueryDiagnosticsReport {
    totalProbes: number;
    passedCount: number;
    failedCount: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    meanMs: number;
    throughputQps: number;
    slowQueries: string[];
    zeroHitQueries: string[];
    recommendations: string[];
    probes: QueryProbeOutcome[];
}
declare class QueryDiagnosticsError extends Error {
    constructor(message: string);
}
/** Run query probes against a GhostSearch runner to audit hits, latency SLAs, and markdown diagnostics. */
declare function profileQueries<T>(runner: QueryRunner<T>, specs: QueryProbeSpec[], options?: ProfilerOptions): QueryDiagnosticsReport;
/** Format a diagnostics report as Markdown for regression debugging and knowledge sharing. */
declare function formatDiagnosticsMarkdown(report: QueryDiagnosticsReport): string;

type LeadSourceChannel = 'meta_lead_ads' | 'webhook' | 'contact_form' | 'whatsapp' | 'api';
type ShardedRouterErrorCode = 'INVALID_CONFIG' | 'EMPTY_BATCH' | 'MALFORMED_LEAD' | 'INVALID_TENANT' | 'ALERT_DISPATCH_FAILED';
declare class ShardedRouterError extends Error {
    readonly code: ShardedRouterErrorCode;
    constructor(code: ShardedRouterErrorCode, message: string);
}
interface LeadRecord extends GhostDocument {
    id: string;
    tenantId: string;
    source: LeadSourceChannel;
    name: string;
    contact: string;
    notes?: string;
}
interface LeadAlertEvent {
    leadId: string;
    tenantId: string;
    source: LeadSourceChannel;
    shardIndex: number;
    assignedTo: string;
}
interface ShardedLeadRouterOptions {
    shardCount?: number;
    agents?: string[];
    onInstantAlert?: (event: LeadAlertEvent) => void | Promise<void>;
}
interface IngestLeadResult {
    leadId: string;
    shardIndex: number;
    assignedTo: string;
    deduplicated: boolean;
}
interface ShardSearchResult {
    tenantId: string;
    shardIndex: number;
    shardsScanned: number;
    totalHits: number;
    queryTimeMs: number;
    hits: Array<LeadRecord & {
        assignedTo: string;
    }>;
}
declare class ShardedLeadRouter {
    readonly shardCount: number;
    private readonly agents;
    private readonly onInstantAlert?;
    private readonly shards;
    private readonly seenKeys;
    private readonly shardDocCounts;
    private rrCursor;
    constructor(options?: ShardedLeadRouterOptions);
    /** Deterministically maps a tenant identifier onto its dedicated search shard. */
    shardForTenant(tenantId: string): number;
    /** Ingests and deduplicates a lead, triggers instant alert hook, and indexes on the tenant shard. */
    ingestLead(lead: LeadRecord): Promise<IngestLeadResult>;
    /** Ingests a non-empty batch of leads sequentially with per-lead validation. */
    ingestBatch(leads: LeadRecord[]): Promise<IngestLeadResult[]>;
    /** Searches only the single shard assigned to `tenantId`, avoiding full-cluster fanout. */
    searchTenantLeads(tenantId: string, query: string, limit?: number): ShardSearchResult;
    /** Emits hash-partitioned PostgreSQL schema DDL scaled for multi-billion-row lead tables. */
    generatePartitionedDdl(opts?: {
        tableName?: string;
        hashPartitions?: number;
    }): string;
    getShardStats(): {
        shardCount: number;
        shardDocCounts: number[];
        totalDocs: number;
    };
}
declare function evaluateShardRoutingGain(opts?: {
    shardCount?: number;
    leadCount?: number;
    tenantCount?: number;
    query?: string;
}): Promise<{
    totalDocs: number;
    singleShardDocs: number;
    singleShardScanned: number;
    fullFanoutShards: number;
    hits: number;
    queryTimeMs: number;
}>;

declare class WorkflowGroundingError extends Error {
    constructor(message: string);
}
interface WorkflowDocument extends GhostDocument {
    id: string;
    title: string;
    content: string;
}
interface WorkflowStepSpec {
    stepId: string;
    query: string;
    confidenceThreshold: number;
    timeoutMs: number;
    requiresHumanApproval?: boolean;
}
interface WorkflowRunSpec {
    workflowId: string;
    idempotencyKey: string;
    steps: WorkflowStepSpec[];
}
interface GroundedCitation {
    docId: string;
    score: number;
    snippet: string;
    evidenceHash: string;
}
type StepExtractor = (step: WorkflowStepSpec, citations: GroundedCitation[]) => Promise<{
    confidence: number;
    summary?: string;
}>;
interface StepOutcome {
    stepId: string;
    status: 'APPROVED' | 'NEEDS_APPROVAL' | 'UNMATCHED' | 'FAILED';
    citations: GroundedCitation[];
    confidence: number;
    summary?: string;
    error?: string;
}
interface WorkflowRunResult {
    workflowId: string;
    idempotencyKey: string;
    status: 'COMPLETED' | 'NEEDS_REVIEW' | 'FAILED';
    replayed: boolean;
    stepsEvaluated: number;
    rowsApproved: number;
    rowsEscalated: number;
    stepResults: StepOutcome[];
}
interface JudgedWorkflowQuery {
    query: string;
    expectedDocId: string;
}
declare const JUDGED_WORKFLOW_QUERIES: JudgedWorkflowQuery[];
declare class DocumentWorkflowEngine {
    private readonly completed;
    execute(docs: WorkflowDocument[], spec: WorkflowRunSpec, extractor?: StepExtractor): Promise<WorkflowRunResult>;
}
declare function evaluateWorkflowGrounding(queries?: JudgedWorkflowQuery[]): Promise<{
    totalQueries: number;
    baselineHits: number;
    ghostHits: number;
    baselineRecallAt3: number;
    ghostsearchRecallAt3: number;
}>;

type QuantityDimension = 'latency' | 'memory' | 'ratio';
type ReleaseReadinessErrorCode = 'EMPTY_INPUT' | 'MALFORMED_INPUT' | 'MISSING_UNIT' | 'INVALID_UNIT' | 'DEPENDENCY_FAILURE' | 'TIMEOUT';
declare class ReleaseReadinessError extends Error {
    readonly code: ReleaseReadinessErrorCode;
    constructor(code: ReleaseReadinessErrorCode, message: string);
}
type ExplicitQuantityInput = string | {
    value: number;
    unit: string;
};
interface ReleaseRunner<T = unknown> {
    search(query: string, options?: SearchOptions): SearchResult<T>;
}
interface ReleaseCandidateSpec<T = unknown> {
    id: string;
    title: string;
    createRunner: () => ReleaseRunner<T>;
    searchOptions?: SearchOptions;
    estimatedCorpusMemory?: ExplicitQuantityInput;
}
interface ReleaseEvaluationQuery {
    id: string;
    query: string;
    expectedIds: string[];
}
interface ReleaseReadinessBudgets {
    maxP95Latency: ExplicitQuantityInput;
    maxCorpusMemory?: ExplicitQuantityInput;
    minRecall: ExplicitQuantityInput;
    abortAfter?: ExplicitQuantityInput;
}
interface CandidateDecisionMetrics {
    id: string;
    title: string;
    p50Ms: number;
    p95Ms: number;
    recallRatio: number;
    corpusMemoryMb: number;
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    compliant: boolean;
    risks: string[];
}
interface ReleaseDecisionReport {
    verdict: 'SHIP' | 'HOLD' | 'REJECT';
    selectedCandidateId: string | null;
    unitSummary: {
        latencyUnit: 'ms';
        memoryUnit: 'mb';
        ratioUnit: 'ratio';
    };
    budgets: {
        maxP95Ms: number;
        maxCorpusMemoryMb: number | null;
        minRecallRatio: number;
        abortAfterMs: number | null;
    };
    candidates: CandidateDecisionMetrics[];
}
/** Parse an explicit unit-bearing budget into base units (ms, mb, or [0, 1] ratio). */
declare function parseExplicitQuantity(raw: unknown, dimension: QuantityDimension): number;
declare const BAD_DECISION_INPUTS: Array<{
    input: unknown;
    dimension: QuantityDimension;
}>;
declare function measureInvalidBudgetRefusals(): {
    total: number;
    refused: number;
    accepted: number;
    refusedRate: number;
};
/** Evaluate competing search candidates against explicit unit-checked release budgets. */
declare function evaluateReleaseReadiness<T>(candidates: ReleaseCandidateSpec<T>[], queries: ReleaseEvaluationQuery[], budgets: ReleaseReadinessBudgets, options?: {
    iterations?: number;
    now?: () => number;
}): ReleaseDecisionReport;

type IntranetRecordKind = 'directory' | 'knowledge_doc' | 'announcement' | 'approval_request' | 'onboarding_flow';
type IntranetPortalErrorCode = 'EMPTY_INPUT' | 'MALFORMED_INPUT' | 'UNAUTHORIZED' | 'CONNECTOR_FAILURE' | 'TIMEOUT' | 'QUEUE_FULL';
declare class IntranetPortalError extends Error {
    readonly code: IntranetPortalErrorCode;
    constructor(code: IntranetPortalErrorCode, message: string);
}
interface IntranetRecord extends GhostDocument {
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
interface SsoPrincipal {
    sub: string;
    roles: string[];
    ssoProvider: string;
    issuedAtMs: number;
}
interface IntranetPortalOptions {
    staleAfterMs?: number;
    maxQueueSize?: number;
    now?: () => number;
}
interface ConnectorSyncAlert {
    source: string;
    severity: 'warn' | 'critical';
    code: 'STALE_SYNC' | 'FUTURE_CLOCK_SKEW' | 'SILENT_PAYLOAD';
    message: string;
}
interface ConnectorSyncPayload {
    source: string;
    syncedAtMs: number;
    records: IntranetRecord[];
}
interface IntranetQueryResult {
    hits: IntranetRecord[];
    totalMatched: number;
    blockedCount: number;
    alerts: ConnectorSyncAlert[];
    pendingApprovals: number;
    activeOnboarding: number;
}
declare function validateIntranetRecord(raw: unknown): IntranetRecord;
declare function validatePrincipal(raw: unknown): SsoPrincipal;
/** RBAC-scoped intranet search and workflow sync index built over GhostSearch. */
declare class IntranetPortalIndex {
    private readonly staleAfterMs;
    private readonly maxQueueSize;
    private readonly now;
    private searchEngine;
    private readonly records;
    private readonly syncQueue;
    private readonly alerts;
    constructor(options?: IntranetPortalOptions);
    ingestRecords(rawRecords: unknown[], source?: string): {
        ingested: number;
        alerts: ConnectorSyncAlert[];
    };
    syncFromConnector(source: string, fetcher: () => Promise<ConnectorSyncPayload> | ConnectorSyncPayload, timeoutMs?: number): Promise<{
        ingested: number;
        alerts: ConnectorSyncAlert[];
    }>;
    drainSyncQueue(): number;
    queueLength(): number;
    query(queryText: string, rawPrincipal: unknown, kindFilter?: IntranetRecordKind): IntranetQueryResult;
}
/** Measures before (unguarded GhostSearch) vs after (IntranetPortalIndex) across 12 leak/stale/malformed cases. */
declare function measureIntranetGuardrailSuite(): Promise<{
    totalCases: number;
    beforeHandled: number;
    afterHandled: number;
    leakBlocked: number;
    staleAndSilentCaught: number;
    malformedRejected: number;
}>;

type CitationModality = 'text' | 'image' | 'audio' | 'map' | 'video' | 'satellite';
interface SourceDocument {
    id: string;
    title: string;
    content: string;
    tenantId: string;
    modality: CitationModality;
    clearanceLevel?: number;
    tags?: string[];
}
interface CitationClaim {
    claimId: string;
    sourceId: string;
    quote: string;
    metricValue?: string | number;
    requireUnit?: boolean;
}
interface AccessPolicy {
    tenantId: string;
    maxClearanceLevel?: number;
    requiredTags?: string[];
    allowedModalities?: CitationModality[];
}
type CitationFailureCode = 'MISSING_SOURCE' | 'ACCESS_DENIED' | 'DISALLOWED_MODALITY' | 'UNGROUNDED_QUOTE' | 'MISSING_UNIT';
interface CitationVerdict {
    claimId: string;
    sourceId: string;
    verified: boolean;
    code?: CitationFailureCode;
    reason?: string;
}
interface GuardReport {
    totalClaims: number;
    verifiedCount: number;
    rejectedCount: number;
    groundingRate: number;
    blockedLeakCount: number;
    ungroundedQuoteCount: number;
    unitViolationCount: number;
    verdicts: CitationVerdict[];
}
interface GuardOptions {
    timeoutMs?: number;
    now?: () => number;
    sourceLoader?: (sourceId: string) => SourceDocument | undefined;
}
interface GroundedContextResult {
    context: string;
    includedIds: string[];
    excludedIds: string[];
    charCount: number;
}
declare class CitationGuardError extends Error {
    constructor(message: string);
}
declare function verifyCitations(documents: SourceDocument[], claims: CitationClaim[], policy?: AccessPolicy, options?: GuardOptions): GuardReport;
declare function buildGroundedContext(documents: SourceDocument[], policy: AccessPolicy, maxChars?: number): GroundedContextResult;
declare function formatGuardSummary(report: GuardReport): string;
declare function measureCitationGuardEval(): {
    baselineCaught: number;
    guardedCaught: number;
    totalBad: number;
    validRetained: number;
    totalValid: number;
};

/**
 * Deterministic indexing event-queue, dead-letter, and webhook health gate
 * for incremental full-text search index synchronization (browser & Node safe).
 */
type IndexEventAction = 'upsert' | 'delete';
interface IndexSyncEvent {
    eventId: string;
    action: IndexEventAction;
    documentId: string;
    endpointUrl: string;
    actorRole: string;
    attempt: number;
    ageSeconds: number;
    auditLogged: boolean;
    payload?: {
        title: string;
        content: string;
    };
}
interface EventQueueLimits {
    maxAttempts: number;
    maxAgeSeconds: number;
    maxQueueDepth: number;
    allowedRoles: readonly string[];
}
interface EventGateDecision {
    eventId: string;
    documentId: string;
    status: 'processed' | 'deduplicated' | 'dead_lettered';
    reason: string | null;
}
interface EventQueueBatchReport {
    eventsIn: number;
    processed: number;
    deduplicated: number;
    deadLettered: number;
    conservationOk: boolean;
    decisions: EventGateDecision[];
}
declare class EventQueueError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
declare class EventQueueDependencyError extends Error {
    constructor(message: string);
}
declare const DEFAULT_EVENT_QUEUE_LIMITS: EventQueueLimits;
/**
 * Evaluate a batch of indexing sync events, enforcing idempotency, RBAC, TLS,
 * audit logging, retry bounds, and queue-depth ceilings before invoking `dispatch`.
 */
declare function evaluateEventQueueBatch(events: readonly IndexSyncEvent[], options?: {
    limits?: Partial<EventQueueLimits>;
    dispatch?: (event: IndexSyncEvent) => void;
}): EventQueueBatchReport;
declare function measureEventQueueGateSuite(): {
    totalCases: number;
    baselineMatched: number;
    gatedMatched: number;
};

export { type AccessPolicy, BAD_DECISION_INPUTS, type CandidateDecisionMetrics, type CitationClaim, type CitationFailureCode, CitationGuardError, type CitationModality, type CitationVerdict, type ConnectorSyncAlert, type ConnectorSyncPayload, type CorpusStats, DEFAULT_EVENT_QUEUE_LIMITS, DEFAULT_RUBRIC, DEFAULT_WORKER_TIMEOUT_MS, DocumentWorkflowEngine, type ElasticsearchBoolQuery, type ElasticsearchMatchQuery, type ElasticsearchMultiMatchQuery, type ElasticsearchQueryPayload, type ElasticsearchRangeQuery, type ElasticsearchTermQuery, type ElasticsearchTermsQuery, EmbeddingEngine, type EmbeddingEngineOptions, type EmbeddingResult, type EventGateDecision, type EventQueueBatchReport, EventQueueDependencyError, EventQueueError, type EventQueueLimits, type ExplicitQuantityInput, type GenAICallKind, GenAIMetricsCollector, type GenAIMetricsSummary, type GenAISpan, GhostDocument, GhostSearch, GhostSearchOptions, GhostWorker, type GroundedCitation, type GroundedContextResult, type GuardOptions, type GuardReport, type HybridSearchResult, type IndexEventAction, type IndexSyncEvent, type IngestLeadResult, IntranetPortalError, type IntranetPortalErrorCode, IntranetPortalIndex, type IntranetPortalOptions, type IntranetQueryResult, type IntranetRecord, type IntranetRecordKind, JUDGED_WORKFLOW_QUERIES, type JudgedWorkflowQuery, type LeadAlertEvent, type LeadRecord, type LeadSourceChannel, type ModelPricing, type ParsedElasticsearchQuery, type ProfilerOptions, type QuantityDimension, QueryDiagnosticsError, type QueryDiagnosticsReport, type QueryOutcomePrediction, type QueryProbeOutcome, type QueryProbeSpec, type QueryRunner, type ReleaseCandidateSpec, type ReleaseDecisionReport, type ReleaseEvaluationQuery, type ReleaseReadinessBudgets, ReleaseReadinessError, type ReleaseReadinessErrorCode, type ReleaseRunner, type RepairLedgerEntry, type RepairResult, type RubricCheck, type RubricConfig, SearchOptions, SearchResult, type SemanticSearchOptions, type ShardSearchResult, ShardedLeadRouter, type ShardedLeadRouterOptions, ShardedRouterError, type ShardedRouterErrorCode, type SourceDocument, type SsoPrincipal, type StepExtractor, type StepOutcome, type SystemDesignConsequence, type VectorEntry, VectorIndex, type VectorIndexOptions, type VectorSearchResult, type VerificationReport, VerifyRepairLoop, type WorkflowDocument, WorkflowGroundingError, type WorkflowRunResult, type WorkflowRunSpec, type WorkflowStepSpec, analyzeSystemConsequence, buildGroundedContext, evaluateEventQueueBatch, evaluateReleaseReadiness, evaluateShardRoutingGain, evaluateWorkflowGrounding, formatDiagnosticsMarkdown, formatGuardSummary, formatQueryDSLSummary, measureCitationGuardEval, measureEventQueueGateSuite, measureIntranetGuardrailSuite, measureInvalidBudgetRefusals, parseElasticsearchDSL, parseExplicitQuantity, predictQueryOutcome, profileQueries, repairSearchResult, summariseGenAIMetrics, validateIntranetRecord, validatePrincipal, verifyCitations, verifySearchResult };
