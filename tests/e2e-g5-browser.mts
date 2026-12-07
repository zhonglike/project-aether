// G5 browser E2E (2.3.0 U5): exported player completes Harbor
// Loop and Dune Sprint in headless Chrome via the racing autoBot
// (settings.autoBot='racing', ?auto=1), settlement compared
// against a Node-side GameRuntime run of the same exported scene
// (same seeds): settlement legality + winner consistency + lap
// times within tolerance, with the cross-runtime raceHash
// comparison recorded verbatim (equal or not, with divergence
// magnitude — never faked). Mid-race + settlement screenshots,
// a 4-car frame-time perf baseline (SwiftShader, labeled — GPU
// performance NOT VERIFIED), and the editor RacingPanel authoring
// through M0 against a live backend (valid tuning edit commits,
// out-of-bounds edit is marked and blocked in the UI and
// rejected by the core, database save during an active race is
// rejected with RACE_ACTIVE shown in the panel).
//
// Run: CHROME=~/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome \
//   ./node_modules/.bin/tsx tests/e2e-g5-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';
import { deserializeScene, type RaceResult } from '../packages/engine-core/src/index.js';
import { GameRuntime, type InputFrame } from '../packages/runtime/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9355;
const DATA_DIR = path.resolve('.tmp/g5-browser-data');
const OUT = 'docs/evidence/g5';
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
  // Screenshot capture must never hang the run (captures stalled
  // intermittently in headless SwiftShader under load): bounded
  // attempts with timeout, recorded honestly if all fail.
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
  const root = path.resolve(`.tmp/g5-serve-${port}`);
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

// ---- Node-side reference run (same exported scene, same seeds) -------------

interface RefRun {
  steps: number;
  raceHash: string | null;
  winner: string;
  lapsRequired: number;
  results: RaceResult[];
}
const EMPTY_FRAME: InputFrame = { held: new Set(), pressed: new Set(), lookYaw: 0, lookPitch: 0 };
async function nodeReference(sampleDir: string): Promise<RefRun> {
  const raw = readFileSync(path.join(sampleDir, 'scenes', 'scene1.json'), 'utf8');
  const runtime = new GameRuntime();
  await runtime.load(deserializeScene(raw));
  let steps = 0;
  while (!runtime.racing!.isSettled && steps < 24000) {
    runtime.step(1 / 60, EMPTY_FRAME);
    await runtime.racingPump();
    steps++;
  }
  const st = runtime.racingState()!;
  if (!st.settled || !st.race?.results) throw new Error(`node reference for ${sampleDir} did not settle in ${steps} steps`);
  return {
    steps, raceHash: st.raceHash, winner: st.race.results[0]!.racerId,
    lapsRequired: st.race.lapsRequired, results: st.race.results,
  };
}

// ---- browser playthrough -----------------------------------------------------

