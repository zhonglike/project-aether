// M28 editor backup-panel E2E: real editor build + live backend,
// Backups tab driven in headless Chrome (SwiftShader). Creates a
// project + scene, creates a backup via the panel, verifies it,
// runs a restore drill, restores with confirmation, checks per-scene
// outcomes render. Screenshot -> docs/evidence/m28/.
// Run: CHROME=<chrome> ./node_modules/.bin/tsx tests/e2e-m28-editor.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { execSync } from 'node:child_process';

const CHROME = process.env.CHROME ?? 'google-chrome';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}

console.log('== building editor ==');
execSync('pnpm --filter @aether/editor exec vite build --base=./', { stdio: 'pipe', timeout: 900000 });
const DIST = 'apps/editor/dist';
assert(existsSync(join(DIST, 'index.html')), 'editor dist built');

console.log('== starting backend ==');
const venvPython = existsSync('services/backend/.venv/bin/python')
  ? join(process.cwd(), 'services/backend/.venv/bin/python')
  : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/python';
const dataDir = mkdtempSync(join(tmpdir(), 'aether-m28-editor-'));
const backend: ChildProcess = spawn(venvPython,
  ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8125'],
  { cwd: 'services/backend', stdio: 'ignore', env: { ...process.env, AETHER_DATA_DIR: dataDir } });
let backendUp = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch('http://127.0.0.1:8125/api/dev/session');
    if (r.ok) { backendUp = true; break; }
  } catch { /* retry */ }
  await sleep(1000);
}
assert(backendUp, 'backend session endpoint up');

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/')) {
    const proxy = httpRequest({ host: '127.0.0.1', port: 8125, path: url, method: req.method, headers: req.headers }, (pr) => {
      res.writeHead(pr.statusCode ?? 502, pr.headers);
      pr.pipe(res);
    });
    proxy.on('error', () => { res.writeHead(502); res.end('proxy error'); });
    req.pipe(proxy);
    return;
  }
  const p = join(DIST, decodeURIComponent(url.split('?')[0]!));
  const file = statSync(p, { throwIfNoEntry: false })?.isDirectory() ? join(p, 'index.html') : p;
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;

