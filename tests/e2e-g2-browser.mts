// G2 browser E2E (2.3.0): exported player plays the 2D platformer
// sample to completion in headless Chrome (SwiftShader, labeled —
// GPU performance NOT VERIFIED), large-tilemap perf baseline, and
// the editor TwoDPanel (import PNGs, author tilemap via M0, paint
// through the panel canvas, sprite preview) against a live backend.
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   ./node_modules/.bin/tsx tests/e2e-g2-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9348;
const DATA_DIR = '/home/hatch/workspace/aether-g2/.tmp/g2-browser-data';
const OUT = 'docs/evidence/g2';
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
  const root = path.resolve(`.tmp/g2-serve-${port}`);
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

interface PlayerState {
  win: boolean;
  quests: { questId: string; status: string; progress: number; count: number }[];
  twoD: { playerPos: { x: number; y: number }; animState: string; frame: number; deaths: number; errors: { entityId: string; message: string }[] } | null;
  twoDRender: { active: boolean; sprites: number; tilemaps: number; tileQuads: number; errors: { entityId: string; message: string }[] };
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

try {
  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 240000 });
  const playServer = await serveMerged('samples/g2-twod/play', 4185);
  const perfServer = await serveMerged('samples/g2-twod/perf', 4186);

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

  console.log('== player playthrough (auto=win, platformer bot) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4185/?auto=win' });
  await waitPage(`typeof window.__aetherPlayerState === 'function'`, 60000, 'player state hook');
  await evalJs(`(() => {
    window.__g2States = new Set();
    window.__g2Timer = setInterval(() => {
      try {
        const st = window.__aetherPlayerState();
        if (st.twoD) window.__g2States.add(st.twoD.animState);
        for (const s of st.animation.runtimePlayer?.history ?? []) window.__g2States.add(s);
      } catch {}
    }, 5);
    return true;
  })()`);
  let final: PlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<PlayerState>(`window.__aetherPlayerState()`);
    final = st;
    if (st.win) break;
    if (Date.now() - t0 > 240000) throw new Error(`playthrough timeout; quests=${JSON.stringify(st.quests)} twoD=${JSON.stringify(st.twoD)}`);
    await sleep(400);
  }
  const recorded = await evalJs<string[]>(`[...window.__g2States]`);
  assert(final!.win, '2D sample quests completed in exported player');
  assert(final!.twoD !== null, '2D session live in browser');
  // Scene sync is async (texture loads); wait for the full 2D sync
  // to settle before asserting render state.
  await waitPage(`window.__aetherPlayerState().twoDRender.tilemaps === 1 && window.__aetherPlayerState().twoDRender.sprites >= 8 && window.__aetherPlayerState().twoDRender.tileQuads > 0`, 60000, 'full 2D sync settled');
  final = await evalJs<PlayerState>(`window.__aetherPlayerState()`);
  assert(final!.twoDRender.active && final!.twoDRender.tilemaps === 1, `2D renderer active (sprites=${final!.twoDRender.sprites}, quads=${final!.twoDRender.tileQuads})`);
  assert(final!.twoDRender.errors.length === 0, 'no 2D render errors in browser');
  assert(final!.twoD!.errors.length === 0, 'no 2D session errors in browser');
  assert(recorded.includes('run'), `run state observed (${recorded.join(',')})`);
  assert(recorded.includes('jump') || recorded.includes('fall'), 'jump/fall states observed');
  evidence['playthroughStates'] = recorded;
  evidence['playthrough'] = { deaths: final!.twoD!.deaths, quests: final!.quests };
  await sleep(600);
  await shot('g2-01-player-win.png');

  console.log('== perf baseline: 200x60 tilemap + 300 sprites (SwiftShader) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4186/' });
  await waitPage(`typeof window.__aetherPlayerState === 'function'`, 60000, 'perf player hook');
  await waitPage(`window.__aetherPlayerState().twoDRender.sprites >= 300`, 60000, '300 sprites rendered');
  await sleep(3000); // warm-up
  const samples: number[] = [];
  let lastStats: PlayerState['renderStats'] | null = null;
  let lastRender: PlayerState['twoDRender'] | null = null;
  for (let i = 0; i < 40; i++) {
    const st = await evalJs<PlayerState>(`window.__aetherPlayerState()`);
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
    tilemap: '200x60',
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
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.drawCalls} draws, ${perf.tileQuads} tile quads)`);
  await shot('g2-02-perf.png');

  console.log('== editor TwoDPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G2 2D E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: '2D Scene' });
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
  const importPng = async (name: string): Promise<string> => {
    const b64 = readFileSync(`samples/g2-twod/assets/${name}`).toString('base64');
    const imported = await api('POST', `/api/scenes/${sceneId}/assets/import`, { name, base64: b64 });
    const asset = imported['asset'] as { assetId?: string; id?: string; metadata?: Record<string, unknown> } | null;
    const assetId = (asset?.assetId ?? asset?.id) as string;
    assert(imported['ok'] === true && typeof assetId === 'string' && assetId.length > 0, `${name} imported (${assetId})`);
    return assetId;
  };
  const tilesAssetId = await importPng('tiles.png');
  const heroAssetId = await importPng('hero.png');

  let revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let seq = 0;
  const submitCmd = async (type: string, params: Record<string, unknown>): Promise<void> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g2-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] !== 'committed') throw new Error(`${type}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  const { TILESET, HERO_SHEET, PLATFORMER_SM } = await import('../tools/build-g2-sample.mts');
  await submitCmd('scene.setSetting', { key: 'twoD', value: { enabled: true, pixelsPerUnit: 32, layers: ['Background', 'Default', 'Foreground', 'UI'], background: '#87b5d9' } });
  await submitCmd('entity.create', { entityId: 'map', name: 'Map' });
  const tiles = new Array(24 * 10).fill(0);
  for (let x = 0; x < 24; x++) tiles[x] = 1;
  await submitCmd('twod.setTilemap', {
    entityId: 'map', tileset: TILESET, texture: { assetId: tilesAssetId },
    width: 24, height: 10, tileSize: 1,
    layers: [{ name: 'ground', collision: true, tiles }],
  });
  await submitCmd('entity.create', { entityId: 'hero', name: 'Hero' });
  await submitCmd('twod.setSprite', { entityId: 'hero', texture: { assetId: heroAssetId }, sheet: HERO_SHEET, animation: 'idle' });
  await submitCmd('animation.setStateMachine', { entityId: 'hero', stateMachine: PLATFORMER_SM });
  await submitCmd('entity.create', { entityId: 'cam', name: 'Camera' });
  await submitCmd('twod.setCamera', { entityId: 'cam', viewHeight: 10, followEntityId: 'hero' });
  assert(true, 'tilemap + sprite + camera authored via M0 API');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('Map')`, 60000, 'editor shows map entity');
  await waitPage(`window.__aetherTwoD && window.__aetherTwoD.active() === true`, 60000, '2D renderer active in editor viewport');
  await waitPage(`window.__aetherTwoD.stats().tilemaps === 1 && window.__aetherTwoD.stats().sprites >= 1 && window.__aetherTwoD.stats().tileQuads > 0`, 60000, 'editor 2D sync settled');
  const edStats = await evalJs<{ sprites: number; tilemaps: number; tileQuads: number; errors: unknown[] }>(`window.__aetherTwoD.stats()`);
  assert(edStats.tilemaps === 1 && edStats.sprites >= 1, `editor viewport renders 2D (sprites=${edStats.sprites}, quads=${edStats.tileQuads})`);
  assert(edStats.errors.length === 0, 'editor 2D render errors empty');

  // Select the Map entity (real mouse click on hierarchy row), open
  // the 2D tab, and wait for the tilemap section. Selection clicks
  // can race panel re-renders; retry the pair a few times.
  let panelReady = false;
  for (let attempt = 0; attempt < 4 && !panelReady; attempt++) {
    const rowBox = await evalJs<{ x: number; y: number }>(`(() => {
      const rows = [...document.querySelectorAll('[data-testid="hierarchy-list"] > div')];
      const row = rows.find((r) => r.textContent?.includes('Map')) ?? rows[0];
      const r = row.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rowBox.x, y: rowBox.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rowBox.x, y: rowBox.y, button: 'left', clickCount: 1 });
    await sleep(700);
    await evalJs(`[...document.querySelectorAll('button[role="tab"]')].find(b => (b.textContent ?? '').trim() === '2D')?.click()`);
    await sleep(700);
    panelReady = await evalJs<boolean>(`document.body.innerText.includes('24×10') && document.querySelectorAll('canvas').length >= 2`).catch(() => false);
  }
  if (!panelReady) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-800) })`);
    console.error('panel diagnostics:', diag);
    await shot('g2-03-editor-diagnostics.png', true);
    throw new Error('2D panel tilemap section did not appear');
  }

  // Paint one tile through the panel canvas (real pointer events).
  // The panel re-renders on a stats tick, so re-measure the canvas
  // and verify the hit target right before each attempt.
  const revBefore = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let revAfter = revBefore;
  for (let attempt = 0; attempt < 5 && revAfter <= revBefore; attempt++) {
    const cellBox = await evalJs<{ x: number; y: number; hit: string }>(`(() => {
      const canvases = [...document.querySelectorAll('canvas')];
      const cv = canvases[canvases.length - 1];
      cv.scrollIntoView({ block: 'center' });
      const r = cv.getBoundingClientRect();
      const x = r.x + r.width * (12.5 / 24);
      const y = r.y + r.height * (5.5 / 10);
      const el = document.elementFromPoint(x, y);
      return { x, y, hit: el ? el.tagName : 'none' };
    })()`);
    if (cellBox.hit !== 'CANVAS') { await sleep(600); continue; }
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cellBox.x, y: cellBox.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cellBox.x + 14, y: cellBox.y, button: 'left' });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cellBox.x + 14, y: cellBox.y, button: 'left', clickCount: 1 });
    await sleep(1500);
    revAfter = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  if (revAfter <= revBefore) {
    const diag = await evalJs<string>(`JSON.stringify({
      canvases: [...document.querySelectorAll('canvas')].map((c) => { const r = c.getBoundingClientRect(); return { w: c.width, h: c.height, x: r.x, y: r.y, rw: r.width, rh: r.height }; }),
      hoverText: [...document.querySelectorAll('span')].map((s) => s.textContent).filter((x) => x && x.includes('tile (')),
    })`);
    console.error('paint diagnostics:', diag);
    await shot('g2-03-editor-diagnostics.png', true);
  }
  assert(revAfter > revBefore, `panel paint committed via M0 (revision ${revBefore} -> ${revAfter})`);

  // Sprite preview: force run state on hero through the bridge
  // (speed param holds the state against the run->idle transition).
  await evalJs(`window.__aetherTwoD.setSpritePreview('hero', { forceState: 'run', playing: true, params: { speed: 5, grounded: true } })`);
  await waitPage(`window.__aetherTwoD.info('hero')?.state === 'run'`, 30000, 'sprite preview drives hero to run');
  const heroInfo = await evalJs<{ state: string; frame: number; textureOk: boolean }>(`window.__aetherTwoD.info('hero')`);
  assert(heroInfo.textureOk === true, 'hero texture resolved in editor');
  assert([2, 3, 4, 5].includes(heroInfo.frame), `run frame displayed (${heroInfo.frame})`);
  evidence['editorHero'] = heroInfo;

  await evalJs(`(() => {
    const title = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.tagName !== 'BUTTON' && e.textContent === '2D');
    title?.scrollIntoView({ block: 'start' });
  })()`);
  await sleep(800);
  await shot('g2-03-editor-twod-panel.png', true);

  playServer.close();
  perfServer.close();
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('G2 BROWSER E2E PASS');
} finally {
  killAll();
}
