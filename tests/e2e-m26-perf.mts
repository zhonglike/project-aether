// M26 Perf Lab E2E: full chain against a live backend + editor.
// 1) Presets via API: low -> ultra -> persistence across close/reopen;
//    custom settings sanitized (clamped) before storage.
// 2) Benchmark via API (reduced frames, 3 scale tiers): structured
//    report with environment fingerprint, cold/warm P50/P95/P99,
//    scaling curve, worldgen stage shares (TD-032), preview-frame
//    savings (TD-020), terrain patch (TD-021), terrain scale (TD-007),
//    bottleneck findings; evidence class automated-load, GPU
//    NOT_VERIFIED (no renderer in the Core Host process).
// 3) Browser: demo world in the viewport; preset low vs ultra switched
//    through the 性能 panel; live renderer stats (pixel ratio, shadow
//    map, draw calls, triangles) change accordingly — SwiftShader
//    software rendering, labeled as such, never GPU evidence.
// 4) Benchmark via the panel UI; report renders with evidence badges.
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-m26-perf.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9342;
const DATA_DIR = '/tmp/aether-m26-e2e-data';
const OUT = 'docs/evidence/m26';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = { evidenceClass: 'local-real', checks: [] as string[] };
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
async function sceneQuality(sceneId: string): Promise<{ preset: string; settings: Record<string, unknown> } | null> {
  const st = await api('GET', `/api/scenes/${sceneId}/state`);
  const settings = (st['state'] as { settings: Record<string, unknown> }).settings;
  return (settings['quality'] as { preset: string; settings: Record<string, unknown> }) ?? null;
}

// ---- CDP ---------------------------------------------------------------------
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
async function statsText(): Promise<string> {
  return evalJs<string>(`document.querySelector('[data-testid="viewport-stats"]')?.textContent ?? ''`);
}

