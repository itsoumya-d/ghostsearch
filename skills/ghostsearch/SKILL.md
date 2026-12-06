---
name: ghostsearch
description: Run GhostSearch evaluation, corpus indexing/search, cited document workflows, and approval-gated search-result verification and repair from Claude Code, Codex, or Cursor without reading source files.
---

# GhostSearch Agent Skill

Use this skill whenever an AI coding agent needs to benchmark retrieval grounding across GhostSearch's judged queries, query local JSON document corpora, execute cited evidence workflows, or verify and repair malformed `SearchResult` payloads. All commands delegate directly to compiled `dist/index.mjs` exports and pause for explicit human approval (`--approve`) before writing any file on disk.

## Steps

1. **Inspect the input fixture (read-only):** Run `node scripts/ghostsearch-agent.mjs inspect --input <fixture.json>` to detect whether the fixture is a document corpus or a `SearchResult` payload without modifying any files. Good result: exit `0` with `"dry_run": true`, detected `"kind"`, and `"count"`.
2. **Run the fixed 12-query grounding evaluation (read-only):** Run `node scripts/ghostsearch-agent.mjs eval` to measure baseline vs GhostSearch `recall@3` across `JUDGED_WORKFLOW_QUERIES`. Good result: exit `0` with `"totalQueries": 12` and `"ghostsearchRecallAt3": 1` exceeding `"baselineRecallAt3"`.
3. **Index and query a local document corpus (read-only):** Run `node scripts/ghostsearch-agent.mjs search --input <corpus.json> --query "<query>"` to index documents in memory and execute full-text retrieval. Good result: exit `0` with ranked `"hits"`, `"totalHits"`, and `"queryTimeMs"`.
4. **Execute a cited document workflow (read-only):** Run `node scripts/ghostsearch-agent.mjs workflow --input <corpus.json> --query "<query>"` to evaluate confidence thresholds and generate deterministic snippet `evidenceHash` citations. Good result: exit `0` with `"status": "COMPLETED"`, `"rowsApproved"`, and `"citations"`.
5. **Preview search-result repairs and stop for human approval (no disk writes):** Run `node scripts/ghostsearch-agent.mjs repair --input <result.json> --out <repaired.json>` without `--approve` to inspect `scoreBefore -> scoreAfter` and planned fixes. Good result: exit `0` with `"dry_run": true`, `"requires_approval": true`, and `"APPROVAL REQUIRED: pass --approve to write repaired output."`.
6. **Apply approved repair and verify build + tests:** After explicit human confirmation, run `node scripts/ghostsearch-agent.mjs repair --input <result.json> --out <repaired.json> --approve` followed by `npm run typecheck && npm run build && npm test`. Good result: exit `0`, repaired result achieves `"scoreAfter": 100`, repeat runs are idempotent, and all `node --test` suites pass.
