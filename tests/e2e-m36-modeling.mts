// M36 modeling E2E: full chain against a live backend + editor.
// 1) procedural house generation via API -> quality gate -> library
//    (commercial) -> deterministic equivalence with local generation.
// 2) quality + LOD endpoints; crate/tree generation; placement via M0;
//    commercial export passes.
// 3) gate rejection: test-double header-only GLB + meshy without
//    credential leave the library untouched.
// 4) Rapier collision on the generated house hull (deterministic bytes).
// 5) browser: 3D 生成 panel generates via UI; viewport screenshots at
//    two camera angles (SwiftShader software rendering, non-GPU evidence).
// Run: npx tsx tests/e2e-m36-modeling.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import RAPIER from '@dimforge/rapier3d-compat';
import { coerceParams, generatorById, writeGlb, collisionHullPoints, readGlb } from '../packages/modeling/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9338;
const DATA_DIR = '/tmp/aether-m36-e2e-data';
const OUT = 'docs/evidence/m36';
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
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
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
    command: { commandId: `m36e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

interface TaskInfo { taskId: string; status: string; errorCode?: string; error?: string; outputs: { assetId: string; contentHash: string; menu: string }[] }
async function waitTask(sceneId: string, taskId: string, timeoutMs = 90000): Promise<TaskInfo> {
  const t0 = Date.now();
  for (;;) {
    const r = await api('GET', `/api/scenes/${sceneId}/generation/tasks`);
    const t = (r['tasks'] as TaskInfo[]).find((x) => x.taskId === taskId);
    if (t && ['succeeded', 'failed', 'cancelled'].includes(t.status)) return t;
    if (Date.now() - t0 > timeoutMs) throw new Error(`task ${taskId} timeout (status ${t?.status})`);
    await sleep(300);
  }
}
async function generate(sceneId: string, modelId: string, params: Record<string, unknown>, prompt: string): Promise<TaskInfo> {
  const created = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'model', providerId: 'aether-procedural-3d', modelId, prompt, params,
  });
  assert(created['ok'] === true, `task created for ${modelId}`);
  return waitTask(sceneId, (created['task'] as TaskInfo).taskId);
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

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M36 Modeling E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M36 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'entity.create', { entityId: 'houseSlot', name: 'House Slot' });
  await cmd(sceneId, 'entity.create', { entityId: 'crateSlot', name: 'Crate Slot' });
  await cmd(sceneId, 'entity.create', { entityId: 'treeSlot', name: 'Tree Slot' });

  // Providers + generators list.
  const providers = await api('GET', `/api/scenes/${sceneId}/generation/providers`);
  const plist = providers['providers'] as { id: string; verification: string }[];
  assert(plist.some((p) => p.id === 'aether-procedural-3d' && p.verification === 'VERIFIED'), 'procedural 3D provider VERIFIED (scoped)');
  assert(plist.some((p) => p.id === 'meshy' && p.verification === 'UNVERIFIED'), 'meshy declared UNVERIFIED');
  const gens = await api('GET', `/api/scenes/${sceneId}/modeling/generators`);
  const glist = gens['generators'] as { id: string }[];
  assert(glist.length >= 7 && glist.some((g) => g.id === 'house') && glist.some((g) => g.id === 'banner'), `generator catalog listed (${glist.length})`);

  // 1) House generation -> gate -> commercial library entry.
  const houseTask = await generate(sceneId, 'house', { width: 7, depth: 5.5, seed: 5 }, 'a house with chimney');
  assert(houseTask.status === 'succeeded' && houseTask.outputs.length === 1, 'house task succeeded');
  assert(houseTask.outputs[0]!.menu === 'commercial', 'procedural house in commercial menu (Aether-Procedural-1.0)');
  const houseId = houseTask.outputs[0]!.assetId;
  const houseHash = houseTask.outputs[0]!.contentHash;

  // Deterministic equivalence: local generation produces identical bytes.
  const def = generatorById('house')!;
  const localGlb = writeGlb(def.generate(coerceParams(def, { width: 7, depth: 5.5, seed: 5 }).coerced));
  const localHash = createHash('sha256').update(localGlb).digest('hex');
  assert(localHash === houseHash, 'API-generated house bytes identical to local deterministic generation');

  // Quality + LOD endpoints.
  const quality = await api('GET', `/api/scenes/${sceneId}/modeling/quality/${houseId}`);
  assert(quality['ok'] === true, 'quality endpoint: gate pass');
  const report = quality['report'] as { verdict: string; metrics: { triangles: number; boundaryEdges: number; selfIntersections: number } };
  assert(report.verdict === 'pass' && report.metrics.boundaryEdges === 0 && report.metrics.selfIntersections === 0, `quality report clean (${report.metrics.triangles} tris)`);
  const lod = await api('GET', `/api/scenes/${sceneId}/modeling/lod/${houseId}`);
  assert(lod['ok'] === true, 'lod endpoint ok');
  const lodArr = lod['lod'] as { faces: number; maxError: number }[];
  assert(lodArr.length === 2 && lodArr[0]!.faces < (lod['faces'] as number), `LOD chain reduces faces (${lod['faces']} -> ${lodArr.map((l) => l.faces).join(' -> ')})`);
  const budget = lod['budget'] as { ok: boolean; drawCalls: number };
  assert(budget.ok === true, `resource budget ok (drawCalls ${budget.drawCalls})`);

  // 2) Crate + tree, placement, commercial export.
  const crateTask = await generate(sceneId, 'furniture', { variant: 'crate', seed: 3 }, 'a wooden crate');
  assert(crateTask.status === 'succeeded', 'crate generated');
  const treeTask = await generate(sceneId, 'vegetation', { variant: 'tree', height: 5, seed: 2 }, 'a tree');
  assert(treeTask.status === 'succeeded', 'tree generated');
  await cmd(sceneId, 'asset.place', { entityId: 'houseSlot', assetId: houseId, contentHash: houseHash });
  await cmd(sceneId, 'asset.place', { entityId: 'crateSlot', assetId: crateTask.outputs[0]!.assetId, contentHash: crateTask.outputs[0]!.contentHash });
  await cmd(sceneId, 'asset.place', { entityId: 'treeSlot', assetId: treeTask.outputs[0]!.assetId, contentHash: treeTask.outputs[0]!.contentHash });
  await cmd(sceneId, 'component.set', { entityId: 'crateSlot', componentType: 'Transform', fields: { position: { x: 5, y: 0, z: 2 } } });
  await cmd(sceneId, 'component.set', { entityId: 'treeSlot', componentType: 'Transform', fields: { position: { x: -5, y: 0, z: 1 } } });
  const exp = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp['ok'] === true, 'commercial export passes with placed procedural assets');

  // 3) Gate rejection paths leave the library untouched.
  const libBefore = await api('GET', `/api/scenes/${sceneId}/library`);
  const countBefore = (libBefore['entries'] as unknown[]).length;
  const bad = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'model', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'header only glb',
  });
  const badTask = await waitTask(sceneId, (bad['task'] as TaskInfo).taskId);
  assert(badTask.status === 'failed' && badTask.errorCode === 'OUTPUT_INVALID', `header-only GLB rejected OUTPUT_INVALID (${badTask.error?.slice(0, 80)})`);
  const cred = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'model', providerId: 'meshy', modelId: 'meshy-4', prompt: 'a chair',
  });
  const credTask = await waitTask(sceneId, (cred['task'] as TaskInfo).taskId);
  assert(credTask.status === 'failed' && credTask.errorCode === 'CREDENTIALS_MISSING', 'meshy without credential -> CREDENTIALS_MISSING');
  const libAfter = await api('GET', `/api/scenes/${sceneId}/library`);
  assert((libAfter['entries'] as unknown[]).length === countBefore, 'library untouched by rejected generations');

  // 4) Rapier collision on the generated house (deterministic bytes).
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20), ground);
  const flatGlb = writeGlb(def.generate(coerceParams(def, { width: 7, depth: 5.5, seed: 5, roofStyle: 'flat' }).coerced));
  const { mesh: houseMesh } = readGlb(flatGlb);
  const hull = collisionHullPoints(houseMesh);
  assert(hull.kind === 'hull-points', 'house hull points computed');
  const houseBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const hullDesc = RAPIER.ColliderDesc.convexHull((hull as { points: Float32Array }).points);
  assert(hullDesc !== null, 'Rapier convexHull accepted house points');
  world.createCollider(hullDesc!, houseBody);
  const ball = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 8, 0));
  world.createCollider(RAPIER.ColliderDesc.ball(0.2), ball);
  for (let i = 0; i < 300; i++) world.step();
  const ballY = ball.translation().y;
  const roofTop = Math.max(...Array.from({ length: houseMesh.positions.length / 3 }, (_, i) => houseMesh.positions[i * 3 + 1]!));
  assert(ballY > roofTop + 0.05 && ballY < roofTop + 0.45, `ball rests on flat house roof hull (y=${ballY.toFixed(2)}, roof=${roofTop.toFixed(2)})`);
  world.free();

  // 5) Browser: modeling panel + viewport screenshots.
  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t00 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string; type: string }[];
      } catch { /* retry */ }
      if (Date.now() - t00 > 20000) throw new Error('chrome CDP timeout');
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=modeling&cam=9,6,11&target=0,1.5,0` });
  await waitPage(`window.__aetherModeling`, 90000, 'modeling panel');
  await waitPage(`document.body.innerText.includes('3D 生成')`, 30000, 'modeling panel visible');
  await waitPage(`window.__aetherModeling.generators.length >= 7`, 30000, 'generators loaded in panel');
  await sleep(2500);
  await shot('m36-01-modeling-panel.png');

  // Generate a rock through the panel UI hook.
  await evalJs(`window.__aetherModeling.setGenerator('rock')`);
  await sleep(300);
  await evalJs(`window.__aetherModeling.setParam('size', '2')`);
  await evalJs(`window.__aetherModeling.generate()`);
  await waitPage(`window.__aetherModeling.quality && window.__aetherModeling.quality.ok`, 60000, 'panel generation + quality report');
  await waitPage(`document.body.innerText.includes('质量门通过')`, 15000, 'quality verdict visible');
  await evalJs(`[...document.querySelectorAll('div')].find(d => d.textContent === '质量报告')?.scrollIntoView({ block: 'start' })`);
  await sleep(600);
  await shot('m36-02-quality-report.png');

  // Viewport from a second angle.
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=modeling&cam=-10,3,-8&target=0,1.2,0` });
  await waitPage(`window.__aetherModeling`, 90000, 'modeling panel (angle 2)');
  await sleep(3000);
  await shot('m36-03-viewport-angle2.png');

  console.log('\nM36 MODELING E2E PASS');
} finally {
  killAll();
}
