// VN galgame E2E: scripted playthroughs of 《潮汐信》 to BOTH endings in
// zh-CN and en (mid-game save -> fresh runtime -> restore -> continue),
// manual UI drive (title -> dialogue -> backlog -> save -> load), voice
// asset decode check, CG gallery persistence. Headless Chrome +
// SwiftShader (GPU performance NOT VERIFIED; VN mode is DOM, no WebGL).
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-vn-galgame.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? process.env.AETHER_CHROME ?? 'chromium';
const PORT = 4188;
const CDP_PORT = 9377;
const OUT = 'docs/evidence/vn';
mkdirSync(OUT, { recursive: true });

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (headless Chrome; VN presentation is DOM/CSS; GPU NOT VERIFIED)',
  checks: [] as string[],
  runs: {} as Record<string, unknown>,
};
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
  (evidence['checks'] as string[]).push(msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- static server for player dist ----
const DIST = path.resolve('apps/player/dist');
if (!existsSync(path.join(DIST, 'index.html'))) throw new Error('player dist missing — run pnpm --filter @aether/player build first');
const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.ogg': 'audio/ogg', '.svg': 'image/svg+xml',
};
const server = createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  const file = path.join(DIST, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r));

// ---- chrome + CDP ----
const procs: ChildProcess[] = [];
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader', `--remote-debugging-port=${CDP_PORT}`,
  '--window-size=1280,800', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { detached: true, stdio: 'ignore' });
procs.push(chrome);
function killAll(): void {
  for (const p of procs) { try { if (p.pid) process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* dead */ } } }
  server.close();
}
process.on('exit', killAll);

