// M5 AI World Building E2E: full chain against a live backend + editor.
// 1) NL requirement -> rule-planned blueprint -> validation.
// 2) Blueprint versions: save v1, edit -> v2, rollback -> v3 == v1 hash.
// 3) Demo world generation via API (one M0 transaction) -> M13 quality
//    clean -> checkpoint/close/reopen hash identical -> whole-world
//    undo/redo.
// 4) Break the world (lift a building) -> unauthorized repair is a no-op
//    -> authorized repair fixes -> undo restores the break.
// 5) Commercial mode excludes noncommercial + unverified library assets
//    (reported); generated fallbacks build the world.
// 6) Agent channel: requirement via API, blueprint fulfilled by this
//    process acting as the agent, collected via API, generated.
// 7) Runtime playthrough on the persisted world (lever -> gate -> bridge
//    -> crystals -> quest -> reward once).
// 8) Browser: AI 世界构建 panel generates the demo world via UI hook,
//    quality report visible; preview Worker runs the world; screenshots.
// Evidence classes: REAL generation/execution throughout (local backend,
// real M0/M13/M14/M16/M36 code paths; SwiftShader rendering only).
// Run: npx tsx tests/e2e-m5-world.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { layerFromCatalog } from '../packages/engine-core/src/index.js';
import { generatorById, coerceParams, writeGlb } from '../packages/modeling/src/index.js';
import { FIXED_DT, GameRuntime, type InputFrame } from '../packages/runtime/src/index.js';
import {
  fulfillWorldRequirement, planFromRequirement, type WorldRequirementManifest,
} from '../packages/world-builder/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9341;
const DATA_DIR = '/tmp/aether-m5-e2e-data';
const OUT = 'docs/evidence/m5';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = { evidenceClass: 'local-real', checks: [] as string[] };
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
  (evidence['checks'] as string[]).push(msg);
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
async function cmd(sceneId: string, type: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const st = await api('GET', `/api/scenes/${sceneId}/state`);
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `m5e2e-${seq++}`, actor: 'owner', baseRevision: st['revision'], type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  return r;
}
async function stateHash(sceneId: string): Promise<string> {
  const st = await api('GET', `/api/scenes/${sceneId}/state`);
  return st['stateHash'] as string;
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

// ---- runtime playthrough helpers --------------------------------------------
function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 30, tol = 1.4): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 40 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}
function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}
async function interact(rt: GameRuntime): Promise<void> {
  rt.step(FIXED_DT, frame([], ['interact']));
  await rt.flushScripts();
  settle(rt, 5);
  await rt.flushScripts();
}

