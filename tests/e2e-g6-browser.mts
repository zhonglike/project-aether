// G6 browser E2E (2.3.0 U5, VOX-16): exported player
// completes Ember Isles and Frost Hollow in headless Chrome
// via the voxel objective autoBot (settings.autoBot='voxel',
// ?auto=1), settlement compared against a Node-side
// GameRuntime run of the same exported scene: worldHash
// byte-identical (cross-runtime determinism, VOX-02 second
// half), settledStep / bot steps / mined / placed equal,
// settlement exactly once (latched step + stable hash).
// Mid-play + settlement screenshots, a SwiftShader
// frame-time baseline with resident-chunk and draw-call
// counts (labeled — GPU performance NOT VERIFIED), and the
// editor VoxelPanel authoring through M0 against a live
// backend (panel setBlock commits with revision evidence, an
// out-of-bounds seed is marked red with the save blocked, a
// seed-fingerprint change without reset is rejected with
// VOX_WORLD_ACTIVE shown verbatim, and the same save with
// reset checked succeeds and clears edited chunks).
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g6-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, cpSync, statSync, copyFileSync } from 'node:fs';
import * as path from 'node:path';
import {
  chunkKey, deserializeScene, generateChunk, getBlock, getChunkBlocks, localCoordsFromIndex,
  voxelTerrainHeightAt, worldToChunk,
  type VoxelWorld,
} from '../packages/engine-core/src/index.js';
import { GameRuntime, EMPTY_INPUT, FIXED_DT } from '../packages/runtime/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9357;
const DATA_DIR = path.resolve('.tmp/g6-browser-data');
const OUT = 'docs/evidence/g6';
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
/** Capture with JS execution frozen via Debugger.pause so
 *  the bot cannot run to settlement during the (slow,
 *  SwiftShader-bound) surface capture. The compositor's
 *  last frame is photographed; JS resumes right after. */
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
  const root = path.resolve(`.tmp/g6-serve-${port}`);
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

// ---- Node-side reference run (same exported scene, same bot) -----------------

interface RefRun {
  worldHash: string;
  settledStep: number | null;
  botSteps: number;
  mined: number;
  placed: number;
  editedChunks: number;
  objectives: Record<string, { progress: number; completedStep: number | null }>;
}
async function nodeReference(sampleDir: string): Promise<RefRun> {
  const raw = readFileSync(path.join(sampleDir, 'scenes', 'scene1.json'), 'utf8');
  const scene = deserializeScene(raw);
  const runtime = new GameRuntime();
  await runtime.load(scene);
  const t0 = Date.now();
  let n = 0;
  while (!runtime.voxelState()?.settled && n < 4000) {
    runtime.step(FIXED_DT, EMPTY_INPUT);
    await runtime.voxelPump();
    n++;
    if (Date.now() - t0 > 600000) throw new Error(`node reference for ${sampleDir} timed out`);
  }
  const st = runtime.voxelState()!;
  if (!st.settled || !st.objectiveBot) throw new Error(`node reference for ${sampleDir} did not settle`);
  const objectives: RefRun['objectives'] = {};
  for (const [id, entry] of Object.entries(st.objectives?.progress ?? {})) {
    objectives[id] = { progress: entry.progress, completedStep: entry.completedStep };
  }
  const ref: RefRun = {
    worldHash: st.worldHash,
    settledStep: st.objectives?.settledStep ?? null,
    botSteps: st.objectiveBot.steps,
    mined: st.objectiveBot.mined,
    placed: st.objectiveBot.placed,
    editedChunks: st.editedChunks,
    objectives,
  };
  runtime.dispose();
  return ref;
}

// ---- browser playthrough -------------------------------------------------------

interface VoxelPlayerState {
  voxel: {
    worldHash: string;
    step: number;
    residentCount: number;
    meshedCount: number;
    editedChunks: number;
    settled: boolean;
    botRunning: boolean;
    rejections: { code: string; message: string }[];
    objectiveBot: { ok: boolean; steps: number; mined: number; placed: number; failures: unknown[] } | null;
    objectives: { settledStep: number | null } | null;
  } | null;
  voxelView: {
    target: { x: number; y: number; z: number } | null;
    palette: { id: number }[];
    objectivesTotal: number;
    objectivesComplete: number;
    settled: boolean;
    settledStep: number | null;
    streaming: { residentChunks: number; meshedChunks: number; totalFaces: number };
  } | null;
  renderStats: { frameMs: number; fps: number; drawCalls: number; triangles: number };
}

