// G1 browser E2E (2.3.0): exported player completes both RPG
// datasets in headless Chrome via the data-driven rpg autoBot
// (SwiftShader, labeled — GPU performance NOT VERIFIED), perf
// baseline on the 60-NPC/20-enemy scene, and the editor RpgPanel
// authoring a database change through M0 against a live backend.
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   ./node_modules/.bin/tsx tests/e2e-g1-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9349;
const DATA_DIR = '/home/hatch/workspace/aether-g1/.tmp/g1-browser-data';
const OUT = 'docs/evidence/g1';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (SwiftShader headless Chrome; GPU NOT VERIFIED)',
  checks: [] as string[],
};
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
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what}`);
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
async function api(method: string, p: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return JSON.parse(await res.text()) as Record<string, unknown>;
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
async function shot(name: string, fullPage = false): Promise<void> {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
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

function serveMerged(sampleDir: string, port: number): Promise<ReturnType<typeof createServer>> {
  const root = path.resolve(`.tmp/g1-serve-${port}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(path.resolve('apps/player/dist'), root, { recursive: true });
  cpSync(path.resolve(sampleDir, 'scenes'), path.join(root, 'scenes'), { recursive: true });
  cpSync(path.resolve(sampleDir, 'assets'), path.join(root, 'assets'), { recursive: true });
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]!;
    const file = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    const type = file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.json') ? 'application/json'
        : file.endsWith('.png') ? 'image/png'
          : file.endsWith('.css') ? 'text/css' : 'text/html';
    res.writeHead(200, { 'Content-Type': type });
    res.end(readFileSync(file));
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

interface RpgPlayerState {
  rpg: {
    mode: string;
    flags: Record<string, boolean>;
    hud: { level: number; gold: number; hp: number };
    quests: { questId: string; status: string }[];
    inventory: { equipment: Record<string, { itemId: string } | null> };
    errors: { entityId: string; message: string }[];
    dialogue: unknown; shop: unknown; battle: unknown;
    stateHash: string;
  } | null;
  twoDRender: { active: boolean; sprites: number; tilemaps: number; tileQuads: number; errors: { entityId: string; message: string }[] };
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

async function playthrough(port: number, label: string, shotPrefix: string): Promise<RpgPlayerState> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=win` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().rpg !== null`, 60000, `${label} rpg hook`);
  const seen = new Set<string>();
  let final: RpgPlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<RpgPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const rpg = st.rpg!;
    if (!seen.has('dialogue') && rpg.dialogue) { seen.add('dialogue'); await shot(`${shotPrefix}-dialogue.png`); }
    if (!seen.has('shop') && rpg.shop) { seen.add('shop'); await shot(`${shotPrefix}-shop.png`); }
    if (!seen.has('battle') && rpg.battle) { seen.add('battle'); await shot(`${shotPrefix}-battle.png`); }
    if (rpg.flags['game-complete']) break;
    if (Date.now() - t0 > 420000) {
      throw new Error(`${label} playthrough timeout; mode=${rpg.mode} quests=${JSON.stringify(rpg.quests)} hud=${JSON.stringify(rpg.hud)} errors=${JSON.stringify(rpg.errors)}`);
    }
    await sleep(400);
  }
  const rpg = final!.rpg!;
  assert(rpg.flags['game-complete'] === true, `${label}: victory flag set in exported player`);
  assert(rpg.quests.every((q) => q.status === 'turnedIn'), `${label}: all quests turned in (${rpg.quests.map((q) => `${q.questId}:${q.status}`).join(', ')})`);
  assert(rpg.hud.level >= 2, `${label}: hero leveled up (Lv ${rpg.hud.level})`);
  assert(rpg.inventory.equipment['weapon'] !== null, `${label}: weapon equipped (${rpg.inventory.equipment['weapon']?.itemId})`);
  assert(rpg.errors.length === 0, `${label}: no RPG session errors`);
  assert(seen.has('dialogue') && seen.has('battle'), `${label}: dialogue + battle UI observed (${[...seen].join(', ')})`);
  await waitPage(`window.__aetherPlayerState().twoDRender.tilemaps >= 1 && window.__aetherPlayerState().twoDRender.sprites >= 5`, 60000, `${label} 2D sync settled`);
  final = await evalJs<RpgPlayerState>(`window.__aetherPlayerState()`);
  assert(final!.twoDRender.active && final!.twoDRender.errors.length === 0, `${label}: 2D renderer active, no render errors (sprites=${final!.twoDRender.sprites})`);
  await sleep(500);
  await shot(`${shotPrefix}-victory.png`);
  evidence[`${label}Playthrough`] = {
    level: rpg.hud.level, gold: rpg.hud.gold,
    equipment: Object.fromEntries(Object.entries(rpg.inventory.equipment).map(([k, v]) => [k, v?.itemId ?? null])),
    stateHash: rpg.stateHash, uiSeen: [...seen],
    elapsedMs: Date.now() - t0,
  };
  return final!;
}

