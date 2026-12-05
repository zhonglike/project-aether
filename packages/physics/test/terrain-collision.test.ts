// M1 heightfield collision tests: real Rapier simulation on generated terrain.
import { describe, it, expect, beforeAll } from 'vitest';
import { emptyScene, generateTerrain, sampleHeight, CommandExecutor, MemoryPersistence, builtinRegistry, type EntityData, type SceneData } from '@aether/engine-core';
import { PhysicsWorld } from '../src/world.js';

function ball(id: string, pos: [number, number, number]): EntityData {
  return {
    id, name: id, parentId: null, tags: [], visible: true,
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      Collider: { shape: 'sphere', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
      Rigidbody: { mass: 1, kinematic: false },
    },
  };
}

describe('M1 terrain collision', () => {
  let world: PhysicsWorld;
  beforeAll(async () => {
    world = new PhysicsWorld();
    await world.init();
  });

  it('TER-P01: ball rests on terrain surface at sampled height', () => {
    const grid = generateTerrain({ seed: 5, preset: 'hills', width: 65, depth: 65, cellSize: 2, amplitude: 10, originX: -64, originZ: -64 });
    const scene: SceneData = emptyScene('s', 's');
    scene.terrain.grid = grid;
    const dropX = 8, dropZ = -12;
    const groundY = sampleHeight(grid, dropX, dropZ);
    scene.entities['ball'] = ball('ball', [dropX, groundY + 6, dropZ]);
    world.buildFromScene(scene);
    expect(world.hasTerrain()).toBe(true);
    for (let i = 0; i < 300; i++) world.step(1 / 60);
    const t = world.getTransform('ball')!;
    // Sphere radius 0.5: center should rest ~0.5 above local surface (slope allows drift).
    const localGround = sampleHeight(grid, t.position.x, t.position.z);
    expect(Math.abs(t.position.y - (localGround + 0.5))).toBeLessThan(0.35);
  }, 30_000);

  it('TER-P02: raycast hits terrain at expected height', () => {
    const grid = generateTerrain({ seed: 11, preset: 'mountains', width: 65, depth: 65, cellSize: 2, amplitude: 30, originX: -64, originZ: -64 });
    const scene: SceneData = emptyScene('s2', 's2');
    scene.terrain.grid = grid;
    const w2 = new PhysicsWorld();
    return w2.init().then(() => {
      w2.buildFromScene(scene);
      w2.step(1 / 60); // query pipeline updates during step
      const expected = sampleHeight(grid, 0, 0);
      const hit = w2.raycast({ x: 0, y: expected + 50, z: 0 }, { x: 0, y: -1, z: 0 }, 200);
      expect(hit).not.toBeNull();
      expect(Math.abs(hit!.point.y - expected)).toBeLessThan(0.6);
    }, 30_000);
  });
});

// Explicit 30s budget: full world build + Rapier settle exceeds vitest's
// 5s default on the 1.5-core VM (M16 regression 2026-12-04). Budget only;
// assertions unchanged.
describe('M3 bridge deck collision', () => {
  it('WB-P01: ball rests on bridge deck above the river', async () => {
    const scene = emptyScene('wb-phys', 'WB');
    const exec = new CommandExecutor({
      initialScene: scene, registry: builtinRegistry(), persistence: new MemoryPersistence(scene),
      initialGrants: { owner: ['scene.edit'] },
    });
    await exec.recover();
    let n = 0;
    const submit = async (type: string, params: Record<string, unknown>) => {
      const r = await exec.submit({ commandId: `wp-${n++}`, actor: 'owner', baseRevision: exec.currentRevision, type, params });
      if (r.status !== 'committed') throw new Error(`${type}: ${r.code}`);
    };
    await submit('terrain.generate', { seed: 5, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 22, originX: -128, originZ: -128, waterLevel: 2 });
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -60, z: 0 }, { x: 60, z: 0 }], width: 8, depth: 3 });
    await submit('world.buildBridge', { entityId: 'bridge1', from: { x: 0, z: -14 }, to: { x: 0, z: 14 }, width: 4 });
    await submit('entity.create', { entityId: 'ball', name: 'ball' });
    await submit('component.set', { entityId: 'ball', componentType: 'Collider', fields: { shape: 'sphere', size: { x: 1, y: 1, z: 1 } } });
    await submit('component.set', { entityId: 'ball', componentType: 'Rigidbody', fields: { mass: 1 } });
    const deck = exec.getState().entities['bridge1']!.components['Bridge']!['deckHeight'] as number;
    await submit('component.set', { entityId: 'ball', componentType: 'Transform', fields: { position: { x: 0, y: deck + 3, z: 0 } } });

    const w = new PhysicsWorld();
    await w.init();
    w.buildFromScene(exec.getState());
    for (let i = 0; i < 180; i++) w.step(1 / 60);
    const pos = w.getTransform('ball')!.position;
    expect(Math.abs(pos.y - (deck + 0.5))).toBeLessThan(0.35);
    expect(Math.abs(pos.z)).toBeLessThan(2);
  });
}, 30_000);
