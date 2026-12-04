// M26-ACTION-01 — formal benchmark: >=3 independent-process VALID runs.
//
// Each attempt runs in a fresh child process (formal-child.ts) so JIT /
// WASM / heap state never leaks between runs. ALL attempts are retained
// as records — VALID, CONTAMINATED, and INVALID (including timeouts
// and child crashes) — and only VALID runs enter the aggregate.
// formalPass requires >= requiredValidRuns VALID runs whose reports
// pairwise satisfy compareReports (which itself refuses non-VALID
// reports). Contaminated numbers are reported for diagnosis but can
// never manufacture a pass.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchmarkOptions } from './benchmark.js';
import {
  FORMAL_METHODOLOGY, classifyRun,
  type LoadThresholds, type LoadWindow, type RunClassification,
} from './load-monitor.js';
import { compareReports, type PerfReport } from './report.js';
import { median } from './stats.js';

export interface BenchmarkRunRecord {
  runId: string;
  attempt: number;
  pid: number | null;
  startedAt: string;
  endedAt: string;
  classification: RunClassification;
  load: LoadWindow | null;
  report: PerfReport | null;
  error?: string;
  stderrTail?: string;
}

export interface FormalSceneAggregate {
  sceneId: string;
  validRuns: number;
  warmP50Median: number;
  warmP95Median: number;
  warmP95Min: number;
  warmP95Max: number;
  loadMsMedian: number;
}

export interface FormalAggregate {
  validCount: number;
  contaminatedCount: number;
  invalidCount: number;
  requiredValidRuns: number;
  formalPass: boolean;
  failures: string[];
  scenes: FormalSceneAggregate[];
  pairwise: { a: string; b: string; ok: boolean; failures: string[] }[];
}

export interface FormalBenchmarkResult {
  methodologyHash: string;
  records: BenchmarkRunRecord[];
  aggregate: FormalAggregate;
}

export interface FormalBenchmarkOptions {
  /** Serializable subset forwarded to each child run. */
  benchmark?: BenchmarkOptions;
  requiredValidRuns?: number;
  maxAttempts?: number;
  /** Per-child wall-clock budget; the child is killed past it. */
  runTimeoutMs?: number;
  thresholds?: LoadThresholds | undefined;
  onProgress?: (message: string) => void;
  /** Test seam: replace child-process execution. Production default
   * spawns formal-child.ts in a fresh process. */
  runner?: (attempt: number) => Promise<BenchmarkRunRecord>;
}

export function aggregateFormalRuns(
  records: BenchmarkRunRecord[],
  requiredValidRuns: number = FORMAL_METHODOLOGY.requiredValidRuns,
): FormalAggregate {
  const valid = records.filter((r) => r.classification.classification === 'VALID' && r.report);
  const contaminated = records.filter((r) => r.classification.classification === 'CONTAMINATED');
  const invalid = records.filter((r) => r.classification.classification === 'INVALID');
  const failures: string[] = [];
  if (valid.length < requiredValidRuns) {
    failures.push(`only ${valid.length} VALID runs (need ${requiredValidRuns}); ${contaminated.length} contaminated, ${invalid.length} invalid retained for diagnosis`);
  }
  const pairwise: FormalAggregate['pairwise'] = [];
  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      const cmp = compareReports(valid[i]!.report!, valid[j]!.report!);
      pairwise.push({ a: valid[i]!.runId, b: valid[j]!.runId, ok: cmp.ok, failures: cmp.failures });
      if (!cmp.ok) failures.push(`pairwise ${valid[i]!.runId} vs ${valid[j]!.runId}: ${cmp.failures.join('; ')}`);
    }
  }
  const sceneIds = new Set<string>();
  for (const r of valid) for (const s of r.report!.scenes) sceneIds.add(s.sceneId);
  const scenes: FormalSceneAggregate[] = [...sceneIds].sort().map((sceneId) => {
    const runs = valid.map((r) => r.report!.scenes.find((s) => s.sceneId === sceneId)).filter((s) => s !== undefined);
    const p95s = runs.map((s) => s!.warmFrame.p95);
    return {
      sceneId,
      validRuns: runs.length,
      warmP50Median: median(runs.map((s) => s!.warmFrame.p50)),
      warmP95Median: median(p95s),
      warmP95Min: p95s.length ? Math.min(...p95s) : 0,
      warmP95Max: p95s.length ? Math.max(...p95s) : 0,
      loadMsMedian: median(runs.map((s) => s!.loadMs)),
    };
  });
  return {
    validCount: valid.length,
    contaminatedCount: contaminated.length,
    invalidCount: invalid.length,
    requiredValidRuns,
    formalPass: failures.length === 0,
    failures,
    scenes,
    pairwise,
  };
}

