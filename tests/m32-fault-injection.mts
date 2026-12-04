// M32 fault-injection suite (review #20): REAL failures against real
// processes/files — host crash after/before WAL commit, IPC timeout,
// duplicate requests, permission revocation, WAL tail corruption,
// corrupted diagnostic data, missing assets, save corruption, preview
// worker death. Writes docs/evidence/m32/fault-injection.json.
// Run: npx tsx tests/m32-fault-injection.mts
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene, createGrid,
  diagnoseQa, qaReportAsDiagnosticReport, planBatchFix, checkExport, unverifiedRecord,
  type SceneData, type EntityData,
} from '../packages/engine-core/src/index.js';
import { GameRuntime, MemorySaveStorage, FIXED_DT } from '../packages/runtime/src/index.js';
import { PreviewClient } from '../packages/preview/src/client.js';
import { createNodePreviewTransport } from '../packages/preview/src/node-transport.js';
import { collectEnvironmentFingerprint } from '../packages/qa-lab/src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const TOKEN = 'm32-fi-token';

interface FiResult { id: string; name: string; verdict: 'PASS' | 'FAIL'; detail: string; durationMs: number }
const results: FiResult[] = [];
async function fi(id: string, name: string, fn: () => Promise<string>): Promise<void> {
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
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

// ---------- core-host harness ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-m32fi-'));
const sceneDir = path.join(dir, 'scene1');
const socketPath = path.join(dir, 'host.sock');
const tokenFile = path.join(dir, 'token');
fs.writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
const procs: ChildProcess[] = [];

function startHost(): ChildProcess {
  const p = spawn('npx', ['tsx', path.join(repoRoot, 'services/core-host/src/main.ts'),
    '--scene-dir', sceneDir, '--socket', socketPath, '--token-file', tokenFile,
    '--scene-id', 'scene1', '--scene-name', 'FI Test'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  procs.push(p);
  return p;
}
function killGroup(p: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  try { if (p.pid) process.kill(-p.pid, signal); } catch { try { p.kill(signal); } catch { /* gone */ } }
}
function discovery(): { hostInstanceId: string; fencingEpoch: number; pid: number } | null {
  try { return JSON.parse(fs.readFileSync(path.join(sceneDir, 'core-host.json'), 'utf8')); } catch { return null; }
}
async function waitFor(pred: () => boolean, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}
async function waitReady(prevInstanceId?: string): Promise<void> {
  await waitFor(() => {
    const d = discovery();
    return !!d && (prevInstanceId === undefined || d.hostInstanceId !== prevInstanceId);
  });
}

interface IpcResponse { id?: number; ok?: boolean; result?: any; code?: string; [k: string]: unknown }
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
  private next(timeoutMs = 15000): Promise<IpcResponse> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('IPC timeout')), timeoutMs);
      this.waiters.push((r) => { clearTimeout(t); resolve(r); });
    });
  }
  async handshake(): Promise<IpcResponse> {
    this.send({ type: 'handshake', token: TOKEN, sceneId: 'scene1', protocolVersion: 1, boundActor: 'owner' });
    return this.next();
  }
  async call(method: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<IpcResponse> {
    const id = this.nextId++;
    this.send({ id, method, params });
    return this.next(timeoutMs);
  }
  sendRaw(method: string, params: Record<string, unknown>): void {
    this.send({ id: this.nextId++, method, params });
  }
  close(): void { this.socket.destroy(); }
}

async function submitEntity(client: IpcClient, commandId: string, entityId: string): Promise<IpcResponse> {
  const st = await client.call('status');
  const rev = (st.result as { revision: number }).revision;
  return client.call('submit', {
    command: { commandId, actor: 'owner', baseRevision: rev, type: 'entity.create', params: { entityId, name: entityId } },
  });
}

// ---------- host-process fault cases ----------
let host = startHost();
await waitReady();
let client = await IpcClient.connect(socketPath);
await client.handshake();

