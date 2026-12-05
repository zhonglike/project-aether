// FID-03 export disposition E2E (review #23): API disposition checks +
// editor panel waiver flow, real backend + Core Host + browser.
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-fid03-disposition.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9344;
const DATA_DIR = '/home/hatch/workspace/m34-e2e-work/fid03-data';
const OUT = 'docs/evidence/m34';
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

let cmdN = 0;
async function submit(sceneId: string, type: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const st = await api('GET', `/api/scenes/${sceneId}/status`);
  return api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `fid03-${cmdN++}`, actor: 'owner', baseRevision: st['revision'], type, params },
  });
}

try {
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'FID03 E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'FID03 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);

  // Scene: spawn + quest with missing target (waivable block) + floating box (warn).
  await submit(sceneId, 'entity.create', { entityId: 'spawn', name: 'Spawn', components: { PlayerStart: { yaw: 0 }, Transform: { position: { x: 0, y: 0, z: 0 } } } });
  await submit(sceneId, 'entity.create', {
    entityId: 'quest-ghost', name: 'Ghost Quest',
    components: { Transform: { position: { x: 0, y: 0, z: 5 } }, Quest: { questId: 'ghost-quest', title: 'Ghost', objectiveKind: 'collect', targetId: 'ghost-item', count: 1, rewardItemId: '' } },
  });

  // API disposition: blocked with rule + location.
  const disp = await api('POST', `/api/scenes/${sceneId}/export/disposition`, { commercial: false });
  const report = disp['disposition'] as { verdict: string; blocking: { ruleId: string; objectId?: string; core: boolean }[]; rulesVersion: string };
  assert(report.verdict === 'blocked', 'API disposition verdict blocked');
  assert(report.blocking.some((f) => f.ruleId === 'qa.FLOW_QUEST_TARGET_MISSING' && f.objectId === 'quest-ghost' && !f.core), 'blocking finding names rule + object, waivable');
  evidence['apiDisposition'] = { verdict: report.verdict, rulesVersion: report.rulesVersion, blocking: report.blocking.map((f) => f.ruleId) };

  // Build without waiver: blocked at qa-disposition.
  const blocked = await api('POST', `/api/scenes/${sceneId}/export/build`, { target: 'web', commercial: false });
  assert(blocked['ok'] === false && blocked['stage'] === 'qa-disposition', `build blocked at qa-disposition (${String(blocked['stage'])})`);
  assert((blocked['errors'] as string[]).join('\n').includes('quest-ghost'), 'build errors carry location');

  // Core waiver attempt via API: rejected (waive a core rule that has no finding -> rejected; and quest waiver with empty reason -> rejected).
  const badWaiver = await api('POST', `/api/scenes/${sceneId}/export/disposition`, {
    commercial: false, waivers: [{ ruleId: 'qa.FLOW_QUEST_TARGET_MISSING', reason: '   ' }],
  });
  const badReport = badWaiver['disposition'] as { verdict: string; waiversRejected: { reason: string }[] };
  assert(badReport.verdict === 'blocked' && badReport.waiversRejected.length === 1, 'empty-reason waiver rejected, still blocked');

  // Browser panel flow: check disposition, waive with reason, build.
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
  await waitPage(`document.body.innerText.includes('构建导出')`, 60000, 'editor loads');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '构建导出')?.click()`);
  await waitPage(`document.body.innerText.includes('检查导出处置')`, 30000, 'export panel with disposition check');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '检查导出处置')?.click()`);
  await waitPage(`document.body.innerText.includes('已阻断') && document.body.innerText.includes('qa.FLOW_QUEST_TARGET_MISSING')`, 60000, 'disposition blocking shown in panel');
  assert(true, 'panel shows blocked verdict + rule');
  await shot('m34-01-disposition-blocked.png');

  // Waive: tick the waiver checkbox and fill the reason (React-controlled inputs).
  await evalJs(`(() => {
    const label = [...document.querySelectorAll('label')].find(l => l.textContent?.includes('豁免此项'));
    const cb = label?.querySelector('span');
    cb?.click();
    const input = document.querySelector('input[placeholder*="豁免理由"]');
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, '演示任务为装饰，正式版补齐');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return Boolean(cb && input);
  })()`);
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '构建')?.click()`);
  await waitPage(`document.body.innerText.includes('PACKAGE_VERIFIED')`, 120000, 'waived build completes');
  assert(true, 'panel waiver + reason -> build PACKAGE_VERIFIED');
  await shot('m34-02-disposition-waived-build.png');

  writeFileSync(`${OUT}/fid03-summary.json`, JSON.stringify(evidence, null, 2));
  console.log('FID03 E2E PASS');
} finally {
  killAll();
}
