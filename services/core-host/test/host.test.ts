import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const TOKEN = 'test-token-123';

let dir: string;
let sceneDir: string;
let socketPath: string;
let tokenFile: string;
const procs: ChildProcess[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-host-'));
  sceneDir = path.join(dir, 'scene1');
  socketPath = path.join(dir, 'host.sock');
  tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
});

afterEach(async () => {
  for (const p of procs.splice(0)) {
    try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  }
  await new Promise((r) => setTimeout(r, 100));
  fs.rmSync(dir, { recursive: true, force: true });
});

function startHost(): ChildProcess {
  const p = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
    '--scene-dir', sceneDir, '--socket', socketPath, '--token-file', tokenFile,
    '--scene-id', 'scene1', '--scene-name', 'Host Test'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  procs.push(p);
  return p;
}

function killGroup(p: ChildProcess): void {
  // Crash simulation must kill the whole tree (npx -> tsx -> node host);
  // killing only the wrapper leaves the real host holding the flock.
  try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
}

async function waitFor(pred: () => boolean, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitReady(p: ChildProcess, prevInstanceId?: string): Promise<void> {
  await waitFor(() => {
    const discPath = path.join(sceneDir, 'core-host.json');
    if (!fs.existsSync(discPath)) return false;
    if (prevInstanceId === undefined) return true;
    try {
      const disc = JSON.parse(fs.readFileSync(discPath, 'utf8')) as { hostInstanceId: string };
      return disc.hostInstanceId !== prevInstanceId;
    } catch { return false; }
  });
  void p;
}

function readDiscovery(): { hostInstanceId: string; fencingEpoch: number; pid: number } {
  return JSON.parse(fs.readFileSync(path.join(sceneDir, 'core-host.json'), 'utf8')) as { hostInstanceId: string; fencingEpoch: number; pid: number };
}

interface IpcResponse { id?: number; ok?: boolean; result?: unknown; code?: string; message?: string; type?: string; [k: string]: unknown }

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
        const msg = JSON.parse(payload.toString('utf8')) as IpcResponse;
        const w = this.waiters.shift();
        if (w) w(msg);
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

  private next(): Promise<IpcResponse> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async handshake(extra: Record<string, unknown> = {}): Promise<IpcResponse> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'scene1', protocolVersion: 1, boundActor: 'owner', ...extra });
    return this.next();
  }

  async call(method: string, params: Record<string, unknown> = {}, actor?: string): Promise<IpcResponse> {
    const id = this.nextId++;
    this.send({ id, method, params, ...(actor !== undefined ? { actor } : {}) });
    return this.next();
  }

  close(): void { this.socket.destroy(); }
}

