// Character controller robustness (M6 integration findings):
// - walking exactly along a heightfield vertex line (z≈0) must stay grounded
//   (Rapier heightfield raycast misses at z=-4.6e-18; fan raycasts fix it)
// - long falls must clamp to the ground, never tunnel through it
import { describe, it, expect } from 'vitest';
import { PhysicsWorld, CharacterController } from '../src/index.js';
import { emptyScene, generateTerrain, sampleHeight } from '@aether/engine-core';

async function setup() {
  const scene = emptyScene('cc-test', 'CC Test');
  scene.terrain.grid = generateTerrain({
    seed: 11, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 18,
    originX: -128, originZ: -128, waterLevel: -2,
  });
  const world = new PhysicsWorld();
  await world.init();
  world.buildFromScene(scene);
  world.addEntity({
    id: 'hero', name: 'Hero', parentId: null, tags: [],
    components: {
      Transform: { position: { x: -14, y: 12, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      Collider: { shape: 'capsule', size: { x: 0.7, y: 1.8, z: 0.7 }, isTrigger: false },
      Rigidbody: { mass: 70, kinematic: true },
    },
  });
  world.step(1 / 60);
  return { scene, world };
}

// Explicit 30s budgets: Rapier WASM simulation steps exceed vitest's 5s
// default on the 1.5-core VM (M16 regression 2026-12-04). Budget only;
// assertions unchanged.
describe('character controller robustness', () => {
  it('CC-T01: walking along the z=0 vertex line stays grounded', async () => {
    const { world } = await setup();
    const cc = new CharacterController(world, 'hero', { x: -14, y: 12, z: -4.6e-18 });
    for (let i = 0; i < 60; i++) { cc.update(1 / 60, 0, 0); world.step(1 / 60); }
    expect(cc.state.grounded).toBe(true);
    let airborneFrames = 0;
    for (let i = 0; i < 240; i++) {
      cc.update(1 / 60, 4.5, 6.1e-17 * 4.5); // drift like yaw=-90deg forward
      world.step(1 / 60);
      if (!cc.state.grounded) airborneFrames++;
    }
    expect(cc.state.position.x).toBeGreaterThan(0);
    expect(airborneFrames).toBeLessThan(5);
    expect(cc.state.position.y).toBeGreaterThan(0);
    world.dispose();
  }, 30_000);

  it('CC-T02: fall from 40m clamps to terrain (no tunneling)', async () => {
    const { scene, world } = await setup();
    const groundY = sampleHeight(scene.terrain.grid!, 20, 10);
    const cc = new CharacterController(world, 'hero', { x: 20, y: groundY + 40, z: 10 });
    let minY = Infinity;
    for (let i = 0; i < 300; i++) {
      cc.update(1 / 60, 0, 0);
      world.step(1 / 60);
      minY = Math.min(minY, cc.state.position.y);
    }
    expect(cc.state.grounded).toBe(true);
    expect(Math.abs(cc.state.position.y - (groundY + 0.9))).toBeLessThan(0.15);
    expect(minY).toBeGreaterThan(groundY + 0.8);
    world.dispose();
  });
}, 30_000);
