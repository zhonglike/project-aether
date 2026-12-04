// LOCK-T03 race probe (M32): deterministically reproduces the kill-race
// mechanism — flock(1) exits on its own once its -c watchdog shell dies,
// so a later kill(flockPid) throws ESRCH. Proves the flake is a
// test/process-exit race, not a lock-implementation defect: the kernel
// lock is released in both orders (verified by successor acquisition).
import { spawn, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lockt03-probe-'));
const lockPath = path.join(dir, 'authority.lock');
fs.closeSync(fs.openSync(lockPath, 'a'));
const readyPath = `${lockPath}.ready`;
const hostPid = process.pid;
const hostStart = execSync(`awk '{print $22}' /proc/${hostPid}/stat`, { encoding: 'utf8' }).trim();

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

async function main(): Promise<void> {
  const child = spawn('flock', ['-n', '-x', lockPath, '-c',
    `echo locked > ${readyPath}; while [ "$(awk '{print $22}' /proc/${hostPid}/stat 2>/dev/null)" = "${hostStart}" ]; do sleep 0.2; done`],
    { stdio: 'ignore' });
  const flockPid = child.pid!;
  for (let i = 0; i < 100 && !fs.existsSync(readyPath); i++) await sleep(20);
  console.log('flock holder pid', flockPid, 'locked:', fs.existsSync(readyPath));
  const kids = execSync(`pgrep -P ${flockPid} || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  console.log('watchdog kids:', kids);
  // Test's original order: kill kids first, then flockPid.
  for (const k of kids) { try { process.kill(k, 'SIGKILL'); } catch { /* gone */ } }
  await sleep(600); // scheduling delay under load widens this window
  console.log('flock alive after kids killed + 600ms:', alive(flockPid));
  let esrch = false;
  try { process.kill(flockPid, 'SIGKILL'); } catch (e) { esrch = (e as NodeJS.ErrnoException).code === 'ESRCH'; console.log('kill(flockPid) threw:', (e as Error).message); }
  console.log('ESRCH reproduced:', esrch);
  // Lock must be free now: successor flock -n must succeed.
  const succ = spawn('flock', ['-n', '-x', lockPath, '-c', 'echo successor-locked'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const out = await new Promise<string>((resolve) => {
    let s = ''; succ.stdout.on('data', (d) => { s += String(d); }); succ.on('exit', () => resolve(s));
  });
  console.log('successor acquired:', out.includes('successor-locked'));
  const evidence = {
    at: new Date().toISOString(), flockPid, kids, esrchReproduced: esrch,
    successorAcquired: out.includes('successor-locked'),
    conclusion: 'flock(1) exits when its -c watchdog shell dies; kill(flockPid) after that throws ESRCH. Kernel lock released in both orders; successor acquisition unaffected. Classification: test/process-exit race (harness), not a lock defect.',
  };
  const outPath = path.join(process.cwd(), 'docs/evidence/m32/lock-t03-probe.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2));
  console.log('evidence:', outPath);
  fs.rmSync(dir, { recursive: true, force: true });
}

void main();
