// G8 browser E2E (2.3.0 U5, RTS-18): exported player completes
// Ember Defense and Frost Line in headless Chrome via the RTS
// autoBot (settings.autoBot='rts', ?auto=1), settlement compared
// against a Node-side GameRuntime run of the same exported
// scene: outcome + final gold/base HP equal and matchHash
// byte-identical (the RTS simulation is deterministic — no
// physics tolerance involved). Mid-match + settlement
// screenshots, a SwiftShader frame-time baseline (labeled — GPU
// performance NOT VERIFIED), and the editor RtsPanel authoring
// through M0 against a live backend (panel build commits with
// revision evidence, a would-block placement is refused with
// RTS_PATH_WOULD_BLOCK in the panel preview and by the core,
// and a database reset during an active wave is rejected with
// RTS_MATCH_ACTIVE shown verbatim in the panel).
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g8-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';
import { deserializeScene, findPathToBase, type RtsDatabase } from '../packages/engine-core/src/index.js';
import { GameRuntime, type InputFrame } from '../packages/runtime/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9356;
const DATA_DIR = path.resolve('.tmp/g8-browser-data');
const OUT = 'docs/evidence/g8';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (SwiftShader headless Chrome; GPU NOT VERIFIED)',
  checks: [] as string[],
};
const failures: string[] = [];
function assert(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ok: ${msg}`);
    (evidence['checks'] as string[]).push(msg);
  } else {
    console.error(`  FAIL: ${msg}`);
    failures.push(msg);
    (evidence['checks'] as string[]).push(`FAIL: ${msg}`);
  }
}
function must(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  assert(cond, msg);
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
  for (let attempt = 1; attempt <= 3; attempt++) {
    const capture = send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
    const r = await Promise.race([capture, sleep(30000).then(() => null)]);
    if (r) {
      const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
      writeFileSync(`${OUT}/${name}`, Buffer.from(data, 'base64'));
      console.log(`  shot: ${OUT}/${name}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
      return;
    }
    console.error(`  shot attempt ${attempt} TIMEOUT: ${name}`);
    await sleep(3000);
  }
  (evidence['checks'] as string[]).push(`FAIL: screenshot failed after 3 attempts: ${name}`);
  failures.push(`screenshot failed: ${name}`);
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
  const root = path.resolve(`.tmp/g8-serve-${port}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(path.resolve('apps/player/dist'), root, { recursive: true });
  cpSync(path.resolve(sampleDir, 'scenes'), path.join(root, 'scenes'), { recursive: true });
  const assetsDir = path.resolve(sampleDir, 'assets');
  if (existsSync(assetsDir)) cpSync(assetsDir, path.join(root, 'assets'), { recursive: true });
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

// ---- Node-side reference run (same exported scene, same bot plan) -----------

interface RefRun {
  outcome: string;
  matchHash: string;
  gold: number;
  baseHp: number;
  botSteps: number;
  startGold: number;
  settlement: Record<string, unknown> | null;
}
const EMPTY_FRAME: InputFrame = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
async function nodeReference(sampleDir: string): Promise<RefRun> {
  const raw = readFileSync(path.join(sampleDir, 'scenes', 'scene1.json'), 'utf8');
  const scene = deserializeScene(raw);
  const anchor = Object.values(scene.entities).find((e) => e.components['RtsMatch']);
  const db = (anchor!.components['RtsMatch'] as { database: RtsDatabase }).database;
  const runtime = new GameRuntime();
  await runtime.load(scene);
  const t0 = Date.now();
  let n = 0;
  while (runtime.rts!.phase !== 'won' && runtime.rts!.phase !== 'lost' && n < 40000) {
    runtime.step(1 / 60, EMPTY_FRAME);
    await new Promise((r) => setTimeout(r, 0));
    n++;
    if (Date.now() - t0 > 600000) throw new Error(`node reference for ${sampleDir} timed out at phase ${runtime.rts!.phase}`);
  }
  const st = runtime.rtsState()!;
  if (!st.bot) throw new Error(`node reference for ${sampleDir} finished without a bot result`);
  return {
    outcome: st.phase,
    matchHash: st.matchHash,
    gold: st.gold,
    baseHp: st.baseHp,
    botSteps: st.bot.steps,
    startGold: db.economy.startGold,
    settlement: runtime.rtsHudView()?.settlement as unknown as Record<string, unknown> | null,
  };
}

// ---- browser playthrough -----------------------------------------------------

interface RtsPlayerState {
  rts: {
    phase: string;
    matchHash: string;
    gold: number;
    baseHp: number;
    waveIndex: number;
    aliveEnemies: number;
    step: number;
    rejections: { code: string; message: string }[];
    bot: { outcome: string; steps: number; failures: unknown[] } | null;
    botRunning: boolean;
  } | null;
  rtsView: {
    towerMenu: { defId: string }[];
    towers: { instanceId: string }[];
    enemies: { state: string }[];
    settlement: {
      outcome: string; kills: number; leaks: number;
      killRewards: number | null; waveBonuses: number | null;
      buildSpend: number | null; upgradeSpend: number | null;
      sellRefunds: number | null; finalGold: number;
    } | null;
  } | null;
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

const perfSamples: number[] = [];
let perfStats: RtsPlayerState['renderStats'] | null = null;

async function playthrough(
  port: number, label: string, shotPrefix: string, ref: RefRun, collectPerf: boolean,
): Promise<void> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=1` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().rts !== null`, 90000, `${label} rts hook`);
  await waitPage(`document.querySelector('#rts-ui') !== null`, 30000, `${label} rts HUD mounted`);
  assert(true, `${label}: RTS HUD mounted in exported player`);
  let midShot = false;
  let final: RtsPlayerState | null = null;
  const t0 = Date.now();
  let perfNextAt = 0;
  for (;;) {
    const st = await evalJs<RtsPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const rts = st.rts!;
    // Ember's towers kill fast, so alive>=3 windows are brief;
    // alive>=1 during a wave is the reliable mid-match signal.
    if (collectPerf && rts.phase === 'wave' && rts.aliveEnemies >= 1 && perfSamples.length < 40 && Date.now() >= perfNextAt) {
      perfSamples.push(st.renderStats.frameMs);
      perfStats = st.renderStats;
      perfNextAt = Date.now() + 250;
    }
    if (!midShot && rts.phase === 'wave' && rts.aliveEnemies >= 1 && (st.rtsView?.towers.length ?? 0) >= 1) {
      midShot = true;
      const goldText = await evalJs<string>(`document.querySelector('#rts-gold')?.textContent ?? ''`);
      const waveText = await evalJs<string>(`document.querySelector('#rts-wave')?.textContent ?? ''`);
      const menuButtons = await evalJs<number>(`document.querySelectorAll('.rts-tower-btn').length`);
      const boardOk = await evalJs<boolean>(`document.querySelector('#rts-board') !== null`);
      const startDisabled = await evalJs<boolean>(`document.querySelector('#rts-start-wave')?.disabled ?? false`);
      assert(/[0-9]/.test(goldText), `${label}: HUD gold readout live (${goldText.trim()})`);
      assert(waveText.length > 0, `${label}: HUD wave readout live (${waveText.trim()})`);
      assert(menuButtons === (st.rtsView?.towerMenu.length ?? -1), `${label}: HUD tower menu shows ${menuButtons} tower kinds`);
      assert(boardOk, `${label}: HUD placement board rendered`);
      assert(startDisabled, `${label}: start-wave button disabled during wave`);
      assert(st.renderStats.drawCalls >= 25, `${label}: 3D scene draws towers/enemies (${st.renderStats.drawCalls} draws)`);
      await shot(`${shotPrefix}-match.png`);
    }
    if (rts.phase === 'won' || rts.phase === 'lost') break;
    if (Date.now() - t0 > 900000) {
      throw new Error(`${label} playthrough timeout; phase=${rts.phase} step=${rts.step} botRunning=${rts.botRunning}`);
    }
    await sleep(250);
  }
  const rts = final!.rts!;
  must(rts.phase === 'won' || rts.phase === 'lost', `${label}: match reached terminal phase ${rts.phase} in exported player`);
  assert(midShot, `${label}: mid-match HUD observed during a wave`);
  assert(rts.rejections.length === 0, `${label}: zero core rejections in browser run`);
  assert(rts.bot !== null && rts.bot.failures.length === 0, `${label}: autoBot completed with zero action failures`);

  // Cross-runtime determinism: outcome, economy and matchHash
  // must be byte-identical to the Node reference.
  assert(rts.phase === ref.outcome, `${label}: browser outcome matches Node (${rts.phase} vs ${ref.outcome})`);
  assert(rts.matchHash === ref.matchHash, `${label}: matchHash byte-identical browser vs Node (${rts.matchHash})`);
  assert(rts.gold === ref.gold && rts.baseHp === ref.baseHp,
    `${label}: final gold/baseHp match Node (gold ${rts.gold}, baseHp ${rts.baseHp})`);
  assert(rts.bot!.steps === ref.botSteps, `${label}: bot step count identical (${rts.bot!.steps})`);

  await waitPage(`document.querySelector('#rts-settlement')?.style.display === 'block'`, 30000, `${label} settlement screen`);
  const settlement = final!.rtsView!.settlement!;
  must(settlement !== null, `${label}: settlement view present`);
  const ledger = ref.startGold + (settlement.killRewards ?? 0) + (settlement.waveBonuses ?? 0)
    - (settlement.buildSpend ?? 0) - (settlement.upgradeSpend ?? 0) + (settlement.sellRefunds ?? 0);
  assert(ledger === settlement.finalGold,
    `${label}: settlement ledger recomputes (start ${ref.startGold} + rewards - spend = ${ledger} = final ${settlement.finalGold})`);
  const settlementText = await evalJs<string>(`document.querySelector('#rts-settlement')?.textContent ?? ''`);
  assert(settlementText.includes(String(settlement.finalGold)), `${label}: settlement screen shows final gold ${settlement.finalGold}`);
  await sleep(600);
  await shot(`${shotPrefix}-settlement.png`);

  evidence[`${label}Playthrough`] = {
    outcome: rts.phase,
    nodeOutcome: ref.outcome,
    browserMatchHash: rts.matchHash,
    nodeMatchHash: ref.matchHash,
    matchHashEqual: rts.matchHash === ref.matchHash,
    gold: rts.gold,
    baseHp: rts.baseHp,
    botSteps: rts.bot!.steps,
    settlement,
    elapsedMs: Date.now() - t0,
  };
}

// ---- editor helpers -----------------------------------------------------------

async function clickButtonByText(texts: string[]): Promise<boolean> {
  return evalJs<boolean>(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find((x) => ${JSON.stringify(texts)}.includes((x.textContent ?? '').trim()));
    if (b) { b.click(); return true; }
    return false;
  })()`);
}