await fi('FI-01', 'crash after WAL commit: committed entity survives SIGKILL + restart', async () => {
  const r = await submitEntity(client, 'fi01-1', 'fi01-entity');
  assert(r.ok !== false, `submit failed: ${JSON.stringify(r)}`);
  const prev = discovery()!.hostInstanceId;
  killGroup(host);
  client.close();
  host = startHost();
  await waitReady(prev);
  client = await IpcClient.connect(socketPath);
  await client.handshake();
  const state = await client.call('getState');
  const entities = (state.result as { state: { entities: Record<string, unknown> } }).state.entities;
  assert(entities['fi01-entity'], 'committed entity missing after crash recovery');
  return 'entity present after SIGKILL + restart';
});

await fi('FI-02', 'crash mid-submit (before ACK): recovered state is consistent, never torn', async () => {
  const st = await client.call('status');
  const revBefore = (st.result as { revision: number }).revision;
  client.sendRaw('submit', {
    command: { commandId: 'fi02-1', actor: 'owner', baseRevision: revBefore, type: 'entity.create', params: { entityId: 'fi02-entity', name: 'fi02' } },
  });
  const prev = discovery()!.hostInstanceId;
  killGroup(host);
  client.close();
  host = startHost();
  await waitReady(prev);
  client = await IpcClient.connect(socketPath);
  await client.handshake();
  const st2 = await client.call('status');
  const revAfter = (st2.result as { revision: number }).revision;
  const state = await client.call('getState');
  const entities = (state.result as { state: { entities: Record<string, unknown> } }).state.entities;
  const present = !!entities['fi02-entity'];
  assert(revAfter === revBefore || revAfter === revBefore + 1, `revision jumped ${revBefore} -> ${revAfter}`);
  assert(present === (revAfter === revBefore + 1), `torn state: entity present=${present} but revision ${revBefore}->${revAfter}`);
  assert(entities['fi01-entity'], 'earlier commit lost');
  return `consistent: revision ${revBefore}->${revAfter}, entity present=${present}`;
});

await fi('FI-03', 'IPC timeout: SIGSTOP host -> call times out; SIGCONT -> host healthy', async () => {
  killGroup(host, 'SIGSTOP');
  let timedOut = false;
  try {
    await client.call('status', {}, 1500);
  } catch (e) {
    timedOut = e instanceof Error && e.message === 'IPC timeout';
  }
  killGroup(host, 'SIGCONT');
  assert(timedOut, 'call did not time out while host stopped');
  // The queued status response may arrive first; drain with a fresh call.
  const st = await client.call('status', {}, 15000).catch(() => client.call('status', {}, 15000));
  assert(st.ok !== false, 'host unhealthy after SIGCONT');
  return 'timeout observed; host resumed and answered';
});

await fi('FI-04', 'duplicate request: same commandId submitted twice applies once', async () => {
  const st = await client.call('status');
  const rev = (st.result as { revision: number }).revision;
  const cmd = { commandId: 'fi04-dup', actor: 'owner', baseRevision: rev, type: 'entity.create', params: { entityId: 'fi04-entity', name: 'fi04' } };
  const r1 = await client.call('submit', { command: cmd });
  const st2 = await client.call('status');
  const rev2 = (st2.result as { revision: number }).revision;
  const r2 = await client.call('submit', { command: { ...cmd, baseRevision: rev2 } });
  const st3 = await client.call('status');
  const rev3 = (st3.result as { revision: number }).revision;
  assert(rev2 === rev + 1, `first submit did not commit (${rev}->${rev2})`);
  assert(rev3 === rev2, `duplicate applied again (${rev2}->${rev3})`);
  return `duplicate rejected/no-op (r2 code=${String((r2.result as { code?: string })?.code ?? r2.code ?? 'n/a')}), revision stable at ${rev3}`;
});

