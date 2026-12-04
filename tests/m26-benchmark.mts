// M26 evidence benchmark: full runBenchmark twice in SEPARATE processes
// (both runs are cold-process runs; a same-process second run would be
// JIT-warm and not comparable), then compareReports within the
// versioned tolerance (docs/M26_PERF_LAB.md). Writes report JSON +
// readable summary + reproducibility record to docs/evidence/m26/.
// Evidence class on this VM is automated-load (no renderer in-process);
// GPU stays NOT_VERIFIED.
// Run: npx tsx tests/m26-benchmark.mts
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { compareReports, renderReportSummary, runBenchmark, type PerfReport } from '../packages/perf-lab/src/index.js';

const OUT = 'docs/evidence/m26';
mkdirSync(OUT, { recursive: true });

const runArg = process.argv.find((a) => a.startsWith('--run='));
if (runArg) {
  const n = runArg.split('=')[1];
  const t0 = Date.now();
  const report = await runBenchmark({
    measureLegacyDryRun: true,
    onProgress: (s) => console.log(`  [run${n} ${Math.round((Date.now() - t0) / 1000)}s] ${s}`),
  });
  writeFileSync(`${OUT}/perf-report${n === '1' ? '' : `-run${n}`}.json`, JSON.stringify(report, null, 2));
  if (n === '1') writeFileSync(`${OUT}/perf-summary.md`, renderReportSummary(report));
  console.log(`run ${n} done: report ${report.reportHash.slice(0, 12)} in ${Math.round((Date.now() - t0) / 1000)}s`);
  process.exit(0);
}

for (const n of ['1', '2']) {
  console.log(`benchmark run ${n} (separate process)...`);
  const r = spawnSync('npx', ['tsx', 'tests/m26-benchmark.mts', `--run=${n}`], { stdio: 'inherit', timeout: 900_000 });
  if (r.status !== 0) {
    console.error(`benchmark run ${n} failed (status ${r.status})`);
    process.exit(1);
  }
}

const first = JSON.parse(readFileSync(`${OUT}/perf-report.json`, 'utf8')) as PerfReport;
const second = JSON.parse(readFileSync(`${OUT}/perf-report-run2.json`, 'utf8')) as PerfReport;
const cmp = compareReports(first, second);
writeFileSync(`${OUT}/reproducibility.json`, JSON.stringify({
  firstReportHash: first.reportHash,
  secondReportHash: second.reportHash,
  configHash: first.configHash,
  environmentFingerprint: first.environment.fingerprintHash,
  tolerance: 'p50 25% relative; mean/p95/p99 25% relative or 0.5ms absolute floor; max/min recorded not gated; counts/hashes exact',
  comparison: cmp,
}, null, 2));
console.log(`reproducible=${cmp.ok}`);
if (!cmp.ok) {
  console.error(`REPRODUCIBILITY FAILURES:\n${cmp.failures.join('\n')}`);
  process.exit(1);
}
console.log('M26 EVIDENCE BENCHMARK PASS');
