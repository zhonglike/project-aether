// F4 asset reference report E2E: import two CC0 assets, place one on a
// scene entity via M0, then verify the reverse-reference report (API +
// editor panel): placed asset shows its referencing entity and the
// deletion guard flags it; unplaced asset reports unreferenced.
// Run: npx tsx tests/e2e-f4-references.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? 'chromium';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9341;
const DATA_DIR = '/tmp/aether-f4-e2e-data';
const OUT = 'docs/evidence/features';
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
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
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

let token = '';
let rev = 0;
let seq = 0;
async function api(method: string, p: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return JSON.parse(await res.text()) as Record<string, unknown>;
}
async function cmd(sceneId: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: `f4e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

function makeGlb(name: string): Buffer {
  const json = JSON.stringify({ asset: { version: '2.0' }, meshes: [{ name }], buffers: [{ byteLength: 0 }] });
  const jsonBytes = Buffer.from(json, 'utf8');
  const padded = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + padded;
  const buf = Buffer.alloc(total, 0x20);
  buf.write('glTF', 0, 'ascii');
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(total, 8);
  buf.writeUInt32LE(padded, 12);
  buf.write('JSON', 16, 'ascii');
  jsonBytes.copy(buf, 20);
  return buf;
}

const CC0 = {
  asset: { licenseId: 'CC0-1.0', licenseName: 'CC0 1.0 Universal', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', terms: { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] }, verification: 'verified' },
  author: 'Jane Author', sourceUrl: 'https://example.org/asset', acquiredAt: new Date().toISOString(), verifiedBy: 'e2e', modificationHistory: [],
};

async function libImport(sceneId: string, name: string): Promise<Record<string, unknown>> {
  return api('POST', `/api/scenes/${sceneId}/library/import`, { name, base64: makeGlb(name).toString('base64'), license: CC0 });
}

// ---- CDP ---------------------------------------------------------------------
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
  spawnDetached('services/backend/.venv/bin/uvicorn', ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'F4 References E2E' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'F4 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'entity.create', { entityId: 'heroSlot', name: 'Hero Slot' });

  const rock = await libImport(sceneId, 'rock.glb');
  const tree = await libImport(sceneId, 'tree.glb');
  assert(rock['ok'] === true && tree['ok'] === true, 'two CC0 assets imported');
  const rockId = (rock['entry'] as Record<string, unknown>)['assetId'] as string;
  const rockHash = (rock['entry'] as Record<string, unknown>)['contentHash'] as string;
  const treeId = (tree['entry'] as Record<string, unknown>)['assetId'] as string;

  // Before placement: nothing referenced.
  const before = await api('GET', `/api/scenes/${sceneId}/library/references`);
  const beforeReport = before['report'] as { totalReferences: number };
  assert(beforeReport.totalReferences === 0, 'no references before placement');

  await cmd(sceneId, 'asset.place', { entityId: 'heroSlot', assetId: rockId, contentHash: rockHash });

  const after = await api('GET', `/api/scenes/${sceneId}/library/references?asset_id=${rockId}`);
  const report = after['report'] as { byAsset: Record<string, Record<string, unknown>[]>; dangling: unknown[]; totalReferences: number };
  const rockRefs = report.byAsset[rockId] ?? [];
  assert(rockRefs.length === 1, 'rock has exactly one reference after placement');
  assert(rockRefs[0]!['kind'] === 'scene-entity' && rockRefs[0]!['entityId'] === 'heroSlot' && rockRefs[0]!['entityName'] === 'Hero Slot', 'reference locates the Hero Slot entity');
  assert(rockRefs[0]!['component'] === 'MeshRenderer' && rockRefs[0]!['field'] === 'mesh', 'reference locates MeshRenderer.mesh');
  assert(report.byAsset[treeId] === undefined, 'tree remains unreferenced');
  assert(report.dangling.length === 0, 'no dangling references');
  const guard = after['guard'] as { referenced: boolean; referenceCount: number; locations: string[] };
  assert(guard.referenced === true && guard.referenceCount === 1, 'deletion guard flags the placed asset');
  assert(guard.locations[0]!.includes('Hero Slot'), 'guard location names the entity');

  // Browser: panel shows reference badges + guard detail.
  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t0 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string }[];
      } catch { /* retry */ }
      if (Date.now() - t0 > 30000) throw new Error('chrome CDP timeout');
      await sleep(300);
    }
  })();
  ws = new WebSocket((targets.find((t) => (t as { type?: string }).type === 'page') ?? targets[0]!).webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = (e) => reject(e); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${EDITOR}/?project=${proj['id']}&scene=${sceneId}&tab=library` });
  await waitPage(`window.__aetherLibrary`, 90000, 'library panel hook');
  await evalJs(`window.__aetherLibrary.refresh()`);
  await waitPage(`window.__aetherLibrary.state().references && window.__aetherLibrary.state().references.totalReferences === 1`, 30000, 'references loaded in panel');
  const panelRefs = await evalJs<Record<string, unknown>>(`window.__aetherLibrary.state().references`);
  const byAsset = (panelRefs as { byAsset: Record<string, unknown[]> }).byAsset;
  assert((byAsset[rockId] ?? []).length === 1, 'panel state carries the rock reference');
  const badgeText = await evalJs<string>(`document.querySelector('[data-testid="ref-count-${rockId}"]')?.textContent ?? ''`);
  assert(badgeText.includes('被引用 1 处'), `panel badge shows referenced count (${badgeText})`);
  const treeBadge = await evalJs<string>(`document.querySelector('[data-testid="ref-count-${treeId}"]')?.textContent ?? ''`);
  assert(treeBadge.includes('未引用'), 'panel badge shows tree unreferenced');
  // Select the rock entry to reveal guard detail.
  await evalJs(`(() => { const els = [...document.querySelectorAll('strong')]; const el = els.find(e => e.textContent === 'rock.glb'); el?.click(); return Boolean(el); })()`);
  await waitPage(`document.querySelector('[data-testid="asset-references"]')?.textContent?.includes('删除守卫')`, 15000, 'guard detail visible');
  const guardText = await evalJs<string>(`document.querySelector('[data-testid="asset-references"]')?.textContent ?? ''`);
  assert(guardText.includes('Hero Slot'), 'guard detail names Hero Slot in panel');
  await shot('f4-01-reference-panel.png');

  console.log('\nF4 REFERENCES E2E PASS');
} finally {
  killAll();
}
