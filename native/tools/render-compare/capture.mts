// A4 TS 侧离屏截图（证据工具）：headless Chrome SwiftShader
// （既有路径，同 tests/e2e-f9-screenshot.mts 的 CDP 驱动方式）。
// 用法：./node_modules/.bin/tsx native/tools/render-compare/capture.mts
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const CHROME = process.env.CHROME ?? '/home/hatch/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome';
const CDP_PORT = 9361;
const HTTP_PORT = 18131;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const OUT = path.join(ROOT, 'docs/evidence/g15a-a4/render');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const procs: ChildProcess[] = [];
function cleanup(): void {
  for (const p of procs) {
    try { process.kill(-p.pid!, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  }
}

const SHOTS: { name: string; url: string }[] = [
  { name: 'ts-slice-a-adventure.png', url: `/native/tools/render-compare/page.html?scene=${encodeURIComponent('/samples/g3-animation/play/scenes/scene1.json')}` },
  { name: 'ts-slice-b-harbor-loop.png', url: `/native/tools/render-compare/page.html?scene=${encodeURIComponent('/samples/g5-racing/play/scenes/scene1.json')}` },
  { name: 'ts-slice-c-vn-background.png', url: '/native/tools/render-compare/page.html?vn=1' },
];

async function main(): Promise<void> {
  const server = spawn('python3', ['-m', 'http.server', String(HTTP_PORT), '--bind', '127.0.0.1', '--directory', ROOT], { detached: true, stdio: 'ignore' });
  procs.push(server);
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=640,360', 'about:blank',
  ], { detached: true, stdio: 'ignore' });
  procs.push(chrome);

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
    if (r['exceptionDetails'] || result?.description?.includes('Error')) {
      throw new Error(`eval failed: ${JSON.stringify(r).slice(0, 500)}`);
    }
    return result?.value as T;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 360, deviceScaleFactor: 1, mobile: false });

  for (const shot of SHOTS) {
    await send('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}${shot.url}` });
    const t0 = Date.now();
    for (;;) {
      const done = await evalJs<boolean>('Boolean(window.__done)').catch(() => false);
      if (done) break;
      if (Date.now() - t0 > 60000) throw new Error(`timeout waiting render: ${shot.name}`);
      await sleep(400);
    }
    await sleep(300);
    const r = await send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: 640, height: 360, scale: 1 },
      captureBeyondViewport: false,
    });
    const data = r['data'] as string;
    if (!data) throw new Error(`no screenshot data: ${shot.name}`);
    fs.writeFileSync(path.join(OUT, shot.name), Buffer.from(data, 'base64'));
    console.log(`captured ${shot.name}`);
  }
  console.log('TS screenshots done (SwiftShader; GPU NOT VERIFIED)');
}

main()
  .then(() => { cleanup(); process.exit(0); })
  .catch((e) => { console.error(e); cleanup(); process.exit(1); });
