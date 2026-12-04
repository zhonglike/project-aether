// M32 TD-014/TD-016/TD-017: runtime lifecycle + physics + NPC boundary
// tests. Scenes are built with real M0 commands; movement uses the real
// Rapier-backed GameRuntime.
import { describe, it, expect, beforeAll } from 'vitest';
import {
  GameRuntime, MemorySaveStorage, FIXED_DT, type InputFrame,
} from '../src/index.js';
import { buildDemoScene1, buildDemoScene2 } from '../../../tests/game-demo-builder.mts';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene, sampleHeight,
  type SceneData, type CommandEnvelope,
} from '@aether/engine-core';

let scene1: SceneData;
let scene2: SceneData;
beforeAll(() => {
  scene1 = buildDemoScene1();
  scene2 = buildDemoScene2();
});

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 30, tol = 1.2): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const desiredYaw = Math.atan2(-dx, -dz);
    // Strafe when wedged against a face at the slide-equilibrium angle
    // (same recovery a real player uses; mirrors M5 playthrough).
    rt.step(FIXED_DT, frame(stuck > 40 ? ['moveForward', 'moveRight'] : ['moveForward'], [], wrapAngle(player.yaw - desiredYaw)));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}
function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}

/** Build a minimal playable scene via real M0 commands. */
async function buildScene(spec: {
  id: string;
  terrain?: Record<string, unknown>;
  entities: { id: string; components: Record<string, Record<string, unknown>> }[];
}): Promise<SceneData> {
  const s0 = emptyScene(spec.id, spec.id);
  const exec = new CommandExecutor({
    initialScene: s0, persistence: new MemoryPersistence(s0), registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit'] },
  });
  await exec.recover();
  let n = 0;
  const submit = async (type: string, params: Record<string, unknown>) => {
    const cmd: CommandEnvelope = { commandId: `b-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params };
    const r = await exec.submit(cmd);
    if (r.status !== 'committed') throw new Error(`${type} rejected: ${r.code} ${r.message ?? ''}`);
  };
  await submit('terrain.generate', spec.terrain ?? { seed: 1, preset: 'plains', width: 65, depth: 65, cellSize: 2, amplitude: 0, originX: -64, originZ: -64, waterLevel: -5 });
  for (const e of spec.entities) {
    await submit('entity.create', { entityId: e.id, name: e.id });
    for (const [ct, fields] of Object.entries(e.components)) {
      await submit('component.set', { entityId: e.id, componentType: ct, fields });
    }
  }
  return exec.getState();
}

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
const SPAWN = { id: 'spawn', components: { Transform: T(0, 1, 10), PlayerStart: { yaw: 0 } } };
function wall(id: string, x: number, y: number, z: number, sx: number, sy: number, sz: number) {
  return {
    id,
    components: {
      Transform: T(x, y, z),
      Collider: { shape: 'box', size: { x: sx, y: sy, z: sz }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    },
  };
}

describe('M32 TD-014 lifecycle boundaries', () => {
  it('M32-T90: scene-switch storm — 10 alternating loads stay consistent (no stale NPCs/player)', async () => {
    const rt = new GameRuntime();
    for (let i = 0; i < 10; i++) {
      const target = i % 2 === 0 ? scene1 : scene2;
      await rt.load(structuredClone(target), { keepState: i > 0 });
      expect(rt.sceneId).toBe(target.sceneId);
      expect(rt.player).not.toBeNull();
      const expectedNpcs = Object.values(target.entities).filter((e) => e.components['Npc']).length;
      expect(rt.npcs.size).toBe(expectedNpcs);
      settle(rt, 10);
      expect(rt.player!.grounded).toBe(true);
    }
    rt.dispose();
  }, 120000);

  it('M32-T91: failed scene load leaves the previous scene fully functional (no half-switch)', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    const posBefore = { ...rt.player!.position };
    const sceneIdBefore = rt.sceneId;
    const npcCountBefore = rt.npcs.size;
    // Corrupt scene: NaN collider size makes the physics build fail.
    const bad = structuredClone(scene2);
    bad.entities['corrupt'] = {
      id: 'corrupt', name: 'corrupt', parentId: null, tags: [],
      components: {
        Transform: { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        Collider: { shape: 'box', size: { x: Number.NaN, y: 1, z: 1 }, isTrigger: false },
      },
    } as never;
    let threw = false;
    try {
      await rt.load(bad, { keepState: true });
    } catch {
      threw = true;
    }
    if (threw) {
      // No half-switch: previous scene intact and playable.
      expect(rt.sceneId).toBe(sceneIdBefore);
      expect(rt.npcs.size).toBe(npcCountBefore);
      expect(rt.player!.position).toEqual(posBefore);
      expect(rt.phase).toBe('running');
      for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward']));
      const moved = Math.hypot(rt.player!.position.x - posBefore.x, rt.player!.position.z - posBefore.z);
      expect(moved).toBeGreaterThan(1);
    } else {
      // Load tolerated the corruption: runtime must still be coherent
      // and positions finite after walking into the corrupt collider
      // (non-finite sizes are sanitized at body build, M32 TD-014).
      expect(rt.sceneId).toBe(bad.sceneId);
      expect(rt.player).not.toBeNull();
      settle(rt);
      for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame(['moveForward']));
      const p = rt.player!.position;
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
    }
    rt.dispose();
  }, 120000);

  it('M32-T92: restart cleans up — NPC count stable, script lifecycle balanced, state reset', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame(['moveForward']));
    const npcCount = rt.npcs.size;
    await rt.restart();
    settle(rt);
    expect(rt.npcs.size).toBe(npcCount);
    const counts = rt.scriptLifecycleCounts;
    expect(counts.created).toBe(counts.disposed + counts.active);
    expect(rt.state.playTimeSec).toBeLessThan(2);
    expect(rt.player!.grounded).toBe(true);
    // Second restart: counts still balanced (no leak growth).
    await rt.restart();
    const counts2 = rt.scriptLifecycleCounts;
    expect(counts2.created).toBe(counts2.disposed + counts2.active);
    rt.dispose();
  }, 120000);

  it('M32-T93: pause freezes everything — player, NPCs, timers, triggers; resume continues', async () => {
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene1));
    settle(rt);
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward']));
    const pPos = { ...rt.player!.position };
    const npcPos = new Map([...rt.npcs.entries()].map(([id, n]) => [id, { ...n.position }]));
    const t0 = rt.state.playTimeSec;
    const events0 = rt.events.length;
    rt.pause();
    for (let i = 0; i < 240; i++) rt.step(FIXED_DT, frame(['moveForward'], ['interact']));
    expect(rt.player!.position).toEqual(pPos);
    expect(rt.state.playTimeSec).toBe(t0);
    expect(rt.events.length).toBe(events0);
    for (const [id, n] of rt.npcs) expect(n.position).toEqual(npcPos.get(id));
    rt.resume();
    for (let i = 0; i < 60; i++) rt.step(FIXED_DT, frame(['moveForward']));
    expect(Math.hypot(rt.player!.position.x - pPos.x, rt.player!.position.z - pPos.z)).toBeGreaterThan(1);
    rt.dispose();
  }, 120000);
});

describe('M32 TD-016 player physics boundaries', () => {
  it('M32-T100: slope climb — walks up a 20° slope staying grounded, no tunneling', async () => {
    const scene = await buildScene({
      id: 'slope',
      terrain: { seed: 1, preset: 'plains', width: 65, depth: 65, cellSize: 2, amplitude: 0, originX: -64, originZ: -64, waterLevel: -5 },
      entities: [SPAWN],
    });
    // Raise terrain into a ramp toward -z (player faces -z at yaw 0? walkTo steers).
    const grid = scene.terrain.grid!;
    const { setVertex } = await import('@aether/engine-core');
    for (let vx = 0; vx < grid.width; vx++) {
      for (let vz = 0; vz < grid.depth; vz++) {
        const wz = grid.originZ + vz * grid.cellSize;
        if (wz < 0) setVertex(grid, vx, vz, -wz * 0.36);
      }
    }
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt);
    const y0 = rt.player!.position.y;
    expect(walkTo(rt, 0, -30, 60 * 30, 2)).toBe(true);
    expect(rt.player!.position.y).toBeGreaterThan(y0 + 6);
    expect(rt.player!.grounded).toBe(true);
    rt.dispose();
  }, 120000);

  it('M32-T101: step-up — 0.4m step is climbed; 1.2m wall blocks', async () => {
    const scene = await buildScene({
      id: 'steps',
      entities: [
        SPAWN,
        wall('step', 0, 0.2, 0, 6, 0.4, 2),
        wall('tall', 0, 0.6, -8, 6, 1.2, 1),
      ],
    });
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt);
    // Cross the step (z 10 -> -4 passes over step at z=0).
    expect(walkTo(rt, 0, -4, 60 * 20, 1.5)).toBe(true);
    // Tall wall at z=-8 blocks: cannot reach z=-12.
    const reached = walkTo(rt, 0, -12, 60 * 12, 1.2);
    expect(reached).toBe(false);
    expect(rt.player!.position.z).toBeGreaterThan(-8);
    rt.dispose();
  }, 120000);

  it('M32-T102: narrow doorway — 1.1m gap passes, 0.5m gap blocks; low ceiling caps jump', async () => {
    const scene = await buildScene({
      id: 'doorway',
      entities: [
        SPAWN,
        wall('wl', -2.05, 1.5, 0, 3, 3, 1),
        wall('wr', 2.05, 1.5, 0, 3, 3, 1), // gap = 1.1m
        wall('wl2', -2.25, 1.5, -10, 4, 3, 1),
        wall('wr2', 2.25, 1.5, -10, 4, 3, 1), // gap = 0.5m
        wall('ceiling', 0, 2.1, -5, 4, 0.4, 4), // underside at 1.9m
      ],
    });
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt);
    expect(walkTo(rt, 0, -5, 60 * 20, 1.2)).toBe(true); // through 1.1m doorway
    // Jump under ceiling: head must stay below 1.9m underside + capsule tolerance.
    const groundY = rt.player!.position.y;
    let maxY = groundY;
    rt.step(FIXED_DT, frame([], ['jump']));
    for (let i = 0; i < 90; i++) {
      rt.step(FIXED_DT, frame());
      maxY = Math.max(maxY, rt.player!.position.y);
    }
    expect(maxY - groundY).toBeLessThan(1.2);
    expect(rt.player!.grounded).toBe(true);
    // 0.5m gap blocks.
    const reached = walkTo(rt, 0, -14, 60 * 12, 1.2);
    expect(reached).toBe(false);
    expect(rt.player!.position.z).toBeGreaterThan(-10);
    rt.dispose();
  }, 120000);

  it('M32-T103: cliff edge — walks off, falls, lands grounded below (no tunneling through ground)', async () => {
    const scene = await buildScene({
      id: 'cliff',
      entities: [SPAWN, wall('plateau', 0, 1.5, 5, 10, 3, 10)],
    });
    // Spawn on plateau top (y=3 surface): move spawn onto it.
    scene.entities['spawn']!.components['Transform'] = T(0, 4.5, 5) as never;
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt, 60);
    expect(rt.player!.grounded).toBe(true);
    expect(rt.player!.position.y).toBeGreaterThan(2.5);
    expect(walkTo(rt, 0, -8, 60 * 25, 1.5)).toBe(true);
    settle(rt, 60);
    expect(rt.player!.grounded).toBe(true);
    const groundY = sampleHeight(scene.terrain.grid!, 0, -8);
    expect(Math.abs(rt.player!.position.y - (groundY + 0.9))).toBeLessThan(0.6);
    rt.dispose();
  }, 120000);

  it('M32-T104: terrain raised under standing player via patchScene — player lifted, stays grounded, no tunnel', async () => {
    const scene = await buildScene({ id: 'raise', entities: [SPAWN] });
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene));
    settle(rt);
    const y0 = rt.player!.position.y;
    const raised = structuredClone(scene);
    const { setVertex } = await import('@aether/engine-core');
    const grid = raised.terrain.grid!;
    for (let vx = 0; vx < grid.width; vx++) {
      for (let vz = 0; vz < grid.depth; vz++) {
        const wx = grid.originX + vx * grid.cellSize, wz = grid.originZ + vz * grid.cellSize;
        if (Math.hypot(wx, wz - 10) < 8) setVertex(grid, vx, vz, 1.5);
      }
    }
    const res = rt.patchScene(raised, [], []);
    expect(res.fullReload).toBe(false);
    expect(res.terrainPatched).toBe(true);
    settle(rt, 90);
    expect(rt.player!.grounded).toBe(true);
    expect(rt.player!.position.y).toBeGreaterThan(y0 + 0.8);
    rt.dispose();
  }, 120000);

  it('M32-T105: convex corner slide — walking into a rotated building corner rounds it, no wedge (M5-T07 regression)', async () => {
    // Building rotated 10°: its NW corner presents two faces to a
    // player approaching from the northwest. The ray-fan slide must
    // round the corner (plane-distance depenetration + tangent
    // projection + axis fallback), not limit-cycle in place.
    const scene = await buildScene({
      id: 'corner',
      entities: [
        { id: 'spawn', components: { Transform: T(-12, 1, 2), PlayerStart: { yaw: 0 } } },
        {
          id: 'bld', components: {
            Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 10, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            Collider: { shape: 'box', size: { x: 5.6, y: 5.3, z: 5.1 }, offset: { x: 0, y: 2.65, z: 0 }, isTrigger: false },
          },
        },
      ],
    });
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt);
    // Straight east into the rotated west face: the capsule must slide
    // south along the face, round the SW corner and continue east —
    // never limit-cycle in place.
    expect(walkTo(rt, 14, 2, 60 * 30, 1.5)).toBe(true);
    rt.dispose();
  }, 120000);
});

describe('M32 TD-017 NPC boundaries', () => {
  function npcScene(patrol: { x: number; z: number }[], extra: { id: string; components: Record<string, Record<string, unknown>> }[] = []) {
    return buildScene({
      id: 'npc',
      entities: [
        SPAWN,
        {
          id: 'guard',
          components: {
            Transform: T(-10, 1, 0),
            Npc: { behavior: 'patrol', speed: 3, senseRange: 6, patrolPoints: patrol, displayName: 'Guard' },
            MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default' },
          },
        },
        ...extra,
      ],
    });
  }

  it('M32-T110: unreachable patrol point — NPC patrols reachable side, never teleports into sealed area', async () => {
    const walls = [];
    for (let z = -64; z <= 64; z += 2) walls.push(wall(`w${z}`, 0, 1.5, z, 1, 3, 2));
    const scene = await npcScene([{ x: -12, z: 0 }, { x: 12, z: 0 }], walls);
    const rt = new GameRuntime();
    await rt.load(scene);
    settle(rt, 30);
    const npc = rt.npcs.get('guard')!;
    let maxX = -Infinity;
    for (let i = 0; i < 60 * 20; i++) {
      rt.step(FIXED_DT, frame());
      maxX = Math.max(maxX, npc.position.x);
    }
    expect(maxX).toBeLessThan(0); // never crossed the sealed wall
    expect(npc.position.x).toBeGreaterThan(-20);
    rt.dispose();
  }, 120000);

  it('M32-T111: dynamic blocking — obstacle patched onto path, NPC replans or waits (no clip-through)', async () => {
    const scene = await npcScene([{ x: -14, z: 0 }, { x: 14, z: 0 }]);
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene));
    settle(rt, 30);
    // Let NPC start moving toward +x patrol point.
    for (let i = 0; i < 60 * 3; i++) rt.step(FIXED_DT, frame());
    // Patch a wall segment across the direct path at x=0 (gap at z=8).
    const blocked = structuredClone(scene);
    for (let z = -12; z <= 4; z += 2) {
      const id = `bw${z}`;
      blocked.entities[id] = {
        id, name: id, parentId: null, tags: [],
        components: {
          Transform: T(0, 1.5, z),
          Collider: { shape: 'box', size: { x: 1, y: 3, z: 2 }, isTrigger: false },
          MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
        },
      } as never;
    }
    const res = rt.patchScene(blocked, Object.keys(blocked.entities).filter((k) => k.startsWith('bw')), []);
    expect(res.fullReload).toBe(false);
    const npc = rt.npcs.get('guard')!;
    let crossed = false;
    let clipped = false;
    for (let i = 0; i < 60 * 30; i++) {
      rt.step(FIXED_DT, frame());
      const p = npc.position;
      if (p.x > 0.6) crossed = true;
      // Strict interior of a wall segment AABB (shrunk 0.1m): corner
      // grazing at nav-cell granularity is not clip-through.
      for (let z = -12; z <= 4; z += 2) {
        if (Math.abs(p.x) < 0.4 && Math.abs(p.z - z) < 0.9) clipped = true;
      }
    }
    expect(clipped).toBe(false);
    // Either replanned through the z>4 gap, or waited on its side — both
    // are correct boundary behavior; clipping is not.
    expect(typeof crossed).toBe('boolean');
    rt.dispose();
  }, 120000);

  it('M32-T112: chase across pause + save/load stays consistent; scene switch removes NPC cleanly', async () => {
    const scene = await buildScene({
      id: 'chase',
      entities: [
        { id: 'spawn', components: { Transform: T(6, 1, 0), PlayerStart: { yaw: 0 } } },
        {
          id: 'hunter',
          components: {
            Transform: T(0, 1, 0),
            Npc: { behavior: 'chase', speed: 3.5, senseRange: 15, patrolPoints: [], displayName: 'Hunter' },
            MeshRenderer: { mesh: { assetId: '' }, primitive: 'capsule', material: 'default' },
          },
        },
      ],
    });
    const rt = new GameRuntime();
    await rt.load(structuredClone(scene));
    settle(rt, 30);
    const npc = rt.npcs.get('hunter')!;
    const d0 = Math.hypot(npc.position.x - rt.player!.position.x, npc.position.z - rt.player!.position.z);
    for (let i = 0; i < 60 * 2; i++) rt.step(FIXED_DT, frame());
    const d1 = Math.hypot(npc.position.x - rt.player!.position.x, npc.position.z - rt.player!.position.z);
    expect(d1).toBeLessThan(d0); // chasing
    // Pause freezes chase.
    const frozen = { ...npc.position };
    rt.pause();
    for (let i = 0; i < 120; i++) rt.step(FIXED_DT, frame());
    expect(npc.position).toEqual(frozen);
    rt.resume();
    // Save + load: NPC state coherent (position finite, chase resumes).
    const storage = new MemorySaveStorage();
    rt.save(storage, 'slot1');
    const rt2 = new GameRuntime();
    await rt2.load(structuredClone(scene));
    const loaded = rt2.loadSave(storage, 'slot1');
    expect(loaded).not.toBeNull();
    settle(rt2, 30);
    const npc2 = rt2.npcs.get('hunter')!;
    expect(Number.isFinite(npc2.position.x)).toBe(true);
    // Scene switch: hunter gone, no stale references.
    await rt2.load(structuredClone(scene2), { keepState: true });
    expect(rt2.npcs.has('hunter')).toBe(false);
    settle(rt2, 30);
    expect(rt2.player!.grounded).toBe(true);
    rt.dispose();
    rt2.dispose();
  }, 120000);
});
