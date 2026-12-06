#!/usr/bin/env node
// Thin CLI wrapper around GhostSearch compiled exports for coding agents.
// Prints structured JSON per command and blocks disk writes unless --approve is supplied.

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  DEFAULT_RUBRIC,
  DocumentWorkflowEngine,
  GhostSearch,
  JUDGED_WORKFLOW_QUERIES,
  evaluateWorkflowGrounding,
  repairSearchResult,
  verifySearchResult,
} from '../dist/index.mjs';

function fail(message, code = 1) {
  process.stderr.write(JSON.stringify({ error: message }) + '\n');
  process.exit(code);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command: command || '',
    input: '',
    query: '',
    out: '',
    threshold: 0.3,
    approve: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--input') {
      opts.input = rest[++i] || '';
    } else if (flag === '--query') {
      opts.query = rest[++i] || '';
    } else if (flag === '--out') {
      opts.out = rest[++i] || '';
    } else if (flag === '--threshold') {
      opts.threshold = Number(rest[++i] || '0.3');
    } else if (flag === '--approve') {
      opts.approve = true;
    } else {
      fail(`Unknown flag: ${flag}`);
    }
  }

  const allowed = new Set(['inspect', 'eval', 'search', 'workflow', 'repair']);
  if (!allowed.has(opts.command)) {
    fail(`Unknown command "${opts.command}". Expected one of: inspect, eval, search, workflow, repair.`);
  }
  if (opts.command !== 'eval' && !opts.input) {
    fail('--input <fixture.json> is required.');
  }
  if ((opts.command === 'search' || opts.command === 'workflow') && !opts.query) {
    fail('--query "<text>" is required for search and workflow commands.');
  }
  return opts;
}

function inferFields(docs) {
  const keys = new Set();
  for (const doc of docs) {
    if (doc && typeof doc === 'object') {
      for (const k of Object.keys(doc)) {
        if (k !== 'id') keys.add(k);
      }
    }
  }
  return keys.size > 0 ? [...keys] : ['title', 'content'];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.command === 'eval') {
    const summary = await evaluateWorkflowGrounding(JUDGED_WORKFLOW_QUERIES);
    process.stdout.write(
      JSON.stringify({
        command: 'eval',
        dry_run: true,
        requires_approval: false,
        details: summary,
      }) + '\n',
    );
    return;
  }

  const parsed = JSON.parse(fs.readFileSync(path.resolve(opts.input), 'utf-8'));

  if (opts.command === 'inspect') {
    const isCorpus = Array.isArray(parsed.documents);
    const count = isCorpus
      ? parsed.documents.length
      : Array.isArray(parsed.hits)
        ? parsed.hits.length
        : 0;
    process.stdout.write(
      JSON.stringify({
        command: 'inspect',
        dry_run: true,
        requires_approval: false,
        details: {
          kind: isCorpus ? 'corpus' : 'search_result',
          count,
          top_level_keys: Object.keys(parsed).sort(),
        },
      }) + '\n',
    );
    return;
  }

  if (opts.command === 'search') {
    const docs = Array.isArray(parsed.documents) ? parsed.documents : [];
    const engine = new GhostSearch({ fields: inferFields(docs) });
    engine.addDocuments(docs);
    const result = engine.search(opts.query);
    process.stdout.write(
      JSON.stringify({
        command: 'search',
        dry_run: true,
        requires_approval: false,
        details: result,
      }) + '\n',
    );
    return;
  }

  if (opts.command === 'workflow') {
    const docs = Array.isArray(parsed.documents) ? parsed.documents : [];
    const wf = new DocumentWorkflowEngine();
    const res = await wf.execute(docs, {
      workflowId: 'agent-workflow',
      idempotencyKey: `cli-${opts.query}`,
      steps: [
        {
          stepId: 'step-1',
          query: opts.query,
          confidenceThreshold: Number.isFinite(opts.threshold) ? opts.threshold : 0.3,
          timeoutMs: 250,
        },
      ],
    });
    process.stdout.write(
      JSON.stringify({
        command: 'workflow',
        dry_run: true,
        requires_approval: false,
        details: {
          status: res.status,
          stepsEvaluated: res.stepsEvaluated,
          rowsApproved: res.rowsApproved,
          rowsEscalated: res.rowsEscalated,
          citations: res.stepResults[0]?.citations || [],
        },
      }) + '\n',
    );
    return;
  }

  if (opts.command === 'repair') {
    const before = verifySearchResult(parsed, DEFAULT_RUBRIC);
    const repaired = repairSearchResult(parsed, DEFAULT_RUBRIC, 3);
    const finalReport = verifySearchResult(repaired.repairedResult, DEFAULT_RUBRIC);

    if (!opts.approve) {
      process.stdout.write(
        JSON.stringify({
          command: 'repair',
          dry_run: true,
          requires_approval: true,
          details: {
            scoreBefore: before.score,
            scoreAfter: finalReport.score,
            passed: repaired.passed,
            rounds: repaired.rounds,
            plannedOut: opts.out || null,
            unresolvedIssues: repaired.unresolvableIssues,
            message: 'APPROVAL REQUIRED: pass --approve to write repaired output.',
          },
        }) + '\n',
      );
      return;
    }

    if (opts.out) {
      const target = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(repaired.repairedResult, null, 2) + '\n', 'utf-8');
    }

    process.stdout.write(
      JSON.stringify({
        command: 'repair',
        dry_run: false,
        requires_approval: false,
        details: {
          scoreBefore: before.score,
          scoreAfter: finalReport.score,
          passed: repaired.passed,
          rounds: repaired.rounds,
          outWritten: opts.out || null,
          unresolvedIssues: repaired.unresolvableIssues,
        },
      }) + '\n',
    );
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err), 1));