/** Find a small set of cells whose joint occupation blocks every
 *  spawn->base route, with the last cell alone being the blocker
 *  (prefix stays routable). Depth-first over successive routes:
 *  sealing one corridor reroutes through the other, so the
 *  search follows rerouted paths instead of only the initial
 *  route's cells. Deterministic (route order). */
function findBlockingSet(db: RtsDatabase, standing: ReadonlySet<number>, maxSize = 5): number[] | null {
  const buildable = (c: number): boolean =>
    !db.map.blockedCells.includes(c) && !db.map.spawnCells.includes(c)
    && !db.map.baseCells.includes(c) && !standing.has(c);
  const blocks = (extra: ReadonlySet<number>): boolean =>
    db.map.spawnCells.some((s) => !findPathToBase(db, s, extra).ok);
  const search = (extra: Set<number>, depth: number): number[] | null => {
    if (depth === 0) return null;
    const route = findPathToBase(db, db.map.spawnCells[0]!, extra);
    if (!route.ok) return [];
    for (const c of route.cells) {
      if (!buildable(c) || extra.has(c)) continue;
      const next = new Set(extra);
      next.add(c);
      if (blocks(next)) return [c];
      const rest = search(next, depth - 1);
      if (rest) return [c, ...rest];
    }
    return null;
  };
  return search(new Set(standing), maxSize);
}

