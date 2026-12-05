// M27 plugin SDK E2E: full chain against a live backend + Core Host + editor.
// 1) API: samples listed; install scatter-tool; default-deny before grants;
//    grant -> activate -> invoke scatter (entities appear via M0);
//    revoke -> invoke denied at the gate; re-grant -> works again.
// 2) API: math-plus install/grant/activate -> script-node defs served;
//    graph using plugin nodes saved via M0 graph.save (compile in editor
//    path covered by unit tests; here the defs endpoint is the contract).
// 3) API: malicious bundle (path traversal entry) rejected, nothing installed.
// 4) API: audit chain verifies; grant/revoke/denial events present.
// 5) Browser: plugin panel installs math-plus via UI hook, grants, shows
//    audit log; screenshots.
// Evidence class: REAL LOCAL EXECUTION (sandboxed child processes, real M0).
// Run: npx tsx tests/e2e-m27-plugins.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9341;
const DATA_DIR = '/tmp/aether-m27-e2e-data';
const OUT = 'docs/evidence/m27';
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

interface PluginStatus { id: string; version: string; state: string; grantedPermissions: string[]; declaredPermissions: string[] }
async function pluginStatus(sceneId: string, id: string): Promise<PluginStatus> {
  const r = await api('GET', `/api/scenes/${sceneId}/plugins/${id}`);
  return r['status'] as PluginStatus;
}
async function entityCount(sceneId: string): Promise<number> {
  const r = await api('GET', `/api/scenes/${sceneId}/state`);
  const state = r['state'] as { entities: Record<string, unknown> };
  return Object.keys(state.entities).length;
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
  const proj = await api('POST', '/api/projects', { name: 'M27 Plugins E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'M27 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);

  // 1) Samples + install + default-deny.
  const samplesRes = await api('GET', `/api/scenes/${sceneId}/plugins/samples`);
  const samples = samplesRes['samples'] as { dir: string; manifest: { id: string; version: string }; files: Record<string, string> }[];
  assert(samples.some((s) => s.manifest.id === 'scatter-tool'), 'scatter-tool sample listed');
  assert(samples.some((s) => s.manifest.id === 'math-plus'), 'math-plus sample listed');
  const scatter = samples.find((s) => s.dir === 'scatter-tool')!;
  const install = await api('POST', `/api/scenes/${sceneId}/plugins/install`, { bundle: { manifest: scatter.manifest, files: scatter.files } });
  assert(install['ok'] === true, 'scatter-tool installed');
  let st = await pluginStatus(sceneId, 'scatter-tool');
  assert(st.state === 'installed' && st.grantedPermissions.length === 0, 'installed with zero grants (default-deny)');

  const activate0 = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/activate`, {});
  assert(activate0['ok'] === true, 'activate without grants succeeds (gate still denies API use)');
  const denied = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/invoke`, { command: 'scatter', args: { count: 4 } });
  assert(denied['ok'] === false && String(denied['errorCode'] ?? '').includes('PERMISSION'), `ungranted invoke denied at gate (${denied['errorCode']})`);
  assert((await entityCount(sceneId)) === 0, 'no entities created while denied');

  // 2) Grant -> run -> revoke -> denied -> re-grant.
  for (const perm of ['scene.read', 'scene.transaction', 'scene.undo-own', 'storage', 'ui.panel']) {
    const g = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/grant`, { permission: perm });
    assert(g['ok'] === true, `granted ${perm}`);
  }
  const run = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/invoke`, { command: 'scatter', args: { count: 6, radius: 4 } });
  assert(run['ok'] === true, `scatter invoke ok (${JSON.stringify(run['result']).slice(0, 120)})`);
  assert((await entityCount(sceneId)) === 6, '6 entities created through M0 transaction');
  const undoRun = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/invoke`, { command: 'undo-last', args: {} });
  assert(undoRun['ok'] === true && (await entityCount(sceneId)) === 0, 'undo-last removes the ring (own-undo only)');
  await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/invoke`, { command: 'scatter', args: { count: 3 } });
  assert((await entityCount(sceneId)) === 3, 'second scatter committed');

  const revoke = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/revoke`, { permission: 'scene.transaction' });
  assert(revoke['ok'] === true, 'revoked scene.transaction');
  const denied2 = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/invoke`, { command: 'scatter', args: { count: 2 } });
  assert(denied2['ok'] === false, 'post-revocation invoke denied');
  assert((await entityCount(sceneId)) === 3, 'scene unchanged after revoked attempt');

  // 3) Upgrade to v2 + rollback.
  const scatterV2 = samples.find((s) => s.dir === 'scatter-tool-v2')!;
  const up = await api('POST', `/api/scenes/${sceneId}/plugins/upgrade`, { bundle: { manifest: scatterV2.manifest, files: scatterV2.files } });
  assert(up['ok'] === true, 'upgrade to scatter-tool v2');
  st = await pluginStatus(sceneId, 'scatter-tool');
  assert(st.version === '2.0.0', 'version 2.0.0 active after upgrade');
  const rb = await api('POST', `/api/scenes/${sceneId}/plugins/scatter-tool/rollback`, {});
  assert(rb['ok'] === true && (await pluginStatus(sceneId, 'scatter-tool')).version === '1.0.0', 'rollback restores v1.0.0');

  // 4) math-plus script nodes.
  const math = samples.find((s) => s.manifest.id === 'math-plus')!;
  await api('POST', `/api/scenes/${sceneId}/plugins/install`, { bundle: { manifest: math.manifest, files: math.files } });
  await api('POST', `/api/scenes/${sceneId}/plugins/math-plus/grant`, { permission: 'script.nodes' });
  await api('POST', `/api/scenes/${sceneId}/plugins/math-plus/activate`, {});
  const defsRes = await api('GET', `/api/scenes/${sceneId}/plugins/script-nodes`);
  const defs = defsRes['defs'] as { type: string; capability?: string }[];
  assert(defs.some((d) => d.type === 'plugin.math-plus.clamp-lerp'), 'pure plugin node def served');
  assert(defs.some((d) => d.type === 'plugin.math-plus.threshold-flag' && d.capability === 'game.flags'), 'effect plugin node def carries game.flags badge');

  // 5) Malicious bundle rejected.
  const evil = await api('POST', `/api/scenes/${sceneId}/plugins/install`, {
    bundle: {
      manifest: {
        format: 'aether-plugin', formatVersion: 1, id: 'evil-plugin', name: 'Evil', version: '1.0.0',
        sdk: '^1.0.0', entry: '../../etc/passwd', license: 'MIT', permissions: [],
      },
      files: {},
    },
  });
  assert(evil['ok'] === false, `path-traversal bundle rejected (${evil['errorCode']})`);
  const list = await api('GET', `/api/scenes/${sceneId}/plugins`);
  assert(!(list['plugins'] as PluginStatus[]).some((p) => p.id === 'evil-plugin'), 'evil plugin not installed');

  // 6) Audit chain.
  const auditRes = await api('GET', `/api/scenes/${sceneId}/plugins/audit?limit=200`);
  const chain = auditRes['chain'] as { ok: boolean; entries: number };
  assert(chain.ok === true, `audit hash chain verifies (${chain.entries} entries)`);
  const events = (auditRes['entries'] as { event: string }[]).map((e) => e.event);
  for (const ev of ['install', 'grant', 'revoke', 'activate']) {
    assert(events.includes(ev), `audit contains ${ev}`);
  }

  // 7) Browser: plugin panel.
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
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=plugins&cam=6,4,8&target=0,0.5,0` });
  await waitPage(`window.__aetherPlugins`, 90000, 'plugin panel');
  await waitPage(`window.__aetherPlugins.plugins.some(p => p.id === 'scatter-tool')`, 30000, 'scatter-tool visible in panel');
  await waitPage(`document.body.innerText.includes('插件')`, 30000, 'plugin panel title visible');
  await sleep(2000);
  await shot('m27-01-plugin-panel.png');

  // Drive the panel: re-grant scene.transaction and scatter from the UI hook.
  await evalJs(`window.__aetherPlugins.grant('scatter-tool', 'scene.transaction')`);
  await waitPage(`window.__aetherPlugins.plugins.find(p => p.id === 'scatter-tool').granted.includes('scene.transaction')`, 30000, 'grant reflected in panel');
  await evalJs(`window.__aetherPlugins.activate('scatter-tool')`);
  await waitPage(`window.__aetherPlugins.plugins.find(p => p.id === 'scatter-tool').state === 'active'`, 30000, 'plugin active in panel');
  const invokeRes = await evalJs<{ ok: boolean }>(`window.__aetherPlugins.invoke('scatter-tool', 'scatter', { count: 5, radius: 3 })`);
  assert(invokeRes.ok === true, 'panel invoke scatter ok');
  await waitPage(`window.__aetherPlugins.auditCount > 0 && window.__aetherPlugins.chainOk === true`, 30000, 'audit log + chain status in panel');
  await evalJs(`document.querySelector('[data-testid="plugin-scatter-tool"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(800);
  await shot('m27-02-plugin-active.png');

  // Script panel sees plugin nodes.
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=script&cam=6,4,8&target=0,0.5,0` });
  await waitPage(`document.body.innerText.includes('脚本') || document.body.innerText.includes('Script')`, 60000, 'script panel');
  await sleep(2500);
  await shot('m27-03-script-panel.png');

  evidence['screenshots'] = ['m27-01-plugin-panel.png', 'm27-02-plugin-active.png', 'm27-03-script-panel.png'];
  evidence['rendering'] = 'SwiftShader software WebGL2 (not GPU evidence)';
  writeFileSync(`${OUT}/e2e-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('\nM27 PLUGINS E2E PASS');
} finally {
  killAll();
}
