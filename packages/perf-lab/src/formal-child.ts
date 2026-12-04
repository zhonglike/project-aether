// M26-ACTION-01 — formal benchmark child entry (one independent run).
// Usage: tsx formal-child.ts <opts.json> <result.json>
// Writes { pid, report } on success; { pid, error, load, classification }
// on failure (exit 1). The parent retains the record either way.
import * as fs from 'node:fs';
import { runBenchmark, type BenchmarkFailureInfo, type BenchmarkOptions } from './benchmark.js';
import { classifyRun, type LoadThresholds } from './load-monitor.js';

const [optsFile, outFile] = process.argv.slice(2);
if (!optsFile || !outFile) {
  console.error('usage: formal-child <opts.json> <result.json>');
  process.exit(2);
}
const input = JSON.parse(fs.readFileSync(optsFile, 'utf8')) as { benchmark?: BenchmarkOptions; thresholds?: LoadThresholds };
try {
  const report = await runBenchmark({ ...(input.benchmark ?? {}), loadThresholds: input.thresholds });
  fs.writeFileSync(outFile, JSON.stringify({ pid: process.pid, report, load: report.load ?? null, classification: report.classification }));
} catch (e) {
  const err = e instanceof Error ? e : new Error(String(e));
  const info = err as Error & Partial<BenchmarkFailureInfo>;
  const load = info.loadWindow ?? null;
  const classification = info.classification ?? classifyRun({ completed: false, error: err.message, load, thresholds: input.thresholds });
  fs.writeFileSync(outFile, JSON.stringify({ pid: process.pid, error: err.message, load, classification }));
  process.exit(1);
}
