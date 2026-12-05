// M34 multi-process E2E: real Core Host process + real client
// processes over localhost TCP/WebSocket sockets.
//
// Phases: coop full flow (lever->door->3 crystals->exit->win), WS
// join, permission revocation, host SIGKILL crash + restart recovery
// (epoch+1, autostart re-listen, no duplicate commits), client crash
// mid-intent + resume exactly-once, packet flood containment.
// Evidence: docs/evidence/m34/e2e-summary.json (written on pass and
// on failure).
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'm34-e2e-token';
const evidence: Record<string, unknown> = { phases: [] as string[] };
const phases = evidence['phases'] as string[];

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
  phases.push(msg);
  console.log(`  ok: ${msg}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  while (!(await pred())) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${what}`);
    await sleep(100);
  }
}

// ---- host process + IPC -------------------------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m34-e2e-'));
const sceneDir = path.join(dir, 'coop');
const socketPath = path.join(dir, 'host.sock');
const tokenFile = path.join(dir, 'token');
fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
const procs: ChildProcess[] = [];

function startHost(): ChildProcess {
  const p = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
    '--scene-dir', sceneDir, '--socket', socketPath, '--token-file', tokenFile,
    '--scene-id', 'coop', '--scene-name', 'Coop E2E'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  p.stderr?.on('data', (d: Buffer) => process.stderr.write(`[host] ${d}`));
  procs.push(p);
  return p;
}
function killGroup(p: ChildProcess): void {
  try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
}
function discovery(): { hostInstanceId: string; fencingEpoch: number } {
  return JSON.parse(fs.readFileSync(path.join(sceneDir, 'core-host.json'), 'utf8')) as { hostInstanceId: string; fencingEpoch: number };
}
async function waitReady(prevInstanceId?: string): Promise<void> {
  await waitFor(() => {
    const p = path.join(sceneDir, 'core-host.json');
    if (!fs.existsSync(p)) return false;
    if (prevInstanceId === undefined) return true;
    try { return discovery().hostInstanceId !== prevInstanceId; } catch { return false; }
  }, 30000, 'host ready');
}

interface IpcResponse { id?: number; ok?: boolean; result?: Record<string, unknown>; code?: string; message?: string; type?: string }
class IpcClient {
  private buf = Buffer.alloc(0);
  private waiters: ((r: IpcResponse) => void)[] = [];
  private nextId = 1;
  private constructor(private socket: net.Socket) {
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
  static connect(): Promise<IpcClient> {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(socketPath, () => resolve(new IpcClient(s)));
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
  async handshake(): Promise<void> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'coop', protocolVersion: 1, boundActor: 'owner' });
    const r = await this.next();
    if (r.type !== 'handshake-ok') throw new Error(`handshake failed: ${JSON.stringify(r)}`);
  }
  async call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    this.send({ id, method, params, actor: 'owner' });
    const r = await this.next();
    if (!r.ok) throw new Error(`IPC ${method} failed: ${r.code} ${r.message}`);
    return r.result ?? {};
  }
  close(): void { this.socket.destroy(); }
}

// ---- client processes -----------------------------------------------------------

interface ClientReply { id?: number; ready?: boolean; ok?: boolean; [k: string]: unknown }
class ClientProc {
  private buf = '';
  private waiters = new Map<number, (r: ClientReply) => void>();
  private nextId = 1;
  readyState: ClientReply | null = null;
  exited = false;
  constructor(private proc: ChildProcess, public name: string) {
    proc.stdout?.on('data', (d: Buffer) => {
      this.buf += d.toString('utf8');
      let idx: number;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx);
        this.buf = this.buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as ClientReply;
        if (msg.ready) { this.readyState = msg; continue; }
        if (typeof msg.id === 'number') {
          const w = this.waiters.get(msg.id);
          if (w) { this.waiters.delete(msg.id); w(msg); }
        }
      }
    });
    proc.stderr?.on('data', (d: Buffer) => process.stderr.write(`[client ${name}] ${d}`));
    proc.on('exit', () => { this.exited = true; });
  }
  async waitReady(): Promise<ClientReply> {
    await waitFor(() => this.readyState !== null, 30000, `client ${this.name} ready`);
    return this.readyState!;
  }
  cmd(cmd: string, extra: Record<string, unknown> = {}): Promise<ClientReply> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, resolve);
      setTimeout(() => { if (this.waiters.delete(id)) reject(new Error(`client ${this.name} cmd ${cmd} timeout`)); }, 40000);
      this.proc.stdin?.write(JSON.stringify({ id, cmd, ...extra }) + '\n');
    });
  }
  async state(): Promise<ClientReply> { return this.cmd('state'); }
  async pollState(pred: (s: ClientReply) => boolean, timeoutMs: number, what: string): Promise<ClientReply> {
    const t0 = Date.now();
    for (;;) {
      const s = await this.state();
      if (pred(s)) return s;
      if (Date.now() - t0 > timeoutMs) throw new Error(`pollState timeout: ${what}`);
      await sleep(150);
    }
  }
}