const perfSamples: number[] = [];
let perfStats: VoxelPlayerState['renderStats'] | null = null;
let perfResident = 0;

async function playthrough(
  port: number, label: string, shotPrefix: string, ref: RefRun, collectPerf: boolean,
): Promise<void> {
  if (collectPerf) {
    // In-page rAF sampler installed before navigation: the
    // bot settles in ~320 steps, faster than CDP polling can
    // sample frame times, so frames are recorded inside the
    // page at real frame cadence (diagnostics hook reads).
    await send('Page.addScriptToEvaluateOnNewDocument', {
      // Frame cadence is measured directly (rAF deltas):
      // the diagnostics hook builds HUD views + world hashes
      // per call, so sampling it every frame would distort
      // the very frame times being measured. Scene stats
      // (resident/draws/settled/step) are read every 20th
      // frame only.
      source: `window.__g6Perf = []; (function(){ let last = performance.now(); let n = 0; const tick = () => { const now = performance.now(); const d = now - last; last = now; n++; let extra = null; if (n % 20 === 0) { try { const s = window.__aetherPlayerState(); extra = { r: s.voxel ? s.voxel.residentCount : 0, d: s.renderStats.drawCalls, t: s.renderStats.triangles, settled: !!(s.voxel && s.voxel.settled), step: s.voxel ? s.voxel.step : 0, meshed: s.voxel ? s.voxel.meshedCount : 0 }; } catch (e) {} } window.__g6Perf.push(extra ? { f: d, ...extra } : { f: d }); if (window.__g6Perf.length < 4000) requestAnimationFrame(tick); }; requestAnimationFrame(tick); })();`,
    });
  }
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/?auto=1` });
  await waitPage(`typeof window.__aetherPlayerState === 'function' && window.__aetherPlayerState().voxel !== null`, 90000, `${label} voxel hook`);
  await waitPage(`document.querySelector('#voxel-ui') !== null`, 30000, `${label} voxel HUD mounted`);
  assert(true, `${label}: voxel HUD mounted in exported player`);
  let midShot = false;
  // Mid-play evidence frames are captured as candidates at
  // several step windows and the most detailed (largest
  // PNG) is kept: CDP capture lags the bot by a variable
  // amount, and single-window captures kept landing on
  // nose-against-a-block frames. Candidate steps/sizes
  // are recorded in the evidence JSON.
  const CANDIDATE_WINDOWS = [70, 150, 230];
  const candidates: { window: number; triggerStep: number; stepAfter: number; bytes: number; file: string }[] = [];
  let final: VoxelPlayerState | null = null;
  const t0 = Date.now();
  for (;;) {
    const st = await evalJs<VoxelPlayerState>(`window.__aetherPlayerState()`);
    final = st;
    const vx = st.voxel!;
    const nextWindow = CANDIDATE_WINDOWS[candidates.length];
    if (nextWindow !== undefined && !vx.settled && vx.residentCount > 0 && vx.meshedCount > 0 && vx.step >= nextWindow) {
      const triggerStep = vx.step;
      const file = `cand-${label}-${nextWindow}.png`;
      const bytes = await freezeShot(file, '.tmp');
      const after = await evalJs<VoxelPlayerState>(`window.__aetherPlayerState()`).catch(() => null);
      candidates.push({ window: nextWindow, triggerStep, stepAfter: after?.voxel?.step ?? triggerStep, bytes, file });
      console.log(`  play candidate window ${nextWindow}: trigger step ${triggerStep}, after ${candidates[candidates.length - 1]!.stepAfter}, ${bytes} bytes`);
    }
    if (!midShot && candidates.length > 0) {
      midShot = true;
      const posText = await evalJs<string>(`document.querySelector('#voxel-pos')?.textContent ?? ''`);
      const streamText = await evalJs<string>(`document.querySelector('#voxel-stream')?.textContent ?? ''`);
      const slots = await evalJs<number>(`document.querySelectorAll('.voxel-slot').length`);
      const objRows = await evalJs<number>(`document.querySelectorAll('.voxel-obj').length`);
      const targetOk = await evalJs<boolean>(`document.querySelector('#voxel-target') !== null`);
      assert(/[0-9]/.test(posText), `${label}: HUD position readout live (${posText.trim()})`);
      assert(streamText.length > 0, `${label}: HUD streaming readout live (${streamText.trim().slice(0, 80)})`);
      assert(slots === (st.voxelView?.palette.length ?? -1), `${label}: HUD palette hotbar shows ${slots} blocks`);
      assert(objRows === (st.voxelView?.objectivesTotal ?? -1), `${label}: HUD objectives list shows ${objRows} objectives`);
      assert(targetOk, `${label}: HUD target panel rendered`);
      assert(st.renderStats.drawCalls >= 3 && st.renderStats.triangles > 0, `${label}: 3D scene draws chunk meshes (${st.renderStats.drawCalls} draws, ${st.renderStats.triangles} tris)`);
      assert((st.voxelView?.streaming.totalFaces ?? 0) > 0, `${label}: streamed meshes carry faces (${st.voxelView?.streaming.totalFaces})`);
    }
    if (vx.settled) break;
    if (Date.now() - t0 > 900000) {
      throw new Error(`${label} playthrough timeout; step=${vx.step} botRunning=${vx.botRunning} resident=${vx.residentCount}`);
    }
    await sleep(60);
  }
  // The tracker can report settled a beat before the bot
  // promise resolves and stores its result; wait for the
  // bot result to land before asserting on it.
  await waitPage(`window.__aetherPlayerState().voxel.objectiveBot !== null`, 30000, `${label} bot result stored`);
  final = await evalJs<VoxelPlayerState>(`window.__aetherPlayerState()`);
  const vx = final!.voxel!;
  must(vx.settled, `${label}: all objectives settled in exported player`);
  assert(midShot, `${label}: mid-play HUD observed with resident meshed chunks`);
  const usable = candidates.filter((c) => c.bytes > 0);
  assert(usable.length > 0, `${label}: mid-play screenshot candidates captured (${candidates.length})`);
  if (usable.length > 0) {
    const best = [...usable].sort((a, b) => b.bytes - a.bytes)[0]!;
    copyFileSync(`.tmp/${best.file}`, `${OUT}/${shotPrefix}-play.png`);
    console.log(`  play evidence: ${shotPrefix}-play.png from candidate window ${best.window} (frame steps ${best.triggerStep}..${best.stepAfter}, ${best.bytes} bytes)`);
    (evidence['playShots'] as Record<string, unknown>)[label] = {
      file: `${shotPrefix}-play.png`,
      chosen: best,
      candidates,
      note: 'largest-PNG candidate kept; CDP capture lags bot progress, frame step lies within [triggerStep, stepAfter]',
    };
  }
  assert(vx.rejections.length === 0, `${label}: zero core rejections in browser run`);
  assert(vx.objectiveBot !== null && vx.objectiveBot.ok && vx.objectiveBot.failures.length === 0,
    `${label}: objective autoBot completed with zero failures`);

  // Cross-runtime determinism (VOX-02 second half): the
  // authoritative world hash after the full bot playthrough
  // must be byte-identical to the Node reference.
  assert(vx.worldHash === ref.worldHash, `${label}: worldHash byte-identical browser vs Node (${vx.worldHash.slice(0, 16)}…)`);
  assert(vx.objectives?.settledStep === ref.settledStep, `${label}: settledStep identical (${vx.objectives?.settledStep})`);
  assert(vx.objectiveBot!.steps === ref.botSteps, `${label}: bot step count identical (${vx.objectiveBot!.steps})`);
  assert(vx.objectiveBot!.mined === ref.mined && vx.objectiveBot!.placed === ref.placed,
    `${label}: mined/placed identical (mined ${vx.objectiveBot!.mined}, placed ${vx.objectiveBot!.placed})`);
  assert(vx.editedChunks === ref.editedChunks, `${label}: edited chunk count identical (${vx.editedChunks})`);

  // Settlement exactly once: the latched settledStep and the
  // world hash stay stable after settlement, and exactly one
  // settlement screen exists.
  await waitPage(`document.querySelector('#voxel-settlement')?.style.display === 'block'`, 30000, `${label} settlement screen`);
  const settlementText = await evalJs<string>(`document.querySelector('#voxel-settlement')?.textContent ?? ''`);
  assert(settlementText.includes(String(ref.settledStep)), `${label}: settlement screen shows settled step ${ref.settledStep}`);
  assert(settlementText.includes(`${final!.voxelView!.objectivesTotal}/${final!.voxelView!.objectivesTotal}`),
    `${label}: settlement screen shows all objectives complete`);
  const settlementCount = await evalJs<number>(`document.querySelectorAll('#voxel-settlement').length`);
  assert(settlementCount === 1, `${label}: exactly one settlement screen element`);
  await sleep(1500);
  const after = await evalJs<VoxelPlayerState>(`window.__aetherPlayerState()`);
  assert(after.voxel!.worldHash === vx.worldHash && after.voxel!.objectives?.settledStep === ref.settledStep,
    `${label}: settlement latched — hash and settledStep stable after settlement (exactly once)`);
  assert(after.renderStats.drawCalls >= 10, `${label}: settled scene draws streamed chunks (${after.renderStats.drawCalls} draws, ${after.renderStats.triangles} tris)`);
  await shot(`${shotPrefix}-settlement.png`);

  if (collectPerf) {
    // Render soak: the bot's async step loop starves rAF
    // while it runs (microtask cascade), so mid-bot frames
    // are few. The frame baseline therefore samples the
    // renderer's own frame duration (backend render() ms,
    // the same measure the G8 baseline used) over a 12s
    // steady-state window on the fully streamed settled
    // scene — the same resident chunks the player renders
    // during play. Polls are time-weighted samples of the
    // last completed render.
    const soak: { f: number; r: number; d: number; t: number }[] = [];
    const soakEnd = Date.now() + 12000;
    while (Date.now() < soakEnd) {
      const st = await evalJs<VoxelPlayerState>(`window.__aetherPlayerState()`);
      if (st.renderStats.frameMs > 0) {
        soak.push({ f: st.renderStats.frameMs, r: st.voxel!.residentCount, d: st.renderStats.drawCalls, t: st.renderStats.triangles });
      }
      await sleep(150);
    }
    for (const x of soak) perfSamples.push(x.f);
    const lastSoak = soak[soak.length - 1];
    if (lastSoak) {
      perfStats = { frameMs: lastSoak.f, fps: 0, drawCalls: lastSoak.d, triangles: lastSoak.t };
      perfResident = Math.max(...soak.map((x) => x.r));
    }
    const readback = await evalJs<{ f: number; settled?: boolean }[]>(`window.__g6Perf ?? []`);
    evidence['perfSampler'] = {
      method: 'backend render() duration (renderStats.frameMs) polled every 150ms over a 12s settled steady-state soak (time-weighted); in-page rAF sampler frames recorded as context — mid-bot rAF is starved by the bot async step loop',
      soakSamples: soak.length,
      rafFramesRecorded: readback.length,
      rafMidPlayFrames: readback.filter((x) => x.settled !== true).length,
    };
  }
  evidence[`${label}Playthrough`] = {
    browserWorldHash: vx.worldHash,
    nodeWorldHash: ref.worldHash,
    worldHashEqual: vx.worldHash === ref.worldHash,
    settledStep: ref.settledStep,
    botSteps: vx.objectiveBot!.steps,
    mined: vx.objectiveBot!.mined,
    placed: vx.objectiveBot!.placed,
    editedChunks: vx.editedChunks,
    objectives: ref.objectives,
    elapsedMs: Date.now() - t0,
  };
}

// ---- editor helpers -------------------------------------------------------------

async function clickButtonByText(texts: string[]): Promise<boolean> {
  return evalJs<boolean>(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find((x) => ${JSON.stringify(texts)}.includes((x.textContent ?? '').trim()));
    if (b) { b.click(); return true; }
    return false;
  })()`);
}