const chrome: ChildProcess = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader', '--remote-debugging-port=9344', '--window-size=1600,1000',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
let ws: WebSocket;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await (await fetch('http://127.0.0.1:9344/json/list')).json() as { webSocketDebuggerUrl: string }[];
    ws = new WebSocket(targets[0]!.webSocketDebuggerUrl);
    await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
    break;
  } catch { await sleep(500); }
}
let msgId = 0;
const pending = new Map<number, (v: unknown) => void>();
ws!.addEventListener('message', (ev: MessageEvent) => {
  const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
  if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)!(m.result); pending.delete(m.id); }
});
async function send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const id = ++msgId;
  ws!.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
}
async function evalJs<T>(expr: string): Promise<T> {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }) as { result?: { value?: T } };
  return r.result?.value as T;
}
async function waitFor(pred: string, timeoutMs = 60000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (await evalJs<boolean>(pred)) return;
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${pred}`);
    await sleep(400);
  }
}
await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });

console.log('== driving Backups tab ==');
await waitFor('!!document.querySelector("input")');
await evalJs(`(() => {
  const input = document.querySelector("input");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "M28 E2E Project");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.value;
})()`);
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("新建")).click()');
await waitFor('document.body.innerText.includes("场景") || document.body.innerText.includes("Scene")', 30000);
await sleep(1500);
await evalJs(`(() => {
  const inputs = [...document.querySelectorAll("input")];
  const target = inputs.find((i) => (i.placeholder || "").includes("场景")) ?? inputs[inputs.length - 1];
  if (target) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(target, "M28 E2E Scene");
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return inputs.length;
})()`);
await sleep(500);
await evalJs('[...document.querySelectorAll("button")].filter((b) => b.textContent?.includes("新建") || b.textContent?.includes("创建")).pop()?.click()');
await sleep(2000);
try {
  await waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "备份" || b.textContent?.trim() === "Backups")', 45000);
} catch {
  const dbg = await evalJs<string>('document.body?.innerText?.slice(0, 1500) ?? "(no body)"');
  console.log('DEBUG page text:', dbg);
  mkdirSync('docs/evidence/m28', { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  writeFileSync('docs/evidence/m28/m28-editor-debug.png', Buffer.from(shot.data, 'base64'));
  throw new Error('Backups tab button not found; see DEBUG page text + m28-editor-debug.png');
}
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "备份" || b.textContent?.trim() === "Backups").click()');
await waitFor('!!window.__aetherBackups');
assert(true, 'backup panel renders');
const emptyText = await evalJs<string>('document.body.innerText.includes("尚无备份") || document.body.innerText.includes("No backups yet") ? "yes" : "no"');
assert(emptyText === 'yes', 'empty state shown before first backup');

// Create a backup through the panel.
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("创建备份") || b.textContent?.includes("Create backup")).click()');
await waitFor('window.__aetherBackups.backups().length >= 1', 120000);
assert(true, 'backup created via panel');
const backups = await evalJs<{ backupId: string; kind: string }[]>('window.__aetherBackups.backups().map((b) => ({ backupId: b.backupId, kind: b.manifest?.kind }))');
assert(backups[0]?.kind === 'full', `backup list shows full backup (${JSON.stringify(backups)})`);

// Verify via panel.
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "验证" || b.textContent?.trim() === "Verify").click()');
await waitFor('document.body.innerText.includes("验证通过") || document.body.innerText.includes("Verification OK")', 120000);
assert(true, 'verify OK rendered');

// Drill via panel (wait until the button is enabled: the panel stays
// busy while the post-verify reload runs).
await waitFor('(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes("恢复演练") || x.textContent?.includes("Restore drill")); return !!b && !b.disabled; })()', 60000);
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("恢复演练") || b.textContent?.includes("Restore drill")).click()');
try {
  await waitFor('window.__aetherBackups.drillResult() !== null', 300000);
} catch {
  const dbg = await evalJs<string>('JSON.stringify({ error: window.__aetherBackups.error(), text: document.body?.innerText?.slice(0, 2000) })');
  console.log('DEBUG drill state:', dbg);
  mkdirSync('docs/evidence/m28', { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  writeFileSync('docs/evidence/m28/m28-editor-drill-debug.png', Buffer.from(shot.data, 'base64'));
  throw new Error('drill did not complete; see DEBUG drill state + m28-editor-drill-debug.png');
}
const drillOk = await evalJs<boolean>('window.__aetherBackups.drillResult()?.ok === true');
assert(drillOk, 'drill OK via panel');
await waitFor('document.body.innerText.includes("演练通过") || document.body.innerText.includes("Drill OK")', 30000);
assert(true, 'drill OK rendered');

// Restore via panel (confirm step shows recovery-point wording).
await waitFor('(() => { const bs = [...document.querySelectorAll("button")].filter((x) => x.textContent?.trim() === "恢复" || x.textContent?.trim() === "Restore"); const b = bs[bs.length - 1]; return !!b && !b.disabled; })()', 60000);
await evalJs('[...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "恢复" || b.textContent?.trim() === "Restore").pop()?.click()');
await waitFor('document.body.innerText.includes("恢复点") || document.body.innerText.includes("recovery point")', 30000);
assert(true, 'restore confirmation mentions recovery point');
await evalJs('[...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "恢复" || b.textContent?.trim() === "Restore").pop()?.click()');
await waitFor('window.__aetherBackups.restoreResult()?.ok === true', 180000);
assert(true, 'restore completed via panel');
const restoreInfo = await evalJs<{ recoveryPointBackupId: string; scenes: { status: string }[] }>('({ recoveryPointBackupId: window.__aetherBackups.restoreResult().recoveryPointBackupId, scenes: window.__aetherBackups.restoreResult().scenes.map((s) => ({ status: s.status })) })');
assert(restoreInfo.recoveryPointBackupId.length > 0, `recovery point created (${restoreInfo.recoveryPointBackupId})`);
assert(restoreInfo.scenes.every((s) => s.status === 'restored'), `all scenes restored (${JSON.stringify(restoreInfo.scenes)})`);
const journal = await evalJs<unknown>('window.__aetherBackups.journal()');
assert(journal === null, 'no unfinished-restore journal after restore');

mkdirSync('docs/evidence/m28', { recursive: true });
const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
writeFileSync('docs/evidence/m28/m28-01-editor-backups.png', Buffer.from(shot.data, 'base64'));
console.log('  shot: m28-01-editor-backups.png (headless Chromium, SwiftShader)');

chrome.kill();
backend.kill();
server.close();
console.log('E2E PASS');
// Explicit exit: proxy keep-alive sockets can hold the event loop
// after all checks pass (observed: PASS printed, process lingered
// until the outer timeout killed it).
process.exit(0);