try {
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M26 Perf Lab E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M26 Perf Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);

  // 1) Presets via API + persistence + custom sanitization.
  const presets = await api('GET', `/api/scenes/${sceneId}/perf/presets`);
  assert(presets['ok'] === true, 'perf presets listed');
  const current0 = presets['current'] as { preset: string };
  assert(current0.preset === 'medium', 'default preset is medium');

  const setLow = await api('POST', `/api/scenes/${sceneId}/perf/preset`, { preset: 'low' });
  assert(setLow['ok'] === true, 'preset low committed via M0');
  const qLow = await sceneQuality(sceneId);
  assert(qLow?.preset === 'low' && qLow.settings['pixelRatio'] === 0.75 && qLow.settings['shadows'] === false, 'scene settings.quality = low (pr 0.75, shadows off)');

  const setUltra = await api('POST', `/api/scenes/${sceneId}/perf/preset`, { preset: 'ultra' });
  assert(setUltra['ok'] === true, 'preset ultra committed via M0');
  const qUltra = await sceneQuality(sceneId);
  assert(qUltra?.preset === 'ultra' && qUltra.settings['pixelRatio'] === 2 && qUltra.settings['shadowMapSize'] === 4096, 'scene settings.quality = ultra (pr 2, shadow 4096)');

  await api('POST', `/api/scenes/${sceneId}/checkpoint`);
  await api('POST', `/api/scenes/${sceneId}/close`);
  await api('POST', `/api/scenes/${sceneId}/open`);
  const qReopen = await sceneQuality(sceneId);
  assert(qReopen?.preset === 'ultra', 'preset persists across save -> close -> reopen');

  const setCustom = await api('POST', `/api/scenes/${sceneId}/perf/preset`, {
    preset: 'custom',
    custom: { pixelRatio: 99, shadows: true, shadowType: 'pcf-soft', shadowMapSize: 100000, terrainLodDistanceScale: 50, anisotropy: 999, toneExposure: 99 },
  });
  assert(setCustom['ok'] === true, 'custom preset committed');
  const qCustom = await sceneQuality(sceneId);
  assert(qCustom?.preset === 'custom' && (qCustom.settings['pixelRatio'] as number) <= 3 && qCustom.settings['shadowMapSize'] === 4096
    && (qCustom.settings['terrainLodDistanceScale'] as number) <= 4 && (qCustom.settings['anisotropy'] as number) <= 16,
    'custom settings sanitized to safe ranges before storage');
  await api('POST', `/api/scenes/${sceneId}/perf/preset`, { preset: 'medium' });

  // Demo world so the viewport renders real content with shadow casters.
  const demoRes = await api('GET', `/api/scenes/${sceneId}/world/demo`);
  const gen = await api('POST', `/api/scenes/${sceneId}/world/generate`, { blueprint: demoRes['blueprint'] });
  assert(gen['ok'] === true, 'demo world generated for viewport rendering');

  // 2) Benchmark via API (reduced frames; full evidence run is separate).
  const run = await api('POST', `/api/scenes/${sceneId}/perf/run`, {
    measuredFrames: 60, warmupFrames: 20,
    scaleTierIds: ['scale-small', 'scale-medium', 'scale-large'],
    worldgen: true, preview: true, terrain: true, legacyDryRun: true,
  });
  assert(run['ok'] === true, 'benchmark run via API');
  const report = run['report'] as Record<string, unknown>;
  const env = report['environment'] as { evidenceClass: string; gpuStatus: string; fingerprintHash: string; cpuModel: string };
  assert(env.evidenceClass === 'automated-load' && env.gpuStatus === 'NOT_VERIFIED', 'Core Host benchmark labeled automated-load, GPU NOT_VERIFIED');
  assert(/^[0-9a-f]{64}$/.test(env.fingerprintHash) && /^[0-9a-f]{64}$/.test(report['reportHash'] as string) && /^[0-9a-f]{64}$/.test(report['configHash'] as string), 'environment fingerprint + config + report hashes present');
  const scenes = report['scenes'] as { warmFrame: { p50: number; p95: number; p99: number; max: number }; coldFrame: { p95: number } }[];
  assert(scenes.length >= 5 && scenes.every((s) => s.warmFrame.p99 >= s.warmFrame.p95 && s.warmFrame.p95 >= s.warmFrame.p50 && s.warmFrame.max >= s.warmFrame.p99), 'reference scenes carry cold/warm P50/P95/P99/max');
  const scaling = report['scaling'] as { entities: number }[];
  assert(scaling.length === 3 && scaling[0]!.entities < scaling[1]!.entities && scaling[1]!.entities < scaling[2]!.entities, 'scaling curve has 3 increasing tiers');
  const presetCmp = report['presets'] as { preset: string; shadowMapBytes: number; framebufferBytes: number }[];
  assert(presetCmp.length === 4 && presetCmp.find((p) => p.preset === 'ultra')!.shadowMapBytes > presetCmp.find((p) => p.preset === 'low')!.shadowMapBytes, 'preset comparison: ultra shadow memory > low');
  const worldgen = report['worldgen'] as { stagesMs: Record<string, number>; stageShares: { stage: string }[]; totalMs: number };
  for (const stage of ['parse-validate+terrain-mirror', 'asset-sourcing', 'placement', 'commit']) {
    assert(typeof worldgen.stagesMs[stage] === 'number', `worldgen stage timed: ${stage}`);
  }
  assert(worldgen.stageShares.length >= 4 && worldgen.totalMs > 0, 'worldgen stage shares recorded (TD-032 attribution)');
  const previewFrames = report['previewFrames'] as { meanSavingPct: number; entityCount: number };
  assert(previewFrames.entityCount >= 500 && previewFrames.meanSavingPct > 50, `preview delta frames save >50% bytes at ${previewFrames.entityCount} entities (TD-020)`);
  const terrainPatch = report['terrainPatch'] as { terrainPatched: boolean; fullReload: boolean; statePreserved: boolean; speedup: number };
  assert(terrainPatch.terrainPatched && !terrainPatch.fullReload && terrainPatch.statePreserved, 'terrain patch without full reload, state preserved (TD-021)');
  const terrainScale = report['terrainScale'] as { cells: number; gridBytes: number }[];
  assert(terrainScale.length === 4 && terrainScale[3]!.gridBytes > terrainScale[0]!.gridBytes, 'terrain scale baseline recorded 65..513 (TD-007)');
  const bottlenecks = report['bottlenecks'] as { id: string }[];
  assert(bottlenecks.some((b) => b.id === 'BN-WORLDGEN'), 'bottleneck findings include BN-WORLDGEN with method/evidence/disposition');
  const reportAgain = await api('GET', `/api/scenes/${sceneId}/perf/report`);
  assert((reportAgain['report'] as { reportHash: string }).reportHash === report['reportHash'], 'perf/report returns the last run');
  evidence['apiBenchmark'] = { reportHash: report['reportHash'], worldgenTotalMs: worldgen.totalMs, stagesMs: worldgen.stagesMs, previewSavingPct: previewFrames.meanSavingPct, terrainPatchSpeedup: terrainPatch.speedup };
  writeFileSync(`${OUT}/api-benchmark-report.json`, JSON.stringify(report, null, 2));

  // 3) Browser: preset switching changes live renderer stats.
  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t00 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string; type: string }[];
      } catch { /* retry */ }
      if (Date.now() - t00 > 20000) throw new Error('chrome CDP timeout');
      await sleep(300);
    }
  })();
  const page = targets.find((t) => t.type === 'page') ?? targets[0]!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=perf&cam=-70,40,60&target=0,0,0` });
  await waitPage(`document.querySelector('[data-testid="perf-panel"]')`, 90000, 'perf panel');
  await waitPage(`document.querySelector('[data-testid="viewport-stats"]')`, 60000, 'viewport stats');
  const rendererString = await evalJs<string>(`(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); const ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'; })()`);
  evidence['browserRenderer'] = rendererString;
  assert(/swiftshader/i.test(rendererString), `browser renderer is SwiftShader (labeled, not GPU evidence): ${rendererString}`);

  await evalJs(`document.querySelector('[data-testid="perf-preset-low"] button').click()`);
  await waitPage(`document.querySelector('[data-testid="viewport-stats"]')?.textContent.includes('quality low')`, 30000, 'low preset applied in viewport');
  await sleep(1500);
  const lowStats = await statsText();
  assert(lowStats.includes('pr 0.75') && lowStats.includes('shadow off'), `low preset live: ${lowStats.replace(/\n/g, ' ')}`);
  await shot('m26-01-preset-low.png');

  await evalJs(`document.querySelector('[data-testid="perf-preset-ultra"] button').click()`);
  await waitPage(`document.querySelector('[data-testid="viewport-stats"]')?.textContent.includes('quality ultra')`, 30000, 'ultra preset applied in viewport');
  await sleep(1500);
  const ultraStats = await statsText();
  assert(ultraStats.includes('pr 2') && ultraStats.includes('shadow 4096'), `ultra preset live: ${ultraStats.replace(/\n/g, ' ')}`);
  const draws = (s: string) => Number(/(\d+) draws/.exec(s)?.[1] ?? 0);
  const tris = (s: string) => Number(/(\d+) tris/.exec(s)?.[1] ?? 0);
  assert(draws(ultraStats) > 0 && tris(ultraStats) > 0, 'renderer reports real draw calls and triangles');
  assert(draws(ultraStats) >= draws(lowStats), 'ultra draws at least as many calls as low (shadow pass active)');
  evidence['browserPresetStats'] = { low: lowStats, ultra: ultraStats };
  await shot('m26-02-preset-ultra.png');

  const qBrowser = await sceneQuality(sceneId);
  assert(qBrowser?.preset === 'ultra', 'panel preset switch persisted to scene settings');

  // 4) Benchmark through the panel UI.
  await evalJs(`document.querySelector('[data-testid="perf-run"] button').click()`);
  await waitPage(`document.querySelector('[data-testid="perf-report"]')`, 600000, 'panel benchmark report');
  const reportText = await evalJs<string>(`document.querySelector('[data-testid="perf-report"]').textContent`);
  assert(reportText.includes('GPU NOT_VERIFIED'), 'panel report shows GPU NOT_VERIFIED badge');
  assert(reportText.includes('BN-WORLDGEN'), 'panel report shows bottleneck findings');
  assert(reportText.includes('TD-032') && reportText.includes('TD-020') && reportText.includes('TD-021') && reportText.includes('TD-007'), 'panel report covers TD-032/020/021/007');
  await evalJs(`document.querySelector('[data-testid="perf-report"]').scrollIntoView({ block: 'start' })`);
  await sleep(1200);
  await shot('m26-03-panel-report.png');

  evidence['screenshots'] = ['m26-01-preset-low.png', 'm26-02-preset-ultra.png', 'm26-03-panel-report.png'];
  evidence['rendering'] = 'SwiftShader software WebGL2 (software-rendering baseline; NOT GPU performance evidence)';
  writeFileSync(`${OUT}/e2e-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('\nM26 PERF LAB E2E PASS');
} finally {
  killAll();
}
