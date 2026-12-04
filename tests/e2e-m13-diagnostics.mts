// M13 editor E2E: deterministic diagnostics against a live backend.
// Seeds a deliberately broken scene (floating crate, buried box, road
// gap, off-network bridge, out-of-bounds object) plus legal controls,
// detects all faults with zero unauthorized modification, applies an
// authorized batch fix as ONE M0 transaction, re-detects clean, then
// Undoes and watches the faults return.
// Run: npx tsx tests/e2e-m13-diagnostics.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9335;
const DATA_DIR = '/tmp/aether-m13-e2e-data';
const OUT = 'docs/evidence/m13';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitHttp(url: string, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* retry */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what} (${url})`);
    await sleep(300);
  }
}

const procs: ChildProcess[] = [];
function spawnDetached(cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess {
  const p = spawn(cmd, args, { detached: true, stdio: 'ignore', env: { ...process.env, ...env } });
  procs.push(p);
  return p;
}
function killAll(): void {
  for (const p of procs) {
    try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* dead */ } }
  }
}

// ---- seed via backend API ---------------------------------------------------
let token = '';
let rev = 0;
let seq = 0;
async function api(method: string, p: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return JSON.parse(await res.text()) as Record<string, unknown>;
}
async function cmd(sceneId: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `m13e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

async function boxEntity(sceneId: string, id: string, name: string, x: number, y: number, z: number, size: number): Promise<void> {
  await cmd(sceneId, 'entity.create', { entityId: id, name });
  await cmd(sceneId, 'component.set', { entityId: id, componentType: 'Transform', fields: T(x, y, z) });
  await cmd(sceneId, 'component.set', { entityId: id, componentType: 'Collider', fields: { shape: 'box', size: { x: size, y: size, z: size }, isTrigger: false } });
  await cmd(sceneId, 'component.set', { entityId: id, componentType: 'MeshRenderer', fields: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } });
}

async function seed(): Promise<{ projectId: string; sceneId: string }> {
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M13 Diagnostics E2E' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'M13 Broken Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'terrain.generate', {
    seed: 7, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 0,
    originX: -64, originZ: -64, waterLevel: -5,
  });
  await boxEntity(sceneId, 'floatingCrate', 'Floating Crate', -8, 6, 8, 1);
  await boxEntity(sceneId, 'sunkBox', 'Sunk Box', 10, -0.6, 0, 2);
  await boxEntity(sceneId, 'groundedCrate', 'Grounded Crate', 0, 0.5, 10, 1);
  await boxEntity(sceneId, 'strayBox', 'Stray Box', 70, 0.5, 0, 1);
  await boxEntity(sceneId, 'edgeCrate', 'Edge Crate', 63, 1, -10, 2);
  await cmd(sceneId, 'world.buildRoad', { entityId: 'roadA', points: [{ x: -40, z: 0 }, { x: 0, z: 0 }], width: 4 });
  await cmd(sceneId, 'world.buildRoad', { entityId: 'roadB', points: [{ x: 20, z: 0 }, { x: 40, z: 0 }], width: 4 });
  await cmd(sceneId, 'world.buildBridge', { entityId: 'span', from: { x: 0, z: 25 }, to: { x: 20, z: 25 }, width: 4 });
  return { projectId: proj['id'] as string, sceneId };
}

async function backendRevision(sceneId: string): Promise<number> {
  const r = await api('GET', `/api/scenes/${sceneId}/state`);
  return r['revision'] as number;
}

