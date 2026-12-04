// M16 editor E2E: license-governed asset library against a live backend.
// Imports a CC0 asset (commercial menu), an NC asset (non-commercial menu)
// and an unverified asset (quarantine); places the CC0 asset in the scene
// via M0; commercial export passes; then places the unverified asset and
// commercial export is BLOCKED with reasons; after license verification
// (CC-BY-NC) it moves to the non-commercial menu and non-commercial export
// passes with a LICENSES manifest. Browser verifies the two-menu UI.
// Run: npx tsx tests/e2e-m16-library.mts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const CDP_PORT = 9336;
const DATA_DIR = '/tmp/aether-m16-e2e-data';
const OUT = 'docs/evidence/m16';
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
    command: { commandId: `m16e2e-${seq++}`, actor: 'owner', baseRevision: rev, type, params },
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

const TERMS: Record<string, Record<string, unknown>> = {
  'CC0-1.0': { commercialUse: 'allowed', attributionRequired: false, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'allowed', restrictions: [] },
  'CC-BY-NC-4.0': { commercialUse: 'denied', attributionRequired: true, shareAlike: false, modificationsAllowed: true, redistributionAllowed: true, embedInCommercialGame: 'denied', restrictions: ['noncommercial-only'] },
};
function license(id: string | null): Record<string, unknown> {
  if (id === null) {
    return {
      asset: { licenseId: 'unknown', licenseName: 'Unknown license', terms: { commercialUse: 'unknown', attributionRequired: false, shareAlike: false, modificationsAllowed: 'unknown', redistributionAllowed: 'unknown', embedInCommercialGame: 'unknown', restrictions: [] }, verification: 'unverified', verificationNote: 'no license evidence recorded' },
      author: '', sourceUrl: '', acquiredAt: new Date().toISOString(), modificationHistory: [],
    };
  }
  return {
    asset: { licenseId: id, licenseName: id, licenseUrl: `https://creativecommons.org/licenses/${id.toLowerCase()}/`, terms: TERMS[id], verification: 'verified' },
    author: 'Jane Author', sourceUrl: 'https://example.org/asset', acquiredAt: new Date().toISOString(), verifiedBy: 'e2e', modificationHistory: [],
  };
}

