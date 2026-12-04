// M26 evidence benchmark (M26-ACTION-01 formal form): runs the formal
// benchmark — independent child processes until >=3 VALID runs (max 5
// attempts), every attempt retained with its load window and
// classification. Writes per-run reports + formal aggregate +
// reproducibility record to docs/evidence/m26/. Evidence class on this
// VM is automated-load (no renderer in-process); GPU stays
// NOT_VERIFIED. Run: npx tsx tests/m26-benchmark.mts
import { mkdirSync, writeFileSync } from 'node:fs';
import { renderReportSummary, runFormalBenchmark } from '../packages/perf-lab/src/index.js';

const OUT = 'docs/evidence/m26';
mkdirSync(OUT, { recursive: true });

const t0 = Date.now();
const result = await runFormalBenchmark({
  benchmark: { measureLegacyDryRun: true },
  runTimeoutMs: 900_000,
  onProgress: (m) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`),
});

for (const r of result.records) {
  if (r.report) writeFileSync(`${OUT}/perf-report-${r.runId}.json`, JSON.stringify(r.report, null, 2));
}
const firstValid = result.records.find((r) => r.classification.classification === 'VALID' && r.report);
if (firstValid?.report) {
  writeFileSync(`${OUT}/perf-report.json`, JSON.stringify(firstValid.report, null, 2));
  writeFileSync(`${OUT}/perf-summary.md`, renderReportSummary(firstValid.report));
}
writeFileSync(`${OUT}/formal-benchmark.json`, JSON.stringify({
  methodologyHash: result.methodologyHash,
  aggregate: result.aggregate,
  records: result.records.map((r) => ({
    runId: r.runId, attempt: r.attempt, pid: r.pid,
    startedAt: r.startedAt, endedAt: r.endedAt,
    classification: r.classification,
    reportHash: r.report?.reportHash ?? null,
    loadSummary: r.load?.summary ?? null,
    parallelTaskState: r.load?.parallelTaskState ?? null,
    error: r.error ?? null,
  })),
}, null, 2));
writeFileSync(`${OUT}/reproducibility.json`, JSON.stringify({
  methodologyHash: result.methodologyHash,
  tolerance: 'p50 25% relative or 0.1ms floor; mean/p95/p99 25% relative or 0.5ms absolute floor; max/min recorded not gated; counts/hashes exact; CONTAMINATED/INVALID runs excluded from claims',
  validRuns: result.records.filter((r) => r.classification.classification === 'VALID').map((r) => r.report?.reportHash),
  pairwise: result.aggregate.pairwise,
  formalPass: result.aggregate.formalPass,
  failures: result.aggregate.failures,
}, null, 2));

console.log(`formalPass=${result.aggregate.formalPass} valid=${result.aggregate.validCount} contaminated=${result.aggregate.contaminatedCount} invalid=${result.aggregate.invalidCount}`);
if (!result.aggregate.formalPass) {
  console.error(`FORMAL BENCHMARK FAILURES:\n${result.aggregate.failures.join('\n')}`);
  process.exit(1);
}
console.log('M26 FORMAL BENCHMARK PASS');
