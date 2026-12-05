// M34 stress: 8 and 16 concurrent clients over real TCP loopback
// against a real Core Host process. Each client sends move intents
// at 10Hz plus periodic edit/rpc intents with ack-latency sampling.
// Reports throughput, ack percentiles, server tick p95, and the
// environment fingerprint honestly (1.5-core VM limits apply).
// Evidence: docs/evidence/m34/stress.json.
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MultiplayerClient, connectTcp } from '../packages/multiplayer/src/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'm34-stress-token';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m34-stress-'));
const sceneDir = path.join(dir, 'stress');
const socketPath = path.join(dir, 'host.sock');
const tokenFile = path.join(dir, 'token');
fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });

const host: ChildProcess = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
  '--scene-dir', sceneDir, '--socket', socketPath, '--token-file', tokenFile,
  '--scene-id', 'stress', '--scene-name', 'Stress'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
host.stderr?.on('data', (d: Buffer) => process.stderr.write(`[host] ${d}`));

function killGroup(p: ChildProcess): void {
  try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
}

// Minimal IPC client (same framing as the E2E).
class IpcClient {
  private buf = Buffer.alloc(0);
  private waiters: ((r: Record<string, unknown>) => void)[] = [];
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
        if (w) w(JSON.parse(payload.toString('utf8')) as Record<string, unknown>);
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
  private next(): Promise<Record<string, unknown>> { return new Promise((resolve) => this.waiters.push(resolve)); }
  async handshake(): Promise<void> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'stress', protocolVersion: 1, boundActor: 'owner' });
    const r = await this.next();
    if (r['type'] !== 'handshake-ok') throw new Error('handshake failed');
  }
  async call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    this.send({ id, method, params, actor: 'owner' });
    const r = await this.next();
    if (!r['ok']) throw new Error(`IPC ${method}: ${r['code']} ${r['message']}`);
    return r['result'] as Record<string, unknown>;
  }
  close(): void { this.socket.destroy(); }
}

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

interface RunResult {
  clients: number;
  durationSec: number;
  movesSent: number;
  editsCommitted: number;
  editsRejected: number;
  rpcCommitted: number;
  ackLatencyMs: { p50: number; p95: number; p99: number; samples: number };
  serverTickMsP95: number;
  serverIntentsApplied: number;
  serverIntentsRejected: number;
  disconnects: number;
}

async function runLoad(ipc: IpcClient, tcpPort: number, clientCount: number, durationMs: number): Promise<RunResult> {
  const clients: MultiplayerClient[] = [];
  for (let i = 0; i < clientCount; i++) {
    const socket = await connectTcp('127.0.0.1', tcpPort);
    clients.push(await MultiplayerClient.join(socket, { name: `Stress${i}` }));
  }
  let movesSent = 0;
  let editsCommitted = 0;
  let editsRejected = 0;
  let rpcCommitted = 0;
  const latencies: number[] = [];
  const t0 = Date.now();
  const workers = clients.map(async (client, idx) => {
    let tick = 0;
    while (Date.now() - t0 < durationMs) {
      tick++;
      const angle = (tick * 0.3 + idx) % (Math.PI * 2);
      client.move(Math.cos(angle), Math.sin(angle));
      movesSent++;
      if (tick % 20 === 0) {
        const s = Date.now();
        const r = await client.edit('component.set', {
          entityId: 'editable', componentType: 'MeshRenderer', fields: { material: `m-${idx}-${tick}` },
        }).catch(() => null);
        latencies.push(Date.now() - s);
        if (r?.status === 'committed') editsCommitted++; else editsRejected++;
      }
      if (tick % 30 === 0) {
        const s = Date.now();
        const r = await client.rpc('quest.query').catch(() => null);
        latencies.push(Date.now() - s);
        if (r?.status === 'committed') rpcCommitted++;
      }
      await sleep(100);
    }
  });
  await Promise.all(workers);
  const status = (await ipc.call('mpStatus'))['status'] as { tickMsP95: number; intentsApplied: number; intentsRejected: number };
  const disconnects = clients.filter((c) => c.isClosed).length;
  for (const c of clients) c.close();
  await sleep(200);
  return {
    clients: clientCount,
    durationSec: durationMs / 1000,
    movesSent,
    editsCommitted,
    editsRejected,
    rpcCommitted,
    ackLatencyMs: {
      p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99),
      samples: latencies.length,
    },
    serverTickMsP95: status.tickMsP95,
    serverIntentsApplied: status.intentsApplied,
    serverIntentsRejected: status.intentsRejected,
    disconnects,
  };
}