function repoRoot(): string {
  // packages/perf-lab/src -> repo root
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
}

async function runChildAttempt(
  attempt: number,
  opts: FormalBenchmarkOptions,
): Promise<BenchmarkRunRecord> {
  const startedAt = new Date().toISOString();
  const runId = `formal-run-${attempt}`;
  const root = repoRoot();
  const childPath = path.join(root, 'packages/perf-lab/src/formal-child.ts');
  const tsxBin = path.join(root, 'node_modules/.bin/tsx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-formal-'));
  const optsFile = path.join(dir, 'opts.json');
  const outFile = path.join(dir, 'result.json');
  const timeoutMs = opts.runTimeoutMs ?? 900_000;
  try {
    fs.writeFileSync(optsFile, JSON.stringify({ benchmark: opts.benchmark ?? {}, thresholds: opts.thresholds }));
    const result = await new Promise<{ status: number | null; stderr: string; timedOut: boolean }>((resolve) => {
      const child = spawn(tsxBin, [childPath, optsFile, outFile], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-4000); });
      child.stdout.on('data', () => {});
      child.on('error', (e) => { clearTimeout(timer); resolve({ status: null, stderr: `${stderr}\nspawn error: ${e.message}`, timedOut }); });
      child.on('close', (status) => { clearTimeout(timer); resolve({ status, stderr, timedOut }); });
    });
    const endedAt = new Date().toISOString();
    interface ChildPayload { pid?: number; report?: PerfReport; load?: LoadWindow | null; classification?: RunClassification; error?: string }
    let payload: ChildPayload | null = null;
    try {
      payload = JSON.parse(fs.readFileSync(outFile, 'utf8')) as ChildPayload;
    } catch { payload = null; }
    if (!payload) {
      return {
        runId, attempt, pid: null, startedAt, endedAt,
        classification: classifyRun({
          completed: false, timedOut: result.timedOut,
          error: result.timedOut ? `child exceeded ${timeoutMs}ms budget and was killed` : `child produced no result (exit ${result.status})`,
          load: null, thresholds: opts.thresholds,
        }),
        load: null, report: null,
        error: result.timedOut ? 'child timeout' : `child exit ${result.status} without result`,
        stderrTail: result.stderr.slice(-1000),
      };
    }
    return {
      runId, attempt,
      pid: payload.pid ?? null,
      startedAt, endedAt,
      classification: payload.classification ?? classifyRun({ completed: false, error: payload.error ?? 'child reported no classification', load: payload.load ?? null, thresholds: opts.thresholds }),
      load: payload.load ?? payload.report?.load ?? null,
      report: payload.report ?? null,
      ...(payload.error ? { error: payload.error } : {}),
      ...(result.stderr ? { stderrTail: result.stderr.slice(-1000) } : {}),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runFormalBenchmark(opts: FormalBenchmarkOptions = {}): Promise<FormalBenchmarkResult> {
  const requiredValidRuns = opts.requiredValidRuns ?? FORMAL_METHODOLOGY.requiredValidRuns;
  const maxAttempts = opts.maxAttempts ?? FORMAL_METHODOLOGY.maxAttempts;
  const runner = opts.runner ?? ((attempt: number) => runChildAttempt(attempt, opts));
  const records: BenchmarkRunRecord[] = [];
  const progress = opts.onProgress ?? (() => {});
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    progress(`formal attempt ${attempt}/${maxAttempts}`);
    const record = await runner(attempt);
    records.push(record);
    progress(`attempt ${attempt}: ${record.classification.classification} (${record.classification.reasons.join('; ')})`);
    const validCount = records.filter((r) => r.classification.classification === 'VALID').length;
    if (validCount >= requiredValidRuns) break;
  }
  const { methodologyHash } = await import('./load-monitor.js');
  return {
    methodologyHash: methodologyHash(),
    records,
    aggregate: aggregateFormalRuns(records, requiredValidRuns),
  };
}
