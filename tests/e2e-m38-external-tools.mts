// M38 external-tools E2E: full chain against a live backend + editor.
// 1) registry probes (ffmpeg/python3 real, Blender honest unavailable).
// 2) python3 OBJ->GLB real execution -> M2/M36/M16 governance -> quarantine
//    -> M0 placement -> commercial export blocked -> manual license
//    verification -> commercial export passes.
// 3) custom Node CLI tool with part-intersection output: quality warning
//    visible in export result + LICENSES manifest.
// 4) fault injection: crash / timeout / defective output / symlink output
//    all fail explicitly with zero library pollution.
// 5) ffmpeg real transcode.
// 6) browser: 外部工具 panel runs a task via UI hook; screenshots.
// Evidence classes: REAL LOCAL TOOL EXECUTION throughout (no remote calls).
// Run: npx tsx tests/e2e-m38-external-tools.mts
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { layerFromCatalog } from '../packages/engine-core/src/index.js';
import { MeshBuilder, writeGlb } from '../packages/modeling/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9339;
const DATA_DIR = '/tmp/aether-m38-e2e-data';
const OUT = 'docs/evidence/m38';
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
    command: { commandId: `m38e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

interface ToolTaskInfo {
  taskId: string; status: string; errorCode?: string; error?: string;
  outputs: { assetId: string; contentHash: string; menu: string; name: string }[];
  evidenceClass: string;
}
async function waitToolTask(sceneId: string, taskId: string, timeoutMs = 90000): Promise<ToolTaskInfo> {
  const t0 = Date.now();
  for (;;) {
    const r = await api('GET', `/api/scenes/${sceneId}/external-tools/tasks`);
    const t = (r['tasks'] as ToolTaskInfo[]).find((x) => x.taskId === taskId);
    if (t && ['succeeded', 'failed', 'cancelled'].includes(t.status)) return t;
    if (Date.now() - t0 > timeoutMs) throw new Error(`tool task ${taskId} timeout (status ${t?.status})`);
    await sleep(300);
  }
}
async function runTool(sceneId: string, body: Record<string, unknown>): Promise<ToolTaskInfo> {
  const created = await api('POST', `/api/scenes/${sceneId}/external-tools/tasks`, body);
  assert(created['ok'] === true, `tool task created (${body['toolId']}/${body['operationId']})`);
  return waitToolTask(sceneId, (created['task'] as ToolTaskInfo).taskId);
}
async function libraryCount(sceneId: string): Promise<number> {
  const lib = await api('GET', `/api/scenes/${sceneId}/library`);
  return (lib['entries'] as unknown[]).length;
}
async function libraryEntry(sceneId: string, assetId: string): Promise<Record<string, unknown>> {
  const lib = await api('GET', `/api/scenes/${sceneId}/library`);
  const entry = (lib['entries'] as Record<string, unknown>[]).find((e) => e['assetId'] === assetId);
  if (!entry) throw new Error(`library entry ${assetId} not found`);
  return entry;
}

function cc0License(): Record<string, unknown> {
  return {
    asset: layerFromCatalog('CC0-1.0'),
    author: 'M38 E2E',
    sourceUrl: 'https://example.org/m38-e2e',
    acquiredAt: new Date().toISOString(),
    verifiedBy: 'manual:e2e',
    modificationHistory: [],
  };
}

function objCube(): string {
  return [
    'o cube',
    'v -0.5 0 -0.5', 'v 0.5 0 -0.5', 'v 0.5 1 -0.5', 'v -0.5 1 -0.5',
    'v -0.5 0 0.5', 'v 0.5 0 0.5', 'v 0.5 1 0.5', 'v -0.5 1 0.5',
    'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
    'vn 0 0 1', 'vn 0 0 -1', 'vn 1 0 0', 'vn -1 0 0', 'vn 0 1 0', 'vn 0 -1 0',
    'usemtl plain',
    'f 5/1/1 6/2/1 7/3/1 8/4/1',
    'f 2/1/2 1/2/2 4/3/2 3/4/2',
    'f 6/1/3 2/2/3 3/3/3 7/4/3',
    'f 1/1/4 5/2/4 8/3/4 4/4/4',
    'f 8/1/5 7/2/5 3/3/5 4/4/5',
    'f 1/1/6 2/2/6 6/3/6 5/4/6',
  ].join('\n');
}

function overlappingGlb(): Uint8Array {
  const b = new MeshBuilder();
  b.beginSolid('a');
  b.beginGroup('a', 0);
  b.box(-0.25, 0.5, 0, 1, 1, 1);
  b.beginSolid('b');
  b.beginGroup('b', 0);
  b.box(0.25, 0.5, 0, 1, 1, 1, [0, 0, 0.5, 0.5]);
  return writeGlb(b.build('kitbash', [{ name: 'plain', baseColor: [0.7, 0.5, 0.3, 1], metallic: 0, roughness: 0.9 }]));
}

function defectiveGlb(): Uint8Array {
  const b = new MeshBuilder();
  b.beginSolid('box');
  b.beginGroup('box', 0);
  b.box(0, 0.5, 0, 1, 1, 1);
  const mesh = b.build('broken', [{ name: 'plain', baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1 }]);
  mesh.indices = mesh.indices.subarray(0, 30);
  mesh.groups[0]!.triangleCount = 10;
  mesh.solids![0]!.triangleCount = 10;
  return writeGlb(mesh);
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
  const proj = await api('POST', '/api/projects', { name: 'M38 External Tools E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M38 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'entity.create', { entityId: 'slot1', name: 'Slot 1' });
  await cmd(sceneId, 'entity.create', { entityId: 'slot2', name: 'Slot 2' });
  await cmd(sceneId, 'component.set', { entityId: 'slot2', componentType: 'Transform', fields: { position: { x: 3, y: 0, z: 0 } } });

  // 1) Registry probes.
  await api('POST', `/api/scenes/${sceneId}/external-tools/probe`, {});
  const toolsRes = await api('GET', `/api/scenes/${sceneId}/external-tools`);
  const tools = toolsRes['tools'] as { definition: { id: string }; status: string; version?: string; probeDetail?: string }[];
  const byId = new Map(tools.map((t) => [t.definition.id, t]));
  assert(byId.get('ffmpeg')?.status === 'available' && Boolean(byId.get('ffmpeg')?.version), `ffmpeg available (v${byId.get('ffmpeg')?.version})`);
  assert(byId.get('python3')?.status === 'available', 'python3 available');
  const blender = byId.get('blender')!;
  if (blender.status === 'unavailable') {
    assert((blender.probeDetail ?? '').includes('not found'), 'Blender honestly unavailable (not installed in this environment)');
  } else {
    assert(Boolean(blender.version), 'Blender available with probed version');
  }
  evidence['tools'] = tools.map((t) => ({ id: t.definition.id, status: t.status, version: t.version ?? null }));

  // 2) Import OBJ input, convert with python3, governance, placement, export gates.
  const objImport = await api('POST', `/api/scenes/${sceneId}/library/import`, {
    name: 'cube.obj',
    base64: Buffer.from(objCube()).toString('base64'),
    license: cc0License(),
  });
  assert(objImport['ok'] === true, 'OBJ input imported');
  const objEntry = objImport['entry'] as { assetId: string };
  const convTask = await runTool(sceneId, {
    toolId: 'python3',
    operationId: 'obj-to-glb',
    inputs: [{ assetId: objEntry.assetId, role: 'input', name: 'cube.obj' }],
  });
  assert(convTask.status === 'succeeded', 'python3 obj-to-glb succeeded (real local execution)');
  assert(convTask.evidenceClass === 'local-real', 'evidence class local-real');
  assert(convTask.outputs[0]!.menu === 'unverified', 'tool output quarantined (license unverified)');
  const convEntry = await libraryEntry(sceneId, convTask.outputs[0]!.assetId);
  const convMeta = (convEntry['metadata'] as Record<string, unknown>)['externalTool'] as { toolId: string; taskId: string; outputHash: string };
  assert(convMeta.toolId === 'python3' && convMeta.outputHash === convEntry['contentHash'], 'external-tool provenance recorded (tool/task/hash)');
  const convQuality = (convEntry['metadata'] as Record<string, unknown>)['quality'] as { reportHash: string; verdict: string };
  assert(convQuality.verdict === 'pass' && Boolean(convQuality.reportHash), 'M36 quality summary recorded on library entry');

  await cmd(sceneId, 'asset.place', { entityId: 'slot1', assetId: convTask.outputs[0]!.assetId, contentHash: convTask.outputs[0]!.contentHash });
  const blockedExport = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(blockedExport['ok'] === false && (blockedExport['blocked'] as unknown[]).length > 0, 'commercial export blocked while tool output unverified');
  const nonCommercial = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: false });
  assert(nonCommercial['ok'] === true, 'non-commercial export passes with manifest');
  assert((nonCommercial['licensesManifest'] as string).includes('Quality report:'), 'manifest carries quality report hash');

  const licenseUpdate = await api('POST', `/api/scenes/${sceneId}/library/${convTask.outputs[0]!.assetId}/license`, {
    license: cc0License(),
    note: 'manually verified in M38 E2E',
  });
  assert(licenseUpdate['ok'] === true, 'license manually verified');
  const commercial = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(commercial['ok'] === true, 'commercial export passes after license verification');

  // 3) Custom Node tool with part-intersection output: warning stays visible.
  const kitbashPath = `${DATA_DIR}/kitbash.glb`;
  writeFileSync(kitbashPath, overlappingGlb());
  const copyScript = `${DATA_DIR}/copy-tool.mjs`;
  writeFileSync(copyScript, `import * as fs from 'node:fs';\nfs.copyFileSync(process.argv[2], process.argv[3]);\n`);
  const reg = await api('POST', `/api/scenes/${sceneId}/external-tools/register`, {
    definition: {
      id: 'kitbash-tool',
      displayName: 'Kitbash Tool',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      operations: [{
        id: 'make', description: 'emit kitbash model', inputKinds: [], outputKinds: ['model'],
        argsTemplate: [copyScript, kitbashPath, '{output}'], defaultOutputName: 'kitbash.glb',
      }],
    },
  });
  assert(reg['ok'] === true, 'custom Node tool registered');
  const kitTask = await runTool(sceneId, { toolId: 'kitbash-tool', operationId: 'make' });
  assert(kitTask.status === 'succeeded', 'kitbash tool task succeeded (warning, not error)');
  await cmd(sceneId, 'asset.place', { entityId: 'slot2', assetId: kitTask.outputs[0]!.assetId, contentHash: kitTask.outputs[0]!.contentHash });
  const warnExport = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: false });
  const qualityWarnings = warnExport['qualityWarnings'] as { name: string; warnings: { type: string }[] }[];
  assert(qualityWarnings.some((q) => q.warnings.some((w) => w.type === 'part-intersection')), 'part-intersection warning visible in export result');
  assert((warnExport['licensesManifest'] as string).includes('Quality warning [part-intersection]'), 'part-intersection warning in LICENSES manifest');

  // 4) Fault injection: crash / timeout / defective / symlink -> zero pollution.
  const crashScript = `${DATA_DIR}/crash.mjs`;
  writeFileSync(crashScript, `console.error('boom'); process.exit(3);\n`);
  const sleepScript = `${DATA_DIR}/sleep.mjs`;
  writeFileSync(sleepScript, `setTimeout(() => {}, 30000);\n`);
  const badPath = `${DATA_DIR}/bad.glb`;
  writeFileSync(badPath, defectiveGlb());
  const symlinkScript = `${DATA_DIR}/symlink.mjs`;
  writeFileSync(symlinkScript, `import * as fs from 'node:fs';\nfs.symlinkSync('/etc/passwd', process.argv[2]);\n`);
  const faultDefs: [string, string[], string][] = [
    ['crash-tool', [crashScript], 'out.txt'],
    ['sleep-tool', [sleepScript], 'out.txt'],
    ['bad-tool', [copyScript, badPath, '{output}'], 'bad.glb'],
    ['link-tool', [symlinkScript, '{output}'], 'link.bin'],
  ];
  for (const [id, argsTemplate, outName] of faultDefs) {
    const r = await api('POST', `/api/scenes/${sceneId}/external-tools/register`, {
      definition: {
        id, displayName: id, transport: 'cli', supportLevel: 'partial', executable: 'node', versionArgs: ['--version'],
        operations: [{ id: 'run', description: 'fault', inputKinds: [], outputKinds: ['model'], argsTemplate, defaultOutputName: outName }],
      },
    });
    assert(r['ok'] === true, `${id} registered`);
  }
  const countBeforeFaults = await libraryCount(sceneId);
  const crashTask = await runTool(sceneId, { toolId: 'crash-tool', operationId: 'run' });
  assert(crashTask.status === 'failed' && crashTask.errorCode === 'TOOL_FAILED', `crash -> TOOL_FAILED (${crashTask.error?.slice(0, 60)})`);
  const sleepTask = await runTool(sceneId, { toolId: 'sleep-tool', operationId: 'run', params: { timeoutMs: 500 }, maxAttempts: 1 });
  assert(sleepTask.status === 'failed' && sleepTask.errorCode === 'TIMEOUT', 'sleep -> TIMEOUT');
  const badTask = await runTool(sceneId, { toolId: 'bad-tool', operationId: 'run' });
  assert(badTask.status === 'failed' && badTask.errorCode === 'OUTPUT_INVALID', 'defective GLB -> OUTPUT_INVALID');
  const linkTask = await runTool(sceneId, { toolId: 'link-tool', operationId: 'run' });
  assert(linkTask.status === 'failed' && linkTask.errorCode === 'SYMLINK_REJECTED', 'symlink output -> SYMLINK_REJECTED');
  assert((await libraryCount(sceneId)) === countBeforeFaults, 'library untouched by all fault-injection tasks');

  // 5) ffmpeg real transcode.
  const wavPath = `${DATA_DIR}/tone.wav`;
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-ar', '8000', '-ac', '1', '-acodec', 'pcm_u8', wavPath], { stdio: 'ignore' });
  const wavImport = await api('POST', `/api/scenes/${sceneId}/library/import`, {
    name: 'tone.wav',
    base64: (await import('node:fs')).readFileSync(wavPath).toString('base64'),
    license: cc0License(),
  });
  assert(wavImport['ok'] === true, 'WAV input imported');
  const wavTask = await runTool(sceneId, {
    toolId: 'ffmpeg',
    operationId: 'transcode-wav',
    inputs: [{ assetId: (wavImport['entry'] as { assetId: string }).assetId, role: 'input', name: 'tone.wav' }],
  });
  assert(wavTask.status === 'succeeded' && wavTask.outputs[0]!.menu === 'unverified', 'ffmpeg transcode succeeded into quarantine');

  // 6) Browser: external tools panel.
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=tools&cam=6,4,8&target=1,0.5,0` });
  await waitPage(`window.__aetherExternalTools`, 90000, 'external tools panel');
  await waitPage(`document.body.innerText.includes('外部工具')`, 30000, 'tools panel visible');
  await waitPage(`window.__aetherExternalTools.tools.some(t => t.id === 'ffmpeg' && t.status === 'available')`, 30000, 'ffmpeg available in panel');
  await sleep(2500);
  await shot('m38-01-tools-panel.png');

  await evalJs(`window.__aetherExternalTools.selectTool('python3', 'inspect-model')`);
  await sleep(400);
  await evalJs(`window.__aetherExternalTools.setInputAsset(${JSON.stringify(objEntry.assetId)})`);
  await sleep(400);
  await evalJs(`window.__aetherExternalTools.createTask()`);
  await waitPage(`window.__aetherExternalTools.tasks.some(t => t.toolId === 'python3' && t.operationId === 'inspect-model' && t.status === 'succeeded')`, 60000, 'panel task succeeded');
  await waitPage(`document.body.innerText.includes('本地真实执行')`, 15000, 'evidence class visible in panel');
  await evalJs(`[...document.querySelectorAll('div')].find(d => d.textContent === '工具任务')?.scrollIntoView({ block: 'start' })`);
  await sleep(800);
  await shot('m38-02-tools-tasks.png');

  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=tools&cam=-6,3,-7&target=1,0.5,0` });
  await waitPage(`window.__aetherExternalTools`, 90000, 'tools panel (angle 2)');
  await sleep(3000);
  await shot('m38-03-viewport-angle2.png');

  evidence['screenshots'] = ['m38-01-tools-panel.png', 'm38-02-tools-tasks.png', 'm38-03-viewport-angle2.png'];
  evidence['rendering'] = 'SwiftShader software WebGL2 (not GPU evidence)';
  writeFileSync(`${OUT}/e2e-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('\nM38 EXTERNAL TOOLS E2E PASS');
} finally {
  killAll();
}
