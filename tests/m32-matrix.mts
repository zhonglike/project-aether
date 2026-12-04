// M32 integration matrix run: executes the cross-package matrix with
// environment fingerprint + external-load classification (methodology
// qa-matrix-v2-external-load) + budgets, writes
// docs/evidence/m32/matrix-report.json (+ failure records JSONL when
// failures exist). Run: npx tsx tests/m32-matrix.mts
import { writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runMatrix, DEFAULT_BUDGETS, INTEGRATION_MATRIX } from '../packages/qa-lab/src/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const head = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();

const report = await runMatrix({
  cwd: repoRoot,
  suites: INTEGRATION_MATRIX,
  budgets: DEFAULT_BUDGETS,
  repoHead: head,
  onProgress: (m) => console.log(m),
});

mkdirSync(path.join(repoRoot, 'docs/evidence/m32'), { recursive: true });
writeFileSync(path.join(repoRoot, 'docs/evidence/m32/matrix-report.json'), JSON.stringify(report, null, 2));
if (report.failures.length > 0) {
  writeFileSync(
    path.join(repoRoot, 'docs/evidence/m32/matrix-failures.jsonl'),
    report.failures.map((f) => JSON.stringify(f)).join('\n') + '\n',
  );
}
console.log('matrix summary:', JSON.stringify(report.summary));
process.exit(report.summary.pass === report.summary.total ? 0 : 1);
