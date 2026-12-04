// RC-P1-01: single-writer lock verification with real processes.
// LOCK-T01 concurrent startup race; LOCK-T02 crash recovery; LOCK-T03 zombie
// host write rejection after takeover; LOCK-T04 fencing epoch enforcement;
// LOCK-T05 stale artifacts; LOCK-T06 filesystem behavior (tmpfs + unwritable).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const TOKEN = 'lock-test-token';

let dir: string;
let sceneDir: string;
let socketPath: string;
let tokenFile: string;
const procs: ChildProcess[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lock-'));
  sceneDir = path.join(dir, 'scene1');
  socketPath = path.join(dir, 'host.sock');
  tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
});

afterEach(async () => {
  for (const p of procs.splice(0)) {
    // Kill the whole process group: npx/tsx wrappers spawn grandchildren
    // that would otherwise leak and starve later tests.
    try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  }
  await new Promise((r) => setTimeout(r, 150));
  fs.rmSync(dir, { recursive: true, force: true });
});

function startHost(sock = socketPath): ChildProcess {
  const p = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
    '--scene-dir', sceneDir, '--socket', sock, '--token-file', tokenFile,
    '--scene-id', 'scene1', '--scene-name', 'Lock Test'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  procs.push(p);
  return p;
}

function killGroup(p: ChildProcess): void {
  // Crash simulation must kill the whole tree (npx -> tsx -> node host);
  // killing only the wrapper leaves the real host holding the flock.
  try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
}

async function waitFor(pred: () => boolean, timeoutMs = 20000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

function discovery(): { hostInstanceId: string; fencingEpoch: number; pid: number; lockMechanism?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(sceneDir, 'core-host.json'), 'utf8'));
  } catch { return null; }
}

async function waitReady(prevInstanceId?: string): Promise<void> {
  await waitFor(() => {
    const d = discovery();
    if (!d) return false;
    return prevInstanceId === undefined || d.hostInstanceId !== prevInstanceId;
  });
}

function exitCode(p: ChildProcess, timeoutMs = 20000): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('exit timeout')), timeoutMs);
    p.on('exit', (code) => { clearTimeout(t); resolve(code); });
  });
}

interface IpcResponse { id?: number; ok?: boolean; result?: unknown; code?: string; type?: string; [k: string]: unknown }

class IpcClient {
  private socket: net.Socket;
  private buf = Buffer.alloc(0);
  private waiters: ((r: IpcResponse) => void)[] = [];
  private nextId = 1;
  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (this.buf.length >= 4) {
        const len = this.buf.readUInt32LE(0);
        if (this.buf.length < 4 + len) break;
        const payload = this.buf.subarray(4, 4 + len);
        this.buf = this.buf.subarray(4 + len);
        const w = this.waiters.shift();
        if (w) w(JSON.parse(payload.toString('utf8')) as IpcResponse);
      }
    });
  }
  static connect(sockPath: string): Promise<IpcClient> {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(sockPath, () => resolve(new IpcClient(s)));
      s.on('error', reject);
    });
  }
  private send(obj: unknown): void {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    const out = Buffer.alloc(4 + payload.length);
    out.writeUInt32LE(payload.length, 0);
    payload.copy(out, 4);
    this.socket.write(out);
  }
  private next(): Promise<IpcResponse> { return new Promise((resolve) => this.waiters.push(resolve)); }
  async handshake(): Promise<IpcResponse> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'scene1', protocolVersion: 1, boundActor: 'owner' });
    return this.next();
  }
  async call(method: string, params: Record<string, unknown> = {}): Promise<IpcResponse> {
    const id = this.nextId++;
    this.send({ id, method, params });
    return this.next();
  }
  close(): void { this.socket.destroy(); }
}

async function submitSetting(client: IpcClient, commandId: string, key: string, value: unknown, baseRevision: number): Promise<IpcResponse> {
  return client.call('submit', { command: { commandId, actor: 'owner', baseRevision, type: 'scene.setSetting', params: { key, value } } });
}