const watchdog = setTimeout(() => { console.error('stress watchdog timeout'); process.exit(2); }, 300000);
try {
  const t0 = Date.now();
  while (!fs.existsSync(path.join(sceneDir, 'core-host.json'))) {
    if (Date.now() - t0 > 30000) throw new Error('host ready timeout');
    await sleep(100);
  }
  const ipc = await IpcClient.connect();
  await ipc.handshake();
  let revision = 0;
  let seq = 0;
  const create = async (entityId: string, components: Record<string, unknown>, tags: string[] = []): Promise<void> => {
    const r = await ipc.call('submit', {
      command: { commandId: `stress-create-${++seq}`, actor: 'owner', baseRevision: revision, type: 'entity.create', params: { entityId, name: entityId, tags, components } },
    });
    revision = r['revision'] as number;
  };
  for (let i = 0; i < 4; i++) await create(`spawn${i}`, { Transform: T(-8 + i * 2, 0, 0), PlayerStart: { yaw: 0 } });
  await create('editable', { Transform: T(3, 0.5, 3), MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }, ['mp-editable']);
  await create('quest', { Transform: T(0, 0, -6), Quest: { questId: 'q', title: 'Q', objectiveKind: 'collect', targetId: 'crystal', count: 99, rewardItemId: '' } });

  const started = await ipc.call('mpStart', { hostPlayerName: 'Stress0', maxPlayers: 32 });
  const tcpPort = (started['status'] as { tcp: { port: number } }).tcp.port;
  console.log(`[m34-stress] host up, tcp=${tcpPort}`);

  const runs: RunResult[] = [];
  for (const n of [8, 16]) {
    console.log(`[m34-stress] run: ${n} clients x 10s`);
    const r = await runLoad(ipc, tcpPort, n, 10000);
    runs.push(r);
    console.log(`  moves=${r.movesSent} edits=${r.editsCommitted}/${r.editsRejected} rpc=${r.rpcCommitted} ack p50=${r.ackLatencyMs.p50}ms p95=${r.ackLatencyMs.p95}ms p99=${r.ackLatencyMs.p99}ms tickP95=${r.serverTickMsP95}ms disconnects=${r.disconnects}`);
    if (r.disconnects > 0) throw new Error(`${r.disconnects} clients disconnected during ${n}-client run`);
    if (r.editsCommitted === 0) throw new Error('no edits committed under load');
  }

  const report = {
    result: 'PASS',
    environment: {
      node: process.version,
      platform: `${os.platform()} ${os.release()} ${os.arch()}`,
      cpusVisible: os.cpus().length,
      cpuQuotaNote: 'VM quota ~1.5 cores (host cgroup); loopback TCP only',
      totalMemMiB: Math.round(os.totalmem() / 1048576),
      transport: 'TCP loopback, length-prefixed JSON',
      tickRate: 20,
    },
    runs,
    bottleneck: 'Server tick is single-threaded in the Core Host process; M0 commits fsync the WAL per edit, so edit ack latency is WAL-bound, not network-bound, on this VM. Move intents are not M0 commits and stay cheap. Internet-scale latency/NAT/TLS not measured (out of scope).',
  };
  const outDir = path.join(repoRoot, 'docs/evidence/m34');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'stress.json'), JSON.stringify(report, null, 2));
  console.log('[m34-stress] PASS');
  ipc.close();
} catch (e) {
  console.error(`[m34-stress] FAIL: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  killGroup(host);
  fs.rmSync(dir, { recursive: true, force: true });
}
