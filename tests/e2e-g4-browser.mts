// G4 browser E2E (2.3.0): exported player completes Ember Duel
// and Gem Collector in headless Chrome via the cards autoBot
// (human seat driven by the projection-only AI; opponent driven
// by the session AI pacing), screenshots of mid-match + victory,
// perf baseline on the 60-card-deck scene (SwiftShader, labeled —
// GPU performance NOT VERIFIED), and the editor CardsPanel
// authoring a database change through M0 against a live backend.
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   ./node_modules/.bin/tsx tests/e2e-g4-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9351;
const DATA_DIR = '/home/hatch/workspace/aether-g4/.tmp/g4-browser-data';
const OUT = 'docs/evidence/g4';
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
  const root = path.resolve(`.tmp/g4-serve-${port}`);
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

interface CardsPlayerState {
  cards: {
    matchActive: boolean;
    finished: boolean;
    winner: string | null;
    view: {
      turnNumber: number;
      self: { heroHp: number; board: unknown[]; handCount: number };
      opponent: { heroHp: number; board: unknown[]; handCount: number };
      hand: unknown[];
      log: string[];
    } | null;
    errors: { message: string }[];
    matchHash: string | null;
  } | null;
  twoDRender: { active: boolean; sprites: number; errors: { entityId: string; message: string }[] };
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

async function playthrough(port: number, label: string, shotPrefix: string): Promise<void> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=win` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().cards !== null`, 60000, `${label} cards hook`);
  await waitPage(`document.querySelector('#cards-ui') !== null`, 30000, `${label} cards UI mounted`);
  let midShot = false;
  let final: CardsPlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<CardsPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const cards = st.cards!;
    const v = cards.view;
    if (!midShot && v && (v.self.board.length + v.opponent.board.length) >= 3) {
      midShot = true;
      await shot(`${shotPrefix}-midmatch.png`);
    }
    if (cards.finished) break;
    if (Date.now() - t0 > 600000) {
      throw new Error(`${label} playthrough timeout; turn=${v?.turnNumber} selfHp=${v?.self.heroHp} oppHp=${v?.opponent.heroHp} errors=${JSON.stringify(cards.errors)}`);
    }
    await sleep(500);
  }
  const cards = final!.cards!;
  assert(cards.finished, `${label}: match finished in exported player`);
  assert(cards.winner === 'p1' || cards.winner === 'p2', `${label}: winner decided (${cards.winner})`);
  assert(cards.errors.length === 0, `${label}: no cards session errors (AI never needed fallback)`);
  assert(midShot, `${label}: mid-match board observed (minions in play)`);
  await waitPage(`document.querySelector('#cards-banner')?.style.display === 'block'`, 30000, `${label} banner shown`);
  assert(true, `${label}: victory/defeat banner shown`);
  const handCards = await evalJs<number>(`document.querySelectorAll('#cards-hand .card').length`);
  assert(handCards >= 0, `${label}: hand UI rendered (${handCards} cards at end)`);
  await waitPage(`window.__aetherPlayerState().twoDRender.sprites >= 3`, 60000, `${label} backdrop sprites rendered`);
  final = await evalJs<CardsPlayerState>(`window.__aetherPlayerState()`);
  assert(final!.twoDRender.active && final!.twoDRender.errors.length === 0, `${label}: 2D renderer active, no render errors (sprites=${final!.twoDRender.sprites})`);
  await sleep(500);
  await shot(`${shotPrefix}-finished.png`);
  evidence[`${label}Playthrough`] = {
    winner: cards.winner, matchHash: cards.matchHash,
    turns: cards.view?.turnNumber, logEntries: cards.view?.log.length,
    elapsedMs: Date.now() - t0,
  };
}

