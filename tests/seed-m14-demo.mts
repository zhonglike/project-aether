// Seed an M14 editor demo scene for screenshots: terrain, lever/door/
// crystal gameplay entities, and a rich script graph (groups, variables,
// permissions) saved through graph.save. Prints DEMO_PROJECT/DEMO_SCENE.
import type { GraphDocument } from '../packages/scripting/src/index.js';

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
let n = 0;
async function cmd(sceneId: string, token: string, type: string, params: Record<string, unknown>): Promise<void> {
  const r = await api('POST', `/api/scenes/${sceneId}/commands`, token, {
    command: { commandId: `m14seed-${n++}`, actor: 'owner', baseRevision: rev, type, params },
  });
  if (r['status'] !== 'committed') throw new Error(`${type} failed: ${JSON.stringify(r).slice(0, 400)}`);
  rev = r['revision'] as number;
}

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

async function main(): Promise<void> {
  const { token } = await (await fetch(`${BASE}/api/dev/session`)).json() as { token: string };
  const proj = await api('POST', '/api/projects', token, { name: 'M14 Script Demo' });
  const scene = await api('POST', `/api/projects/${proj['id']}/scenes`, token, { name: 'M14 Door Quest' });
  const sceneId = scene['id'] as string;
  await api('POST', `/api/scenes/${sceneId}/open`, token);

  await cmd(sceneId, token, 'terrain.generate', {
    seed: 7, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 6,
    originX: -64, originZ: -64, waterLevel: -2,
  });
  await cmd(sceneId, token, 'entity.create', { entityId: 'sun', name: 'Sun' });
  await cmd(sceneId, token, 'component.set', { entityId: 'sun', componentType: 'Light', fields: { kind: 'directional', intensity: 1.6, color: '#fff2d8' } });
  await cmd(sceneId, token, 'component.set', { entityId: 'sun', componentType: 'Transform', fields: T(30, 40, 20) });

  const entities: [string, string, Record<string, Record<string, unknown>>][] = [
    ['start', 'Player Start', { Transform: T(0, 2, 10), PlayerStart: { yaw: 0 } }],
    ['lever', 'Lever', {
      Transform: T(0, 2, 5),
      Interactable: { kind: 'lever', prompt: '拉动拉杆', range: 2.5, once: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'wood' },
    }],
    ['door', 'Door', {
      Transform: T(0, 3.5, 0),
      Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'stone' },
    }],
    ['crystal', 'Crystal', {
      Transform: T(0, 2, -5),
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: '拾取水晶', range: 2.5, once: true },
      Item: { itemId: 'crystal' },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'default' },
    }],
    ['quest', 'Quest', {
      Transform: T(0, 0, 0),
      Quest: { questId: 'q1', title: '取回水晶', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' },
    }],
  ];
  for (const [id, name, components] of entities) {
    await cmd(sceneId, token, 'entity.create', { entityId: id, name });
    for (const [type, fields] of Object.entries(components)) {
      await cmd(sceneId, token, 'component.set', { entityId: id, componentType: type, fields });
    }
  }

  const graph: GraphDocument = {
    format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: '开门与任务链', version: 1,
    permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags', 'audio.play'],
    variables: [
      { id: 'var-opens', name: 'opens', type: 'number', initial: 0 },
    ],
    nodes: [
      { id: 'onLever', type: 'event.onInteract', x: 30, y: 30, params: { entityId: 'lever' } },
      { id: 'inc', type: 'var.increment', x: 260, y: 30, params: { variableId: 'var-opens' } },
      { id: 'up', type: 'math.vec3', x: 260, y: 170, params: { x: 0, y: 6.5, z: 0 } },
      { id: 'open', type: 'scene.setTransform', x: 490, y: 30, params: { entityId: 'door' } },
      { id: 'msg', type: 'ui.showMessage', x: 720, y: 30, params: { text: '石门缓缓升起。' } },
      { id: 'sfx', type: 'audio.playSfx', x: 720, y: 170, params: { name: 'door' } },
      { id: 'onQuest', type: 'event.onQuestComplete', x: 30, y: 300, params: { questId: 'q1' } },
      { id: 'star', type: 'game.giveItem', x: 260, y: 300, params: { itemId: 'star' } },
      { id: 'yes', type: 'math.constBool', x: 260, y: 430, params: { value: true } },
      { id: 'flag', type: 'game.setFlag', x: 490, y: 300, params: { flag: 'quest-done' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'onLever', port: 'out' }, to: { node: 'inc', port: 'in' } },
      { id: 'e2', from: { node: 'inc', port: 'out' }, to: { node: 'open', port: 'in' } },
      { id: 'e3', from: { node: 'up', port: 'value' }, to: { node: 'open', port: 'position' } },
      { id: 'e4', from: { node: 'open', port: 'out' }, to: { node: 'msg', port: 'in' } },
      { id: 'e5', from: { node: 'msg', port: 'out' }, to: { node: 'sfx', port: 'in' } },
      { id: 'e6', from: { node: 'onQuest', port: 'out' }, to: { node: 'star', port: 'in' } },
      { id: 'e7', from: { node: 'star', port: 'out' }, to: { node: 'flag', port: 'in' } },
      { id: 'e8', from: { node: 'yes', port: 'value' }, to: { node: 'flag', port: 'value' } },
    ],
    groups: [
      { id: 'group-door', title: '开门链', nodeIds: ['onLever', 'inc', 'up', 'open', 'msg', 'sfx'] },
      { id: 'group-reward', title: '任务奖励', nodeIds: ['onQuest', 'star', 'yes', 'flag'] },
    ],
  };
  await cmd(sceneId, token, 'graph.save', { graphId: graph.graphId, graph });

  console.log(`DEMO_PROJECT=${proj['id']}`);
  console.log(`DEMO_SCENE=${sceneId}`);
}

await main();
