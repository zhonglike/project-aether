// M32 editor E2E: QA six-class diagnostics in the editor panel.
// Seeds one planted defect per QA class (collision interpenetration,
// sealed-off item, missing asset ref, unsatisfiable quest, blocked
// spawn, overflowing UI text), verifies the panel surfaces all six
// classes with zero unauthorized writes, applies the authorized
// collision fix as one M0 transaction, and screenshots the panel
// (SwiftShader software rendering).
// Run: CHROME=<chrome> npx tsx tests/e2e-m32-qa.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9336;
const DATA_DIR = '/tmp/aether-m32-e2e-data';
const OUT = 'docs/evidence/m32';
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
    command: { commandId: `m32e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

async function entity(sceneId: string, id: string, components: Record<string, Record<string, unknown>>): Promise<void> {
  await cmd(sceneId, 'entity.create', { entityId: id, name: id });
  for (const [ct, fields] of Object.entries(components)) {
    await cmd(sceneId, 'component.set', { entityId: id, componentType: ct, fields });
  }
}
function box(x: number, y: number, z: number, size = 1): Record<string, Record<string, unknown>> {
  return {
    Transform: T(x, y, z),
    Collider: { shape: 'box', size: { x: size, y: size, z: size }, isTrigger: false },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
  };
}

async function seed(): Promise<{ projectId: string; sceneId: string }> {
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M32 QA E2E' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'M32 QA Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'terrain.generate', {
    seed: 1, preset: 'plains', width: 65, depth: 65, cellSize: 2, amplitude: 0,
    originX: -64, originZ: -64, waterLevel: -5,
  });
  await entity(sceneId, 'spawn', { Transform: T(-10, 0, 10), PlayerStart: { yaw: 0 } });
  // collision: interpenetrating pair
  await entity(sceneId, 'crateA', box(-10, 0.5, 5));
  await entity(sceneId, 'crateB', box(-9.6, 0.5, 5));
  // navigation: solid wall at x=0 sealing the gem on the far side
  for (let z = -63; z <= 63; z += 3) await entity(sceneId, `wall${z}`, box(0, 1.5, z, 3));
  await entity(sceneId, 'gem', {
    Transform: T(10, 0.5, 0),
    Item: { itemId: 'gem', displayName: 'Gem' },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'default' },
  });
  // asset: missing reference
  await entity(sceneId, 'prop', {
    Transform: T(-20, 0.5, -10),
    MeshRenderer: { mesh: { assetId: 'gone-asset' }, primitive: '', material: 'default' },
  });
  // flow: quest needs 5 gems, only 1 exists
  await entity(sceneId, 'questGiver', {
    Transform: T(-15, 0, 15),
    Quest: { questId: 'need-gems', title: 'Need gems', objectiveKind: 'collect', targetId: 'gem', count: 5, rewardItemId: 'coin' },
  });
  // runtime: obstacle on the spawn point
  await entity(sceneId, 'spawnBlock', box(-10, 0.5, 10, 2));
  // ui: overflowing prompt text
  await entity(sceneId, 'lever', {
    Transform: T(-12, 0, 8),
    Interactable: { kind: 'use', itemId: '', prompt: 'x'.repeat(80), range: 2.5, once: false },
  });
  return { projectId: proj['id'] as string, sceneId };
}

async function backendRevision(sceneId: string): Promise<number> {
  const r = await api('GET', `/api/scenes/${sceneId}/state`);
  return r['revision'] as number;
}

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

interface IssueLite { issueId: string; type: string; objectId: string; detectorClass?: string; fix: { autoFixable: boolean } }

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
  await waitPage(`document.body.innerText.includes('QA 六类')`, 30000, 'QA panel visible');

  const issues = await evalJs<IssueLite[]>(`window.__aetherDiagnostics.runDetection().then(r => r.issues)`);
  const qa = await evalJs<{ checked: Record<string, number>; reportHash: string; detectorVersion: string; issues: IssueLite[] }>(`window.__aetherDiagnostics.getQaReport()`);
  const byClass = (cls: string) => qa.issues.filter((i) => i.detectorClass === cls);
  assert(byClass('collision').some((i) => i.type === 'COLLISION_INTERPENETRATION'), 'collision class: interpenetration detected');
  assert(byClass('navigation').some((i) => i.type === 'NAV_UNREACHABLE' && i.objectId === 'gem'), 'navigation class: sealed gem unreachable');
  assert(byClass('asset').some((i) => i.type === 'ASSET_REF_MISSING' && i.objectId === 'prop'), 'asset class: missing ref detected');
  assert(byClass('flow').some((i) => i.type === 'FLOW_QUEST_TARGET_MISSING'), 'flow class: unsatisfiable quest detected');
  assert(byClass('runtime').some((i) => i.type === 'RUNTIME_SPAWN_BLOCKED'), 'runtime class: blocked spawn detected');
  assert(byClass('ui').some((i) => i.type === 'UI_TEXT_OVERFLOW'), 'ui class: text overflow detected');
  assert(Object.values(qa.checked).every((n) => n > 0), `all six classes checked >0 (${JSON.stringify(qa.checked)})`);
  assert(/^[0-9a-f]{16}$/.test(qa.reportHash), 'QA report hash present');
  assert(await backendRevision(sceneId) === r0, 'detection modified nothing (unauthorized = zero writes)');
  await sleep(800);
  const panelText = await evalJs<string>(`document.body.innerText`);
  for (const label of ['碰撞', '导航', '资产', '流程', '运行时', '界面']) {
    assert(panelText.includes(label), `panel shows class group: ${label}`);
  }
  await shot('m32-01-qa-panel.png');

  // Authorized repair of the collision issue only: one transaction.
  const collisionId = byClass('collision').find((i) => i.type === 'COLLISION_INTERPENETRATION')!.issueId;
  const rec = await evalJs<{ transactionStatus: string; resolved: string[]; remaining: string[]; introduced: string[] }>(
    `window.__aetherDiagnostics.authorizeFix(${JSON.stringify([collisionId])})`,
  );
  assert(rec.transactionStatus === 'committed', `collision fix committed (got ${rec.transactionStatus})`);
  assert(await backendRevision(sceneId) === r0 + 1, 'fix = exactly one M0 transaction');
  assert(rec.resolved.includes(collisionId), 'collision issue resolved');
  const qaAfter = await evalJs<{ issues: IssueLite[] }>(`window.__aetherDiagnostics.getQaReport()`);
  assert(!qaAfter.issues.some((i) => i.detectorClass === 'collision'), 'post-fix QA: collision class clean');
  assert(qaAfter.issues.some((i) => i.detectorClass === 'navigation'), 'post-fix QA: other classes still reported (not masked)');
  await sleep(800);
  await shot('m32-02-qa-fixed.png');

  writeFileSync(`${OUT}/e2e-qa.json`, JSON.stringify({
    kind: 'm32-editor-qa-e2e',
    evidenceClass: 'SOFTWARE-RENDERING',
    note: 'headless Chrome SwiftShader; panel behavior verified, GPU rendering NOT VERIFIED',
    seededRevision: r0,
    qaChecked: qa.checked,
    qaReportHash: qa.reportHash,
    detectorVersion: qa.detectorVersion,
    classesDetected: ['collision', 'navigation', 'asset', 'flow', 'runtime', 'ui'],
    fixTransaction: rec.transactionStatus,
    screenshots: ['m32-01-qa-panel.png', 'm32-02-qa-fixed.png'],
  }, null, 2));
  console.log('E2E PASS');
} finally {
  killAll();
}