await fi('FI-10', 'WAL tail corruption: garbage bytes appended -> recovery truncates torn tail, commits intact', async () => {
  const prev = discovery()!.hostInstanceId;
  killGroup(host);
  client.close();
  await new Promise((r) => setTimeout(r, 300));
  const walDir = path.join(sceneDir, 'wal');
  const walFiles = fs.readdirSync(walDir).map((f) => path.join(walDir, f)).filter((f) => fs.statSync(f).isFile());
  assert(walFiles.length > 0, `no WAL files found in ${walDir}`);
  for (const f of walFiles) fs.appendFileSync(f, Buffer.from('GARBAGE-TORN-TAIL-XXXX'));
  host = startHost();
  await waitReady(prev);
  client = await IpcClient.connect(socketPath);
  await client.handshake();
  const state = await client.call('getState');
  const entities = (state.result as { state: { entities: Record<string, unknown> } }).state.entities;
  assert(entities['fi01-entity'] && entities['fi04-entity'], 'committed entities lost after WAL tail corruption');
  const r = await submitEntity(client, 'fi10-after', 'fi10-entity');
  assert(r.ok !== false, 'host cannot commit after corruption recovery');
  return `recovered from torn WAL tail (${walFiles.join(',')}); new commits work`;
});

killGroup(host);
client.close();

// ---------- in-process real-path fault cases ----------
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
function ent(id: string, components: EntityData['components']): EntityData {
  return { id, name: id, parentId: null, tags: [], components } as EntityData;
}
function qaScene(): SceneData {
  const scene = emptyScene('fi-qa', 'FIQA');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  scene.entities['spawn'] = ent('spawn', { Transform: T(0, 0, 0), PlayerStart: { yaw: 0 } });
  scene.entities['a'] = ent('a', { Transform: T(0, 0.5, 5), Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false } });
  scene.entities['b'] = ent('b', { Transform: T(0.4, 0.5, 5), Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false } });
  scene.entities['prop'] = ent('prop', { Transform: T(5, 0.5, 5), MeshRenderer: { mesh: { assetId: 'gone-asset' }, primitive: '', material: 'default' } });
  return scene;
}

await fi('FI-05', 'permission revocation: revoked actor submit rejected, revision unchanged', async () => {
  const scene = qaScene();
  const exec = new CommandExecutor({
    initialScene: scene, persistence: new MemoryPersistence(scene), registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'], guest: ['scene.edit'] },
  });
  await exec.recover();
  const ok = await exec.submit({ commandId: 'fi05-1', actor: 'guest', baseRevision: exec.revision, type: 'entity.create', params: { entityId: 'guest-entity', name: 'g' } });
  assert(ok.status === 'committed', 'guest submit should commit before revocation');
  const revBefore = exec.revision;
  await exec.revokePermission('guest', 'scene.edit');
  const denied = await exec.submit({ commandId: 'fi05-3', actor: 'guest', baseRevision: exec.revision, type: 'entity.create', params: { entityId: 'guest-entity-2', name: 'g2' } });
  assert(denied.status !== 'committed', 'revoked actor submit committed');
  assert(exec.revision === revBefore, 'revision moved on denied submit');
  assert(!exec.getState().entities['guest-entity-2'], 'denied entity exists');
  return `denied with ${denied.code}; revision stable`;
});

await fi('FI-06', 'corrupted diagnostic data: tampered QA report rejected by repair planner', async () => {
  const scene = qaScene();
  const qa = diagnoseQa(scene, 7, { assetIndex: [] });
  const issue = qa.issues.find((i) => i.type === 'COLLISION_INTERPENETRATION');
  assert(issue, 'no collision issue in fixture');
  const report = qaReportAsDiagnosticReport(qa);
  // Tamper objectVersion -> STALE_OBJECT.
  const tampered = structuredClone(report);
  tampered.issues.find((i) => i.issueId === issue.issueId)!.objectVersion = 'deadbeefdeadbeef';
  const plan1 = planBatchFix(tampered, [issue.issueId], scene, 7);
  assert(plan1.ok === false && plan1.rejected[0]?.code === 'STALE_OBJECT', `expected STALE_OBJECT, got ${JSON.stringify(plan1.rejected)}`);
  // Tamper revision -> STALE_DIAGNOSIS.
  const tampered2 = structuredClone(report);
  tampered2.sceneRevision = 999;
  const plan2 = planBatchFix(tampered2, [issue.issueId], scene, 7);
  assert(plan2.ok === false && plan2.rejected[0]?.code === 'STALE_DIAGNOSIS', `expected STALE_DIAGNOSIS, got ${JSON.stringify(plan2.rejected)}`);
  // Garbage issue id -> rejected, no crash.
  const plan3 = planBatchFix(report, ['m13-0000000000'], scene, 7);
  assert(plan3.ok === false, 'garbage issue id accepted');
  return 'tampered reports rejected (STALE_OBJECT / STALE_DIAGNOSIS / unknown id)';
});

