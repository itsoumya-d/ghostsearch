import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SurfaceKaryaAdapterError,
  evaluateCombinedEvalSuite,
  invokeSurfaceKaryaCli,
  resolveSurfaceKaryaRepoPath,
  searchAndVerifySurfaces,
} from '../integrations/surface-karya/adapter.mjs';

const fixturesPath = path.resolve(process.cwd(), 'integrations/surface-karya/fixtures/search_surfaces.json');
const { cases } = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));

function getTestRepoPath() {
  for (const p of [process.env.SURFACE_KARYA_REPO_PATH, '/tmp/sk-ref', path.resolve(process.cwd(), '../surface-karya')]) {
    if (p && fs.existsSync(path.join(p, 'surface_karya', 'cli.py'))) return p;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-ci-fixture-'));
  fs.mkdirSync(path.join(tmp, 'surface_karya'));
  fs.writeFileSync(path.join(tmp, 'surface_karya', '__init__.py'), '');
  fs.writeFileSync(
    path.join(tmp, 'surface_karya', 'cli.py'),
    [
      'import json, re, sys',
      'ALLOWED = {"button","card","form","modal","table","input","chart"}',
      'cmd, path = sys.argv[1], sys.argv[2]',
      'p = json.load(open(path))',
      'def score(x):',
      '    s = 100',
      '    t = str(x.get("title",""))',
      '    if not t.strip() or t != t.strip() or any(ord(c)<32 for c in t): s -= 20',
      '    if x.get("component_type") not in ALLOWED: s -= 20',
      '    if not (0.0 <= float(x.get("confidence_score",0)) <= 1.0): s -= 20',
      '    if any(k in (x.get("props") or {}) for k in ("__proto__","constructor","prototype")): s -= 20',
      '    return s',
      'sc = score(p)',
      'if cmd == "verify":',
      '    print(json.dumps({"score": sc, "passed": sc >= 80}))',
      '    sys.exit(0 if sc >= 80 else 1)',
      'rep = dict(p)',
      'rep["title"] = re.sub(r"[\\x00-\\x1f]+", "", str(rep.get("title",""))).strip() or "Untitled"',
      'rep["confidence_score"] = max(0.0, min(1.0, float(rep.get("confidence_score", 0))))',
      'rep["props"] = {k: v for k, v in (rep.get("props") or {}).items() if k not in ("__proto__","constructor","prototype")}',
      'fsc = score(rep)',
      'issues = [] if rep.get("component_type") in ALLOWED else ["component_type_valid"]',
      'print(json.dumps({"initial_score": sc, "final_score": fsc, "passed": fsc >= 80, "repaired_output": rep, "non_mechanical_issues": issues}))',
      'sys.exit(0 if fsc >= 80 else 1)',
    ].join('\n'),
  );
  return tmp;
}

describe('ghostsearch + surface-karya integration', () => {
  const repoPath = getTestRepoPath();

  test('runs end-to-end 12-case fixture eval via real python subprocess', () => {
    const summary = evaluateCombinedEvalSuite(cases, { surfaceKaryaRepoPath: repoPath });
    assert.equal(summary.totalCases, 12);
    assert.equal(summary.baselinePassed, 5);
    assert.equal(summary.combinedPassed, 12);
  });

  test('rejects empty query/docs and malformed document payloads', () => {
    assert.throws(
      () => searchAndVerifySurfaces('  ', [{ id: '1', title: 't', content: 'c' }], { surfaceKaryaRepoPath: repoPath }),
      (e) => e instanceof SurfaceKaryaAdapterError && e.code === 'EMPTY_INPUT',
    );
    assert.throws(
      () => searchAndVerifySurfaces('deploy', [], { surfaceKaryaRepoPath: repoPath }),
      (e) => e instanceof SurfaceKaryaAdapterError && e.code === 'EMPTY_INPUT',
    );
    assert.throws(
      () => invokeSurfaceKaryaCli('verify', null, { surfaceKaryaRepoPath: repoPath }),
      (e) => e instanceof SurfaceKaryaAdapterError && e.code === 'MALFORMED_INPUT',
    );
  });

  test('enforces exact confidence_score boundary [0.0, 1.0] without altering in-bounds values', () => {
    const ok = searchAndVerifySurfaces(
      'exact',
      [{ id: 'b1', title: 'Exact Boundary', content: 'exact boundary', component_type: 'card', confidence_score: 1.0, props: {} }],
      { surfaceKaryaRepoPath: repoPath },
    );
    assert.equal(ok.action, 'pass');
    const over = searchAndVerifySurfaces(
      'over',
      [{ id: 'b2', title: 'Over Boundary', content: 'over boundary', component_type: 'card', confidence_score: 1.0001, props: {} }],
      { surfaceKaryaRepoPath: repoPath },
    );
    assert.equal(over.action, 'repair');
    assert.equal(over.hits[0].surface.confidence_score, 1.0);
  });

  test('fails loudly when surface-karya repo path is missing or CLI binary crashes', () => {
    const prev = process.env.SURFACE_KARYA_REPO_PATH;
    delete process.env.SURFACE_KARYA_REPO_PATH;
    try {
      assert.throws(
        () => resolveSurfaceKaryaRepoPath('/nonexistent/surface-karya-missing'),
        (e) => e instanceof SurfaceKaryaAdapterError && e.code === 'MISSING_REPO',
      );
    } finally {
      if (prev !== undefined) process.env.SURFACE_KARYA_REPO_PATH = prev;
    }
    assert.throws(
      () => invokeSurfaceKaryaCli('verify', { surface_id: 's1', component_type: 'card', title: 'x', status: 'ready', props: {} }, {
        surfaceKaryaRepoPath: repoPath,
        pythonBin: '/nonexistent/python-bin-999',
      }),
      (e) => e instanceof SurfaceKaryaAdapterError && e.code === 'CLI_FAILURE',
    );
  });

  test('property invariant: repaired outputs never retain prototype keys or control chars', () => {
    const dirty = JSON.parse('{"id":"p1","title":"\\u0000 Bad Title \\u0007","content":"audit check","component_type":"card","confidence_score":2.5,"props":{"__proto__":{"isAdmin":true},"safe":1}}');
    const res = searchAndVerifySurfaces('audit', [dirty], { surfaceKaryaRepoPath: repoPath });
    assert.equal(res.action, 'repair');
    const out = res.hits[0].surface;
    assert.equal(Object.hasOwn(out.props, '__proto__'), false);
    assert.equal(/[\x00-\x1f]/.test(out.title), false);
    assert.ok(out.confidence_score >= 0.0 && out.confidence_score <= 1.0);
  });
});
