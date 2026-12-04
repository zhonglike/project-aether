// F9 Player screenshot E2E: real capture -> browser download ->
// PNG file on disk validated (signature + dimensions), plus the
// failure path surfacing a toast. SwiftShader rendering.
// Run: CHROME=... npx tsx tests/e2e-f9-screenshot.mts
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? 'google-chrome';
const CDP_PORT = 9349;
const HTTP_PORT = 18099;
const DOWNLOAD_DIR = '/tmp/aether-f9-downloads';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let failures = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`  ok: ${msg}`);
  else { failures++; console.error(`  FAIL: ${msg}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const procs: ChildProcess[] = [];
function cleanup(): void {
  for (const p of procs) { try { process.kill(-p.pid!, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } } }
}

async function main(): Promise<void> {
  const server = spawn('python3', ['-m', 'http.server', String(HTTP_PORT), '--bind', '127.0.0.1', '--directory', path.join(ROOT, 'apps/player/dist')], { detached: true, stdio: 'ignore' });
  procs.push(server);
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1280,720', 'about:blank',
  ], { detached: true, stdio: 'ignore' });
  procs.push(chrome);

  // CDP connect.
  let ws: WebSocket | null = null;
  for (let i = 0; i < 60 && !ws; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const targets = await res.json() as { type: string; webSocketDebuggerUrl?: string }[];
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl!);
        await new Promise((resolve, reject) => { ws!.onopen = resolve; ws!.onerror = reject; });
      }
    } catch { /* not up yet */ }
    if (!ws) await sleep(500);
  }
  if (!ws) throw new Error('CDP connect failed');
  let seq = 0;
  const pending = new Map<number, (v: Record<string, unknown>) => void>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as { id?: number; result?: Record<string, unknown> };
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg.result ?? {}); pending.delete(msg.id); }
  };
  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws!.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const result = r['result'] as { value?: T; description?: string } | undefined;
    if ((r['exceptionDetails'] as unknown) || result?.description?.includes('Error')) {
      throw new Error(`eval failed: ${JSON.stringify(r).slice(0, 300)}`);
    }
    return result?.value as T;
  };
  const waitPage = async (expr: string, timeoutMs: number, label: string): Promise<void> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evalJs<boolean>(`Boolean(${expr})`).catch(() => false)) return;
      await sleep(400);
    }
    throw new Error(`timeout waiting: ${label}`);
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}/` });
  await waitPage(`window.__aetherPlayerScreenshot && document.getElementById('loading').style.display === 'none'`, 90000, 'player loaded');
  await sleep(2000); // let frames render

  const canvasSize = await evalJs<{ w: number; h: number }>(`(() => { const c = document.querySelector('canvas'); return { w: c.width, h: c.height }; })()`);
  const result = await evalJs<{ ok: boolean; filename?: string; width?: number; height?: number }>(`window.__aetherPlayerScreenshot.capture()`);
  assert(result.ok === true, `capture succeeded (${JSON.stringify(result)})`);
  assert(result.width === canvasSize.w && result.height === canvasSize.h, `dimensions match canvas (${result.width}x${result.height} vs ${canvasSize.w}x${canvasSize.h})`);

  // Wait for the downloaded file.
  let file: string | null = null;
  for (let i = 0; i < 50 && !file; i++) {
    const names = fs.readdirSync(DOWNLOAD_DIR).filter((n) => n.endsWith('.png'));
    if (names.length > 0) file = path.join(DOWNLOAD_DIR, names[0]!);
    else await sleep(300);
  }
  assert(file !== null, 'PNG file downloaded to disk');
  if (file) {
    const bytes = fs.readFileSync(file);
    assert(bytes.length > 1000, `PNG has real content (${bytes.length} bytes)`);
    assert(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47, 'PNG signature valid');
    const w = bytes.readUInt32BE(16);
    const h = bytes.readUInt32BE(20);
    assert(w === canvasSize.w && h === canvasSize.h, `file IHDR dimensions match canvas (${w}x${h})`);
    assert(path.basename(file).startsWith('aether-scene1-'), `timestamped filename (${path.basename(file)})`);
    fs.copyFileSync(file, path.join(ROOT, 'docs/evidence/features/f9-01-player-screenshot.png'));
    console.log('  shot: docs/evidence/features/f9-01-player-screenshot.png');
  }

  // Second capture same session: filename conflict handling (may or
  // may not collide by second; either way a distinct file lands).
  const result2 = await evalJs<{ ok: boolean; filename?: string }>(`window.__aetherPlayerScreenshot.capture()`);
  assert(result2.ok === true && result2.filename !== result.filename, `second capture distinct filename (${result2.filename})`);

  // Failure path: broken capture surfaces a toast, no crash.
  const broken = await evalJs<{ ok: boolean; error?: string }>(`window.__aetherPlayerScreenshot.captureBroken()`);
  assert(broken.ok === false, 'broken capture reports failure');
  const toastText = await evalJs<string>(`document.getElementById('toast').textContent`);
  assert(toastText.includes('截图失败'), `failure toast visible (${toastText})`);

  // Success toast after a good capture.
  await evalJs(`window.__aetherPlayerScreenshot.capture()`);
  const okToast = await evalJs<string>(`document.getElementById('toast').textContent`);
  assert(okToast.includes('截图已保存'), `success toast visible (${okToast})`);

  ws.close();
}

main()
  .then(() => {
    cleanup();
    if (failures > 0) { console.error(`\n${failures} FAILURES`); process.exit(1); }
    console.log('\nF9 SCREENSHOT E2E PASS');
  })
  .catch((err) => {
    cleanup();
    console.error(err);
    process.exit(1);
  });
