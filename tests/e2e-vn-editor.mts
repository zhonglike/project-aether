// VN editor panel E2E: real editor build + live backend, VN tab driven
// in headless Chrome (SwiftShader). Screenshot -> docs/evidence/vn/.
// Run: CHROME=<chrome> ./node_modules/.bin/tsx tests/e2e-vn-editor.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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
// Worktree has no .venv (gitignored); reuse the main worktree's venv python.
const venvPython = existsSync('services/backend/.venv/bin/python')
  ? 'services/backend/.venv/bin/python'
  : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/python';
const backend: ChildProcess = spawn(venvPython,
  ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8123'],
  { cwd: 'services/backend', stdio: 'ignore' });
let backendUp = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch('http://127.0.0.1:8123/api/dev/session');
    if (r.ok) { backendUp = true; break; }
  } catch { /* retry */ }
  await sleep(1000);
}
assert(backendUp, 'backend session endpoint up');

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/')) {
    const proxy = httpRequest({ host: '127.0.0.1', port: 8123, path: url, method: req.method, headers: req.headers }, (pr) => {
      res.writeHead(pr.statusCode ?? 502, pr.headers);
      pr.pipe(res);
    });
    proxy.on('error', () => { res.writeHead(502); res.end('proxy error'); });
    req.pipe(proxy);
    return;
  }
  const path = join(DIST, decodeURIComponent(url.split('?')[0]!));
  const file = statSync(path, { throwIfNoEntry: false })?.isDirectory() ? join(path, 'index.html') : path;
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
  '--use-angle=swiftshader', '--remote-debugging-port=9342', '--window-size=1600,1000',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
let ws: WebSocket;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await (await fetch('http://127.0.0.1:9342/json/list')).json() as { webSocketDebuggerUrl: string }[];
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

console.log('== driving VN tab ==');
// Editor start screen: create a project, then a scene, then tabs appear.
await waitFor('!!document.querySelector("input")');
await evalJs(`(() => {
  const input = document.querySelector("input");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "VN E2E Project");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.value;
})()`);
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("新建")).click()');
await waitFor('document.body.innerText.includes("场景") || document.body.innerText.includes("Scene")', 30000);
await sleep(1500);
const afterProject = await evalJs<string>('document.body.innerText.slice(0, 800)');
console.log('after project:', afterProject.replace(/\n/g, ' | '));
await evalJs(`(() => {
  const inputs = [...document.querySelectorAll("input")];
  const target = inputs.find((i) => (i.placeholder || "").includes("场景")) ?? inputs[inputs.length - 1];
  if (target) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(target, "VN E2E Scene");
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return inputs.length;
})()`);
await sleep(500);
await evalJs('[...document.querySelectorAll("button")].filter((b) => b.textContent?.includes("新建") || b.textContent?.includes("创建")).pop()?.click()');
await sleep(2000);
try {
  await waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent?.includes("视觉小说") || b.textContent?.includes("Visual Novel"))', 45000);
} catch {
  const dbg = await evalJs<string>('document.body?.innerText?.slice(0, 1500) ?? "(no body)"');
  console.log('DEBUG page text:', dbg);
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  mkdirSync('docs/evidence/vn', { recursive: true });
  writeFileSync('docs/evidence/vn/vn-editor-debug.png', Buffer.from(shot.data, 'base64'));
  throw new Error('VN tab button not found; see DEBUG page text + vn-editor-debug.png');
}
await evalJs('[...document.querySelectorAll("button")].find((b) => b.textContent?.includes("视觉小说") || b.textContent?.includes("Visual Novel")).click()');
await waitFor('!!document.querySelector("[data-testid=vn-platform]")');
assert(true, 'VN panel renders with platform selector');
const cmdWeb = await evalJs<string>('document.querySelector("[data-testid=vn-export-command]")?.textContent ?? ""');
assert(cmdWeb.includes('--platform web'), `export command shows web platform (${cmdWeb.trim()})`);
await evalJs(`(() => { const s = document.querySelector("[data-testid=vn-platform]"); s.value = "android"; s.dispatchEvent(new Event("change", { bubbles: true })); return s.value; })()`);
await sleep(400);
const cmdAndroid = await evalJs<string>('document.querySelector("[data-testid=vn-export-command]")?.textContent ?? ""');
assert(cmdAndroid.includes('--platform android'), `platform switch updates export command (${cmdAndroid.trim()})`);
const sceneCount = await evalJs<string>('document.body.textContent.includes("ch1_open") ? "yes" : "no"');
assert(sceneCount === 'yes', 'sample story scenes listed in panel');

mkdirSync('docs/evidence/vn', { recursive: true });
const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
writeFileSync('docs/evidence/vn/vn-11-editor.png', Buffer.from(shot.data, 'base64'));
console.log('  shot: vn-11-editor.png (headless Chromium, SwiftShader)');

chrome.kill();
backend.kill();
server.close();
console.log('E2E PASS');
