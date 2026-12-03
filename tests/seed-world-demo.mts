// Seed a screenshot-friendly M3 world demo: hills + town + river + bridge +
// road + lake + light scatter + sun. Prints DEMO_PROJECT/DEMO_SCENE.
import { generateTerrain } from '../packages/engine-core/src/index.js';
import { scatter, DEFAULT_SCATTER_RULES } from '../packages/terrain/src/index.js';

const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';

async function api(method: string, p: string, token: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'X-Aether-Token': token, 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

let rev = 0;
async function cmd(sceneId: string, token: string, id: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, token, {
    command: { commandId: id, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

async function main(): Promise<void> {
  const { token } = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  const proj = await api('POST', '/api/projects', token, { name: 'M3 World Demo' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, token, { name: 'Riverside Town' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`, token);

  await cmd(sceneId, token, 'w-gen', 'terrain.generate', {
    seed: 11, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 18,
    originX: -128, originZ: -128, waterLevel: -2,
  });
  await cmd(sceneId, token, 'w-town', 'world.generateTown', {
    prefix: 'town', cx: -30, cz: -20, radius: 26, seed: 5, buildingCount: 7,
  });
  await cmd(sceneId, token, 'w-river', 'world.buildRiver', {
    entityId: 'river-main', points: [{ x: 60, z: -95 }, { x: 48, z: -30 }, { x: 55, z: 30 }, { x: 44, z: 95 }], width: 7,
  });
  await cmd(sceneId, token, 'w-bridge', 'world.buildBridge', {
    entityId: 'bridge-main', from: { x: 30, z: 0 }, to: { x: 78, z: 0 }, width: 5,
  });
  await cmd(sceneId, token, 'w-road', 'world.buildRoad', {
    entityId: 'road-east', points: [{ x: -12, z: 0 }, { x: 30, z: 0 }], width: 5, surface: 'stone',
  });
  await cmd(sceneId, token, 'w-road2', 'world.buildRoad', {
    entityId: 'road-far', points: [{ x: 78, z: 0 }, { x: 95, z: 25 }], width: 5, surface: 'dirt',
  });
  await cmd(sceneId, token, 'w-lake', 'world.buildLake', {
    entityId: 'lake-south', cx: -55, cz: 55, radius: 16,
  });

  const lightTx = await api('POST', `/api/scenes/${sceneId}/transactions`, token, {
    transaction: {
      transactionId: 'w-light', actor: 'owner', baseRevision: rev,
      commands: [
        { type: 'entity.create', params: { entityId: 'sun', name: 'Sun' } },
        { type: 'component.set', params: { entityId: 'sun', componentType: 'Transform', fields: { position: { x: 60, y: 90, z: 40 }, rotation: { x: -50, y: 30, z: 0 } } } },
        { type: 'component.set', params: { entityId: 'sun', componentType: 'Light', fields: { kind: 'directional', color: '#fff2dd', intensity: 1.7 } } },
      ],
    },
  });
  if (lightTx['status'] !== 'committed') throw new Error(`light failed: ${JSON.stringify(lightTx)}`);
  rev = lightTx['revision'] as number;

  // Light scatter away from the town/river corridor (deterministic grid copy).
  const grid = generateTerrain({ seed: 11, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 18, originX: -128, originZ: -128, waterLevel: -2 });
  const placements = scatter(grid, 11, DEFAULT_SCATTER_RULES, 400)
    .filter((p) => Math.hypot(p.x + 30, p.z + 20) > 34 && Math.abs(p.x - 52) > 10 && Math.hypot(p.x + 55, p.z - 55) > 20 && Math.abs(p.z) > 8);
  const commands: Record<string, unknown>[] = [];
  placements.forEach((p, i) => {
    const id = `wsc-${i}`;
    commands.push({ type: 'entity.create', params: { entityId: id, name: `${p.kind}-${i}` } });
    commands.push({
      type: 'component.set',
      params: { entityId: id, componentType: 'Transform', fields: { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: 0, y: (p.rotationY * 180) / Math.PI, z: 0 }, scale: { x: p.scale, y: p.scale, z: p.scale } } },
    });
    commands.push({
      type: 'component.set',
      params: { entityId: id, componentType: 'MeshRenderer', fields: { primitive: p.kind, material: p.kind === 'rock' ? 'stone' : 'default' } },
    });
  });
  const tx = await api('POST', `/api/scenes/${sceneId}/transactions`, token, {
    transaction: { transactionId: 'w-scatter', actor: 'owner', baseRevision: rev, commands },
  });
  if (tx['status'] !== 'committed') throw new Error(`scatter failed: ${JSON.stringify(tx).slice(0, 400)}`);
  console.log(`placed ${placements.length} scatter, final revision ${tx['revision']}`);
  console.log(`DEMO_PROJECT=${proj['id']} DEMO_SCENE=${sceneId}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
