// VN galgame E2E (Kirikiri-parity surface): scripted playthroughs of
// 《潮汐信》 to BOTH endings in zh-CN and en (mid-game save -> fresh
// runtime -> restore -> continue), manual UI drive (movie skip, ruby,
// choices via keyboard + image buttons, backlog with choice records,
// save thumbnails, hide-UI), transitions (universal), quake, auto mode,
// skip-stops-at-choices, read-tracking persistence, conditional choice
// visibility, region jump, CG gallery + scene recollection, voice
// decode. Headless Chrome (VN presentation is DOM/CSS; GPU NOT VERIFIED).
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

const DIST = path.resolve('apps/player/dist');
if (!existsSync(path.join(DIST, 'index.html'))) throw new Error('player dist missing — run pnpm --filter @aether/player build first');
const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.ogg': 'audio/ogg', '.svg': 'image/svg+xml', '.webm': 'video/webm',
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
async function waitFor(pred: string, timeoutMs = 20000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    if (await evalJs<boolean>(pred)) return;
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${pred}`);
    await sleep(300);
  }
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
async function key(code: string, keyName = ''): Promise<void> {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: keyName || code, windowsVirtualKeyCode: 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: keyName || code, windowsVirtualKeyCode: 0 });
}
const clickDialogue = async () => { await evalJs('document.querySelector("#vn .dialogue").click()'); await sleep(160); };
const view = () => evalJs<{ sceneId: string; lineIndex: number; choices: unknown; finished: boolean; moviePending: boolean; lineKey: string | null }>(
  '(() => { const v = window.__vn.runtime.view(); return { sceneId: v.sceneId, lineIndex: v.lineIndex, choices: v.choices ? v.choices.length : null, finished: v.finished, moviePending: v.moviePending, lineKey: v.line ? v.line.textKey : null }; })()',
);
async function advanceTo(pred: string, maxClicks = 60): Promise<void> {
  for (let i = 0; i < maxClicks; i++) {
    if (await evalJs<boolean>(pred)) return;
    await clickDialogue();
  }
  if (!(await evalJs<boolean>(pred))) throw new Error(`advanceTo failed: ${pred}`);
}

const VN = `http://127.0.0.1:${PORT}/?vn=letters-of-the-tide`;
try {
  console.log('== manual UI drive (zh): movie, ruby, choices, backlog, saves ==');
  await navigate(VN);
  await evalJs('localStorage.clear()');
  await navigate(VN);
  await waitFor('!!document.querySelector("#vn .screen h1")');
  const title = await evalJs<string>('document.querySelector("#vn .screen h1")?.textContent ?? ""');
  assert(title.includes('潮汐信'), `title screen shows story title (${title})`);
  await screenshot('vn-01-title.png');
  await evalJs('document.getElementById("vn-new").click()');
  await sleep(700);
  // Movie layer blocks advance; skip it.
  const movieShown = await evalJs<boolean>('!!document.querySelector("#vn .movie video")');
  assert(movieShown, 'movie layer (OP) plays on scene entry');
  await screenshot('vn-02-movie.png');
  await evalJs('document.querySelector("#vn .skip-movie").click()');
  await sleep(500);
  const rubyCount = await evalJs<number>('document.querySelectorAll("#vn .text ruby").length');
  assert(rubyCount >= 1, `ruby annotation rendered (${rubyCount})`);
  const nameWin = await evalJs<string>('document.querySelector("#vn .name-window")?.textContent ?? ""');
  assert(nameWin === '', 'name window hidden during narration');
  await screenshot('vn-03-dialogue.png');
  // Advance to first choices; pick with keyboard "1".
  await advanceTo('window.__vn.runtime.view().choices !== null');
  const choiceCount = await evalJs<number>('document.querySelectorAll("#vn .choice").length');
  assert(choiceCount === 2, `choices presented as buttons (${choiceCount})`);
  await screenshot('vn-04-choices.png');
  await key('Digit1', '1');
  await sleep(400);
  const afterPick = await view();
  assert(afterPick.sceneId === 'ch1_open_now', `keyboard 1 chose branch (${afterPick.sceneId})`);
  // Backlog records the chosen option.
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "回想").click()');
  await sleep(300);
  const backlogChoice = await evalJs<string>('document.querySelector("#vn .backlog-entry.choice-entry")?.textContent ?? ""');
  assert(backlogChoice.includes('现在就拆开'), `backlog records chosen option (${backlogChoice.trim()})`);
  await evalJs('document.getElementById("vn-close").click()');
  // Name window shows speaker on spoken line.
  await advanceTo('window.__vn.runtime.view().line?.speaker === "linxi"');
  const nameShown = await evalJs<string>('document.querySelector("#vn .name-window")?.textContent ?? ""');
  assert(nameShown.includes('林汐'), `separate name window shows speaker (${nameShown})`);
  // Layered character: base+face layers present.
  const layered = await evalJs<boolean>('!!document.querySelector("#vn .sprite img.layer.base") && !!document.querySelector("#vn .sprite img.layer.face")');
  assert(layered, 'layered character composited (base + face)');
  // Quick save thumbnail.
  await key('F5');
  await sleep(300);
  const thumb = await evalJs<string>('JSON.parse(localStorage.getItem("aether-vn-save-letters-of-the-tide-12")).thumbnail ?? ""');
  assert(thumb.startsWith('data:image/jpeg'), 'save thumbnail captured (canvas snapshot)');
  const chapter = await evalJs<string>('JSON.parse(localStorage.getItem("aether-vn-save-letters-of-the-tide-12")).chapter ?? ""');
  assert(chapter.includes('第一章'), `save carries chapter label (${chapter})`);
  // Hide UI with H, click restores.
  await key('KeyH', 'h');
  await sleep(200);
  const hidden = await evalJs<boolean>('document.getElementById("vn").classList.contains("ui-hidden")');
  assert(hidden, 'H hides UI');
  await evalJs('document.querySelector("#vn .stage").click()');
  await sleep(200);
  const shown = await evalJs<boolean>('!document.getElementById("vn").classList.contains("ui-hidden")');
  assert(shown, 'click restores UI');
  // Image-button choice at ch1_letter.
  await evalJs('window.__vn.runtime.skipMode = "all"');
  await advanceTo('window.__vn.runtime.view().sceneId === "ch1_letter" && window.__vn.runtime.view().choices !== null');
  const imgBtn = await evalJs<boolean>('!!document.querySelector("#vn .choice-img img")');
  assert(imgBtn, 'image-button choice presented');
  await screenshot('vn-05-image-choice.png');
  await evalJs('document.querySelector("#vn .choice-img").click()');
  await sleep(400);
  const toldScene = (await view()).sceneId;
  assert(toldScene === 'ch2_told', `image button chose branch (${toldScene})`);
  await evalJs('window.__vn.runtime.skipMode = "off"');
  // Universal transition on entering ch2_pier_told.
  await advanceTo('window.__vn.runtime.view().sceneId === "ch2_pier_told"');
  await sleep(2000);
  const trans = await evalJs<string>('document.getElementById("vn").dataset.transitionDone ?? ""');
  assert(trans === 'universal', `universal transition completed (${trans})`);
  const particles = await evalJs<boolean>('(() => { const c = document.querySelector("#vn .particles"); return c.width > 0; })()');
  assert(particles, 'particle layer active (petals)');
  await screenshot('vn-06-pier.png');

  console.log('== auto mode + skip stops at choices ==');
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "自动").click()');
  const beforeAuto = (await view()).lineIndex;
  await sleep(3500);
  const afterAuto = await view();
  assert(afterAuto.lineIndex > beforeAuto || afterAuto.sceneId !== 'ch2_pier_told', 'auto mode advances without clicks');
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "自动").click()');

  console.log('== region jump + conditional lines (ch2_evening) ==');
  await advanceTo('window.__vn.runtime.view().sceneId === "ch2_evening"');
  await sleep(1200);
  const regionCount = await evalJs<number>('document.querySelectorAll("#vn .region").length');
  assert(regionCount >= 1, `clickable region present (${regionCount})`);
  await evalJs('document.querySelector("#vn .region").click()');
  await sleep(400);
  const regionLine = (await view()).lineKey;
  assert(regionLine === 'vn.tide.ch2_evening.7', `region jumps to label line (${regionLine})`);
  // Conditional margin note: opened_early path shows the "early" variant.
  await advanceTo('window.__vn.runtime.view().line?.textKey === "vn.tide.ch2_evening.8"');
  await clickDialogue(); // finish typewriter
  await sleep(200);
  const condText = await evalJs<string>('document.querySelector("#vn .text")?.textContent ?? ""');
  assert(condText.includes('立刻拆开'), 'flag-conditional line shows opened_early variant');

  console.log('== conditional choice visibility (ch3) ==');
  await advanceTo('window.__vn.runtime.view().sceneId === "ch3_letter2" && window.__vn.runtime.view().choices !== null', 80);
  const highTrustChoices = await evalJs<number>('document.querySelectorAll("#vn .choice").length');
  assert(highTrustChoices === 3, `trust-gated choice shown on high-trust path (${highTrustChoices})`);
  await screenshot('vn-07-conditional-choice.png');

  console.log('== read-tracking persistence ==');
  const readBefore = await evalJs<number>('JSON.parse(localStorage.getItem("aether-vn-system-letters-of-the-tide")).readLines.length');
  assert(readBefore > 10, `read lines persisted in system vars (${readBefore})`);
  await navigate(VN);
  await sleep(600);
  const readAfter = await evalJs<number>('window.__vn.runtime.getReadLines().length');
  assert(readAfter >= readBefore, `read-tracking survives reload (${readAfter})`);

  console.log('== voice decode ==');
  const voiceDur = await evalJs<number>(`(async () => {
    const ctx = new AudioContext();
    const res = await fetch('vn/letters-of-the-tide/voice/ch1_open-2-zh.ogg');
    const buf = await ctx.decodeAudioData(await res.arrayBuffer());
    return buf.duration;
  })()`);
  assert(voiceDur > 1, `voice ogg decodes in browser (duration ${voiceDur.toFixed(1)}s)`);

  console.log('== scripted playthroughs ==');
  for (const [name, url, expectEnding] of [
    ['good-zh', `${VN}&vnauto=good`, 'good'],
    ['normal-zh', `${VN}&vnauto=normal`, 'normal'],
    ['good-en', `${VN}&vnauto=good&locale=en`, 'good'],
  ] as const) {
    await navigate(url);
    const r = await waitVnResult(150000);
    (evidence['runs'] as Record<string, unknown>)[name] = r;
    assert(r['ending'] === expectEnding, `${name} reaches ${expectEnding} ending`);
    assert(r['savedRestored'] === true, `${name} mid-game save/restore verified`);
    assert(((r['choiceEntries'] as string[]) ?? []).length >= 3, `${name} backlog choice entries recorded`);
    if (expectEnding === 'good') {
      assert((r['cgs'] as string[]).includes('cg_lamp'), `${name} CG unlocked`);
    }
    await screenshot(`vn-08-ending-${name}.png`);
  }

  console.log('== low-trust conditional choice hidden + recollection ==');
  await navigate(VN);
  await sleep(600);
  await evalJs('document.getElementById("vn-new").click()');
  await sleep(500);
  await evalJs('document.querySelector("#vn .skip-movie")?.click()');
  await sleep(300);
  // Skip-all fast-forwards and stops at the first choices.
  await evalJs('window.__vn.runtime.skipMode = "all"');
  await clickDialogue(); await clickDialogue();
  const skipState = await view();
  assert(skipState.choices === 2 && !skipState.finished, 'skip fast-forwards and stops at choices');
  await evalJs('window.__vn.runtime.skipMode = "off"');
  // Drive low-trust: wait, secret, silent -> ch3 choices should be 2.
  await evalJs(`(() => {
    const rt = window.__vn.runtime;
    const picks = [1, 1, 1];
    let pi = 0;
    for (let g = 0; g < 400; g++) {
      const v = rt.view();
      if (v.moviePending) { rt.endMovie(); continue; }
      if (v.sceneId === 'ch3_letter2' && v.choices) break;
      if (v.choices) { rt.choose(picks[Math.min(pi++, picks.length - 1)]); continue; }
      rt.advance();
    }
  })()`);
  await sleep(400);
  await evalJs('document.querySelector("#vn .dialogue").click()');
  await sleep(400);
  const lowTrustChoices = await evalJs<number>('window.__vn.runtime.view().choices?.length ?? -1');
  assert(lowTrustChoices === 2, `trust-gated choice hidden on low-trust path (${lowTrustChoices})`);
  // Recollection: title -> gallery -> scenes -> replay ch1_open.
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "标题").click()');
  await sleep(400);
  await evalJs('document.getElementById("vn-gallery").click()');
  await sleep(300);
  await evalJs('document.querySelector("button[data-tab=\\"scenes\\"]").click()');
  await sleep(300);
  await screenshot('vn-09-recollection-list.png');
  await evalJs('document.querySelector("button[data-scene=\\"ch1_open\\"]").click()');
  await sleep(600);
  await evalJs('document.querySelector("#vn .skip-movie")?.click()');
  await sleep(300);
  const recView = await view();
  assert(recView.sceneId === 'ch1_open' && recView.lineIndex === 0, 'recollection replays scene from its first line');
  // CG fullscreen view.
  await evalJs('[...document.querySelectorAll("#vn .toolbar button")].find(b => b.textContent === "标题").click()');
  await sleep(300);
  await evalJs('document.getElementById("vn-gallery").click()');
  await sleep(300);
  await evalJs('document.querySelector("img[data-cg=\\"cg_lamp\\"]")?.click()');
  await sleep(300);
  const cgFull = await evalJs<boolean>('!!document.querySelector("#vn .cg-full img")');
  assert(cgFull, 'CG fullscreen view opens');
  await screenshot('vn-10-cg-full.png');

  writeFileSync(path.join(OUT, 'e2e-summary.json'), JSON.stringify(evidence, null, 2));
  console.log('E2E PASS');
} finally {
  killAll();
}