async function libImport(sceneId: string, name: string, lic: Record<string, unknown>): Promise<Record<string, unknown>> {
  return api('POST', `/api/scenes/${sceneId}/library/import`, { name, base64: makeGlb(name).toString('base64'), license: lic });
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
  const proj = await api('POST', '/api/projects', { name: 'M16 Library E2E' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, { name: 'M16 Scene' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`);
  await cmd(sceneId, 'entity.create', { entityId: 'rockSlot', name: 'Rock Slot' });
  await cmd(sceneId, 'entity.create', { entityId: 'mysterySlot', name: 'Mystery Slot' });

  // Import three assets with three license outcomes.
  const rock = await libImport(sceneId, 'rock.glb', license('CC0-1.0'));
  assert(rock['ok'] === true, 'CC0 asset imported');
  const tree = await libImport(sceneId, 'tree.glb', license('CC-BY-NC-4.0'));
  assert(tree['ok'] === true, 'NC asset imported');
  const mystery = await libImport(sceneId, 'mystery.glb', license(null));
  assert(mystery['ok'] === true, 'unverified asset imported (into quarantine)');
  const rockId = (rock['entry'] as Record<string, unknown>)['assetId'] as string;
  const mysteryId = (mystery['entry'] as Record<string, unknown>)['assetId'] as string;
  const rockHash = (rock['entry'] as Record<string, unknown>)['contentHash'] as string;
  const mysteryHash = (mystery['entry'] as Record<string, unknown>)['contentHash'] as string;

  const listC = await api('GET', `/api/scenes/${sceneId}/library?menu=commercial`);
  assert(((listC['entries'] as unknown[]).length) === 1, 'commercial menu holds exactly the CC0 asset');
  const counts = listC['counts'] as Record<string, number>;
  assert(counts['commercial'] === 1 && counts['noncommercial'] === 1 && counts['unverified'] === 1, 'menu counts 1/1/1');

  // Place CC0 asset via M0; commercial export passes with manifest.
  await cmd(sceneId, 'asset.place', { entityId: 'rockSlot', assetId: rockId, contentHash: rockHash });
  const exp1 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp1['ok'] === true, 'commercial export passes with only CC0 referenced');
  assert(String(exp1['licensesManifest']).includes('CC0-1.0'), 'LICENSES manifest lists CC0');

  // Place unverified asset; commercial export BLOCKED.
  await cmd(sceneId, 'asset.place', { entityId: 'mysterySlot', assetId: mysteryId, contentHash: mysteryHash });
  const exp2 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp2['ok'] === false, 'commercial export blocked by unverified asset');
  const blocked = exp2['blocked'] as { assetId: string; menu: string; reasons: string[] }[];
  assert(blocked.length === 1 && blocked[0]!.assetId === mysteryId && blocked[0]!.menu === 'unverified', 'block names the unverified asset with reasons');

  // Verify its license as NC: moves to non-commercial menu; commercial
  // still blocked (now as NC), non-commercial export passes.
  const set = await api('POST', `/api/scenes/${sceneId}/library/${mysteryId}/license`, { license: license('CC-BY-NC-4.0'), note: 'verified NC on source page' });
  assert(set['ok'] === true, 'license verification recorded');
  const exp3 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: true });
  assert(exp3['ok'] === false && (exp3['blocked'] as { menu: string }[])[0]!.menu === 'noncommercial', 'commercial export still blocked, now as noncommercial');
  const exp4 = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: false });
  assert(exp4['ok'] === true, 'non-commercial export passes');
  assert(String(exp4['licensesManifest']).includes('CC-BY-NC-4.0'), 'manifest lists NC license');

  // Browser: two-menu UI renders, quarantine view shows the flow.
  spawnDetached(CHROME, [
    '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    `--remote-debugging-port=${CDP_PORT}`, '--window-size=1600,1200', 'about:blank',
  ]);
  const targets = await (async () => {
    const t0 = Date.now();
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string; type: string }[];
      } catch { /* retry */ }
      if (Date.now() - t0 > 20000) throw new Error('chrome CDP timeout');
      await sleep(300);
    }
  })();
  const page = targets.find((t) => t.type === 'page') ?? targets[0]!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: `${EDITOR}/?project=${proj['id']}&scene=${sceneId}&tab=library` });
  await waitPage(`window.__aetherLibrary`, 90000, 'library panel');
  await waitPage(`document.body.innerText.includes('可商用资产')`, 30000, 'commercial menu visible');
  await evalJs(`window.__aetherLibrary.refresh()`);
  await sleep(600);
  const state1 = await evalJs<{ menu: string; names: string[] }>(`window.__aetherLibrary.state()`);
  assert(state1.names.includes('rock.glb'), 'commercial menu UI lists rock.glb');
  await shot('m16-01-commercial-menu.png');

  await evalJs(`window.__aetherLibrary.setMenu('noncommercial')`);
  await sleep(800);
  const state2 = await evalJs<{ names: string[] }>(`window.__aetherLibrary.state()`);
  assert(state2.names.includes('tree.glb') && state2.names.includes('mystery.glb'), 'noncommercial menu UI lists NC assets');
  await waitPage(`document.body.innerText.includes('禁止用于商业游戏')`, 15000, 'NC warning visible');
  await shot('m16-02-noncommercial-menu.png');

  const expUi = await evalJs<{ ok: boolean }>(`window.__aetherLibrary.exportCheck(true)`);
  assert(expUi.ok === false, 'export gate blocks commercial export from the UI');
  await waitPage(`document.body.innerText.includes('检查未通过')`, 15000, 'export block visible in UI');
  await shot('m16-03-export-blocked.png');

  // Save/reopen: library + scene references survive a host restart cycle.
  await api('POST', `/api/scenes/${sceneId}/close`);
  await api('POST', `/api/scenes/${sceneId}/open`);
  const listAfter = await api('GET', `/api/scenes/${sceneId}/library`);
  assert(((listAfter['entries'] as unknown[]).length) === 3, 'library survives close/reopen (3 entries)');
  const expAfter = await api('POST', `/api/scenes/${sceneId}/library/export-check`, { commercial: false });
  assert(expAfter['ok'] === true && expAfter['referencedCount'] === 2, 'scene references intact after reopen');

  console.log('\nM16 LIBRARY E2E PASS');
} finally {
  killAll();
}
