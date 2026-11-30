// Copyright (c) 2024-2026 Soumya Debnath. All Rights Reserved.
// Licensed under the Business Source License 1.1 (BSL 1.1).
// See LICENSE file for details. Production use requires a paid license.
// Contact: soumyadebnath1619@gmail.com | +91 7031648617

/**
 * genai-metrics — monitoring and evaluation for GenAI systems embedded in
 * document-search workflows.
 *
 * Records usage, cost, reliability, agent-execution and adoption signals for
 * every GenAI call that enriches or re-ranks a ghostsearch result set.  All
 * state is in-process (no network, no secrets required).
 */

// ─── Public types ────────────────────────────────────────────────────────────

/** Category of a GenAI call recorded in a {@link GenAISpan}. */
export type GenAICallKind =
  | 'embedding'
  | 'rerank'
  | 'summarise'
  | 'agent-step'
  | 'eval';

/** A single GenAI operation recorded for observability. */
export interface GenAISpan {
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
export interface GenAIMetricsSummary {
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
export interface ModelPricing {
  inputPer1kCents: number;
  outputPer1kCents: number;
}

// ─── Validation helpers ───────────────────────────────────────────────────────

const VALID_KINDS = new Set<GenAICallKind>([
  'embedding',
  'rerank',
  'summarise',
  'agent-step',
  'eval',
]);

function assertPositiveInt(value: unknown, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative finite number, got ${value}`);
  }
}

/** Validate a {@link GenAISpan} and return a frozen copy. */
function validateSpan(span: GenAISpan): Readonly<GenAISpan> {
  if (!span || typeof span !== 'object') {
    throw new TypeError('span must be a non-null object');
  }
  if (typeof span.traceId !== 'string' || !span.traceId.trim()) {
    throw new TypeError('span.traceId must be a non-empty string');
  }
  if (!VALID_KINDS.has(span.kind)) {
    throw new TypeError(
      `span.kind must be one of ${[...VALID_KINDS].join(', ')}, got "${span.kind}"`,
    );
  }
  if (typeof span.model !== 'string' || !span.model.trim()) {
    throw new TypeError('span.model must be a non-empty string');
  }
  assertPositiveInt(span.startedAt, 'span.startedAt');
  assertPositiveInt(span.durationMs, 'span.durationMs');
  assertPositiveInt(span.inputTokens, 'span.inputTokens');
  assertPositiveInt(span.outputTokens, 'span.outputTokens');
  if (typeof span.success !== 'boolean') {
    throw new TypeError('span.success must be a boolean');
  }
  return Object.freeze({ ...span });
}

// ─── Percentile helper ────────────────────────────────────────────────────────

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sortedAsc.length) - 1;
  return sortedAsc[Math.max(0, Math.min(idx, sortedAsc.length - 1))];
}

// ─── GenAIMetricsCollector ────────────────────────────────────────────────────

/**
 * In-process GenAI observability store.
 *
 * Records spans, tracks per-model pricing, and produces aggregated summaries
 * covering usage, cost, reliability, agent execution and adoption metrics.
 */
export class GenAIMetricsCollector {
  private readonly spans: Array<Readonly<GenAISpan>> = [];
  private readonly pricing: Map<string, ModelPricing> = new Map();
  /** Window size (ms) used to compute {@link GenAIMetricsSummary.adoptionWindowsFilled}. */
  private readonly windowMs: number;

  /**
   * @param windowMs  Adoption-window size in milliseconds (default: 60 000 = 1 min).
   *                  Must be a positive finite number.
   */
  constructor(windowMs = 60_000) {
    if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs <= 0) {
      throw new TypeError('windowMs must be a positive finite number');
    }
    this.windowMs = windowMs;
  }

  /**
   * Register per-model token pricing.
   *
   * @param model           Model identifier (must match {@link GenAISpan.model}).
   * @param pricing         Rates in USD-cents per 1 000 tokens.
   */
  registerModelPricing(model: string, pricing: ModelPricing): void {
    if (typeof model !== 'string' || !model.trim()) {
      throw new TypeError('model must be a non-empty string');
    }
    if (
      typeof pricing?.inputPer1kCents !== 'number' ||
      typeof pricing?.outputPer1kCents !== 'number' ||
      pricing.inputPer1kCents < 0 ||
      pricing.outputPer1kCents < 0
    ) {
      throw new TypeError('pricing rates must be non-negative numbers');
    }
    this.pricing.set(model, { ...pricing });
  }

  /**
   * Record one GenAI operation.
   *
   * @param span  The span to record.
   * @throws {TypeError} when any required field is missing or invalid.
   */
  record(span: GenAISpan): void {
    this.spans.push(validateSpan(span));
  }

  /** Number of spans recorded so far. */
  get size(): number {
    return this.spans.length;
  }

  /** Remove all recorded spans (pricing registrations are kept). */
  clear(): void {
    this.spans.length = 0;
  }

  /**
   * Aggregate all recorded spans into a {@link GenAIMetricsSummary}.
   *
   * Returns a zero-valued summary when no spans have been recorded.
   */
  summarise(): GenAIMetricsSummary {
    const total = this.spans.length;

    if (total === 0) {
      return {
        totalSpans: 0,
        successCount: 0,
        errorCount: 0,
        errorRate: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        estimatedCostUSDCents: 0,
        avgDurationMs: 0,
        p95DurationMs: 0,
        uniqueTraces: 0,
        byKind: {},
        agentStepCount: 0,
        adoptionWindowsFilled: 0,
      };
    }

    let successCount = 0;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCost = 0;
    let totalDuration = 0;
    const byKind: Record<string, number> = {};
    const traces = new Set<string>();
    const durations: number[] = [];
    const windowSet = new Set<number>();

    for (const s of this.spans) {
      if (s.success) successCount++;
      totalInput += s.inputTokens;
      totalOutput += s.outputTokens;
      totalDuration += s.durationMs;
      byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
      traces.add(s.traceId);
      durations.push(s.durationMs);

      // Cost
      const rate = this.pricing.get(s.model);
      if (rate) {
        totalCost +=
          (s.inputTokens / 1000) * rate.inputPer1kCents +
          (s.outputTokens / 1000) * rate.outputPer1kCents;
      }

      // Adoption window bucket
      windowSet.add(Math.floor(s.startedAt / this.windowMs));
    }

    durations.sort((a, b) => a - b);

    return {
      totalSpans: total,
      successCount,
      errorCount: total - successCount,
      errorRate: Number(((total - successCount) / total).toFixed(4)),
      totalInputTokens: totalInput,
      totalOutputTokens: totalOutput,
      estimatedCostUSDCents: Number(totalCost.toFixed(4)),
      avgDurationMs: Number((totalDuration / total).toFixed(2)),
      p95DurationMs: percentile(durations, 95),
      uniqueTraces: traces.size,
      byKind,
      agentStepCount: byKind['agent-step'] ?? 0,
      adoptionWindowsFilled: windowSet.size,
    };
  }
}

// ─── Standalone functional API ────────────────────────────────────────────────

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
export function summariseGenAIMetrics(
  spans: GenAISpan[],
  pricing?: Record<string, ModelPricing>,
): GenAIMetricsSummary {
  if (!Array.isArray(spans)) {
    throw new TypeError('spans must be an array');
  }
  const collector = new GenAIMetricsCollector();
  if (pricing) {
    for (const [model, rate] of Object.entries(pricing)) {
      collector.registerModelPricing(model, rate);
    }
  }
  for (const s of spans) {
    collector.record(s);
  }
  return collector.summarise();
}
