// M17 Linux platform evidence runner: core-host LOCK suite, engine-core
// WAL suites, IT-01 terrain crash recovery (real SIGKILL + WAL recovery),
// M15 preview crash matrix (real worker_threads), backend restart pytest.
// Writes docs/evidence/m17-linux/summary.json + per-suite logs.
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/m17-linux-evidence.mts
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';

const OUT = 'docs/evidence/m17-linux';
mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME ?? process.env.AETHER_CHROME ?? 'chromium';

interface SuiteResult {
  name: string; domain: string; command: string; exitCode: number | null;
  durationMs: number; logFile: string; summaryLine: string; ok: boolean;
}
const suites: SuiteResult[] = [];

function runSuite(name: string, domain: string, command: string, args: string[], env: Record<string, string> = {}, timeoutMs = 600_000, cwd?: string): SuiteResult {
  const logFile = join(OUT, `${name}.log`);
  const t0 = Date.now();
  const r = spawnSync(command, args, {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CHROME, AETHER_CHROME: CHROME, ...env },
    ...(cwd ? { cwd } : {}),
  });
  const durationMs = Date.now() - t0;
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  writeFileSync(logFile, `$ ${command} ${args.join(' ')}\nexit=${r.status} durationMs=${durationMs}\n\n${out}`);
  const lines = out.split('\n').filter((l) => /Tests\s|passed|failed|IT01_PASS|E2E PASS|passed in/.test(l));
  const summaryLine = lines.slice(-3).join(' | ').trim().slice(0, 400);
  const ok = r.status === 0;
  const res: SuiteResult = { name, domain, command: `${command} ${args.join(' ')}`, exitCode: r.status, durationMs, logFile, summaryLine, ok };
  suites.push(res);
  console.log(`  ${ok ? 'ok' : 'FAIL'}: ${name} exit=${r.status} ${durationMs}ms — ${summaryLine}`);
  return res;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitHttp(url: string, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what}`);
    await sleep(300);
  }
}

// 1) core-host LOCK suite (single-writer lock, fencing, fsync, transport).
runSuite('core-host-lock', 'persistence', 'pnpm', ['--filter', '@aether/core-host', 'test']);

// 2) engine-core WAL suites (WAL epoch + wal-lock + win32 mock protocol).
runSuite('engine-core-wal', 'persistence', 'pnpm', ['--filter', '@aether/engine-core', 'exec', 'vitest', 'run', 'test/wal-epoch.test.ts', 'test/wal-lock.test.ts', 'test/wal-lock-win32.test.ts']);

// 3) M15 preview crash matrix (real worker_threads termination + recovery).
runSuite('preview-crash-matrix', 'lifecycle', 'pnpm', ['--filter', '@aether/preview', 'test']);

// 4) backend pytest incl. restart single-authority tests.
// Must run with cwd=services/backend (tests import `app`); attempt 1 from
// repo root failed collection — preserved as backend-pytest-attempt1-wrong-cwd.log.
runSuite('backend-pytest', 'lifecycle', '.venv/bin/python', ['-m', 'pytest', 'tests/', '-q'], {}, 600_000, 'services/backend');

// 5) IT-01: terrain crash recovery against a real backend+host.
const DATA_DIR = '/tmp/aether-m17-linux-data';
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });
let backend: ChildProcess | null = null;
try {
  backend = spawn('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], {
    detached: true, stdio: 'ignore', env: { ...process.env, AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR },
  });
  await waitHttp('http://127.0.0.1:8000/api/dev/session', 30000, 'backend');
  runSuite('it01-terrain-recovery', 'persistence', './node_modules/.bin/tsx', ['tests/it01-terrain-recovery.mts'], { AETHER_DATA_DIR: DATA_DIR, AETHER_E2E_BASE: 'http://127.0.0.1:8000' }, 300_000);
} catch (e) {
  const logFile = join(OUT, 'it01-terrain-recovery.log');
  writeFileSync(logFile, `backend start failed: ${e instanceof Error ? e.message : String(e)}\n`);
  suites.push({ name: 'it01-terrain-recovery', domain: 'persistence', command: 'tsx tests/it01-terrain-recovery.mts', exitCode: null, durationMs: 0, logFile, summaryLine: 'backend start failed', ok: false });
  console.log('  FAIL: it01-terrain-recovery — backend start failed');
} finally {
  try { if (backend?.pid) process.kill(-backend.pid, 'SIGKILL'); } catch { /* dead */ }
}

// 6) Typecheck of platform-critical packages (build domain evidence).
runSuite('typecheck-core', 'build', 'pnpm', ['--filter', '@aether/engine-core', '--filter', '@aether/core-host', '--filter', '@aether/preview', '--filter', '@aether/player', '--filter', '@aether/editor', 'run', 'typecheck'], {}, 600_000);

const summary = {
  evidenceClass: 'local-real',
  rendering: 'SOFTWARE-RENDERING (SwiftShader) — GPU NOT VERIFIED',
  environment: {
    node: process.version, platform: platform(), kernel: release(), arch: arch(),
    cpu: cpus()[0]?.model ?? 'unknown', cpuCount: cpus().length,
    totalMemBytes: totalmem(),
    pnpm: spawnSync('pnpm', ['--version'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    chrome: spawnSync(CHROME, ['--version'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    repoHead: spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    osRelease: spawnSync('bash', ['-c', '. /etc/os-release && echo "$PRETTY_NAME"'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    date: new Date().toISOString(),
  },
  suites,
  result: suites.every((s) => s.ok) ? 'PASS' : 'FAIL',
};
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`M17 LINUX EVIDENCE ${summary.result}`);
if (summary.result !== 'PASS') process.exitCode = 1;
