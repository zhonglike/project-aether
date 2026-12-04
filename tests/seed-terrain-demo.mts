// Seed a screenshot-friendly terrain demo scene (moderate scatter count).
import { generateTerrain, sampleHeight } from '../packages/engine-core/src/index.js';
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

async function main(): Promise<void> {
  const { token } = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  const proj = await api('POST', '/api/projects', token, { name: 'M1 Terrain Demo' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, token, { name: 'Island Valley' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`, token);

  const gen = await api('POST', `/api/scenes/${sceneId}/commands`, token, {
    command: {
      commandId: 'demo-gen', actor: 'owner', baseRevision: 0, type: 'terrain.generate',
      params: { seed: 7, preset: 'island', width: 129, depth: 129, cellSize: 2, amplitude: 30, originX: -128, originZ: -128, waterLevel: 2.5 },
    },
  });
  if (gen['status'] !== 'committed') throw new Error(`generate failed: ${JSON.stringify(gen)}`);

  // Sun + ambient for good lighting.
  const lightTx = await api('POST', `/api/scenes/${sceneId}/transactions`, token, {
    transaction: {
      transactionId: 'demo-light', actor: 'owner', baseRevision: 1,
      commands: [
        { type: 'entity.create', params: { entityId: 'sun', name: 'Sun' } },
        { type: 'component.set', params: { entityId: 'sun', componentType: 'Transform', fields: { position: { x: 40, y: 80, z: 25 }, rotation: { x: -50, y: 30, z: 0 } } } },
        { type: 'component.set', params: { entityId: 'sun', componentType: 'Light', fields: { kind: 'directional', color: '#fff2dd', intensity: 1.6 } } },
      ],
    },
  });
  if (lightTx['status'] !== 'committed') throw new Error(`light failed: ${JSON.stringify(lightTx)}`);

  // Scatter with a cap, computed from the same deterministic grid.
  const grid = generateTerrain({ seed: 7, preset: 'island', width: 129, depth: 129, cellSize: 2, amplitude: 30, originX: -128, originZ: -128, waterLevel: 2.5 });
  const placements = scatter(grid, 7, DEFAULT_SCATTER_RULES, 500);
  const commands: Record<string, unknown>[] = [];
  placements.forEach((p, i) => {
    const id = `sc-${i}`;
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
    transaction: { transactionId: 'demo-scatter', actor: 'owner', baseRevision: 2, commands },
  });
  if (tx['status'] !== 'committed') throw new Error(`scatter failed: ${JSON.stringify(tx).slice(0, 400)}`);
  console.log(`placed ${placements.length}, sample center height ${sampleHeight(grid, 0, 0).toFixed(1)}`);
  console.log(`DEMO_PROJECT=${proj['id']} DEMO_SCENE=${sceneId}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
