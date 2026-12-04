// M32-ACTION-01 positive control: run the integration matrix with two
// external CPU burners (separate processes, NOT in any suite's process
// tree) saturating the VM. Under methodology qa-matrix-v2-external-load
// the suites must classify CONTAMINATED — proving the gate detects
// real external load instead of rubber-stamping.
// Writes docs/evidence/m32/matrix-report-burner-control.json and a
// meta sidecar (burner PIDs + pre-run busy measurement).
// Run: npx tsx tests/m32-matrix-burner-control.mts
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runMatrix, DEFAULT_BUDGETS, INTEGRATION_MATRIX } from '../packages/qa-lab/src/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const head = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();
const evidenceDir = path.join(repoRoot, 'docs/evidence/m32');
mkdirSync(evidenceDir, { recursive: true });

function aggregateBusyRatio(ms: number): Promise<number> {
  const read = () => {
    const line = readFileSync('/proc/stat', 'utf8').split('\n').find((l) => l.startsWith('cpu '))!;
    const n = line.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = n.reduce((a, b) => a + b, 0);
    return { total, busy: total - n[3]! - n[4]! };
  };
  const a = read();
  return new Promise((res) => setTimeout(() => {
    const b = read();
    res(b.total > a.total ? (b.busy - a.busy) / (b.total - a.total) : 0);
  }, ms));
}

const burners: ChildProcess[] = [];
for (let i = 0; i < 2; i++) {
  burners.push(spawn(process.execPath, ['-e', 'while (true) {}'], { stdio: 'ignore' }));
}
const burnerPids = burners.map((b) => b.pid);
console.log('burners started:', burnerPids.join(', '));
// Let burners reach steady state, then prove they are actually burning.
await new Promise((r) => setTimeout(r, 2000));
const preRunBusyRatio = await aggregateBusyRatio(2000);
console.log(`pre-run system busy ratio with burners: ${(preRunBusyRatio * 100).toFixed(1)}% of capacity`);
if (preRunBusyRatio < 0.2) {
  console.error('CONTROL INVALID: burners did not measurably load the system');
  for (const b of burners) b.kill('SIGKILL');
  process.exit(2);
}

let report;
try {
  report = await runMatrix({
    cwd: repoRoot,
    suites: INTEGRATION_MATRIX,
    budgets: DEFAULT_BUDGETS,
    repoHead: head,
    onProgress: (m) => console.log(m),
  });
} finally {
  for (const b of burners) b.kill('SIGKILL');
}

writeFileSync(path.join(evidenceDir, 'matrix-report-burner-control.json'), JSON.stringify(report, null, 2));
writeFileSync(path.join(evidenceDir, 'burner-control-meta.json'), JSON.stringify({
  purpose: 'M32-ACTION-01 positive control: 2 external CPU burners (node busy loops) running during the full 7-suite matrix; suites must classify CONTAMINATED under qa-matrix-v2-external-load',
  burnerPids,
  burnerCommand: 'node -e "while (true) {}"',
  preRunBusyRatio: Math.round(preRunBusyRatio * 10000) / 10000,
  repoHead: head,
  matrixStartedAt: report.startedAt,
  matrixFinishedAt: report.finishedAt,
  summary: report.summary,
  perSuite: report.results.map((r) => ({
    suite: r.suite,
    verdict: r.evaluation.verdict,
    environmentClass: r.evaluation.environmentClass,
    stealPct: r.externalLoad.stealPct,
    externalShare: r.externalLoad.externalShare,
    durationMs: r.durationMs,
  })),
}, null, 2));
console.log('control summary:', JSON.stringify(report.summary));
const allContaminated = report.results.every((r) => r.evaluation.environmentClass === 'CONTAMINATED');
console.log(allContaminated ? 'POSITIVE CONTROL OK: all suites CONTAMINATED under external burners' : 'POSITIVE CONTROL FAILED: some suite not CONTAMINATED');
process.exit(allContaminated ? 0 : 1);
