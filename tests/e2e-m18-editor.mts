// M18 editor version-panel E2E: real editor build + live backend,
// Versions tab driven in headless Chrome (SwiftShader). Creates a
// project + scene, snapshots via the panel, verifies the version list
// and audit status render. Screenshot -> docs/evidence/m18/.
// Run: CHROME=<chrome> ./node_modules/.bin/tsx tests/e2e-m18-editor.mts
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
const dataDir = mkdtempSync(join(tmpdir(), 'aether-m18-editor-'));
const backend: ChildProcess = spawn(venvPython,
  ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8124'],
  { cwd: 'services/backend', stdio: 'ignore', env: { ...process.env, AETHER_DATA_DIR: dataDir } });
let backendUp = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch('http://127.0.0.1:8124/api/dev/session');
    if (r.ok) { backendUp = true; break; }
  } catch { /* retry */ }
  await sleep(1000);
}
assert(backendUp, 'backend session endpoint up');

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/')) {
    const proxy = httpRequest({ host: '127.0.0.1', port: 8124, path: url, method: req.method, headers: req.headers }, (pr) => {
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
  '--use-angle=swiftshader', '--remote-debugging-port=9343', '--window-size=1600,1000',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
let ws: WebSocket;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await (await fetch('http://127.0.0.1:9343/json/list')).json() as { webSocketDebuggerUrl: string }[];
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

console.log('== driving Versions tab ==');
await waitFor('!!document.querySelector("input")');
await evalJs(`(() => {
  const input = document.querySelector("input");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "M18 E2E Project");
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
    setter.call(target, "M18 E2E Scene");
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return inputs.length;
})()`);
await sleep(500);
await evalJs('[...document.querySelectorAll("button")].filter((b) => b.textContent?.includes("新建") || b.textContent?.includes("创建")).pop()?.click()');
await sleep(2000);
try {
  await waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "版本" || b.textContent?.trim() === "Versions")', 45000);
} catch {
  const dbg = await evalJs<string>('document.body?.innerText?.slice(0, 1500) ?? "(no body)"');
  console.log('DEBUG page text:', dbg);
  mkdirSync('docs/evidence/m18', { recursive: true });
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  writeFileSync('docs/evidence/m18/m18-editor-debug.png', Buffer.from(shot.data, 'base64'));
  throw new Error('Versions tab button not found; see DEBUG page text + m18-editor-debug.png');
}
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "版本" || b.textContent?.trim() === "Versions").click()');
await waitFor('!!window.__aetherVersions');
assert(true, 'version panel renders');
const emptyText = await evalJs<string>('document.body.innerText.includes("尚无版本") || document.body.innerText.includes("No versions yet") ? "yes" : "no"');
assert(emptyText === 'yes', 'empty state shown before first snapshot');

// Create a snapshot through the panel.
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("创建快照") || b.textContent?.includes("Create snapshot")).click()');
await waitFor('window.__aetherVersions.versions().length >= 1', 60000);
assert(true, 'snapshot created via panel');
const versions = await evalJs<{ version: number; kind: string }[]>('window.__aetherVersions.versions().map((v) => ({ version: v.version, kind: v.kind }))');
assert(versions[0]?.version === 1, `version list shows v1 (${JSON.stringify(versions)})`);
const auditOk = await evalJs<string>('document.body.innerText.includes("审计链") || document.body.innerText.includes("Audit chain") ? "yes" : "no"');
assert(auditOk === 'yes', 'audit chain status rendered');
const ruleInfo = await evalJs<{ nextFeature: string; nextPatch: string } | null>('window.__aetherVersions.info()?.versionRule ?? null');
assert(ruleInfo?.nextFeature === '2.3.0' && ruleInfo?.nextPatch === '2.2.1', `panel shows numbering rule (${JSON.stringify(ruleInfo)})`);
const openVerdict = await evalJs<string>('window.__aetherVersions.projectOpen()?.verdict ?? "missing"');
assert(openVerdict === 'COMPATIBLE', `project open verdict COMPATIBLE (${openVerdict})`);
const ruleText = await evalJs<string>('document.body.innerText.includes("2.3.0") && document.body.innerText.includes("2.2.1") ? "yes" : "no"');
assert(ruleText === 'yes', 'next feature/patch versions rendered in panel');

mkdirSync('docs/evidence/m18', { recursive: true });
const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
writeFileSync('docs/evidence/m18/m18-01-editor-versions.png', Buffer.from(shot.data, 'base64'));
console.log('  shot: m18-01-editor-versions.png (headless Chromium, SwiftShader)');

chrome.kill();
backend.kill();
server.close();
console.log('E2E PASS');
