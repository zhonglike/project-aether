// M14 gameplay E2E: a scene + script graph authored entirely through the
// M0 command pipeline is played in GameRuntime: lever opens the door,
// crystal pickup completes the quest, script rewards fire exactly once
// (TD-015), and a graph edit + undo round-trips into runtime behavior.
// Run: npx tsx tests/e2e-m14-gameplay.mts
import {
  CommandExecutor, CommandRegistry, ComponentRegistry, MemoryPersistence,
  BUILTIN_COMMANDS, emptyScene,
} from '../packages/engine-core/src/index.js';
import { FIXED_DT, GameRuntime, type InputFrame } from '../packages/runtime/src/index.js';
import type { GraphDocument } from '../packages/scripting/src/index.js';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}

const ex = new CommandExecutor({
  initialScene: emptyScene('m14-gameplay', 'M14 Gameplay'),
  registry: new ComponentRegistry(),
  commands: new CommandRegistry(BUILTIN_COMMANDS),
  persistence: new MemoryPersistence(),
});
ex.permissions.grant('owner', 'scene.edit');
let seq = 0;
async function cmd(type: string, params: Record<string, unknown>): Promise<void> {
  const r = await ex.submit({ commandId: `c-${++seq}`, actor: 'owner', baseRevision: ex.currentRevision, type, params });
  if (r.status !== 'committed') throw new Error(`command ${type} rejected: ${r.code} ${r.message ?? ''}`);
}
async function entity(id: string, name: string, components: Record<string, Record<string, unknown>>): Promise<void> {
  await cmd('entity.create', { entityId: id, name });
  for (const [type, fields] of Object.entries(components)) {
    await cmd('component.set', { entityId: id, componentType: type, fields });
  }
}
const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

await entity('ground', 'Ground', {
  Transform: T(0, -0.5, 0),
  Collider: { shape: 'box', size: { x: 60, y: 1, z: 60 }, isTrigger: false },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
});
await entity('start', 'Start', { Transform: T(0, 0, 8), PlayerStart: { yaw: 0 } });
await entity('lever', 'Lever', {
  Transform: T(0, 0, 4),
  Interactable: { kind: 'lever', prompt: 'Pull lever', range: 2.5, once: false },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
});
await entity('door', 'Door', {
  Transform: T(0, 1.5, 0),
  Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
});
await entity('crystal', 'Crystal', {
  Transform: T(0, 0, -4),
  Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take crystal', range: 2.5, once: true },
  Item: { itemId: 'crystal' },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
});
await entity('quest', 'Quest', {
  Transform: T(0, 0, 0),
  Quest: { questId: 'q1', title: 'Fetch the crystal', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' },
});

const graph: GraphDocument = {
  format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: 'Door & Quest', version: 1,
  permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
  variables: [],
  nodes: [
    { id: 'onLever', type: 'event.onInteract', x: 40, y: 40, params: { entityId: 'lever' } },
    { id: 'up', type: 'math.vec3', x: 40, y: 160, params: { x: 0, y: 4.5, z: 0 } },
    { id: 'open', type: 'scene.setTransform', x: 280, y: 40, params: { entityId: 'door' } },
    { id: 'msg', type: 'ui.showMessage', x: 520, y: 40, params: { text: 'The door opens.' } },
    { id: 'onQuest', type: 'event.onQuestComplete', x: 40, y: 280, params: { questId: 'q1' } },
    { id: 'star', type: 'game.giveItem', x: 280, y: 280, params: { itemId: 'star' } },
  ],
  edges: [
    { id: 'e1', from: { node: 'onLever', port: 'out' }, to: { node: 'open', port: 'in' } },
    { id: 'e2', from: { node: 'up', port: 'value' }, to: { node: 'open', port: 'position' } },
    { id: 'e3', from: { node: 'open', port: 'out' }, to: { node: 'msg', port: 'in' } },
    { id: 'e4', from: { node: 'onQuest', port: 'out' }, to: { node: 'star', port: 'in' } },
  ],
  groups: [],
};
await cmd('graph.save', { graphId: graph.graphId, graph });
assert(ex.currentRevision > 0, `scene authored via M0 (revision ${ex.currentRevision})`);

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 20, tol = 1.2): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 30 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}
function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}

async function playChain(rt: GameRuntime, label: string): Promise<void> {
  settle(rt);
  assert(walkTo(rt, 0, -4, 60 * 6) === false, `${label}: door blocks the player`);
  assert(walkTo(rt, 0, 4), `${label}: reach lever`);
  rt.step(FIXED_DT, frame([], ['interact']));
  await rt.flushScripts();
  const doorY = (rt.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y;
  assert(doorY === 4.5, `${label}: script opened the door`);
  assert(walkTo(rt, 0, -4), `${label}: walk through doorway`);
  rt.step(FIXED_DT, frame([], ['interact']));
  await rt.flushScripts();
  settle(rt, 5);
  await rt.flushScripts();
  assert(rt.state.quests.get('q1')!.status === 'complete', `${label}: quest complete`);
  assert(rt.state.itemCount('gem') === 1, `${label}: M6 quest reward once`);
  assert(rt.state.itemCount('star') === 1, `${label}: script reward once`);
  // TD-015: redeliver the quest-complete event; reward must not double.
  rt.dispatchScriptEvent({ eventId: 'redeliver-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
  rt.dispatchScriptEvent({ eventId: 'redeliver-1', type: 'questComplete', payload: { questId: 'q1', title: 'Q' } });
  await rt.flushScripts();
  assert(rt.state.itemCount('star') === 2, `${label}: new event id grants once more (2 total)`);
  assert(rt.scriptReports.some((r) => r.status === 'duplicate'), `${label}: duplicate delivery dropped`);
}

const rt = new GameRuntime();
await rt.load(structuredClone(ex.getState()));
assert(rt.scriptInstanceIds.includes('door-quest'), 'runtime compiled the authored graph');
await playChain(rt, 'first run');
rt.dispose();

// Graph edit through M0 (raise door higher) -> runtime reflects it after reload.
const edited = structuredClone(graph);
edited.nodes.find((n) => n.id === 'up')!.params = { x: 0, y: 6, z: 0 };
await cmd('graph.save', { graphId: graph.graphId, graph: edited });
const rt2 = new GameRuntime();
await rt2.load(structuredClone(ex.getState()));
settle(rt2);
assert(walkTo(rt2, 0, 4), 'edited run: reach lever');
rt2.step(FIXED_DT, frame([], ['interact']));
await rt2.flushScripts();
assert((rt2.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y === 6, 'edited graph raises door to 6');
rt2.dispose();

// Undo the graph edit in M0 -> runtime sees the original graph again.
const u = await ex.undo('owner');
assert(u.status === 'committed', 'M0 undo of graph edit');
const rt3 = new GameRuntime();
await rt3.load(structuredClone(ex.getState()));
settle(rt3);
assert(walkTo(rt3, 0, 4), 'undone run: reach lever');
rt3.step(FIXED_DT, frame([], ['interact']));
await rt3.flushScripts();
assert((rt3.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number }).y === 4.5, 'undone graph raises door to 4.5 again');
rt3.dispose();

console.log('E2E M14 GAMEPLAY PASS');
