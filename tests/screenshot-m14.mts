// M14 editor screenshots via headless Chrome CDP.
// Prereqs: backend on :8000, editor vite on :5173, seed-m14-demo run first.
// Usage: DEMO_PROJECT=<id> DEMO_SCENE=<id> npx tsx tests/screenshot-m14.mts
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const PORT = 9333;
const project = process.env.DEMO_PROJECT;
const scene = process.env.DEMO_SCENE;
if (!project || !scene) throw new Error('DEMO_PROJECT/DEMO_SCENE required');
const OUT = 'docs/evidence/m14';
mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  `--remote-debugging-port=${PORT}`, '--window-size=1600,1200', 'about:blank',
], { stdio: 'ignore' });

async function waitJson(url: string, timeoutMs = 20000): Promise<unknown> {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${url}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

let msgId = 0;
const pending = new Map<number, (v: unknown) => void>();
let ws: WebSocket;
function send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, resolve as (v: unknown) => void);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(expression: string): Promise<unknown> {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const result = (r['result'] as Record<string, unknown>)?.['result'] as Record<string, unknown> | undefined;
  return result?.['value'];
}
async function shot(name: string): Promise<void> {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
  writeFileSync(`${OUT}/${name}`, Buffer.from(data, 'base64'));
  console.log(`saved ${OUT}/${name}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  const targets = await waitJson(`http://127.0.0.1:${PORT}/json`) as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((t) => t.type === 'page') ?? targets[0]!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');

  const url = `http://localhost:5173/?project=${project}&scene=${scene}&tab=script`;
  await send('Page.navigate', { url });
  // Wait for the script panel canvas (node cards) to render.
  const t0 = Date.now();
  for (;;) {
    const ready = await evalJs(`document.body.innerText.includes('编译通过')`);
    if (ready === true) break;
    if (Date.now() - t0 > 60000) throw new Error('script panel did not render compile-ok state');
    await sleep(500);
  }
  await sleep(1500);
  // Scroll the right panel so the node canvas is fully visible.
  await evalJs(`(() => { const els = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible'); const panel = els.sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; if (panel) panel.scrollTop = 150; return els.length; })()`);
  await sleep(800);
  await shot('m14-01-script-graph.png');

  // Select the setTransform node to show its parameter editor.
  await evalJs(`(() => { const els = [...document.querySelectorAll('div')]; const el = els.find(e => e.textContent === 'Set Transform'); el?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); return !!el; })()`);
  await sleep(800);
  await shot('m14-02-node-params.png');

  // Scroll to diagnostics + permissions area.
  await evalJs(`(() => { const els = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible'); const panel = els.sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; if (panel) panel.scrollTop = panel.scrollHeight; return els.length; })()`);
  await sleep(800);
  await shot('m14-03-diagnostics.png');
} finally {
  chrome.kill('SIGKILL');
}
console.log('SCREENSHOTS DONE');
