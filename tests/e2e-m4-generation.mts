// M4 generation E2E: full chain against a live backend + editor.
// 1) test-double texture task -> quarantine -> place via M0 -> commercial
//    export blocked -> license verified CC0 -> commercial export passes.
// 2) failure injection: bad output + cancel leave the library untouched.
// 3) agent-mediated channel: task created via API, fulfilled by writing
//    the receipt + REAL agent-generated webp sample into the channel
//    result dir (as the main agent would), asset lands in quarantine.
// 4) browser: AI 生成 panel renders providers/tasks; screenshot evidence.
// Run: npx tsx tests/e2e-m4-generation.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9337;
const DATA_DIR = '/tmp/aether-m4-e2e-data';
const OUT = 'docs/evidence/m4';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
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
async function cmd(sceneId: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `m4e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

interface TaskInfo { taskId: string; status: string; errorCode?: string; outputs: { assetId: string; contentHash: string; menu: string }[]; snapshot: { versionHash: string } }
async function waitTask(sceneId: string, taskId: string, timeoutMs = 60000): Promise<TaskInfo> {
  const t0 = Date.now();
  for (;;) {
    const r = await api('GET', `/api/scenes/${sceneId}/generation/tasks`);
    const t = (r['tasks'] as TaskInfo[]).find((x) => x.taskId === taskId);
    if (t && ['succeeded', 'failed', 'cancelled'].includes(t.status)) return t;
    if (Date.now() - t0 > timeoutMs) throw new Error(`task ${taskId} timeout (status ${t?.status})`);
    await sleep(300);
  }
}

const CC0_TERMS = { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] };
function verifiedCc0Record(): Record<string, unknown> {
  const layer = { licenseId: 'CC0-1.0', licenseName: 'CC0 1.0 Universal', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', terms: CC0_TERMS, verification: 'verified' };
  return {
    asset: layer, modelWeights: layer, modelCode: layer, generatedOutput: layer,
    author: 'Verified Provider', sourceUrl: 'https://example.org/terms',
    acquiredAt: new Date().toISOString(), verifiedBy: 'e2e-manual-verification', modificationHistory: [],
  };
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

try {
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'M4 Generation E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M4 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'entity.create', { entityId: 'wallSlot', name: 'Wall Slot' });
  await cmd(sceneId, 'entity.create', { entityId: 'grassSlot', name: 'Grass Slot' });

  // Providers list: honest labels.
  const providers = await api('GET', `/api/scenes/${sceneId}/generation/providers`);
  const plist = providers['providers'] as { id: string; verification: string; credentialConfigured: boolean }[];
  assert(plist.some((p) => p.id === 'test-double' && p.verification === 'TEST_DOUBLE'), 'test-double labeled TEST_DOUBLE');
  assert(plist.some((p) => p.id === 'muse-agent-media' && p.verification === 'PARTIALLY_VERIFIED'), 'agent provider labeled PARTIALLY_VERIFIED');
  assert(plist.some((p) => p.id === 'openai-images' && p.verification === 'UNVERIFIED' && !p.credentialConfigured), 'declared API provider UNVERIFIED without credential');

  // 1) test-double texture -> quarantine -> place -> export blocked -> verify -> passes.
  const created = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'texture', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'mossy stone wall texture', params: { seed: 42 },
  });
  assert(created['ok'] === true, 'generation task created');
  const task1 = await waitTask(sceneId, (created['task'] as TaskInfo).taskId);
  assert(task1.status === 'succeeded' && task1.outputs.length === 1, 'test-double task succeeded with one output');
  assert(task1.outputs[0]!.menu === 'unverified', 'generated asset in quarantine (never auto-commercial)');
  const genId = task1.outputs[0]!.assetId;
  const genHash = task1.outputs[0]!.contentHash;
  await cmd(sceneId, 'asset.place', { entityId: 'wallSlot', assetId: genId, contentHash: genHash });
  const exp1 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp1['ok'] === false, 'commercial export blocked by quarantined generated asset');
  const setLic = await api('POST', `/api/scenes/${sceneId}/library/${genId}/license`, { license: verifiedCc0Record(), note: 'terms verified (e2e)' });
  assert(setLic['ok'] === true, 'license verification recorded');
  const exp2 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp2['ok'] === true, 'commercial export passes after license verification');

  // 2) failure injection: bad output + cancel leave library untouched.
  const libBefore = await api('GET', `/api/scenes/${sceneId}/library`);
  const countBefore = (libBefore['entries'] as unknown[]).length;
  const bad = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'bad', params: { testMode: 'bad-output' },
  });
  const badTask = await waitTask(sceneId, (bad['task'] as TaskInfo).taskId);
  assert(badTask.status === 'failed' && badTask.errorCode === 'OUTPUT_INVALID', 'bad output fails OUTPUT_INVALID');
  const slow = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'image', providerId: 'test-double', modelId: 'fixture-v1', prompt: 'slow', params: { testDelayMs: 3000 },
  });
  const slowId = (slow['task'] as TaskInfo).taskId;
  await sleep(400);
  const cancelled = await api('POST', `/api/scenes/${sceneId}/generation/tasks/${slowId}/cancel`);
  assert(cancelled['ok'] === true, 'cancel accepted');
  const slowTask = await waitTask(sceneId, slowId);
  assert(slowTask.status === 'cancelled', 'slow task cancelled');
  const libAfter = await api('GET', `/api/scenes/${sceneId}/library`);
  assert((libAfter['entries'] as unknown[]).length === countBefore, 'library untouched by failed/cancelled tasks');

  // Declared provider without credential -> CREDENTIALS_MISSING.
  const cred = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'image', providerId: 'openai-images', modelId: 'gpt-image-1', prompt: 'castle',
  });
  const credTask = await waitTask(sceneId, (cred['task'] as TaskInfo).taskId);
  assert(credTask.status === 'failed' && credTask.errorCode === 'CREDENTIALS_MISSING', 'declared provider fails CREDENTIALS_MISSING (no fake generation)');

  // 3) agent-mediated channel with the REAL sample.
  const agentCreated = await api('POST', `/api/scenes/${sceneId}/generation/tasks`, {
    kind: 'texture', providerId: 'muse-agent-media', modelId: 'muse-media-image',
    prompt: 'seamless tileable grass ground texture for a game, top-down',
  });
  const agentTaskId = (agentCreated['task'] as TaskInfo).taskId;
  const channelDir = path.join(DATA_DIR, 'projects', projectId, 'scenes', sceneId, 'generation', 'agent-channel');
  const manifestPath = path.join(channelDir, 'requests', `${agentTaskId}.json`);
  const t0 = Date.now();
  while (!existsSync(manifestPath)) {
    if (Date.now() - t0 > 20000) throw new Error('agent manifest not written');
    await sleep(200);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { promptVersionHash: string; resultDir: string };
  const samplePath = path.resolve('samples/agent-generated/media-generation-grass-texture-0-e6ba66b2-9f1d-448e-ae9a-2e8be657d911.webp');
  const sampleBytes = readFileSync(samplePath);
  mkdirSync(manifest.resultDir, { recursive: true });
  writeFileSync(path.join(manifest.resultDir, 'grass.webp'), sampleBytes);
  writeFileSync(path.join(manifest.resultDir, 'receipt.json'), JSON.stringify({
    taskId: agentTaskId,
    promptVersionHash: manifest.promptVersionHash,
    generatedAt: new Date().toISOString(),
    toolInfo: 'Muse media generation tool (main agent), webp output; e2e fulfilment with pre-generated sample',
    files: [{ name: 'grass.webp', sha256: createHash('sha256').update(sampleBytes).digest('hex'), byteLength: sampleBytes.length }],
  }, null, 2));
  const agentTask = await waitTask(sceneId, agentTaskId);
  assert(agentTask.status === 'succeeded', 'agent-mediated task succeeded via file channel');
  assert(agentTask.outputs[0]!.menu === 'unverified', 'real agent-generated asset quarantined (Meta terms unverified)');
  await cmd(sceneId, 'asset.place', { entityId: 'grassSlot', assetId: agentTask.outputs[0]!.assetId, contentHash: agentTask.outputs[0]!.contentHash });
  const exp3 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp3['ok'] === false, 'commercial export blocked by agent-generated asset (correct behavior)');
  const exp4 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: false });
  assert(exp4['ok'] === true, 'non-commercial export passes with agent-generated asset');

  // 4) Browser: generation panel.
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=generation` });
  await waitPage(`window.__aetherGeneration`, 90000, 'generation panel');
  await waitPage(`document.body.innerText.includes('AI 生成')`, 30000, 'generation panel visible');
  await evalJs(`window.__aetherGeneration.refresh()`);
  await sleep(800);
  const uiState = await evalJs<{ tasks: { status: string }[]; providers: string[] }>(`window.__aetherGeneration.state()`);
  assert(uiState.providers.includes('muse-agent-media'), 'panel lists agent provider');
  assert(uiState.tasks.some((t) => t.status === 'succeeded'), 'panel shows succeeded tasks');
  await waitPage(`document.body.innerText.includes('待核验（隔离区）')`, 15000, 'quarantine badge visible');
  await shot('m4-01-generation-panel.png');

  // UI-created task through the panel hook.
  const uiCreate = await evalJs<{ ok: boolean }>(`window.__aetherGeneration.create('test-double', 'texture', 'ui-created brick texture')`);
  assert(uiCreate.ok === true, 'task created from editor panel');
  await sleep(1500);
  await evalJs(`window.__aetherGeneration.refresh()`);
  await sleep(800);
  await shot('m4-02-generation-tasks.png');

  console.log('\nM4 GENERATION E2E PASS');
} finally {
  killAll();
}