await fi('FI-07', 'missing asset reference: QA detector flags it; commercial export gate blocks', async () => {
  const scene = qaScene();
  const qa = diagnoseQa(scene, 1, { assetIndex: [{ assetId: 'other', licenseStatus: 'commercial' }], commercialMode: true });
  assert(qa.issues.some((i) => i.type === 'ASSET_REF_MISSING' && i.objectId === 'prop'), 'missing asset not flagged');
  const gate = checkExport([{ assetId: 'gone-asset', name: 'gone.glb', contentHash: 'h', license: unverifiedRecord({ author: 'FI', sourceUrl: 'https://example.invalid' }) }], { commercial: true });
  assert(gate.ok === false, 'export gate allowed quarantined asset in commercial build');
  return 'ASSET_REF_MISSING flagged; export gate blocks commercial build';
});

await fi('FI-08', 'save corruption: corrupted main slot -> loadSave null + runtime unchanged; tmp corruption harmless', async () => {
  const scene = qaScene();
  const rt = new GameRuntime();
  await rt.load(structuredClone(scene));
  for (let i = 0; i < 30; i++) rt.step(FIXED_DT, { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 });
  const storage = new MemorySaveStorage();
  rt.save(storage, 'slot1');
  const good = rt.loadSave(storage, 'slot1');
  assert(good !== null, 'valid save did not load');
  // Corrupt tmp only: main still loads.
  storage.write('slot1.tmp', 'garbage');
  assert(rt.loadSave(storage, 'slot1') !== null, 'tmp corruption broke main save');
  // Corrupt main: loadSave returns null, runtime state unchanged.
  const posBefore = { ...rt.player!.position };
  storage.write('slot1', '{"version":1,"sceneId":');
  let bad: unknown = 'unset';
  try { bad = rt.loadSave(storage, 'slot1'); } catch { bad = null; }
  assert(bad === null, 'corrupted save loaded');
  assert(rt.player!.position.x === posBefore.x && rt.player!.position.z === posBefore.z, 'runtime state changed by failed load');
  rt.dispose();
  return 'two-phase save: tmp corruption harmless, main corruption rejected before any state mutation';
});

await fi('FI-09', 'partial module unavailability: preview worker crash -> state crashed, recover() restores running preview', async () => {
  const scene = qaScene();
  const client = new PreviewClient(() => createNodePreviewTransport());
  await client.start(structuredClone(scene));
  const input = { held: [], pressed: [], lookYaw: 0, lookPitch: 0 };
  const frame = await client.stepAndWait(input);
  assert(frame !== null, 'preview produced no frame before crash');
  client.injectCrash('execution');
  await waitFor(() => client.status.state === 'crashed', 20000);
  await client.recover();
  assert(client.status.state === 'running', `recover did not restore running (state=${client.status.state})`);
  const frame2 = await client.stepAndWait(input);
  assert(frame2 !== null, 'recovered preview produced no frame');
  client.stop();
  return 'worker crash surfaced (state=crashed); recover() restored running preview with frames';
});

for (const p of procs) killGroup(p);
fs.rmSync(dir, { recursive: true, force: true });

const environment = await collectEnvironmentFingerprint({});
const failed = results.filter((r) => r.verdict === 'FAIL');
fs.mkdirSync(path.join(repoRoot, 'docs/evidence/m32'), { recursive: true });
fs.writeFileSync(path.join(repoRoot, 'docs/evidence/m32/fault-injection.json'), JSON.stringify({
  kind: 'm32-fault-injection',
  evidenceClass: 'REAL-RUNTIME',
  environment,
  results,
  summary: { total: results.length, pass: results.length - failed.length, fail: failed.length },
}, null, 2));
console.log(`FI summary: ${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length > 0 ? 1 : 0);