try {
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M5 World Building E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M5 Demo World' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);

  // 1) NL planning + validation.
  const planRes = await api('POST', `/api/scenes/${sceneId}/world/plan`, {
    text: '做一个有村庄、河流和桥的世界，东边有森林，收集3个水晶的任务，用拉杆打开大门', seed: 11,
  });
  assert(planRes['ok'] === true && planRes['planner'] === 'rule', 'rule planner produced a blueprint from NL requirement');
  const plannedBp = planRes['blueprint'] as Record<string, unknown>;
  const valRes = await api('POST', `/api/scenes/${sceneId}/world/validate`, { blueprint: plannedBp });
  assert(valRes['ok'] === true, 'planned blueprint passes static + terrain validation');

  // Malicious blueprint rejected with zero pollution.
  const hashBeforeBad = await stateHash(sceneId);
  const badBp = structuredClone(plannedBp) as { pois: { position: { x: number; z: number } }[] };
  badBp.pois[0]!.position = { x: 99999, z: 0 };
  const badGen = await api('POST', `/api/scenes/${sceneId}/world/generate`, { blueprint: badBp });
  assert(badGen['ok'] === false && badGen['errorCode'] === 'BLUEPRINT_INVALID', 'out-of-bounds blueprint rejected before execution');
  assert(await stateHash(sceneId) === hashBeforeBad, 'rejected blueprint left the scene untouched');

  // 2) Blueprint versions.
  const demoRes = await api('GET', `/api/scenes/${sceneId}/world/demo`);
  const demoBp = demoRes['blueprint'] as Record<string, unknown>;
  writeFileSync(`${OUT}/demo-blueprint.json`, JSON.stringify(demoBp, null, 2));
  const save1 = await api('POST', `/api/scenes/${sceneId}/world/blueprints`, { blueprint: demoBp });
  const v1 = save1['saved'] as { version: number; contentHash: string };
  assert(v1.version === 1, 'demo blueprint saved as v1');
  const edited = structuredClone(demoBp) as { settlements: { buildingCount: number }[] };
  edited.settlements[0]!.buildingCount = 9;
  const save2 = await api('POST', `/api/scenes/${sceneId}/world/blueprints`, { blueprint: edited });
  const v2 = save2['saved'] as { version: number; contentHash: string };
  assert(v2.version === 2 && v2.contentHash !== v1.contentHash, 'edit saved as v2 with a new content hash');
  const rb = await api('POST', `/api/scenes/${sceneId}/world/blueprints/demo-world/rollback`, { version: 1 });
  const v3 = rb['saved'] as { version: number; contentHash: string };
  assert(v3.version === 3 && v3.contentHash === v1.contentHash, 'rollback restored v1 content as v3');

  // 3) Generate the demo world; quality; persistence; undo/redo.
  const hashEmpty = await stateHash(sceneId);
  const gen = await api('POST', `/api/scenes/${sceneId}/world/generate`, { blueprint: demoBp });
  assert(gen['ok'] === true, 'demo world generated via API');
  const report = gen['report'] as {
    entityCount: number; counts: { buildings: number; bridges: number; vegetation: number };
    assetReport: { generated: unknown[]; qualityRejected: unknown[] }; sceneHash: string; blueprintHash: string;
  };
  assert(report.counts.buildings === 6 && report.counts.bridges >= 1 && report.counts.vegetation > 10, 'world contains buildings, bridge, vegetation');
  assert(report.assetReport.qualityRejected.length === 0, 'all generated assets passed the M36 quality gate');
  evidence['generation'] = { blueprintHash: report.blueprintHash, sceneHash: report.sceneHash, entityCount: report.entityCount };

  const quality = await api('GET', `/api/scenes/${sceneId}/world/quality`);
  const qReport = quality['report'] as { issueCount: number; reportHash: string; config: Record<string, number> };
  assert(qReport.issueCount === 0, `generated world is M13-clean (report ${qReport.reportHash.slice(0, 12)})`);
  assert(typeof qReport.config['floatGap'] === 'number', 'quality report records its thresholds');

  await api('POST', `/api/scenes/${sceneId}/checkpoint`);
  await api('POST', `/api/scenes/${sceneId}/close`);
  await api('POST', `/api/scenes/${sceneId}/open`);
  assert(await stateHash(sceneId) === report.sceneHash, 'save -> close -> reopen reproduces the identical world hash');

  const undone = await api('POST', `/api/scenes/${sceneId}/undo`, {});
  assert(undone['status'] === 'committed' && await stateHash(sceneId) === hashEmpty, 'one undo removes the whole world');
  const redone = await api('POST', `/api/scenes/${sceneId}/redo`, {});
  assert(redone['status'] === 'committed' && await stateHash(sceneId) === report.sceneHash, 'redo restores the whole world');

  // 4) Break + repair chain.
  const st = await api('GET', `/api/scenes/${sceneId}/state`);
  const entities = (st['state'] as { entities: Record<string, { id: string; tags: string[]; components: Record<string, Record<string, unknown>> }> }).entities;
  const building = Object.values(entities).find((e) => e.tags.includes('building'))!;
  const pos = building.components['Transform']!['position'] as { x: number; y: number; z: number };
  await cmd(sceneId, 'component.set', {
    entityId: building.id, componentType: 'Transform',
    fields: { position: { x: pos.x, y: pos.y + 5, z: pos.z } },
  });
  const brokenQ = await api('GET', `/api/scenes/${sceneId}/world/quality`);
  assert((brokenQ['report'] as { issueCount: number }).issueCount > 0, 'lifted building detected by M13');
  const hashBroken = await stateHash(sceneId);
  const denied = await api('POST', `/api/scenes/${sceneId}/world/repair`, { authorized: false });
  assert(denied['fixedCount'] === 0 && await stateHash(sceneId) === hashBroken, 'unauthorized repair executed zero commands');
  const repaired = await api('POST', `/api/scenes/${sceneId}/world/repair`, { authorized: true });
  assert((repaired['fixedCount'] as number) >= 1, 'authorized repair fixed the floating building');
  const cleanQ = await api('GET', `/api/scenes/${sceneId}/world/quality`);
  assert((cleanQ['report'] as { issueCount: number }).issueCount === 0, 'world clean again after repair');
  await api('POST', `/api/scenes/${sceneId}/undo`, {});
  assert(await stateHash(sceneId) === hashBroken, 'undo of the repair restores the broken state');
  await api('POST', `/api/scenes/${sceneId}/redo`, {});

  // 5) Commercial exclusion in a second scene.
  const scene2 = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M5 Commercial' });
  const scene2Id = scene2['id'] as string;
  await api('POST', `/api/scenes/${scene2Id}/open`);
  const houseDef = generatorById('house')!;
  const importHouse = async (name: string, licenseId: string, verification: 'verified' | 'unverified', seed: number): Promise<string> => {
    const mesh = houseDef.generate(coerceParams(houseDef, { seed }).coerced);
    const res = await api('POST', `/api/scenes/${scene2Id}/library/import`, {
      name, base64: Buffer.from(writeGlb(mesh)).toString('base64'),
      license: {
        asset: layerFromCatalog(licenseId, verification, 'm5 e2e fixture'),
        author: 'M5 E2E', sourceUrl: 'https://example.invalid/m5',
        acquiredAt: new Date().toISOString(), modificationHistory: [],
      },
      sourceKind: 'open-source', category: 'architecture',
    });
    const entry = (res['entry'] ?? res) as { assetId: string };
    return entry.assetId;
  };
  const ncId = await importHouse('nc-house', 'CC-BY-NC-4.0', 'verified', 201);
  const uvId = await importHouse('uv-house', 'CC-BY-4.0', 'unverified', 202);
  const commercialBp = structuredClone(demoBp) as { assetPolicy: { mode: string } };
  commercialBp.assetPolicy.mode = 'commercial';
  const genCommercial = await api('POST', `/api/scenes/${scene2Id}/world/generate`, { blueprint: commercialBp });
  assert(genCommercial['ok'] === true, 'commercial world generated');
  const cReport = genCommercial['report'] as { assetReport: { excluded: { assetId: string }[]; libraryUsed: unknown[] } };
  const excludedIds = cReport.assetReport.excluded.map((e) => e.assetId);
  assert(excludedIds.includes(ncId) && excludedIds.includes(uvId), 'commercial generation excluded + reported NC and unverified assets');
  assert(cReport.assetReport.libraryUsed.length === 0, 'no ineligible library asset was placed');

  // 6) Agent channel round-trip (this process plays the agent).
  const reqRes = await api('POST', `/api/scenes/${sceneId}/world/agent/requirement`, {
    text: '村庄 河流 桥 森林 收集水晶任务 拉杆机关', seed: 21,
  });
  const manifest = reqRes['manifest'] as WorldRequirementManifest;
  assert(Boolean(manifest.requirementId), 'agent requirement issued via API');
  const sceneDir = `${DATA_DIR}/projects/${projectId}/scenes/${sceneId}`;
  const agentPlan = planFromRequirement(manifest.text, { seed: manifest.seed, blueprintId: 'agent-world' });
  fulfillWorldRequirement(`${sceneDir}/world-agent`, manifest, agentPlan.blueprint, 'e2e-agent');
  const collected = await api('POST', `/api/scenes/${sceneId}/world/agent/collect`, { requirementId: manifest.requirementId });
  assert(collected['ok'] === true && collected['planner'] === 'agent', 'agent blueprint collected through the validation gate');
  const scene3 = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M5 Agent World' });
  const scene3Id = scene3['id'] as string;
  await api('POST', `/api/scenes/${scene3Id}/open`);
  const genAgent = await api('POST', `/api/scenes/${scene3Id}/world/generate`, { blueprint: collected['blueprint'] });
  assert(genAgent['ok'] === true, 'agent-submitted blueprint generated a world');

  // 7) Runtime playthrough on the persisted demo world.
  const finalState = await api('GET', `/api/scenes/${sceneId}/state`);
  const rt = new GameRuntime();
  await rt.load(structuredClone(finalState['state']) as never);
  settle(rt);
  assert(rt.player !== null, 'runtime spawned the player in the persisted world');
  assert(walkTo(rt, 9, -3), 'walked the road to the lever');
  await interact(rt);
  assert(walkTo(rt, 20, -0.5) && walkTo(rt, 34, -1), 'crossed the bridge after the gate opened');
  for (const [cx, cz] of [[64, -10], [74, 2], [60, 8]] as const) {
    assert(walkTo(rt, cx, cz), `reached crystal at (${cx},${cz})`);
    await interact(rt);
  }
  assert(rt.state.quests.get('crystal-quest')!.status === 'complete', 'quest completed in runtime');
  assert(rt.state.itemCount('star') === 1, 'quest reward granted exactly once');
  rt.dispose();

  // 8) Browser: panel + preview.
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

  // Fresh scene for the UI-driven generation.
  const scene4 = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M5 UI World' });
  const scene4Id = scene4['id'] as string;
  await api('POST', `/api/scenes/${scene4Id}/open`);
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${scene4Id}&tab=worldbuilder&cam=-70,40,60&target=0,0,0` });
  await waitPage(`window.__aetherWorldBuilder`, 90000, 'world builder panel');
  await waitPage(`document.body.innerText.includes('AI 世界构建')`, 30000, 'panel visible');
  await evalJs(`window.__aetherWorldBuilder.loadDemo()`);
  await waitPage(`window.__aetherWorldBuilder.hasBlueprint`, 15000, 'demo blueprint loaded in panel');
  await sleep(800);
  await shot('m5-01-panel-blueprint.png');
  await evalJs(`window.__aetherWorldBuilder.generate()`);
  await waitPage(`window.__aetherWorldBuilder.genReport && window.__aetherWorldBuilder.genReport.entityCount > 50`, 120000, 'UI generation report');
  await waitPage(`window.__aetherWorldBuilder.quality && window.__aetherWorldBuilder.quality.issueCount === 0`, 60000, 'UI quality clean');
  assert(true, 'panel generated the demo world and reports M13-clean quality');
  await evalJs(`[...document.querySelectorAll('div')].find(d => d.textContent === '生成报告')?.scrollIntoView({ block: 'start' })`);
  await sleep(1500);
  await shot('m5-02-panel-report.png');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${scene4Id}&tab=worldbuilder&cam=60,35,-70&target=20,0,0` });
  await waitPage(`window.__aetherWorldBuilder`, 90000, 'panel (angle 2)');
  await sleep(3000);
  await shot('m5-03-viewport-angle2.png');

  // M15 preview runs the generated world.
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${scene4Id}&tab=preview&preview=auto` });
  await waitPage(`window.__aetherPreview && window.__aetherPreview.state().status && window.__aetherPreview.state().status.state === 'running'`, 120000, 'preview running');
  assert(true, 'M15 preview Worker runs the generated world');
  await sleep(2000);
  await shot('m5-04-preview-running.png');

  evidence['screenshots'] = ['m5-01-panel-blueprint.png', 'm5-02-panel-report.png', 'm5-03-viewport-angle2.png', 'm5-04-preview-running.png'];
  evidence['rendering'] = 'SwiftShader software WebGL2 (not GPU evidence)';
  writeFileSync(`${OUT}/e2e-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('\nM5 WORLD BUILDING E2E PASS');
} finally {
  killAll();
}
