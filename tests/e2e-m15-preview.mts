// M15 editor E2E: real browser preview (Web Worker) against a live
// backend. Plays the door/quest chain inside the preview, hot-reloads a
// draft graph (behavior changes, authoritative revision untouched),
// saves through M0 (preview auto hot-swaps), injects a real Worker
// crash, recovers from checkpoint, and verifies live scene patching.
// Run: npx tsx tests/e2e-m15-preview.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9334;
const DATA_DIR = '/tmp/aether-m15-e2e-data';
const OUT = 'docs/evidence/m15';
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
    command: { commandId: `m15e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

function doorGraph(doorY: number, rewardItem: string, version: number): Record<string, unknown> {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: 'Door & Quest', version,
    permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
    variables: [],
    nodes: [
      { id: 'onLever', type: 'event.onInteract', x: 40, y: 40, params: { entityId: 'lever' } },
      { id: 'up', type: 'math.vec3', x: 40, y: 160, params: { x: 0, y: doorY, z: 0 } },
      { id: 'open', type: 'scene.setTransform', x: 280, y: 40, params: { entityId: 'door' } },
      { id: 'msg', type: 'ui.showMessage', x: 520, y: 40, params: { text: 'The door opens.' } },
      { id: 'onQuest', type: 'event.onQuestComplete', x: 40, y: 280, params: { questId: 'q1' } },
      { id: 'reward', type: 'game.giveItem', x: 280, y: 280, params: { itemId: rewardItem } },
      { id: 'onPickup', type: 'event.onPickup', x: 40, y: 400, params: { itemId: 'crystal' } },
      { id: 'coin', type: 'game.giveItem', x: 280, y: 400, params: { itemId: 'coin' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'onLever', port: 'out' }, to: { node: 'open', port: 'in' } },
      { id: 'e2', from: { node: 'up', port: 'value' }, to: { node: 'open', port: 'position' } },
      { id: 'e3', from: { node: 'open', port: 'out' }, to: { node: 'msg', port: 'in' } },
      { id: 'e4', from: { node: 'onQuest', port: 'out' }, to: { node: 'reward', port: 'in' } },
      { id: 'e7', from: { node: 'onPickup', port: 'out' }, to: { node: 'coin', port: 'in' } },
    ],
    groups: [],
  };
}

async function seed(): Promise<{ projectId: string; sceneId: string }> {
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M15 Preview E2E' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'M15 Door Quest' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  const entities: [string, string, Record<string, Record<string, unknown>>][] = [
    ['sun', 'Sun', { Transform: T(30, 40, 20), Light: { kind: 'directional', intensity: 1.6, color: '#fff2d8' } }],
    ['ground', 'Ground', { Transform: T(0, -0.5, 0), Collider: { shape: 'box', size: { x: 60, y: 1, z: 60 }, isTrigger: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }],
    ['start', 'Player Start', { Transform: T(0, 0, 8), PlayerStart: { yaw: 0 } }],
    ['lever', 'Lever', { Transform: T(0, 0, 4), Interactable: { kind: 'lever', prompt: '拉动拉杆', range: 2.5, once: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'wood' } }],
    ['door', 'Door', { Transform: T(0, 1.5, 0), Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'stone' } }],
    ['crystal', 'Crystal', { Transform: T(0, 0, -4), Interactable: { kind: 'pickup', itemId: 'crystal', prompt: '拾取水晶', range: 2.5, once: true }, Item: { itemId: 'crystal' }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }],
    ['quest', 'Quest', { Transform: T(0, 0, 0), Quest: { questId: 'q1', title: 'Fetch the crystal', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' } }],
  ];
  for (const [id, name, comps] of entities) {
    await cmd(sceneId, 'entity.create', { entityId: id, name });
    for (const [type, fields] of Object.entries(comps)) {
      await cmd(sceneId, 'component.set', { entityId: id, componentType: type, fields });
    }
  }
  await cmd(sceneId, 'graph.save', { graphId: 'door-quest', graph: doorGraph(4.5, 'star', 1) });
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=preview&preview=auto` });
  await waitPage(`window.__aetherPreview && window.__aetherPreview.state().status && window.__aetherPreview.state().status.state === 'running'`, 90000, 'preview running');
  assert(true, 'preview Worker running in browser (auto-start)');
  const planV1 = await evalJs<number>(`window.__aetherPreview.state().status.planVersion`);
  assert(planV1 === 1, `initial plan version 1 (got ${planV1})`);

  // Play: walk to lever, open door (v1: y=4.5).
  await evalJs(`window.__aetherPreview.walkTo(0, 4)`);
  const door1 = await evalJs<number>(`(async () => { const f = await window.__aetherPreview.interact(); return f.entities.find(e => e.id === 'door').position.y; })()`);
  assert(door1 === 4.5, `lever opened door to y=4.5 under v1 (got ${door1})`);
  assert(await backendRevision(sceneId) === r0, 'authoritative revision unchanged by preview play');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '总览视角')?.click()`);
  await sleep(1200);
  await shot('m15-01-preview-door-open.png');

  // Draft hot reload (no M0 save): door 9 + moon reward.
  const v2 = doorGraph(9, 'moon', 2);
  const report = await evalJs<{ ok: boolean; planVersion: number }>(`window.__aetherPreview.hotReload(${JSON.stringify({ 'door-quest': v2 })})`);
  assert(report.ok && report.planVersion === 2, `draft hot reload committed plan v2 (ok=${report.ok} v=${report.planVersion})`);
  const door2 = await evalJs<number>(`(async () => { const f = await window.__aetherPreview.interact(); return f.entities.find(e => e.id === 'door').position.y; })()`);
  assert(door2 === 9, `hot-reloaded behavior: door now y=9 (got ${door2})`);
  assert(await backendRevision(sceneId) === r0, 'draft hot reload wrote nothing to Core Host');

  // Walk through the door, pick crystal: quest reward must be moon (v2), not star.
  await evalJs(`window.__aetherPreview.walkTo(0, -4)`);
  const inv = await evalJs<Record<string, number>>(`(async () => { const f = await window.__aetherPreview.interact(); return f.inventory; })()`);
  assert(inv['moon'] === 1 && (inv['star'] ?? 0) === 0 && inv['gem'] === 1, `v2 quest reward moon x1, no star (inv=${JSON.stringify(inv)})`);
  assert(await backendRevision(sceneId) === r0, 'preview gameplay never touched authoritative state');
  await sleep(800);
  await shot('m15-02-hot-reload-behavior.png');

  // Save v2 through M0: revision bumps once; preview auto hot-swaps saved graphs.
  const saveRes = await evalJs<{ status: string }>(`window.__aetherPreview.saveGraph(${JSON.stringify(v2)})`);
  assert(saveRes.status === 'committed', 'graph.save committed through M0');
  assert(await backendRevision(sceneId) === r0 + 1, 'exactly one authoritative revision for the save');
  await waitPage(`window.__aetherPreview.state().status.planVersion === 3`, 30000, 'saved-graph hot swap to v3');
  assert(true, 'saved graph auto hot-swapped into preview (plan v3)');

  // Real Worker crash: editor must stay alive; recovery restores checkpoint.
  await evalJs(`window.__aetherPreview.injectCrash('execution')`);
  await waitPage(`window.__aetherPreview.state().status.state === 'crashed'`, 30000, 'crashed state');
  const editorAlive = await evalJs<boolean>(`document.body.innerText.includes('实时预览') && document.body.innerText.includes('从检查点恢复')`);
  assert(editorAlive, 'editor alive with crash banner after Worker death');
  assert(await backendRevision(sceneId) === r0 + 1, 'crash did not touch authoritative state');
  await sleep(800);
  await shot('m15-03-worker-crash.png');
  await evalJs(`window.__aetherPreview.recover()`);
  await waitPage(`window.__aetherPreview.state().status.state === 'running'`, 60000, 'recovered');
  const afterCrash = await evalJs<{ door: number; plan: number }>(`(() => { const s = window.__aetherPreview.state(); return { door: s.frame.entities.find(e => e.id === 'door').position.y, plan: s.status.planVersion }; })()`);
  assert(afterCrash.door === 9 && afterCrash.plan === 3, `recovered to last-good v3 with door open (door=${afterCrash.door} plan=${afterCrash.plan})`);

  // Live scene patch: move lever via M0 command; preview reflects it.
  rev = await backendRevision(sceneId);
  await cmd(sceneId, 'component.set', { entityId: 'lever', componentType: 'Transform', fields: T(3, 0, 4) });
  await waitPage(`window.__aetherPreview.state().frame.entities.find(e => e.id === 'lever').position.x === 3`, 30000, 'lever patch in preview');
  assert(true, 'editor scene edit patched into running preview (lever x=3)');
  await evalJs(`window.__aetherPreview.walkTo(3, 4)`);
  const door3 = await evalJs<number>(`(async () => { const f = await window.__aetherPreview.interact(); return f.entities.find(e => e.id === 'door').position.y; })()`);
  assert(door3 === 9, 'moved lever still drives the door in preview');
  await sleep(800);
  await shot('m15-04-live-patch.png');

  console.log('E2E PASS');
} finally {
  killAll();
}