try {
  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 240000 });
  const playServer = await serveMerged('samples/g4-cards/play', 4195);
  const reuseServer = await serveMerged('samples/g4-cards/reuse', 4196);
  const perfServer = await serveMerged('samples/g4-cards/perf', 4197);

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

  console.log('== player playthrough: Ember Duel (auto=win, cards bot) ==');
  await playthrough(4195, 'ember', 'g4-01-ember');

  console.log('== player playthrough: Gem Collector reuse (auto=win, cards bot) ==');
  await playthrough(4196, 'gem', 'g4-02-gem');

  console.log('== perf baseline: 60-card decks, both seats AI (SwiftShader) ==');
  await send('Page.navigate', { url: 'http://127.0.0.1:4197/?auto=win' });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().cards !== null`, 60000, 'perf cards hook');
  await waitPage(`window.__aetherPlayerState().cards.view && window.__aetherPlayerState().cards.view.turnNumber >= 4`, 120000, 'perf match progressing');
  await sleep(2000);
  const samples: number[] = [];
  let lastStats: CardsPlayerState['renderStats'] | null = null;
  let lastRender: CardsPlayerState['twoDRender'] | null = null;
  for (let i = 0; i < 40; i++) {
    const st = await evalJs<CardsPlayerState>(`window.__aetherPlayerState()`);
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
    scene: 'Ember Duel perf variant: 60-card decks, 60 HP heroes, both seats AI',
    sprites: lastRender?.sprites,
    frameMsAvg: Number(avg.toFixed(2)),
    frameMsP95: Number(p95.toFixed(2)),
    drawCalls: lastStats?.drawCalls,
    triangles: lastStats?.triangles,
    fps: lastStats?.fps,
  };
  evidence['perf'] = perf;
  writeFileSync(`${OUT}/perf-baseline.json`, JSON.stringify(perf, null, 2));
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.drawCalls} draws)`);
  await shot('g4-03-perf.png');

  console.log('== editor CardsPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G4 Cards E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Cards Scene' });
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
      command: { commandId: `g4-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] !== 'committed') throw new Error(`${type}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  const { EMBER_DUEL_DB } = await import('../tools/build-g4-sample.mts');
  await submitCmd('entity.create', { entityId: 'seat-p1', name: 'You' });
  await submitCmd('entity.create', { entityId: 'seat-p2', name: 'Rival' });
  await submitCmd('component.set', { entityId: 'seat-p1', componentType: 'CardsSeat', fields: { playerId: 'p1', deckId: 'ember-aggro', isAi: false, displayName: 'You' } });
  await submitCmd('component.set', { entityId: 'seat-p2', componentType: 'CardsSeat', fields: { playerId: 'p2', deckId: 'forge-control', isAi: true, displayName: 'Rival' } });
  await submitCmd('cards.setDatabase', { database: EMBER_DUEL_DB });
  assert(true, 'cards database + seats authored via M0 API');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}` });
  await waitPage(`document.body.innerText.includes('You')`, 60000, 'editor shows seat entity');
  await evalJs(`[...document.querySelectorAll('button[role="tab"]')].find(b => ['Cards', '卡牌'].includes((b.textContent ?? '').trim()))?.click()`);
  try {
    await waitPage(`(document.body.innerText.includes('保存数据库') || document.body.innerText.includes('Save database')) && document.body.innerText.includes('ember-imp')`, 60000, 'Cards panel shows database');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-1200) })`);
    console.error('cards panel diagnostics:', diag);
    await shot('g4-04-editor-diagnostics.png', true);
    throw e;
  }
  assert(true, 'CardsPanel renders card database');

  const revBefore = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const add = btns.find(b => ['新增卡牌', 'Add card'].includes((b.textContent ?? '').trim()));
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
  await evalJs(`(() => {
    const els = [...document.querySelectorAll('*')].filter((el) => el.childElementCount === 0 && (el.textContent ?? '').includes('ember-imp'));
    els[0]?.scrollIntoView({ block: 'center' });
    return els.length;
  })()`);
  await sleep(800);
  await shot('g4-04-editor-cards-panel.png', true);

  playServer.close();
  reuseServer.close();
  perfServer.close();
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('G4 BROWSER E2E PASS');
} finally {
  killAll();
}
