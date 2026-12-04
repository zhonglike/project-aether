// RC-P1-01 supplement (ChatGPT bridge review #1, L6-L12): fd anomaly,
// no dual writers after takeover, filesystem failure refusal, IPC retry
// dedupe, pause/resume zombie, permission+takeover ordering.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanWal, GENESIS_HASH } from '@aether/engine-core/node';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const TOKEN = 'lock-test-token-2';

let dir: string;
let sceneDir: string;
let socketPath: string;
let tokenFile: string;
const procs: ChildProcess[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lock2-'));
  sceneDir = path.join(dir, 'scene1');
  socketPath = path.join(dir, 'host.sock');
  tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
});

afterEach(async () => {
  for (const p of procs.splice(0)) {
    try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  }
  await new Promise((r) => setTimeout(r, 150));
  fs.rmSync(dir, { recursive: true, force: true });
});

function startHost(sock = socketPath, shellPrefix = '', env: Record<string, string> = {}): ChildProcess {
  const args = ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
    '--scene-dir', sceneDir, '--socket', sock, '--token-file', tokenFile,
    '--scene-id', 'scene1', '--scene-name', 'Lock Test 2'];
  const spawnEnv = { ...process.env, ...env };
  const p = shellPrefix
    ? spawn('sh', ['-c', `${shellPrefix} exec npx ${args.join(' ')}`], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: spawnEnv })
    : spawn('npx', args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: spawnEnv });
  procs.push(p);
  return p;
}

function killGroup(p: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  try { if (p.pid) process.kill(-p.pid, signal); } catch { try { p.kill(signal); } catch { /* gone */ } }
}

/** Kill only the authority flock watchdog tree (host stays alive). */
function killWatchdog(): void {
  const info = JSON.parse(fs.readFileSync(path.join(sceneDir, 'authority.lock.json'), 'utf8')) as { flockPid: number };
  const kids = execSync(`pgrep -P ${info.flockPid} || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  for (const k of kids) { try { process.kill(parseInt(k, 10), 'SIGKILL'); } catch { /* gone */ } }
  // M32 LOCK-T03: flock(1) exits itself once its watchdog shell dies;
  // ESRCH here means "already exited" and is acceptable only when the
  // holder is confirmed gone. A surviving holder is abnormal: throw.
  try {
    process.kill(info.flockPid, 'SIGKILL');
  } catch (e) {
    let gone = false;
    try { process.kill(info.flockPid, 0); } catch (e2) { gone = (e2 as NodeJS.ErrnoException).code === 'ESRCH'; }
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH' || !gone) throw e;
  }
}

function writeEvidence(name: string, lines: string[]): void {
  const dirPath = path.join(repoRoot, 'docs', 'evidence', 'p2-remediation');
  fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(path.join(dirPath, name), `${lines.join('\n')}\n`);
}

function walSegmentSize(): number {
  const p = path.join(sceneDir, 'wal', 'wal-000001.log');
  return fs.existsSync(p) ? fs.statSync(p).size : 0;
}

async function waitFor(pred: () => boolean, timeoutMs = 25000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

function discovery(): { hostInstanceId: string; fencingEpoch: number; pid: number } | null {
  try { return JSON.parse(fs.readFileSync(path.join(sceneDir, 'core-host.json'), 'utf8')); } catch { return null; }
}

async function waitReady(prevInstanceId?: string): Promise<void> {
  await waitFor(() => {
    const d = discovery();
    return d !== null && (prevInstanceId === undefined || d.hostInstanceId !== prevInstanceId);
  });
}

function exitCode(p: ChildProcess, timeoutMs = 25000): Promise<number | null> {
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
  send(obj: unknown): void {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    const out = Buffer.alloc(4 + payload.length);
    out.writeUInt32LE(payload.length, 0);
    payload.copy(out, 4);
    this.socket.write(out);
  }
  private next(): Promise<IpcResponse> { return new Promise((resolve) => this.waiters.push(resolve)); }
  async handshake(boundActor = 'owner'): Promise<IpcResponse> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'scene1', protocolVersion: 1, boundActor });
    return this.next();
  }
  async call(method: string, params: Record<string, unknown> = {}): Promise<IpcResponse> {
    const id = this.nextId++;
    this.send({ id, method, params });
    return this.next();
  }
  close(): void { this.socket.destroy(); }
}

async function submitSetting(client: IpcClient, commandId: string, key: string, value: unknown, baseRevision: number, actor = 'owner'): Promise<IpcResponse> {
  return client.call('submit', { command: { commandId, actor, baseRevision, type: 'scene.setSetting', params: { key, value } } });
}

function flockPid(): number {
  return (JSON.parse(fs.readFileSync(path.join(sceneDir, 'authority.lock.json'), 'utf8')) as { flockPid: number }).flockPid;
}

function descendants(pid: number): number[] {
  const out: number[] = [];
  const queue = [pid];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    try {
      const kids = execSync(`pgrep -P ${cur} || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map((k) => parseInt(k, 10));
      out.push(...kids);
      queue.push(...kids);
    } catch { /* none */ }
  }
  return out;
}

function killFlockTree(): void {
  const pid = flockPid();
  // Kill descendants first: watchdog grandchildren (sleep/awk) inherit the
  // locked fd and would otherwise keep the flock alive.
  for (const d of descendants(pid)) { try { process.kill(d, 'SIGKILL'); } catch { /* gone */ } }
  process.kill(pid, 'SIGKILL');
}

