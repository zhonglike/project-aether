// Deploy E2E: editor "update available" banner driven by the real startup
// update-check chain: CLI writes data/update-status.json -> backend
// GET /api/update-status -> editor banner -> dismiss hides it.
// The status file is produced by running the real update-check CLI against
// a local stub? No — the CLI writes it from an injected offline run is not
// used here; instead the E2E writes the same JSON shape the CLI produces
// (CLI behavior itself is covered by tools/cli unit tests + real-network
// evidence). Screenshot: SwiftShader software rendering.
// Run: CHROME=<chrome> npx tsx tests/e2e-update-banner.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9337;
const DATA_DIR = '/tmp/aether-deploy-e2e-data';
const OUT = 'docs/evidence/deploy';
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
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* retry */ }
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
  // Seed the status file exactly as `aether update-check` writes it.
  writeFileSync(`${DATA_DIR}/update-status.json`, JSON.stringify({
    checkedAt: '2026-12-05T00:00:00.000Z',
    current: '0.1.0',
    latest: '0.2.0',
    updateAvailable: true,
    url: 'https://github.com/zhonglike/project-aether/releases/tag/v0.2.0',
    source: 'release',
    currentCommit: null,
    latestCommit: null,
    note: null,
  }, null, 2));

  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/health`, 30000, 'backend');

  const st = await (await fetch(`${BASE}/api/update-status`)).json() as { available: boolean; status: { latest: string } | null };
  assert(st.available === true && st.status?.latest === '0.2.0', 'backend serves update-status with update available');

  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t0 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string; type: string }[];
      } catch { /* retry */ }
      if (Date.now() - t0 > 20000) throw new Error('chrome CDP timeout');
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
  await send('Page.navigate', { url: `${EDITOR}/` });

  await waitPage(`document.querySelector('[data-testid="update-banner"]')`, 30000, 'update banner');
  const bannerText = await evalJs<string>(`document.querySelector('[data-testid="update-banner"]').textContent`);
  assert(bannerText.includes('0.2.0'), `banner shows latest version (text: ${bannerText.slice(0, 80)})`);
  assert(bannerText.includes('有新版本可用') || bannerText.includes('Update available'), 'banner has bilingual update copy');
  const href = await evalJs<string>(`document.querySelector('[data-testid="update-banner"] a')?.href ?? ''`);
  assert(href.includes('/releases/tag/v0.2.0'), 'banner links to the release page');
  await shot('update-banner.png');

  await evalJs(`[...document.querySelectorAll('[data-testid="update-banner"] button')].at(-1).click()`);
  await waitPage(`!document.querySelector('[data-testid="update-banner"]')`, 10000, 'banner dismissed');
  assert(true, 'dismiss hides the banner');

  // Up-to-date state: no banner after rewriting the status file.
  writeFileSync(`${DATA_DIR}/update-status.json`, JSON.stringify({
    checkedAt: '2026-12-05T00:00:00.000Z', current: '0.2.0', latest: '0.2.0',
    updateAvailable: false, url: null, source: 'release', currentCommit: null, latestCommit: null, note: null,
  }));
  await send('Page.reload');
  await sleep(3000);
  const gone = await evalJs<boolean>(`!document.querySelector('[data-testid="update-banner"]')`);
  assert(gone, 'no banner when up to date');

  console.log('E2E PASS: update banner chain (status file -> backend -> editor -> dismiss)');
} finally {
  killAll();
}