interface RacingPlayerState {
  racing: {
    settled: boolean;
    raceHash: string | null;
    mirrorStep: number;
    race: {
      phase: string; step: number; lapsRequired: number;
      results: RaceResult[] | null;
      racers: { racerId: string; lap: number; finished: boolean }[];
    } | null;
    rejections: unknown[];
    errors: { message: string }[];
  } | null;
  racingView: { position: number; totalRacers: number; speedKmh: number; phase: string } | null;
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

const perfSamples: number[] = [];
let perfStats: RacingPlayerState['renderStats'] | null = null;

async function playthrough(
  port: number, label: string, shotPrefix: string, ref: RefRun, collectPerf: boolean,
): Promise<void> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=1` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().racing !== null`, 90000, `${label} racing hook`);
  await waitPage(`document.querySelector('#racing-ui') !== null`, 30000, `${label} racing HUD mounted`);
  assert(true, `${label}: racing HUD mounted in exported player`);
  let midShot = false;
  let countdownSeen = false;
  let final: RacingPlayerState | null = null;
  const t0 = Date.now();
  let perfNextAt = 0;
  for (;;) {
    const st = await evalJs<RacingPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const racing = st.racing!;
    if (!countdownSeen && racing.race?.phase === 'countdown') {
      const cd = await evalJs<{ display: string; text: string }>(`(() => { const el = document.querySelector('#racing-countdown'); return { display: el?.style.display ?? '', text: el?.textContent ?? '' }; })()`);
      if (cd.display === 'block' && /^[0-9]+$/.test(cd.text.trim())) countdownSeen = true;
    }
    if (collectPerf && racing.race?.phase === 'running' && racing.mirrorStep >= 900 && perfSamples.length < 40 && Date.now() >= perfNextAt) {
      perfSamples.push(st.renderStats.frameMs);
      perfStats = st.renderStats;
      perfNextAt = Date.now() + 250;
    }
    if (!midShot && racing.race?.phase === 'running' && racing.mirrorStep >= 900) {
      midShot = true;
      const speedText = await evalJs<string>(`document.querySelector('#racing-speed')?.textContent ?? ''`);
      const standingRows = await evalJs<number>(`document.querySelectorAll('#racing-standings .srow').length`);
      const arrowTransform = await evalJs<string>(`document.querySelector('#racing-arrow')?.style.transform ?? ''`);
      assert(/km\/h/.test(speedText), `${label}: HUD speed readout live (${speedText.trim()})`);
      assert(standingRows === ref.results.length, `${label}: HUD standings list shows ${standingRows} racers`);
      assert(/rotate\(/.test(arrowTransform), `${label}: next-checkpoint arrow rotated (${arrowTransform})`);
      await shot(`${shotPrefix}-race.png`);
    }
    if (racing.settled) break;
    if (Date.now() - t0 > 900000) {
      throw new Error(`${label} playthrough timeout; phase=${racing.race?.phase} step=${racing.mirrorStep} errors=${JSON.stringify(racing.errors)}`);
    }
    await sleep(400);
  }
  const racing = final!.racing!;
  const results = racing.race!.results!;
  const lapsRequired = racing.race!.lapsRequired;
  must(racing.settled, `${label}: race settled in exported player (${racing.mirrorStep} mirror steps)`);
  assert(countdownSeen, `${label}: countdown big-number HUD observed during countdown phase`);
  assert(midShot, `${label}: mid-race HUD observed while running`);
  assert(racing.rejections.length === 0, `${label}: zero core rejections in browser run`);
  assert(racing.errors.length === 0, `${label}: no racing session errors in browser run`);

  // Settlement legality (core invariants, checked on browser data).
  const positions = results.map((r) => r.position).sort((a, b) => a - b);
  assert(positions.every((p, i) => p === i + 1), `${label}: settlement positions contiguous 1..${results.length}`);
  let legal = true;
  for (const r of results) {
    if (r.finished) {
      if (r.lapTimesSteps.length !== lapsRequired) legal = false;
      if (r.bestLapSteps !== Math.min(...r.lapTimesSteps)) legal = false;
      if (r.totalSteps !== r.lapTimesSteps.reduce((a, b) => a + b, 0)) legal = false;
    }
  }
  assert(legal, `${label}: settlement legal (finishers have ${lapsRequired} laps, best=min, total=sum)`);
  assert(results[0]!.finished, `${label}: winner finished (${results[0]!.racerId})`);

  // Cross-runtime comparison vs the Node reference (same seeds).
  const hashEqual = racing.raceHash === ref.raceHash;
  const winnerSame = results[0]!.racerId === ref.winner;
  const refById = new Map(ref.results.map((r) => [r.racerId, r]));
  let maxLapDelta = 0;
  let maxTotalDelta = 0;
  const lapDeltas: Record<string, number[]> = {};
  for (const r of results) {
    const rr = refById.get(r.racerId)!;
    lapDeltas[r.racerId] = r.lapTimesSteps.map((v, i) => v - (rr.lapTimesSteps[i] ?? v));
    for (const d of lapDeltas[r.racerId]) maxLapDelta = Math.max(maxLapDelta, Math.abs(d));
    if (r.totalSteps !== null && rr.totalSteps !== null) maxTotalDelta = Math.max(maxTotalDelta, Math.abs(r.totalSteps - rr.totalSteps));
  }
  const winnerRef = refById.get(ref.winner)!;
  const winnerBrowser = results.find((r) => r.racerId === ref.winner)!;
  const winnerLapDeltas = winnerBrowser.lapTimesSteps.map((v, i) => v - winnerRef.lapTimesSteps[i]!);
  const winnerWithinTol = winnerLapDeltas.every((d, i) => Math.abs(d) <= Math.max(180, 0.08 * winnerRef.lapTimesSteps[i]!));
  assert(winnerSame, `${label}: browser winner matches Node reference (${results[0]!.racerId} vs ${ref.winner})`);
  assert(winnerWithinTol, `${label}: winner lap times within tolerance (deltas ${winnerLapDeltas.join(', ')} steps; tol max(180, 8%))`);
  console.log(`  ${label}: raceHash browser=${racing.raceHash} node=${ref.raceHash} equal=${hashEqual} maxLapDelta=${maxLapDelta} maxTotalDelta=${maxTotalDelta}`);

  await waitPage(`document.querySelector('#racing-results')?.style.display === 'block'`, 30000, `${label} settlement screen`);
  const resultRows = await evalJs<number>(`document.querySelectorAll('#racing-results table tr').length - 1`);
  assert(resultRows === results.length, `${label}: settlement screen lists ${resultRows} racers`);
  await sleep(600);
  await shot(`${shotPrefix}-results.png`);

  evidence[`${label}Playthrough`] = {
    browserSteps: racing.mirrorStep,
    nodeSteps: ref.steps,
    winner: results[0]!.racerId,
    nodeWinner: ref.winner,
    winnerSame,
    browserRaceHash: racing.raceHash,
    nodeRaceHash: ref.raceHash,
    crossRuntimeHashEqual: hashEqual,
    lapDeltasSteps: lapDeltas,
    maxAbsLapDeltaSteps: maxLapDelta,
    maxAbsTotalDeltaSteps: maxTotalDelta,
    winnerLapDeltasSteps: winnerLapDeltas,
    results,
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

async function setNumberInput(selector: string, value: string): Promise<void> {
  // Verify the committed value and retry: a React re-render
  // between select() and insertText can drop the selection and
  // append instead of replacing (observed once: save stayed
  // disabled because the draft value was garbage).
  for (let attempt = 1; attempt <= 3; attempt++) {
    await evalJs(`(() => { const el = document.querySelector('${selector}'); el.focus(); el.select(); return el.value; })()`);
    await send('Input.insertText', { text: value });
    await evalJs(`document.activeElement?.blur()`);
    await sleep(400);
    const got = await evalJs<string>(`document.querySelector('${selector}')?.value ?? ''`);
    if (got === value) return;
    console.error(`  setNumberInput attempt ${attempt}: wanted ${value}, got ${got}; retrying`);
  }
  throw new Error(`setNumberInput ${selector} did not commit ${value}`);
}

async function waitSaveEnabled(): Promise<void> {
  await waitPage(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => ['保存数据库', 'Save database'].includes((x.textContent ?? '').trim()));
    return b ? !b.disabled : false;
  })()`, 15000, 'save database enabled');
}

let harborServer: ReturnType<typeof createServer> | null = null;
let duneServer: ReturnType<typeof createServer> | null = null;
try {
  console.log('== node reference runs (same exported scenes, same seeds) ==');
  const harborRef = await nodeReference('samples/g5-racing/play');
  console.log(`  harbor node: steps=${harborRef.steps} winner=${harborRef.winner} hash=${harborRef.raceHash}`);
  const duneRef = await nodeReference('samples/g5-racing/reuse');
  console.log(`  dune node: steps=${duneRef.steps} winner=${duneRef.winner} hash=${duneRef.raceHash}`);

  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 300000 });
  harborServer = await serveMerged('samples/g5-racing/play', 4195);
  duneServer = await serveMerged('samples/g5-racing/reuse', 4196);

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

  console.log('== player playthrough: Harbor Loop (?auto=1, racing autoBot) ==');
  await playthrough(4195, 'harbor', 'g5-01-harbor', harborRef, true);

  console.log('== player playthrough: Dune Sprint reuse (?auto=1) ==');
  await playthrough(4196, 'dune', 'g5-02-dune', duneRef, false);

  console.log('== perf baseline: Harbor 4-car race frame times (SwiftShader) ==');
  must(perfSamples.length >= 20, `perf samples collected during Harbor race (${perfSamples.length})`);
  const sorted = [...perfSamples].sort((a, b) => a - b);
  const avg = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  const perf = {
    renderer: 'SwiftShader (software WebGL2, headless Chrome) — GPU NOT VERIFIED; software-render baseline, not a performance pass',
    scene: 'Harbor Loop: 4 cars racing (player + 3 AI), 321-entity track scene',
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

  console.log('== editor RacingPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G5 Racing E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Racing Scene' });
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
      command: { commandId: `g5-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] === 'committed') revision = r['revision'] as number;
    return r;
  };
  const { HARBOR_DB } = await import('../tools/build-g5-sample.mts');
  await submitCmd('entity.create', { entityId: 'entry-you', name: 'You' });
  await submitCmd('entity.create', { entityId: 'entry-ai-vex', name: 'Vex' });
  await submitCmd('component.set', { entityId: 'entry-you', componentType: 'RacingEntry', fields: { racerId: 'you', vehicleId: 'harbor-balanced', isAi: false, displayName: 'You' } });
  await submitCmd('component.set', { entityId: 'entry-ai-vex', componentType: 'RacingEntry', fields: { racerId: 'ai-vex', vehicleId: 'harbor-speed', isAi: true, displayName: 'Vex' } });
  await submitCmd('racing.setDatabase', { database: HARBOR_DB });
  assert(true, 'racing database + entries authored via M0 API');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=racing` });
  // Two-stage wait (cold vite + backend scene open can exceed a
  // single 60 s window): hierarchy first, then the panel.
  await waitPage(`document.body.innerText.includes('You')`, 120000, 'editor shows racer entity');
  try {
    await waitPage(`document.querySelector('[data-testid="racing-panel"]') !== null && document.body.innerText.includes('harbor-loop')`, 120000, 'RacingPanel shows track list');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-1500) })`);
    console.error('racing panel diagnostics:', diag);
    await shot('g5-05-editor-diagnostics.png', true);
    throw e;
  }
  assert(true, 'RacingPanel renders racing database (track list with harbor-loop)');

  // Switch to the Vehicles section and edit harbor-balanced engineForce 3000 -> 3500.
  must(await clickButtonByText(['车辆', 'Vehicles']), 'vehicles section button clicked');
  await waitPage(`document.querySelector('[data-tuning-field="engineForce"] input') !== null`, 30000, 'tuning inputs visible');
  await evalJs(`(() => {
    const sel = document.querySelector('select[aria-label="车辆"], select[aria-label="Vehicle"]');
    if (sel) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'harbor-balanced');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return sel?.value ?? null;
  })()`);
  await sleep(400);
  const revBefore = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  await setNumberInput('[data-tuning-field="engineForce"] input', '3500');
  await waitSaveEnabled();
  must(await clickButtonByText(['保存数据库', 'Save database']), 'save database button clicked');
  let revAfter = revBefore;
  for (let i = 0; i < 25 && revAfter <= revBefore; i++) {
    await sleep(700);
    revAfter = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  assert(revAfter > revBefore, `panel tuning edit committed via M0 (revision ${revBefore} -> ${revAfter})`);
  const stateAfterSave = await api('GET', `/api/scenes/${sceneId}/state`);
  const mirrorDb = ((stateAfterSave['state'] as Record<string, unknown>)['settings'] as Record<string, unknown>)['racing'] as { database: { vehicles: { id: string; tuning: { engineForce: number } }[] } };
  const mirrorForce = mirrorDb.database.vehicles.find((v) => v.id === 'harbor-balanced')!.tuning.engineForce;
  assert(mirrorForce === 3500, `mirror tuning updated after panel save (engineForce=${mirrorForce})`);
  await waitPage(`document.querySelector('[data-tuning-field="engineForce"] input')?.value === '3500'`, 15000, 'panel input shows committed value');

  // Out-of-bounds: marked red in the UI, save blocked; the core
  // rejects the same database when submitted through M0 directly.
  await setNumberInput('[data-tuning-field="engineForce"] input', '99999');
  await waitPage(`document.querySelector('[data-tuning-field="engineForce"][data-invalid="true"]') !== null`, 15000, 'out-of-bounds field marked invalid');
  assert(true, 'out-of-bounds engineForce marked red (data-invalid) in panel');
  const saveDisabled = await evalJs<boolean>(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => ['保存数据库', 'Save database'].includes((x.textContent ?? '').trim()));
    return b ? b.disabled : false;
  })()`);
  assert(saveDisabled, 'save blocked while tuning is out of bounds (not submitted)');
  const dbErrorsText = await evalJs<string>(`document.querySelector('[data-testid="racing-db-errors"]')?.textContent ?? ''`);
  assert(/engineForce/.test(dbErrorsText), `panel shows validation error naming the field (${dbErrorsText.trim().slice(0, 120)})`);
  const invalidDb = structuredClone(HARBOR_DB) as typeof HARBOR_DB;
  invalidDb.vehicles[0]!.tuning.engineForce = 99999;
  // The panel save advanced the revision outside submitCmd's
  // tracking; resync so the core reaches tuning validation
  // instead of rejecting on a stale baseRevision conflict.
  revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? revision;
  const coreReject = await submitCmd('racing.setDatabase', { database: invalidDb });
  assert(coreReject['status'] !== 'committed' && /engineForce/.test(String(coreReject['message'] ?? '')),
    `core rejects out-of-bounds database via M0 (${String(coreReject['message'] ?? '').slice(0, 160)})`);
  const revAfterReject = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  assert(revAfterReject === revAfter, `rejected submissions left revision unchanged (${revAfterReject})`);

  // Start a race from the panel, then prove a database save
  // during the active race is rejected by the core and the panel
  // shows the core error verbatim.
  must(await clickButtonByText(['还原', 'Revert']), 'revert button clicked (clears invalid draft)');
  await sleep(500);
  must(await clickButtonByText(['开始比赛', 'Start race']), 'start race button clicked');
  let revRace = revAfterReject;
  for (let i = 0; i < 25 && revRace <= revAfterReject; i++) {
    await sleep(700);
    revRace = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  }
  assert(revRace > revAfterReject, `panel startRace committed via M0 (revision ${revAfterReject} -> ${revRace})`);
  const stateRace = await api('GET', `/api/scenes/${sceneId}/state`);
  const raceWorld = ((stateRace['state'] as Record<string, unknown>)['settings'] as Record<string, unknown>)['racing'] as { race: { phase: string; trackId: string } | null };
  assert(raceWorld.race?.trackId === 'harbor-loop', `race started on harbor-loop (phase ${raceWorld.race?.phase})`);
  await setNumberInput('[data-tuning-field="engineForce"] input', '3600');
  await waitSaveEnabled();
  must(await clickButtonByText(['保存数据库', 'Save database']), 'save during active race clicked');
  await waitPage(`(document.querySelector('[data-testid="racing-error"]')?.textContent ?? '').includes('RACE_ACTIVE')`, 20000, 'panel shows RACE_ACTIVE core error');
  assert(true, 'panel shows core rejection verbatim (RACING_RACE_ACTIVE) for save during active race');
  const revFinal = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  assert(revFinal === revRace, `active-race save rejection left revision unchanged (${revFinal})`);

  evidence['editor'] = {
    revisionBefore: revBefore, revisionAfterSave: revAfter, mirrorEngineForce: mirrorForce,
    coreRejectMessage: String(coreReject['message'] ?? ''),
    revisionAfterStartRace: revRace, revisionFinal: revFinal,
    racePhase: raceWorld.race?.phase,
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
  await evalJs(`document.querySelector('[data-testid="racing-panel"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(800);
  await shot('g5-03-editor-racing-panel.png', true);

  evidence['failures'] = failures;
  writeFileSync(`${OUT}/e2e-g5-browser.json`, JSON.stringify(evidence, null, 2));
  if (failures.length > 0) {
    console.error(`G5 BROWSER E2E FAIL (${failures.length}): ${failures.join(' | ')}`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
    console.log('G5 BROWSER E2E PASS');
  }
} finally {
  harborServer?.close();
  duneServer?.close();
  killAll();
  // Open CDP sockets / server handles must not keep the process
  // alive after a failure path.
  setTimeout(() => process.exit(process.exitCode ?? 1), 1500).unref();
}
