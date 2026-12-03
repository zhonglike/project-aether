// IT-01 (M1+M0): terrain editing survives a Core Host crash.
// Generate + brush + paint, record state hash, SIGKILL the host process,
// reopen the scene (backend respawns host, WAL recovery), verify the
// recovered terrain hash is identical and editing continues.
import * as fs from 'node:fs';
import * as path from 'node:path';

const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const DATA_DIR = process.env.AETHER_DATA_DIR ?? '/tmp/aether-m1-data';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`IT-01 FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}

async function api(method: string, p: string, token: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

function findDiscovery(sceneId: string): { pid: number; fencingEpoch: number } {
  const projectsDir = path.join(DATA_DIR, 'projects');
  for (const proj of fs.readdirSync(projectsDir)) {
    const f = path.join(projectsDir, proj, 'scenes', sceneId, 'core-host.json');
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  throw new Error(`discovery not found for ${sceneId}`);
}

async function main(): Promise<void> {
  const sess = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  const token = sess.token;
  const proj = await api('POST', '/api/projects', token, { name: 'IT-01' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, token, { name: 'Crash Terrain' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`, token);

  let rev = 0;
  const submit = async (commandId: string, type: string, params: Record<string, unknown>) => {
    const r = await api('POST', `/api/scenes/${sceneId}/commands`, token, {
      command: { commandId, actor: 'owner', baseRevision: rev, type, params },
    });
    assert(r['status'] === 'committed', `${type} committed`);
    rev = r['revision'] as number;
  };

  await submit('it01-gen', 'terrain.generate', {
    seed: 11, preset: 'valley', width: 129, depth: 129, cellSize: 2, amplitude: 28,
    originX: -128, originZ: -128, waterLevel: 3,
  });
  await submit('it01-brush1', 'terrain.brush', { mode: 'raise', cx: -20, cz: 10, radius: 18, strength: 5 });
  await submit('it01-brush2', 'terrain.brush', { mode: 'smooth', cx: 30, cz: -15, radius: 22, strength: 0.7 });
  await submit('it01-paint', 'terrain.paint', { layer: 2, cx: 0, cz: 0, radius: 30, strength: 0.6 });
  await submit('it01-channel', 'terrain.carveChannel', { points: [{ x: -100, z: -40 }, { x: -30, z: -5 }, { x: 40, z: 20 }, { x: 110, z: 55 }], width: 7, depth: 2.2 });

  const before = await api('GET', `/api/scenes/${sceneId}/state`, token);
  const hashBefore = before['stateHash'] as string;
  const revBefore = before['revision'] as number;
  console.log(`  pre-crash revision ${revBefore} hash ${hashBefore.slice(0, 12)}…`);

  // Crash the authoritative host hard.
  const disc = findDiscovery(sceneId);
  process.kill(disc.pid, 'SIGKILL');
  console.log(`  killed host pid ${disc.pid} (epoch ${disc.fencingEpoch})`);
  await new Promise((r) => setTimeout(r, 800));

  // Reopen: backend must respawn a host that recovers from WAL.
  const opened = await api('POST', `/api/scenes/${sceneId}/open`, token);
  assert(opened['revision'] === revBefore, `recovered revision ${opened['revision']} == ${revBefore}`);
  const after = await api('GET', `/api/scenes/${sceneId}/state`, token);
  assert(after['stateHash'] === hashBefore, 'recovered state hash identical (terrain + edits intact)');
  const disc2 = findDiscovery(sceneId);
  assert(disc2.fencingEpoch === disc.fencingEpoch + 1, `fencing epoch advanced ${disc.fencingEpoch} -> ${disc2.fencingEpoch}`);

  // Editing continues after recovery; undo reaches pre-crash history.
  rev = revBefore;
  await submit('it01-after', 'terrain.brush', { mode: 'lower', cx: 0, cz: 0, radius: 12, strength: 3 });
  const undo = await api('POST', `/api/scenes/${sceneId}/undo`, token, {});
  assert(undo['status'] === 'committed', 'undo after recovery committed');
  const finalState = await api('GET', `/api/scenes/${sceneId}/state`, token);
  assert(finalState['stateHash'] === hashBefore, 'undo restored exact pre-crash terrain hash');

  console.log('IT01_PASS');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
