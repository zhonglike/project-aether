// M34 browser E2E: editor multiplayer panel (start host, addresses,
// live client list) + exported-player join-by-address over WebSocket.
// Headless Chrome + SwiftShader (labeled; GPU performance NOT VERIFIED).
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-m34-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { MultiplayerClient, connectWs } from '../packages/multiplayer/src/index.js';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const PLAYER = 'http://127.0.0.1:4173';
const CDP_PORT = 9344;
const DATA_DIR = '/home/hatch/workspace/m34-e2e-work/browser-data';
const OUT = 'docs/evidence/m34';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = { evidenceClass: 'local-real (SwiftShader headless Chrome; GPU NOT VERIFIED)', checks: [] as string[] };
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

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

try {
  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 180000 });
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  // Static server for the built player.
  const distDir = path.resolve('apps/player/dist');
  const staticServer = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]!;
    const file = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html';
    res.writeHead(200, { 'Content-Type': type });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => staticServer.listen(4173, '127.0.0.1', r));

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M34 Browser E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Coop Browser Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);

  // Build the coop scene through the public command API.
  let revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let seq = 0;
  const create = async (entityId: string, components: Record<string, unknown>, tags: string[] = []): Promise<void> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `browser-create-${++seq}`, actor: 'owner', baseRevision: revision, type: 'entity.create', params: { entityId, name: entityId, tags, components } },
    });
    if (r['status'] !== 'committed') throw new Error(`create ${entityId}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  await create('spawn1', { Transform: T(-8, 0, 0), PlayerStart: { yaw: 0 } });
  await create('spawn2', { Transform: T(-8, 0, 3), PlayerStart: { yaw: 0 } });
  await create('lever', { Transform: T(-4, 0.5, 0), Interactable: { kind: 'use', itemId: '', prompt: 'Pull', range: 2.5, once: false, targetEntityId: 'door' } });
  await create('door', {
    Transform: T(0, 1, 0),
    Collider: { shape: 'box', size: { x: 1, y: 2, z: 4 }, isTrigger: false },
    Interactable: { kind: 'door', itemId: '', prompt: 'Door', range: 2.5, once: false, open: false },
  }, ['solid']);
  await create('crystal1', {
    Transform: T(5, 0.5, 0),
    Item: { itemId: 'crystal', displayName: 'Crystal' },
    Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take', range: 2.5, once: true },
  });
  await create('quest', { Transform: T(0, 0, -6), Quest: { questId: 'gather', title: 'Gather crystals', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: '' } });
  await create('exit', { Transform: T(12, 0, 0) }, ['exit']);
  assert(true, 'coop scene built via public API');

  // Editor: multiplayer panel starts the host.
  spawnDetached(CHROME, ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1400,900', 'about:blank']);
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('联机')`, 60000, 'editor loads with multiplayer tab');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '联机')?.click()`);
  await waitPage(`document.body.innerText.includes('启动联机主机')`, 30000, 'multiplayer panel visible');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '启动联机主机')?.click()`);
  await waitPage(`document.body.innerText.includes('WebSocket（浏览器/导出游戏）')`, 30000, 'host running with addresses');
  assert(true, 'panel started host; TCP/WS addresses shown');

  const mpStatus = (await api('GET', `/api/scenes/${sceneId}/multiplayer/status`))['status'] as { ws: { port: number }; addresses: { ws: string } };
  const wsPort = mpStatus.ws.port;
  evidence['wsAddress'] = mpStatus.addresses.ws;

  // A Node WS client joins; the panel must list it (2s poll).
  const nodeSocket = await connectWs(`ws://127.0.0.1:${wsPort}/`);
  const nodeClient = await MultiplayerClient.join(nodeSocket, { name: 'NodeGuest' });
  await waitPage(`document.body.innerText.includes('NodeGuest')`, 15000, 'panel lists NodeGuest');
  assert(true, 'panel client list shows joined WS client');
  await shot('m34-03-panel.png');

  // Player: join-by-address via ?mp= and verify multiplayer HUD.
  await send('Page.navigate', { url: `${PLAYER}/?mp=127.0.0.1:${wsPort}&name=BrowserP1` });
  await waitPage(`document.body.innerText.includes('联机中')`, 60000, 'player multiplayer HUD');
  await waitPage(`document.body.innerText.includes('Gather crystals')`, 30000, 'player quest HUD from server');
  assert(true, 'player joined by address; server quest HUD visible');
  await shot('m34-04-player-join.png');

  const status2 = (await api('GET', `/api/scenes/${sceneId}/multiplayer/status`))['status'] as { players: { name: string; connected: boolean }[] };
  const names = status2.players.filter((p) => p.connected).map((p) => p.name).sort();
  assert(names.includes('BrowserP1') && names.includes('NodeGuest'), `server sees both clients (${names.join(',')})`);
  evidence['players'] = names;

  nodeClient.close();
  staticServer.close();
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('M34 BROWSER E2E PASS');
} finally {
  killAll();
}