describe('RC-P1-01 L6-L12 supplement', () => {
  it('LOCK-T07 (L6): flock holder death is detected; host stops writes', async () => {
    startHost();
    await waitReady();
    const c = await IpcClient.connect(socketPath);
    await c.handshake();
    expect((await submitSetting(c, 't07-1', 'k', 1, 0)).ok).toBe(true);
    // Kill ONLY the flock parent process (fd anomaly simulation). The host
    // must notice (child exit) and refuse further writes.
    process.kill(flockPid(), 'SIGKILL');
    await new Promise((r) => setTimeout(r, 400));
    const r = await submitSetting(c, 't07-2', 'k', 2, 1);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('AUTHORITY_LOCK_LOST');
    c.close();
  }, 60000);

  it('LOCK-T08 (L7): after crash takeover, a third host is still refused', async () => {
    const p1 = startHost();
    await waitReady();
    const d1 = discovery()!;
    killGroup(p1);
    await exitCode(p1);
    const p2 = startHost();
    await waitReady(d1.hostInstanceId);
    const p3 = startHost(path.join(dir, 'third.sock'));
    expect(await exitCode(p3)).toBe(3);
    const c = await IpcClient.connect(socketPath);
    await c.handshake();
    expect((await c.call('status')).ok).toBe(true);
    c.close();
    void p2;
  }, 60000);

  it('LOCK-T09 (L9): filesystem write failure refuses commit, revision unchanged, recovery consistent', async () => {
    // ulimit -f caps file size (512-byte blocks): WAL appends beyond the cap
    // fail. The host must reject the commit (no false ACK).
    startHost(socketPath, 'ulimit -f 128;');
    await waitReady();
    const c = await IpcClient.connect(socketPath);
    await c.handshake();
    let revision = 0;
    let rejected: IpcResponse | null = null;
    for (let i = 0; i < 60; i++) {
      const r = await submitSetting(c, `t09-${i}`, 'blob', `v${i}-` + 'x'.repeat(4000), revision);
      const res = r.result as { status?: string; revision?: number } | undefined;
      if (!r.ok || res?.status === 'rejected') { rejected = r; break; }
      revision = res!.revision!;
    }
    expect(rejected).not.toBeNull();
    const st = await c.call('getState');
    expect((st.result as { revision: number }).revision).toBe(revision);
    const hashBefore = (st.result as { stateHash: string }).stateHash;
    c.close();
    // Restart without the cap: recovery must replay exactly the ACKed prefix.
    for (const p of procs.splice(0)) killGroup(p);
    await new Promise((r) => setTimeout(r, 500));
    const d1 = discovery();
    startHost();
    await waitReady(d1?.hostInstanceId);
    const c2 = await IpcClient.connect(socketPath);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(revision);
    // Every ACKed commit survives the short-write crash byte-identically.
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashBefore);
    c2.close();
  }, 90000);

  it('LOCK-T10 (L10): IPC disconnect + resubmit same commandId commits exactly once', async () => {
    startHost();
    await waitReady();
    const c1 = await IpcClient.connect(socketPath);
    await c1.handshake();
    // Fire a submit and drop the connection without reading the response.
    c1.send({ id: 99, method: 'submit', params: { command: { commandId: 't10-dup', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'dup', value: 1 } } } });
    await new Promise((r) => setTimeout(r, 300));
    c1.close();
    const c2 = await IpcClient.connect(socketPath);
    await c2.handshake();
    const r = await submitSetting(c2, 't10-dup', 'dup', 1, 0);
    expect(r.ok).toBe(true);
    const st = await c2.call('getState');
    expect((st.result as { revision: number }).revision).toBe(1); // exactly one commit
    c2.close();
  }, 60000);

  it('LOCK-T11 (L11): paused host loses lock, successor takes over, resumed zombie cannot write', async () => {
    const sockA = path.join(dir, 'pa.sock');
    const sockB = path.join(dir, 'pb.sock');
    const pA = startHost(sockA);
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    expect((await submitSetting(cA, 't11-1', 'owner', 'A', 0)).ok).toBe(true);
    // Pause A entirely, then destroy its lock holder (lock lost while paused).
    killGroup(pA, 'SIGSTOP');
    await new Promise((r) => setTimeout(r, 200));
    killFlockTree();
    await new Promise((r) => setTimeout(r, 300));
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    // Resume the zombie: its next write must be rejected.
    killGroup(pA, 'SIGCONT');
    await new Promise((r) => setTimeout(r, 300));
    const zombie = await submitSetting(cA, 't11-zombie', 'owner', 'ZOMBIE', 1);
    expect(zombie.ok).toBe(false);
    expect(zombie.code).toBe('AUTHORITY_LOCK_LOST');
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const st = await cB.call('getState');
    expect((st.result as { revision: number }).revision).toBe(1);
    cA.close();
    cB.close();
    void pB;
  }, 60000);

  it('LOCK-T12 (L12): permission revocation survives takeover; revoked actor stays rejected', async () => {
    const p1 = startHost();
    await waitReady();
    const d1 = discovery()!;
    const owner = await IpcClient.connect(socketPath);
    await owner.handshake('owner');
    const grant = await owner.call('grant', { actor: 'alice', capability: 'scene.edit' });
    expect(grant.ok).toBe(true);
    const alice = await IpcClient.connect(socketPath);
    await alice.handshake('alice');
    expect((await submitSetting(alice, 't12-1', 'by', 'alice', 0, 'alice')).ok).toBe(true);
    const revoke = await owner.call('revoke', { actor: 'alice', capability: 'scene.edit' });
    expect(revoke.ok).toBe(true);
    const denied = await submitSetting(alice, 't12-2', 'by', 'alice2', 1, 'alice');
    expect((denied.result as { status: string }).status).toBe('rejected');
    expect((denied.result as { code: string }).code).toBe('PERMISSION_REVOKED');
    owner.close(); alice.close();
    // Takeover: revocation must be part of recovered permission state.
    killGroup(p1);
    await exitCode(p1);
    startHost();
    await waitReady(d1.hostInstanceId);
    const alice2 = await IpcClient.connect(socketPath);
    await alice2.handshake('alice');
    const denied2 = await submitSetting(alice2, 't12-3', 'by', 'alice3', 1, 'alice');
    expect((denied2.result as { status: string }).status).toBe('rejected');
    expect((denied2.result as { code: string }).code).toBe('PERMISSION_REVOKED');
    const owner2 = await IpcClient.connect(socketPath);
    await owner2.handshake('owner');
    expect(((await submitSetting(owner2, 't12-4', 'by', 'owner', 1)).result as { status: string }).status).toBe('committed');
    alice2.close(); owner2.close();
  }, 60000);

  it('LOCK-T13 (L11 evidence): SIGSTOP alone does NOT release flock; paused host retains authority', async () => {
    const pA = startHost();
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(socketPath);
    await cA.handshake();
    expect((await submitSetting(cA, 't13-1', 'k', 1, 0)).ok).toBe(true);

    // Pause the whole group (host + flock watchdog). SIGSTOP does not
    // close fds: the flock must remain held.
    killGroup(pA, 'SIGSTOP');
    await new Promise((r) => setTimeout(r, 300));

    // Evidence: /proc/locks still shows the flock on authority.lock inode.
    const lockStat = fs.statSync(path.join(sceneDir, 'authority.lock'));
    const locksText = fs.readFileSync('/proc/locks', 'utf8');
    // /proc/locks format: "N: FLOCK ADVISORY WRITE <pid> <maj:min:inode-decimal> ..."
    const lockLine = locksText.split('\n').find((l) => l.includes('FLOCK') && l.includes(`:${lockStat.ino} `));
    expect(lockLine, `flock still present in /proc/locks while paused (inode ${lockStat.ino})`).toBeTruthy();

    // Host B must be refused while A is merely paused.
    const pB = startHost(path.join(dir, 'b.sock'));
    expect(await exitCode(pB)).toBe(3);

    // Resume A: it is still the legitimate authority and can write.
    killGroup(pA, 'SIGCONT');
    await new Promise((r) => setTimeout(r, 300));
    const r2 = await submitSetting(cA, 't13-2', 'k', 2, 1);
    expect((r2.result as { status: string }).status).toBe('committed');
    cA.close();

    // Only actual death releases the lock.
    killGroup(pA);
    await exitCode(pA);
    startHost(path.join(dir, 'b2.sock'));
    await waitReady(dA.hostInstanceId);
    expect(discovery()!.fencingEpoch).toBe(dA.fencingEpoch + 1);
  }, 60000);

  it('LOCK-T14 (fencing race): lock lost mid-commit never double-ACKs; exactly one commit survives', async () => {
    const sockA = path.join(dir, 'ra.sock');
    const sockB = path.join(dir, 'rb.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_FLOCK_KILL_AFTER_WRITE: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();

    // Fire a submit; the fault hook kills the flock holder after the WAL
    // write and pauses 1.2s. Start B during that window.
    const submitPromise = submitSetting(cA, 't14-race', 'race', 'A', 0).catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await new Promise((r) => setTimeout(r, 400));
    const pB = startHost(sockB);
    // B takes over (flock released by holder death) and recovers.
    await waitReady(dA.hostInstanceId).catch(() => undefined);
    const aResult = await submitPromise;
    // A must not have ACKed a commit.
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    cA.close();

    // B may have exited with WAL_EXTERNAL_CHANGE (clean-restart path) or be
    // serving. Either way, a fresh host must converge to exactly one commit
    // of t14-race after the client retries with the same commandId.
    let finalClient: IpcClient | null = null;
    for (let attempt = 0; attempt < 3 && !finalClient; attempt++) {
      try {
        const c = await IpcClient.connect(sockB);
        await c.handshake();
        const st = await c.call('getState');
        if (st.ok) finalClient = c;
      } catch { /* B exited; respawn below */ }
      if (!finalClient) {
        startHost(sockB);
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    expect(finalClient).not.toBeNull();
    const c = finalClient!;
    const st1 = await c.call('getState');
    const rev1 = (st1.result as { revision: number }).revision;
    expect(rev1 === 0 || rev1 === 1).toBe(true);
    const retry = await submitSetting(c, 't14-race', 'race', 'A', rev1);
    expect((retry.result as { status: string }).status).toBe('committed');
    const st2 = await c.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(1); // exactly one commit total
    const state = (st2.result as { state: { settings: Record<string, unknown> } }).state;
    expect(state.settings['race']).toBe('A');
    c.close();
    // Evidence fields (review #4 R2 addendum): takeover epoch, hook
    // phase, host PIDs, WAL offset, commandId — distinguishes test
    // synchronization failures from protocol races in future runs.
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    const dFinal = discovery();
    writeEvidence('LOCK-T14.log', [
      `LOCK-T14 evidence ${new Date().toISOString()}`,
      JSON.stringify({
        commandId: 't14-race', hookPhase: 'afterWriteBeforeFsync',
        hostA: { pid: dA.pid, epoch: dA.fencingEpoch },
        takeoverEpoch: dFinal?.fencingEpoch ?? null,
        finalRevision: 1, walOffset: scan.endOffset, walTailHash: scan.lastHash,
        commitFrames: scan.frames.filter((f) => f.record.kind === 'commit').length,
        result: 'PASS exactly-once',
      }),
    ]);
    void pA; void pB;
  }, 90000);

  it('LOCK-T15 (P2-R1 fence #3): watchdog dies after fence #2; old host never ACKs, successor commits exactly once', async () => {
    const sockA = path.join(dir, 'f3a.sock');
    const sockB = path.join(dir, 'f3b.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_FLOCK_KILL_AFTER_FENCE2: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();

    // A's frame is appended+fsynced and fence #2 passes; the hook then
    // kills the flock holder and polls for B's takeover (epoch++).
    const submitPromise = submitSetting(cA, 't15-race', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await new Promise((r) => setTimeout(r, 400));
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const aResult = await submitPromise;
    // Fence #3 must refuse the ACK: A never reports committed.
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    if (aResult.ok === true) {
      expect((aResult.result as { code: string }).code).toBe('AUTHORITY_LOCK_LOST');
    }
    cA.close();
    // A exits 4 (clean authority restart) after the refusal.
    expect(await exitCode(pA)).toBe(4);

    // B recovered the durable frame: revision 1 already, value present.
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const st1 = await cB.call('getState');
    expect((st1.result as { revision: number }).revision).toBe(1);
    expect(((st1.result as { state: { settings: Record<string, unknown> } }).state.settings['race'])).toBe('A');
    const hash1 = (st1.result as { stateHash: string }).stateHash;
    // Same-commandId retry: terminal rebuilt from WAL -> committed, no dup.
    const retry = await submitSetting(cB, 't15-race', 'race', 'A', 1);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    const st2 = await cB.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(1);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hash1);
    cB.close();
    // WAL: exactly one commit frame for t15-race, scan clean.
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    const commits = scan.frames.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't15-race');
    expect(commits.length).toBe(1);
    expect(commits[0]!.epoch).toBe(dA.fencingEpoch);
    void pB;
  }, 90000);

  it('LOCK-T16 (P2-R3 WAL mutual exclusion): zombie and successor race the same commandId; valid prefix, exactly once', async () => {
    const sockA = path.join(dir, 'mxa.sock');
    const sockB = path.join(dir, 'mxb.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_FLOCK_KILL_AFTER_WRITE: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();

    // A writes its frame, loses the flock holder pre-fsync, and polls
    // for takeover. B acquires, recovers (A's frame is already visible),
    // and the client submits the SAME commandId to B while A is still
    // mid-commit: the two authorities overlap on one command.
    const submitPromise = submitSetting(cA, 't16-race', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await new Promise((r) => setTimeout(r, 400));
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const bSubmit = submitSetting(cB, 't16-race', 'race', 'A', 1)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    const [aResult, bResult] = await Promise.all([submitPromise, bSubmit]);
    // Loser (zombie A) never ACKs a commit; it refuses or exits cleanly.
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    // B's answer: committed (terminal rebuilt from A's durable frame) —
    // truthful, since the frame is retained and recovery fsyncs the prefix.
    if (bResult.ok === true) {
      expect((bResult.result as { status: string }).status).toBe('committed');
    }
    // B appends its own epoch-2 frame after A's epoch-1 frame.
    const st1 = await cB.call('getState');
    const rev1 = (st1.result as { revision: number }).revision;
    expect(rev1).toBe(1);
    const second = await submitSetting(cB, 't16-second', 'second', 'B', 1);
    expect((second.result as { status: string }).status).toBe('committed');
    const st2 = await cB.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(2);
    const hash2 = (st2.result as { stateHash: string }).stateHash;
    // Retry of the raced commandId still returns the single commit.
    const retry = await submitSetting(cB, 't16-race', 'race', 'A', 2);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    cB.close();
    // WAL is a valid prefix: no corruption, no interleaved frames,
    // epochs monotonic, exactly one t16-race commit.
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    const commits = scan.frames.filter((f) => f.record.kind === 'commit');
    expect(commits.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't16-race').length).toBe(1);
    expect(commits.map((f) => f.epoch)).toEqual([dA.fencingEpoch, dA.fencingEpoch + 1]);
    // Restart converges to identical state.
    killGroup(pB);
    await exitCode(pB);
    const dB = discovery()!;
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st3 = await c2.call('getState');
    expect((st3.result as { revision: number }).revision).toBe(2);
    expect((st3.result as { stateHash: string }).stateHash).toBe(hash2);
    c2.close();
  }, 120000);

  it('LOCK-T17 (review #4 R3 counterexample): zombie paused at WAL entry cannot append after takeover; successor ACK survives', async () => {
    const log: string[] = [`LOCK-T17 evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't17a.sock');
    const sockB = path.join(dir, 't17b.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_PAUSE_BEFORE_WAL_WRITE: '1' });
    await waitReady();
    const dA = discovery()!;
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid });
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    const statusA = await cA.call('status');
    expect((statusA.result as { walLockMechanism: string }).walLockMechanism).toBe('python-fcntl');

    // A submits and pauses at the WAL append entry (before acquiring
    // the critical section) — the real write boundary.
    const submitPromise = submitSetting(cA, 't17-a', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await waitFor(() => fs.existsSync(path.join(sceneDir, 'test-pause-ready.json')));
    const walSize0 = walSegmentSize();
    stamp('A paused before WAL write', { epoch: dA.fencingEpoch, hostPid: dA.pid, walOffset: walSize0, commandId: 't17-a', hookPhase: 'beforeAppend (pre-critical-section)' });
    expect(walSize0).toBe(0);

    // Kill A's watchdog; B takes over (epoch 2), recovers, commits, ACKs.
    killWatchdog();
    stamp('A watchdog killed', { epoch: dA.fencingEpoch });
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    expect(dB.fencingEpoch).toBe(dA.fencingEpoch + 1);
    stamp('B takeover', { epoch: dB.fencingEpoch, hostPid: dB.pid });
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const bSubmit = await submitSetting(cB, 't17-b', 'bval', 'B', 0);
    expect((bSubmit.result as { status: string }).status).toBe('committed');
    const stB = await cB.call('getState');
    const hashB = (stB.result as { stateHash: string }).stateHash;
    expect((stB.result as { revision: number }).revision).toBe(1);
    const walSize1 = walSegmentSize();
    const scan1 = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan1.corruption).toBeUndefined();
    expect(scan1.frames.length).toBe(1);
    expect(scan1.frames[0]!.epoch).toBe(dB.fencingEpoch);
    stamp('B committed + ACKed', { epoch: dB.fencingEpoch, walOffset: walSize1, commandId: 't17-b', revision: 1, stateHash: hashB, walTailHash: scan1.lastHash });

    // Release A: its late append must abort inside the critical section
    // with zero bytes written.
    fs.writeFileSync(path.join(sceneDir, 'test-pause-release'), 'go');
    const aResult = await submitPromise;
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    if (aResult.ok === true) {
      expect((aResult.result as { code: string }).code).toBe('AUTHORITY_LOCK_LOST');
    }
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    const walSize2 = walSegmentSize();
    expect(walSize2).toBe(walSize1); // zero-byte abort
    const scan2 = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan2.corruption).toBeUndefined();
    expect(scan2.frames.length).toBe(1);
    expect(scan2.frames.filter((f) => f.epoch === dA.fencingEpoch).length).toBe(0);
    expect(scan2.lastHash).toBe(scan1.lastHash);
    stamp('A late write aborted zero-byte', { epoch: dA.fencingEpoch, walOffset: walSize2, commandId: 't17-a', aExitCode: 4 });

    // Restart B: the ACKed commit survives recovery exactly once.
    cB.close();
    killGroup(pB);
    await exitCode(pB);
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const dB2 = discovery()!;
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(1);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashB);
    expect(((st2.result as { state: { settings: Record<string, unknown> } }).state.settings['bval'])).toBe('B');
    const retry = await submitSetting(c2, 't17-b', 'bval', 'B', 1);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    const scan3 = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan3.corruption).toBeUndefined();
    expect(scan3.frames.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't17-b').length).toBe(1);
    stamp('B restart recovery: ACKed commit intact', { epoch: dB2.fencingEpoch, revision: 1, stateHash: hashB, walTailHash: scan3.lastHash });
    c2.close();
    log.push('LOCK-T17 PASS: zombie zero-byte abort inside wal critical section; successor ACKed frame survives restart; revision/stateHash/hash-chain/terminal consistent');
    writeEvidence('LOCK-T17.log', log);
  }, 120000);

  it('LOCK-T18 (R1 addendum): watchdog dies after fence #3; linearized ACK is truthful, retry exactly once, zombie refused after', async () => {
    const log: string[] = [`LOCK-T18 evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't18a.sock');
    const sockB = path.join(dir, 't18b.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_FLOCK_KILL_AFTER_FENCE3: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid });

    // A's commit linearizes (durable frame + fence #2), fence #3 passes,
    // then the hook kills the watchdog and waits for B's takeover before
    // A records its terminal / ACKs.
    const submitPromise = submitSetting(cA, 't18-a', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await new Promise((r) => setTimeout(r, 400));
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    stamp('B takeover after fence #3', { epoch: dB.fencingEpoch, hostPid: dB.pid, hookPhase: 'afterFence3BeforeTerminal' });
    const aResult = await submitPromise;
    // ACK semantics: the commit linearized before takeover, so an ACK
    // issued now is truthful (committed, revision 1) — never a false ACK.
    expect(aResult.ok).toBe(true);
    expect((aResult.result as { status: string }).status).toBe('committed');
    expect((aResult.result as { revision: number }).revision).toBe(1);
    stamp('A ACK after takeover (linearized, truthful)', { epoch: dA.fencingEpoch, commandId: 't18-a', revision: 1, walOffset: walSegmentSize() });

    // B recovered the same single commit; retry returns it exactly once.
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const stB = await cB.call('getState');
    expect((stB.result as { revision: number }).revision).toBe(1);
    const hashB = (stB.result as { stateHash: string }).stateHash;
    const retry = await submitSetting(cB, 't18-a', 'race', 'A', 1);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    const stB2 = await cB.call('getState');
    expect((stB2.result as { revision: number }).revision).toBe(1); // total increment still 1
    expect((stB2.result as { stateHash: string }).stateHash).toBe(hashB);
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't18-a').length).toBe(1);
    stamp('B retry exactly once', { epoch: dB.fencingEpoch, commandId: 't18-a', revision: 1, stateHash: hashB, walTailHash: scan.lastHash });

    // A's subsequent submissions are refused; A exits 4.
    const second = await submitSetting(cA, 't18-b', 'race', 'zombie', 1)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    const secondCommitted = second.ok === true && (second.result as { status?: string } | undefined)?.status === 'committed';
    expect(secondCommitted).toBe(false);
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    stamp('A subsequent submit refused, exit 4', { epoch: dA.fencingEpoch, commandId: 't18-b' });

    // B continues normally: one more commit -> revision 2.
    const third = await submitSetting(cB, 't18-c', 'third', 'B', 1);
    expect((third.result as { status: string }).status).toBe('committed');
    const stB3 = await cB.call('getState');
    expect((stB3.result as { revision: number }).revision).toBe(2);
    cB.close();
    log.push('LOCK-T18 PASS: post-fence-#3 authority loss keeps ACK truthful (linearization precedes ACK); retry exactly once; zombie refused thereafter');
    writeEvidence('LOCK-T18.log', log);
    void pB;
  }, 120000);

  it('LOCK-T19a (review #5 helper death): helper killed in-section before append; zombie writes nothing, successor ACK survives', async () => {
    const log: string[] = [`LOCK-T19a evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't19aa.sock');
    const sockB = path.join(dir, 't19ab.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_PAUSE_IN_WAL_CS: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    const statusA = await cA.call('status');
    const helperPid = (statusA.result as { walHelperPid: number }).walHelperPid;
    expect((statusA.result as { walLockMechanism: string }).walLockMechanism).toBe('python-fcntl');
    expect(helperPid).toBeGreaterThan(0);
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid, walHelperPid: helperPid });

    // A enters the WAL section (epoch check passed) and pauses before
    // the frame reaches the holder.
    const submitPromise = submitSetting(cA, 't19a-a', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await waitFor(() => fs.existsSync(path.join(sceneDir, 'test-pause-cs-ready.json')));
    const walSize0 = walSegmentSize();
    stamp('A paused inside WAL section', { epoch: dA.fencingEpoch, walOffset: walSize0, commandId: 't19a-a', hookPhase: 'inCsAfterEpochCheck' });
    expect(walSize0).toBe(0);

    // Kill the WAL helper (flock holder+writer) AND the watchdog; B
    // takes over. B can only acquire the WAL flock after the helper's
    // death released it.
    const helperKilledAt = new Date().toISOString();
    process.kill(helperPid, 'SIGKILL');
    stamp('WAL helper killed', { walHelperPid: helperPid, at: helperKilledAt });
    killWatchdog();
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    expect(dB.fencingEpoch).toBe(dA.fencingEpoch + 1);
    stamp('B takeover (WAL flock acquired after helper death)', { epoch: dB.fencingEpoch, hostPid: dB.pid });
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const bSubmit = await submitSetting(cB, 't19a-b', 'bval', 'B', 0);
    expect((bSubmit.result as { status: string }).status).toBe('committed');
    const stB = await cB.call('getState');
    const hashB = (stB.result as { stateHash: string }).stateHash;
    const walSize1 = walSegmentSize();
    stamp('B committed + ACKed', { epoch: dB.fencingEpoch, walOffset: walSize1, commandId: 't19a-b', stateHash: hashB });

    // Release A: its append has no living holder to write through ->
    // LOCK_LOST, zero bytes, exit 4. The business Host never writes.
    fs.writeFileSync(path.join(sceneDir, 'test-pause-cs-release'), 'go');
    const aResult = await submitPromise;
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    expect(walSegmentSize()).toBe(walSize1); // zero bytes from A after helper death
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.length).toBe(1);
    expect(scan.frames[0]!.epoch).toBe(dB.fencingEpoch);
    stamp('A append refused (holder dead), exit 4, zero bytes', { epoch: dA.fencingEpoch, walOffset: walSegmentSize(), commandId: 't19a-a' });

    // Restart B: ACKed commit intact.
    cB.close();
    killGroup(pB);
    await exitCode(pB);
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(1);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashB);
    c2.close();
    log.push('LOCK-T19a PASS: helper death in-section -> business host has no write path (holder==writer); successor acquired flock only after helper death; ACKed commit survives restart');
    writeEvidence('LOCK-T19a.log', log);
  }, 120000);

  it('LOCK-T19b (review #5 helper death): helper dies mid-append; partial frame truncated, never ACKed', async () => {
    const log: string[] = [`LOCK-T19b evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't19ba.sock');
    const sockB = path.join(dir, 't19bb.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_HELPER_DIE_MID_APPEND: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    const statusA = await cA.call('status');
    const helperPid = (statusA.result as { walHelperPid: number }).walHelperPid;
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid, walHelperPid: helperPid });

    // The helper writes half the frame then dies (simulated SIGKILL
    // mid-writeSync). A must not ACK; it exits 4.
    const aResult = await submitSetting(cA, 't19b-a', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    if (aResult.ok === true) {
      expect((aResult.result as { code: string }).code).toBe('AUTHORITY_LOCK_LOST');
    }
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    const partialSize = walSegmentSize();
    expect(partialSize).toBeGreaterThan(0);
    const scanPartial = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scanPartial.frames.length).toBe(0);
    expect(scanPartial.corruption?.class).toBe('INCOMPLETE_TAIL');
    stamp('helper died mid-append; partial frame only', { walHelperPid: helperPid, walOffset: partialSize, commandId: 't19b-a', aExitCode: 4 });

    // B recovers: partial tail truncated, commits, ACK survives restart.
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const st0 = await cB.call('getState');
    expect((st0.result as { revision: number }).revision).toBe(0);
    const bSubmit = await submitSetting(cB, 't19b-b', 'bval', 'B', 0);
    expect((bSubmit.result as { status: string }).status).toBe('committed');
    const stB = await cB.call('getState');
    const hashB = (stB.result as { stateHash: string }).stateHash;
    stamp('B recovered (tail truncated) + committed', { epoch: dB.fencingEpoch, walOffset: walSegmentSize(), commandId: 't19b-b', stateHash: hashB });
    cB.close();
    killGroup(pB);
    await exitCode(pB);
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(1);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashB);
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.filter((f) => f.record.kind === 'commit').length).toBe(1);
    c2.close();
    log.push('LOCK-T19b PASS: mid-append helper death leaves only a truncatable partial frame; no ACK; successor recovery clean; ACKed commit survives restart');
    writeEvidence('LOCK-T19b.log', log);
  }, 120000);

  it('LOCK-T19c (review #5 helper death): helper dies after durable append; ACK truthful, next write refused', async () => {
    const log: string[] = [`LOCK-T19c evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't19ca.sock');
    const sockB = path.join(dir, 't19cb.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_KILL_WAL_HELPER_AFTER_APPEND: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    const statusA = await cA.call('status');
    const helperPid = (statusA.result as { walHelperPid: number }).walHelperPid;
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid, walHelperPid: helperPid });

    // Append completes durably in the holder; the hook then kills the
    // helper before fence #2. The frame was fsynced under the flock,
    // so the ACK is truthful (linearization precedes helper death).
    const aResult = await submitSetting(cA, 't19c-a', 'race', 'A', 0);
    expect(aResult.ok).toBe(true);
    expect((aResult.result as { status: string }).status).toBe('committed');
    expect((aResult.result as { revision: number }).revision).toBe(1);
    stamp('A ACK after helper death (frame durable first)', { epoch: dA.fencingEpoch, walHelperPid: helperPid, walOffset: walSegmentSize(), commandId: 't19c-a', revision: 1 });

    // Next write: no living holder -> refused, A exits 4.
    const second = await submitSetting(cA, 't19c-a2', 'race', 'zombie', 1)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    const secondCommitted = second.ok === true && (second.result as { status?: string } | undefined)?.status === 'committed';
    expect(secondCommitted).toBe(false);
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    stamp('A second submit refused (holder dead), exit 4', { epoch: dA.fencingEpoch, commandId: 't19c-a2' });

    // B recovers the ACKed frame exactly once and continues.
    const pB = startHost(sockB);
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const stB = await cB.call('getState');
    expect((stB.result as { revision: number }).revision).toBe(1);
    const hashB = (stB.result as { stateHash: string }).stateHash;
    const retry = await submitSetting(cB, 't19c-a', 'race', 'A', 1);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    const third = await submitSetting(cB, 't19c-b', 'bval', 'B', 1);
    expect((third.result as { status: string }).status).toBe('committed');
    const stB2 = await cB.call('getState');
    expect((stB2.result as { revision: number }).revision).toBe(2);
    const hashB2 = (stB2.result as { stateHash: string }).stateHash;
    stamp('B recovered ACKed frame exactly once', { epoch: dB.fencingEpoch, revision: 2, stateHash: hashB2 });
    cB.close();
    killGroup(pB);
    await exitCode(pB);
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(2);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashB2);
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.map((f) => f.epoch)).toEqual([dA.fencingEpoch, dB.fencingEpoch]);
    expect(scan.frames.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't19c-a').length).toBe(1);
    c2.close();
    log.push('LOCK-T19c PASS: helper death after durable append keeps ACK truthful; subsequent writes refused; successor recovers ACKed frame exactly once');
    writeEvidence('LOCK-T19c.log', log);
  }, 120000);

  it('LOCK-T20 (review #5 epoch ordering): epoch++ waits for WAL section; in-section frame becomes history, never truncated', async () => {
    const log: string[] = [`LOCK-T20 evidence ${new Date().toISOString()}`];
    const stamp = (event: string, extra: Record<string, unknown> = {}): void => {
      log.push(JSON.stringify({ at: new Date().toISOString(), event, ...extra }));
    };
    const sockA = path.join(dir, 't20a.sock');
    const sockB = path.join(dir, 't20b.sock');
    const pA = startHost(sockA, '', { AETHER_TEST_PAUSE_IN_WAL_CS: '1' });
    await waitReady();
    const dA = discovery()!;
    const cA = await IpcClient.connect(sockA);
    await cA.handshake();
    stamp('A ready', { epoch: dA.fencingEpoch, hostPid: dA.pid });

    // A enters the WAL section, epoch check passes, pauses before write.
    const submitPromise = submitSetting(cA, 't20-a', 'race', 'A', 0)
      .catch((e) => ({ ok: false, code: 'CONN', error: String(e) }) as IpcResponse);
    await waitFor(() => fs.existsSync(path.join(sceneDir, 'test-pause-cs-ready.json')));
    expect(walSegmentSize()).toBe(0);
    stamp('A paused inside WAL section (epoch check passed, not yet written)', { epoch: dA.fencingEpoch, walOffset: 0, commandId: 't20-a', hookPhase: 'inCsAfterEpochCheck' });

    // Kill A's watchdog; B takes the authority flock but must NOT
    // advance the epoch while A holds the WAL section.
    killWatchdog();
    stamp('A watchdog killed', { epoch: dA.fencingEpoch });
    const pB = startHost(sockB);
    const epochPath = path.join(sceneDir, 'authority.epoch');
    const observations: { at: string; epochFile: number; discoveryInstance: string | null; bAlive: boolean }[] = [];
    const obsDeadline = Date.now() + 2500;
    while (Date.now() < obsDeadline) {
      const epochFile = parseInt(fs.readFileSync(epochPath, 'utf8'), 10);
      observations.push({ at: new Date().toISOString(), epochFile, discoveryInstance: discovery()?.hostInstanceId ?? null, bAlive: pB.exitCode === null });
      expect(epochFile).toBe(dA.fencingEpoch); // epoch++ has NOT happened
      expect(discovery()?.hostInstanceId).toBe(dA.hostInstanceId); // B not serving yet
      await new Promise((r) => setTimeout(r, 200));
    }
    stamp('B blocked before epoch++ while A in section', { observations: observations.length, epochFile: dA.fencingEpoch, bAlive: pB.exitCode === null });

    // Release A: epoch is still 1, so the holder's epoch check passes
    // and the frame lands durably; fence #2 then refuses the ACK
    // (watchdog dead) and A exits 4.
    fs.writeFileSync(path.join(sceneDir, 'test-pause-cs-release'), 'go');
    const aResult = await submitPromise;
    const aCommitted = aResult.ok === true && (aResult.result as { status?: string } | undefined)?.status === 'committed';
    expect(aCommitted).toBe(false);
    cA.close();
    expect(await exitCode(pA)).toBe(4);
    const walSize1 = walSegmentSize();
    expect(walSize1).toBeGreaterThan(0);
    const scan1 = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan1.corruption).toBeUndefined();
    expect(scan1.frames.length).toBe(1);
    expect(scan1.frames[0]!.epoch).toBe(dA.fencingEpoch);
    stamp('A frame durable (epoch still current at write), ACK refused, exit 4', { epoch: dA.fencingEpoch, walOffset: walSize1, commandId: 't20-a' });

    // B now advances epoch inside the section, recovers INCLUDING A's
    // epoch-1 frame (history, not truncated), and serves.
    await waitReady(dA.hostInstanceId);
    const dB = discovery()!;
    expect(dB.fencingEpoch).toBe(dA.fencingEpoch + 1);
    stamp('B epoch++ + recovery after section released', { epoch: dB.fencingEpoch, hostPid: dB.pid });
    const cB = await IpcClient.connect(sockB);
    await cB.handshake();
    const stB = await cB.call('getState');
    expect((stB.result as { revision: number }).revision).toBe(1);
    expect(((stB.result as { state: { settings: Record<string, unknown> } }).state.settings['race'])).toBe('A');
    // Retry of A's command: exactly once via rebuilt terminal.
    const retry = await submitSetting(cB, 't20-a', 'race', 'A', 1);
    expect((retry.result as { status: string }).status).toBe('committed');
    expect((retry.result as { revision: number }).revision).toBe(1);
    const bSubmit = await submitSetting(cB, 't20-b', 'bval', 'B', 1);
    expect((bSubmit.result as { status: string }).status).toBe('committed');
    const stB2 = await cB.call('getState');
    expect((stB2.result as { revision: number }).revision).toBe(2);
    const hashB = (stB2.result as { stateHash: string }).stateHash;
    stamp('B retry exactly once + own commit ACKed', { epoch: dB.fencingEpoch, revision: 2, stateHash: hashB, walOffset: walSegmentSize() });
    cB.close();

    // Restart B: both frames survive; ACKed commits intact.
    killGroup(pB);
    await exitCode(pB);
    startHost(sockB);
    await waitReady(dB.hostInstanceId);
    const c2 = await IpcClient.connect(sockB);
    await c2.handshake();
    const st2 = await c2.call('getState');
    expect((st2.result as { revision: number }).revision).toBe(2);
    expect((st2.result as { stateHash: string }).stateHash).toBe(hashB);
    const scan = scanWal(path.join(sceneDir, 'wal'), { segmentId: 1, offset: 0, nextLogSeq: 1, prevHash: GENESIS_HASH, epochFloor: 0 });
    expect(scan.corruption).toBeUndefined();
    expect(scan.frames.map((f) => f.epoch)).toEqual([dA.fencingEpoch, dB.fencingEpoch]);
    expect(scan.frames.filter((f) => f.record.kind === 'commit' && f.record.commandId === 't20-a').length).toBe(1);
    stamp('B restart: epoch-1 history frame + epoch-2 ACKed frame intact', { revision: 2, stateHash: hashB, walTailHash: scan.lastHash });
    c2.close();
    log.push('LOCK-T20 PASS: epoch++ serialized inside WAL section (observed epoch unchanged while predecessor in-section); in-section frame recovered as history; all ACKed commits retained after restart');
    writeEvidence('LOCK-T20.log', log);
  }, 120000);
});