describe('RC-P1-01 single-writer lock', () => {
  it('LOCK-T01: concurrent startup race — exactly one host becomes authoritative (3 rounds)', async () => {
    for (let round = 0; round < 3; round++) {
      fs.rmSync(sceneDir, { recursive: true, force: true });
      const sockA = path.join(dir, `a${round}.sock`);
      const sockB = path.join(dir, `b${round}.sock`);
      const pA = startHost(sockA);
      const pB = startHost(sockB);
      // Exactly one exits with code 3 (LOCK_HELD); the other stays up and
      // publishes discovery. (Discovery pid is the node pid, not the npx
      // wrapper pid, so winner/loser are identified by exit behavior.)
      const firstExit = await Promise.race([
        exitCode(pA, 30000).then((code) => ({ proc: pA, code })),
        exitCode(pB, 30000).then((code) => ({ proc: pB, code })),
      ]);
      expect(firstExit.code).toBe(3);
      const winnerProc = firstExit.proc === pA ? pB : pA;
      expect(winnerProc.exitCode).toBeNull();
      await waitFor(() => discovery() !== null, 20000);
      expect(discovery()!.lockMechanism).toBe('flock');
      try { if (winnerProc.pid) process.kill(-winnerProc.pid, 'SIGKILL'); } catch { winnerProc.kill('SIGKILL'); }
      await exitCode(winnerProc);
      await new Promise((r) => setTimeout(r, 400)); // watchdog release
    }
  }, 90000);

  it('LOCK-T02: crash (SIGKILL) recovery — new host takes over, epoch+1, committed state preserved', async () => {
    const p1 = startHost();
    await waitReady();
    const d1 = discovery()!;
    const c1 = await IpcClient.connect(socketPath);
    await c1.handshake();
    const r = await submitSetting(c1, 'lock-t02-1', 'marker', 'before-crash', 0);
    expect(r.ok).toBe(true);
    c1.close();
    killGroup(p1);
    await exitCode(p1);
    const p2 = startHost();
    await waitReady(d1.hostInstanceId);
    const d2 = discovery()!;
    expect(d2.fencingEpoch).toBe(d1.fencingEpoch + 1);
    const c2 = await IpcClient.connect(socketPath);
    await c2.handshake();
    const st = await c2.call('getState');
    expect(st.ok).toBe(true);
    const result = st.result as { revision: number; state: { settings: Record<string, unknown> } };
    expect(result.revision).toBe(1);
    expect(result.state.settings['marker']).toBe('before-crash');
    c2.close();
    void p2;
  }, 60000);

  it('LOCK-T03: zombie host cannot write after takeover (flock holder killed, successor acquires)', async () => {
    const sockA = path.join(dir, 'za.sock');
    const sockB = path.join(dir, 'zb.sock');
    const pA = startHost(sockA);
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    expect((await submitSetting(cA, 'lock-t03-1', 'owner', 'A', 0)).ok).toBe(true);
    // Kill A's flock holder tree (flock + its watchdog shell, which
    // inherits the locked fd): A stays alive but loses the kernel lock.
    const lockInfo = JSON.parse(fs.readFileSync(path.join(sceneDir, 'authority.lock.json'), 'utf8')) as { flockPid: number };
    const { execSync } = await import('node:child_process');
    // M32 LOCK-T03 classification: flock(1) exits on its own once its -c
    // watchdog shell dies, so kill(flockPid) after killing the kids can
    // throw ESRCH (test/process-exit race, reproduced deterministically
    // in tests/m32-lock-t03-probe.mts; kernel lock released in both
    // orders). ESRCH is acceptable ONLY when the holder is confirmed
    // gone; a holder still alive after SIGKILL is abnormal and must
    // fail the test. Real lock state is proven by the takeover
    // assertions below (epoch+1, AUTHORITY_LOCK_LOST), not by kill().
    const pidGone = (pid: number): boolean => {
      try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
    };
    try {
      const kids = execSync(`pgrep -P ${lockInfo.flockPid} || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
      for (const k of kids) { try { process.kill(parseInt(k, 10), 'SIGKILL'); } catch { /* gone */ } }
    } catch { /* no children */ }
    try {
      process.kill(lockInfo.flockPid, 'SIGKILL');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH' || !pidGone(lockInfo.flockPid)) throw e;
    }
    await waitFor(() => pidGone(lockInfo.flockPid), 5000);
    await new Promise((r) => setTimeout(r, 300));
    // Successor B acquires the flock and advances the epoch.
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    expect(dB.fencingEpoch).toBe(dA.fencingEpoch + 1);
    // Zombie A attempts a write: must be rejected, B's state untouched.
    const zombie = await submitSetting(cA, 'lock-t03-zombie', 'owner', 'ZOMBIE', 1);
    expect(zombie.ok).toBe(false);
    expect(zombie.code).toBe('AUTHORITY_LOCK_LOST');
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const st = await cB.call('getState');
    const result = st.result as { revision: number; state: { settings: Record<string, unknown> } };
    expect(result.revision).toBe(1);
    expect(result.state.settings['owner']).toBe('A');
    // B can still write.
    expect((await submitSetting(cB, 'lock-t03-2', 'owner', 'B', 1)).ok).toBe(true);
    cA.close();
    cB.close();
    void pA; void pB;
  }, 60000);

  it('LOCK-T04: fencing epoch file supersession stops writes even with flock intact', async () => {
    startHost();
    await waitReady();
    const c = await IpcClient.connect(socketPath);
    await c.handshake();
    expect((await submitSetting(c, 'lock-t04-1', 'k', 1, 0)).ok).toBe(true);
    // Simulate an external epoch advance (e.g. operator-forced fencing).
    const epochPath = path.join(sceneDir, 'authority.epoch');
    const cur = parseInt(fs.readFileSync(epochPath, 'utf8'), 10);
    fs.writeFileSync(epochPath, String(cur + 5));
    const r = await submitSetting(c, 'lock-t04-2', 'k', 2, 1);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('AUTHORITY_LOCK_LOST');
    c.close();
  }, 60000);

  it('LOCK-T05: stale artifacts (dead owner files, no flock holder) do not block startup', async () => {
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'authority.lock.json'), JSON.stringify({
      hostInstanceId: 'dead-host', fencingEpoch: 7, pid: 999999, processStartTime: '1', bootId: 'x', acquiredAt: '2020-01-01', mechanism: 'flock',
    }));
    fs.writeFileSync(path.join(sceneDir, 'authority.epoch'), '7');
    startHost();
    await waitReady('dead-host');
    expect(discovery()!.fencingEpoch).toBe(8);
  }, 60000);

  it('LOCK-T06: filesystem behavior — tmpfs scene dir works; unwritable dir fails cleanly', async () => {
    // tmpfs (/dev/shm) when available
    if (fs.existsSync('/dev/shm')) {
      const shmDir = fs.mkdtempSync('/dev/shm/aether-lock-');
      const shmScene = path.join(shmDir, 'scene1');
      const shmSock = path.join(shmDir, 'h.sock');
      const p = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
        '--scene-dir', shmScene, '--socket', shmSock, '--token-file', tokenFile,
        '--scene-id', 'scene1', '--scene-name', 'Shm Test'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      procs.push(p);
      await waitFor(() => fs.existsSync(path.join(shmScene, 'core-host.json')), 20000);
      const d = JSON.parse(fs.readFileSync(path.join(shmScene, 'core-host.json'), 'utf8')) as { lockMechanism: string };
      expect(d.lockMechanism).toBe('flock');
      p.kill('SIGKILL');
      await exitCode(p);
      fs.rmSync(shmDir, { recursive: true, force: true });
    }
    // Unusable scene dir: host must exit nonzero and never report ready.
    // (chmod read-only does not stop root; a path under a regular file
    // fails mkdir with ENOTDIR for any user.)
    const blocker = path.join(dir, 'blocker-file');
    fs.writeFileSync(blocker, 'not a directory');
    const badScene = path.join(blocker, 'scene1');
    const p2 = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
      '--scene-dir', badScene, '--socket', path.join(dir, 'ro.sock'), '--token-file', tokenFile,
      '--scene-id', 'scene1', '--scene-name', 'RO Test'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    procs.push(p2);
    const code = await exitCode(p2, 30000);
    expect(code).not.toBe(0);
    expect(fs.existsSync(path.join(badScene, 'core-host.json'))).toBe(false);
  }, 90000);
});
