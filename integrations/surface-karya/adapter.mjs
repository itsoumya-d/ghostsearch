import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GhostSearch } from '../../dist/index.mjs';

export class SurfaceKaryaAdapterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SurfaceKaryaAdapterError';
    this.code = code;
  }
}

export function resolveSurfaceKaryaRepoPath(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.SURFACE_KARYA_REPO_PATH,
    path.resolve(process.cwd(), '../surface-karya'),
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'surface_karya', 'cli.py'))) {
      return path.resolve(dir);
    }
  }
  throw new SurfaceKaryaAdapterError(
    'MISSING_REPO',
    'surface-karya checkout not found; set SURFACE_KARYA_REPO_PATH to a directory containing surface_karya/cli.py',
  );
}

export function invokeSurfaceKaryaCli(command, payload, options = {}) {
  if (!['verify', 'repair'].includes(command)) {
    throw new SurfaceKaryaAdapterError('INVALID_COMMAND', `Unsupported surface-karya CLI command: ${command}`);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new SurfaceKaryaAdapterError('MALFORMED_INPUT', 'Surface payload must be a non-null plain object');
  }
  if (typeof options.cliRunner === 'function') {
    return options.cliRunner(command, payload);
  }
  const repoPath = resolveSurfaceKaryaRepoPath(options.surfaceKaryaRepoPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-sk-'));
  const jsonFile = path.join(tmpDir, 'payload.json');
  try {
    fs.writeFileSync(jsonFile, JSON.stringify(payload), 'utf8');
    const pythonBin = options.pythonBin || 'python3';
    const env = {
      ...process.env,
      PYTHONPATH: process.env.PYTHONPATH ? `${repoPath}${path.delimiter}${process.env.PYTHONPATH}` : repoPath,
    };
    try {
      const stdout = execFileSync(pythonBin, ['-m', 'surface_karya.cli', command, jsonFile], {
        env,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 10_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(stdout);
    } catch (err) {
      if (err && typeof err.status === 'number' && err.status === 1 && err.stdout) {
        return JSON.parse(String(err.stdout));
      }
      const stderr = err && err.stderr ? String(err.stderr).trim() : String(err?.message || err);
      throw new SurfaceKaryaAdapterError('CLI_FAILURE', `surface-karya ${command} failed: ${stderr}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function documentToSurfacePayload(doc, score) {
  if (!doc || typeof doc !== 'object' || typeof doc.id !== 'string' || !doc.id.trim()) {
    throw new SurfaceKaryaAdapterError('MALFORMED_INPUT', 'Document must contain a non-empty string id');
  }
  return {
    surface_id: `search-hit-${doc.id}`,
    component_type: typeof doc.component_type === 'string' ? doc.component_type : 'card',
    title: doc.title ?? '',
    status: typeof doc.status === 'string' ? doc.status : 'ready',
    confidence_score: typeof doc.confidence_score === 'number' ? doc.confidence_score : Math.min(1, Math.max(0, score || 0.85)),
    props: doc.props && typeof doc.props === 'object' ? doc.props : { snippet: String(doc.content || '').slice(0, 80) },
  };
}

export function searchAndVerifySurfaces(query, documents, options = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new SurfaceKaryaAdapterError('EMPTY_INPUT', 'query must be a non-empty string');
  }
  if (!Array.isArray(documents) || documents.length === 0) {
    throw new SurfaceKaryaAdapterError('EMPTY_INPUT', 'documents must be a non-empty array');
  }
  const search = new GhostSearch({ allowEval: true, fields: ['title', 'content'] });
  search.addDocuments(
    documents.map((d) => ({
      ...d,
      title: String(d?.title ?? ''),
      content: String(d?.content ?? ''),
    })),
  );
  const res = search.search(query, { limit: options.limit ?? 5 });
  if (res.hits.length === 0) {
    return { query, hits: [], action: 'no_hit', passedCount: 0, repairedCount: 0, escalatedCount: 0 };
  }
  const evaluated = [];
  let passedCount = 0;
  let repairedCount = 0;
  let escalatedCount = 0;
  for (const hit of res.hits) {
    const surface = documentToSurfacePayload(hit.document, hit.score);
    const verifyRes = invokeSurfaceKaryaCli('verify', surface, options);
    if (verifyRes.score === 100) {
      passedCount += 1;
      evaluated.push({ id: hit.id, action: 'pass', initialScore: verifyRes.score, finalScore: verifyRes.score, surface });
      continue;
    }
    const repairRes = invokeSurfaceKaryaCli('repair', surface, options);
    const finalScore = repairRes.final_score ?? verifyRes.score;
    const issues = repairRes.non_mechanical_issues || [];
    if (finalScore === 100 && issues.length === 0) {
      repairedCount += 1;
      evaluated.push({ id: hit.id, action: 'repair', initialScore: verifyRes.score, finalScore, surface: repairRes.repaired_output });
    } else {
      escalatedCount += 1;
      evaluated.push({ id: hit.id, action: 'escalate', initialScore: verifyRes.score, finalScore, nonMechanical: issues });
    }
  }
  const primary = evaluated[0];
  return { query, hits: evaluated, action: primary.action, passedCount, repairedCount, escalatedCount };
}

export function evaluateCombinedEvalSuite(cases, options = {}) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new SurfaceKaryaAdapterError('EMPTY_INPUT', 'cases must be a non-empty array');
  }
  let baselinePassed = 0;
  let combinedPassed = 0;
  const details = [];
  for (const c of cases) {
    const out = searchAndVerifySurfaces(c.query, c.documents, options);
    if (c.expectedAction === 'pass' || c.expectedAction === 'no_hit') {
      baselinePassed += 1;
    }
    const topScore = out.hits[0]?.finalScore ?? 0;
    const ok = out.action === c.expectedAction && (c.expectedAction === 'no_hit' || topScore >= c.expectedFinalScoreMin);
    if (ok) combinedPassed += 1;
    details.push({ id: c.id, action: out.action, expectedAction: c.expectedAction, topScore, ok });
  }
  return { totalCases: cases.length, baselinePassed, combinedPassed, details };
}
