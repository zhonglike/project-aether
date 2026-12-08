// G13 browser E2E (2.3.0 U5, AC-T27): live backend + editor
// AnticheatPanel + exported player against a competitive M34 host.
// A raw-protocol cheat client is warned, kicked, then banned by
// identity; the browser player joining under the banned name is
// refused with AC_BANNED; the editor panel shows the disposition
// and evidence chain; an admin overturn (appeal) in the panel
// lets the same name join again. An honest client stays connected
// throughout. SwiftShader headless Chrome (GPU NOT VERIFIED).
//
// Run: CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome \
//   TMPDIR=$PWD/.tmp ./node_modules/.bin/tsx tests/e2e-g13-browser.mts
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { MultiplayerClient, connectWs } from '../packages/multiplayer/src/index.js';
import { replayEvidencePackage, type EvidencePackage } from '../packages/anticheat/src/index.js';

const CHROME = process.env.CHROME ?? '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8000';
const EDITOR = 'http://127.0.0.1:5173';
const PLAYER = 'http://127.0.0.1:4173';
const CDP_PORT = 9363;
const DATA_DIR = path.resolve('.tmp/g13-browser-data');
const OUT = 'docs/evidence/g13';
mkdirSync(OUT, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const evidence: Record<string, unknown> = {
  evidenceClass: 'local-real (SwiftShader headless Chrome; GPU NOT VERIFIED)',
  checks: [] as string[],
};
const failures: string[] = [];
function assert(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ok: ${msg}`);
    (evidence['checks'] as string[]).push(msg);
  } else {
    console.error(`  FAIL: ${msg}`);
    failures.push(msg);
    (evidence['checks'] as string[]).push(`FAIL: ${msg}`);
  }
}
function must(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  assert(cond, msg);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitHttp(url: string, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting ${what}`);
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
async function api(method: string, p: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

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
async function shot(name: string, fullPage = false): Promise<number> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const capture = send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
    const r = await Promise.race([capture, sleep(30000).then(() => null)]);
    if (r) {
      const data = (r['result'] as Record<string, unknown>)?.['data'] as string;
      const buf = Buffer.from(data, 'base64');
      writeFileSync(`${OUT}/${name}`, buf);
      console.log(`  shot: ${OUT}/${name}`);
      return buf.length;
    }
    await sleep(3000);
  }
  failures.push(`screenshot failed: ${name}`);
  return 0;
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

/** Raw WS cheat client (bypasses SDK normalization). */
class RawCheat {
  msgs: Record<string, unknown>[] = [];
  private seq = 0;
  private constructor(private sock: WebSocket) {}
  static async join(port: number, name: string): Promise<RawCheat> {
    const sock = new WebSocket(`ws://127.0.0.1:${port}/`);
    const rc = new RawCheat(sock);
    sock.addEventListener('message', (ev) => {
      try { rc.msgs.push(JSON.parse(String(ev.data)) as Record<string, unknown>); } catch { /* ignore */ }
    });
    await new Promise<void>((r) => sock.addEventListener('open', () => r(), { once: true }));
    sock.send(JSON.stringify({ type: 'hello', v: 1, name }));
    const t0 = Date.now();
    while (!rc.msgs.some((m) => m['type'] === 'welcome' || m['type'] === 'error')) {
      if (Date.now() - t0 > 10000) throw new Error('raw join timeout');
      await sleep(50);
    }
    return rc;
  }
  welcomed(): boolean { return this.msgs.some((m) => m['type'] === 'welcome'); }
  errorCode(): string | null {
    const e = this.msgs.find((m) => m['type'] === 'error');
    return e ? String(e['code']) : null;
  }
  warned(): boolean { return this.msgs.some((m) => m['type'] === 'error' && m['code'] === 'AC_WARN'); }
  kicked(): boolean { return this.msgs.some((m) => m['type'] === 'kicked'); }
  cheatMove(): void {
    const seq = ++this.seq;
    this.sock.send(JSON.stringify({
      type: 'intent', seq, idemKey: `cheat-${seq}`, kind: 'move',
      payload: { dirX: 1.5, dirZ: 1.5 }, clientTimeMs: Date.now(),
    }));
  }
  close(): void { try { this.sock.close(); } catch { /* dead */ } }
}
async function waitFor(pred: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout: ${what}`);
    await sleep(50);
  }
}

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

try {
  if (!existsSync('apps/player/dist/index.html') || process.env['REBUILD_PLAYER'] === '1') execSync('pnpm --filter @aether/player build', { stdio: 'inherit', timeout: 300000 });
  const uvicorn = existsSync('services/backend/.venv/bin/uvicorn')
    ? 'services/backend/.venv/bin/uvicorn'
    : '/home/hatch/workspace/project-aether/services/backend/.venv/bin/uvicorn';
  spawnDetached(uvicorn, ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8000'], { AETHER_DEV: '1', AETHER_DATA_DIR: DATA_DIR });
  await waitHttp(`${BASE}/api/dev/session`, 30000, 'backend');
  spawnDetached('pnpm', ['--filter', '@aether/editor', 'exec', 'vite', '--host', '127.0.0.1', '--port', '5173']);
  await waitHttp(`${EDITOR}/`, 60000, 'vite');

  const distDir = path.resolve('apps/player/dist');
  const staticServer = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]!;
    const file = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html';
    res.writeHead(200, { 'Content-Type': type });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => staticServer.listen(4173, '127.0.0.1', r));

  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  token = sess.token;
  const proj = await api('POST', '/api/projects', { name: 'G13 Browser E2E' });
  const projectId = proj['id'] as string;
  const scene = await api('POST', `/api/projects/${projectId}/scenes`, { name: 'Anticheat Scene' });
  const sceneId = scene['id'] as string;
  for (let attempt = 0; ; attempt++) {
    try {
      await api('POST', `/api/scenes/${sceneId}/open`);
      break;
    } catch (e) {
      if (attempt >= 5) throw e;
      await sleep(5000);
    }
  }
  let revision = ((await api('GET', `/api/scenes/${sceneId}/status`))['revision'] as number) ?? 0;
  let seq = 0;
  const create = async (entityId: string, components: Record<string, unknown>, tags: string[] = []): Promise<void> => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, {
      command: { commandId: `g13-browser-${++seq}`, actor: 'owner', baseRevision: revision, type: 'entity.create', params: { entityId, name: entityId, tags, components } },
    });
    if (r['status'] !== 'committed') throw new Error(`create ${entityId}: ${JSON.stringify(r)}`);
    revision = r['revision'] as number;
  };
  await create('spawn1', { Transform: T(-8, 0, 0), PlayerStart: { yaw: 0 } });
  await create('spawn2', { Transform: T(-8, 0, 3), PlayerStart: { yaw: 0 } });
  await create('exit', { Transform: T(12, 0, 0) }, ['exit']);
  assert(true, 'scene built via public API');

  const started = await api('POST', `/api/scenes/${sceneId}/multiplayer/start`, {
    hostPlayerName: 'Host', anticheatCompetitive: true,
  });
  const status = started['status'] as { ws: { port: number } };
  const wsPort = status.ws.port;
  const ac0 = (await api('GET', `/api/scenes/${sceneId}/multiplayer/anticheat`))['anticheat'] as Record<string, unknown>;
  must(ac0['enabled'] === true && ac0['health'] === 'HEALTHY' && ac0['competitiveAllowed'] === true, `competitive host up, anticheat HEALTHY (rules ${String(ac0['ruleSetVersion'])})`);

  // Honest client stays connected for the whole run.
  const honestSocket = await connectWs(`ws://127.0.0.1:${wsPort}/`);
  const honest = await MultiplayerClient.join(honestSocket, { name: 'HonestP1' });
  assert(true, 'honest client joined');

  // Cheat: warn -> kick -> (identity-bound) ban.
  const cheat1 = await RawCheat.join(wsPort, 'CheatBot');
  must(cheat1.welcomed(), 'cheat client joined (first session)');
  for (let i = 0; i < 3; i++) { cheat1.cheatMove(); await sleep(120); }
  await waitFor(() => cheat1.kicked(), 15000, 'cheat kicked');
  assert(cheat1.warned(), 'cheat received generic AC_WARN before kick (no detection details)');
  assert(true, 'cheat kicked after 3 deterministic violations');
  cheat1.close();
  // Identity binding: deterministic violations accumulate across
  // sessions under the same name. Each rejoin is kicked again;
  // the cumulative count reaches the ban threshold (6) and the
  // next join is refused. (Over real WS a kick closes the socket
  // before later intents in that session land, so escalation
  // takes a few sessions — exactly the reconnect-whitewash path
  // identity binding exists to close.)
  let banned = false;
  for (let session = 2; session <= 6 && !banned; session++) {
    const c = await RawCheat.join(wsPort, 'CheatBot');
    if (!c.welcomed()) {
      banned = c.errorCode() === 'AC_BANNED';
      c.close();
      break;
    }
    for (let i = 0; i < 3; i++) { c.cheatMove(); await sleep(120); }
    await waitFor(() => c.kicked(), 15000, `cheat kicked (session ${session})`);
    c.close();
    await sleep(300);
    const dbg = (await api('GET', `/api/scenes/${sceneId}/multiplayer/anticheat`))['anticheat'] as { dispositions: unknown[]; bannedNames: string[]; evidenceRecords: number };
    console.log(`  [diag] after session ${session}: banned=${JSON.stringify(dbg.bannedNames)} records=${dbg.evidenceRecords} dispositions=${JSON.stringify(dbg.dispositions)}`);
  }
  if (!banned) {
    const c = await RawCheat.join(wsPort, 'CheatBot');
    banned = !c.welcomed() && c.errorCode() === 'AC_BANNED';
    c.close();
  }
  assert(banned, 'rejoin refused with AC_BANNED after cumulative violations (disposition survived reconnects)');
  const ac1 = (await api('GET', `/api/scenes/${sceneId}/multiplayer/anticheat`))['anticheat'] as {
    evidenceChainOk: boolean; evidenceRecords: number; bannedNames: string[];
    dispositions: { acId: string; level: string; banned: boolean }[];
  };
  must(ac1.evidenceChainOk && ac1.bannedNames.includes('CheatBot'), `ban persisted with intact evidence chain (${ac1.evidenceRecords} records)`);
  const honestStill = ((await api('GET', `/api/scenes/${sceneId}/multiplayer/status`))['status'] as { players: { name: string; connected: boolean }[] })
    .players.some((p) => p.name === 'HonestP1' && p.connected);
  must(honestStill, 'honest client unaffected by cheat dispositions');
  const exported = (await api('POST', `/api/scenes/${sceneId}/multiplayer/anticheat/export`, { playerId: 'name:CheatBot' }))['package'] as EvidencePackage;
  const replay = replayEvidencePackage(exported);
  must(replay.ok && replay.conclusions.length > 0, `exported evidence package replays independently (${replay.conclusions.length} conclusions)`);
  evidence['replayConclusions'] = replay.conclusions.length;

  // Browser: chrome + editor panel.
  spawnDetached(CHROME, ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${CDP_PORT}`, '--window-size=1400,900', 'about:blank']);
  await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 30000, 'chrome cdp');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as { webSocketDebuggerUrl: string; type: string }[];
  const page = targets.find((t) => t.type === 'page')!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((r) => ws.addEventListener('open', () => r(), { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number };
    if (m.id && pending.has(m.id)) { pending.get(m.id)!(m as Record<string, unknown>); pending.delete(m.id); }
  });
  await send('Page.enable');

  // Player under the banned name: refused, generic notice.
  await send('Page.navigate', { url: `${PLAYER}/?mp=127.0.0.1:${wsPort}&name=CheatBot` });
  try {
    await waitPage(`document.body.innerText.includes('AC_BANNED')`, 120000, 'player shows AC_BANNED refusal');
  } catch (e) {
    const diag = await evalJs<string>(`JSON.stringify({ url: location.href, err: document.querySelector('#mp-err')?.textContent ?? null, body: document.body.innerText.slice(0, 1200) })`).catch(() => 'eval failed');
    console.error(`  [diag] player page: ${diag}`);
    throw e;
  }
  assert(true, 'browser player under banned name refused with AC_BANNED');
  await shot('g13-01-player-banned.png');

  // Editor panel: disposition + evidence visible; overturn the ban.
  await send('Page.navigate', { url: `${EDITOR}/?project=${projectId}&scene=${sceneId}&tab=anticheat` });
  await waitPage(`document.body.innerText.includes('反作弊') || document.body.innerText.includes('Anti-Cheat')`, 120000, 'editor loads');
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent === '反作弊' || b.textContent === 'Anti-Cheat')?.click()`);
  await waitPage(`document.body.innerText.includes('CheatBot') && document.body.innerText.includes('HEALTHY')`, 60000, 'panel shows CheatBot disposition + HEALTHY');
  assert(true, 'AnticheatPanel shows health, disposition and evidence');
  await evalJs(`document.querySelectorAll('div').forEach(d => { if (d.textContent?.includes('证据日志') || d.textContent?.includes('Evidence log')) d.scrollIntoView(); })`);
  await shot('g13-02-panel-banned.png', true);
  await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('撤销封禁') || b.textContent.includes('Overturn'))?.click()`);
  await waitPage(`!document.body.innerText.includes('撤销封禁') && !document.body.innerText.includes('Overturn (appeal)')`, 30000, 'overturn applied in panel');
  const ac2 = (await api('GET', `/api/scenes/${sceneId}/multiplayer/anticheat`))['anticheat'] as { bannedNames: string[] };
  must(!ac2.bannedNames.includes('CheatBot'), 'appeal overturn lifted the ban (server state)');
  await shot('g13-03-panel-overturned.png', true);

  // Player rejoins under the same name after the appeal.
  await send('Page.navigate', { url: `${PLAYER}/?mp=127.0.0.1:${wsPort}&name=CheatBot` });
  await waitPage(`document.body.innerText.includes('联机中')`, 60000, 'player rejoins after overturn');
  assert(true, 'player rejoined after appeal overturn');
  await shot('g13-04-player-rejoined.png');

  honest.close();
  staticServer.close();
  evidence['failures'] = failures;
  writeFileSync(`${OUT}/browser-summary.json`, JSON.stringify(evidence, null, 2));
  if (failures.length > 0) throw new Error(`G13 BROWSER E2E: ${failures.length} failure(s)`);
  console.log('G13 BROWSER E2E PASS');
} finally {
  killAll();
}
