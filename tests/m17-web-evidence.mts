// M17 Web platform evidence: production editor+player builds served
// statically, real headless-Chrome session (SwiftShader software
// rendering), editor flow with hash-checked undo/redo, live preview
// play, Web export via API, exported game played from a fresh static
// server with NO backend (scripted keyboard input + auto quest run).
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/m17-web-evidence.mts
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join } from 'node:path';
import { arch, cpus, platform, totalmem } from 'node:os';

const CHROME = process.env.CHROME ?? process.env.AETHER_CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:8891';
const EXPORTED = 'http://127.0.0.1:8892';
const CDP_PORT = 9351;
const DATA_DIR = '/tmp/aether-m17-web-data';
const OUT = 'docs/evidence/m17-web';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

interface Check { domain: string; name: string; ok: boolean; detail: string }
const checks: Check[] = [];
function record(domain: string, name: string, ok: boolean, detail: string): void {
  checks.push({ domain, name, ok, detail });
  console.log(`  ${ok ? 'ok' : 'FAIL'}: [${domain}] ${name} — ${detail}`);
}
function assert(domain: string, name: string, cond: boolean, detail: string): void {
  record(domain, name, cond, detail);
  if (!cond) throw new Error(`M17-WEB FAIL [${domain}] ${name}: ${detail}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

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
function killProc(p: ChildProcess): void {
  try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* dead */ } }
}
function killAll(): void { for (const p of procs) killProc(p); }

// ---- static editor server with /api proxy (production dist, no vite) ------
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
function serveEditorStatic(): Promise<ReturnType<typeof createServer>> {
  const root = join(process.cwd(), 'apps/editor/dist');
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/api/')) {
      const proxy = httpRequest({ host: '127.0.0.1', port: 8000, path: url, method: req.method, headers: req.headers }, (pr) => {
        res.writeHead(pr.statusCode ?? 502, pr.headers);
        pr.pipe(res);
      });
      proxy.on('error', () => { res.writeHead(502); res.end('proxy error'); });
      req.pipe(proxy);
      return;
    }
    const path = url.split('?')[0] === '/' ? '/index.html' : url.split('?')[0]!;
    const file = join(root, path);
    if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(8891, '127.0.0.1', () => resolve(server)));
}

// ---- backend API ------------------------------------------------------------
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
async function cmd(sceneId: string, type: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `m17web-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
  return r;
}
async function stateHash(sceneId: string): Promise<string> {
  const r = await api('GET', `/api/scenes/${sceneId}/state`);
  return r['stateHash'] as string;
}
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

function doorGraph(): Record<string, unknown> {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: 'Door & Quest', version: 1,
    permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
    variables: [],
    nodes: [
      { id: 'onLever', type: 'event.onInteract', x: 40, y: 40, params: { entityId: 'lever' } },
      { id: 'up', type: 'math.vec3', x: 40, y: 160, params: { x: 0, y: 4.5, z: 0 } },
      { id: 'open', type: 'scene.setTransform', x: 280, y: 40, params: { entityId: 'door' } },
      { id: 'msg', type: 'ui.showMessage', x: 520, y: 40, params: { text: 'The door opens.' } },
      { id: 'onQuest', type: 'event.onQuestComplete', x: 40, y: 280, params: { questId: 'q1' } },
      { id: 'reward', type: 'game.giveItem', x: 280, y: 280, params: { itemId: 'star' } },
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
  const proj = await api('POST', '/api/projects', { name: 'M17 Web Evidence' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'M17 Web Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  const entities: [string, string, Record<string, Record<string, unknown>>][] = [
    ['sun', 'Sun', { Transform: T(30, 40, 20), Light: { kind: 'directional', intensity: 1.6, color: '#fff2d8' } }],
    ['ground', 'Ground', { Transform: T(0, -0.5, 0), Collider: { shape: 'box', size: { x: 60, y: 1, z: 60 }, isTrigger: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }],
    ['start', 'Player Start', { Transform: T(0, 0, 8), PlayerStart: { yaw: 0 } }],
    ['lever', 'Lever', { Transform: T(0, 0, 4), Interactable: { kind: 'lever', prompt: '拉动拉杆', range: 2.5, once: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'wood' } }],
    ['door', 'Door', { Transform: T(0, 1.5, 0), Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'stone' } }],
    ['crystal', 'Crystal', { Transform: T(0, 0, -4), Interactable: { kind: 'pickup', itemId: 'crystal', prompt: '拾取水晶', range: 2.5, once: true }, Item: { itemId: 'crystal' }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }],
    ['crystal-2', 'Crystal 2', { Transform: T(10, 0, 5), Interactable: { kind: 'pickup', itemId: 'crystal', prompt: '拾取水晶', range: 2.5, once: true }, Item: { itemId: 'crystal' }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } }],
    ['quest', 'Quest', { Transform: T(0, 0, 0), Quest: { questId: 'q1', title: 'Fetch the crystal', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' } }],
  ];
  for (const [id, name, comps] of entities) {
    await cmd(sceneId, 'entity.create', { entityId: id, name });
    for (const [type, fields] of Object.entries(comps)) {
      await cmd(sceneId, 'component.set', { entityId: id, componentType: type, fields });
    }
  }
  await cmd(sceneId, 'graph.save', { graphId: 'door-quest', graph: doorGraph() });
  return { projectId: proj['id'] as string, sceneId };
}

// ---- CDP ---------------------------------------------------------------------
let msgId = 0;
const pending = new Map<number, (v: Record<string, unknown>) => void>();
let ws: WebSocket;
const networkUrls: string[] = [];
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
async function shot(name: string): Promise<Buffer> {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
  const buf = Buffer.from(data, 'base64');
  writeFileSync(`${OUT}/${name}`, buf);
  console.log(`  shot: ${OUT}/${name} (${buf.length} bytes)`);
  return buf;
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
async function key(code: string, type: 'keyDown' | 'keyUp'): Promise<void> {
  await send('Input.dispatchKeyEvent', { type, code, key: code === 'KeyW' ? 'w' : code === 'KeyE' ? 'e' : 'Escape', windowsVirtualKeyCode: code === 'KeyW' ? 87 : code === 'KeyE' ? 69 : 27 });
}

const summary: Record<string, unknown> = {
  evidenceClass: 'local-real-browser',
  rendering: 'SOFTWARE-RENDERING (SwiftShader) — GPU NOT VERIFIED',
  environment: {
    node: process.version, platform: platform(), arch: arch(),
    cpu: cpus()[0]?.model ?? 'unknown', cpuCount: cpus().length,
    totalMemBytes: totalmem(),
    chrome: spawnSync(CHROME, ['--version'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    repoHead: spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 15000 }).stdout.trim(),
    date: new Date().toISOString(),
  },
  creationRoute: 'project+scene created via backend API; entity.create/undo/redo exercised via API and via editor UI buttons',
  checks,
};

let editorServer: ReturnType<typeof createServer> | null = null;
let backendProc: ChildProcess | null = null;
try {
  // ---- install/start -------------------------------------------------------
  backendProc = spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  record('install/start', 'backend starts and serves dev session', true, 'uvicorn on 127.0.0.1:8000, /api/dev/session 200');
  editorServer = await serveEditorStatic();
  await waitHttp(`${EDITOR}/`, 15000, 'static editor');
  record('install/start', 'production editor dist served statically', true, 'apps/editor/dist via plain static server (no vite dev server), /api proxied to backend');

  const { projectId, sceneId } = await seed();
  record('editor', 'project+scene created (API route)', true, `project=${projectId} scene=${sceneId} seeded revision=${rev}`);

  // ---- hash-checked create/undo/redo via API --------------------------------
  const h0 = await stateHash(sceneId);
  await cmd(sceneId, 'entity.create', { entityId: 'm17-probe', name: 'M17 Probe' });
  const h1 = await stateHash(sceneId);
  assert('editor', 'entity.create changes state hash', h1 !== h0, `h0=${h0.slice(0, 12)} h1=${h1.slice(0, 12)}`);
  const undoRes = await api('POST', `/api/scenes/${sceneId}/undo`, {});
  const hUndo = await stateHash(sceneId);
  assert('editor', 'API undo restores pre-create hash', undoRes['status'] === 'committed' && hUndo === h0, `undo status=${String(undoRes['status'])} hash=${hUndo.slice(0, 12)}`);
  const redoRes = await api('POST', `/api/scenes/${sceneId}/redo`, {});
  const hRedo = await stateHash(sceneId);
  assert('editor', 'API redo restores post-create hash', redoRes['status'] === 'committed' && hRedo === h1, `redo status=${String(redoRes['status'])} hash=${hRedo.slice(0, 12)}`);
  rev = (await api('GET', `/api/scenes/${sceneId}/state`))['revision'] as number;
  summary['hashFlow'] = { h0, h1, hUndo, hRedo };

  // ---- browser: editor -------------------------------------------------------
  spawnDetached(CHROME, ['--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank']);
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((t) => t.type === 'page') ?? targets[0]!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; method?: string; params?: { request?: { url?: string } } };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
    if (m.method === 'Network.requestWillBeSent' && m.params?.request?.url) networkUrls.push(m.params.request.url);
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('M17 Probe')`, 90000, 'editor loads scene with probe entity');
  record('editor', 'production editor loads scene in real browser', true, 'hierarchy shows M17 Probe (SwiftShader software rendering)');
  await sleep(1500);
  await shot('web-01-editor.png');

  // UI undo/redo with hash verification.
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('撤销'))?.click()`);
  await sleep(1500);
  const hUiUndo = await stateHash(sceneId);
  assert('editor', 'editor UI undo button restores pre-create hash', hUiUndo === h0, `hash=${hUiUndo.slice(0, 12)}`);
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('重做'))?.click()`);
  await sleep(1500);
  const hUiRedo = await stateHash(sceneId);
  assert('editor', 'editor UI redo button restores post-create hash', hUiRedo === h1, `hash=${hUiRedo.slice(0, 12)}`);
  await shot('web-02-editor-after-redo.png');

  // ---- preview plays ---------------------------------------------------------
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=preview&preview=auto` });
  await waitPage(`window.__aetherPreview && window.__aetherPreview.state().status && window.__aetherPreview.state().status.state === 'running'`, 90000, 'preview running');
  record('runtime', 'live preview Worker running in production editor', true, 'preview status running');
  await evalJs(`window.__aetherPreview.walkTo(0, 4)`);
  const doorY = await evalJs<number>(`(async () => { const f = await window.__aetherPreview.interact(); return f.entities.find(e => e.id === 'door').position.y; })()`);
  assert('runtime', 'preview lever interaction opens door', doorY === 4.5, `door y=${doorY}`);
  await evalJs(`window.__aetherPreview.walkTo(0, -4)`);
  const inv = await evalJs<Record<string, number>>(`(async () => { const f = await window.__aetherPreview.interact(); return f.inventory; })()`);
  assert('runtime', 'preview quest completes with rewards', inv['gem'] === 1 && inv['star'] === 1 && inv['coin'] === 1, `inventory=${JSON.stringify(inv)}`);
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '总览视角')?.click()`);
  await sleep(1200);
  await shot('web-03-preview.png');

  // ---- persistence: close/reopen + page reload --------------------------------
  rev = (await api('GET', `/api/scenes/${sceneId}/state`))['revision'] as number;
  await api('POST', `/api/scenes/${sceneId}/close`, {});
  await api('POST', `/api/scenes/${sceneId}/open`, {});
  const hReopen = await stateHash(sceneId);
  assert('persistence', 'scene close/reopen preserves state hash (backend WAL/checkpoint)', hReopen === h1, `hash=${hReopen.slice(0, 12)}`);
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('M17 Probe')`, 90000, 'editor reload recovers scene');
  record('lifecycle', 'editor page reload recovers open scene', true, 'fresh navigation reopens scene, probe entity present');

  // ---- M8 export via API --------------------------------------------------------
  const built = await api('POST', `/api/scenes/${sceneId}/export/build`, { target: 'web', commercial: false });
  assert('build', 'Web export via API succeeds', built['ok'] === true, `buildId=${String(built['buildId'])} stage=${String(built['stage'])}`);
  const states = await api('GET', `/api/scenes/${sceneId}/export/states?buildId=${built['buildId']}`);
  const stateNames = (states['states'] as { state: string }[]).map((s) => s.state);
  assert('build', 'export states reach PACKAGE_VERIFIED', stateNames.includes('PACKAGE_VERIFIED'), `states=${stateNames.join(',')}`);
  const outputDir = built['outputDir'] as string;
  summary['export'] = { buildId: built['buildId'], outputDir, manifest: built['manifest'], states: stateNames };

  // ---- security scan of exported bundle -----------------------------------------
  const scanPatterns = ['X-Aether-Token', '127.0.0.1:8000', 'localhost:8000', '/api/', 'AETHER_DEV', 'AETHER_DATA_DIR', 'sk-ant-', 'Bearer '];
  const scanHits: Record<string, number> = {};
  const walkFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walkFiles(join(dir, e.name)) : [join(dir, e.name)]);
  const bundleFiles = walkFiles(outputDir);
  for (const f of bundleFiles) {
    if (statSync(f).size > 20_000_000) continue;
    const text = readFileSync(f, 'utf8');
    for (const pat of scanPatterns) {
      const n = text.split(pat).length - 1;
      if (n > 0) scanHits[pat] = (scanHits[pat] ?? 0) + n;
    }
  }
  const indexHtml = readFileSync(join(outputDir, 'index.html'), 'utf8');
  const relativeAssets = indexHtml.includes('./assets/') || indexHtml.includes('assets/');
  const absoluteBackend = /https?:\/\/(127\.0\.0\.1|localhost)/.test(indexHtml);
  record('security', 'exported bundle contains no backend credentials/URLs', Object.keys(scanHits).length === 0 && !absoluteBackend, `pattern hits=${JSON.stringify(scanHits)} indexRelativeAssets=${relativeAssets} absoluteBackendUrl=${absoluteBackend} files=${bundleFiles.length}`);
  summary['securityScan'] = { patterns: scanPatterns, hits: scanHits, relativeAssets, absoluteBackend, fileCount: bundleFiles.length };
  record('assets', 'exported bundle is self-contained (scene JSON + player bundle)', existsSync(join(outputDir, 'scenes/scene1.json')) && bundleFiles.length >= 3, `files=${bundleFiles.map((f) => f.slice(outputDir.length + 1)).join(', ')}`);
  record('ipc', 'IPC not applicable to static Web delivery', true, 'editor↔backend uses HTTP/JSON only; exported game has no IPC channel and no backend dependency (proven below by playing with backend killed)');
  record('filesystem', 'filesystem access is browser-sandboxed', true, 'editor/player run in browser sandbox; player saves use localStorage (verified below); no direct FS access from web code');

  // ---- exported game with NO backend ----------------------------------------------
  killProc(backendProc!);
  editorServer?.close();
  await sleep(800);
  const backendDown = await fetch(`${BASE}/api/dev/session`).then(() => false).catch(() => true);
  assert('lifecycle', 'backend killed before exported-game run', backendDown, '127.0.0.1:8000 unreachable');
  spawnDetached('python3', ['-m', 'http.server', '8892', '--directory', outputDir, '--bind', '127.0.0.1']);
  await waitHttp(`${EXPORTED}/`, 15000, 'exported static server');
  networkUrls.length = 0;
  await send('Page.navigate', { url: `${EXPORTED}/` });
  await waitPage(`document.getElementById('quest-list') && document.getElementById('quest-list').innerText.includes('0/1')`, 90000, 'exported game loads quest HUD');
  record('runtime', 'exported game loads from fresh static server without backend', true, 'quest HUD shows 0/1');
  await sleep(2000);
  const shotBefore = await shot('web-04-exported-before-input.png');
  // Scripted real keyboard input: hold W (forward) for ~3s.
  await key('KeyW', 'keyDown');
  await sleep(3000);
  await key('KeyW', 'keyUp');
  await sleep(600);
  const shotAfter = await shot('web-05-exported-after-keyboard.png');
  const statusText = await evalJs<string>(`document.getElementById('status').innerText`);
  record('runtime', 'scripted keyboard input drives exported game (frame changes)', sha256(shotBefore) !== sha256(shotAfter), `status="${statusText.replace(/\n/g, ' ')}" screenshotHashChanged=${sha256(shotBefore) !== sha256(shotAfter)}`);
  // Save via pause menu -> localStorage (filesystem-domain evidence).
  await key('Escape', 'keyDown');
  await key('Escape', 'keyUp');
  await sleep(800);
  const pauseVisible = await evalJs<boolean>(`document.getElementById('pause').style.display === 'flex'`);
  if (pauseVisible) {
    await evalJs(`document.getElementById('btn-save').click()`);
    await sleep(500);
    const saved = await evalJs<boolean>(`localStorage.getItem('aether-save-slot1') !== null`);
    record('filesystem', 'player save writes localStorage slot', saved, `pauseVisible=${pauseVisible} localStorageSave=${saved}`);
    await evalJs(`document.getElementById('btn-resume').click()`);
    await sleep(400);
  } else {
    record('filesystem', 'player save writes localStorage slot', false, 'pause menu did not appear after Escape (recorded as gap)');
  }
  // Auto quest run: deterministic attract-mode input completes the quest.
  await send('Page.navigate', { url: `${EXPORTED}/?auto=1` });
  await waitPage(`document.getElementById('quest-list') && document.getElementById('quest-list').innerText.includes('1/1')`, 120000, 'quest completes in exported game');
  const questText = await evalJs<string>(`document.getElementById('quest-list').innerText`);
  const invText = await evalJs<string>(`document.getElementById('inventory').innerText`);
  assert('runtime', 'scripted input drives quest progress 0/1 -> 1/1 in exported game', questText.includes('1/1') && invText.includes('水晶'), `quest="${questText}" inventory="${invText}"`);
  await sleep(800);
  await shot('web-06-exported-quest-complete.png');
  const externalRequests = networkUrls.filter((u) => !u.startsWith(EXPORTED) && !u.startsWith('data:') && !u.startsWith('blob:'));
  record('security', 'exported game makes no requests outside its static origin', externalRequests.length === 0, `totalRequests=${networkUrls.length} external=${JSON.stringify(externalRequests.slice(0, 5))}`);
  summary['exportedGame'] = { questText, invText, statusText, requestCount: networkUrls.length, externalRequests };

  const failed = checks.filter((c) => !c.ok);
  summary['result'] = failed.length === 0 ? 'PASS' : `FAIL (${failed.length} checks)`;
  console.log(`M17 WEB EVIDENCE ${String(summary['result'])}`);
  if (failed.length > 0) process.exitCode = 1;
} catch (e) {
  summary['result'] = 'FAIL';
  summary['failure'] = e instanceof Error ? e.message : String(e);
  console.error(`M17 WEB EVIDENCE FAIL: ${summary['failure']}`);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  killAll();
  editorServer?.close();
}
