// M31 physics tests: real Rapier simulation.
import { describe, it, expect, beforeAll } from 'vitest';
import { emptyScene, type EntityData, type SceneData } from '@aether/engine-core';
import { PhysicsWorld } from '../src/world.js';
import { CharacterController } from '../src/character.js';

function entity(id: string, pos: [number, number, number], comps: Record<string, Record<string, unknown>>): EntityData {
  return {
    id, name: id, parentId: null, tags: [], visible: true,
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      ...comps,
    },
  };
}

function ground(id = 'ground'): EntityData {
  return entity(id, [0, -0.5, 0], { Collider: { shape: 'box', size: { x: 20, y: 1, z: 20 }, isTrigger: false } });
}

describe('M31 physics', () => {
  let world: PhysicsWorld;
  beforeAll(async () => {
    world = new PhysicsWorld();
    await world.init();
  });

  it('dynamic box falls and rests on ground', () => {
    const scene: SceneData = emptyScene('s', 's');
    scene.entities['ground'] = ground();
    scene.entities['box'] = entity('box', [0, 3, 0], {
      Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
      Rigidbody: { mass: 1, kinematic: false },
    });
    world.buildFromScene(scene);
    for (let i = 0; i < 180; i++) world.step(1 / 60);
    const t = world.getTransform('box')!;
    expect(t.position.y).toBeGreaterThan(0.4);
    expect(t.position.y).toBeLessThan(0.6);
    expect(world.collisions.some((c) => (c.a === 'box' && c.b === 'ground') || (c.a === 'ground' && c.b === 'box'))).toBe(true);
    world.dispose();
  });

  it('stack of three boxes stays stable', async () => {
    const w = new PhysicsWorld();
    await w.init();
    const scene: SceneData = emptyScene('s', 's');
    scene.entities['ground'] = ground();
    for (let i = 0; i < 3; i++) {
      scene.entities[`box${i}`] = entity(`box${i}`, [0, 0.6 + i * 1.05, 0], {
        Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
        Rigidbody: { mass: 1, kinematic: false },
      });
    }
    w.buildFromScene(scene);
    for (let i = 0; i < 300; i++) w.step(1 / 60);
    const y0 = w.getTransform('box0')!.position.y;
    const y2 = w.getTransform('box2')!.position.y;
    expect(y0).toBeCloseTo(0.5, 1);
    expect(y2).toBeGreaterThan(2.2);
    expect(y2).toBeLessThan(2.8);
    expect(Math.abs(w.getTransform('box2')!.position.x)).toBeLessThan(0.2);
    w.dispose();
  });

  it('raycast hits the right entity', async () => {
    const w = new PhysicsWorld();
    await w.init();
    const scene: SceneData = emptyScene('s', 's');
    scene.entities['wall'] = entity('wall', [5, 1, 0], { Collider: { shape: 'box', size: { x: 1, y: 2, z: 4 }, isTrigger: false } });
    w.buildFromScene(scene);
    w.step(1 / 60);
    const hit = w.raycast({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 20);
    expect(hit).not.toBeNull();
    expect(hit!.entityId).toBe('wall');
    expect(hit!.distance).toBeCloseTo(4.5, 1);
    w.dispose();
  });

  it('character controller: falls to ground, walks, stops at wall, jumps', async () => {
    const w = new PhysicsWorld();
    await w.init();
    const scene: SceneData = emptyScene('s', 's');
    scene.entities['ground'] = ground();
    scene.entities['wall'] = entity('wall', [3, 1, 0], { Collider: { shape: 'box', size: { x: 0.5, y: 2, z: 4 }, isTrigger: false } });
    scene.entities['player'] = entity('player', [0, 3, 0], {
      Collider: { shape: 'capsule', size: { x: 0.7, y: 1.8, z: 0.7 }, isTrigger: false },
      Rigidbody: { mass: 1, kinematic: true },
    });
    w.buildFromScene(scene);
    const cc = new CharacterController(w, 'player', { x: 0, y: 3, z: 0 });
    // Fall
    for (let i = 0; i < 120; i++) { cc.update(1 / 60, 0, 0); w.step(1 / 60); }
    expect(cc.state.grounded).toBe(true);
    expect(cc.state.position.y).toBeCloseTo(0.9, 1);
    // Walk toward wall (+x at 3 m/s for 2s) — must stop before wall face (x=2.75) minus radius
    for (let i = 0; i < 120; i++) { cc.update(1 / 60, 3, 0); w.step(1 / 60); }
    expect(cc.state.position.x).toBeGreaterThan(1.5);
    expect(cc.state.position.x).toBeLessThan(2.75);
    // Jump
    cc.update(1 / 60, 0, 0, true);
    let maxY = cc.state.position.y;
    for (let i = 0; i < 60; i++) { cc.update(1 / 60, 0, 0); w.step(1 / 60); maxY = Math.max(maxY, cc.state.position.y); }
    expect(maxY).toBeGreaterThan(1.5);
    w.dispose();
  });

  it('syncToScene writes dynamic transforms back', async () => {
    const w = new PhysicsWorld();
    await w.init();
    const scene: SceneData = emptyScene('s', 's');
    scene.entities['ground'] = ground();
    scene.entities['box'] = entity('box', [0, 2, 0], {
      Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
      Rigidbody: { mass: 1, kinematic: false },
    });
    w.buildFromScene(scene);
    for (let i = 0; i < 180; i++) w.step(1 / 60);
    w.syncToScene(scene);
    const pos = scene.entities['box']!.components['Transform']!['position'] as { y: number };
    expect(pos.y).toBeCloseTo(0.5, 1);
    w.dispose();
  });
});
