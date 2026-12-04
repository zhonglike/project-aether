// M32 test-infrastructure self-testing (review #20):
//  - mutation spot-checks: key suites must FAIL when the code under
//    test is mutated (a suite that passes mutated code is a false-
//    positive factory);
//  - parallel-load characterization: a suite run under CPU burners is
//    classified contamination, never silently correctness/performance;
//  - timeout audit: every explicit test timeout in the repo is listed
//    and bounded (no timeout may mask a deadlock);
//  - order independence: two suites run in both orders agree.
// Writes docs/evidence/m32/infra-selftest.json.
// Run: npx tsx tests/m32-infra-selftest.mts
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LoadMonitor } from '../packages/perf-lab/src/index.js';
import { evaluateRun, collectEnvironmentFingerprint } from '../packages/qa-lab/src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

interface CheckResult { id: string; name: string; verdict: 'PASS' | 'FAIL'; detail: string; durationMs: number }
const results: CheckResult[] = [];
async function check(id: string, name: string, fn: () => Promise<string>): Promise<void> {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ id, name, verdict: 'PASS', detail, durationMs: Date.now() - t0 });
    console.log(`${id} PASS — ${detail}`);
  } catch (e) {
    results.push({ id, name, verdict: 'FAIL', detail: e instanceof Error ? e.message : String(e), durationMs: Date.now() - t0 });
    console.log(`${id} FAIL — ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

function runCmd(command: string[], cwd: string, timeoutMs: number): Promise<{ exitCode: number | null; timedOut: boolean; output: string; durationMs: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(command[0]!, command.slice(1), { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve({ exitCode: null, timedOut, output, durationMs: Date.now() - t0 }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ exitCode: code, timedOut, output, durationMs: Date.now() - t0 }); });
  });
}

// ---------- mutation spot-checks ----------
async function mutationCheck(id: string, file: string, from: string, to: string, testFile: string): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m32mut-'));
  try {
    const srcPkg = path.join(repoRoot, 'packages/engine-core');
    const dstPkg = path.join(tmp, 'engine-core');
    fs.cpSync(srcPkg, dstPkg, { recursive: true, filter: (p) => !p.includes('node_modules') });
    // Link workspace node_modules so vitest + deps resolve.
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmp, 'node_modules'), 'dir');
    fs.symlinkSync(path.join(srcPkg, 'node_modules'), path.join(dstPkg, 'node_modules'), 'dir');
    const target = path.join(dstPkg, file);
    const original = fs.readFileSync(target, 'utf8');
    assert(original.includes(from), `mutation anchor not found in ${file}: ${from}`);
    fs.writeFileSync(target, original.replace(from, to));
    const run = await runCmd(['npx', 'vitest', 'run', testFile], dstPkg, 180000);
    assert(run.exitCode !== 0, `mutated code PASSED ${testFile} (mutation survived — suite is blind)`);
    return `mutation ${from} -> ${to} killed by ${testFile} (exit ${run.exitCode})`;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

await check('IS-01', 'mutation: M13 floatGap threshold mutated -> diagnostics suite fails', () =>
  mutationCheck('IS-01', 'src/diagnostics.ts', 'floatGap: 0.35', 'floatGap: 5', 'test/diagnostics.test.ts'));

await check('IS-02', 'mutation: QA collision threshold mutated -> qa-detectors suite fails', () =>
  mutationCheck('IS-02', 'src/qa-detectors.ts', 'collisionPenetration: 0.15', 'collisionPenetration: 5', 'test/qa-detectors.test.ts'));

// ---------- parallel-load characterization ----------
await check('IS-03', 'parallel-load: scripting suite under CPU burners classified, not misjudged', async () => {
  const idle = await runCmd(['pnpm', '--filter', '@aether/scripting', 'test'], repoRoot, 240000);
  assert(idle.exitCode === 0, `idle baseline failed (exit ${idle.exitCode})`);
  const burners: ChildProcess[] = [];
  for (let i = 0; i < 3; i++) {
    burners.push(spawn('node', ['-e', 'const e=Date.now()+120000; while(Date.now()<e){Math.sqrt(Math.random()*1e9)}'], { stdio: 'ignore' }));
  }
  try {
    const monitor = new LoadMonitor();
    await monitor.start();
    monitor.beginMeasuredSpan();
    const loaded = await runCmd(['pnpm', '--filter', '@aether/scripting', 'test'], repoRoot, 240000);
    monitor.endMeasuredSpan();
    const load = monitor.stop();
    const ev = evaluateRun(
      { suite: '@aether/scripting', completed: !loaded.timedOut && loaded.exitCode !== null, timedOut: loaded.timedOut, exitCode: loaded.exitCode, durationMs: loaded.durationMs, load },
      { suite: '@aether/scripting', budgetMs: 120000, basis: 'qa-lab default' },
    );
    assert(ev.verdict !== 'correctness' && ev.verdict !== 'performance',
      `loaded run misjudged as ${ev.verdict} (env ${ev.environmentClass})`);
    return `idle PASS (${Math.round(idle.durationMs / 1000)}s); loaded exit=${loaded.exitCode} verdict=${ev.verdict} env=${ev.environmentClass} (${Math.round(loaded.durationMs / 1000)}s)`;
  } finally {
    for (const b of burners) b.kill('SIGKILL');
  }
});

// ---------- timeout audit ----------
await check('IS-04', 'timeout audit: all explicit test timeouts listed and bounded (no deadlock masking)', async () => {
  const roots = ['packages', 'services', 'tests', 'apps', 'tools'];
  const found: { file: string; timeoutMs: number; context: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(test|spec)\.tsx?$/.test(entry.name) || /\.mts$/.test(entry.name)) {
        const text = fs.readFileSync(p, 'utf8');
        for (const m of text.matchAll(/\}\s*,\s*(\d{4,6})\s*\)/g)) {
          found.push({ file: path.relative(repoRoot, p), timeoutMs: Number(m[1]), context: 'it/test timeout' });
        }
        for (const m of text.matchAll(/testTimeout:\s*(\d+)/g)) {
          found.push({ file: path.relative(repoRoot, p), timeoutMs: Number(m[1]), context: 'vitest testTimeout' });
        }
      }
    }
  };
  for (const r of roots) walk(path.join(repoRoot, r));
  const over = found.filter((f) => f.timeoutMs > 180000);
  assert(over.length === 0, `timeouts above 180s found (deadlock-masking risk): ${JSON.stringify(over)}`);
  fs.writeFileSync(path.join(repoRoot, 'docs/evidence/m32/timeout-audit.json'), JSON.stringify({
    kind: 'm32-timeout-audit',
    defaultVitestTimeoutMs: 5000,
    note: 'Explicit per-test budgets exist only where measured VALID durations require them (heavy physics/world suites on the 1.5-core VM); assertions are never weakened to fit. Budgets are bounded at 180s; anything beyond would mask a deadlock and is rejected by this audit.',
    explicitTimeouts: found,
  }, null, 2));
  return `${found.length} explicit timeouts audited, max ${Math.max(...found.map((f) => f.timeoutMs))}ms, none above 180s`;
});

// ---------- order independence ----------
await check('IS-05', 'order independence: qa-lab + scripting suites agree in both orders', async () => {
  const a1 = await runCmd(['pnpm', '--filter', '@aether/qa-lab', 'test'], repoRoot, 180000);
  const b1 = await runCmd(['pnpm', '--filter', '@aether/scripting', 'test'], repoRoot, 240000);
  const b2 = await runCmd(['pnpm', '--filter', '@aether/scripting', 'test'], repoRoot, 240000);
  const a2 = await runCmd(['pnpm', '--filter', '@aether/qa-lab', 'test'], repoRoot, 180000);
  assert(a1.exitCode === 0 && b1.exitCode === 0 && a2.exitCode === 0 && b2.exitCode === 0,
    `order-dependent result: qa-lab ${a1.exitCode}/${a2.exitCode}, scripting ${b1.exitCode}/${b2.exitCode}`);
  return 'both orders green (qa-lab, scripting)';
});

const environment = await collectEnvironmentFingerprint({});
const failed = results.filter((r) => r.verdict === 'FAIL');
fs.writeFileSync(path.join(repoRoot, 'docs/evidence/m32/infra-selftest.json'), JSON.stringify({
  kind: 'm32-infra-selftest',
  evidenceClass: 'REAL-RUNTIME',
  environment,
  results,
  summary: { total: results.length, pass: results.length - failed.length, fail: failed.length },
}, null, 2));
console.log(`IS summary: ${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length > 0 ? 1 : 0);
