// LOCK-T03 stress harness (M32): runs the LOCK-T03 test repeatedly under
// parallel load and records pass/fail + failure signatures. Used to
// classify the F-batch parallel flake (holder exits before kill -> ESRCH).
// Usage: npx tsx tests/m32-lock-t03-stress.mts [iterations] [parallel]
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const iterations = Number(process.argv[2] ?? 12);
const parallel = Number(process.argv[3] ?? 3);
const repoRoot = process.cwd();

interface RunResult { iter: number; ok: boolean; ms: number; signature: string; tail: string }

function runOnce(iter: number): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const p = spawn('npx', ['vitest', 'run', 'test/lock.test.ts', '-t', 'LOCK-T03', '--reporter=basic'], {
      cwd: path.join(repoRoot, 'services/core-host'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { out += String(d); });
    const killer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, 180000);
    p.on('exit', (code) => {
      clearTimeout(killer);
      const ms = Date.now() - started;
      let signature = code === 0 ? 'PASS' : 'FAIL-UNKNOWN';
      if (code !== 0) {
        if (/ESRCH|kill ESRCH|no such process/i.test(out)) signature = 'FAIL-ESRCH';
        else if (/AUTHORITY_LOCK_LOST|fencingEpoch|expect.*toBe/i.test(out)) signature = 'FAIL-ASSERT';
        else if (/waitFor timeout|Test timed out/i.test(out)) signature = 'FAIL-TIMEOUT';
      }
      resolve({ iter, ok: code === 0, ms, signature, tail: out.slice(-1200) });
    });
  });
}

async function main(): Promise<void> {
  const results: RunResult[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < iterations) {
      const iter = next++;
      const r = await runOnce(iter);
      results.push(r);
      console.log(`[iter ${iter}] ${r.signature} ${r.ms}ms`);
    }
  }
  await Promise.all(Array.from({ length: parallel }, () => worker()));
  results.sort((a, b) => a.iter - b.iter);
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.signature] = (counts[r.signature] ?? 0) + 1;
  const outPath = path.join(repoRoot, 'docs/evidence/m32/lock-t03-stress.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const prev = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : { runs: [] };
  prev.runs.push({
    at: new Date().toISOString(), iterations, parallel, counts,
    failures: results.filter((r) => !r.ok).map((r) => ({ iter: r.iter, signature: r.signature, ms: r.ms, tail: r.tail })),
  });
  fs.writeFileSync(outPath, JSON.stringify(prev, null, 2));
  console.log('counts:', JSON.stringify(counts));
  console.log('evidence:', outPath);
}

void main();
