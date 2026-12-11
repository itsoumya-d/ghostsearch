import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateCombinedEvalSuite } from './adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(here, 'fixtures', 'search_surfaces.json');
const { cases } = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

const summary = evaluateCombinedEvalSuite(cases);
console.log(
  `ghostsearch+surface-karya eval: baseline=${summary.baselinePassed}/${summary.totalCases} -> combined=${summary.combinedPassed}/${summary.totalCases}`,
);
for (const row of summary.details) {
  console.log(`  ${row.id}: action=${row.action} (expected=${row.expectedAction}) topScore=${row.topScore} ok=${row.ok}`);
}
if (summary.combinedPassed !== summary.totalCases) {
  process.exitCode = 1;
}