// ---- CDP ---------------------------------------------------------------------
let msgId = 0;
const pending = new Map<number, (v: Record<string, unknown>) => void>();
let ws: WebSocket;
function send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs<T>(expression: string): Promise<T> {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const result = (r['result'] as Record<string, unknown>)?.['result'] as Record<string, unknown> | undefined;
  const exc = (r['result'] as Record<string, unknown>)?.['exceptionDetails'] as Record<string, unknown> | undefined;
  if (exc) throw new Error(`page exception: ${JSON.stringify(exc).slice(0, 500)}`);
  return result?.['value'] as T;
}
async function shot(name: string): Promise<void> {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
  writeFileSync(`${OUT}/${name}`, Buffer.from(data, 'base64'));
  console.log(`  shot: ${OUT}/${name}`);
}
async function waitPage(expr: string, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const ok = await evalJs<boolean>(`Boolean(${expr})`).catch(() => false);
    if (ok) return;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what}`);
    await sleep(400);
  }
}

interface IssueLite { issueId: string; type: string; objectId: string; severity: string; fix: { autoFixable: boolean } }

try {
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const { projectId, sceneId } = await seed();
  const r0 = await backendRevision(sceneId);
  console.log(`seeded project=${projectId} scene=${sceneId} revision=${r0}`);

  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t0 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string; type: string }[];
      } catch { /* retry */ }
      if (Date.now() - t0 > 20000) throw new Error('chrome CDP timeout');
      await sleep(300);
    }
  })();
  const page = targets.find((t) => t.type === 'page') ?? targets[0]!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=diagnostics` });
  await waitPage(`window.__aetherDiagnostics`, 90000, 'diagnostics panel');
  await waitPage(`document.body.innerText.includes('运行诊断')`, 30000, 'diagnostics tab visible');

  // Detection: all seeded faults found, legal controls clean, zero writes.
  const issues = await evalJs<IssueLite[]>(`window.__aetherDiagnostics.runDetection().issues`);
  const has = (type: string, objectId: string) => issues.some((i) => i.type === type && i.objectId === objectId);
  assert(has('FLOATING', 'floatingCrate'), 'FLOATING detected on floatingCrate');
  assert(has('BURIED', 'sunkBox'), 'BURIED detected on sunkBox');
  assert(issues.some((i) => i.type === 'ROAD_DISCONNECTED'), 'ROAD_DISCONNECTED detected');
  assert(has('BRIDGE_DISCONNECTED', 'span'), 'BRIDGE_DISCONNECTED detected on span');
  assert(has('OUT_OF_BOUNDS', 'strayBox'), 'OUT_OF_BOUNDS detected on strayBox');
  assert(!issues.some((i) => i.objectId === 'groundedCrate'), 'grounded control crate clean');
  assert(!issues.some((i) => i.objectId === 'edgeCrate'), 'boundary control crate clean (exact boundary is legal)');
  assert(await backendRevision(sceneId) === r0, 'detection modified nothing (unauthorized = zero writes)');
  await sleep(800);
  await shot('m13-01-issues-detected.png');

  // Locate: selecting an issue highlights the object in the editor.
  const floatId = issues.find((i) => i.type === 'FLOATING')!.issueId;
  await evalJs(`window.__aetherDiagnostics.selectIssue(${JSON.stringify(floatId)})`);
  await waitPage(`document.body.innerText.includes('Floating Crate')`, 15000, 'issue object selected in editor');
  assert(true, 'clicking an issue selects its object in the editor');

  // Authorized batch fix: exactly one authoritative transaction.
  const fixable = issues.filter((i) => i.fix.autoFixable).map((i) => i.issueId);
  const rec = await evalJs<{ transactionStatus: string; resolved: string[]; remaining: string[]; introduced: string[] }>(
    `window.__aetherDiagnostics.authorizeFix(${JSON.stringify(fixable)})`,
  );
  assert(rec.transactionStatus === 'committed', `batch fix committed (got ${rec.transactionStatus})`);
  assert(await backendRevision(sceneId) === r0 + 1, 'batch fix = exactly one M0 transaction');
  assert(rec.remaining.length === 0 && rec.introduced.length === 0, `all issues resolved, none introduced (remaining=${rec.remaining.length} introduced=${rec.introduced.length})`);
  const after = await evalJs<IssueLite[]>(`window.__aetherDiagnostics.runDetection().issues`);
  assert(after.length === 0, 're-detection after fix is clean');
  await sleep(800);
  await shot('m13-02-batch-fixed.png');

  // Undo restores the faults.
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 2 });
  const t0 = Date.now();
  for (;;) {
    if (await backendRevision(sceneId) === r0 + 2) break;
    if (Date.now() - t0 > 30000) throw new Error('timeout waiting undo revision');
    await sleep(400);
  }
  await sleep(1500); // mirror refresh
  const restored = await evalJs<IssueLite[]>(`window.__aetherDiagnostics.runDetection().issues`);
  assert(restored.some((i) => i.type === 'FLOATING' && i.objectId === 'floatingCrate'), 'Undo restored the floating fault');
  assert(restored.some((i) => i.type === 'ROAD_DISCONNECTED'), 'Undo restored the road disconnect');
  await sleep(800);
  await shot('m13-03-undo-restored.png');

  console.log('E2E PASS');
} finally {
  killAll();
}
