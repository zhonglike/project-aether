// VN platform-export E2E: web package plays from a static server AND
// from file://; windows package structure; android wrapper structure.
// Run: CHROME=<chrome> ./node_modules/.bin/tsx tests/e2e-vn-export.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { execSync } from 'node:child_process';

const OUT = '/tmp/vn-export-e2e';
const CHROME = process.env.CHROME ?? 'google-chrome';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}

console.log('== exporting all platforms ==');
for (const platform of ['web', 'windows', 'android']) {
  execSync(`./node_modules/.bin/tsx tools/vn-export.mts samples/vn-letters-of-the-tide ${OUT} --platform ${platform}`,
    { stdio: 'pipe', timeout: 900000 });
  console.log(`  exported ${platform}`);
}
// allocateOutputDir increments gameN per call: game1=web, game2=windows, game3=android
const webDir = join(OUT, 'game1');
const winDir = join(OUT, 'game2');
const andDir = join(OUT, 'game3');

console.log('== web package structure ==');
for (const f of ['index.html', 'player.js', 'vn-data.js', 'vn-package.json', 'LICENSES.txt',
  'vn/letters-of-the-tide/story.json', 'vn/letters-of-the-tide/movie/op.webm',
  'vn/letters-of-the-tide/art/linxi-base.webp']) {
  assert(existsSync(join(webDir, f)), `web package contains ${f}`);
}
const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8');
assert(!indexHtml.includes('type="module"'), 'exported index.html uses classic scripts (file:// capable)');
assert(indexHtml.includes('vn-data.js'), 'exported index.html loads inlined story data');
const vnData = readFileSync(join(webDir, 'vn-data.js'), 'utf8');
assert(vnData.includes('letters-of-the-tide') && vnData.includes('ch3_letter2'), 'vn-data.js inlines story + locales');

console.log('== windows package structure ==');
for (const f of ['启动游戏.bat', 'WINDOWS-README.txt', 'launch.html', 'index.html', 'player.js', 'vn-data.js']) {
  assert(existsSync(join(winDir, f)), `windows package contains ${f}`);
}
const winReadme = readFileSync(join(winDir, 'WINDOWS-README.txt'), 'utf8');
assert(winReadme.includes('NOT verified on a real Windows machine'), 'windows README states NOT VERIFIED honestly');
const winPkg = JSON.parse(readFileSync(join(winDir, 'vn-package.json'), 'utf8')) as { platform: string; storyId: string };
assert(winPkg.platform === 'windows' && winPkg.storyId === 'letters-of-the-tide', 'windows payload is the VN build');

console.log('== android wrapper structure ==');
const andRoot = join(andDir, 'android');
for (const f of ['settings.gradle.kts', 'build.gradle.kts', 'README.md',
  'app/build.gradle.kts', 'app/src/main/AndroidManifest.xml',
  'app/src/main/java/tech/zhonglike/aether/vn/MainActivity.kt',
  'app/src/main/assets/index.html', 'app/src/main/assets/player.js', 'app/src/main/assets/vn-data.js',
  'app/src/main/assets/vn/letters-of-the-tide/story.json',
  'app/src/main/assets/vn/letters-of-the-tide/movie/op.webm']) {
  assert(existsSync(join(andRoot, f)), `android wrapper contains ${f}`);
}
const kt = readFileSync(join(andRoot, 'app/src/main/java/tech/zhonglike/aether/vn/MainActivity.kt'), 'utf8');
assert(kt.includes('WebView') && kt.includes('domStorageEnabled = true'), 'MainActivity is a WebView shell with localStorage persistence');
assert(kt.includes('file:///android_asset/index.html?vn=letters-of-the-tide'), 'MainActivity loads the bundled VN build offline');
const andReadme = readFileSync(join(andRoot, 'README.md'), 'utf8');
assert(andReadme.includes('NOT VERIFIED') && andReadme.includes('assembleDebug'), 'android README gives build steps + NOT VERIFIED APK status');
assert(!existsSync(join(andRoot, 'app/build/outputs/apk/debug/app-debug.apk')), 'no APK claimed (none built without SDK)');

// ---- browser playthroughs ----
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.ogg': 'audio/ogg', '.webm': 'video/webm' };
const server = createServer((req, res) => {
  const path = join(webDir, decodeURIComponent((req.url ?? '/').split('?')[0]!));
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
  '--use-angle=swiftshader', '--remote-debugging-port=9341', '--window-size=1280,800',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
let ws: WebSocket;
for (let i = 0; i < 40; i++) {
  try {
    const targets = await (await fetch('http://127.0.0.1:9341/json/list')).json() as { webSocketDebuggerUrl: string }[];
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
await send('Page.enable');
await send('Runtime.enable');

async function playthrough(url: string, expectEnding: string, label: string): Promise<void> {
  await send('Page.navigate', { url });
  const t0 = Date.now();
  for (;;) {
    const res = await evalJs<{ ending: string; error?: string } | null>('window.__vnResult ?? null');
    if (res) {
      assert(!res.error, `${label}: no playthrough error (${res.error ?? ''})`);
      assert(res.ending === expectEnding, `${label}: reached ${expectEnding} ending (${res.ending})`);
      return;
    }
    if (Date.now() - t0 > 240000) throw new Error(`${label}: playthrough timed out`);
    await sleep(500);
  }
}

console.log('== exported web package plays (static server) ==');
await playthrough(`http://127.0.0.1:${port}/index.html?vn=letters-of-the-tide&vnauto=good`, 'good', 'static-server good');
console.log('== exported web package plays (file://) ==');
await playthrough(`file://${webDir}/index.html?vn=letters-of-the-tide&vnauto=normal`, 'normal', 'file:// normal');

chrome.kill();
server.close();
console.log('E2E PASS');
