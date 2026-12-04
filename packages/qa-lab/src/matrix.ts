// M32 QA Lab — cross-package integration matrix.
//
// The matrix lists the suites that together cover cross-package
// behavior. The runner executes them serially (1.5-core VM) with hard
// timeouts, binds each run to an environment fingerprint + external-
// load classification (methodology qa-matrix-v2-external-load; the
// perf-lab LoadMonitor window is kept as secondary data), preserves
// failure records, and evaluates budgets. Execution uses real child
// processes — no simulation.
import { spawn } from 'node:child_process';
import { LoadMonitor, type LoadWindowSummary } from '@aether/perf-lab';
import { collectEnvironmentFingerprint, type EnvironmentFingerprint } from './fingerprint.js';
import { evaluateRun, type RunEvaluation, type SuiteBudget } from './budgets.js';
import {
  ExternalLoadMonitor, MATRIX_METHODOLOGY,
  type ExternalLoadResult, type ExternalLoadThresholds, DEFAULT_EXTERNAL_LOAD_THRESHOLDS,
} from './external-load.js';
import { makeFailureRecord, MemoryFailureStore, type FailureRecord } from './failure-record.js';
import type { QaEvidenceClass } from './evidence.js';

export interface MatrixSuite {
  suite: string;
  command: string[];
  /** Hard kill timeout for the child process. */
  timeoutMs: number;
  evidenceClass: QaEvidenceClass;
}

export const INTEGRATION_MATRIX: MatrixSuite[] = [
  { suite: '@aether/engine-core', command: ['pnpm', '--filter', '@aether/engine-core', 'test'], timeoutMs: 600000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/runtime', command: ['pnpm', '--filter', '@aether/runtime', 'test'], timeoutMs: 600000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/scripting', command: ['pnpm', '--filter', '@aether/scripting', 'test'], timeoutMs: 300000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/preview', command: ['pnpm', '--filter', '@aether/preview', 'test'], timeoutMs: 300000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/perf-lab', command: ['pnpm', '--filter', '@aether/perf-lab', 'test'], timeoutMs: 300000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/qa-lab', command: ['pnpm', '--filter', '@aether/qa-lab', 'test'], timeoutMs: 180000, evidenceClass: 'REAL-RUNTIME' },
  { suite: '@aether/core-host', command: ['pnpm', '--filter', '@aether/core-host', 'test'], timeoutMs: 600000, evidenceClass: 'REAL-RUNTIME' },
];

export interface MatrixRunResult {
  suite: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  evaluation: RunEvaluation;
  /** v2 external-load classification with raw tick evidence. */
  externalLoad: ExternalLoadResult;
  /** Secondary perf-lab load summary (availability etc.; not gated). */
  loadSummary: LoadWindowSummary | null;
  outputTail: string;
}

export interface MatrixReport {
  /** Classification methodology version; runs under different
   * methodologies are never compared as equals. */
  matrixMethodology: string;
  externalLoadThresholds: ExternalLoadThresholds;
  environment: EnvironmentFingerprint;
  results: MatrixRunResult[];
  failures: FailureRecord[];
  summary: { total: number; pass: number; correctness: number; performance: number; contamination: number; infra: number };
  startedAt: string;
  finishedAt: string;
}

function runChild(command: string[], cwd: string, timeoutMs: number, onSpawn?: (pid: number) => void): Promise<{ exitCode: number | null; timedOut: boolean; output: string; durationMs: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(command[0]!, command.slice(1), { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid !== undefined) onSpawn?.(child.pid);
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ exitCode: null, timedOut, output, durationMs: Date.now() - t0 });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, timedOut, output, durationMs: Date.now() - t0 });
    });
  });
}

export async function runMatrix(opts: {
  cwd: string;
  suites?: MatrixSuite[];
  budgets?: SuiteBudget[];
  repoHead?: string;
  onProgress?: (msg: string) => void;
}): Promise<MatrixReport> {
  const startedAt = new Date().toISOString();
  const environment = await collectEnvironmentFingerprint({ repoHead: opts.repoHead ?? '' });
  const suites = opts.suites ?? INTEGRATION_MATRIX;
  const budgetMap = new Map((opts.budgets ?? []).map((b) => [b.suite, b]));
  const store = new MemoryFailureStore();
  const results: MatrixRunResult[] = [];
  for (const s of suites) {
    opts.onProgress?.(`matrix: ${s.suite} ...`);
    const extMonitor = new ExternalLoadMonitor();
    await extMonitor.start();
    const monitor = new LoadMonitor();
    await monitor.start();
    monitor.beginMeasuredSpan();
    const run = await runChild(extMonitor.wrapCommand(s.command), opts.cwd, s.timeoutMs, (pid) => extMonitor.attach(pid));
    monitor.endMeasuredSpan();
    const load = monitor.stop();
    const externalLoad = await extMonitor.stop();
    const evaluation = evaluateRun(
      { suite: s.suite, completed: !run.timedOut && run.exitCode !== null, timedOut: run.timedOut, exitCode: run.exitCode, durationMs: run.durationMs, load, externalLoad },
      budgetMap.get(s.suite),
    );
    results.push({
      suite: s.suite,
      command: s.command.join(' '),
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      evaluation,
      externalLoad,
      loadSummary: load.summary,
      outputTail: run.output.slice(-4000),
    });
    if (evaluation.verdict !== 'pass') {
      store.append(makeFailureRecord({
        suite: s.suite,
        testName: s.suite,
        kind: evaluation.verdict,
        command: s.command.join(' '),
        exitCode: run.exitCode,
        timedOut: run.timedOut,
        durationMs: run.durationMs,
        environment,
        evidenceClass: s.evidenceClass,
        outputTail: run.output,
      }));
    }
    opts.onProgress?.(`matrix: ${s.suite} -> ${evaluation.verdict} (${Math.round(run.durationMs / 1000)}s, env ${evaluation.environmentClass}, steal ${externalLoad.stealPct?.toFixed(2) ?? 'n/a'}%, ext ${externalLoad.externalShare !== null ? (externalLoad.externalShare * 100).toFixed(1) : 'n/a'}%, acct ${externalLoad.treeAccounting})`);
  }
  const summary = { total: results.length, pass: 0, correctness: 0, performance: 0, contamination: 0, infra: 0 };
  for (const r of results) {
    if (r.evaluation.verdict === 'pass') summary.pass++;
    else summary[r.evaluation.verdict]++;
  }
  return {
    matrixMethodology: MATRIX_METHODOLOGY,
    externalLoadThresholds: DEFAULT_EXTERNAL_LOAD_THRESHOLDS,
    environment, results, failures: store.all(), summary, startedAt, finishedAt: new Date().toISOString(),
  };
}
