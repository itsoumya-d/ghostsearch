import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const CLI_PATH = path.join(REPO_ROOT, 'scripts', 'ghostsearch-agent.mjs');
const SKILL_PATH = path.join(REPO_ROOT, 'skills', 'ghostsearch', 'SKILL.md');
const README_PATH = path.join(REPO_ROOT, 'README.md');

function runSkillCli(args) {
  const out = execFileSync('node', [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  });
  return JSON.parse(out);
}

describe('GhostSearch Agent Skill & CLI Wrapper', () => {
  it('contains >=5 numbered executable steps in skills/ghostsearch/SKILL.md and Use it from an agent in README.md', () => {
    const skillText = fs.readFileSync(SKILL_PATH, 'utf-8');
    const stepMatches = skillText.match(/^[1-9]\.\s+\*\*/gm) || [];
    assert.ok(stepMatches.length >= 5, `Expected >=5 steps, got ${stepMatches.length}`);
    assert.ok(skillText.includes('scripts/ghostsearch-agent.mjs'));
    assert.ok(skillText.includes('--approve'));

    const readmeText = fs.readFileSync(README_PATH, 'utf-8');
    assert.ok(readmeText.includes('## Use it from an agent'));
  });

  it('runs inspect, eval, search, workflow, dry-run repair, and approved repair end-to-end', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostsearch-skill-'));
    try {
      const corpusFile = path.join(tmpDir, 'corpus.json');
      const resultFile = path.join(tmpDir, 'broken-result.json');
      const repairedFile = path.join(tmpDir, 'repaired-result.json');

      fs.writeFileSync(
        corpusFile,
        JSON.stringify(
          {
            documents: [
              { id: 'doc-1', title: 'Vendor MSA Addendum', content: 'Change of control requires 30 days written notice before assignment.' },
              { id: 'doc-2', title: 'Property Lease', content: 'Commercial lease termination requires 90 days notice and escrow reconciliation.' },
              { id: 'doc-3', title: 'Cyber Policy', content: 'Data breach notifications must dispatch within 72 hours of awareness.' },
            ],
          },
          null,
          2,
        ),
        'utf-8',
      );

      fs.writeFileSync(
        resultFile,
        JSON.stringify(
          {
            hits: [
              { id: 'doc-1', document: { title: 'Vendor MSA' }, score: 1.85 },
              { id: 'doc-2', document: { title: 'Lease' }, score: -0.5 },
            ],
            totalHits: 1,
            queryTimeMs: -3,
          },
          null,
          2,
        ),
        'utf-8',
      );

      // Step 1: inspect corpus (read-only)
      const inspectRes = runSkillCli(['inspect', '--input', corpusFile]);
      assert.equal(inspectRes.command, 'inspect');
      assert.equal(inspectRes.dry_run, true);
      assert.equal(inspectRes.details.kind, 'corpus');
      assert.equal(inspectRes.details.count, 3);

      // Step 2: eval across 12 judged grounding queries
      const evalRes = runSkillCli(['eval']);
      assert.equal(evalRes.command, 'eval');
      assert.equal(evalRes.details.totalQueries, 12);
      assert.equal(evalRes.details.ghostsearchRecallAt3, 1);
      assert.ok(evalRes.details.ghostsearchRecallAt3 > evalRes.details.baselineRecallAt3);

      // Step 3: search local corpus
      const searchRes = runSkillCli(['search', '--input', corpusFile, '--query', 'written notice']);
      assert.equal(searchRes.command, 'search');
      assert.equal(searchRes.dry_run, true);
      assert.ok(searchRes.details.hits.length >= 1);
      assert.equal(searchRes.details.hits[0].id, 'doc-1');

      // Step 4: cited workflow execution
      const wfRes = runSkillCli(['workflow', '--input', corpusFile, '--query', 'breach 72 hours']);
      assert.equal(wfRes.command, 'workflow');
      assert.equal(wfRes.details.status, 'COMPLETED');
      assert.equal(wfRes.details.rowsApproved, 1);
      assert.equal(wfRes.details.citations[0].docId, 'doc-3');

      // Step 5a: repair dry-run without --approve touches no disk file
      const dryRepair = runSkillCli(['repair', '--input', resultFile, '--out', repairedFile]);
      assert.equal(dryRepair.command, 'repair');
      assert.equal(dryRepair.dry_run, true);
      assert.equal(dryRepair.requires_approval, true);
      assert.ok(dryRepair.details.scoreBefore < 80);
      assert.equal(dryRepair.details.scoreAfter, 100);
      assert.equal(fs.existsSync(repairedFile), false);

      // Step 5b: repair --approve writes repaired output and stays idempotent
      const applied1 = runSkillCli(['repair', '--input', resultFile, '--out', repairedFile, '--approve']);
      assert.equal(applied1.dry_run, false);
      assert.equal(applied1.requires_approval, false);
      assert.equal(applied1.details.passed, true);
      assert.equal(applied1.details.scoreAfter, 100);
      assert.equal(fs.existsSync(repairedFile), true);

      const firstContent = fs.readFileSync(repairedFile, 'utf-8');
      runSkillCli(['repair', '--input', resultFile, '--out', repairedFile, '--approve']);
      assert.equal(fs.readFileSync(repairedFile, 'utf-8'), firstContent);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exits non-zero on missing required flags or unknown command', () => {
    assert.throws(() => runSkillCli(['search', '--query', 'test']), /input|required/i);
    assert.throws(() => runSkillCli(['bad-cmd']), /unknown|command/i);
  });
});