function startClient(name: string, port: number, opts: { ws?: boolean; tokenFile?: string } = {}): ClientProc {
  const args = ['tsx', path.join(repoRoot, 'tests/m34-client.mts'), '--port', String(port), '--name', name];
  if (opts.ws) args.push('--ws');
  if (opts.tokenFile) args.push('--resume-token-file', opts.tokenFile);
  const p = spawn('npx', args, { cwd: repoRoot, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  procs.push(p);
  return new ClientProc(p, name);
}

// ---- scene ------------------------------------------------------------------------

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
async function buildScene(ipc: IpcClient): Promise<number> {
  let revision = 0;
  let seq = 0;
  const create = async (entityId: string, components: Record<string, unknown>, tags: string[] = []): Promise<void> => {
    const r = await ipc.call('submit', {
      command: { commandId: `e2e-create-${++seq}`, actor: 'owner', baseRevision: revision, type: 'entity.create', params: { entityId, name: entityId, tags, components } },
    });
    assert(r['status'] === 'committed', `scene build: create ${entityId}`);
    revision = r['revision'] as number;
  };
  await create('spawn1', { Transform: T(-8, 0, 0), PlayerStart: { yaw: 0 } });
  await create('spawn2', { Transform: T(-8, 0, 3), PlayerStart: { yaw: 0 } });
  await create('lever', { Transform: T(-4, 0.5, 0), Interactable: { kind: 'use', itemId: '', prompt: 'Pull', range: 2.5, once: false, targetEntityId: 'door' } });
  await create('door', {
    Transform: T(0, 1, 0),
    Collider: { shape: 'box', size: { x: 1, y: 2, z: 4 }, isTrigger: false },
    Interactable: { kind: 'door', itemId: '', prompt: 'Door', range: 2.5, once: false, open: false },
  }, ['solid']);
  await create('wallN', { Transform: T(0, 1, 6), Collider: { shape: 'box', size: { x: 1, y: 2, z: 8 }, isTrigger: false } }, ['solid']);
  await create('wallS', { Transform: T(0, 1, -6), Collider: { shape: 'box', size: { x: 1, y: 2, z: 8 }, isTrigger: false } }, ['solid']);
  for (let i = 1; i <= 3; i++) {
    await create(`crystal${i}`, {
      Transform: T(4 + i, 0.5, 0),
      Item: { itemId: 'crystal', displayName: 'Crystal' },
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take', range: 2.5, once: true },
    });
  }
  await create('quest', { Transform: T(0, 0, -6), Quest: { questId: 'gather', title: 'Gather crystals', objectiveKind: 'collect', targetId: 'crystal', count: 3, rewardItemId: '' } });
  await create('exit', { Transform: T(12, 0, 0) }, ['exit']);
  await create('guard', { Transform: T(6, 0, -6), Npc: { behavior: 'patrol', speed: 2, senseRange: 12, patrolPoints: [{ x: 6, z: -6 }, { x: 6, z: 6 }], displayName: 'Guard' } });
  await create('editable', { Transform: T(3, 0.5, 3), MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }, ['mp-editable']);
  return revision;
}

async function leverCommits(ipc: IpcClient): Promise<number> {
  const log = await ipc.call('mpLog', { limit: 500 });
  const entries = log['entries'] as { kind: string; detail: string; result: string }[];
  return entries.filter((e) => e.kind === 'intent.interact' && e.detail.startsWith('lever') && e.result === 'committed').length;
}

// ---- main ----------------------------------------------------------------------------

const watchdog = setTimeout(() => { console.error('E2E watchdog timeout'); process.exit(2); }, 300000);
try {
  console.log('[m34-e2e] starting host');
  let host = startHost();
  await waitReady();
  let ipc = await IpcClient.connect();
  await ipc.handshake();
  const epoch0 = discovery().fencingEpoch;
  const sceneRevision = await buildScene(ipc);
  evidence['sceneRevision'] = sceneRevision;

  const started = await ipc.call('mpStart', { hostPlayerName: 'Host' });
  const status = started['status'] as { addresses: { tcp: string; ws: string }; tcp: { port: number }; ws: { port: number } };
  const tcpPort = status.tcp.port;
  const wsPort = status.ws.port;
  evidence['addresses'] = status.addresses;
  assert(tcpPort > 0 && wsPort > 0, `mpStart bound tcp=${tcpPort} ws=${wsPort}`);

  console.log('[m34-e2e] coop flow: two TCP client processes');
  const p1 = startClient('Host', tcpPort);
  const p2 = startClient('Guest', tcpPort);
  const s1 = await p1.waitReady();
  const s2 = await p2.waitReady();
  assert(s1['role'] === 'host' && s2['role'] === 'player', 'roles: Host=host, Guest=player');
  const hostStatus = await ipc.call('status');
  await p1.pollState((s) => s['revision'] === hostStatus['revision'], 10000, 'P1 at host revision');
  await p2.pollState((s) => s['revision'] === hostStatus['revision'], 10000, 'P2 at host revision');
  assert(true, 'both clients snapshot at host revision');
  assert(s1['sceneHash'] === (hostStatus['stateHash'] as string).slice(0, 32), 'P1 mirror hash == host stateHash');

  await p1.cmd('walk', { x: -4, z: 0 });
  const lever = await p1.cmd('interact', { entityId: 'lever' });
  assert(lever.ok === true, 'P1 lever interact committed');
  await p2.pollState((s) => s['doorOpen'] === true, 10000, 'P2 sees door open');
  assert(true, 'P2 observes door open via scene delta');

  await p1.cmd('walk', { x: 5, z: 0 });
  assert((await p1.cmd('interact', { entityId: 'crystal1' })).ok === true, 'P1 picks crystal1');
  await p2.cmd('walk', { x: 6, z: 0 });
  assert((await p2.cmd('interact', { entityId: 'crystal2' })).ok === true, 'P2 picks crystal2');
  await p1.cmd('walk', { x: 7, z: 0 });
  assert((await p1.cmd('interact', { entityId: 'crystal3' })).ok === true, 'P1 picks crystal3');
  await p2.pollState((s) => (s['quests'] as { complete: boolean }[])[0]?.complete === true, 10000, 'shared quest complete');
  assert(true, 'shared quest complete on both clients (3/3)');

  await p1.cmd('walk', { x: 12, z: 0 });
  await p2.cmd('walk', { x: 12, z: 1 });
  const w1 = await p1.pollState((s) => s['win'] === true, 10000, 'P1 win');
  const w2 = await p2.pollState((s) => s['win'] === true, 10000, 'P2 win');
  assert(w1['win'] === true && w2['win'] === true, 'win condition reached for both players');
  const hostAfter = await ipc.call('status');
  assert(w1['sceneHash'] === (hostAfter['stateHash'] as string).slice(0, 32) && w2['sceneHash'] === w1['sceneHash'], 'mirrors converge to host hash after coop flow');
  evidence['coopRevision'] = hostAfter['revision'];

  console.log('[m34-e2e] WebSocket client joins');
  const pws = startClient('WsGuest', wsPort, { ws: true });
  const sws = await pws.waitReady();
  assert((sws['players'] as unknown[]).length === 3, 'WS client joins: 3 players present');
  await pws.cmd('quit');

  console.log('[m34-e2e] permission revocation');
  const mpStatus = (await ipc.call('mpStatus'))['status'] as { players: { sessionId: string; name: string }[] };
  const guestSession = mpStatus.players.find((p) => p.name === 'Guest')!;
  assert((await ipc.call('mpRevoke', { sessionId: guestSession.sessionId }))['ok'] === true, 'mpRevoke Guest');
  const denied = await p2.cmd('edit', { commandType: 'component.set', params: { entityId: 'editable', componentType: 'MeshRenderer', fields: { material: 'black' } } });
  assert(denied.ok === false && (denied['result'] as { code?: string })?.code === 'MP_PERMISSION_REVOKED', 'revoked Guest edit rejected MP_PERMISSION_REVOKED');

  console.log('[m34-e2e] host crash + restart recovery');
  const revBeforeCrash = (await ipc.call('status'))['revision'] as number;
  const instanceBefore = discovery().hostInstanceId;
  ipc.close();
  killGroup(host);
  await sleep(500);
  host = startHost();
  await waitReady(instanceBefore);
  assert(discovery().fencingEpoch === epoch0 + 1, `fencing epoch incremented ${epoch0} -> ${epoch0 + 1}`);
  ipc = await IpcClient.connect();
  await ipc.handshake();
  const statusAfter = await ipc.call('status');
  assert(statusAfter['revision'] === revBeforeCrash, 'WAL recovery: revision unchanged across crash (no duplicate commits)');
  await waitFor(async () => ((await ipc.call('mpStatus'))['status'] as { running: boolean }).running === true, 15000, 'mp autostart after restart');
  assert(true, 'multiplayer autostarted on restarted host (config-persisted)');
  const recon = await p1.cmd('reconnect');
  assert(recon.ok === true && recon['resumed'] === true, 'P1 session resumed after host restart');
  assert(recon['revision'] === revBeforeCrash && recon['doorOpen'] === true, 'resumed state consistent (revision + door open)');
  await p1.cmd('walk', { x: -4, z: 0 }); // resumed avatar respawns at PlayerStart
  const lever2 = await p1.cmd('interact', { entityId: 'lever' });
  assert(lever2.ok === true, `post-restart interact committed (${JSON.stringify(lever2['result'])})`);
  await p1.pollState((s) => s['doorOpen'] === false, 10000, 'door toggles closed after restart interact');
  assert(true, 'post-restart interact commits exactly once (door toggles closed)');
  assert(((await ipc.call('status'))['revision'] as number) === revBeforeCrash + 1, 'exactly one new revision after restart interact');

  console.log('[m34-e2e] client crash mid-intent + resume');
  const commitsBefore = await leverCommits(ipc);
  const p3Token = path.join(dir, 'p3-resume-token');
  const p3 = startClient('Crasher', tcpPort, { tokenFile: p3Token });
  await p3.waitReady();
  await p3.cmd('walk', { x: -4, z: 0 });
  void p3.cmd('crashInteract', { entityId: 'lever' }).catch(() => undefined);
  await waitFor(() => p3.exited, 15000, 'crasher process exited');
  await sleep(500);
  const p3b = startClient('Crasher', tcpPort, { tokenFile: p3Token });
  const s3 = await p3b.waitReady();
  assert(s3['resumed'] === true, 'crashed client session resumed with token');
  if (s3['doorOpen'] !== true) {
    await p3b.cmd('walk', { x: -4, z: 0 });
    assert((await p3b.cmd('interact', { entityId: 'lever' })).ok === true, 'resume client completes lever interact');
  }
  const commitsAfter = await leverCommits(ipc);
  assert(commitsAfter - commitsBefore === 1, `crash+resume applied lever exactly once (commits ${commitsBefore} -> ${commitsAfter})`);
  evidence['crashResumeCommits'] = { before: commitsBefore, after: commitsAfter };

  console.log('[m34-e2e] packet flood containment');
  const flood = await p3b.cmd('flood', { count: 600 });
  assert(flood['kickedReason'] !== null || flood['closed'] === true, 'flooding client kicked/disconnected');
  const mpAfterFlood = (await ipc.call('mpStatus'))['status'] as { running: boolean };
  assert(mpAfterFlood.running === true, 'server responsive after flood');
  const p1After = await p1.state();
  assert(p1After.ok === true, 'other client unaffected by flood');

  evidence['result'] = 'PASS';
  evidence['epoch'] = { before: epoch0, after: discovery().fencingEpoch };
  console.log('[m34-e2e] PASS');
} catch (e) {
  evidence['result'] = 'FAIL';
  evidence['error'] = e instanceof Error ? e.message : String(e);
  console.error(`[m34-e2e] FAIL: ${evidence['error']}`);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  for (const p of procs.splice(0)) killGroup(p);
  const outDir = path.join(repoRoot, 'docs/evidence/m34');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'e2e-summary.json'), JSON.stringify(evidence, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
}