let emberServer: ReturnType<typeof createServer> | null = null;
let frostServer: ReturnType<typeof createServer> | null = null;
try {
  console.log('== node reference runs (same exported scenes, same bot plans) ==');
  const emberRef = await nodeReference('samples/g8-rts/ember-defense');
  console.log(`  ember node: outcome=${emberRef.outcome} botSteps=${emberRef.botSteps} hash=${emberRef.matchHash}`);
  const frostRef = await nodeReference('samples/g8-rts/frost-line');
  console.log(`  frost node: outcome=${frostRef.outcome} botSteps=${frostRef.botSteps} hash=${frostRef.matchHash}`);

  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 300000 });
  emberServer = await serveMerged('samples/g8-rts/ember-defense', 4197);
  frostServer = await serveMerged('samples/g8-rts/frost-line', 4198);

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

  console.log('== player playthrough: Ember Defense (?auto=1, RTS autoBot) ==');
  await playthrough(4197, 'ember', 'g8-01-ember', emberRef, true);

  console.log('== player playthrough: Frost Line reuse (?auto=1) ==');
  await playthrough(4198, 'frost', 'g8-02-frost', frostRef, false);

  console.log('== perf baseline: Ember mid-wave frame times (SwiftShader) ==');
  must(perfSamples.length >= 20, `perf samples collected during Ember waves (${perfSamples.length})`);
  const sorted = [...perfSamples].sort((a, b) => a - b);
  const avg = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  const perf = {
    renderer: 'SwiftShader (software WebGL2, headless Chrome) — GPU NOT VERIFIED; software-render baseline, not a performance pass',
    scene: 'Ember Defense: wave in progress with towers standing and enemies alive (33-entity sample scene + render-synced units)',
    samples: sorted.length,
    frameMsAvg: Number(avg.toFixed(2)),
    frameMsP95: Number(p95.toFixed(2)),
    drawCalls: perfStats?.drawCalls,
    triangles: perfStats?.triangles,
    fps: perfStats?.fps,
  };
  evidence['perf'] = perf;
  writeFileSync(`${OUT}/perf-baseline.json`, JSON.stringify(perf, null, 2));
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.drawCalls} draws)`);

  console.log('== editor RtsPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G8 RTS E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'RTS Scene' });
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
  const submitCmd = async (type: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g8-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] === 'committed') revision = r['revision'] as number;
    return r;
  };
  const { EMBER_DB, EMBER_BOT_PLAN } = await import('../tools/build-g8-sample.mts');
  const setDb = await submitCmd('rts.setDatabase', { entityId: 'rts-match', database: EMBER_DB });
  must(setDb['status'] === 'committed', `ember database authored via M0 API (${String(setDb['message'] ?? setDb['status'])})`);

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=rts` });
  await waitPage(`document.body.innerText.includes('RTS Match')`, 120000, 'editor shows RTS Match entity');
  try {
    await waitPage(`document.querySelector('[data-testid="rts-panel"]') !== null && document.body.innerText.includes('ember-arrow')`, 120000, 'RtsPanel shows tower definitions');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-1500) })`);
    console.error('rts panel diagnostics:', diag);
    await shot('g8-05-editor-diagnostics.png', true);
    throw e;
  }
  assert(true, 'RtsPanel renders RTS database (tower definitions with ember-arrow)');

  // Build one tower through the panel: click the bot plan's
  // first build cell on the panel grid, verify the preview is
  // legal, click Build, and prove the M0 revision advanced.
  const firstBuild = EMBER_BOT_PLAN.buildOrder[0]!;
  const revBefore = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  await evalJs(`document.querySelector('[data-testid="rts-grid"] [data-cell="${firstBuild.cell}"]')?.click()`);
  await waitPage(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => ['建造', 'Build'].includes((x.textContent ?? '').trim()));
    return b ? !b.disabled : false;
  })()`, 15000, 'panel build button enabled for legal cell');
  const previewText = await evalJs<string>(`document.querySelector('[data-testid="rts-preview"]')?.textContent ?? ''`);
  assert(!/RTS_/.test(previewText), `panel preview marks bot cell ${firstBuild.cell} legal (${previewText.trim()})`);
  must(await clickButtonByText(['建造', 'Build']), 'panel build button clicked');
  let revAfterBuild = revBefore;
  for (let i = 0; i < 25 && revAfterBuild <= revBefore; i++) {
    await sleep(700);
    revAfterBuild = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  assert(revAfterBuild > revBefore, `panel tower build committed via M0 (revision ${revBefore} -> ${revAfterBuild})`);
  revision = revAfterBuild;
  const stateAfterBuild = await api('GET', `/api/scenes/${sceneId}/state`);
  const anchorAfterBuild = ((stateAfterBuild['state'] as Record<string, unknown>)['entities'] as Record<string, Record<string, unknown>>)['rts-match']!;
  const matchAfterBuild = (anchorAfterBuild['components'] as Record<string, Record<string, unknown>>)['RtsMatch']!['match'] as { towers: { cell: number }[]; gold: number; step: number };
  assert(matchAfterBuild.towers.length === 1 && matchAfterBuild.towers[0]!.cell === firstBuild.cell,
    `mirror match holds the panel-built tower at cell ${firstBuild.cell}`);
  const arrowCost = EMBER_DB.towers.find((x) => x.id === firstBuild.defId)!.cost;
  assert(matchAfterBuild.gold === EMBER_DB.economy.startGold - arrowCost,
    `build settlement deducted exactly the tower cost (gold ${matchAfterBuild.gold})`);

  // Would-block placement: narrow the corridors via API builds
  // until one cell remains whose occupation cuts the route,
  // then prove the panel preview refuses it by name and the
  // core rejects the same build verbatim with zero change.
  const standing = new Set(matchAfterBuild.towers.map((tw) => tw.cell));
  const blockingSet = findBlockingSet(EMBER_DB, standing);
  must(blockingSet !== null, 'found a would-block cell set on the ember map');
  const blockCell = blockingSet![blockingSet!.length - 1]!;
  let buildSeq = 0;
  for (const cell of blockingSet!.slice(0, -1)) {
    const r = await submitCmd('rts.buildTower', {
      entityId: 'rts-match', defId: 'ember-arrow', cell,
      settlementId: `g8-browser-narrow-${++buildSeq}`, step: matchAfterBuild.step,
    });
    must(r['status'] === 'committed', `corridor-narrowing build at cell ${cell} committed`);
  }
  const revBeforeBlock = revision;
  await evalJs(`document.querySelector('[data-testid="rts-grid"] [data-cell="${blockCell}"]')?.click()`);
  await waitPage(`(document.querySelector('[data-testid="rts-preview"]')?.textContent ?? '').includes('RTS_PATH_WOULD_BLOCK')`, 20000, 'panel preview shows RTS_PATH_WOULD_BLOCK');
  assert(true, `panel preview refuses would-block cell ${blockCell} with RTS_PATH_WOULD_BLOCK verbatim`);
  const buildDisabled = await evalJs<boolean>(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => ['建造', 'Build'].includes((x.textContent ?? '').trim()));
    return b ? b.disabled : false;
  })()`);
  assert(buildDisabled, 'panel build button disabled for the would-block placement (not submitted)');
  const blockReject = await submitCmd('rts.buildTower', {
    entityId: 'rts-match', defId: 'ember-arrow', cell: blockCell,
    settlementId: 'g8-browser-block-attempt', step: matchAfterBuild.step,
  });
  assert(blockReject['status'] !== 'committed' && String(blockReject['message'] ?? '').includes('RTS_PATH_WOULD_BLOCK'),
    `core rejects would-block build via M0 (${String(blockReject['message'] ?? '').slice(0, 160)})`);
  const revAfterBlock = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  assert(revAfterBlock === revBeforeBlock, `would-block rejection left revision unchanged (${revAfterBlock})`);

  // Start a wave from the panel, then prove a database reset
  // during the active wave is rejected by the core and the
  // panel shows the core error verbatim.
  must(await clickButtonByText(['开始波次', 'Start wave']), 'panel start-wave button clicked');
  let revWave = revAfterBlock;
  for (let i = 0; i < 25 && revWave <= revAfterBlock; i++) {
    await sleep(700);
    revWave = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  assert(revWave > revAfterBlock, `panel startWave committed via M0 (revision ${revAfterBlock} -> ${revWave})`);
  const stateWave = await api('GET', `/api/scenes/${sceneId}/state`);
  const anchorWave = ((stateWave['state'] as Record<string, unknown>)['entities'] as Record<string, Record<string, unknown>>)['rts-match']!;
  const matchWave = (anchorWave['components'] as Record<string, Record<string, unknown>>)['RtsMatch']!['match'] as { phase: string };
  assert(matchWave.phase === 'wave', `match entered wave phase (phase ${matchWave.phase})`);
  must(await clickButtonByText(['重置比赛（setDatabase）', 'Reset match (setDatabase)']), 'panel reset-database button clicked');
  await waitPage(`(document.querySelector('[data-testid="rts-error"]')?.textContent ?? '').includes('RTS_MATCH_ACTIVE')`, 20000, 'panel shows RTS_MATCH_ACTIVE core error');
  assert(true, 'panel shows core rejection verbatim (RTS_MATCH_ACTIVE) for reset during active wave');
  const revFinal = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  assert(revFinal === revWave, `active-wave reset rejection left revision unchanged (${revFinal})`);

  evidence['editor'] = {
    revisionBefore: revBefore,
    revisionAfterPanelBuild: revAfterBuild,
    panelBuildCell: firstBuild.cell,
    blockingSet,
    blockCell,
    blockRejectMessage: String(blockReject['message'] ?? ''),
    revisionAfterStartWave: revWave,
    revisionFinal: revFinal,
    phase: matchWave.phase,
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
  await evalJs(`document.querySelector('[data-testid="rts-panel"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(800);
  await shot('g8-03-editor-rts-panel.png', true);

  evidence['failures'] = failures;
  writeFileSync(`${OUT}/e2e-g8-browser.json`, JSON.stringify(evidence, null, 2));
  if (failures.length > 0) {
    console.error(`G8 BROWSER E2E FAIL (${failures.length}): ${failures.join(' | ')}`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
    console.log('G8 BROWSER E2E PASS');
  }
} finally {
  emberServer?.close();
  frostServer?.close();
  killAll();
  setTimeout(() => process.exit(process.exitCode ?? 1), 1500).unref();
}