describe('core host IPC + authority lock', () => {
  it('starts, handshakes, submits commands, serves state', async () => {
    const p = startHost();
    await waitReady(p);
    const client = await IpcClient.connect(socketPath);
    const hs = await client.handshake();
    expect(hs['type']).toBe('handshake-ok');
    const r = await client.call('submit', {
      command: { commandId: 'h1', actor: 'owner', baseRevision: 0, type: 'entity.create', params: { entityId: 'e1', name: 'Hero' } },
    });
    expect(r.ok).toBe(true);
    expect((r.result as { status: string }).status).toBe('committed');
    const st = await client.call('getState');
    const state = (st.result as { state: { entities: Record<string, { name: string }> } }).state;
    expect(state.entities['e1']!.name).toBe('Hero');
    client.close();
  });

  it('CP-T49: second Core Host cannot become authoritative', async () => {
    const p1 = startHost();
    await waitReady(p1);
    const p2 = startHost();
    const exitCode = await new Promise<number | null>((resolve) => p2.on('exit', (code) => resolve(code)));
    expect(exitCode).toBe(3); // LOCK_HELD
    // First host still serves.
    const client = await IpcClient.connect(socketPath);
    await client.handshake();
    const st = await client.call('status');
    expect(st.ok).toBe(true);
    client.close();
  });

  it('CP-T50: stale lock (dead pid) recovered with incremented fencing epoch', async () => {
    const p1 = startHost();
    await waitReady(p1);
    const disc1 = readDiscovery();
    killGroup(p1);
    await new Promise((r) => setTimeout(r, 300));
    // Age the lock heartbeat beyond staleness by backdating mtime.
    const lockPath = path.join(sceneDir, 'authority.lock.json');
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(lockPath, past, past);
    const p2 = startHost();
    await waitReady(p2, disc1.hostInstanceId);
    const disc2 = readDiscovery();
    expect(disc2.fencingEpoch).toBe(disc1.fencingEpoch + 1);
  });

  it('CP-T51: PID reuse does not block takeover (start-time mismatch)', async () => {
    const p1 = startHost();
    await waitReady(p1);
    killGroup(p1);
    await new Promise((r) => setTimeout(r, 300));
    // Forge lock with a LIVE pid (this test process) but wrong start time.
    const lockPath = path.join(sceneDir, 'authority.lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Record<string, unknown>;
    lock['pid'] = process.pid;
    lock['processStartTime'] = '1'; // mismatched
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const prevDisc = readDiscovery();
    const p2 = startHost();
    await waitReady(p2, prevDisc.hostInstanceId);
    const client = await IpcClient.connect(socketPath);
    const hs = await client.handshake();
    expect(hs['type']).toBe('handshake-ok');
    client.close();
  });

  it('CP-T52: lock loss stops writes', async () => {
    const p = startHost();
    await waitReady(p);
    const client = await IpcClient.connect(socketPath);
    await client.handshake();
    // Simulate lock takeover by another host: replace lock content.
    const lockPath = path.join(sceneDir, 'authority.lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Record<string, unknown>;
    lock['hostInstanceId'] = 'someone-else';
    lock['fencingEpoch'] = 99;
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const r = await client.call('submit', {
      command: { commandId: 'lockloss-1', actor: 'owner', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } },
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('AUTHORITY_LOCK_LOST');
    client.close();
  });

  it('CP-T77: unauthenticated / wrong-epoch / actor-mismatch IPC rejected', async () => {
    const p = startHost();
    await waitReady(p);
    // Bad token
    const c1 = await IpcClient.connect(socketPath);
    const bad = await c1.handshake({ token: 'wrong' });
    expect(bad['type']).toBe('handshake-error');
    c1.close();
    // Wrong fencing epoch
    const c2 = await IpcClient.connect(socketPath);
    const epochBad = await c2.handshake({ fencingEpoch: 999 });
    expect(epochBad['type']).toBe('handshake-error');
    expect(epochBad['code']).toBe('IPC_EPOCH_MISMATCH');
    c2.close();
    // Actor mismatch after valid handshake
    const c3 = await IpcClient.connect(socketPath);
    await c3.handshake();
    const r = await c3.call('submit', {
      command: { commandId: 'spoof-1', actor: 'mallory', baseRevision: 0, type: 'scene.setSetting', params: { key: 'k', value: 1 } },
    }, 'mallory');
    expect(r.ok).toBe(false);
    expect(r.code).toBe('IPC_ACTOR_MISMATCH');
    // State unchanged
    const st = await c3.call('getState');
    expect((st.result as { revision: number }).revision).toBe(0);
    c3.close();
  });

  it('CP-T78/CP-T53: reconnect after disconnect (backend restart) converges via commandId dedupe; single authority', async () => {
    const p = startHost();
    await waitReady(p);
    const discBefore = readDiscovery();
    const c1 = await IpcClient.connect(socketPath);
    await c1.handshake();
    const cmd = { commandId: 'recon-1', actor: 'owner', baseRevision: 0, type: 'scene.incrementCounter', params: { key: 'n' } };
    const r1 = await c1.call('submit', { command: cmd });
    expect((r1.result as { status: string }).status).toBe('committed');
    c1.close();
    // Reconnect (backend restart equivalent): same host, dedupe returns original.
    const c2 = await IpcClient.connect(socketPath);
    const hs = await c2.handshake();
    expect(hs['type']).toBe('handshake-ok');
    const r2 = await c2.call('submit', { command: cmd });
    expect((r2.result as { status: string; revision: number }).revision).toBe(1);
    const st = await c2.call('getState');
    expect((st.result as { state: { settings: Record<string, unknown> } }).state.settings['n']).toBe(1);
    c2.close();
    // Still exactly one host process: discovery pid unchanged across reconnect.
    const disc = readDiscovery();
    expect(disc.pid).toBe(discBefore.pid);
    expect(disc.hostInstanceId).toBe(discBefore.hostInstanceId);
  });

  it('CP-T55: mirror disconnect + resync via getChanges', async () => {
    const p = startHost();
    await waitReady(p);
    const c = await IpcClient.connect(socketPath);
    await c.handshake();
    await c.call('submit', { command: { commandId: 'm1', actor: 'owner', baseRevision: 0, type: 'entity.create', params: { entityId: 'e1', name: 'A' } } });
    await c.call('submit', { command: { commandId: 'm2', actor: 'owner', baseRevision: 1, type: 'entity.rename', params: { entityId: 'e1', name: 'B' } } });
    const changes = await c.call('getChanges', { since: 0 });
    const res = changes.result as { resyncRequired: boolean; changes: unknown[]; revision: number };
    expect(res.resyncRequired).toBe(false);
    expect(res.changes).toHaveLength(2);
    expect(res.revision).toBe(2);
    c.close();
  });
});
