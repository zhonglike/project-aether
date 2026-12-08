// G10 browser E2E (2.3.0 U5, RHY-17): exported player
// completes Ember Beat and Frost Waltz in headless Chrome via
// the rhythm autoBot (settings.autoBot='rhythm', ?auto=1);
// settlement judgement hash / score / counts / grade compared
// verbatim against a Node-side GameRuntime run of the same
// exported scene (cross-runtime determinism: browser judgement
// hash == Node judgement hash). Mid-play + settlement
// screenshots. Editor RhythmPanel authoring through M0
// against a live backend: panel mounts with both sample
// charts, a grid click adds a note and Save commits it
// (revision + API state evidence), and an invalid timing
// draft is marked with the save blocked.
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g10-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import * as path from 'node:path';
import { deserializeScene } from '../packages/engine-core/src/index.js';
import { GameRuntime, EMPTY_INPUT, FIXED_DT } from '../packages/runtime/src/index.js';
import { rhythmSampleDatabase } from '../packages/rhythm/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9358;
const DATA_DIR = path.resolve('.tmp/g10-browser-data');
const OUT = 'docs/evidence/g10';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (SwiftShader headless Chrome; GPU NOT VERIFIED)',
  checks: [] as string[],
  playShots: {} as Record<string, unknown>,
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
const eventWaiters = new Map<string, () => void>();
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
async function shot(name: string, fullPage = false, outDir: string = OUT): Promise<number> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const capture = send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
    const r = await Promise.race([capture, sleep(30000).then(() => null)]);
    if (r) {
      const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
      const buf = Buffer.from(data, 'base64');
      writeFileSync(`${outDir}/${name}`, buf);
      console.log(`  shot: ${outDir}/${name}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
      return buf.length;
    }
    console.error(`  shot attempt ${attempt} TIMEOUT: ${name}`);
    await sleep(3000);
  }
  (evidence['checks'] as string[]).push(`FAIL: screenshot failed after 3 attempts: ${name}`);
  failures.push(`screenshot failed: ${name}`);
  return 0;
}
function waitEvent(method: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { eventWaiters.delete(method); resolve(false); }, timeoutMs);
    eventWaiters.set(method, () => { clearTimeout(timer); resolve(true); });
  });
}
async function freezeShot(name: string, outDir: string): Promise<number> {
  await send('Debugger.pause');
  const paused = await waitEvent('Debugger.paused', 10000);
  try {
    return await shot(name, false, outDir);
  } finally {
    if (paused) await send('Debugger.resume');
  }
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
  const root = path.resolve(`.tmp/g10-serve-${port}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(path.resolve('apps/player/dist'), root, { recursive: true });
  cpSync(path.resolve(sampleDir, 'scenes'), path.join(root, 'scenes'), { recursive: true });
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

// ---- Node-side reference run ---------------------------------------------------

interface RefRun {
  chartId: string;
  cleared: boolean;
  grade: string | null;
  score: number;
  maxCombo: number;
  judgementHash: string | null;
  playHash: string | null;
  counts: { perfect: number; great: number; good: number; miss: number } | null;
  settlementId: string | null;
}
async function nodeReference(sampleDir: string): Promise<RefRun> {
  const raw = readFileSync(path.join(sampleDir, 'scenes', 'scene1.json'), 'utf8');
  const scene = deserializeScene(raw);
  const runtime = new GameRuntime();
  await runtime.load(scene);
  const t0 = Date.now();
  let n = 0;
  while (!runtime.rhythmState()?.bot && n < 20000) {
    runtime.step(FIXED_DT, EMPTY_INPUT);
    await runtime.rhythmPump();
    n++;
    if (Date.now() - t0 > 300000) throw new Error(`node reference for ${sampleDir} timed out`);
  }
  const st = runtime.rhythmState()!;
  if (!st.bot) throw new Error(`node reference for ${sampleDir} produced no bot result`);
  const ref: RefRun = {
    chartId: st.bot.chartId,
    cleared: st.bot.cleared,
    grade: st.bot.grade,
    score: st.bot.score,
    maxCombo: st.bot.maxCombo,
    judgementHash: st.bot.judgementHash,
    playHash: st.playHash,
    counts: st.counts,
    settlementId: st.settlement?.settlementId ?? null,
  };
  runtime.dispose();
  return ref;
}

// ---- browser playthrough -----------------------------------------------------------

interface RhythmPlayerState {
  rhythm: {
    status: string;
    chartId: string | null;
    score: number;
    combo: number;
    maxCombo: number;
    health: number;
    timeUs: number;
    counts: { perfect: number; great: number; good: number; miss: number } | null;
    settlement: { settlementId: string; cleared: boolean; grade: string; score: number; judgementHash: string } | null;
    playHash: string | null;
    bot: { cleared: boolean; grade: string | null; score: number; maxCombo: number; judgementHash: string | null } | null;
    botRunning: boolean;
    recentInputs: Array<{ tUs: number; lane: number; kind: string }>;
    recentDeltas: Array<{ noteId: string; grade: string; deltaUs: number | null }>;
    pendingInputs: number;
    pendingTUs: number[];
    lastAdvanceMs: number;
    lastAdvanceSongUs: number;
    anchorTimeUs: number;
    anchorAgeMs: number;
  } | null;
  rhythmView: {
    notes: unknown[];
    settlement: { grade: string } | null;
    lastJudgement: { grade: string } | null;
  } | null;
}

async function playthrough(port: number, label: string, shotPrefix: string, ref: RefRun): Promise<void> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=1` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().rhythm !== null`, 90000, `${label} rhythm hook`);
  await waitPage(`document.querySelector('#rhythm-ui') !== null`, 30000, `${label} rhythm HUD mounted`);
  assert(true, `${label}: rhythm HUD mounted in exported player`);
  const chartOptions = await evalJs<number>(`document.querySelectorAll('#rhythm-chart option').length`);
  assert(chartOptions === 2, `${label}: chart select offers both sample charts (${chartOptions})`);

  // The bot runs its async tick loop far faster than real
  // time (a full song settles in ~1-2s of wall time), so CDP
  // polling cannot reliably land mid-song; mid-play visual
  // evidence comes from the manual-play flow below, which
  // advances at frame rate. Here we record that the
  // last-judgement readout was observed live.
  let sawJudgement = false;
  let final: RhythmPlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const rhy = st.rhythm!;
    if (st.rhythmView?.lastJudgement) sawJudgement = true;
    if (rhy.bot && rhy.settlement) break;
    if (Date.now() - t0 > 600000) {
      throw new Error(`${label} playthrough timeout; status=${rhy.status} timeUs=${rhy.timeUs} botRunning=${rhy.botRunning}`);
    }
    await sleep(60);
  }
  assert(sawJudgement, `${label}: HUD last-judgement readout appeared during play`);

  const rhy = final!.rhythm!;
  must(rhy.bot!.cleared, `${label}: bot cleared in exported player`);
  must(rhy.settlement!.judgementHash === ref.judgementHash,
    `${label}: browser judgement hash == Node judgement hash (${rhy.settlement!.judgementHash?.slice(0, 12)} vs ${ref.judgementHash?.slice(0, 12)})`);
  must(rhy.playHash === ref.playHash, `${label}: browser playHash == Node playHash`);
  must(rhy.settlement!.settlementId === ref.settlementId, `${label}: settlement id identical across runtimes`);
  assert(rhy.score === ref.score && rhy.maxCombo === ref.maxCombo, `${label}: score/maxCombo identical (score ${rhy.score}, maxCombo ${rhy.maxCombo})`);
  assert(JSON.stringify(rhy.counts) === JSON.stringify(ref.counts), `${label}: judgement counts identical (${JSON.stringify(rhy.counts)})`);
  assert(rhy.settlement!.grade === ref.grade, `${label}: grade identical (${rhy.settlement!.grade})`);

  await waitPage(`document.querySelector('#rhythm-settlement')?.style.display !== 'none' && (document.querySelector('#rhythm-settlement')?.textContent ?? '').length > 0`, 30000, `${label} settlement screen`);
  const settlementText = await evalJs<string>(`document.querySelector('#rhythm-settlement')?.textContent ?? ''`);
  assert(settlementText.includes(ref.grade ?? ''), `${label}: settlement screen shows grade ${ref.grade}`);
  // Settlement exactly once: state stable after a settle delay.
  await sleep(1500);
  const after = await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`);
  assert(after.rhythm!.settlement!.settlementId === rhy.settlement!.settlementId
    && after.rhythm!.playHash === rhy.playHash, `${label}: settlement latched exactly once (stable id + hash)`);
  await shot(`${shotPrefix}-settlement.png`);
  (evidence['playShots'] as Record<string, unknown>)[`${label}Settlement`] = {
    judgementHash: rhy.settlement!.judgementHash, playHash: rhy.playHash, grade: rhy.settlement!.grade,
  };
}

// ---- manual play (frame-rate clock: mid-play evidence + keyboard input) ------------------

const LANE_KEYS = ['d', 'f', 'g', 'h', 'j', 'k', 'l', ';'];
async function manualPlaythrough(port: number): Promise<void> {
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=1` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().rhythm !== null`, 90000, 'manual rhythm hook');
  await waitPage(`document.querySelector('#rhythm-ui') !== null`, 30000, 'manual rhythm HUD');
  await evalJs(`document.querySelector('#rhythm-start').click()`);
  await waitPage(`window.__aetherPlayerState().rhythm.status === 'playing'`, 30000, 'manual play started');
  assert(true, 'manual: Start button begins a play through M0');
  // Wait for the song to reach the dense section, then freeze-frame.
  await waitPage(`window.__aetherPlayerState().rhythm.timeUs > 3500000`, 60000, 'manual play reaches 3.5s');
  const noteEls = await evalJs<number>(`document.querySelectorAll('.rhythm-note').length`);
  assert(noteEls > 0, `manual: falling notes rendered mid-play (${noteEls} note elements)`);
  const viewNotes = await evalJs<number>(`window.__aetherPlayerState().rhythmView.notes.length`);
  assert(viewNotes > 0, `manual: HUD view carries approaching notes (${viewNotes})`);
  // Plain capture (no Debugger freeze): the manual clock runs
  // at frame rate, so the song is still mid-play after the
  // capture; freeze-capture timed out under SwiftShader here.
  const bytes = await shot('g10-05-manual-play.png', false, OUT);
  (evidence['playShots'] as Record<string, unknown>)['manual'] = { bytes, noteEls };
  const scoreText = await evalJs<string>(`document.querySelector('#rhythm-score')?.textContent ?? ''`);
  assert(/[0-9]/.test(scoreText), `manual: HUD score readout live (${scoreText.trim()})`);
  // Keyboard input: strike unjudged notes as they approach
  // the line via CDP key events. Manual inputs are stamped
  // via the runtime wall anchor, so residual latency is the
  // CDP eval+dispatch path (~100-300ms under VM load, wider
  // than the 150ms Good window). The strike lead adapts:
  // after each strike the judged delta (or a miss) adjusts
  // the lead for the next strike, like a human calibrating.
  // Hits are counted against the pre-strike baseline (notes
  // before the strike phase already missed).
  const baseline = (await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`)).rhythm!.counts!;
  const baselineHits = baseline.perfect + baseline.great + baseline.good;
  // Input-path probe: a synthetic keydown must reach the
  // session (pending or committed inputs grow). This isolates
  // CDP key delivery from the judgement assertions below.
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD' }))`);
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'd', code: 'KeyD' }))`);
  await sleep(300);
  const probe = (await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`)).rhythm!;
  console.log(`  manual probe: pendingInputs=${probe.pendingInputs} recentInputs=${JSON.stringify(probe.recentInputs)} timeUs=${probe.timeUs}`);
  assert(probe.pendingInputs + probe.recentInputs.length > 0, 'manual: synthetic keydown reaches the rhythm session');
  let struck = 0;
  let leadUs = 180000;
  const t0 = Date.now();
  while (struck < 10 && Date.now() - t0 < 90000) {
    const next = await evalJs<{ lane: number; remainUs: number; noteTUsEst: number } | null>(`(() => {
      const v = window.__aetherPlayerState().rhythmView;
      if (!v) return null;
      const open = v.notes.filter((n) => !n.judged);
      if (open.length === 0) return null;
      open.sort((a, b) => a.progress - b.progress);
      // progress = remainUs / RHYTHM_APPROACH_US (1600000).
      const remainUs = Math.round(open[0].progress * 1600000);
      return { lane: open[0].lane, remainUs, noteTUsEst: v.timeUs + remainUs };
    })()`);
    if (!next) { await sleep(30); continue; }
    if (next.remainUs > leadUs) { await sleep(8); continue; }
    const key = LANE_KEYS[next.lane]!;
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: `Key${key.toUpperCase()}` });
    await sleep(70);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: `Key${key.toUpperCase()}` });
    struck++;
    // Adapt the lead from the stamped input itself: the input
    // log tUs is authoritative; noteTUsEst error is only the
    // view staleness at trigger (~10-30ms). delta>0 = stamped
    // late (increase lead), delta<0 = early (decrease lead).
    // Wait for the input to commit (submit latency varies
    // under VM load).
    let down: { tUs: number; lane: number; kind: string } | undefined;
    for (let w = 0; w < 25 && !down; w++) {
      await sleep(120);
      const after = (await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`)).rhythm!;
      down = [...after.recentInputs].reverse().find((i) => i.kind === 'down' && i.lane === next.lane && Math.abs(i.tUs - next.noteTUsEst) < 600000);
    }
    if (down) {
      const deltaEst = down.tUs - next.noteTUsEst;
      leadUs = Math.max(30000, Math.min(400000, leadUs + Math.max(-120000, Math.min(120000, deltaEst))));
      console.log(`  manual strike ${struck}: leadUs=${leadUs} deltaEst=${deltaEst}`);
    } else {
      console.log(`  manual strike ${struck}: leadUs=${leadUs} deltaEst=none (input not yet committed)`);
    }
  }
  // Wait for all dispatched inputs to commit before counting.
  for (let w = 0; w < 40; w++) {
    const s = (await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`)).rhythm!;
    if (s.pendingInputs === 0) break;
    await sleep(150);
  }
  await sleep(400);
  const st = await evalJs<RhythmPlayerState>(`window.__aetherPlayerState()`);
  const counts = st.rhythm!.counts!;
  const hits = counts.perfect + counts.great + counts.good;
  assert(struck >= 5, `manual: dispatched keyboard strikes (${struck})`);
  console.log(`  manual diagnostics: timeUs=${st.rhythm!.timeUs} pending=${st.rhythm!.pendingInputs} pendingTUs=${JSON.stringify(st.rhythm!.pendingTUs)} anchorTimeUs=${st.rhythm!.anchorTimeUs} anchorAgeMs=${st.rhythm!.anchorAgeMs} lastAdvanceMs=${st.rhythm!.lastAdvanceMs.toFixed(1)} lastAdvanceSongUs=${st.rhythm!.lastAdvanceSongUs} inputs=${JSON.stringify(st.rhythm!.recentInputs)} deltas=${JSON.stringify(st.rhythm!.recentDeltas)}`);
  assert(hits - baselineHits >= 2, `manual: keyboard strikes landed inside the judgement window (hits ${baselineHits} -> ${hits}, counts ${JSON.stringify(counts)})`);
  const judgementText = await evalJs<string>(`document.querySelector('#rhythm-judgement')?.textContent ?? ''`);
  assert(judgementText.trim().length > 0, `manual: judgement readout shows grade/direction (${judgementText.trim().slice(0, 40)})`);
  await shot('g10-06-manual-judgement.png');
  evidence['manual'] = { struck, counts, judgementText: judgementText.trim().slice(0, 60) };
}

