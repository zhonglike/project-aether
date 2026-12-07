// G3 browser E2E (2.3.0): exported player plays the skeletal sample
// to completion in headless Chrome (SwiftShader, labeled — GPU
// performance NOT VERIFIED), 24-hero perf baseline, and the editor
// AnimationPanel against a live backend.
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   ./node_modules/.bin/tsx tests/e2e-g3-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9347;
const DATA_DIR = '/home/hatch/workspace/aether-g3/.tmp/g3-browser-data';
const OUT = 'docs/evidence/g3';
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
  const root = path.resolve(`.tmp/g3-serve-${port}`);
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
        : file.endsWith('.glb') ? 'model/gltf-binary'
          : file.endsWith('.css') ? 'text/css' : 'text/html';
    res.writeHead(200, { 'Content-Type': type });
    res.end(readFileSync(file));
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

interface PlayerState {
  win: boolean;
  quests: { questId: string; status: string; progress: number; count: number }[];
  animation: {
    player: { state: string | null; skinned: boolean; clips: { name: string }[]; errors: string[] } | null;
    stats: { animatedEntities: number; mixers: number; loadedAssets: number };
    runtimePlayer: { state: string; history?: string[] } | null;
    errors: { entityId: string; message: string }[];
  };
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

try {
  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 240000 });
  const playServer = await serveMerged('samples/g3-animation/play', 4175);
  const perfServer = await serveMerged('samples/g3-animation/perf', 4176);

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

  console.log('== player playthrough (auto=win) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4175/?auto=win&speed=3' });
  await waitPage(`typeof window.__aetherPlayerState === 'function'`, 60000, 'player state hook');
  // Record animator states page-side (polling from CDP is too sparse
  // relative to the accelerated simulation).
  await evalJs(`(() => {
    window.__g3States = new Set();
    window.__g3Timer = setInterval(() => {
      try {
        const st = window.__aetherPlayerState();
        if (st.animation.runtimePlayer) window.__g3States.add(st.animation.runtimePlayer.state);
        if (st.animation.player?.state) window.__g3States.add(st.animation.player.state);
      } catch {}
    }, 30);
    return true;
  })()`);
  const visited = new Set<string>();
  let final: PlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<PlayerState>(`window.__aetherPlayerState()`);
    final = st;
    if (st.win) break;
    if (Date.now() - t0 > 240000) throw new Error(`playthrough timeout; quests=${JSON.stringify(st.quests)}`);
    await sleep(500);
  }
  const recorded = await evalJs<string[]>(`[...window.__g3States]`);
  for (const s of recorded) visited.add(s);
  for (const s of final!.animation.runtimePlayer?.history ?? []) visited.add(s);
  assert(final!.win, 'sample quest completed in exported player');
  assert(final!.animation.player?.skinned === true, 'player avatar is skinned in browser');
  assert((final!.animation.player?.clips.length ?? 0) === 5, 'hero clips visible to backend (5)');
  assert(visited.has('walk') || visited.has('run'), `locomotion states observed (${[...visited].join(',')})`);
  assert(final!.animation.errors.length === 0, 'no runtime animation errors in browser');
  assert(final!.animation.stats.mixers >= 2, `mixers live for hero+robot (${final!.animation.stats.mixers})`);
  evidence['playthroughStates'] = [...visited];
  await shot('g3-01-player-win.png');

  console.log('== perf baseline: 24 animated heroes (SwiftShader) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4176/' });
  await waitPage(`typeof window.__aetherPlayerState === 'function'`, 60000, 'perf player hook');
  await waitPage(`window.__aetherPlayerState().animation.stats.mixers >= 25`, 60000, '25 mixers (24 heroes + avatar)');
  await sleep(3000); // warm-up
  const samples: number[] = [];
  let lastStats: PlayerState['renderStats'] | null = null;
  for (let i = 0; i < 40; i++) {
    const st = await evalJs<PlayerState>(`window.__aetherPlayerState()`);
    samples.push(st.renderStats.frameMs);
    lastStats = st.renderStats;
    await sleep(250);
  }
  samples.sort((a, b) => a - b);
  const avg = samples.reduce((s, v) => s + v, 0) / samples.length;
  const p95 = samples[Math.floor(samples.length * 0.95)]!;
  const perf = {
    renderer: 'SwiftShader (software WebGL2, headless Chrome) — GPU NOT VERIFIED',
    animatedHeroes: 24,
    mixers: 25,
    frameMsAvg: Number(avg.toFixed(2)),
    frameMsP95: Number(p95.toFixed(2)),
    drawCalls: lastStats?.drawCalls,
    triangles: lastStats?.triangles,
    fps: lastStats?.fps,
  };
  evidence['perf'] = perf;
  writeFileSync(`${OUT}/perf-baseline.json`, JSON.stringify(perf, null, 2));
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.drawCalls} draws)`);
  await shot('g3-02-perf-24-heroes.png');

  console.log('== editor AnimationPanel ==');
  // Worktrees don't carry the backend venv; reuse the main worktree's
  // interpreter against this worktree's backend code.
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G3 Animation E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Animation Scene' });
  const sceneId = sceneRes['id'] as string;
  // Core Host cold start can exceed its 20s readiness window under load;
  // retry the open (idempotent) instead of failing the whole run.
  for (let attempt = 0; ; attempt++) {
    try {
      await api('POST', `/api/scenes/${sceneId}/open`);
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      await sleep(5000);
    }
  }
  const heroB64 = readFileSync('samples/g3-animation/assets/hero.glb').toString('base64');
  const imported = await api('POST', `/api/scenes/${sceneId}/assets/import`, { name: 'hero.glb', base64: heroB64 });
  const asset = imported['asset'] as { assetId?: string; id?: string; metadata?: Record<string, unknown> } | null;
  const assetId = (asset?.assetId ?? asset?.id) as string;
  assert(imported['ok'] === true && typeof assetId === 'string' && assetId.length > 0, `hero asset imported (${assetId}; errors=${JSON.stringify(imported['errors'])})`);
  const meta = asset?.metadata;
  assert(Array.isArray(meta?.['animationClips']) && (meta['animationClips'] as unknown[]).length === 5, 'import metadata carries 5 animation clips');
  evidence['importMetadata'] = meta;

  let revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let seq = 0;
  const submitCmd = async (type: string, params: Record<string, unknown>): Promise<void> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g3-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] !== 'committed') throw new Error(`${type}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  const T = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  await submitCmd('entity.create', {
    entityId: 'hero', name: 'Hero',
    components: {
      Transform: T,
      MeshRenderer: { mesh: { assetId }, primitive: '', material: 'default', castShadow: true, receiveShadow: false },
    },
  });
  const { HERO_STATE_MACHINE } = await import('../tools/build-g3-sample.mts');
  await submitCmd('animation.setStateMachine', { entityId: 'hero', stateMachine: HERO_STATE_MACHINE });
  await submitCmd('animation.setPlayback', { entityId: 'hero', rootMotion: true });
  assert(true, 'hero entity + state machine authored via M0 API');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('Hero')`, 60000, 'editor shows hero entity');
  // Real mouse click on the hierarchy row (DOM .click() does not
  // reliably reach React handlers in this editor build).
  const rowBox = await evalJs<{ x: number; y: number }>(`(() => {
    const row = document.querySelector('[data-testid="hierarchy-list"] > div');
    const r = row.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rowBox.x, y: rowBox.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rowBox.x, y: rowBox.y, button: 'left', clickCount: 1 });
  const tabMatcher = `[...document.querySelectorAll('button[role="tab"]')].some(b => /动画|Animation|panel\\.animation/.test(b.textContent ?? ''))`;
  try {
    await waitPage(tabMatcher, 30000, 'animation tab visible');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), rows: [...document.querySelectorAll('[data-testid="hierarchy-list"] > div')].map(d => ({ text: d.textContent?.slice(0, 40), bg: d.style.background })) })`);
    console.error('tab diagnostics:', diag);
    await shot('g3-03-editor-diagnostics.png');
    throw e;
  }
  await evalJs(`[...document.querySelectorAll('button[role="tab"]')].find(b => /动画|Animation|panel\\.animation/.test(b.textContent ?? ''))?.click()`);
  try {
    await waitPage(`document.body.innerText.includes('idle') && document.body.innerText.includes('walk')`, 30000, 'panel lists clips');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ text: document.body.innerText.slice(0, 1500), info: window.__aetherAnimation?.info('hero') ?? null, stats: window.__aetherAnimation?.stats() ?? null })`);
    console.error('panel diagnostics:', diag);
    await shot('g3-03-editor-diagnostics.png');
    throw e;
  }
  await waitPage(`window.__aetherAnimation && window.__aetherAnimation.info('hero')?.skinned === true`, 30000, 'backend reports skinned hero');
  const info = await evalJs<{ state: string; clips: unknown[]; skins: { joints: number }[] }>(`window.__aetherAnimation.info('hero')`);
  assert(info.skins[0]?.joints === 16, 'editor backend: 16 joints');
  assert(info.clips.length === 5, 'editor backend: 5 clips');
  await evalJs(`window.__aetherAnimation.setPreview('hero', { params: { speed: 5 }, playing: true })`);
  // Headless RAF can be throttled to ~1Hz; each frame still carries
  // real elapsed dt, so allow generous wall time for two transitions.
  try {
    await waitPage(`window.__aetherAnimation.info('hero')?.state === 'run'`, 45000, 'preview drives hero to run');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify(window.__aetherAnimation.info('hero'))`);
    console.error('preview diagnostics:', diag);
    const rafCount = await evalJs<number>(`new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); })`);
    const diag2 = await evalJs<string>(`JSON.stringify(window.__aetherAnimation.info('hero'))`);
    console.error('raf in 1s:', rafCount, 'info after:', diag2);
    throw e;
  }
  assert(true, 'editor preview parameter drives state machine to run');
  // Re-centre the hero (seek resets root-motion offset) so the panel
  // screenshot shows the model at its authored position.
  await evalJs(`window.__aetherAnimation.setPreview('hero', { seek: 0, params: { speed: 0 } })`);
  await new Promise((r) => setTimeout(r, 1500));
  await evalJs(`(() => {
    const title = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.tagName !== 'BUTTON' && (e.textContent === '动画' || e.textContent === 'Animation'));
    title?.scrollIntoView({ block: 'start' });
  })()`);
  await new Promise((r) => setTimeout(r, 800));
  await shot('g3-03-editor-animation-panel.png', true);

  playServer.close();
  perfServer.close();
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('G3 BROWSER E2E PASS');
} finally {
  killAll();
}