try {
  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 240000 });
  const playServer = await serveMerged('samples/g1-rpg/play', 4190);
  const reuseServer = await serveMerged('samples/g1-rpg/reuse', 4191);
  const perfServer = await serveMerged('samples/g1-rpg/perf', 4192);

  spawnDetached(CHROME, ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,800', 'about:blank']);
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((t) => t.type === 'page')!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  });
  await send('Page.enable');

  console.log('== player playthrough: Ember Village (auto=win, rpg bot) ==');
  await playthrough(4190, 'ember', 'g1-01-ember');

  console.log('== player playthrough: Frost Harbor reuse (auto=win, rpg bot) ==');
  await playthrough(4191, 'frost', 'g1-02-frost');

  console.log('== perf baseline: 60 NPCs + 20 enemies (SwiftShader) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4192/' });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().rpg !== null`, 60000, 'perf rpg hook');
  await waitPage(`window.__aetherPlayerState().twoDRender.sprites >= 80`, 60000, '80+ sprites rendered');
  await sleep(3000);
  const samples: number[] = [];
  let lastStats: RpgPlayerState['renderStats'] | null = null;
  let lastRender: RpgPlayerState['twoDRender'] | null = null;
  for (let i = 0; i < 40; i++) {
    const st = await evalJs<RpgPlayerState>(`window.__aetherPlayerState()`);
    samples.push(st.renderStats.frameMs);
    lastStats = st.renderStats;
    lastRender = st.twoDRender;
    await sleep(250);
  }
  samples.sort((a, b) => a - b);
  const avg = samples.reduce((s, v) => s + v, 0) / samples.length;
  const p95 = samples[Math.floor(samples.length * 0.95)]!;
  const perf = {
    renderer: 'SwiftShader (software WebGL2, headless Chrome) — GPU NOT VERIFIED',
    scene: '60 NPCs + 20 enemies, 40x24 tilemap',
    sprites: lastRender?.sprites,
    tileQuads: lastRender?.tileQuads,
    frameMsAvg: Number(avg.toFixed(2)),
    frameMsP95: Number(p95.toFixed(2)),
    drawCalls: lastStats?.drawCalls,
    triangles: lastStats?.triangles,
    fps: lastStats?.fps,
  };
  evidence['perf'] = perf;
  writeFileSync(`${OUT}/perf-baseline.json`, JSON.stringify(perf, null, 2));
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.drawCalls} draws, sprites=${perf.sprites})`);
  await shot('g1-03-perf.png');

  console.log('== editor RpgPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G1 RPG E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'RPG Scene' });
  const sceneId = sceneRes['id'] as string;
  for (let attempt = 0; ; attempt++) {
    try {
      await api('POST', `/api/scenes/${sceneId}/open`);
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      await sleep(5000);
    }
  }
  let revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let seq = 0;
  const submitCmd = async (type: string, params: Record<string, unknown>): Promise<void> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g1-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] !== 'committed') throw new Error(`${type}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  const { EMBER_DB } = await import('../tools/build-g1-sample.mts');
  await submitCmd('entity.create', { entityId: 'hero', name: 'Hero' });
  await submitCmd('rpg.setDatabase', { database: EMBER_DB });
  await submitCmd('rpg.setActor', { entityId: 'hero', classId: 'hero', level: 1, gold: 100, capacity: 8, storageCapacity: 4 });
  assert(true, 'RPG database + actor authored via M0 API');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('Hero')`, 60000, 'editor shows hero entity');
  await evalJs(`[...document.querySelectorAll('button[role="tab"]')].find(b => (b.textContent ?? '').trim() === 'RPG')?.click()`);
  try {
    await waitPage(`(document.body.innerText.includes('保存数据库') || document.body.innerText.includes('Save database')) && document.body.innerText.includes('potion')`, 60000, 'RPG panel shows database');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-1200) })`);
    console.error('rpg panel diagnostics:', diag);
    await shot('g1-04-editor-diagnostics.png', true);
    throw e;
  }
  assert(true, 'RpgPanel renders database sections');

  // Add an item through the panel and save the database via M0.
  const revBefore = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const add = btns.find(b => ['新增', 'Add'].includes((b.textContent ?? '').trim()));
    add?.click();
    return Boolean(add);
  })()`);
  await sleep(600);
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const save = btns.find(b => (b.textContent ?? '').includes('保存数据库') || (b.textContent ?? '').includes('Save database'));
    save?.click();
    return Boolean(save);
  })()`);
  let revAfter = revBefore;
  for (let i = 0; i < 20 && revAfter <= revBefore; i++) {
    await sleep(700);
    revAfter = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  assert(revAfter > revBefore, `panel database edit committed via M0 (revision ${revBefore} -> ${revAfter})`);
  await sleep(600);
  await shot('g1-04-editor-rpg-panel.png', true);

  playServer.close();
  reuseServer.close();
  perfServer.close();
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('G1 BROWSER E2E PASS');
} finally {
  killAll();
}