// ---- editor helpers -------------------------------------------------------------------

async function clickSelector(selector: string): Promise<void> {
  const box = await evalJs<{ x: number; y: number } | null>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!box) throw new Error(`click target not found: ${selector}`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(400);
}

// ---- main ---------------------------------------------------------------------------------

let emberServer: ReturnType<typeof createServer> | null = null;
let frostServer: ReturnType<typeof createServer> | null = null;
let manualServer: ReturnType<typeof createServer> | null = null;

function serveManual(port: number): Promise<ReturnType<typeof createServer>> {
  // Ember sample with autoBot stripped: the session clock then
  // advances at frame rate under manual Start/keyboard input.
  // Health is raised in the fixture database so misses during
  // CDP setup latency cannot fail the play before the strike
  // phase (this section tests the manual input path; fail
  // balance/truncation is covered by RHY-02/RHY-09).
  const dir = path.resolve('.tmp/g10-manual-sample');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, 'scenes'), { recursive: true });
  const scene = JSON.parse(readFileSync('samples/g10-rhythm/ember-beat/scenes/scene1.json', 'utf8')) as Record<string, unknown>;
  const settings = scene['settings'] as Record<string, unknown>;
  delete settings['autoBot'];
  const rhythm = settings['rhythm'] as { database: { rules: { health: { start: number; max: number } } } };
  rhythm.database.rules.health.start = 10000;
  rhythm.database.rules.health.max = 10000;
  writeFileSync(path.join(dir, 'scenes', 'scene1.json'), JSON.stringify(scene));
  return serveMerged(dir, port);
}
try {
  console.log('== node reference runs (same exported scenes, same bot) ==');
  const emberRef = await nodeReference('samples/g10-rhythm/ember-beat');
  console.log(`  ember ref: grade=${emberRef.grade} score=${emberRef.score} hash=${emberRef.judgementHash?.slice(0, 12)}`);
  const frostRef = await nodeReference('samples/g10-rhythm/frost-waltz');
  console.log(`  frost ref: grade=${frostRef.grade} score=${frostRef.score} hash=${frostRef.judgementHash?.slice(0, 12)}`);
  evidence['nodeReference'] = { ember: emberRef, frost: frostRef };

  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 300000 });
  emberServer = await serveMerged('samples/g10-rhythm/ember-beat', 4211);
  frostServer = await serveMerged('samples/g10-rhythm/frost-waltz', 4212);

  spawnDetached(CHROME, ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,800', 'about:blank']);
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((x) => x.type === 'page')!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
    if (typeof m['id'] === 'number' && pending.has(m['id'])) {
      pending.get(m['id'])!(m);
      pending.delete(m['id']);
    } else if (typeof m['method'] === 'string' && eventWaiters.has(m['method'])) {
      eventWaiters.get(m['method'])!();
      eventWaiters.delete(m['method']);
    }
  });
  await send('Page.enable');
  await send('Debugger.enable');
  await send('Runtime.enable');

  console.log('== browser playthroughs ==');
  await playthrough(4211, 'ember', 'g10-01-ember', emberRef);
  await playthrough(4212, 'frost', 'g10-02-frost', frostRef);

  console.log('== manual play (frame-rate clock) ==');
  manualServer = await serveManual(4213);
  await manualPlaythrough(4213);

  console.log('== editor RhythmPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G10 Rhythm E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Rhythm Scene' });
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
  let cmdSeq = 0;
  const submitCmd = async (type: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g10-browser-${++cmdSeq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] === 'committed') revision = r['revision'] as number;
    return r;
  };
  const db = rhythmSampleDatabase();
  const setDb = await submitCmd('rhythm.setDatabase', { database: db });
  assert(setDb['status'] === 'committed', `editor setup: rhythm.setDatabase committed via API (revision ${revision})`);
  const notesBefore = db.charts[0]!.notes.length;

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=rhythm` });
  await waitPage(`document.querySelector('[data-testid="rhythm-panel"]') !== null`, 60000, 'rhythm panel mounted');
  assert(true, 'editor: RhythmPanel mounted');
  await waitPage(`document.querySelector('[data-testid="rhythm-grid"]') !== null`, 30000, 'note grid rendered');
  const optionCount = await evalJs<number>(`document.querySelectorAll('[data-testid="rhythm-panel"] select option').length`);
  assert(optionCount >= 2, `editor: chart select lists sample charts (${optionCount} options)`);
  await evalJs(`document.querySelector('[data-testid="rhythm-grid"]')?.scrollIntoView({ block: 'center' })`);
  await sleep(800);
  await shot('g10-03-editor-panel.png');

  // Add a note on an empty cell: beat 0.5 (500 milli) lane 0 — sample charts start at beat 4.
  await clickSelector('[data-testid="rhythm-cell-500-0"]');
  const draftErrors = await evalJs<boolean>(`document.querySelector('[data-testid="rhythm-draft-errors"]') !== null`);
  assert(!draftErrors, 'editor: draft with added note validates clean');
  const revBefore = revision;
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('[data-testid="rhythm-panel"] button')];
    const save = btns.find((b) => /Save chart|保存谱面/.test(b.textContent ?? ''));
    if (!save) throw new Error('save button not found');
    save.click();
  })()`);
  await sleep(2500);
  revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? revision;
  assert(revision > revBefore, `editor: Save chart committed through M0 (revision ${revBefore} -> ${revision})`);
  const state = await api('GET', `/api/scenes/${sceneId}/state`);
  const sceneState = (state['state'] ?? state) as Record<string, unknown>;
  const settings = (sceneState['settings'] ?? {}) as Record<string, unknown>;
  const rhythmWorld = (settings['rhythm'] ?? {}) as Record<string, unknown>;
  const savedDb = (rhythmWorld['database'] ?? {}) as Record<string, unknown>;
  const savedCharts = (savedDb['charts'] ?? []) as Record<string, unknown>[];
  const emberSaved = savedCharts.find((c) => c['id'] === 'ember-beat');
  const savedNotes = (emberSaved?.['notes'] ?? []) as Record<string, unknown>[];
  assert(savedNotes.length === notesBefore + 1, `editor: API state shows the added note (${notesBefore} -> ${savedNotes.length})`);
  assert(savedNotes.some((n) => n['beatMilli'] === 500 && n['lane'] === 0), 'editor: added note is at beat 0.5 lane 0');

  // Invalid draft: add a timing segment, then set its beat equal to the first segment's beat (0).
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('[data-testid="rhythm-panel"] button')];
    const add = btns.find((b) => /Add timing segment|添加速度段/.test(b.textContent ?? ''));
    if (!add) throw new Error('add timing button not found');
    add.click();
  })()`);
  await sleep(500);
  await evalJs(`(() => {
    const inputs = [...document.querySelectorAll('[data-testid="rhythm-panel"] input[type="number"]')];
    // Timing rows: [lanes, length, seed, seg0 beat, seg0 bpm, seg1 beat, seg1 bpm, ...]
    const segBeat = inputs[5];
    if (!segBeat) throw new Error('timing beat input not found');
    segBeat.focus();
    segBeat.select();
  })()`);
  await send('Input.insertText', { text: '0' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab' });
  await sleep(800);
  const invalidShown = await evalJs<boolean>(`document.querySelector('[data-testid="rhythm-draft-errors"]') !== null`);
  const saveDisabled = await evalJs<boolean>(`(() => {
    const btns = [...document.querySelectorAll('[data-testid="rhythm-panel"] button')];
    const save = btns.find((b) => /Save chart|保存谱面/.test(b.textContent ?? ''));
    return save ? save.disabled : false;
  })()`);
  assert(invalidShown, 'editor: non-increasing timing draft is marked invalid');
  assert(saveDisabled, 'editor: save blocked while draft invalid');
  await shot('g10-04-editor-invalid.png');
  evidence['editor'] = { notesBefore, notesAfter: savedNotes.length, revisionBefore: revBefore, revisionAfter: revision, invalidShown, saveDisabled };

  console.log(failures.length === 0 ? '\nALL G10 BROWSER CHECKS PASSED' : `\n${failures.length} FAILURES`);
} catch (err) {
  console.error(`E2E ERROR: ${(err as Error).message}`);
  failures.push((err as Error).message);
} finally {
  evidence['failures'] = failures;
  writeFileSync(`${OUT}/e2e-g10-browser.json`, JSON.stringify(evidence, null, 2));
  killAll();
  emberServer?.close();
  frostServer?.close();
  manualServer?.close();
  process.exit(failures.length === 0 ? 0 : 1);
}