async function waitHttp(url: string, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what}`);
    await sleep(300);
  }
}
await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
const targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()) as Array<Record<string, unknown>>;
const page = targets.find((t) => t['type'] === 'page')!;
const ws = new WebSocket(page['webSocketDebuggerUrl'] as string);
await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));

let msgId = 0;
const pending = new Map<number, (v: Record<string, unknown>) => void>();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
  if (typeof m['id'] === 'number' && pending.has(m['id'])) {
    pending.get(m['id'])!(m);
    pending.delete(m['id']);
  }
});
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
  if (exc) throw new Error(`page exception: ${JSON.stringify(exc).slice(0, 800)}`);
  return result?.['value'] as T;
}
async function navigate(url: string): Promise<void> {
  await send('Page.navigate', { url });
  await sleep(1200);
}
async function screenshot(name: string): Promise<void> {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
  writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
  console.log(`  shot: ${name}`);
}
async function waitVnResult(timeoutMs: number): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  for (;;) {
    const r = await evalJs<Record<string, unknown> | null>('window.__vnResult ?? null');
    if (r) return r;
    if (Date.now() - t0 > timeoutMs) throw new Error('timeout waiting __vnResult');
    await sleep(400);
  }
}

const VN = `http://127.0.0.1:${PORT}/?vn=letters-of-the-tide`;
try {
  // 1) Title screen + manual drive (zh)
  console.log('== manual UI drive (zh) ==');
  await navigate(VN);
  await evalJs('localStorage.clear()');
  await navigate(VN);
  const title = await evalJs<string>('document.querySelector("#vn .screen h1")?.textContent ?? ""');
  assert(title.includes('潮汐信'), `title screen shows story title (${title})`);
  await screenshot('vn-01-title.png');
  await evalJs('document.getElementById("vn-new").click()');
  await sleep(600);
  const firstText = await evalJs<string>('document.querySelector("#vn .text")?.textContent ?? ""');
  assert(firstText.length > 0, 'dialogue shows first line');
  const spriteCount = await evalJs<number>('document.querySelectorAll("#vn .sprite").length');
  assert(spriteCount === 1, `one sprite on stage (${spriteCount})`);
  await screenshot('vn-02-dialogue.png');
  // advance several lines via clicks
  for (let i = 0; i < 8; i++) { await evalJs('document.querySelector("#vn .dialogue").click()'); await sleep(150); }
  const backlogLen = await evalJs<number>('window.__vn.runtime.getBacklog().length');
  assert(backlogLen >= 5, `backlog accumulated (${backlogLen} entries)`);
  // save slot 1, advance, load, verify position restored
  const posBefore = await evalJs<{ s: string; l: number }>('({s: window.__vn.runtime.view().sceneId, l: window.__vn.runtime.view().lineIndex})');
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "存档").click()');
  await sleep(300);
  await evalJs('document.querySelector("#vn .slot button[data-slot=\\"0\\"]").click()');
  await sleep(300);
  await evalJs('document.getElementById("vn-close").click()');
  for (let i = 0; i < 4; i++) { await evalJs('document.querySelector("#vn .dialogue").click()'); await sleep(150); }
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "读档").click()');
  await sleep(300);
  await evalJs('document.querySelector("#vn .slot button[data-slot=\\"0\\"]").click()');
  await sleep(400);
  const posAfter = await evalJs<{ s: string; l: number }>('({s: window.__vn.runtime.view().sceneId, l: window.__vn.runtime.view().lineIndex})');
  assert(posAfter.s === posBefore.s && posAfter.l === posBefore.l, `save/load restores position (${posBefore.s}:${posBefore.l})`);
  // choices render
  await evalJs('window.__vn.runtime.skipMode = "all"');
  await evalJs('document.querySelector("#vn .dialogue").click()'); // finish typing
  await sleep(250);
  await evalJs('document.querySelector("#vn .dialogue").click()'); // skip to choices
  await sleep(600);
  const choiceCount = await evalJs<number>('document.querySelectorAll("#vn .choice").length');
  assert(choiceCount === 2, `choices presented (${choiceCount})`);
  await screenshot('vn-03-choices.png');

  // 2) Voice asset decodes in browser
  console.log('== voice decode ==');
  const voiceDur = await evalJs<number>(`(async () => {
    const ctx = new AudioContext();
    const res = await fetch('vn/letters-of-the-tide/voice/ch1_open-2-zh.ogg');
    const buf = await ctx.decodeAudioData(await res.arrayBuffer());
    return buf.duration;
  })()`);
  assert(voiceDur > 1, `voice ogg decodes in browser (duration ${voiceDur.toFixed(1)}s)`);

  // 3) Scripted playthroughs
  for (const [name, url, expectEnding] of [
    ['good-zh', `${VN}&vnauto=good`, 'good'],
    ['normal-zh', `${VN}&vnauto=normal`, 'normal'],
    ['good-en', `${VN}&vnauto=good&locale=en`, 'good'],
  ] as const) {
    console.log(`== playthrough ${name} ==`);
    await navigate(url);
    const r = await waitVnResult(120000);
    (evidence['runs'] as Record<string, unknown>)[name] = r;
    assert(r['ending'] === expectEnding, `${name} reaches ${expectEnding} ending`);
    assert(r['savedRestored'] === true, `${name} mid-game save/restore verified`);
    if (expectEnding === 'good') {
      assert((r['cgs'] as string[]).includes('cg_lamp'), `${name} CG unlocked`);
    }
    await screenshot(`vn-04-ending-${name}.png`);
  }

  // 4) Gallery persistence across runs
  const gallery = await evalJs<{ cgs: string[]; endings: string[] }>('JSON.parse(localStorage.getItem("aether-vn-gallery-letters-of-the-tide"))');
  assert(gallery.cgs.includes('cg_lamp'), 'gallery persists CG unlock');
  assert(gallery.endings.includes('good') && gallery.endings.includes('normal'), 'gallery persists both endings');

  writeFileSync(path.join(OUT, 'e2e-summary.json'), JSON.stringify(evidence, null, 2));
  console.log('E2E PASS');
} finally {
  killAll();
}
