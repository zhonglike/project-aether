// Seed an M9 editor demo scene for screenshots: terrain + town + prefab
// instances + runtime params + a saved preset. Prints DEMO_PROJECT /
// DEMO_SCENE / DEMO_SELECT (comma-separated entity ids to pre-select).
import { generateTerrain, sampleHeight } from '../packages/engine-core/src/index.js';

const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const terrain = generateTerrain({ seed: 7, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 16, originX: -128, originZ: -128, waterLevel: -2 });
const groundY = (x: number, z: number) => Math.round(sampleHeight(terrain, x, z) * 10) / 10;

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
let n = 0;
async function cmd(sceneId: string, token: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, token, {
    command: { commandId: `m9seed-${n++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

async function main(): Promise<void> {
  const { token } = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  const proj = await api('POST', '/api/projects', token, { name: 'M9 Editor Demo' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, token, { name: 'M9 Showcase' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`, token);

  await cmd(sceneId, token, 'terrain.generate', {
    seed: 7, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 16,
    originX: -128, originZ: -128, waterLevel: -2,
  });
  await cmd(sceneId, token, 'world.generateTown', {
    prefix: 'town', cx: -25, cz: -15, radius: 24, seed: 3, buildingCount: 6,
  });
  await cmd(sceneId, token, 'entity.create', { entityId: 'sun', name: 'Sun' });
  await cmd(sceneId, token, 'component.set', { entityId: 'sun', componentType: 'Light', fields: { kind: 'directional', intensity: 1.6, color: '#fff2d8' } });
  await cmd(sceneId, token, 'component.set', { entityId: 'sun', componentType: 'Transform', fields: { position: { x: 30, y: 40, z: 20 }, rotation: { x: -50, y: 35, z: 0 } } });

  // Prefab source: a small shrine (base + crystal) then two instances.
  await cmd(sceneId, token, 'entity.create', { entityId: 'shrine', name: 'Shrine' });
  await cmd(sceneId, token, 'component.set', { entityId: 'shrine', componentType: 'MeshRenderer', fields: { primitive: 'cylinder', material: 'stone' } });
  await cmd(sceneId, token, 'component.set', { entityId: 'shrine', componentType: 'Transform', fields: { position: { x: 18, y: groundY(18, 10) + 0.5, z: 10 }, scale: { x: 2, y: 1, z: 2 } } });
  await cmd(sceneId, token, 'entity.create', { entityId: 'shrine-crystal', name: 'Crystal', parentId: 'shrine' });
  await cmd(sceneId, token, 'component.set', { entityId: 'shrine-crystal', componentType: 'MeshRenderer', fields: { primitive: 'crystal', material: 'default' } });
  await cmd(sceneId, token, 'component.set', { entityId: 'shrine-crystal', componentType: 'Transform', fields: { position: { x: 0, y: 1.6, z: 0 } } });
  await cmd(sceneId, token, 'prefab.define', { prefabId: 'shrine-pf', name: 'Shrine', sourceEntityId: 'shrine' });
  await cmd(sceneId, token, 'prefab.instantiate', { prefabId: 'shrine-pf', instanceId: 'shrine-a', position: { x: 26, y: groundY(26, -6) + 0.5, z: -6 } });
  await cmd(sceneId, token, 'prefab.instantiate', { prefabId: 'shrine-pf', instanceId: 'shrine-b', position: { x: 10, y: groundY(10, 22) + 0.5, z: 22 } });
  await cmd(sceneId, token, 'prefab.setOverride', { instanceId: 'shrine-b', localId: 'shrine', componentType: 'MeshRenderer', field: 'material', value: 'wood' });

  // A few props + runtime params + preset + mod for panel screenshots.
  await cmd(sceneId, token, 'entity.create', { entityId: 'hero', name: 'Hero' });
  await cmd(sceneId, token, 'component.set', { entityId: 'hero', componentType: 'MeshRenderer', fields: { primitive: 'capsule', material: 'default' } });
  await cmd(sceneId, token, 'component.set', { entityId: 'hero', componentType: 'Transform', fields: { position: { x: 14, y: groundY(14, 6) + 1, z: 6 } } });
  await cmd(sceneId, token, 'scene.setSetting', { key: 'runtime', value: { walkSpeed: 6, sprintMultiplier: 2, eyeHeight: 0.72, thirdPersonDistance: 5.5 } });
  await cmd(sceneId, token, 'scene.setSetting', { key: 'playerConfig', value: { sensitivity: 1.2, quality: 'high', showHud: true } });
  await cmd(sceneId, token, 'preset.save', { presetId: 'preset-day', name: '白天' });
  await cmd(sceneId, token, 'mod.install', {
    manifest: {
      id: 'demo-mod', name: 'Demo Mod', version: '1.0.0', description: 'M9 截图演示 MOD',
      settings: { runtime: { walkSpeed: 7 } },
      templates: [{ name: 'Turret', components: { MeshRenderer: { primitive: 'cylinder', material: 'stone' } } }],
    },
  });
  await cmd(sceneId, token, 'entity.setFlags', { entityId: 'hero', layer: 'Characters' });
  await api('POST', `/api/scenes/${sceneId}/checkpoint`, token);

  console.log(`DEMO_PROJECT=${proj['id']}`);
  console.log(`DEMO_SCENE=${sceneId}`);
  console.log('DEMO_SELECT=shrine-a,hero');
}

await main();