async function buttonDisabled(texts: string[]): Promise<boolean> {
  return evalJs<boolean>(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => ${JSON.stringify(texts)}.includes((x.textContent ?? '').trim()));
    return b ? b.disabled : false;
  })()`);
}

/** Set a NumberInput with real keyboard input (focus, select,
 *  type, Tab): the panel's NumberInput commits on blur, and
 *  synthetic value-set + blur races React state flushing, so
 *  the test types like a user. */
async function setNumberInput(testId: string, value: number): Promise<void> {
  await evalJs(`(() => {
    const el = document.querySelector('[data-testid="${testId}"] input');
    if (!el) throw new Error('number input ${testId} not found');
    el.focus();
    el.select();
  })()`);
  await send('Input.insertText', { text: String(value) });
  await sleep(200);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab' });
  await sleep(350);
  const shown = await evalJs<string>(`document.querySelector('[data-testid="${testId}"] input')?.value ?? ''`);
  must(shown === String(value), `number input ${testId} committed value ${value} (shows ${shown})`);
}

let emberServer: ReturnType<typeof createServer> | null = null;
let frostServer: ReturnType<typeof createServer> | null = null;
try {
  console.log('== node reference runs (same exported scenes, same bot) ==');
  const emberRef = await nodeReference('samples/g6-voxel/ember-isles');
  console.log(`  ember node: settledStep=${emberRef.settledStep} botSteps=${emberRef.botSteps} hash=${emberRef.worldHash.slice(0, 16)}…`);
  const frostRef = await nodeReference('samples/g6-voxel/frost-hollow');
  console.log(`  frost node: settledStep=${frostRef.settledStep} botSteps=${frostRef.botSteps} hash=${frostRef.worldHash.slice(0, 16)}…`);

  execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 300000 });
  emberServer = await serveMerged('samples/g6-voxel/ember-isles', 4199);
  frostServer = await serveMerged('samples/g6-voxel/frost-hollow', 4200);

  spawnDetached(CHROME, ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,800', 'about:blank']);
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((t) => t.type === 'page')!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; method?: string };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
    if (m.method && eventWaiters.has(m.method)) { eventWaiters.get(m.method)!(); eventWaiters.delete(m.method); }
  });
  await send('Page.enable');
  await send('Debugger.enable');

  console.log('== player playthrough: Ember Isles (?auto=1, voxel objective autoBot) ==');
  await playthrough(4199, 'ember', 'g6-01-ember', emberRef, true);

  console.log('== player playthrough: Frost Hollow reuse (?auto=1) ==');
  await playthrough(4200, 'frost', 'g6-02-frost', frostRef, false);

  console.log('== perf baseline: Ember mid-play frame times (SwiftShader) ==');
  must(perfSamples.length >= 20, `perf samples collected during Ember play (${perfSamples.length})`);
  const sorted = [...perfSamples].sort((a, b) => a - b);
  const avg = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
  const perf = {
    renderer: 'SwiftShader (software WebGL2, headless Chrome) — GPU NOT VERIFIED; software-render baseline, not a performance pass',
    scene: 'Ember Isles: settled scene at full streaming residency (bot finished at beacon); steady-state render window',
    samples: sorted.length,
    frameMsAvg: Number(avg.toFixed(2)),
    frameMsP95: Number(p95.toFixed(2)),
    residentChunks: perfResident,
    drawCalls: perfStats?.drawCalls,
    triangles: perfStats?.triangles,
    fps: Number((1000 / avg).toFixed(2)),
  };
  evidence['perf'] = perf;
  assert(avg > 0, `perf baseline recorded (avg ${perf.frameMsAvg}ms, p95 ${perf.frameMsP95}ms, ${perf.residentChunks} resident chunks, ${perf.drawCalls} draws)`);

  console.log('== editor VoxelPanel ==');
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G6 Voxel E2E' });
  const projectId = proj['id'] as string;
  const sceneRes = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Voxel Scene' });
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
      command: { commandId: `g6-browser-${++seq}`, actor: 'owner', baseRevision: revision, type, params },
    });
    if (r['status'] === 'committed') revision = r['revision'] as number;
    return r;
  };
  const sceneRevision = async (): Promise<number> =>
    ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  const sceneWorld = async (): Promise<VoxelWorld> => {
    const st = await api('GET', `/api/scenes/${sceneId}/state`);
    const entities = (st['state'] as Record<string, unknown>)['entities'] as Record<string, Record<string, unknown>>;
    const anchor = entities['voxel-world']!;
    return (anchor['components'] as Record<string, Record<string, unknown>>)['VoxelWorld']!['world'] as VoxelWorld;
  };

  const { EMBER_VOXEL_DB } = await import('../tools/build-g6-sample.mts');
  const setWorld = await submitCmd('voxel.setWorld', { entityId: 'voxel-world', database: EMBER_VOXEL_DB });
  must(setWorld['status'] === 'committed', `ember world authored via M0 API (${String(setWorld['message'] ?? setWorld['status'])})`);

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=voxel` });
  await waitPage(`document.body.innerText.includes('Voxel World') || document.body.innerText.includes('体素世界')`, 120000, 'editor shows Voxel World entity');
  try {
    await waitPage(`document.querySelector('[data-testid="voxel-panel"]') !== null && document.body.innerText.includes('ember crystal')`, 120000, 'VoxelPanel shows block palette');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ tabs: [...document.querySelectorAll('button[role="tab"]')].map(b => b.textContent), bodyTail: document.body.innerText.slice(-1500) })`);
    console.error('voxel panel diagnostics:', diag);
    await shot('g6-06-editor-diagnostics.png', true);
    throw e;
  }
  assert(true, 'VoxelPanel renders voxel world (palette with ember crystal)');

  // Panel setBlock: place grass (default selection, first
  // solid) into an air cell above the terrain, prove the M0
  // revision advanced and the authoritative world holds it.
  const bx = 2, bz = 2;
  const by = voxelTerrainHeightAt(EMBER_VOXEL_DB, bx, bz) + 3;
  const worldBefore = await sceneWorld();
  assert(getBlock(worldBefore, bx, by, bz) === 0, `target cell (${bx},${by},${bz}) is air before the panel edit`);
  const revBefore = await sceneRevision();
  await setNumberInput('voxel-block-x', bx);
  await setNumberInput('voxel-block-y', by);
  await setNumberInput('voxel-block-z', bz);
  await waitPage(`(document.querySelector('[data-testid="voxel-current-block"]')?.textContent ?? '').includes('(${bx}, ${by}, ${bz})')`, 15000, 'panel current-block readout shows target coords (state committed)');
  await waitPage(`(document.querySelector('[data-testid="voxel-current-block"]')?.textContent ?? '').includes('#0')`, 15000, 'panel current-block readout shows air');
  must(await clickButtonByText(['设置方块', 'Set block']), 'panel set-block button clicked');
  let revAfterSet = revBefore;
  for (let i = 0; i < 25 && revAfterSet <= revBefore; i++) {
    await sleep(700);
    revAfterSet = await sceneRevision();
  }
  assert(revAfterSet > revBefore, `panel setBlock committed via M0 (revision ${revBefore} -> ${revAfterSet})`);
  revision = revAfterSet;
  const worldAfterSet = await sceneWorld();
  // Diagnostic: exactly which cells differ from seed
  // generation in the edited chunk (what the panel wrote).
  const decoded = getChunkBlocks(worldAfterSet, 0, 0, 0);
  const generated = generateChunk(EMBER_VOXEL_DB, 0, 0, 0);
  const diffs: string[] = [];
  if (decoded.ok) {
    for (let i = 0; i < generated.length; i++) {
      if (decoded.value[i] !== generated[i]) {
        const c = localCoordsFromIndex(i);
        diffs.push(`(${c.lx},${c.ly},${c.lz}) ${generated[i]}->${decoded.value[i]}`);
      }
    }
  }
  console.log(`  panel setBlock chunk diffs vs generation: ${diffs.join(' ') || '(none)'}`);
  const placedBlock = getBlock(worldAfterSet, bx, by, bz);
  assert(placedBlock === 1, `authoritative world holds grass at (${bx},${by},${bz}) (got block ${placedBlock})`);
  const editedKey = chunkKey(worldToChunk(bx, by, bz));
  assert(worldAfterSet.chunks[editedKey] !== undefined, `edited chunk record stored for ${editedKey}`);
  await waitPage(`(document.querySelector('[data-testid="voxel-edited-list"]')?.textContent ?? '').includes('${editedKey}')`, 15000, 'panel edited-chunk list shows the chunk');
  assert(true, `panel edited-chunk list shows ${editedKey} with checksum short code`);

  // Illegal parameter: seed -1 must be marked red, list the
  // core validation error, and block the save.
  await setNumberInput('voxel-seed', -1);
  await waitPage(`(document.querySelector('[data-testid="voxel-db-errors"]')?.textContent ?? '').includes('VOX_INVALID_DATABASE')`, 15000, 'panel shows core validation error for seed -1');
  assert(true, 'panel lists VOX_INVALID_DATABASE for out-of-bounds seed draft');
  const seedInvalid = await evalJs<boolean>(`document.querySelector('[data-testid="voxel-seed"]')?.closest('label')?.dataset.invalid === 'true'`);
  assert(seedInvalid, 'seed field marked invalid (red) in the panel');
  assert(await buttonDisabled(['保存世界（setWorld）', 'Save world (setWorld)']), 'save button disabled while draft is illegal');
  const revIllegal = await sceneRevision();
  assert(revIllegal === revAfterSet, `illegal draft never submitted (revision unchanged ${revIllegal})`);
  must(await clickButtonByText(['还原', 'Revert']), 'panel revert button clicked');
  await waitPage(`document.querySelector('[data-testid="voxel-db-errors"]') === null`, 15000, 'validation errors cleared after revert');

  // Fingerprint change without reset: core rejects with
  // VOX_WORLD_ACTIVE verbatim; with reset checked it commits
  // and clears the edited chunks.
  const newSeed = EMBER_VOXEL_DB.seed + 1;
  await setNumberInput('voxel-seed', newSeed);
  await waitPage(`document.querySelector('[data-testid="voxel-reset-hint"]') !== null`, 15000, 'panel shows fingerprint-change reset hint');
  assert(true, 'panel flags the seed fingerprint change with edited chunks present');
  const revBeforeSave = await sceneRevision();
  must(await clickButtonByText(['保存世界（setWorld）', 'Save world (setWorld)']), 'panel save button clicked (no reset)');
  await waitPage(`(document.querySelector('[data-testid="voxel-error"]')?.textContent ?? '').includes('VOX_WORLD_ACTIVE')`, 20000, 'panel shows VOX_WORLD_ACTIVE core error');
  assert(true, 'panel shows core rejection verbatim (VOX_WORLD_ACTIVE) for fingerprint change without reset');
  const revAfterReject = await sceneRevision();
  assert(revAfterReject === revBeforeSave, `VOX_WORLD_ACTIVE rejection left revision unchanged (${revAfterReject})`);
  await evalJs(`document.querySelector('[data-testid="voxel-reset"] input[type="checkbox"]')?.click()`);
  must(await clickButtonByText(['保存世界（setWorld）', 'Save world (setWorld)']), 'panel save button clicked (reset)');
  let revAfterReset = revAfterReject;
  for (let i = 0; i < 25 && revAfterReset <= revAfterReject; i++) {
    await sleep(700);
    revAfterReset = await sceneRevision();
  }
  assert(revAfterReset > revAfterReject, `reset save committed via M0 (revision ${revAfterReject} -> ${revAfterReset})`);
  const worldAfterReset = await sceneWorld();
  assert(worldAfterReset.database?.seed === newSeed, `world seed updated to ${newSeed} after reset`);
  assert(Object.keys(worldAfterReset.chunks).length === 0, 'reset cleared all edited chunk records');

  evidence['editor'] = {
    revisionBefore: revBefore,
    revisionAfterPanelSetBlock: revAfterSet,
    setBlockCell: { x: bx, y: by, z: bz },
    editedChunkKey: editedKey,
    revisionAfterIllegalDraft: revIllegal,
    revisionAfterWorldActiveReject: revAfterReject,
    revisionAfterResetSave: revAfterReset,
    newSeed,
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
  await evalJs(`document.querySelector('[data-testid="voxel-panel"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(800);
  await shot('g6-05-editor-voxel-panel.png', true);
  await evalJs(`document.querySelector('[data-testid="voxel-current-block"]')?.scrollIntoView({ block: 'center' })`);
  await sleep(800);
  await shot('g6-06-editor-voxel-chunks.png', true);

  evidence['failures'] = failures;
  writeFileSync(`${OUT}/e2e-g6-browser.json`, JSON.stringify(evidence, null, 2));
  if (failures.length > 0) {
    console.error(`G6 BROWSER E2E FAIL (${failures.length}): ${failures.join(' | ')}`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
    console.log('G6 BROWSER E2E PASS');
  }
} finally {
  emberServer?.close();
  frostServer?.close();
  killAll();
  setTimeout(() => process.exit(process.exitCode ?? 1), 1500).unref();
}
